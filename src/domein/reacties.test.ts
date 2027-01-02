import assert from 'node:assert/strict';
import test from 'node:test';
import { REACTIE_MAX } from '../api/bodies.ts';
import { get, run } from '../opslag/db.ts';
import { twoProjects, webPages } from '../testing.ts';

test('a reader can comment, drafts stay closed and another project stays hidden', async () => {
  const { asDeelnemerA, asBeheerderA, owner, ids } = await twoProjects();
  for (const [who, id, status] of [
    [asDeelnemerA, ids.gepubliceerdA, 201],
    [owner, ids.gepubliceerdA, 201],
    [asDeelnemerA, ids.conceptA, 404],
    [asBeheerderA, ids.conceptA, 403],
    [owner, ids.conceptA, 403],
    [asDeelnemerA, ids.paginaB, 404],
  ] as const)
    assert.equal(
      (await who('POST', `/v1/paginas/${id}/reacties`, { tekst: 'Proef' })).status,
      status,
    );
});

for (const doel of ['taken', 'paginas'] as const)
  test(`${doel}: authorship, deadline, withdrawal and private revision history`, async () => {
    const { asDeelnemerA, asDeelnemerB, asBeheerderA, owner, db, ids } = await twoProjects();
    const base = '/v1/' + doel + '/' + (doel === 'taken' ? ids.taakA : ids.gepubliceerdA);
    const thread = base + '/reacties';
    const read = async () => (await asDeelnemerA('GET', base)).body.reacties;
    await asDeelnemerA('POST', thread, { tekst: 'Oorspronkelijk' });
    const id = (await read())[0].id;
    const edit = thread + '/' + id + '/bewerken';
    const patch = { tekst: 'Verbeterd' };
    assert.equal((await asBeheerderA('POST', edit, patch)).status, 403);
    assert.equal((await owner('POST', edit, patch)).status, 403);
    assert.equal((await asDeelnemerB('POST', edit, patch)).status, 404);
    const other =
      '/v1/' +
      doel +
      '/' +
      (doel === 'taken' ? ids.taakBeheerA : ids.paginaB) +
      '/reacties/' +
      id +
      '/bewerken';
    assert.equal((await owner('POST', other, patch)).status, 404);
    const age = (date: string) =>
      db.prepare('UPDATE reacties SET aangemaakt=? WHERE id=?').run(date, id);
    age('2026-12-03T08:45:00.001Z');
    assert.equal((await asDeelnemerA('POST', edit, patch)).status, 200);
    assert.ok((await read())[0].bewerkt);
    age('2026-12-03T08:45:00.000Z');
    assert.equal((await asDeelnemerA('POST', edit, { tekst: 'Te laat' })).status, 409);
    age('2026-12-03T08:46:00.000Z');
    assert.equal((await asDeelnemerA('POST', thread + '/' + id + '/intrekken')).status, 200);
    const withdrawn = (await read())[0];
    assert.equal(withdrawn.id, id);
    assert.ok(withdrawn.ingetrokken);
    assert.equal(withdrawn.tekst, '');
    assert.deepEqual(
      db
        .prepare('SELECT tekst FROM reactie_versies WHERE reactie_id=? ORDER BY id')
        .all(id)
        .map((v) => v.tekst),
      ['Oorspronkelijk', 'Verbeterd'],
    );
    assert.ok(!JSON.stringify((await asDeelnemerA('GET', base)).body).includes('Verbeterd'));
  });

const TE_LANG = 'is te lang: hooguit 10.000 tekens';
const vol = 'x'.repeat(REACTIE_MAX);

/** Two projects with Jaap as the eigenaar, in the app and in a browser. */
async function metJaap() {
  const t = await webPages();
  const email = 'jaap@example.org';
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email })).body;
  const { session } = await t.login({ sub: 'sub-jaap', email, email_verified: true });
  assert.ok(session);
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  return { ...t, asJaap: t.as({ cookie: session }), jaapCookie: session };
}

