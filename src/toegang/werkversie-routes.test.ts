import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { twoProjects, PUBLIC_URL } from '../testing.ts';
import { all } from '../opslag/db.ts';

const root = '/v1/werkversies';
const invoer = (fields: object = {}) => ({
  id: randomUUID(),
  project: 'a',
  soort: 'notitie',
  titel: 'Mijn tekst',
  tekst: '  een\n\ntwee  ',
  klaar_als: '',
  revisie: 0,
  verzoek: randomUUID(),
  ...fields,
});

test('private work per writer, verified revisions, shared base and publication receipt', async () => {
  const t = await twoProjects();
  const a = t.asDeelnemerA,
    b = t.asBeheerderA;
  const bron = (
    await a('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Gedeelde tekst',
      tekst: 'origineel',
    })
  ).body;
  const api = '/v1/paginas/' + bron.id;
  const gedeeld = () =>
    [
      'paginas',
      'pagina_versies',
      'gebeurtenissen',
      'inboxitems',
      'mails',
      'mail_gebeurtenissen',
    ].map((table) => all(t.db, `SELECT * FROM ${table}`));
  const before = gedeeld();
  const mine = invoer({ bron: bron.id, basis: bron.gewijzigd });
  const theirs = invoer({ bron: bron.id, basis: bron.gewijzigd, titel: 'Andere schrijver' });
  assert.equal((await a('POST', root, mine)).status, 200);
  assert.equal((await b('POST', root, theirs)).status, 200);
  assert.deepEqual(gedeeld(), before);
  assert.equal((await a('GET', root + '/' + mine.id)).body.tekst, mine.tekst);
  assert.equal((await a('POST', root, mine)).body.revisie, 1, 'lost save response');
  assert.equal((await a('GET', root)).body.length, 1);
  for (const caller of [b, t.asDeelnemerB, t.asAgentA, t.owner]) {
    assert.equal((await caller('GET', root + '/' + mine.id)).status, 404);
    assert.equal(
      (
        await caller('POST', root + '/' + mine.id + '/delen', {
          revisie: 1,
          status: 'gepubliceerd',
        })
      ).status,
      404,
    );
    assert.equal((await caller('POST', root, mine)).status, 404);
  }
  for (const caller of [t.asAgentA, t.owner]) assert.equal((await caller('GET', root)).status, 404);
  const later = { ...mine, revisie: 1, tekst: 'nieuw van mij', verzoek: randomUUID() };
  assert.equal((await a('POST', root, later)).body.revisie, 2);
  assert.equal(
    (await a('POST', root, { ...later, tekst: 'uit andere tab', verzoek: randomUUID() })).status,
    409,
  );
  assert.equal((await a('GET', root + '/' + mine.id)).body.tekst, later.tekst);
  assert.deepEqual(gedeeld(), before);
  assert.equal(
    (await b('POST', root + '/' + theirs.id + '/delen', { revisie: 1, status: 'gepubliceerd' }))
      .body.id,
    bron.id,
  );
  const current = (await a('GET', api)).body;
  assert.equal(current.titel, theirs.titel);
  assert.equal(
    (await a('POST', root + '/' + mine.id + '/delen', { revisie: 2, status: 'gepubliceerd' }))
      .status,
    409,
  );
  const recovered = await a('POST', root, {
    ...later,
    revisie: 2,
    nieuwe_basis: current.gewijzigd,
    verzoek: randomUUID(),
  });
  assert.equal(recovered.body.basis, current.gewijzigd);
  assert.equal(recovered.body.revisie, 3);
  const confirm = { revisie: 3, status: 'gepubliceerd' };
  assert.equal((await a('POST', root + '/' + mine.id + '/delen', confirm)).body.id, bron.id);
  const after = gedeeld();
  assert.equal((await a('POST', root + '/' + mine.id + '/delen', confirm)).body.id, bron.id);
  assert.deepEqual(gedeeld(), after);
  assert.equal((await a('GET', api)).body.tekst, later.tekst);
  assert.equal((await a('GET', root)).body.length, 0);
  const revoked = invoer({ bron: bron.id, basis: (await a('GET', api)).body.gewijzigd });
  assert.equal((await a('POST', root, revoked)).status, 200);
  assert.equal(
    (await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { toegewezen_aan: null })).status,
    200,
  );
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
    204,
  );
  assert.equal((await a('GET', root + '/' + revoked.id)).status, 404);
  assert.equal(
    (await a('POST', root, { ...revoked, revisie: 1, verzoek: randomUUID() })).status,
    404,
  );
  assert.equal(
    (await a('POST', root + '/' + revoked.id + '/delen', { revisie: 1, status: 'gepubliceerd' }))
      .status,
    404,
  );
  assert.deepEqual((await a('GET', root)).body, []);
});

