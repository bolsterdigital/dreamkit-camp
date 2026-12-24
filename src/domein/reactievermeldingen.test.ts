// SAM-58 and SAM-66: mentioning someone in a reaction under a task or a page. Synthetic people
// only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all } from '../opslag/db.ts';
import { createMailer } from '../mail/mailer.ts';
import { LINK_SECRET, PUBLIC_URL, twoProjects } from '../testing.ts';
import { memoryTransport } from '../mail/transport.ts';

async function world() {
  const t = await twoProjects();
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  const at = (time: string) => t.at(`2026-12-${time}Z`);
  const tick = async (time: string) => {
    at(time);
    await mailer.tick(t.now());
  };
  await tick('03T09:10:00');
  mem.sent.length = 0;
  // A second deelnemer in project A, not assigned to anything.
  const collega = (
    await t.owner('POST', '/v1/personen', { naam: 'Collega A', email: 'collega-a@example.org' })
  ).body;
  await t.owner('PUT', `/v1/projecten/a/leden/${collega.id}`, { rol: 'deelnemer' });
  const { session } = await t.login({
    sub: 'sub-collega-a',
    email: 'collega-a@example.org',
    email_verified: true,
  });
  assert.ok(session);
  const asCollega = t.as({ cookie: session });
  const task = `/v1/taken/${t.ids.taakA}`;
  const received = (email: string) => mem.sent.filter((m) => m.to.email === email);
  return { ...t, mem, tick, at, task, collega, asCollega, received };
}

const reactieCount = (t: Awaited<ReturnType<typeof world>>) =>
  all(t.db, 'SELECT id FROM reacties WHERE taak_id = ?', t.ids.taakA).length;

test('a mentioned deelnemer who is not assigned gets an inbox item and a direct mail', async () => {
  const t = await world();
  const names = await t.asDeelnemerA('GET', `${t.task}/vermeldingen?q=coll`);
  assert.equal(names.status, 200);
  assert.deepEqual(names.body, [{ id: t.collega.id, naam: 'Collega A' }]);

  t.at('03T10:00:00');
  const res = await t.asDeelnemerA('POST', `${t.task}/reacties`, {
    tekst: '@Collega A kun jij hier naar kijken?',
    vermeldingen: [t.collega.id],
  });
  assert.equal(res.status, 201);
  const reactie = res.body.reacties.at(-1);
  assert.deepEqual(reactie.vermeldingen, [{ id: t.collega.id, naam: 'Collega A' }]);

  const inbox = (await t.asCollega('GET', '/v1/mijn-meldingen')).body;
  assert.equal(inbox.ongelezen, 1);
  assert.equal(inbox.items[0].soort, 'taak.reactie');
  assert.equal(inbox.items[0].titel, 'Taak voor deelnemer A');
  assert.equal(inbox.items[0].vermeld, 1);
  const opened = await t.asCollega('POST', `/v1/mijn-meldingen/${inbox.items[0].id}/open`, {});
  assert.equal(opened.body.url, `/t/${t.ids.taakA}#reactie-${reactie.id}`);

  // Direct mail under the ordinary rules: after five quiet minutes, one mail.
  await t.tick('03T10:04:59');
  assert.equal(t.received('collega-a@example.org').length, 0);
  await t.tick('03T10:05:00');
  const [mail, ...rest] = t.received('collega-a@example.org');
  assert.equal(rest.length, 0);
  assert.equal(mail!.subject, 'Deelnemer A vermeldde je bij "Taak voor deelnemer A"');
  assert.match(mail!.text, /@Collega A kun jij hier naar kijken\?/);
  assert.match(mail!.text, new RegExp(`${PUBLIC_URL}/t/${t.ids.taakA}`));

  // From now on Collega A follows the task, like anyone who commented on it.
  t.at('03T11:00:00');
  await t.asBeheerderA('POST', `${t.task}/reacties`, { tekst: 'Een vervolg.' });
  await t.tick('03T11:05:00');
  const later = t.received('collega-a@example.org');
  assert.equal(later.length, 2);
  assert.equal(later[1]!.subject, 'Beheerder A reageerde op "Taak voor deelnemer A"');
});

