// SAM-142: what was left behind in a project, in its four groups, read with the owner token and
// with a project token; and the tool `opruim`, which is offered over stdio only.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all } from '../opslag/db.ts';
import { PROJECT_TOKEN, PUBLIC_URL, TOKEN, twoProjects } from '../testing.ts';
import { stuur } from './clientenv.ts';
import { handle, tools } from './mcp.ts';
import { opruim, Weigering, type Opruimlijst } from './opruim.ts';

const AGENT = { 'x-samen-agent': 'claude' };

/** Project a with Jaap as the eigenaar in the app, and the reading as any token gets it. */
async function world() {
  const t = await twoProjects();
  const sub = 'sub-jaap';
  const email = 'jaap@example.org';
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email })).body;
  await t.owner('PUT', `/v1/projecten/a/leden/${jaap.id}`, { rol: 'deelnemer' });
  const { session } = await t.login({ sub, email, email_verified: true });
  assert.ok(session);
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });

  const request = ((url: URL, init: RequestInit) =>
    t.app.request(url.pathname + url.search, init)) as typeof fetch;
  const env = (token: string) => ({ baseUrl: 'http://127.0.0.1:1', token, agent: undefined });
  const lijst = (token = TOKEN, project = 'a') =>
    opruim(
      (pad) => stuur(env(token), 'GET', pad, undefined, request),
      project,
      'cli',
      new Date(t.now()),
    );
  const ok = async (antwoord: Promise<{ status: number; body: any }>) => {
    const { status, body } = await antwoord;
    assert.ok(status < 300, JSON.stringify(body));
    return body;
  };
  /** A passage thread on the published page, one of them started by deelnemer A. */
  const gesprek = async (pagina: string, citaat: string): Promise<number> => {
    const { gewijzigd } = await ok(t.owner('GET', `/v1/paginas/${pagina}`));
    const start = { citaat, versie: gewijzigd, tekst: 'Klopt dit?' };
    return (await ok(t.asDeelnemerA('POST', `/v1/paginas/${pagina}/passages`, start))).id;
  };
  return { ...t, jaapInApp: t.as({ cookie: session }), request, env, lijst, ok, gesprek };
}

const ids = (l: Opruimlijst) =>
  Object.fromEntries(l.groepen.map((g) => [g.groep, g.punten.map((p) => p.gesprek ?? p.id)]));
const LEEG = {
  taken_beantwoord: [],
  taken_zonder_toegewezene: [],
  gesprekken_beantwoord: [],
  gesprekken_wachten: [],
};

test('an empty project has four empty groups; an unknown one is the refusal of the API', async () => {
  const t = await world();
  await t.owner('POST', '/v1/projecten', { slug: 'leeg', naam: 'Leeg project' });
  const leeg = await t.lijst(TOKEN, 'leeg');
  assert.deepEqual(ids(leeg), LEEG);
  assert.equal(leeg.let_op, undefined);
  await assert.rejects(t.lijst(TOKEN, 'bestaat-niet'), Weigering);
  await assert.rejects(t.lijst('fout'), { message: 'geen geldig token' });
});

