import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seeded, setup, TOKEN } from '../testing.ts';

test('a new task: id, stable ref and page URL, assignee, links, log line', async () => {
  const { call, deelnemer } = await seeded();
  const res = await call('POST', '/v1/taken', {
    project: 'proef',
    titel: 'Lever de teksten aan',
    beschrijving: 'Voor de **homepage**.',
    toegewezen_aan: 'deel@example.org',
    deadline: '2026-12-10',
    links: ['https://example.org/map'],
  });
  assert.equal(res.status, 201);
  const t = res.body;
  assert.match(t.id, /^[0-9a-f]{7}$/);
  assert.equal(t.ref, `samen:task:${t.id}`);
  assert.equal(t.url, `https://camp.dreamkit.eu/t/${t.id}`);
  assert.equal(t.status, 'open');
  assert.equal(t.herinneren, 'standaard');
  assert.deepEqual(t.toegewezen_aan, {
    id: deelnemer.id,
    naam: 'Deelnemer',
    email: 'deel@example.org',
  });
  assert.deepEqual(t.links, ['https://example.org/map']);
  assert.deepEqual(t.reacties, []);
  assert.deepEqual(
    t.log.map((e: any) => [e.actor, e.soort, e.persoon_id]),
    [['eigenaar', 'taak.aangemaakt', deelnemer.id]],
  );
});

test('a new task refuses what does not fit: non-member, foreign briefing, bad input', async () => {
  const { call } = await seeded();
  const outsider = (
    await call('POST', '/v1/personen', { naam: 'Buiten', email: 'buiten@example.org' })
  ).body;
  await call('POST', '/v1/projecten', { slug: 'ander', naam: 'Ander' });
  const foreign = (await call('POST', '/v1/paginas', { project: 'ander', titel: 'Elders' })).body;

  const cases: [unknown, number][] = [
    [{ project: 'proef', titel: 'X', toegewezen_aan: outsider.id }, 422],
    [{ project: 'proef', titel: 'X', toegewezen_aan: 'niemand@example.org' }, 404],
    [{ project: 'proef', titel: 'X', pagina: foreign.id }, 422],
    [{ project: 'proef', titel: 'X', pagina: 'abcdef0' }, 404],
    [{ project: 'proef', titel: 'X', deadline: '2026-02-30' }, 422],
    [{ project: 'proef', titel: 'X', links: ['javascript:alert(1)'] }, 422],
    [{ project: 'proef', titel: 'X', links: ['https://user:pw@example.org'] }, 422],
    [{ project: 'proef', titel: '' }, 422],
    [{ project: 'proef', titel: 'X', herinneren: 'altijd' }, 422],
    [{ project: 'nee', titel: 'X' }, 404],
  ];
  for (const [body, status] of cases)
    assert.equal((await call('POST', '/v1/taken', body)).status, status, JSON.stringify(body));
  assert.deepEqual((await call('GET', '/v1/taken?alle=1')).body, []);
});

test('an invalid body is refused in one Dutch line, also an oversized collection', async () => {
  const { app, call } = await seeded();
  const cases: [unknown, string][] = [
    [{ titel: 'X' }, 'project: ontbreekt'],
    [{ project: 'proef', titel: 5 }, 'titel: Ongeldige invoer: verwacht string, ontving getal'],
    [{ project: 'proef', titel: 'X', onzin: 1 }, 'onbekend veld onzin'],
    [
      { project: 'proef', titel: 'x'.repeat(501) },
      'titel: Te lang: verwacht dat string <=500 tekens heeft',
    ],
    [['proef'], 'Ongeldige invoer: verwacht object, ontving array'],
    // Within the 1 MB body limit, far over the 20 links a task may carry (GHSA-mrhx-c7xc-m3w5).
    [
      { project: 'proef', titel: 'X', links: Array(60_000).fill('https://a.nl') },
      'links: Te groot: verwacht dat array <=20 elementen heeft',
    ],
  ];
  for (const [body, line] of cases) {
    const res = await call('POST', '/v1/taken', body);
    assert.equal(res.status, 422, line);
    assert.deepEqual(res.body, { error: line });
  }
  const notJson = await app.request('/v1/taken', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: '{"project": "proef",',
  });
  assert.equal(notJson.status, 422);
  assert.deepEqual(await notJson.json(), { error: 'body is geen geldige JSON' });
  assert.deepEqual((await call('GET', '/v1/taken?alle=1')).body, []);
});

