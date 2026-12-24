// SAM-53: an agent sets a reaction ready as a concept instead of placing it. Only the owner sees it; making, editing and deleting one leaves
// no event, melding, inbox item or mail; placing it gives exactly what a reaction gives.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get } from '../opslag/db.ts';
import { PUBLIC_URL, twoProjects } from '../testing.ts';

type World = Awaited<ReturnType<typeof world>>;

/** Two projects, Jaap as the person with the flag eigenaar, logged in to the app. */
async function world() {
  const t = await twoProjects();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  const { session } = await t.login({
    sub: 'sub-jaap',
    email: 'jaap@example.org',
    email_verified: true,
  });
  assert.ok(session);
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  return { ...t, jaap, asJaap: t.as({ cookie: session }), jaapCookie: session };
}

/** The agent, with Jaap's token and an agent name, as the CLI and MCP call. */
const agent = (t: World) => (method: string, path: string, body?: unknown) =>
  t.owner(method, path, body, { 'x-samen-agent': 'claude' });

/** Everything that could carry a concept to someone: events, inbox items, mails. */
const trace = (t: World) =>
  ['gebeurtenissen', 'inboxitems', 'mails', 'reacties', 'passagereacties'].map((table) =>
    Number(get(t.db, `SELECT count(*) AS n FROM ${table}`)!.n),
  );

const html = async (t: World, path: string, cookie: string) => {
  const res = await t.app.request(PUBLIC_URL + path, { headers: { cookie } });
  assert.equal(res.status, 200, path);
  return res.text();
};

test('a concept on a task is invisible to everyone but the owner and leaves no trace', async () => {
  const t = await world();
  const taak = t.ids.taakA;
  await t.owner('PATCH', `/v1/taken/${taak}`, { kwestie: 'VBM-132' });
  const voor = trace(t);
  const stand = (await t.asDeelnemerA('GET', '/v1/mijn-meldingen/stand')).body;
  const meldingenNa = (await t.owner('GET', '/v1/meldingen')).body.tot;

  const made = await agent(t)('POST', `/v1/taken/${taak}/reacties`, {
    tekst: 'Dat zeggen we toe voor vrijdag.',
    concept: true,
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.soort, 'taak');
  assert.equal(made.body.taak, taak);
  assert.equal(made.body.project, 'a');
  assert.equal(made.body.kwestie, 'VBM-132');
  assert.equal(made.body.auteur, 'agent:claude');
  assert.equal(made.body.leeftijd_uren, 0);
  assert.equal(made.body.url, `${PUBLIC_URL}/t/${taak}#concept-${made.body.id}`);

  // Nothing left the concept table: no event, inbox item, mail or reaction.
  assert.deepEqual(trace(t), voor);
  assert.deepEqual((await t.asDeelnemerA('GET', '/v1/mijn-meldingen/stand')).body, stand);
  assert.deepEqual((await t.owner('GET', `/v1/meldingen?na=${meldingenNa}`)).body.meldingen, []);

  // Neither the assignee, a beheerder nor a project token sees it, in the API or the app.
  for (const as of [t.asDeelnemerA, t.asBeheerderA, t.asAgentA]) {
    const seen = await as('GET', `/v1/taken/${taak}`);
    assert.equal(seen.status, 200);
    assert.equal(seen.body.concepten, undefined);
    assert.deepEqual(seen.body.reacties, []);
    assert.doesNotMatch(JSON.stringify(seen.body), /toegezegd|toe voor vrijdag/);
  }
  for (const cookie of [t.cookies.deelnemerA, t.cookies.beheerderA])
    assert.doesNotMatch(await html(t, `/t/${taak}`, cookie), /toe voor vrijdag|concept-tekst/);

  // The owner: in the task over the API, and in the app, marked as set ready by the agent.
  const owner = await t.owner('GET', `/v1/taken/${taak}`);
  assert.deepEqual(
    owner.body.concepten.map((k: { id: number }) => k.id),
    [made.body.id],
  );
  const app = await t.asJaap('GET', `/v1/taken/${taak}`);
  assert.equal(app.body.concepten[0].tekst, 'Dat zeggen we toe voor vrijdag.');
  const page = await html(t, `/t/${taak}`, t.jaapCookie);
  assert.match(page, /Klaargezette concepten/);
  assert.match(page, /klaargezet door Jaap \(agent claude\)/);
  assert.match(page, new RegExp(`action="/t/${taak}/concepten/${made.body.id}/plaatsen"`));
});

test('placing a concept gives exactly the melding of a reaction; deleting one leaves nothing', async () => {
  const t = await world();
  const taak = t.ids.taakA;
  await t.owner('PATCH', `/v1/taken/${taak}`, { kwestie: 'VBM-132' });
  const make = async (tekst: string) =>
    (await agent(t)('POST', `/v1/taken/${taak}/reacties`, { tekst, concept: true })).body
      .id as number;
  const weg = await make('Weg ermee');
  const blijft = await make('Eerste versie');
  const na = (await t.owner('GET', '/v1/meldingen')).body.tot;
  const voor = trace(t);
  const standVoor = (await t.asDeelnemerA('GET', '/v1/mijn-meldingen/stand')).body;

  // Edit and delete: still nothing outside the table.
  const edited = await agent(t)('PATCH', `/v1/concepten/${blijft}`, { tekst: 'Tweede versie' });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.tekst, 'Tweede versie');
  assert.equal((await t.asJaap('POST', `/v1/concepten/${weg}/verwijderen`)).status, 200);
  assert.deepEqual(trace(t), voor);
  assert.equal((await t.owner('POST', `/v1/concepten/${weg}/plaatsen`, {})).status, 404);

  // The agent places it (Jaap asked): an ordinary reaction by whoever places it, with the
  // melding such a reaction gives. Placed by Jaap himself it would be his own reaction, which
  // is no melding for him; the app test below covers that route.
  const placed = await agent(t)('POST', `/v1/concepten/${blijft}/plaatsen`, {});
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  assert.equal(placed.body.taak, taak);
  const { reacties } = (await t.asDeelnemerA('GET', `/v1/taken/${taak}`)).body;
  assert.deepEqual(
    reacties.map((r: { auteur: string; tekst: string }) => [r.auteur, r.tekst]),
    [['agent:claude', 'Tweede versie']],
  );
  const { meldingen } = (await t.owner('GET', `/v1/meldingen?na=${na}`)).body;
  assert.equal(meldingen.length, 1, JSON.stringify(meldingen));
  assert.equal(meldingen[0].soort, 'reactie');
  assert.equal(meldingen[0].kwestie, 'VBM-132');
  assert.equal(meldingen[0].tekst, 'Tweede versie');
  const standNa = (await t.asDeelnemerA('GET', '/v1/mijn-meldingen/stand')).body;
  assert.notDeepEqual(standNa, standVoor);
  assert.deepEqual((await t.owner('GET', '/v1/concepten')).body, []);

  // The same as a reaction placed directly: one taak.reactie event, nothing else.
  const soorten = (from: number) =>
    (
      t.db.prepare('SELECT soort FROM gebeurtenissen WHERE id > ? ORDER BY id').all(from) as {
        soort: string;
      }[]
    ).map((r) => r.soort);
  assert.deepEqual(soorten(voor[0]!), ['taak.reactie']);
});