test('a mention respects the mail settings of who is mentioned', async () => {
  const t = await world();
  const set = await t.asCollega('PATCH', '/v1/mijn-mailinstellingen', { niveau: 'eigen-taken' });
  assert.equal(set.status, 200);
  t.at('03T10:00:00');
  const res = await t.asDeelnemerA('POST', `${t.task}/reacties`, {
    tekst: '@Collega A ter info',
    vermeldingen: [t.collega.id],
  });
  assert.equal(res.status, 201);
  await t.tick('03T10:10:00');
  assert.equal(t.received('collega-a@example.org').length, 0);
  // The inbox still has it: the setting is about mail only.
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 1);
});

test('someone outside the project cannot be found or mentioned, and nothing is written', async () => {
  const t = await world();
  const outsider = t.people.deelnemerB;
  const names = (await t.asDeelnemerA('GET', `${t.task}/vermeldingen?q=deelnemer`)).body;
  assert.deepEqual(
    names.map((n: { naam: string }) => n.naam),
    ['Deelnemer A'],
  );
  const byId = await t.asDeelnemerA('GET', `${t.task}/vermeldingen?ids=${outsider.id}`);
  assert.deepEqual(byId.body, []);

  const before = reactieCount(t);
  const inboxB = (await t.asDeelnemerB('GET', '/v1/mijn-meldingen')).body.tot;
  for (const ask of [t.asDeelnemerA, t.asBeheerderA, t.asAgentA, t.owner]) {
    const res = await ask('POST', `${t.task}/reacties`, {
      tekst: 'Wie is dit?',
      vermeldingen: [outsider.id],
    });
    assert.equal(res.status, 422);
    assert.match(res.body.error, /een vermelding is niet beschikbaar/);
  }
  const unknown = await t.asDeelnemerA('POST', `${t.task}/reacties`, {
    tekst: 'Niemand',
    vermeldingen: [999_999],
  });
  assert.equal(unknown.status, 422);
  assert.equal(reactieCount(t), before);
  assert.equal(all(t.db, 'SELECT 1 FROM reactievermeldingen').length, 0);
  assert.equal((await t.asDeelnemerB('GET', '/v1/mijn-meldingen')).body.tot, inboxB);

  // Whoever does not see the task does not see its names either: the same 404 as unknown.
  const hidden = await t.asDeelnemerB('GET', `${t.task}/vermeldingen`);
  const none = await t.asDeelnemerB('GET', '/v1/taken/0000000/vermeldingen');
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden.body, { error: `onbekende taak ${t.ids.taakA}` });
  assert.equal(none.status, 404);
});

test('under a page in concept nobody can be mentioned until it is published', async () => {
  const t = await world();
  const taak = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Taak onder een concept',
      pagina: t.ids.conceptA,
    })
  ).body.id;
  const path = `/v1/taken/${taak}`;
  const count = () => all(t.db, 'SELECT id FROM reacties WHERE taak_id = ?', taak).length;
  assert.equal((await t.asDeelnemerA('GET', `${path}/vermeldingen`)).status, 404);
  // Only beheerders see the task, but news from a concept reaches nobody: no names offered.
  for (const ask of [t.asBeheerderA, t.owner]) {
    const names = await ask('GET', `${path}/vermeldingen?q=beheerder`);
    assert.equal(names.status, 200);
    assert.deepEqual(names.body, []);
    const byId = await ask('GET', `${path}/vermeldingen?ids=${t.people.beheerderA.id}`);
    assert.deepEqual(byId.body, []);
  }
  for (const [ask, wie] of [
    [t.asBeheerderA, t.people.beheerderA.id],
    [t.owner, t.people.beheerderA.id],
    [t.asBeheerderA, t.people.deelnemerA.id],
  ] as const) {
    const refused = await ask('POST', `${path}/reacties`, {
      tekst: 'Kijk even mee',
      vermeldingen: [wie],
    });
    assert.equal(refused.status, 422);
    assert.deepEqual(refused.body, { error: 'vermelden kan zodra de pagina gepubliceerd is' });
  }
  assert.equal(count(), 0);
  assert.equal(all(t.db, 'SELECT 1 FROM reactievermeldingen').length, 0);
  // A reaction without a mention is fine.
  const plain = await t.asBeheerderA('POST', `${path}/reacties`, { tekst: 'Zonder vermelding' });
  assert.equal(plain.status, 201);

  // Once the page is published the members see the task and can be mentioned.
  await t.owner('PATCH', `/v1/paginas/${t.ids.conceptA}`, { status: 'gepubliceerd' });
  const names = (await t.asBeheerderA('GET', `${path}/vermeldingen?q=coll`)).body;
  assert.deepEqual(names, [{ id: t.collega.id, naam: 'Collega A' }]);
  const placed = await t.asBeheerderA('POST', `${path}/reacties`, {
    tekst: '@Collega A nu wel',
    vermeldingen: [t.collega.id],
  });
  assert.equal(placed.status, 201);
  const inbox = (await t.asCollega('GET', '/v1/mijn-meldingen')).body.items;
  assert.deepEqual(
    inbox
      .filter((i: { soort: string }) => i.soort === 'taak.reactie')
      .map((i: { titel: string; vermeld: number }) => [i.titel, i.vermeld]),
    [['Taak onder een concept', 1]],
  );
});

