import assert from 'node:assert/strict';
import test from 'node:test';
import { eventById, weeg } from '../meldingen/meldingen.ts';
import { oorspronkelijkeVersies } from './passages.ts';
import { all } from '../opslag/db.ts';
import { twoProjects } from '../testing.ts';

const original = 'Samen lezen we de **eerste** versie.';
const citaat = 'de eerste versie';

test('een passagegesprek behoudt zijn citaat, versie en antwoorden naast de hoofdthread', async () => {
  const { owner, ids, asDeelnemerA, asBeheerderA } = await twoProjects();
  const pagina = '/v1/paginas/' + ids.gepubliceerdA;
  const passages = pagina + '/passages';
  const versie = (await owner('PATCH', pagina, { tekst: original })).body.gewijzigd;
  assert.equal(
    (await asDeelnemerA('POST', pagina + '/reacties', { tekst: 'Hoofdthread' })).status,
    201,
  );
  const input = { citaat, versie, tekst: 'Kun je dit toelichten?' };
  const gemaakt = await asDeelnemerA('POST', passages, input);
  assert.equal(gemaakt.status, 201, JSON.stringify(gemaakt.body));
  const thread = passages + '/' + gemaakt.body.id;
  assert.ok((await owner('PATCH', pagina, { tekst: 'Een herschreven passage.' })).status === 200);
  assert.equal((await asDeelnemerA('POST', passages, input)).status, 409);
  assert.equal(
    (await asBeheerderA('POST', thread + '/reacties', { tekst: 'Toelichting' })).status,
    201,
  );
  for (const status of ['opgelost', 'open', 'gearchiveerd']) {
    assert.equal((await asBeheerderA('PATCH', thread, { status })).status, 200);
    const [gesprek] = (await asDeelnemerA('GET', passages)).body;
    assert.equal(gesprek.id, gemaakt.body.id);
    assert.deepEqual([gesprek.status, gesprek.citaat, gesprek.versie], [status, citaat, versie]);
    assert.deepEqual(
      gesprek.reacties.map((r: { tekst: string }) => r.tekst),
      [input.tekst, 'Toelichting'],
    );
  }
  assert.deepEqual(
    (await asDeelnemerA('GET', pagina)).body.reacties.map((r: { tekst: string }) => r.tekst),
    ['Hoofdthread'],
  );
});

test('vermeldingen respecteren project en organisatie en verlenen geen documenttoegang', async () => {
  const { owner, ids, asDeelnemerA, asDeelnemerB, asAgentA, people, db } = await twoProjects();
  const pagina = '/v1/paginas/' + ids.gepubliceerdA;
  const passages = pagina + '/passages';
  const versie = (await owner('PATCH', pagina, { tekst: original })).body.gewijzigd;
  const vind = (q: string) => pagina + '/vermeldingen?q=' + encodeURIComponent(q);
  const query = vind(people.deelnemerB.naam);
  assert.deepEqual((await asDeelnemerA('GET', query)).body, []);
  assert.deepEqual((await asDeelnemerA('GET', vind(people.beheerderA.naam))).body, [
    { id: people.beheerderA.id, naam: people.beheerderA.naam },
  ]);
  const input = { citaat, versie, tekst: 'Vraag', vermeldingen: [people.deelnemerB.id] };
  const onzichtbaar = await asDeelnemerA('POST', passages, input);
  assert.equal(onzichtbaar.status, 422);
  assert.deepEqual(
    await asDeelnemerA('POST', passages, { ...input, vermeldingen: [999999] }),
    onzichtbaar,
  );
  assert.deepEqual((await asDeelnemerA('GET', passages)).body, []);
  await owner('POST', '/v1/organisaties', { naam: 'Proeforganisatie' });
  for (const slug of ['a', 'b'])
    assert.equal(
      (await owner('PATCH', '/v1/projecten/' + slug, { organisatie: 'Proeforganisatie' })).status,
      200,
    );
  assert.deepEqual((await asDeelnemerA('GET', query)).body, [
    { id: people.deelnemerB.id, naam: people.deelnemerB.naam },
  ]);
  const gemaakt = await asDeelnemerA('POST', passages, input);
  assert.equal(gemaakt.status, 201);
  const nieuws = all(
    db,
    "SELECT id FROM gebeurtenissen WHERE soort = 'passagegesprek.aangemaakt'",
  ).map((r) => eventById(db, Number(r.id))!);
  assert.equal(nieuws.length, 1);
  assert.equal(weeg(db, nieuws[0]!), null);
  const gelezen = async () =>
    (await asDeelnemerA('GET', passages)).body[0].reacties[0].vermeldingen;
  assert.deepEqual(await gelezen(), [{ id: people.deelnemerB.id, naam: people.deelnemerB.naam }]);
  assert.deepEqual((await asAgentA('GET', query)).body, []);
  assert.deepEqual((await asAgentA('GET', passages)).body[0].reacties[0].vermeldingen, []);
  await owner('PATCH', '/v1/projecten/b', { organisatie: null });
  assert.deepEqual(await gelezen(), []);
  for (const [method, suffix, body] of [
    ['GET', '/passages', undefined],
    ['GET', '/vermeldingen?q=Deel', undefined],
    ['POST', '/passages', input],
    ['POST', '/passages/' + gemaakt.body.id + '/reacties', { tekst: 'Antwoord' }],
    ['PATCH', '/passages/' + gemaakt.body.id, { status: 'opgelost' }],
  ] as const) {
    assert.equal((await asDeelnemerB(method, pagina + suffix, body)).status, 404);
    assert.equal(
      (await asDeelnemerA(method, '/v1/paginas/' + ids.conceptA + suffix, body)).status,
      404,
    );
  }
  assert.equal((await asAgentA('GET', '/v1/paginas/' + ids.paginaB + '/passages')).status, 403);
});