test('the four groups, each point with its link, its silence and its command', async () => {
  const t = await world();
  const { ok } = t;
  const pagina = t.ids.gepubliceerdA;
  await ok(t.owner('PATCH', `/v1/paginas/${pagina}`, { tekst: 'Een alinea. Nog een regel.' }));
  const vrij = await ok(t.owner('POST', '/v1/taken', { project: 'a', titel: 'Van niemand' }));
  const uitstel = await ok(
    t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Later graag',
      toegewezen_aan: t.people.deelnemerA.id,
      deadline: '2026-12-10',
    }),
  );
  // Tasks that wait for their assignee, and threads that are closed, are no loose ends.
  const dicht = await t.gesprek(pagina, 'een regel');
  await ok(t.owner('PATCH', `/v1/paginas/${pagina}/passages/${dicht}`, { status: 'gearchiveerd' }));
  assert.deepEqual(ids(await t.lijst()), { ...LEEG, taken_zonder_toegewezene: [vrij.id] });

  t.at('2026-12-05T09:00:00.000Z');
  const wacht = await t.gesprek(pagina, 'Een alinea');
  const doorAgent = await t.gesprek(pagina, 'Nog een regel');
  const doorJaap = await t.gesprek(pagina, 'alinea');
  const antwoord = (g: number) => `/v1/paginas/${pagina}/passages/${g}/reacties`;
  await ok(t.owner('POST', antwoord(doorAgent), { tekst: 'Verwerkt.' }, AGENT));
  t.at('2026-12-06T09:00:00.000Z');
  await ok(t.jaapInApp('POST', antwoord(doorJaap), { tekst: 'Ja.' }));
  await ok(t.asDeelnemerA('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Hier is het.' }));
  t.at('2026-12-06T10:00:00.000Z');
  await ok(
    t.asDeelnemerA('POST', `/v1/taken/${uitstel.id}/uitstel`, {
      deadline: '2026-12-20',
      tekst: 'Meer tijd nodig.',
    }),
  );
  t.at('2026-12-08T08:00:00.000Z');
  // A comment on a task of nobody ends its silence, although the task itself did not change.
  await ok(t.owner('POST', `/v1/taken/${vrij.id}/reacties`, { tekst: 'Wie pakt dit?' }));

  t.at('2026-12-10T09:00:00.000Z');
  const l = await t.lijst();
  assert.equal(l.url, `${PUBLIC_URL}/p/a`);
  assert.deepEqual(ids(l), {
    taken_beantwoord: [t.ids.taakA, uitstel.id],
    taken_zonder_toegewezene: [vrij.id],
    gesprekken_beantwoord: [doorAgent, doorJaap],
    gesprekken_wachten: [wacht],
  });
  const [beantwoord, niemand, gezegd, wachten] = l.groepen.map((g) => g.punten);
  assert.deepEqual(beantwoord![0], {
    id: t.ids.taakA,
    titel: 'Taak voor deelnemer A',
    url: `${PUBLIC_URL}/t/${t.ids.taakA}`,
    stil_sinds: '2026-12-06T09:00:00.000Z',
    stil_dagen: 4,
    commando: `samen taak afronden ${t.ids.taakA}`,
  });
  // More time is settled with a date; closing the task would drop the request.
  assert.equal(beantwoord![1]!.commando, `samen taak wijzig ${uitstel.id} --deadline 2026-12-20`);
  assert.equal(niemand![0]!.stil_dagen, 2);
  assert.match(niemand![0]!.commando, new RegExp(`^samen taak wijzig ${vrij.id} --voor`));
  assert.deepEqual(gezegd![0], {
    id: pagina,
    gesprek: doorAgent,
    titel: 'Gepubliceerd in A',
    citaat: 'Nog een regel',
    url: `${PUBLIC_URL}/b/${pagina}#passage-${doorAgent}`,
    stil_sinds: '2026-12-05T09:00:00.000Z',
    stil_dagen: 5,
    commando: `samen pagina gesprek ${pagina} ${doorAgent} opgelost`,
  });
  assert.equal(
    wachten![0]!.commando,
    `samen pagina reactie ${pagina} "<antwoord>" --gesprek ${wacht}`,
  );

  // Back in concept the API takes no answer and no status, so its threads are not listed.
  await ok(t.owner('PATCH', `/v1/paginas/${pagina}`, { status: 'concept' }));
  const inConcept = ids(await t.lijst());
  assert.deepEqual(inConcept.gesprekken_beantwoord, []);
  assert.deepEqual(inConcept.gesprekken_wachten, []);
});