test('SAM-155 a comment holds 10.000 characters, on every route that writes one', async () => {
  const t = await metJaap();
  const { ids, owner, asJaap, asDeelnemerA, asBeheerderA, asAgentA } = t;
  const taak = `/v1/taken/${ids.taakA}`;
  const pagina = `/v1/paginas/${ids.gepubliceerdA}`;
  const versie = (await owner('PATCH', pagina, { tekst: 'Een eerste versie.' })).body.gewijzigd;
  const passage = { citaat: 'eerste versie', versie };
  const gesprek = await asDeelnemerA('POST', `${pagina}/passages`, { ...passage, tekst: 'x' });
  const antwoorden = `${pagina}/passages/${gesprek.body.id}/reacties`;
  for (const pad of [taak, pagina]) await asDeelnemerA('POST', `${pad}/reacties`, { tekst: 'x' });
  const eerste = async (pad: string) => (await asDeelnemerA('GET', pad)).body.reacties[0].id;
  const bewerk = async (pad: string) => `${pad}/reacties/${await eerste(pad)}/bewerken`;
  const concept = async () =>
    (await owner('POST', `${taak}/reacties`, { tekst: 'x', concept: true })).body.id as number;
  const k = await concept();
  const verzoek = (
    await asDeelnemerA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'verzoek',
      titel: 'V',
      status: 'gepubliceerd',
      klaar_als: 'Het werkt',
      verzoek: { type: 'vraag' },
    })
  ).body;
  assert.ok(verzoek.id, JSON.stringify(verzoek));
  const uitstel = await asDeelnemerA('POST', `${taak}/uitstel`, {
    deadline: '2026-12-20',
    tekst: 'Meer tijd',
  });
  assert.equal(uitstel.status, 200, JSON.stringify(uitstel.body));

  const routes: [typeof owner, string, string, object?, string?][] = [
    [owner, 'PATCH', `/v1/concepten/${k}`],
    [asJaap, 'PATCH', `/v1/concepten/${k}`],
    [owner, 'POST', `/v1/concepten/${k}/plaatsen`],
    [asJaap, 'POST', `/v1/concepten/${await concept()}/plaatsen`],
    [asDeelnemerA, 'POST', await bewerk(taak)],
    [asDeelnemerA, 'POST', await bewerk(pagina)],
  ];
  for (const wie of [asDeelnemerA, asAgentA, owner])
    for (const pad of [`${taak}/reacties`, `${pagina}/reacties`, antwoorden])
      routes.push([wie, 'POST', pad]);
  for (const wie of [asDeelnemerA, owner])
    routes.push([wie, 'POST', `${pagina}/passages`, passage]);
  for (const pad of [`${taak}/reacties`, `${pagina}/reacties`, antwoorden])
    routes.push([owner, 'POST', pad, { concept: true }]);
  // A note on a status, a reason and an answer are comments too.
  routes.push(
    [
      asBeheerderA,
      'POST',
      `/v1/paginas/${verzoek.id}/verzoek-status`,
      { status: 'beantwoord' },
      'reden',
    ],
    [
      asJaap,
      'POST',
      `${taak}/uitstel-behandelen`,
      { verzoek: uitstel.body.uitstel.id },
      'antwoord',
    ],
    [asBeheerderA, 'POST', `${taak}/klaar-melden`],
    [asBeheerderA, 'POST', `${taak}/afronden`],
    [owner, 'POST', `${taak}/heropenen`],
    [asBeheerderA, 'POST', `${taak}/vervallen`],
  );

  const inhoud = () =>
    ['reacties', 'passagereacties', 'passagegesprekken', 'concepten', 'gebeurtenissen'].map(
      (tabel) => get(t.db, `SELECT count(*) AS n FROM ${tabel}`)!.n,
    );
  for (const [wie, methode, pad, rest, veld = 'tekst'] of routes) {
    const naam = `${methode} ${pad} ${JSON.stringify(rest)}`;
    const voor = inhoud();
    const over = await wie(methode, pad, { ...rest, [veld]: `${vol}x` });
    assert.equal(over.status, 422, naam);
    assert.equal(over.body.error, `${veld}: ${TE_LANG}`, naam);
    assert.deepEqual(inhoud(), voor, naam);
    // What is stored counts: the white space around it goes, and a line break is one character.
    const net = await wie(methode, pad, { ...rest, [veld]: ` ${vol.slice(2)}\r\nx \n` });
    assert.ok(net.status === 200 || net.status === 201, `${naam}: ${JSON.stringify(net.body)}`);
  }
  for (const tabel of ['reacties', 'passagereacties', 'concepten'])
    assert.equal(get(t.db, `SELECT max(length(tekst)) AS n FROM ${tabel}`)!.n, REACTIE_MAX, tabel);
});