test('ook de eigenaar en beheerder kunnen passagegesprekken op een concept niet wijzigen', async () => {
  const { owner, ids, asBeheerderA } = await twoProjects();
  const pagina = '/v1/paginas/' + ids.gepubliceerdA;
  const passages = pagina + '/passages';
  const versie = (await owner('PATCH', pagina, { tekst: original })).body.gewijzigd;
  const input = { citaat, versie, tekst: 'Kun je dit toelichten?' };
  const gemaakt = await owner('POST', passages, input);
  assert.equal(gemaakt.status, 201);
  const thread = passages + '/' + gemaakt.body.id;
  const concept = await owner('PATCH', pagina, { status: 'concept' });
  assert.equal(concept.status, 200);
  for (const call of [owner, asBeheerderA]) {
    assert.equal(
      (await call('POST', passages, { ...input, versie: concept.body.gewijzigd })).status,
      403,
    );
    assert.equal((await call('POST', thread + '/reacties', { tekst: 'Antwoord' })).status, 403);
    assert.equal((await call('PATCH', thread, { status: 'opgelost' })).status, 403);
    const gelezen = await call('GET', passages);
    assert.equal(gelezen.status, 200);
    assert.deepEqual(gelezen.body, [gemaakt.body]);
  }
});

test('de versie die de tekst verving bepaalt de oorspronkelijke plek en de versielink', async () => {
  const { owner, ids, asDeelnemerA } = await twoProjects();
  const pagina = '/v1/paginas/' + ids.gepubliceerdA;
  const passages = pagina + '/passages';
  const tekst =
    '## Ronde één\n\nOud detail met een volledige inleiding. De vergadering beslist over **de keuze**. Gedeeld. Een toelichting op de uitkomst.\n\n## Ronde twee\n\nGedeeld.';
  const versie = (await owner('PATCH', pagina, { tekst })).body.gewijzigd;
  for (const citaat of ['de keuze', 'Gedeeld.', 'Oud detail']) {
    const gemaakt = await asDeelnemerA('POST', passages, { citaat, versie, tekst: 'Een vraag' });
    assert.equal(gemaakt.status, 201);
  }
  await owner('PATCH', pagina, { status: 'afgerond' });
  assert.equal((await asDeelnemerA('GET', passages)).body[0].positie, 1);
  await owner('PATCH', pagina, {
    tekst:
      'Een inleiding.\n\n## Ronde één\n\nDe vergadering beslist over de keuze. Gedeeld. Een toelichting op de uitkomst.',
  });
  const bronId = (await owner('GET', pagina + '/versies')).body[0].id;
  await owner('PATCH', pagina, {
    tekst:
      'Nieuwe tekst.\n\n## Ronde één\n\nDe vergadering beslist over de keuze. Gedeeld. Een toelichting op de uitkomst.',
  });
  const gesprekken = (await asDeelnemerA('GET', passages)).body;
  const [uniek, dubbel, weg] = gesprekken;
  assert.equal(uniek.positie, 1);
  assert.equal(uniek.voor, 'Nieuwe tekst. Ronde één De vergadering beslist over');
  assert.equal(uniek.na, '. Gedeeld. Een toelichting op de uitkomst.');
  assert.equal(dubbel.aantal, 1);
  assert.equal(dubbel.positie, null);
  assert.equal(weg.aantal, 0);
  assert.equal(weg.positie, null);
  assert.equal((await asDeelnemerA('GET', pagina + '/versies')).status, 404);
  const versies = (await owner('GET', pagina + '/versies')).body;
  const links = oorspronkelijkeVersies(gesprekken, versies);
  assert.equal(links.get(uniek.id), bronId);
  assert.equal(links.get(dubbel.id), bronId);
  assert.equal(links.get(weg.id), bronId);
});