test('the list: open work by nearest deadline, filters by project, person, status, briefing', async () => {
  const { call, deelnemer, beheerder } = await seeded();
  const make = async (titel: string, extra: object = {}) =>
    (await call('POST', '/v1/taken', { project: 'proef', titel, ...extra })).body.id;
  const geen = await make('Geen deadline');
  const later = await make('Later', { deadline: '2026-12-20', toegewezen_aan: deelnemer.id });
  const eerst = await make('Eerst', { deadline: '2026-12-05', toegewezen_aan: beheerder.id });
  const dicht = await make('Dicht', { deadline: '2026-12-01' });
  await call('POST', `/v1/taken/${dicht}/afronden`);

  const ids = async (q = '') => (await call('GET', `/v1/taken${q}`)).body.map((t: any) => t.id);
  assert.deepEqual(await ids(), [eerst, later, geen]);
  assert.deepEqual(await ids('?alle=1'), [dicht, eerst, later, geen]);
  assert.deepEqual(await ids('?status=afgerond'), [dicht]);
  assert.deepEqual(await ids('?persoon=deel@example.org'), [later]);
  assert.deepEqual(await ids('?project=proef&persoon=' + beheerder.id), [eerst]);
  assert.equal((await call('GET', '/v1/taken?status=bijna')).status, 422);
  assert.equal((await call('GET', '/v1/taken?onzin=1')).status, 422);
  assert.equal((await call('GET', '/v1/taken?persoon=999')).status, 404);
});

test('changing a task: a new assignee is its own event, a closed task is not edited', async () => {
  const { call, deelnemer, beheerder, tick } = await seeded();
  const { id } = (
    await call('POST', '/v1/taken', {
      project: 'proef',
      titel: 'Oud',
      toegewezen_aan: deelnemer.id,
    })
  ).body;
  tick();
  const changed = await call(
    'PATCH',
    `/v1/taken/${id}`,
    {
      titel: 'Nieuw',
      vraag: 'Neem jij dit over?',
      toegewezen_aan: beheerder.id,
      deadline: '2026-12-12',
    },
    { 'x-samen-agent': 'claude' },
  );
  assert.equal(changed.status, 200);
  assert.equal(changed.body.titel, 'Nieuw');
  assert.equal(changed.body.toegewezen_aan.id, beheerder.id);
  assert.deepEqual(
    changed.body.log.slice(1).map((e: any) => [e.actor, e.soort, e.gegevens]),
    [
      ['agent:claude', 'taak.toegewezen', { van: deelnemer.id, naar: beheerder.id }],
      [
        'agent:claude',
        'taak.gewijzigd',
        {
          titel: { van: 'Oud', naar: 'Nieuw' },
          vraag: { van: null, naar: 'Neem jij dit over?' },
          deadline: { van: null, naar: '2026-12-12' },
        },
      ],
    ],
  );
  // The same values again change nothing and log nothing.
  const same = await call('PATCH', `/v1/taken/${id}`, { titel: 'Nieuw', deadline: '2026-12-12' });
  assert.equal(same.body.log.length, 3);
  const cleared = await call('PATCH', `/v1/taken/${id}`, { deadline: null, toegewezen_aan: null });
  assert.equal(cleared.body.deadline, null);
  assert.equal(cleared.body.toegewezen_aan, null);

  await call('POST', `/v1/taken/${id}/vervallen`);
  assert.equal((await call('PATCH', `/v1/taken/${id}`, { titel: 'Toch' })).status, 409);
  assert.equal((await call('PATCH', `/v1/taken/${id}`, { status: 'open' })).status, 422);
});

// ------------------------------------------------------------------ transitions

const ACTIONS = ['klaar-melden', 'afronden', 'vervallen', 'heropenen'] as const;
const ALLOWED: Record<string, Record<(typeof ACTIONS)[number], string | null>> = {
  open: {
    'klaar-melden': 'klaar_gemeld',
    afronden: 'afgerond',
    vervallen: 'vervallen',
    heropenen: null,
  },
  klaar_gemeld: {
    'klaar-melden': null,
    afronden: 'afgerond',
    vervallen: 'vervallen',
    heropenen: 'open',
  },
  afgerond: { 'klaar-melden': null, afronden: null, vervallen: null, heropenen: 'open' },
  vervallen: { 'klaar-melden': null, afronden: null, vervallen: null, heropenen: 'open' },
};
const REACH: Record<string, string | null> = {
  open: null,
  klaar_gemeld: 'klaar-melden',
  afgerond: 'afronden',
  vervallen: 'vervallen',
};

for (const [from, row] of Object.entries(ALLOWED))
  for (const action of ACTIONS)
    test(`transition ${action} from ${from} → ${row[action] ?? '409'}`, async () => {
      const { call } = await seeded();
      const { id } = (await call('POST', '/v1/taken', { project: 'proef', titel: 'T' })).body;
      if (REACH[from]) await call('POST', `/v1/taken/${id}/${REACH[from]}`);
      const res = await call('POST', `/v1/taken/${id}/${action}`, { tekst: 'omdat' });
      const to = row[action];
      if (to === null) {
        assert.equal(res.status, 409);
        assert.match(res.body.error, new RegExp(`^taak ${id} is ${from}; `));
        return;
      }
      assert.equal(res.status, 200);
      assert.equal(res.body.status, to);
      const last = res.body.log.at(-1);
      assert.deepEqual(last.gegevens.van, from);
      assert.deepEqual(last.gegevens.naar, to);
      assert.equal(res.body.reacties.at(-1).tekst, 'omdat');
      assert.equal(last.gegevens.reactie, res.body.reacties.at(-1).id);
    });