test('SAM-155 an edit counts with the hidden references back in it', async () => {
  const t = await metJaap();
  const doel = t.ids.conceptA;
  const dicht = `[@niet beschikbaar](/b/${doel})`;
  const kort = `[@X](/b/${doel})`;
  const lang = `[@${'G'.repeat(300)}](/b/${doel})`;
  const { taakA, gepubliceerdA } = t.ids;
  for (const [pad, web] of [
    [`/v1/taken/${taakA}`, `/t/${taakA}`],
    [`/v1/paginas/${gepubliceerdA}`, `/b/${gepubliceerdA}`],
  ] as const) {
    const plaats = async (tekst: string) => {
      const res = await t.asDeelnemerA('POST', `${pad}/reacties`, { tekst });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return Number(get(t.db, 'SELECT max(id) AS id FROM reacties')!.id);
    };
    const opgeslagen = (id: number) =>
      String(get(t.db, 'SELECT tekst FROM reacties WHERE id = ?', id)!.tekst);
    const bewerk = (id: number, tekst: string) =>
      t.asDeelnemerA('POST', `${pad}/reacties/${id}/bewerken`, { tekst });

    // Sent short, stored long: a repeated placeholder brings the long title back each time.
    const a = await plaats(`Zie ${lang}`);
    const veel = `${dicht} `.repeat(40);
    assert.ok(veel.length < 2_000);
    const over = await bewerk(a, veel);
    assert.equal(over.status, 422);
    assert.equal(over.body.error, `tekst: ${TE_LANG}`);
    assert.equal(opgeslagen(a), `Zie ${lang}`);
    assert.equal(
      get(t.db, 'SELECT count(*) AS n FROM reactie_versies WHERE reactie_id = ?', a)!.n,
      0,
    );
    // Exactly the limit fits, one character more does not.
    const vul = (tot: number) => `${dicht} ${'y'.repeat(tot - lang.length - 1)}`;
    assert.equal((await bewerk(a, vul(REACTIE_MAX + 1))).status, 422);
    assert.equal((await bewerk(a, vul(REACTIE_MAX))).status, 200);
    assert.equal(opgeslagen(a).length, REACTIE_MAX);

    // Stored at the limit, shown longer: the writer can send back what the form holds.
    const refs = `${kort} `.repeat(300);
    const b = await plaats(refs + 'x'.repeat(REACTIE_MAX - refs.length));
    const { text } = await t.deelnemerA.get(web);
    const [, max, waarde] = text.match(
      new RegExp(`id="reactie-bewerken-${b}"[^>]*?maxlength="(\\d+)"[^>]*>\\n([^<]*)<`),
    )!;
    assert.ok(waarde!.length > REACTIE_MAX && waarde!.length <= Number(max));
    const anders = waarde!.replace(/x$/, 'z');
    const res = await t.deelnemerA.post(`${web}/reacties/${b}/bewerken`, { tekst: anders });
    assert.equal(res.status, 303, String(res.status));
    assert.equal(opgeslagen(b).length, REACTIE_MAX);
    assert.ok(opgeslagen(b).endsWith('z') && opgeslagen(b).startsWith(kort));
    const teLang = await t.deelnemerA.post(`${web}/reacties/${b}/bewerken`, {
      tekst: `${anders}z`,
    });
    assert.equal(teLang.status, 422);
    assert.match(teLang.text, /hooguit 10\.000 tekens/);
    assert.ok(teLang.text.includes(`${anders.slice(-50)}z<`), 'the text stays in the form');
  }
});

