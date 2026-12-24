import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded, twoProjects } from '../testing.ts';

test("pagina's: create, list without the text, detail with tasks and progress", async () => {
  const { call, deelnemer } = await seeded();
  const made = await call('POST', '/v1/paginas', {
    project: 'proef',
    titel: 'Ontwerpronde',
    tekst: '# Wat we vragen\n\nDrie schetsen.',
    klaar_als: 'drie schetsen staan in de map',
  });
  assert.equal(made.status, 201);
  assert.match(made.body.id, /^[0-9a-f]{7}$/);
  assert.equal(made.body.status, 'concept');
  const id = made.body.id;

  const a = await call('POST', '/v1/taken', {
    project: 'proef',
    titel: 'Schets 1',
    pagina: id,
    toegewezen_aan: deelnemer.id,
  });
  await call('POST', '/v1/taken', { project: 'proef', titel: 'Schets 2', pagina: id });
  await call('POST', `/v1/taken/${a.body.id}/afronden`);

  const list = (await call('GET', '/v1/paginas?project=proef')).body;
  assert.equal(list.length, 1);
  assert.equal(list[0].tekst, undefined);

  const detail = (await call('GET', `/v1/paginas/${id}`)).body;
  assert.equal(detail.tekst, '# Wat we vragen\n\nDrie schetsen.');
  assert.equal(detail.taken.length, 2);
  assert.deepEqual(detail.voortgang, { afgerond: 1, open: 1 });
});

test("pagina's: a status change is its own event; unknown and malformed ids are refused", async () => {
  const { call } = await seeded();
  const { id } = (await call('POST', '/v1/paginas', { project: 'proef', titel: 'B' })).body;
  const published = await call('PATCH', `/v1/paginas/${id}`, {
    status: 'gepubliceerd',
    tekst: 'nieuw',
  });
  assert.equal(published.body.status, 'gepubliceerd');
  const log = (await call('GET', `/v1/gebeurtenissen?pagina=${id}`)).body;
  assert.deepEqual(
    log.map((e: any) => [e.soort, e.gegevens]),
    [
      ['pagina.aangemaakt', { soort: 'briefing', titel: 'B', status: 'concept' }],
      ['pagina.gepubliceerd', { status: 'gepubliceerd', tekst: 'gewijzigd' }],
    ],
  );
  assert.equal((await call('GET', '/v1/paginas/abcdef0')).status, 404);
  assert.equal((await call('GET', '/v1/paginas/nee')).status, 422);
  assert.equal((await call('PATCH', `/v1/paginas/${id}`, { status: 'weg' })).status, 422);
  assert.equal((await call('POST', '/v1/paginas', { project: 'nee', titel: 'B' })).status, 404);
});

test("pagina's: a soort, an auteur, a filter on soort; the old /v1/briefings is gone", async () => {
  const { call } = await seeded();
  const briefing = (await call('POST', '/v1/paginas', { project: 'proef', titel: 'B' })).body;
  assert.equal(briefing.soort, 'briefing');
  assert.equal(briefing.auteur, 'eigenaar');
  const notitie = await call(
    'POST',
    '/v1/paginas',
    { project: 'proef', soort: 'notitie', titel: 'N', status: 'gepubliceerd' },
    { 'x-samen-agent': 'claude' },
  );
  assert.equal(notitie.status, 201);
  assert.equal(notitie.body.soort, 'notitie');
  assert.equal(notitie.body.auteur, 'agent:claude');

  const ids = async (q: string) =>
    (await call('GET', `/v1/paginas${q}`)).body.map((p: any) => p.id);
  assert.deepEqual(await ids('?soort=notitie'), [notitie.body.id]);
  assert.deepEqual(await ids('?project=proef&soort=briefing'), [briefing.id]);
  assert.deepEqual(await ids('?soort=plan'), []);
  assert.equal((await call('GET', '/v1/paginas?soort=roman')).status, 422);
  assert.equal(
    (await call('POST', '/v1/paginas', { project: 'proef', soort: 'roman', titel: 'R' })).status,
    422,
  );

  // A change of soort is an ordinary change, and the log says so.
  const plan = await call('PATCH', `/v1/paginas/${notitie.body.id}`, { soort: 'plan' });
  assert.equal(plan.body.soort, 'plan');
  const log = (await call('GET', `/v1/gebeurtenissen?pagina=${notitie.body.id}`)).body;
  assert.deepEqual(log.at(-1).soort, 'pagina.gewijzigd');
  assert.deepEqual(log.at(-1).gegevens, { soort: 'plan' });

  for (const [method, path] of [
    ['GET', '/v1/briefings'],
    ['POST', '/v1/briefings'],
    ['GET', `/v1/briefings/${briefing.id}`],
  ] as const)
    assert.equal((await call(method, path, method === 'POST' ? {} : undefined)).status, 404);
});