test('the owner channel says who a reaction mentions, as the mail does', async () => {
  const t = await world();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  // The flag eigenaar needs a login first (people.ts).
  await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true });
  const flag = await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  assert.equal(flag.status, 200);
  const na = (await t.owner('GET', '/v1/meldingen')).body.tot;
  const say = async (tekst: string, vermeldingen?: number[]) => {
    const res = await t.asDeelnemerA('POST', `${t.task}/reacties`, { tekst, vermeldingen });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res;
  };
  assert.equal((await say('Gewoon een reactie')).status, 201);
  assert.equal((await say('@Collega A kijk even', [t.collega.id])).status, 201);
  assert.equal((await say('@Jaap en @Collega A', [t.collega.id, jaap.id])).status, 201);
  assert.equal(
    (await say('@Collega A en @Beheerder A', [t.collega.id, t.people.beheerderA.id])).status,
    201,
  );

  const collegaB = (
    await t.owner('POST', '/v1/personen', { naam: 'Collega B', email: 'collega-b@example.org' })
  ).body;
  await t.owner('PUT', `/v1/projecten/a/leden/${collegaB.id}`, { rol: 'deelnemer' });
  await say('Vier namen', [
    t.collega.id,
    collegaB.id,
    t.people.beheerderA.id,
    t.people.deelnemerA.id,
  ]);

  const { meldingen } = (await t.owner('GET', `/v1/meldingen?na=${na}`)).body;
  const titel = '"Taak voor deelnemer A"';
  assert.deepEqual(
    meldingen.map((m: { titel: string }) => m.titel),
    [
      `Camp: Deelnemer A reageerde op ${titel}`,
      `Camp: Deelnemer A vermeldde Collega A bij ${titel}`,
      `Camp: Deelnemer A vermeldde je bij ${titel}`,
      `Camp: Deelnemer A vermeldde Beheerder A en Collega A bij ${titel}`,
      `Camp: Deelnemer A vermeldde Beheerder A, Collega A en 2 anderen bij ${titel}`,
    ],
  );
  assert.ok(meldingen.every((m: { soort: string }) => m.soort === 'reactie'));
});

test('a project token can mention a member; mentions go with a withdrawn reaction', async () => {
  const t = await world();
  t.at('03T10:00:00');
  const res = await t.asAgentA('POST', `${t.task}/reacties`, {
    tekst: '@Collega A graag een blik',
    vermeldingen: [t.collega.id, t.collega.id],
  });
  assert.equal(res.status, 201);
  const reactie = res.body.reacties.at(-1);
  assert.deepEqual(reactie.vermeldingen, [{ id: t.collega.id, naam: 'Collega A' }]);
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 1);

  const own = await t.asDeelnemerA('POST', `${t.task}/reacties`, {
    tekst: '@Collega A toch niet',
    vermeldingen: [t.collega.id],
  });
  const mine = own.body.reacties.at(-1);
  const withdrawn = await t.asDeelnemerA('POST', `${t.task}/reacties/${mine.id}/intrekken`, {});
  assert.equal(withdrawn.status, 200);
  const after = (await t.asDeelnemerA('GET', t.task)).body.reacties;
  assert.deepEqual(after.find((r: { id: number }) => r.id === mine.id).vermeldingen, []);
  // The inbox item of the withdrawn reaction is gone; the project token's stays.
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 1);
});

