// SAM-52: a task or page carries the key of the repo item it mirrors. The owner token sets,
// reads and filters it; no person or project token ever sees it, except the eigenaar's Dash
// grant on a task (SAM-56, dash.test.ts); and what happens on it reaches Jaap's channel with
// the key, whether he follows it or not, once per event.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get } from '../opslag/db.ts';
import { eventById, weeg } from '../meldingen/meldingen.ts';
import { twoProjects } from '../testing.ts';

type World = Awaited<ReturnType<typeof world>>;

/** Two projects, and Jaap as the person with the flag eigenaar. */
async function world() {
  const t = await twoProjects();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true });
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  return { ...t, jaap };
}

const newest = (t: World) =>
  Number(get(t.db, 'SELECT coalesce(max(id), 0) AS id FROM gebeurtenissen')!.id);

type Melding = {
  id: number;
  soort: string;
  titel: string;
  tekst: string | null;
  url: string;
  kwestie: string | null;
  taak: { id: string } | null;
  pagina?: { id: string };
};

async function kanaal(t: World, na: number, paginas = false) {
  const res = await t.owner('GET', `/v1/meldingen?na=${na}${paginas ? '&paginas=1' : ''}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body as { meldingen: Melding[]; tot: number };
}

/** A task the beheerder made in the app: Jaap neither made it nor follows it. */
async function taskOfBeheerder(t: World, titel = 'Controleer de lijst') {
  const res = await t.asBeheerderA('POST', '/v1/taken', {
    project: 'a',
    titel,
    toegewezen_aan: t.people.deelnemerA.id,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id as string;
}

// ------------------------------------------------------------------ zetten en lezen

test('the owner token sets, reads, filters and clears a kwestie; a task inherits its page’s', async () => {
  const t = await world();
  const made = await t.owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Vraag over de tijdlijn',
    kwestie: 'VBM-132',
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.kwestie, 'VBM-132');
  assert.equal(made.body.kwestie_bron, 'taak');
  const eigen = made.body.id as string;

  // A page with the key; a task under it without its own answers to the page's.
  const page = await t.owner('PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: 'VBM-132' });
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.kwestie, 'VBM-132');
  const onder = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Onder de pagina',
      pagina: t.ids.gepubliceerdA,
    })
  ).body;
  assert.equal(onder.kwestie, 'VBM-132');
  assert.equal(onder.kwestie_bron, 'pagina');
  const detail = (await t.owner('GET', `/v1/paginas/${t.ids.gepubliceerdA}`)).body;
  assert.deepEqual(
    detail.taken.map((x: { id: string; kwestie: string }) => [x.id, x.kwestie]),
    [[onder.id, 'VBM-132']],
  );

  const filter = async (kwestie: string) =>
    (await t.owner('GET', `/v1/taken?kwestie=${kwestie}&alle=1`)).body
      .map((x: { id: string }) => x.id)
      .sort();
  assert.deepEqual(await filter('VBM-132'), [eigen, onder.id].sort());
  assert.deepEqual(await filter('JD-261a'), []);

  // Clearing: null takes the task's own key away, and the page's no longer reaches it.
  assert.equal(
    (await t.owner('PATCH', `/v1/taken/${eigen}`, { kwestie: null })).body.kwestie,
    null,
  );
  await t.owner('PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: null });
  assert.deepEqual(await filter('VBM-132'), []);
  const log = (await t.owner('GET', `/v1/gebeurtenissen?taak=${eigen}`)).body;
  assert.deepEqual(
    log
      .filter((e: { soort: string }) => e.soort === 'taak.kwestie')
      .map((e: { gegevens: unknown }) => e.gegevens),
    [
      { van: null, naar: 'VBM-132' },
      { van: 'VBM-132', naar: null },
    ],
  );
});

test('a kwestie of the wrong form is refused at the edge, nothing saved', async () => {
  const t = await world();
  for (const kwestie of ['vbm-132', 'VBM132', 'TOOLONG-1', 'VBM-', 'VBM-132; DROP', 'V-1', 42]) {
    const res = await t.owner('POST', '/v1/taken', { project: 'a', titel: 'Fout', kwestie });
    assert.equal(res.status, 422, `${kwestie}: ${JSON.stringify(res.body)}`);
    assert.match(res.body.error, /kwestie/);
  }
  for (const kwestie of ['VBM-132', 'JD-261a', 'BA-X12', 'SAM-9']) {
    const res = await t.owner('POST', '/v1/taken', { project: 'a', titel: 'Goed', kwestie });
    assert.equal(res.status, 201, `${kwestie}: ${JSON.stringify(res.body)}`);
  }
  assert.equal(
    (await t.owner('PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: 'nee' })).status,
    422,
  );
  assert.equal((await t.owner('GET', '/v1/taken?kwestie=nee')).status, 422);
  assert.equal(get(t.db, 'SELECT count(*) AS n FROM taken WHERE titel = ?', 'Fout')!.n, 0);
});

test('setting the key alone is no edit: no revision, no new version, also on a closed task', async () => {
  const t = await world();
  const before = (await t.owner('GET', `/v1/taken/${t.ids.taakA}`)).body;
  const patched = await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { kwestie: 'VBM-132' });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.revisie, before.revisie);
  assert.equal(patched.body.gewijzigd, before.gewijzigd);

  await t.owner('POST', `/v1/taken/${t.ids.taakA}/afronden`, {});
  const closed = await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { kwestie: 'VBM-133' });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.kwestie, 'VBM-133');

  const page = (await t.owner('GET', `/v1/paginas/${t.ids.gepubliceerdA}`)).body;
  const keyed = (
    await t.owner('PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: 'VBM-132' })
  ).body;
  assert.equal(keyed.gewijzigd, page.gewijzigd);
  assert.deepEqual((await t.owner('GET', `/v1/paginas/${t.ids.gepubliceerdA}/versies`)).body, []);
});

// ---------------------------------------------------------------- nooit zichtbaar

test('no person and no project token sees, sets or filters on the kwestie', async () => {
  const t = await world();
  await t.owner('PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: 'VBM-132' });
  const onder = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Onder de pagina',
      pagina: t.ids.gepubliceerdA,
      toegewezen_aan: t.people.deelnemerA.id,
      kwestie: 'VBM-140',
    })
  ).body.id as string;
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { kwestie: 'VBM-141' });
  const jaapInApp = t.as({
    cookie: (await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true }))
      .session!,
  });

  const callers = {
    deelnemer: t.asDeelnemerA,
    beheerder: t.asBeheerderA,
    projecttoken: t.asAgentA,
    'eigenaar in de app': jaapInApp,
  };
  for (const [wie, as] of Object.entries(callers)) {
    const seen = [
      await as('GET', `/v1/taken/${t.ids.taakA}`),
      await as('GET', `/v1/taken/${onder}`),
      await as('GET', '/v1/taken?alle=1&project=a'),
      await as('GET', `/v1/paginas/${t.ids.gepubliceerdA}`),
      await as('GET', '/v1/paginas?project=a'),
    ];
    for (const res of seen) {
      assert.equal(res.status, 200, `${wie}: ${JSON.stringify(res.body)}`);
      const text = JSON.stringify(res.body);
      assert.doesNotMatch(text, /kwestie|VBM-1/, `${wie} ziet de sleutel: ${text}`);
    }
    // Setting it or asking for it answers as an unknown field, the same for every key.
    for (const [method, path, body] of [
      ['POST', '/v1/taken', { project: 'a', titel: 'Zelf', kwestie: 'VBM-132' }],
      ['PATCH', `/v1/taken/${t.ids.taakA}`, { kwestie: 'VBM-999' }],
      ['POST', '/v1/paginas', { project: 'a', titel: 'Zelf', kwestie: 'VBM-132' }],
      ['PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: null }],
    ] as const) {
      const res = await as(method, path, body);
      assert.ok([403, 422].includes(res.status), `${wie} ${method} ${path}: ${res.status}`);
    }
    const asked = await as('GET', '/v1/taken?kwestie=VBM-141');
    assert.equal(asked.status, 422, `${wie}: ${JSON.stringify(asked.body)}`);
  }
  // Nothing changed by the attempts above.
  assert.equal((await t.owner('GET', `/v1/taken/${t.ids.taakA}`)).body.kwestie, 'VBM-141');
  assert.equal(
    (await t.owner('GET', `/v1/paginas/${t.ids.gepubliceerdA}`)).body.kwestie,
    'VBM-132',
  );
  // The owner token's own log does name it.
  const log = (await t.owner('GET', `/v1/taken/${t.ids.taakA}`)).body.log;
  assert.ok(log.some((e: { soort: string }) => e.soort === 'taak.kwestie'));
});

// --------------------------------------------------------------------- meldingen

test('a reaction on a task with a kwestie reaches Jaap, with the key, though he does not follow it', async () => {
  const t = await world();
  const keyed = await taskOfBeheerder(t);
  const plain = await taskOfBeheerder(t, 'Zonder kwestie');
  await t.owner('PATCH', `/v1/taken/${keyed}`, { kwestie: 'VBM-132' });
  const na = newest(t);
  await t.asDeelnemerA('POST', `/v1/taken/${keyed}/reacties`, { tekst: 'Regel twee klopt niet' });
  await t.asDeelnemerA('POST', `/v1/taken/${plain}/reacties`, { tekst: 'Hier niets' });

  const { meldingen } = await kanaal(t, na);
  assert.equal(meldingen.length, 1, JSON.stringify(meldingen));
  const [m] = meldingen;
  assert.equal(m!.soort, 'reactie');
  assert.equal(m!.kwestie, 'VBM-132');
  assert.equal(m!.titel, 'Camp: VBM-132 · Deelnemer A reageerde op "Controleer de lijst"');
  assert.equal(m!.tekst, 'Regel twee klopt niet');
  assert.match(m!.url, new RegExp(`/t/${keyed}$`));
  assert.equal(m!.taak!.id, keyed);

  // One push: Jaap is among the recipients once, on his own channel, no mail besides.
  const w = weeg(t.db, eventById(t.db, m!.id)!);
  assert.deepEqual(
    w!.ontvangers.filter((o) => o.persoon === t.jaap.id),
    [{ persoon: t.jaap.id, kanaal: 'eigenaar' }],
  );
});

test('klaar gemeld and heropend on a keyed task reach Jaap; a task inherits its page’s key', async () => {
  const t = await world();
  await t.owner('PATCH', `/v1/paginas/${t.ids.gepubliceerdA}`, { kwestie: 'VBM-132' });
  const res = await t.asBeheerderA('POST', '/v1/taken', {
    project: 'a',
    titel: 'Controleer de kaart',
    toegewezen_aan: t.people.deelnemerA.id,
    pagina: t.ids.gepubliceerdA,
  });
  const taak = res.body.id as string;
  const na = newest(t);
  await t.asDeelnemerA('POST', `/v1/taken/${taak}/klaar-melden`, { tekst: 'Gedaan' });
  await t.asBeheerderA('POST', `/v1/taken/${taak}/heropenen`, { tekst: 'Nog niet' });
  const { meldingen } = await kanaal(t, na);
  assert.deepEqual(
    meldingen.map((m) => [m.soort, m.kwestie]),
    [
      ['klaar_gemeld', 'VBM-132'],
      ['heropend', 'VBM-132'],
    ],
  );
});

test('a passage reaction on a keyed page is a melding with paginas=1 only; elsewhere nothing changes', async () => {
  const t = await world();
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  const versie = (await t.owner('PATCH', pagina, { tekst: 'Het park was een eigen gebied.' })).body
    .gewijzigd;
  await t.owner('PATCH', pagina, { kwestie: 'VBM-132' });
  const na = newest(t);
  const started = await t.asDeelnemerA('POST', `${pagina}/passages`, {
    citaat: 'eigen gebied',
    versie,
    tekst: 'Sinds wanneer?',
  });
  assert.equal(started.status, 201, JSON.stringify(started.body));

  // Without the opt-in the push timer sees nothing it cannot take, and moves on.
  const zonder = await kanaal(t, na);
  assert.deepEqual(zonder.meldingen, []);
  assert.equal(zonder.tot, newest(t));

  const { meldingen } = await kanaal(t, na, true);
  assert.equal(meldingen.length, 1, JSON.stringify(meldingen));
  const [m] = meldingen;
  assert.equal(m!.soort, 'passagereactie');
  assert.equal(m!.kwestie, 'VBM-132');
  assert.equal(m!.tekst, 'Sinds wanneer?');
  assert.equal(m!.taak, null);
  assert.equal(m!.pagina!.id, t.ids.gepubliceerdA);
  assert.match(m!.url, new RegExp(`/b/${t.ids.gepubliceerdA}$`));
  assert.match(m!.titel, /^Camp: VBM-132 · Deelnemer A reageerde op een passage in /);

  // A reply in the thread is one more.
  await t.asBeheerderA('POST', `${pagina}/passages/${started.body.id}/reacties`, {
    tekst: 'Februari 2024',
  });
  assert.deepEqual(
    (await kanaal(t, na, true)).meldingen.map((m) => m.tekst),
    ['Sinds wanneer?', 'Februari 2024'],
  );
  // Without the key the page is silent again. Meldingen are weighed as things are now, like
  // everything in this file's sibling meldingen.ts: what was not fetched yet goes too.
  await t.owner('PATCH', pagina, { kwestie: null });
  await t.asBeheerderA('POST', `${pagina}/passages/${started.body.id}/reacties`, { tekst: 'Stil' });
  assert.deepEqual(
    (await kanaal(t, na, true)).meldingen.map((m) => m.tekst),
    [],
  );
});

test('a page reaction on a keyed page goes to Jaap’s channel instead of his mail', async () => {
  const t = await world();
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  // Jaap follows the page: he commented on it in the app.
  const jaapInApp = t.as({
    cookie: (await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true }))
      .session!,
  });
  await jaapInApp('POST', `${pagina}/reacties`, { tekst: 'Graag jullie blik' });
  await t.owner('PATCH', pagina, { kwestie: 'VBM-132' });
  const na = newest(t);
  await t.asDeelnemerA('POST', `${pagina}/reacties`, { tekst: 'Zie hieronder' });
  const e = eventById(t.db, newest(t))!;
  assert.equal(e.soort, 'pagina.reactie');
  assert.deepEqual(
    weeg(t.db, e)!.ontvangers.filter((o) => o.persoon === t.jaap.id),
    [{ persoon: t.jaap.id, kanaal: 'eigenaar' }],
  );
  assert.deepEqual(
    (await kanaal(t, na, true)).meldingen.map((m) => [m.soort, m.kwestie, m.taak]),
    [['reactie', 'VBM-132', null]],
  );
});

test('an existing melding without a kwestie keeps its title and says kwestie null', async () => {
  const t = await world();
  const mine = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Tekst aanleveren',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id as string;
  const na = newest(t);
  await t.asDeelnemerA('POST', `/v1/taken/${mine}/klaar-melden`, {});
  const [m] = (await kanaal(t, na)).meldingen;
  assert.equal(m!.titel, 'Camp: Deelnemer A meldde "Tekst aanleveren" klaar');
  assert.equal(m!.kwestie, null);
});