test('saving a samen:taak of another project is refused like an unknown id, on every path', async () => {
  const { owner, asBeheerderA, asAgentA, ids } = await twoProjects();
  const block = (id: string) => `Zie:\n\n\`\`\`samen:taak\n${id}\n\`\`\`\n`;
  const unknown = 'fffffff';
  for (const who of [owner, asBeheerderA, asAgentA]) {
    for (const veld of ['tekst', 'klaar_als']) {
      const refusals = [];
      for (const id of [ids.taakB, unknown]) {
        const made = await who('POST', '/v1/paginas', {
          project: 'a',
          titel: 'Met blok',
          [veld]: block(id),
        });
        const patched = await who('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
          [veld]: block(id),
        });
        assert.equal(made.status, 422);
        assert.equal(patched.status, 422);
        refusals.push([made.body.error, patched.body.error]);
      }
      assert.deepEqual(refusals[0], refusals[1]);
      const fout = `${veld}: samen:taak: Een taakblok verwijst naar een taak die je niet kunt zien. Haal het blok weg of vraag de beheerder.`;
      assert.deepEqual(refusals[0], [fout, fout]);
    }
    // A task of the page's own project is fine.
    const ok = await who('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, { tekst: block(ids.taakA) });
    assert.equal(ok.status, 200);
  }
  // Nothing was saved by the refusals.
  const list = (await owner('GET', '/v1/paginas?project=a')).body;
  assert.equal(list.length, 2);
});

test('saving an unknown block or content its schema refuses is a 422 with the reason', async () => {
  const { owner, ids } = await twoProjects();
  const patch = (tekst: string) => owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, { tekst });
  const grafiek = await patch('```samen:grafiek\nx: 1\n```');
  assert.equal(grafiek.status, 422);
  assert.equal(grafiek.body.error, 'tekst: samen:grafiek: onbekend blok');
  const lijst = await patch('```samen:takenlijst\nstatus: misschien\n```');
  assert.equal(lijst.status, 422);
  assert.match(lijst.body.error, /^tekst: samen:takenlijst: status: /);
  // Ordinary code blocks and a samen: in running text are no blocks.
  const plain = await patch('```js\nalert(1)\n```\n\nSchrijf `samen:taak` in een blok.');
  assert.equal(plain.status, 200);
  // A patch that leaves the text alone does not weigh its blocks again.
  assert.equal(
    (await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, { titel: 'Nieuw' })).status,
    200,
  );
});

test('a deelnemer is refused on a page of his project before any block is weighed', async () => {
  const { asDeelnemerA, asDeelnemerB, ids } = await twoProjects();
  const tekst = '```samen:taak\nfffffff\n```';
  const own = await asDeelnemerA('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, { tekst });
  assert.equal(own.status, 403);
  const other = await asDeelnemerB('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, { tekst });
  assert.equal(other.status, 404);
  assert.equal(other.body.error, `onbekende pagina ${ids.gepubliceerdA}`);
});