test('the list of open concepts: oldest first, with page, passage, project, kwestie and age', async () => {
  const t = await world();
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  const versie = (await t.owner('PATCH', pagina, { tekst: 'Het park was een eigen gebied.' })).body
    .gewijzigd;
  await t.owner('PATCH', pagina, { kwestie: 'VBM-132' });
  const thread = await t.asDeelnemerA('POST', `${pagina}/passages`, {
    citaat: 'eigen gebied',
    versie,
    tekst: 'Sinds wanneer?',
  });
  assert.equal(thread.status, 201, JSON.stringify(thread.body));
  const op = await agent(t)('POST', `${pagina}/reacties`, { tekst: 'Op de pagina', concept: true });
  assert.equal(op.status, 201, JSON.stringify(op.body));
  t.at(new Date(+t.now() + 3 * 3_600_000).toISOString());
  const bij = await agent(t)('POST', `${pagina}/passages/${thread.body.id}/reacties`, {
    tekst: 'Februari 2024, maar dat bevestigen we nog',
    concept: true,
  });
  assert.equal(bij.status, 201, JSON.stringify(bij.body));
  t.at(new Date(+t.now() + 2 * 3_600_000).toISOString());

  const list = (await t.owner('GET', '/v1/concepten')).body;
  assert.deepEqual(
    list.map((k: any) => [k.soort, k.pagina, k.gesprek, k.project, k.kwestie, k.leeftijd_uren]),
    [
      ['pagina', t.ids.gepubliceerdA, null, 'a', 'VBM-132', 5],
      ['passage', t.ids.gepubliceerdA, thread.body.id, 'a', 'VBM-132', 2],
    ],
  );
  assert.equal(list[1].url, `${PUBLIC_URL}/b/${t.ids.gepubliceerdA}#concept-${bij.body.id}`);
  assert.equal(list[1].titel, 'Gepubliceerd in A');
  // The eigenaar in the app gets the same list; nobody else gets the route at all.
  assert.deepEqual((await t.asJaap('GET', '/v1/concepten')).body, list);

  // The passage concept is not in the thread for anyone, nor on the page for a deelnemer.
  const passages = (await t.asDeelnemerA('GET', `${pagina}/passages`)).body;
  assert.equal(passages[0].reacties.length, 1);
  const leesbaar = await t.asDeelnemerA('GET', pagina);
  assert.equal(leesbaar.body.concepten, undefined);
  assert.deepEqual(leesbaar.body.reacties, []);
  assert.doesNotMatch(
    await html(t, `/b/${t.ids.gepubliceerdA}`, t.cookies.deelnemerA),
    /bevestigen we nog/,
  );
  assert.match(await html(t, `/b/${t.ids.gepubliceerdA}`, t.jaapCookie), /bevestigen we nog/);

  // Placed, it is a reply in the thread.
  const placed = await t.owner('POST', `/v1/concepten/${bij.body.id}/plaatsen`, {
    tekst: 'Februari 2024',
  });
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  const na = (await t.asDeelnemerA('GET', `${pagina}/passages`)).body;
  assert.deepEqual(
    na[0].reacties.map((r: { tekst: string }) => r.tekst),
    ['Sinds wanneer?', 'Februari 2024'],
  );
});