test('a question to the eigenaar that an agent answered is an answered task (SAM-145)', async () => {
  const t = await world();
  const vraag = await t.ok(
    t.asDeelnemerA('POST', '/v1/projecten/a/vraag', { titel: 'Mag dit weg?' }),
  );
  const antwoord = (tekst: string, beurt: string) =>
    t.ok(t.owner('POST', `/v1/taken/${vraag.id}/reacties`, { tekst, beurt }, AGENT));
  await antwoord('Ik zoek het uit.', 'meldt');
  assert.deepEqual(ids(await t.lijst()), LEEG);
  t.at('2026-12-06T09:00:00.000Z');
  await antwoord('Ja, dat mag.', 'vraagt');
  t.at('2026-12-08T09:00:00.000Z');
  for (const token of [TOKEN, PROJECT_TOKEN]) {
    const l = await t.lijst(token);
    assert.deepEqual(ids(l), { ...LEEG, taken_beantwoord: [vraag.id] });
    const [punt] = l.groepen[0]!.punten;
    assert.equal(punt!.stil_sinds, '2026-12-06T09:00:00.000Z');
    assert.equal(punt!.commando, `samen taak afronden ${vraag.id}`);
  }
});

test('a project token reads its own project, and says what it cannot see', async () => {
  const t = await world();
  const pagina = t.ids.gepubliceerdA;
  await t.ok(t.owner('PATCH', `/v1/paginas/${pagina}`, { tekst: 'Een alinea. Nog een regel.' }));
  const doorAgent = await t.gesprek(pagina, 'Een alinea');
  const doorJaap = await t.gesprek(pagina, 'Nog een regel');
  const antwoord = (g: number) => `/v1/paginas/${pagina}/passages/${g}/reacties`;
  await t.ok(t.asAgentA('POST', antwoord(doorAgent), { tekst: 'Verwerkt.' }));
  await t.ok(t.jaapInApp('POST', antwoord(doorJaap), { tekst: 'Ja.' }));
  const l = await t.lijst(PROJECT_TOKEN);
  assert.deepEqual(ids(l).gesprekken_beantwoord, [doorAgent]);
  assert.deepEqual(ids(l).gesprekken_wachten, [doorJaap]);
  assert.match(l.let_op!, /ziet niet welke persoon Jaap is/);
  await assert.rejects(t.lijst(PROJECT_TOKEN, 'b'), Weigering);
});

test('the tool opruim: stdio only, names tools instead of commands, and writes nothing', async () => {
  const t = await world();
  await t.ok(
    t.asDeelnemerA('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Hier is het.' }),
  );
  for (const publiek of ['remote', 'remote-owner'] as const)
    assert.ok(!tools(publiek).some((tool) => tool.name === 'opruim'), publiek);
  const tool = tools().find((x) => x.name === 'opruim')!;
  assert.deepEqual(tool.inputSchema.required, ['project']);
  assert.equal(tool.annotations.readOnlyHint, true);

  const roep = (args: unknown, publiek: 'stdio' | 'remote' = 'stdio') =>
    handle(
      t.env(TOKEN),
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'opruim', arguments: args },
      },
      t.request,
      () => tools(publiek),
      publiek,
    ) as Promise<any>;
  const voor = all(t.db, 'SELECT count(*) AS n FROM gebeurtenissen');
  const { result } = await roep({ project: 'a' });
  assert.ok(!result.isError, result.content[0].text);
  const [beantwoord] = JSON.parse(result.content[0].text).groepen;
  assert.equal(beantwoord.punten[0].commando, `taak_afronden {"id":"${t.ids.taakA}"}`);
  assert.deepEqual(all(t.db, 'SELECT count(*) AS n FROM gebeurtenissen'), voor);

  for (const fout of [{}, { project: 'a', onzin: 1 }, { project: '../a' }])
    assert.equal((await roep(fout)).result.isError, true, JSON.stringify(fout));
  assert.equal((await roep({ project: 'bestaat-niet' })).result.isError, true);
  assert.equal((await roep({ project: 'a' }, 'remote')).error.code, -32602);
});