test('SAM-155 a longer one from before the limit stays, and holds nothing back', async () => {
  const t = await metJaap();
  const { taakA, gepubliceerdA } = t.ids;
  const oud = 'o'.repeat(REACTIE_MAX + 5_000);
  for (const pad of [`/v1/taken/${taakA}`, `/v1/paginas/${gepubliceerdA}`]) {
    await t.asDeelnemerA('POST', `${pad}/reacties`, { tekst: 'x' });
    const id = Number(get(t.db, 'SELECT max(id) AS id FROM reacties')!.id);
    run(t.db, 'UPDATE reacties SET tekst = ? WHERE id = ?', oud, id);
    const bewerk = (tekst: string) =>
      t.asDeelnemerA('POST', `${pad}/reacties/${id}/bewerken`, { tekst });
    assert.equal((await t.asDeelnemerA('GET', pad)).body.reacties[0].tekst, oud);
    assert.equal((await bewerk(oud)).status, 200);
    // Shorter than it was is still too long: an edit is a new text.
    assert.equal((await bewerk(oud.slice(1))).status, 422);
    assert.equal((await bewerk(vol)).status, 200);
    assert.equal((await t.asDeelnemerA('POST', `${pad}/reacties`, { tekst: 'y' })).status, 201);

    const maak = async () => {
      const res = await t.owner('POST', `${pad}/reacties`, { tekst: 'x', concept: true });
      run(t.db, 'UPDATE concepten SET tekst = ? WHERE id = ?', oud, res.body.id);
      return `/v1/concepten/${res.body.id}`;
    };
    const k = await maak();
    assert.equal((await t.asJaap('PATCH', k, { tekst: oud })).status, 200);
    assert.equal((await t.asJaap('PATCH', k, { tekst: `${oud}x` })).status, 422);
    assert.equal((await t.asJaap('POST', `${k}/plaatsen`, { tekst: `${oud}x` })).status, 422);
    assert.equal((await t.asJaap('POST', `${k}/plaatsen`, { tekst: oud })).status, 201);
    assert.equal((await t.owner('POST', `${await maak()}/plaatsen`)).status, 201);
  }
  await t.asDeelnemerA('POST', `/v1/taken/${taakA}/reacties`, { tekst: 'weg' });
  const id = Number(get(t.db, 'SELECT max(id) AS id FROM reacties')!.id);
  run(t.db, 'UPDATE reacties SET tekst = ? WHERE id = ?', oud, id);
  assert.equal(
    (await t.asDeelnemerA('POST', `/v1/taken/${taakA}/reacties/${id}/intrekken`)).status,
    200,
  );
});

test('SAM-155 every field for a comment carries the limit, other texts keep theirs', async () => {
  const t = await metJaap();
  const { taakA, gepubliceerdA } = t.ids;
  await t.owner('PATCH', `/v1/paginas/${gepubliceerdA}`, { tekst: 'Tekst' });
  for (const pad of [`taken/${taakA}`, `paginas/${gepubliceerdA}`]) {
    await t.asDeelnemerA('POST', `/v1/${pad}/reacties`, { tekst: 'x' });
    await t.owner('POST', `/v1/${pad}/reacties`, { tekst: 'x', concept: true });
  }
  const velden = (text: string) =>
    Object.fromEntries(
      [...text.matchAll(/<textarea([^>]*)>/g)].map(([, a]) => [
        a!.match(/\bid="([^"]*?)(?:-\d+)?"/)![1]!,
        a!.match(/maxlength="(\d+)"/)?.[1],
      ]),
    );
  const jaap = async (pad: string) =>
    velden(await (await t.app.request(pad, { headers: { cookie: t.jaapCookie } })).text());
  const max = String(REACTIE_MAX);
  assert.deepEqual(velden((await t.deelnemerA.get(`/t/${taakA}`)).text), {
    'klaar-tekst': max,
    'uitstel-tekst': '100000',
    'reactie-bewerken': max,
    'reactie-tekst': max,
  });
  const pagina = {
    'passage-citaat': undefined,
    'passage-nieuw-tekst': max,
    'reactie-tekst': max,
  };
  assert.deepEqual(velden((await t.deelnemerA.get(`/b/${gepubliceerdA}`)).text), {
    ...pagina,
    'reactie-bewerken': max,
  });
  assert.deepEqual(await jaap(`/t/${taakA}`), {
    'afhandelen-tekst': max,
    'concept-tekst': max,
    'reactie-tekst': max,
  });
  assert.deepEqual(await jaap(`/b/${gepubliceerdA}`), { ...pagina, 'concept-tekst': max });
  const uitstel = { deadline: '2026-12-20', tekst: 'Meer tijd' };
  await t.asDeelnemerA('POST', `/v1/taken/${taakA}/uitstel`, uitstel);
  assert.equal((await jaap(`/t/${taakA}`))['uitstel-antwoord'], max);
  const bewerken = velden((await t.beheerderA.get(`/t/${taakA}/bewerken`)).text);
  assert.equal(bewerken['taak-beschrijving'], '100000');
});