test('only the owner reaches concepts: every other principal gets an unknown route', async () => {
  const t = await world();
  const id = (
    await agent(t)('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Geheim', concept: true })
  ).body.id;
  for (const as of [t.asDeelnemerA, t.asBeheerderA, t.asAgentA, t.asDeelnemerB]) {
    for (const [method, path, body] of [
      ['GET', '/v1/concepten'],
      ['PATCH', `/v1/concepten/${id}`, { tekst: 'Anders' }],
      ['POST', `/v1/concepten/${id}/plaatsen`, {}],
      ['POST', `/v1/concepten/${id}/verwijderen`],
    ] as const) {
      const res = await as(method, path, body);
      assert.equal(res.status, 404, `${method} ${path}: ${JSON.stringify(res.body)}`);
      assert.match(res.body.error, /^onbekende route/);
    }
    // Nor can they make one: the field is unknown outside the owner token.
    const made = await as('POST', `/v1/taken/${t.ids.taakA}/reacties`, {
      tekst: 'Probeer',
      concept: true,
    });
    assert.ok([403, 404, 422].includes(made.status), JSON.stringify(made.body));
  }
  assert.equal(Number(get(t.db, 'SELECT count(*) AS n FROM reacties')!.n), 0);
  assert.equal((await t.owner('GET', '/v1/concepten')).body[0].tekst, 'Geheim');
});

test('a concept refuses what its reaction would refuse, and a mention waits for placing', async () => {
  const t = await world();
  assert.equal(
    (
      await t.owner('POST', `/v1/paginas/${t.ids.conceptA}/reacties`, {
        tekst: 'x',
        concept: true,
      })
    ).status,
    403,
  );
  assert.equal(
    (await t.owner('POST', '/v1/taken/0000000/reacties', { tekst: 'x', concept: true })).status,
    404,
  );
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  const versie = (await t.owner('PATCH', pagina, { tekst: 'Een zin om te citeren.' })).body
    .gewijzigd;
  const thread = (
    await t.owner('POST', `${pagina}/passages`, { citaat: 'zin', versie, tekst: 'Vraag' })
  ).body;
  const mention = await t.owner('POST', `${pagina}/passages/${thread.id}/reacties`, {
    tekst: 'x',
    vermeldingen: [t.people.deelnemerA.id],
    concept: true,
  });
  assert.equal(mention.status, 422, JSON.stringify(mention.body));
  await t.owner('PATCH', `${pagina}/passages/${thread.id}`, { status: 'gearchiveerd' });
  assert.equal(
    (
      await t.owner('POST', `${pagina}/passages/${thread.id}/reacties`, {
        tekst: 'x',
        concept: true,
      })
    ).status,
    409,
  );
  assert.equal((await t.owner('PATCH', '/v1/concepten/999', { tekst: 'x' })).status, 404);
});