test('invalid text stays personal; new documents and explicit manager/publication destinations', async () => {
  const t = await twoProjects();
  const b = t.asBeheerderA;
  const first = invoer({
    soort: 'plan',
    titel: '',
    tekst: '  ```samen:taak\n',
    klaar_als: '  los  ',
  });
  const two = invoer({ soort: 'briefing' });
  assert.equal((await b('POST', root, first)).status, 200);
  assert.equal((await b('POST', root, two)).status, 200);
  assert.equal((await b('GET', root)).body.length, 2);
  assert.equal((await b('GET', root + '/' + first.id)).body.klaar_als, '  los  ');
  assert.equal(
    (await b('POST', root + '/' + first.id + '/delen', { revisie: 1, status: 'concept' })).status,
    422,
  );
  assert.equal(
    (
      await b('POST', root, {
        ...first,
        tekst: 'x'.repeat(100001),
        revisie: 1,
        verzoek: randomUUID(),
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await b('POST', root, {
        ...first,
        titel: 'Plan',
        tekst: 'Tekst',
        revisie: 1,
        verzoek: randomUUID(),
      })
    ).status,
    200,
  );
  const concept = await b('POST', root + '/' + first.id + '/delen', {
    revisie: 2,
    status: 'concept',
  });
  assert.equal(concept.status, 200);
  assert.equal((await t.asDeelnemerA('GET', '/v1/paginas/' + concept.body.id)).status, 404);
  const old = await b('GET', '/v1/paginas/' + concept.body.id);
  const wijzig = invoer({
    bron: concept.body.id,
    basis: old.body.gewijzigd,
    soort: 'plan',
    titel: '',
    tekst: 'onvolledig',
  });
  assert.equal((await b('POST', root, wijzig)).body.bewaardBijBeheerders, false);
  assert.equal((await b('GET', '/v1/paginas/' + concept.body.id)).body.titel, 'Plan');
  const update = await b('POST', root, {
    ...wijzig,
    titel: '  Geldige titel  ',
    revisie: 1,
    verzoek: randomUUID(),
  });
  assert.equal(update.body.bewaardBijBeheerders, true);
  assert.equal((await b('GET', '/v1/paginas/' + concept.body.id)).body.titel, 'Geldige titel');
});

test('private work attachments remain behind the writer and source checks until publication', async () => {
  const t = await twoProjects();
  const b = t.asBeheerderA;
  const w = invoer({ soort: 'plan' });
  assert.equal((await b('POST', root, w)).status, 200);
  const path = root + '/' + w.id + '/bijlagen';
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  );
  const upload = new FormData();
  upload.set('bestand', new File([png], 'proef.png', { type: 'image/png' }));
  for (const key of ['titel', 'tekst', 'soort', 'klaar_als'] as const)
    upload.set(key, String(w[key]));
  upload.set('revisie', '1');
  const res = await t.app.request(path, {
    method: 'POST',
    headers: { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
    body: upload,
  });
  assert.equal(res.status, 201, await res.clone().text());
  const saved = (await res.json()) as { bijlagen: { id: number }[]; revisie: number };
  const id = saved.bijlagen[0]!.id;
  for (const cookie of [t.cookies.deelnemerA, t.cookies.deelnemerB]) {
    assert.equal((await t.app.request(path + '/' + id, { headers: { cookie } })).status, 404);
    assert.equal(
      (await t.app.request(path + '/' + id + '?preview=1', { headers: { cookie } })).status,
      404,
    );
  }
  const own = await t.app.request(path + '/' + id, { headers: { cookie: t.cookies.beheerderA } });
  assert.equal(own.status, 200);
  assert.deepEqual(Buffer.from(await own.arrayBuffer()), png);
  const text = '```samen:afbeelding\nbijlage: ' + id + '\nbeschrijving: Beeld\n```';
  const update = await b('POST', root, {
    ...w,
    tekst: text,
    revisie: saved.revisie,
    verzoek: randomUUID(),
  });
  assert.equal(update.status, 200);
  assert.equal(all(t.db, 'SELECT id FROM pagina_bijlagen').length, 0);
  const pub = await b('POST', root + '/' + w.id + '/delen', {
    revisie: update.body.revisie,
    status: 'gepubliceerd',
  });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  const page = (await t.asDeelnemerA('GET', '/v1/paginas/' + pub.body.id)).body;
  assert.equal(page.bijlagen.length, 1);
  assert.equal(page.tekst, text.replace(String(id), String(page.bijlagen[0].id)));
});

test('the mailer and inbox get a new page mention only after explicit publication', async () => {
  const t = await twoProjects();
  const { createMailer } = await import('../mail/mailer.ts');
  const { memoryTransport } = await import('../mail/transport.ts');
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: 'proef',
    quietMinutes: 5,
  });
  // Each round is the message of the next working day.
  let dag = 3;
  const tick = async () => {
    t.at(`2026-12-${String(++dag === 5 ? (dag = 7) : dag).padStart(2, '0')}T07:00:00Z`);
    await mailer.tick(t.now());
  };
  await tick();
  const who = t.people.deelnemerA;
  const titel = 'Een expliciete vermelding';
  const w = invoer({ titel, tekst: `[@${who.naam}](#persoon-${who.id})` });
  assert.equal((await t.asBeheerderA('POST', root, w)).status, 200);
  await tick();
  assert.equal(mem.sent.filter((m) => m.text.includes(titel)).length, 0);
  const confirmation = { revisie: 1, status: 'gepubliceerd', bericht_aan: [who.id] };
  const result = await t.asBeheerderA('POST', root + '/' + w.id + '/delen', confirmation);
  assert.equal(result.status, 200);
  assert.equal(
    all(
      t.db,
      `SELECT i.id FROM inboxitems i JOIN gebeurtenissen g ON i.gebeurtenis=g.id WHERE i.persoon=? AND g.pagina_id=? AND g.soort='pagina.vermelding'`,
      who.id,
      result.body.id,
    ).length,
    1,
  );
  await tick();
  const mails = mem.sent.filter((m) => m.to.email === who.email && m.text.includes(titel));
  assert.equal(mails.length, 1);
  assert.equal(
    (await t.asBeheerderA('POST', root + '/' + w.id + '/delen', confirmation)).body.id,
    result.body.id,
  );
  await tick();
  assert.equal(
    mem.sent.filter((m) => m.to.email === who.email && m.text.includes(titel)).length,
    1,
  );
});

