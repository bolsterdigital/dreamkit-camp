import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { get, run } from '../opslag/db.ts';
import { escalate } from '../mail/escalations.ts';
import { parked, PUBLIC_URL, twoProjects } from '../testing.ts';

async function fixture() {
  const t = await twoProjects();
  const person = t.people.beheerderA.id;
  await t.owner('PATCH', `/v1/personen/${person}`, { eigenaar: true });
  const form = (data: Record<string, string>, cookie = t.cookies.beheerderA, origin = PUBLIC_URL) =>
    t.app.request('/dash-toegang', {
      method: 'POST',
      headers: { cookie, origin },
      body: new URLSearchParams(data),
    });
  const issue = async () => {
    const response = await form({ actie: 'koppelen' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const code = (await response.text()).match(/value="(camp_[A-Za-z0-9_-]+)"/)?.[1];
    assert.ok(code);
    return code;
  };
  const connect = (code: string) => t.as({ bearer: '' })('POST', '/v1/dash/koppelen', { code });
  const code = await issue();
  const grant = await connect(code);
  assert.equal(grant.status, 200);
  assert.equal((await connect(code)).status, 401);
  return {
    ...t,
    person,
    form,
    issue,
    connect,
    token: grant.body.token,
    grant: grant.body.machtiging,
    dash: t.as({ bearer: grant.body.token }),
  };
}

test('Dash: koppelen via Camp, autorisatie per route en intrekking tijdens een open aanvraag', async () => {
  const t = await fixture();
  assert.equal((await t.form({ actie: 'koppelen' }, t.cookies.deelnemerA)).status, 404);
  assert.equal(
    (await t.form({ actie: 'koppelen' }, t.cookies.beheerderA, 'https://voorbeeld.test')).status,
    403,
  );
  const oldCode = await t.issue();
  t.at('2026-12-03T09:10:00.000Z');
  assert.equal((await t.connect(oldCode)).status, 401);

  const other = await t.connect(await t.issue());
  assert.equal(
    (
      await t.form(
        { actie: 'intrekken', machtiging: String(other.body.machtiging) },
        t.cookies.deelnemerA,
      )
    ).status,
    404,
  );
  assert.equal((await t.dash('GET', '/v1/dash/mij')).body.id, t.person);
  for (const path of [
    'backup',
    'personen',
    'paginas',
    'meldingen',
    'mijn-mailinstellingen',
    'escalaties',
  ])
    assert.equal((await t.dash('GET', `/v1/${path}`)).status, 404, path);

  await t.owner('PATCH', `/v1/personen/${t.person}`, { eigenaar: false });
  assert.equal((await t.dash('GET', `/v1/taken/${t.ids.taakB}`)).status, 404);
  assert.equal((await t.dash('GET', '/v1/dash/escalaties')).status, 403);
  assert.deepEqual(
    (await t.dash('GET', '/v1/projecten')).body.map((p: { slug: string }) => p.slug),
    ['a'],
  );

  const path = `/v1/taken/${t.ids.taakA}`;
  const task = (await t.dash('GET', path)).body;
  const pending = parked(
    t.app,
    'PATCH',
    path,
    {
      authorization: `Bearer ${t.token}`,
      'if-match': `"${task.revisie}"`,
    },
    { titel: 'Mag niet worden opgeslagen' },
  );
  assert.equal((await t.form({ actie: 'intrekken', machtiging: String(t.grant) })).status, 303);
  assert.equal((await pending.finish()).status, 401);
  assert.equal(
    (await t.dash('GET', path, undefined, { cookie: t.cookies.beheerderA })).status,
    401,
  );
  const second = t.as({ bearer: other.body.token });
  assert.equal((await second('GET', path)).status, 200);
  run(t.db, 'UPDATE personen SET subject = NULL WHERE id = ?', t.person);
  run(t.db, "UPDATE personen SET subject = 'sub-beheer-a' WHERE id = ?", t.person);
  assert.equal((await second('GET', path)).status, 401);
});

test('Dash: taken en geschiedenis blijven consistent bij Camp-wijzigingen en herhaalde opdrachten', async () => {
  const t = await fixture();
  const make = {
    project: 'a',
    titel: 'Concept beoordelen',
    toegewezen_aan: t.people.deelnemerA.id,
    deadline: '2026-12-07',
  };
  const createKey = { 'idempotency-key': randomUUID() };
  const [created, repeated] = await Promise.all([
    t.dash('POST', '/v1/taken', make, createKey),
    t.dash('POST', '/v1/taken', make, createKey),
  ]);
  assert.equal(created.status, 201);
  assert.equal(repeated.body.id, created.body.id);
  assert.equal(
    (await t.dash('POST', '/v1/taken', { ...make, titel: 'Andere taak' }, createKey)).status,
    409,
  );
  const path = `/v1/taken/${created.body.id}`;
  const rev = (task: { revisie: number }) => ({ 'if-match': `"${task.revisie}"` });
  const camp = await t.app.request(`/t/${created.body.id}/uitstel`, {
    method: 'POST',
    headers: { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL },
    body: new URLSearchParams({ deadline: '2026-12-09', tekst: 'Meer tijd nodig' }),
  });
  assert.equal(camp.status, 303);
  const fresh = (await t.dash('GET', path)).body;
  assert.ok(fresh.revisie > created.body.revisie);
  assert.equal(
    (await t.dash('PATCH', path, { titel: 'Oud concept' }, rev(created.body))).status,
    409,
  );
  const take = await t.dash(
    'POST',
    `${path}/uitstel-behandelen`,
    { verzoek: fresh.uitstel.id },
    rev(fresh),
  );
  assert.equal(take.body.deadline, '2026-12-09');
  assert.equal(take.body.uitstel, null);
  const shared = (await t.asDeelnemerA('GET', path)).body;
  assert.equal(shared.deadline, take.body.deadline);
  assert.equal(shared.log.at(-1).actor, `persoon:${t.person}`);
  assert.equal(shared.log.at(-1).oorsprong, 'dash');
  const campDetail = await t.app.request(`/t/${created.body.id}`, {
    headers: { cookie: t.cookies.deelnemerA },
  });
  assert.match(await campDetail.text(), /Jaap nam het uitstelverzoek over via Dash/);
  assert.equal((await t.dash('PATCH', path, { titel: 'Nieuw' })).status, 422);

  const key = { ...rev(take.body), 'idempotency-key': randomUUID() };
  const comment = await t.dash('POST', `${path}/reacties`, { tekst: 'Genoteerd' }, key);
  assert.equal(comment.status, 201);
  const retry = await t.dash('POST', `${path}/reacties`, { tekst: 'Genoteerd' }, key);
  assert.equal(retry.body.reacties.length, 1);
  // Vermelden (SAM-58) is not Dash's: the field is unknown to its comment schema.
  const mention = await t.dash(
    'POST',
    `${path}/reacties`,
    { tekst: 'Kijk mee', vermeldingen: [t.people.beheerderA.id] },
    { ...rev(take.body), 'idempotency-key': randomUUID() },
  );
  assert.equal(mention.status, 422);
  assert.match(mention.body.error, /vermeldingen/);
  // Under a page (SAM-66) Dash neither comments nor looks up names: both unknown routes.
  const page = `/v1/paginas/${t.ids.gepubliceerdA}`;
  for (const [method, url] of [
    ['GET', `${page}/reacties/vermeldingen`],
    ['POST', `${page}/reacties`],
  ] as const) {
    const res = await t.dash(method, url, method === 'POST' ? { tekst: 'Kijk mee' } : undefined);
    assert.equal(res.status, 404, url);
    assert.match(res.body.error, /^onbekende route /);
  }
  assert.equal((await t.dash('POST', `${path}/afronden`, {}, rev(take.body))).status, 409);
  const declinedRequest = await t.asDeelnemerA('POST', `${path}/uitstel`, {
    deadline: '2026-12-10',
    tekst: 'Nog een dag',
  });
  assert.equal(declinedRequest.status, 200);
  const decline = await t.dash(
    'POST',
    `${path}/uitstel-behandelen`,
    { verzoek: declinedRequest.body.uitstel.id, antwoord: 'De datum blijft staan' },
    rev(declinedRequest.body),
  );
  assert.equal(decline.body.deadline, '2026-12-09');
  assert.equal(decline.body.uitstel, null);
  const updated = await t.dash(
    'PATCH',
    path,
    { toegewezen_aan: t.person, titel: 'Beoordelen' },
    rev(decline.body),
  );
  assert.equal(updated.body.toegewezen_aan.id, t.person);
  const done = await t.dash('POST', `${path}/afronden`, {}, rev(updated.body));
  assert.equal(done.body.status, 'afgerond');
  const reopened = await t.dash(
    'POST',
    `${path}/heropenen`,
    { tekst: 'Aanvulling' },
    rev(done.body),
  );
  assert.equal(reopened.body.status, 'open');
  const dropped = await t.dash(
    'POST',
    `${path}/vervallen`,
    { tekst: 'Onderdeel vervalt' },
    rev(reopened.body),
  );
  assert.equal(dropped.body.status, 'vervallen');
  assert.equal(dropped.body.log.at(-1).gegevens.reden, 'Onderdeel vervalt');
});

test('Dash: herkoppeling, archief en escalaties met nul of meerdere taakrefs', async () => {
  const t = await fixture();
  assert.equal(
    (await t.dash('POST', '/v1/projecten', { slug: 'nieuw', naam: 'Nieuw' })).body.register_ref,
    null,
  );
  const update = (patch: object) => t.dash('PATCH', '/v1/projecten/a', patch);
  assert.equal((await update({ register_ref: 'project:onderzoek' })).status, 200);
  assert.equal((await update({ naam: 'Nieuwe naam' })).body.register_ref, 'project:onderzoek');
  assert.equal((await update({ status: 'gearchiveerd' })).body.register_ref, 'project:onderzoek');
  const projects = (await t.dash('GET', '/v1/projecten?alle=1')).body;
  assert.equal(projects.find((p: { slug: string }) => p.slug === 'a').status, 'gearchiveerd');
  assert.equal(
    (await update({ register_ref: 'project:vervolg' })).body.register_ref,
    'project:vervolg',
  );
  const tasks = await t.dash('GET', '/v1/taken?project=a&alle=1');
  assert.ok(tasks.body.some((task: { ref: string }) => task.ref === `samen:task:${t.ids.taakA}`));
  assert.equal((await update({ register_ref: null })).body.register_ref, null);

  const ctx = { db: t.db, now: t.now().toISOString(), actor: 'systeem' };
  escalate(ctx, 'afgemeld', { persoon_id: t.person }, { taken: [] });
  escalate(
    ctx,
    'mail_mislukt',
    { persoon_id: t.person },
    { taken: [t.ids.taakA, t.ids.taakB], mail: 1, fout: 'intern' },
  );
  const { body: results } = await t.dash('GET', '/v1/dash/escalaties');
  assert.equal(results[0].ref, `samen:escalatie:${results[0].id}`);
  assert.deepEqual(results[0].taken, []);
  assert.deepEqual(
    results[1].taken.map((task: { ref: string }) => task.ref),
    [t.ids.taakA, t.ids.taakB].map((id) => `samen:task:${id}`),
  );
  assert.equal(results[1].fout, undefined);
  assert.equal(
    get(t.db, 'SELECT token_hash FROM dash_machtigingen WHERE id = ?', t.grant)?.token_hash ===
      t.token,
    false,
  );
});

test('Dash leest de open concepten van de eigenaar (SAM-53), en verder niets ervan', async () => {
  const t = await fixture();
  const made = await t.owner(
    'POST',
    `/v1/taken/${t.ids.taakA}/reacties`,
    { tekst: 'Klaargezet', concept: true },
    { 'x-samen-agent': 'claude' },
  );
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const list = await t.dash('GET', '/v1/concepten');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(
    list.body.map((k: { id: number; taak: string }) => [k.id, k.taak]),
    [[made.body.id, t.ids.taakA]],
  );
  // Placing, editing and deleting stay in Camp: Dash links there.
  for (const [method, path] of [
    ['PATCH', `/v1/concepten/${made.body.id}`],
    ['POST', `/v1/concepten/${made.body.id}/plaatsen`],
    ['POST', `/v1/concepten/${made.body.id}/verwijderen`],
  ] as const)
    assert.equal((await t.dash(method, path, { tekst: 'x' })).status, 404, path);
  // The task as Dash reads it carries no concepts.
  assert.equal((await t.dash('GET', `/v1/taken/${t.ids.taakA}`)).body.concepten, undefined);
  // Once the flag is gone, so is the list.
  await t.owner('PATCH', `/v1/personen/${t.person}`, { eigenaar: false });
  assert.notEqual((await t.dash('GET', '/v1/concepten')).status, 200);
});

test('Dash leest de kwestie-sleutel van een taak, ook geërfd van de pagina (SAM-56); verder niemand', async () => {
  const t = await fixture();
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { kwestie: 'VBM-141' });
  await t.owner('PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: 'VBM-132' });
  const onder = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Onder de pagina',
      pagina: t.ids.gepubliceerdA,
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id as string;
  const verwacht: Record<string, string | null> = {
    [t.ids.taakA]: 'VBM-141',
    [onder]: 'VBM-132',
    [t.ids.taakBeheerA]: null,
    [t.ids.taakB]: null,
  };

  type Taak = { id: string; kwestie?: string | null; log?: { soort: string }[] };
  const lijst = await t.dash('GET', '/v1/taken?alle=1');
  assert.equal(lijst.status, 200, JSON.stringify(lijst.body));
  assert.deepEqual(
    Object.fromEntries((lijst.body as Taak[]).map((k) => [k.id, k.kwestie])),
    verwacht,
  );
  for (const [id, kwestie] of Object.entries(verwacht)) {
    const res = await t.dash('GET', `/v1/taken/${id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((res.body as Taak).kwestie, kwestie, id);
    // Only the key: not where it came from, and its events stay out of the log.
    assert.equal('kwestie_bron' in res.body, false);
    assert.equal(
      (res.body as Taak).log!.some((e) => e.soort === 'taak.kwestie'),
      false,
    );
  }
  assert.doesNotMatch(JSON.stringify(lijst.body), /kwestie_bron/);

  // Reading only: setting the key or filtering on it is an unknown field for the grant.
  const taakA = (await t.dash('GET', `/v1/taken/${t.ids.taakA}`)).body as { revisie: number };
  const zet = await t.dash(
    'PATCH',
    `/v1/taken/${t.ids.taakA}`,
    { kwestie: 'VBM-999' },
    { 'if-match': `"${taakA.revisie}"`, 'idempotency-key': randomUUID() },
  );
  assert.equal(zet.status, 422, JSON.stringify(zet.body));
  assert.equal((await t.dash('GET', '/v1/taken?kwestie=VBM-141')).status, 422);
  assert.equal((await t.owner('GET', `/v1/taken/${t.ids.taakA}`)).body.kwestie, 'VBM-141');

  // The same person in the app, a deelnemer and a project token get no field at all.
  const callers = {
    'eigenaar in de app': t.asBeheerderA,
    deelnemer: t.asDeelnemerA,
    projecttoken: t.asAgentA,
  };
  for (const [wie, as] of Object.entries(callers))
    for (const path of [
      '/v1/taken?alle=1&project=a',
      `/v1/taken/${t.ids.taakA}`,
      `/v1/taken/${onder}`,
    ]) {
      const res = await as('GET', path);
      assert.equal(res.status, 200, `${wie} ${path}: ${JSON.stringify(res.body)}`);
      assert.doesNotMatch(JSON.stringify(res.body), /kwestie|VBM-1/, `${wie} ${path}`);
    }

  // A grant whose person is no longer eigenaar reads it no more (he is beheerder in A).
  await t.owner('PATCH', `/v1/personen/${t.person}`, { eigenaar: false });
  for (const path of ['/v1/taken?alle=1', `/v1/taken/${t.ids.taakA}`]) {
    const res = await t.dash('GET', path);
    assert.equal(res.status, 200, path);
    assert.doesNotMatch(JSON.stringify(res.body), /kwestie|VBM-1/, path);
  }
});