test('the eigenaar places, saves and deletes a concept in the app with one press each', async () => {
  const t = await world();
  const taak = t.ids.taakA;
  const make = async (tekst: string) =>
    (await agent(t)('POST', `/v1/taken/${taak}/reacties`, { tekst, concept: true })).body
      .id as number;
  const post = (path: string, form: Record<string, string>) =>
    t.app.request(PUBLIC_URL + path, {
      method: 'POST',
      headers: {
        cookie: t.jaapCookie,
        origin: PUBLIC_URL,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form).toString(),
    });
  const a = await make('Alpha');
  const b = await make('Beta');

  const saved = await post(`/t/${taak}/concepten/${a}/opslaan`, { tekst: 'Alpha aangepast' });
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get('location'), `/t/${taak}#concept-${a}`);
  const deleted = await post(`/t/${taak}/concepten/${b}/verwijderen`, { tekst: 'Beta' });
  assert.equal(deleted.status, 303);
  const placed = await post(`/t/${taak}/concepten/${a}/plaatsen`, { tekst: 'Alpha geplaatst' });
  assert.equal(placed.status, 303);
  assert.equal(placed.headers.get('location'), `/t/${taak}#reacties`);
  const reacties = (await t.asDeelnemerA('GET', `/v1/taken/${taak}`)).body.reacties;
  assert.deepEqual(
    reacties.map((r: { tekst: string }) => r.tekst),
    ['Alpha geplaatst'],
  );
  assert.deepEqual((await t.owner('GET', '/v1/concepten')).body, []);

  // An empty text is refused on the page itself, with the field to correct.
  const c = await make('Gamma');
  const empty = await post(`/t/${taak}/concepten/${c}/plaatsen`, { tekst: '  ' });
  assert.equal(empty.status, 422);
  assert.match(await empty.text(), new RegExp(`id="concept-tekst-${c}-fout"`));

  // A beheerder without the flag gets nothing for the same form.
  const other = await t.app.request(PUBLIC_URL + `/t/${taak}/concepten/${c}/plaatsen`, {
    method: 'POST',
    headers: {
      cookie: t.cookies.beheerderA,
      origin: PUBLIC_URL,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'tekst=Toch',
  });
  assert.equal(other.status, 404);
  assert.equal((await t.owner('GET', '/v1/concepten')).body.length, 1);
});

test('a concept form under another task or page gives the 404 page and leaves the concept (SAM-55)', async () => {
  const t = await world();
  const post = (path: string) =>
    t.app.request(PUBLIC_URL + path, {
      method: 'POST',
      headers: {
        cookie: t.jaapCookie,
        origin: PUBLIC_URL,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'tekst=Verkeerd',
    });
  const opTaak = (
    await agent(t)('POST', `/v1/taken/${t.ids.taakA}/reacties`, {
      tekst: 'Bij taak A',
      concept: true,
    })
  ).body.id as number;
  const opPagina = (
    await agent(t)('POST', `/v1/paginas/${t.ids.gepubliceerdA}/reacties`, {
      tekst: 'Bij pagina A',
      concept: true,
    })
  ).body.id as number;
  const paden = [
    `/t/${t.ids.taakBeheerA}/concepten/${opTaak}`,
    `/b/${t.ids.paginaB}/concepten/${opPagina}`,
    // The other kind under the same id space: a page concept through a task path and back.
    `/t/${t.ids.taakA}/concepten/${opPagina}`,
    `/b/${t.ids.gepubliceerdA}/concepten/${opTaak}`,
  ];
  const before = trace(t);
  for (const pad of paden)
    for (const action of ['plaatsen', 'opslaan', 'verwijderen']) {
      const res = await post(`${pad}/${action}`);
      assert.equal(res.status, 404, `${pad}/${action}`);
    }
  assert.deepEqual(trace(t), before);
  assert.deepEqual(
    (await t.owner('GET', '/v1/concepten')).body.map((k: { id: number; tekst: string }) => [
      k.id,
      k.tekst,
    ]),
    [
      [opTaak, 'Bij taak A'],
      [opPagina, 'Bij pagina A'],
    ],
  );

  // Under its own task and page the same forms still work.
  assert.equal((await post(`/t/${t.ids.taakA}/concepten/${opTaak}/verwijderen`)).status, 303);
  assert.equal(
    (await post(`/b/${t.ids.gepubliceerdA}/concepten/${opPagina}/verwijderen`)).status,
    303,
  );
  assert.deepEqual((await t.owner('GET', '/v1/concepten')).body, []);
});