test('alleen de unieke selectie blijft gekoppeld bij herhaling en context blijft versiegebonden', async () => {
  const { owner, ids, asDeelnemerA } = await twoProjects();
  const pagina = '/v1/paginas/' + ids.gepubliceerdA;
  const passages = pagina + '/passages';
  const sectie = (naam: string) =>
    '## Verslag\n\n' + 'Proef '.repeat(15) + naam + ' over kosten. ' + 'Uitleg '.repeat(15);
  const tekst = sectie('Oost') + '\n\n' + sectie('West');
  const versie = (await owner('PATCH', pagina, { tekst })).body.gewijzigd;
  const input = {
    citaat: 'over kosten',
    versie,
    tekst: 'Welke bedragen?',
    voor: ('Proef '.repeat(15) + 'West').slice(-80).trim(),
    na: ('. ' + 'Uitleg '.repeat(15)).slice(0, 80).trim(),
  };
  const gemaakt = await asDeelnemerA('POST', passages, input);
  assert.equal(gemaakt.status, 201);
  assert.equal(gemaakt.body.positie, 2);
  assert.equal(gemaakt.body.aantal, 2);
  assert.equal((await owner('POST', passages, { ...input, voor: 'onjuist' })).body.positie, null);
  assert.equal((await owner('POST', passages, { ...input, na: 'x'.repeat(81) })).status, 422);
  await owner('PATCH', pagina, { tekst: sectie('Noord') + '\n\n' + tekst });
  const lees = async () => (await asDeelnemerA('GET', passages)).body[0];
  assert.equal((await lees()).positie, 3);
  await owner('PATCH', pagina, { tekst: sectie('West') + '\n\n' + tekst });
  assert.equal((await lees()).positie, null);
  await owner('PATCH', pagina, { tekst: sectie('Oost') });
  const over = await lees();
  assert.equal(over.positie, null);
  assert.equal(over.aantal, 1);
  assert.doesNotMatch(JSON.stringify(over), /West|citaat_voor|citaat_na/);
});

test('overlappende citaten en de titel tellen mee voor de positie', async () => {
  const { owner, ids } = await twoProjects();
  const pagina = '/v1/paginas/' + ids.gepubliceerdA;
  const versie = (await owner('PATCH', pagina, { titel: 'aaa', tekst: 'aaaa' })).body.gewijzigd;
  const gemaakt = await owner('POST', pagina + '/passages', {
    citaat: 'aaa',
    versie,
    tekst: 'Citaat',
    voor: 'a',
    na: '',
  });
  assert.equal(gemaakt.body.positie, 3);
  assert.equal(gemaakt.body.aantal, 3);
});

test('een unieke zin op een andere plek krijgt niet het gesprek van de verdwenen zin', async () => {
  const { owner, ids, asDeelnemerA } = await twoProjects();
  const pagina = '/v1/paginas/' + ids.gepubliceerdA;
  const citaat = 'De controle is klaar';
  const tekst = '## Oude route\n\nBij brug A. ' + citaat + '. Volgende halte.';
  const versie = (await owner('PATCH', pagina, { tekst })).body.gewijzigd;
  for (const context of [{}, { voor: 'Oude route Bij brug A.', na: '. Volgende halte.' }]) {
    const aanmaak = await asDeelnemerA('POST', pagina + '/passages', {
      citaat,
      versie,
      tekst: 'Wat is er gecontroleerd?',
      ...context,
    });
    assert.equal(aanmaak.status, 201);
  }
  await owner('PATCH', pagina, { tekst: 'Een nieuwe inleiding.\n\n' + tekst });
  const lees = async () => (await asDeelnemerA('GET', pagina + '/passages')).body;
  for (const gesprek of await lees()) assert.equal(gesprek.positie, 1);
  await owner('PATCH', pagina, { tekst: '## Nieuwe route\n\nBij spoor B. ' + citaat + '. Einde.' });
  for (const gesprek of await lees()) {
    assert.equal(gesprek.aantal, 1);
    assert.equal(gesprek.positie, null);
    assert.equal(gesprek.voor, undefined);
  }
});

test('dezelfde zin in een ander veld of met een andere buur is geen betrouwbare koppeling', async () => {
  const citaat = 'De controle is klaar';
  const tekst = (plek: string, vervolg: string) => plek + citaat + vervolg;
  const links = '## Oude route\n\nBij brug A. ';
  const rechts = '. De volgende controle is op 1 januari.';
  for (const [van, naar] of [
    [
      { titel: citaat, tekst: 'Eerste tekst.' },
      { titel: 'Nieuwe titel', tekst: citaat },
    ],
    [{ tekst: citaat }, { tekst: 'Vervangen.', klaar_als: citaat }],
    [{ tekst: citaat }, { tekst: tekst(links, rechts) }],
    [{ tekst: tekst(links, rechts) }, { tekst: tekst('## Nieuwe route\n\nBij spoor B. ', rechts) }],
    [{ tekst: tekst(links, rechts) }, { tekst: tekst(links, '. Een andere uitkomst.') }],
  ] as const) {
    const { owner, ids, asDeelnemerA } = await twoProjects();
    const pagina = '/v1/paginas/' + ids.gepubliceerdA;
    const versie = (await owner('PATCH', pagina, van)).body.gewijzigd;
    const gesprek = await asDeelnemerA('POST', pagina + '/passages', {
      citaat,
      versie,
      tekst: 'Welke controle?',
    });
    assert.equal(gesprek.body.positie, 1);
    assert.equal((await owner('PATCH', pagina, naar)).status, 200);
    const [nieuw] = (await asDeelnemerA('GET', pagina + '/passages')).body;
    assert.equal(nieuw.aantal, 1);
    assert.equal(nieuw.positie, null);
  }
});
