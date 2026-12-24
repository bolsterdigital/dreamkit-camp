import assert from 'node:assert/strict';
import { test } from 'node:test';
import { twoProjects } from '../testing.ts';

// Verzoeken (SAM-96, verzoeken.ts and toegang/verzoek-routes.ts). Synthetic data only.

const vragen = {
  type: 'anders',
  doel: 'Een gast snel terugvinden als ik alleen de organisatie weet.',
  nu: 'Ik zoek het nu op in een spreadsheet naast de site.',
  plek: 'https://voorbeeld.example/gasten',
  hoe_vaak: { frequentie: 'wekelijks', wie: 'de redactie' },
};

const nieuwVerzoek = (extra: object = {}) => ({
  project: 'a',
  soort: 'verzoek',
  titel: 'Zoeken op organisatie',
  verzoek: vragen,
  ...extra,
});

test('verzoek: the questions its type needs are required, and only a verzoek has them', async () => {
  const { owner } = await twoProjects();
  const zonder = await owner('POST', '/v1/paginas', nieuwVerzoek({ verzoek: undefined }));
  assert.equal(zonder.status, 422);
  assert.match(zonder.body.error, /^verzoek: ontbreekt/);

  const geenPlek = await owner('POST', '/v1/paginas', {
    ...nieuwVerzoek(),
    verzoek: { ...vragen, plek: undefined },
  });
  assert.equal(geenPlek.status, 422);
  assert.match(geenPlek.body.error, /^verzoek\.plek/);

  const geenDoel = await owner('POST', '/v1/paginas', {
    ...nieuwVerzoek(),
    verzoek: { type: 'nieuw', nu: 'x' },
  });
  assert.match(geenDoel.body.error, /^verzoek\.doel/);

  const vraag = await owner('POST', '/v1/paginas', {
    ...nieuwVerzoek({ titel: 'Hoe zet ik een gast op privé?' }),
    verzoek: { type: 'vraag' },
  });
  assert.equal(vraag.status, 201);
  assert.equal(vraag.body.verzoek_status, 'ingediend');

  const opNotitie = await owner('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'N',
    verzoek: vragen,
  });
  assert.equal(opNotitie.status, 422);

  const made = await owner('POST', '/v1/paginas', nieuwVerzoek({ status: 'gepubliceerd' }));
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.verzoek, vragen);
  assert.equal(made.body.aantal_steun, 0);
  assert.deepEqual(made.body.steun, []);

  const wissel = await owner('PATCH', `/v1/paginas/${made.body.id}`, { soort: 'idee' });
  assert.equal(wissel.status, 422);
  assert.match(wissel.body.error, /^soort: een verzoek blijft een verzoek/);
  const notitie = (await owner('POST', '/v1/paginas', { project: 'a', titel: 'N' })).body.id;
  assert.equal((await owner('PATCH', `/v1/paginas/${notitie}`, { soort: 'verzoek' })).status, 422);

  // Another kind of page carries none of the request fields.
  const gewoon = (await owner('GET', `/v1/paginas/${notitie}`)).body;
  for (const veld of ['verzoek', 'verzoek_status', 'samenvatting', 'aantal_steun', 'steun'])
    assert.equal(veld in gewoon, false, veld);
});

test('verzoek: a deelnemer files one, published at once; an edit of the questions is versioned', async () => {
  const { asDeelnemerA, asDeelnemerB } = await twoProjects();
  const made = await asDeelnemerA('POST', '/v1/paginas', nieuwVerzoek());
  assert.equal(made.status, 201);
  assert.equal(made.body.status, 'gepubliceerd');
  const id = made.body.id;

  const bijgewerkt = await asDeelnemerA('PATCH', `/v1/paginas/${id}`, {
    verzoek: { ...vragen, nu: 'Ik vraag het nu aan een collega.' },
  });
  assert.equal(bijgewerkt.status, 200);
  assert.equal(bijgewerkt.body.verzoek.nu, 'Ik vraag het nu aan een collega.');
  const versies = (await asDeelnemerA('GET', `/v1/paginas/${id}/versies`)).body;
  assert.equal(versies.length, 1);
  const oud = (await asDeelnemerA('GET', `/v1/paginas/${id}/versies/${versies[0].id}`)).body;
  assert.deepEqual(oud.verzoek, vragen);

  // Another project's deelnemer: the same answer as an id that does not exist.
  const vreemd = await asDeelnemerB('POST', `/v1/paginas/${id}/steun`, { steun: true });
  const onbekend = await asDeelnemerB('POST', '/v1/paginas/fffffff/steun', { steun: true });
  assert.equal(vreemd.status, 404);
  assert.deepEqual(vreemd.body, { error: `onbekende pagina ${id}` });
  assert.equal(onbekend.status, 404);
});