test('a concept mentions nobody, also not once it is placed', async () => {
  const t = await world();
  const refused = await t.owner('POST', `${t.task}/reacties`, {
    tekst: 'Voorstel',
    concept: true,
    vermeldingen: [t.collega.id],
  });
  assert.equal(refused.status, 422);
  assert.match(refused.body.error, /een concept vermeldt niemand/);
  const concept = await t.owner('POST', `${t.task}/reacties`, {
    tekst: '@Collega A voorstel',
    concept: true,
  });
  assert.equal(concept.status, 201);
  const placed = await t.owner('POST', `/v1/concepten/${concept.body.id}/plaatsen`, {});
  assert.equal(placed.status, 201);
  const reactie = (await t.owner('GET', t.task)).body.reacties.at(-1);
  assert.equal(reactie.tekst, '@Collega A voorstel');
  assert.deepEqual(reactie.vermeldingen, []);
  assert.equal(all(t.db, 'SELECT 1 FROM reactievermeldingen').length, 0);
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 0);
});

// ------------------------------------------------------------------ under a page (SAM-66)

const paginaReacties = (t: Awaited<ReturnType<typeof world>>) =>
  all(t.db, 'SELECT id FROM reacties WHERE pagina_id = ?', t.ids.gepubliceerdA).length;

test('a mentioned member who does not follow the page gets an inbox item and a direct mail', async () => {
  const t = await world();
  const page = `/v1/paginas/${t.ids.gepubliceerdA}`;
  // Before the mention Collega A does not follow the page: a reaction does not reach them.
  t.at('03T09:30:00');
  const plain = await t.asDeelnemerA('POST', `${page}/reacties`, { tekst: 'Eerste gedachte' });
  assert.equal(plain.status, 201);
  await t.tick('03T09:40:00');
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 0);
  assert.equal(t.received('collega-a@example.org').length, 0);

  const names = await t.asDeelnemerA('GET', `${page}/reacties/vermeldingen?q=coll`);
  assert.equal(names.status, 200);
  assert.deepEqual(names.body, [{ id: t.collega.id, naam: 'Collega A' }]);
  t.at('03T10:00:00');
  const res = await t.asDeelnemerA('POST', `${page}/reacties`, {
    tekst: '@Collega A wat vind jij?',
    vermeldingen: [t.collega.id],
  });
  assert.equal(res.status, 201);
  const reactie = (await t.asDeelnemerA('GET', page)).body.reacties.at(-1);
  assert.deepEqual(reactie.vermeldingen, [{ id: t.collega.id, naam: 'Collega A' }]);

  const inbox = (await t.asCollega('GET', '/v1/mijn-meldingen')).body;
  assert.equal(inbox.ongelezen, 1);
  assert.equal(inbox.items[0].soort, 'pagina.reactie');
  assert.equal(inbox.items[0].titel, 'Gepubliceerd in A');
  assert.equal(inbox.items[0].vermeld, 1);
  const opened = await t.asCollega('POST', `/v1/mijn-meldingen/${inbox.items[0].id}/open`, {});
  assert.equal(opened.body.url, `/b/${t.ids.gepubliceerdA}#reactie-${reactie.id}`);

  // Direct mail under the ordinary rules: after five quiet minutes, one mail.
  await t.tick('03T10:04:59');
  assert.equal(t.received('collega-a@example.org').length, 0);
  await t.tick('03T10:05:00');
  const [mail, ...rest] = t.received('collega-a@example.org');
  assert.equal(rest.length, 0);
  assert.equal(mail!.subject, 'Deelnemer A vermeldde je bij "Gepubliceerd in A"');
  assert.match(mail!.text, /@Collega A wat vind jij\?/);
  assert.match(mail!.text, new RegExp(`${PUBLIC_URL}/b/${t.ids.gepubliceerdA}`));

  // From now on Collega A follows the page, like anyone who commented on it.
  t.at('03T11:00:00');
  await t.asBeheerderA('POST', `${page}/reacties`, { tekst: 'Een vervolg.' });
  await t.tick('03T11:05:00');
  const later = t.received('collega-a@example.org');
  assert.equal(later.length, 2);
  assert.equal(later[1]!.subject, 'Beheerder A reageerde op "Gepubliceerd in A"');
});