test('transition timestamps: reported, closed, and both cleared on reopen', async () => {
  const { call, tick } = await seeded();
  const { id } = (await call('POST', '/v1/taken', { project: 'proef', titel: 'T' })).body;
  tick(60);
  const aanleverlink = 'https://example.test/werk';
  const reported = (await call('POST', `/v1/taken/${id}/klaar-melden`, { aanleverlink })).body;
  assert.equal(reported.aanleverlink, aanleverlink);
  assert.equal(reported.klaar_gemeld_op, '2026-12-03T10:00:00.000Z');
  assert.equal(reported.gesloten_op, null);
  tick(60);
  const closed = (await call('POST', `/v1/taken/${id}/afronden`)).body;
  assert.equal(closed.klaar_gemeld_op, '2026-12-03T10:00:00.000Z');
  assert.equal(closed.gesloten_op, '2026-12-03T11:00:00.000Z');
  assert.equal(closed.aanleverlink, aanleverlink);
  const reopened = (await call('POST', `/v1/taken/${id}/heropenen`, { tekst: 'nog niet af' })).body;
  assert.equal(reopened.klaar_gemeld_op, null);
  assert.equal(reopened.gesloten_op, null);
  assert.equal(reopened.aanleverlink, null);
  // A note is part of the transition's event, not a separate reactie line.
  assert.deepEqual(
    reopened.log.map((e: any) => e.soort),
    ['taak.aangemaakt', 'taak.klaar_gemeld', 'taak.afgerond', 'taak.heropend'],
  );
});

test('reopening needs a reason; a blank note is no note', async () => {
  const { call } = await seeded();
  const { id } = (await call('POST', '/v1/taken', { project: 'proef', titel: 'T' })).body;
  await call('POST', `/v1/taken/${id}/klaar-melden`, { tekst: '   ' });
  const res = await call('POST', `/v1/taken/${id}/heropenen`);
  assert.equal(res.status, 422);
  assert.match(res.body.error, /heropenen vraagt een reactie/);
  assert.deepEqual((await call('GET', `/v1/taken/${id}`)).body.reacties, []);
});

test('unknown actions and tasks: 404; malformed id: 422', async () => {
  const { call } = setup();
  assert.equal((await call('POST', '/v1/taken/abcdef0/afronden')).status, 404);
  assert.equal((await call('POST', '/v1/taken/abcdef0/wegwerken')).status, 404);
  assert.equal((await call('GET', '/v1/taken/abcdef0')).status, 404);
  assert.equal((await call('GET', '/v1/taken/ABC')).status, 422);
});

test('comments: who wrote it, never empty, one event each', async () => {
  const { call } = await seeded();
  const { id } = (await call('POST', '/v1/taken', { project: 'proef', titel: 'T' })).body;
  assert.equal((await call('POST', `/v1/taken/${id}/reacties`, { tekst: '  ' })).status, 422);
  const res = await call(
    'POST',
    `/v1/taken/${id}/reacties`,
    { tekst: 'Komt vrijdag.' },
    { 'x-samen-agent': 'tafel' },
  );
  assert.equal(res.status, 201);
  assert.deepEqual(
    res.body.reacties.map((r: any) => [r.auteur, r.tekst]),
    [['agent:tafel', 'Komt vrijdag.']],
  );
  assert.deepEqual(res.body.log.at(-1).soort, 'taak.reactie');
});

test('the event log filters by project, task and person and reads oldest first', async () => {
  const { call, deelnemer } = await seeded();
  const { id } = (
    await call('POST', '/v1/taken', { project: 'proef', titel: 'T', toegewezen_aan: deelnemer.id })
  ).body;
  await call('POST', `/v1/taken/${id}/klaar-melden`);
  const byTask = (await call('GET', `/v1/gebeurtenissen?taak=${id}`)).body;
  assert.deepEqual(
    byTask.map((e: any) => e.soort),
    ['taak.aangemaakt', 'taak.klaar_gemeld'],
  );
  assert.ok(byTask.every((e: any) => e.project === 'proef'));
  const byPerson = (await call('GET', `/v1/gebeurtenissen?persoon=${deelnemer.id}`)).body;
  assert.deepEqual(
    byPerson.map((e: any) => e.soort),
    ['persoon.aangemaakt', 'lid.toegevoegd', 'taak.aangemaakt', 'taak.klaar_gemeld'],
  );
  const limited = (await call('GET', '/v1/gebeurtenissen?limit=2')).body;
  assert.deepEqual(
    limited.map((e: any) => e.soort),
    ['taak.aangemaakt', 'taak.klaar_gemeld'],
  );
  assert.equal((await call('GET', '/v1/gebeurtenissen?limit=0')).status, 422);
});