test('verzoek: support with names, never for one’s own, never by a project token', async () => {
  const { asDeelnemerA, asBeheerderA, asAgentA, people } = await twoProjects();
  const id = (await asDeelnemerA('POST', '/v1/paginas', nieuwVerzoek())).body.id;

  const eigen = await asDeelnemerA('POST', `/v1/paginas/${id}/steun`, { steun: true });
  assert.equal(eigen.status, 409);

  const steun = await asBeheerderA('POST', `/v1/paginas/${id}/steun`, { steun: true });
  assert.equal(steun.status, 200);
  assert.deepEqual(steun.body.steun, [{ id: people.beheerderA.id, naam: 'Beheerder A' }]);
  assert.equal(steun.body.aantal_steun, 1);
  // Idempotent, and taken back.
  assert.equal(
    (await asBeheerderA('POST', `/v1/paginas/${id}/steun`, { steun: true })).body.aantal_steun,
    1,
  );
  const terug = await asBeheerderA('POST', `/v1/paginas/${id}/steun`, { steun: false });
  assert.deepEqual(terug.body.steun, []);

  const token = await asAgentA('POST', `/v1/paginas/${id}/steun`, { steun: true });
  assert.equal(token.status, 404);
  assert.match(token.body.error, /^onbekende route /);

  const opIdee = (
    await asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort: 'idee', titel: 'I' })
  ).body.id;
  assert.equal(
    (await asBeheerderA('POST', `/v1/paginas/${opIdee}/steun`, { steun: true })).status,
    422,
  );
});