test('under a page nobody outside the project can be found or mentioned, and nothing is written', async () => {
  const t = await world();
  const page = `/v1/paginas/${t.ids.gepubliceerdA}`;
  const outsider = t.people.deelnemerB;
  // Who sees the page, not the wider circle of a passage conversation.
  const names = (await t.asDeelnemerA('GET', `${page}/reacties/vermeldingen?q=deelnemer`)).body;
  assert.deepEqual(
    names.map((n: { naam: string }) => n.naam),
    ['Deelnemer A'],
  );
  const byId = await t.asDeelnemerA('GET', `${page}/reacties/vermeldingen?ids=${outsider.id}`);
  assert.deepEqual(byId.body, []);

  const before = paginaReacties(t);
  const inboxB = (await t.asDeelnemerB('GET', '/v1/mijn-meldingen')).body.tot;
  for (const ask of [t.asDeelnemerA, t.asBeheerderA, t.asAgentA, t.owner]) {
    const res = await ask('POST', `${page}/reacties`, {
      tekst: 'Wie is dit?',
      vermeldingen: [outsider.id],
    });
    assert.equal(res.status, 422);
    assert.match(res.body.error, /een vermelding is niet beschikbaar/);
  }
  const unknown = await t.asDeelnemerA('POST', `${page}/reacties`, {
    tekst: 'Niemand',
    vermeldingen: [999_999],
  });
  assert.equal(unknown.status, 422);
  assert.equal(paginaReacties(t), before);
  assert.equal(all(t.db, 'SELECT 1 FROM reactievermeldingen').length, 0);
  assert.equal((await t.asDeelnemerB('GET', '/v1/mijn-meldingen')).body.tot, inboxB);

  // Whoever does not see the page does not see its names either: the same 404 as unknown.
  const hidden = await t.asDeelnemerB('GET', `${page}/reacties/vermeldingen`);
  const none = await t.asDeelnemerB('GET', '/v1/paginas/0000000/reacties/vermeldingen');
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden.body, { error: `onbekende pagina ${t.ids.gepubliceerdA}` });
  assert.equal(none.status, 404);
  assert.deepEqual(none.body, { error: 'onbekende pagina 0000000' });
});

test('a page in concept offers no names and takes no reaction; published it does', async () => {
  const t = await world();
  const page = `/v1/paginas/${t.ids.conceptA}`;
  assert.equal((await t.asDeelnemerA('GET', `${page}/reacties/vermeldingen`)).status, 404);
  for (const ask of [t.asBeheerderA, t.owner]) {
    const names = await ask('GET', `${page}/reacties/vermeldingen?q=beheerder`);
    assert.equal(names.status, 200);
    assert.deepEqual(names.body, []);
    const byId = await ask('GET', `${page}/reacties/vermeldingen?ids=${t.people.beheerderA.id}`);
    assert.deepEqual(byId.body, []);
    // A page in concept takes no reaction at all (reacties.ts): that refusal comes first.
    const refused = await ask('POST', `${page}/reacties`, {
      tekst: 'Kijk even mee',
      vermeldingen: [t.people.beheerderA.id],
    });
    assert.equal(refused.status, 403);
    assert.deepEqual(refused.body, { error: 'op een concept kun je niet reageren' });
  }
  assert.equal(all(t.db, 'SELECT 1 FROM reactievermeldingen').length, 0);

  await t.owner('PATCH', page, { status: 'gepubliceerd' });
  const names = (await t.asBeheerderA('GET', `${page}/reacties/vermeldingen?q=coll`)).body;
  assert.deepEqual(names, [{ id: t.collega.id, naam: 'Collega A' }]);
  const placed = await t.asBeheerderA('POST', `${page}/reacties`, {
    tekst: '@Collega A nu wel',
    vermeldingen: [t.collega.id],
  });
  assert.equal(placed.status, 201);
  const inbox = (await t.asCollega('GET', '/v1/mijn-meldingen')).body.items;
  assert.deepEqual(
    inbox
      .filter((i: { soort: string }) => i.soort === 'pagina.reactie')
      .map((i: { titel: string; vermeld: number }) => [i.titel, i.vermeld]),
    [['Concept in A', 1]],
  );
});