test('closed new work recovers privately with current rights and retained attachments', async () => {
  const t = await twoProjects();
  const b = t.asBeheerderA;
  const original = invoer();
  const saved = await b('POST', root, original);
  assert.equal(saved.status, 200);
  const path = `${root}/${original.id}`;
  const form = new FormData();
  form.set(
    'bestand',
    new File(
      [await readFile(new URL('../../scripts/fixtures/proef-screenshot.png', import.meta.url))],
      'privé.png',
      { type: 'image/png' },
    ),
  );
  for (const field of ['soort', 'titel', 'tekst', 'klaar_als'])
    form.set(field, String(original[field as keyof typeof original]));
  form.set('revisie', '1');
  const uploaded = await t.app.request(`${path}/bijlagen`, {
    method: 'POST',
    headers: { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
    body: form,
  });
  assert.equal(uploaded.status, 201);
  const w = await uploaded.json();
  const shared = await b('POST', `${path}/delen`, { revisie: w.revisie, status: 'concept' });
  assert.equal(shared.status, 200);
  const closed = (await b('GET', path)).body;
  const image = `\`\`\`samen:afbeelding\nbijlage: ${w.bijlagen[0].id}\nbeschrijving: proef\n\`\`\``;
  const repair = {
    ...original,
    tekst: image,
    revisie: closed.revisie,
    verzoek: randomUUID(),
    kopie: randomUUID(),
  };
  for (const other of [t.asDeelnemerA, t.asDeelnemerB, t.asAgentA, t.owner])
    assert.equal((await other('POST', root, repair)).status, 404);
  const recovered = await b('POST', root, repair);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.id, repair.kopie);
  assert.equal(recovered.body.revisie, 1);
  assert.equal(recovered.body.gedeeld_id, null);
  assert.equal(
    recovered.body.tekst,
    image.replace(`bijlage: ${w.bijlagen[0].id}`, `bijlage: ${recovered.body.bijlagen[0].id}`),
  );
  assert.deepEqual((await b('POST', root, repair)).body, recovered.body);
  assert.equal((await b('POST', root, { ...repair, tekst: 'anders' })).status, 409);
  assert.deepEqual((await b('GET', path)).body, closed);
  const asset = `${root}/${repair.kopie}/bijlagen/${recovered.body.bijlagen[0].id}`;
  assert.equal(
    (await t.app.request(asset, { headers: { cookie: t.cookies.beheerderA } })).status,
    200,
  );
  assert.equal(
    (await t.app.request(asset, { headers: { cookie: t.cookies.deelnemerA } })).status,
    404,
  );
  assert.equal(
    (await b('POST', `${path}/delen`, { revisie: closed.revisie, status: 'concept' })).body.id,
    shared.body.id,
  );
  assert.equal(
    (await t.owner('PUT', `/v1/projecten/a/leden/${t.people.beheerderA.id}`, { rol: 'deelnemer' }))
      .status,
    200,
  );
  assert.equal(
    (await b('POST', root, { ...repair, kopie: randomUUID(), verzoek: randomUUID() })).status,
    404,
  );
  assert.equal((await b('GET', path)).status, 404);
});

