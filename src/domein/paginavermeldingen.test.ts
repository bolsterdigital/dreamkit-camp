import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { all, type Row } from '../opslag/db.ts';
import { zichtVan } from './verwijzingen.ts';
import { directeRegels, eventsBetween, regels } from '../meldingen/meldingen.ts';
import { inboxLijst } from '../meldingen/inbox.ts';
import { LINK_SECRET, PUBLIC_URL, twoProjects } from '../testing.ts';
import { createMailer } from '../mail/mailer.ts';
import { memoryTransport } from '../mail/transport.ts';

const mention = (person: { id: number; naam: string }) =>
  `[@${person.naam}](#persoon-${person.id})`;

test('direct sharing delivers only the selected person once, even when the name occurs twice', async () => {
  const t = await twoProjects();
  const { beheerderA, deelnemerA, deelnemerB } = t.people;
  const sameName = (
    await t.owner('POST', '/v1/personen', { naam: beheerderA.naam, email: 'zelfde@example.org' })
  ).body;
  await t.owner('PUT', `/v1/projecten/a/leden/${sameName.id}`, {});
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  await mailer.tick(t.now());
  mem.sent.length = 0;
  const text = `${mention(beheerderA)} ${mention(sameName)} ${mention(beheerderA)} \n@${deelnemerB.naam}`;
  const input = {
    project: 'a',
    soort: 'notitie',
    titel: 'Proef',
    tekst: text,
    status: 'gepubliceerd',
    deelactie: randomUUID(),
    bericht_aan: [beheerderA.id, beheerderA.id],
  };
  const created = await t.asDeelnemerA('POST', '/v1/paginas', input);
  assert.equal(created.status, 201);
  const path = `/v1/paginas/${created.body.id}`;
  assert.equal((await t.asDeelnemerA('POST', '/v1/paginas', input)).status, 409);
  const events = eventsBetween(t.db, 0, Number.MAX_SAFE_INTEGER).filter(
    (e) => e.pagina_id === created.body.id,
  );
  assert.deepEqual(
    events.filter((e) => e.soort === 'pagina.vermelding').map((e) => e.persoon_id),
    [beheerderA.id],
  );
  assert.equal(directeRegels(t.db, beheerderA.id, events, PUBLIC_URL).length, 1);
  assert.match(directeRegels(t.db, beheerderA.id, events, PUBLIC_URL)[0]!.tekst, /vermeldde je/);
  assert.deepEqual(directeRegels(t.db, sameName.id, events, PUBLIC_URL), []);
  assert.equal(regels(t.db, sameName.id, events, PUBLIC_URL).length, 1); // ordinary publication
  assert.equal(regels(t.db, deelnemerB.id, events, PUBLIC_URL).length, 0);
  const items = (id: number): Row[] =>
    inboxLijst(t.db, id, Number.MAX_SAFE_INTEGER, false, 100, zichtVan(t.db, PUBLIC_URL, id)).items;
  const inbox = (id: number) => items(id).filter((i) => i.soort === 'pagina.vermelding');
  assert.equal(inbox(beheerderA.id).length, 1);
  assert.equal(inbox(beheerderA.id)[0]!.vermeld, 1);
  assert.equal(inbox(sameName.id).length, 0);
  assert.equal(inbox(deelnemerA.id).length, 0);
  await mailer.tick(new Date(+t.now() + 6 * 60_000));
  assert.equal(mem.sent.filter((m) => /vermeldde je/.test(m.text)).length, 1);
  assert.equal(mem.sent.find((m) => /vermeldde je/.test(m.text))?.to.email, beheerderA.email);
  assert.equal((await t.asDeelnemerA('PATCH', path, { tekst: text + ' bijgewerkt' })).status, 200);
  assert.equal(
    (await t.asDeelnemerA('POST', path + '/reacties', { tekst: 'Een vervolg' })).status,
    201,
  );
  assert.equal(inbox(beheerderA.id).length, 1);
  assert.equal(
    items(beheerderA.id).filter(
      (i) => i.soort === 'pagina.reactie' && String(i.url).startsWith('/b/' + created.body.id),
    ).length,
    0,
  );
});

test('sharing saved drafts checks the submitted version and membership before writing anything', async () => {
  const t = await twoProjects();
  const { deelnemerA, deelnemerB } = t.people;
  const path = `/v1/paginas/${t.ids.conceptA}`;
  const tekst = `${mention(deelnemerA)} ${mention(deelnemerB)} \n\n\`${mention(deelnemerA)}\``;
  const saved = await t.asBeheerderA('PATCH', path, { tekst });
  assert.equal(saved.status, 200);
  const send = {
    status: 'gepubliceerd',
    gewijzigd: saved.body.gewijzigd,
    bericht_aan: [deelnemerA.id],
  };
  const count = () =>
    all(t.db, "SELECT * FROM gebeurtenissen WHERE soort = 'pagina.vermelding'").length;
  assert.equal(count(), 0);
  assert.equal(
    (await t.asBeheerderA('PATCH', path, { ...send, bericht_aan: [deelnemerB.id] })).status,
    422,
  );
  assert.equal(
    (await t.asBeheerderA('PATCH', path, { ...send, tekst: `@${deelnemerA.naam}` })).status,
    422,
  );
  assert.equal(
    (await t.asBeheerderA('PATCH', path, { ...send, tekst: `\`${mention(deelnemerA)}\`` })).status,
    422,
  );
  assert.equal(
    (await t.asBeheerderA('PATCH', path, { ...send, gewijzigd: undefined })).status,
    422,
  );
  assert.equal((await t.asBeheerderA('PATCH', path, { ...send, status: 'concept' })).status, 422);
  const revised = await t.asBeheerderA('PATCH', path, { tekst: tekst + '\nBijgewerkt' });
  assert.equal((await t.asBeheerderA('PATCH', path, send)).status, 409);
  assert.equal(count(), 0);
  assert.equal((await t.owner('POST', `/v1/taken/${t.ids.taakA}/afronden`, {})).status, 200);
  assert.equal((await t.owner('DELETE', `/v1/projecten/a/leden/${deelnemerA.id}`)).status, 204);
  const fresh = { ...send, gewijzigd: revised.body.gewijzigd };
  assert.equal((await t.asBeheerderA('PATCH', path, fresh)).status, 422);
  assert.equal((await t.owner('GET', path)).body.status, 'concept');
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerA.id}`, {});
  assert.equal(
    (await t.owner('PATCH', `/v1/personen/${deelnemerA.id}`, { mailniveau: 'dagmail' })).status,
    200,
  );
  assert.equal((await t.asBeheerderA('PATCH', path, fresh)).status, 200);
  assert.equal((await t.asBeheerderA('PATCH', path, fresh)).status, 409);
  assert.equal(count(), 1);
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  await mailer.tick(new Date(+t.now() + 6 * 60_000));
  assert.equal(mem.sent.filter((m) => /vermeldde je/.test(m.text)).length, 0);
  const events = eventsBetween(t.db, 0, Number.MAX_SAFE_INTEGER);
  assert.ok(
    regels(t.db, deelnemerA.id, events, PUBLIC_URL).some((r) => /Vermeld door/.test(r.tekst)),
  );
  assert.equal((await t.asBeheerderA('PATCH', path, { tekst })).status, 200);
  assert.equal(count(), 1);
});