test('verzoek: status and summary are management; the author confirms the summary they read', async () => {
  const { asDeelnemerA, asBeheerderA, asAgentA } = await twoProjects();
  const id = (await asDeelnemerA('POST', '/v1/paginas', nieuwVerzoek())).body.id;

  const zelf = await asDeelnemerA('POST', `/v1/paginas/${id}/verzoek-status`, { status: 'live' });
  assert.equal(zelf.status, 403);
  const zelfSamen = await asDeelnemerA('POST', `/v1/paginas/${id}/samenvatting`, { tekst: 'x' });
  assert.equal(zelfSamen.status, 403);

  const onbekend = await asBeheerderA('POST', `/v1/paginas/${id}/verzoek-status`, {
    status: 'beantwoord',
  });
  assert.equal(onbekend.status, 422);
  const zonderReden = await asBeheerderA('POST', `/v1/paginas/${id}/verzoek-status`, {
    status: 'niet_nu',
  });
  assert.equal(zonderReden.status, 422);
  const tevroeg = await asBeheerderA('POST', `/v1/paginas/${id}/verzoek-status`, {
    status: 'in_behandeling',
  });
  assert.equal(tevroeg.status, 409);

  const vragenOpen = await asAgentA('POST', `/v1/paginas/${id}/verzoek-status`, {
    status: 'vragen_open',
  });
  assert.equal(vragenOpen.body.verzoek_status, 'vragen_open');

  const eerste = await asBeheerderA('POST', `/v1/paginas/${id}/samenvatting`, {
    tekst: 'Je wilt in de gastenlijst kunnen filteren op organisatie.',
  });
  assert.equal(eerste.status, 200);
  assert.equal(eerste.body.bevestigd_op, null);
  const versie1 = eerste.body.samenvatting_op;

  const tweede = await asBeheerderA('POST', `/v1/paginas/${id}/samenvatting`, {
    tekst: 'Je wilt in de gastenlijst zoeken en filteren op organisatie.',
  });
  const versie2 = tweede.body.samenvatting_op;
  assert.notEqual(versie1, versie2);

  const verouderd = await asDeelnemerA('POST', `/v1/paginas/${id}/bevestigen`, {
    samenvatting_op: versie1,
  });
  assert.equal(verouderd.status, 409);
  const ander = await asBeheerderA('POST', `/v1/paginas/${id}/bevestigen`, {
    samenvatting_op: versie2,
  });
  assert.equal(ander.status, 422);
  const ok = await asDeelnemerA('POST', `/v1/paginas/${id}/bevestigen`, {
    samenvatting_op: versie2,
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.bevestigd_op);

  const bezig = await asBeheerderA('POST', `/v1/paginas/${id}/verzoek-status`, {
    status: 'in_behandeling',
  });
  assert.equal(bezig.body.verzoek_status, 'in_behandeling');

  // A new summary asks for a new confirmation.
  const derde = await asBeheerderA('POST', `/v1/paginas/${id}/samenvatting`, { tekst: 'Anders.' });
  assert.equal(derde.body.bevestigd_op, null);

  // A reason is placed as a reaction, so everyone sees why.
  const nietNu = await asBeheerderA('POST', `/v1/paginas/${id}/verzoek-status`, {
    status: 'niet_nu',
    reden: 'Eerst de nieuwe zoekfunctie, dan dit.',
  });
  assert.equal(nietNu.body.verzoek_status, 'niet_nu');
  assert.equal(nietNu.body.reacties.at(-1).tekst, 'Eerst de nieuwe zoekfunctie, dan dit.');
});

test('verzoek: a concept is hidden from the deelnemer on every request route', async () => {
  const { owner, asDeelnemerA } = await twoProjects();
  const id = (await owner('POST', '/v1/paginas', nieuwVerzoek({ status: 'concept' }))).body.id;
  for (const [pad, body] of [
    ['steun', { steun: true }],
    ['bevestigen', { samenvatting_op: 'x' }],
    ['verzoek-status', { status: 'live' }],
  ] as const) {
    const res = await asDeelnemerA('POST', `/v1/paginas/${id}/${pad}`, body);
    assert.equal(res.status, 404, pad);
    assert.deepEqual(res.body, { error: `onbekende pagina ${id}` }, pad);
  }
});

test('verzoek: the list filters on status and counts support', async () => {
  const { owner, asBeheerderA, asDeelnemerA } = await twoProjects();
  const a = (await asDeelnemerA('POST', '/v1/paginas', nieuwVerzoek())).body.id;
  const b = (await asDeelnemerA('POST', '/v1/paginas', nieuwVerzoek({ titel: 'Tweede' }))).body.id;
  await asBeheerderA('POST', `/v1/paginas/${a}/steun`, { steun: true });
  await owner('POST', `/v1/paginas/${b}/verzoek-status`, { status: 'vragen_open' });

  const ingediend = (await asDeelnemerA('GET', '/v1/paginas?project=a&verzoek_status=ingediend'))
    .body;
  assert.deepEqual(
    ingediend.map((p: { id: string; aantal_steun: number }) => [p.id, p.aantal_steun]),
    [[a, 1]],
  );
  const alle = (await owner('GET', '/v1/paginas?soort=verzoek')).body;
  assert.deepEqual(alle.map((p: { id: string }) => p.id).sort(), [a, b].sort());
  assert.equal(alle[0].verzoek.type, 'anders');
});

test('verzoek: only the owner can start without confirmation and with a reason', async () => {
  const { owner, asDeelnemerA, asBeheerderA, asAgentA, people } = await twoProjects();
  const id = (await asDeelnemerA('POST', '/v1/paginas', nieuwVerzoek())).body.id;
  const pagina = `/v1/paginas/${id}`;
  const events = `/v1/gebeurtenissen?pagina=${id}`;
  const before = (await owner('GET', events)).body;
  const status = { status: 'in_behandeling', reden: 'De deadline komt eraan.' };

  for (const ander of [asBeheerderA, asAgentA]) {
    assert.equal((await ander('POST', pagina + '/verzoek-status', status)).status, 409);
  }
  assert.equal(
    (await owner('POST', pagina + '/verzoek-status', { status: status.status })).status,
    409,
  );
  assert.deepEqual((await owner('GET', events)).body, before);
  const ongewijzigd = (await owner('GET', pagina)).body;
  assert.equal(ongewijzigd.verzoek_status, 'ingediend');
  assert.deepEqual(ongewijzigd.reacties, []);

  const metToken = await owner('POST', pagina + '/verzoek-status', status, {
    'x-samen-agent': 'proef',
  });
  assert.equal(metToken.status, 200);
  assert.equal(metToken.body.verzoek_status, status.status);
  assert.equal(metToken.body.reacties[0].tekst, status.reden);

  await owner('POST', pagina + '/verzoek-status', { status: 'vragen_open' });
  assert.equal(
    (await owner('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true })).status,
    200,
  );
  const metSessie = await asBeheerderA('POST', pagina + '/verzoek-status', status);
  assert.equal(metSessie.status, 200);
  assert.equal(metSessie.body.verzoek_status, status.status);
});

test('verzoek: a cleared summary cannot lend its version to a later text', async () => {
  const { owner, asDeelnemerA } = await twoProjects();
  const id = (await asDeelnemerA('POST', '/v1/paginas', nieuwVerzoek())).body.id;
  const pagina = `/v1/paginas/${id}`;
  const samenvatting = (tekst: string) => owner('POST', pagina + '/samenvatting', { tekst });
  const a = await samenvatting('Tekst A');
  const weg = await samenvatting('');
  assert.equal(weg.status, 200);
  assert.equal(weg.body.samenvatting, null);
  assert.equal(weg.body.samenvatting_op, null);
  const b = await samenvatting('Tekst B');
  assert.notEqual(a.body.samenvatting_op, b.body.samenvatting_op);
  const oud = await asDeelnemerA('POST', pagina + '/bevestigen', {
    samenvatting_op: a.body.samenvatting_op,
  });
  assert.equal(oud.status, 409);
  assert.equal((await owner('GET', pagina)).body.bevestigd_op, null);
});