test('under a page a concept mentions nobody, and mentions go with a withdrawn reaction', async () => {
  const t = await world();
  const page = `/v1/paginas/${t.ids.gepubliceerdA}`;
  const refused = await t.owner('POST', `${page}/reacties`, {
    tekst: 'Voorstel',
    concept: true,
    vermeldingen: [t.collega.id],
  });
  assert.equal(refused.status, 422);
  assert.match(refused.body.error, /een concept vermeldt niemand/);
  const concept = await t.owner('POST', `${page}/reacties`, {
    tekst: '@Collega A voorstel',
    concept: true,
  });
  assert.equal(concept.status, 201);
  assert.equal(
    (await t.owner('POST', `/v1/concepten/${concept.body.id}/plaatsen`, {})).status,
    201,
  );
  assert.deepEqual((await t.owner('GET', page)).body.reacties.at(-1).vermeldingen, []);
  assert.equal(all(t.db, 'SELECT 1 FROM reactievermeldingen').length, 0);
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 0);

  // A project token can mention a member; withdrawing the reaction takes the mention along.
  const agent = await t.asAgentA('POST', `${page}/reacties`, {
    tekst: '@Collega A graag een blik',
    vermeldingen: [t.collega.id, t.collega.id],
  });
  assert.equal(agent.status, 201);
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 1);
  await t.asDeelnemerA('POST', `${page}/reacties`, {
    tekst: '@Collega A toch niet',
    vermeldingen: [t.collega.id],
  });
  const mine = (await t.asDeelnemerA('GET', page)).body.reacties.at(-1);
  assert.deepEqual(mine.vermeldingen, [{ id: t.collega.id, naam: 'Collega A' }]);
  const withdrawn = await t.asDeelnemerA('POST', `${page}/reacties/${mine.id}/intrekken`, {});
  assert.equal(withdrawn.status, 200);
  const after = (await t.asDeelnemerA('GET', page)).body.reacties;
  assert.deepEqual(after.find((r: { id: number }) => r.id === mine.id).vermeldingen, []);
  // The inbox item of the withdrawn reaction is gone; the project token's stays.
  assert.equal((await t.asCollega('GET', '/v1/mijn-meldingen')).body.ongelezen, 1);
});

test('the owner channel says who a reaction under a page with a kwestie mentions', async () => {
  const t = await world();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true });
  assert.equal((await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true })).status, 200);
  const page = `/v1/paginas/${t.ids.gepubliceerdA}`;
  // A page reaction reaches the owner's channel through a kwestie (SAM-52), with `paginas=1`.
  assert.equal((await t.owner('PATCH', page, { kwestie: 'VBM-132' })).status, 200);
  const na = (await t.owner('GET', '/v1/meldingen?paginas=1')).body.tot;
  for (const [tekst, vermeldingen] of [
    ['Gewoon een reactie', undefined],
    ['@Collega A kijk even', [t.collega.id]],
    ['@Jaap ook jij', [jaap.id]],
  ] as const) {
    const res = await t.asDeelnemerA('POST', `${page}/reacties`, { tekst, vermeldingen });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  }
  const { meldingen } = (await t.owner('GET', `/v1/meldingen?paginas=1&na=${na}`)).body;
  const titel = '"Gepubliceerd in A"';
  assert.deepEqual(
    meldingen.map((m: { titel: string }) => m.titel),
    [
      `Camp: VBM-132 · Deelnemer A reageerde op ${titel}`,
      `Camp: VBM-132 · Deelnemer A vermeldde Collega A bij ${titel}`,
      `Camp: VBM-132 · Deelnemer A vermeldde je bij ${titel}`,
    ],
  );
});