test('closed source attachment recovery checks the writer, source, revision and current basis', async () => {
  const t = await twoProjects();
  const b = t.asBeheerderA;
  const a = t.asDeelnemerA;
  async function bron() {
    const res = await a('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Bron',
      tekst: 'Gedeelde tekst',
    });
    assert.equal(res.status, 201);
    return res.body;
  }
  const page = await bron();
  const api = `/v1/paginas/${page.id}`;
  const old = invoer({ bron: page.id, basis: page.gewijzigd });
  assert.equal((await b('POST', root, old)).status, 200);
  const path = `${root}/${old.id}`;
  const form = new FormData();
  form.set(
    'bestand',
    new File(
      [await readFile(new URL('../../scripts/fixtures/proef-screenshot.png', import.meta.url))],
      'beeld.png',
      { type: 'image/png' },
    ),
  );
  for (const field of ['soort', 'titel', 'tekst', 'klaar_als'] as const)
    form.set(field, String(old[field]));
  form.set('revisie', '1');
  const uploaded = await t.app.request(`${path}/bijlagen`, {
    method: 'POST',
    headers: { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
    body: form,
  });
  assert.equal(uploaded.status, 201);
  const file = (await uploaded.json()).bijlagen[0];
  const image = `\`\`\`samen:afbeelding\nbijlage: ${file.id}\nbeschrijving: proef\n\`\`\``;
  const final = await b('POST', root, {
    ...old,
    tekst: image,
    klaar_als: image,
    revisie: 2,
    verzoek: randomUUID(),
  });
  assert.equal(final.status, 200);
  const confirmation = { revisie: final.body.revisie, status: 'gepubliceerd' };
  assert.equal((await b('POST', `${path}/delen`, confirmation)).body.id, page.id);
  const receipt = (await b('GET', path)).body;
  const shared = (await b('GET', api)).body;
  const other = await bron();
  const repair = invoer({
    bron: page.id,
    basis: shared.gewijzigd,
    nieuwe_basis: shared.gewijzigd,
    herstel_van: old.id,
    tekst: image + '\n\nExtra',
    klaar_als: image,
  });
  const hidden = await a('POST', root, repair);
  assert.equal(hidden.status, 404);
  const unknown = await a('POST', root, { ...repair, herstel_van: randomUUID() });
  assert.equal(unknown.status, 404);
  for (const caller of [t.asDeelnemerB, t.asAgentA, t.owner])
    assert.equal((await caller('POST', root, repair)).status, 404);
  assert.equal(
    (
      await b('POST', root, {
        ...repair,
        bron: other.id,
        basis: other.gewijzigd,
        nieuwe_basis: other.gewijzigd,
      })
    ).status,
    404,
  );
  assert.equal((await b('POST', root, { ...repair, nieuwe_basis: undefined })).status, 404);
  assert.equal((await b('POST', root, { ...repair, revisie: 1 })).status, 409);
  assert.equal((await b('POST', root, { ...repair, nieuwe_basis: page.gewijzigd })).status, 409);
  const active = invoer({ bron: page.id, basis: shared.gewijzigd });
  assert.equal((await b('POST', root, active)).status, 200);
  assert.equal((await b('POST', root, repair)).status, 409);
  assert.equal(
    (await b('POST', root, { ...repair, herstel_van: active.id, id: randomUUID() })).status,
    404,
  );
  const current = { ...repair, id: active.id, revisie: 1 };
  const recovered = await b('POST', root, current);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.tekst, `${shared.tekst}\n\nExtra`);
  assert.equal(recovered.body.klaar_als, shared.klaar_als);
  assert.deepEqual(recovered.body.bijlagen, shared.bijlagen);
  assert.deepEqual((await b('POST', root, current)).body, recovered.body);
  assert.equal((await b('POST', root, { ...current, tekst: 'Andere invoer' })).status, 409);
  assert.deepEqual((await b('GET', path)).body, receipt);
  assert.deepEqual((await b('GET', api)).body, shared);
  assert.equal(
    (
      await b('POST', `${root}/${active.id}/delen`, {
        revisie: recovered.body.revisie,
        status: 'gepubliceerd',
      })
    ).body.id,
    page.id,
  );
  const published = (await b('GET', api)).body;
  assert.deepEqual(published.bijlagen, shared.bijlagen);
  assert.equal(published.tekst, recovered.body.tekst);
  assert.equal(published.klaar_als, recovered.body.klaar_als);
  assert.equal((await b('POST', `${path}/delen`, confirmation)).body.id, page.id);
  assert.deepEqual((await b('GET', api)).body, published);
});
