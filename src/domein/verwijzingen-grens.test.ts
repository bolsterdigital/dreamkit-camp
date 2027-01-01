// SAM-136: what one text may cost has a bound, above which nothing is searched. SAM-138: so has
// what the texts of one answer cost together.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEXT_MAX } from '../api/bodies.ts';
import { renderMarkdown, verwijzingTokens } from '../blocks/markdown.ts';
import { PUBLIC_URL, twoProjects } from '../testing.ts';
import {
  herstelVerwijzingen,
  LEESBUDGET,
  leesbudget,
  maskeerAntwoord,
  maskeerVerwijzingen,
  MAX_HAKEN,
  MAX_HERSTELD,
  zonderTitels,
  type Zicht,
} from './verwijzingen.ts';

const WEG = '(tekst met een niet-beschikbare verwijzing)';
const D = '/b/1234567';
const DICHT = `[@niet beschikbaar](${D})`;
const zicht: Zicht = { basis: PUBLIC_URL, leest: ({ id }) => id !== '1234567' };
const ieder: Zicht = { basis: PUBLIC_URL, leest: () => true };
/** A hidden reference and open links after it: `haken` brackets in all. */
const tekst = (haken: number, eerste = `[GEHEIM](${D})`) =>
  eerste + ' [a](/b/7654321)'.repeat(haken / 2 - 1);

test('SAM-136 up to the bound a text is masked, above it withheld from who may not open a target', () => {
  const net = tekst(MAX_HAKEN);
  const over = tekst(MAX_HAKEN + 2);
  assert.equal(maskeerVerwijzingen(net, zicht), net.replace(`[GEHEIM](${D})`, DICHT));
  assert.equal(maskeerVerwijzingen(over, zicht), WEG);
  // However the address is written, for a definition alone, and for one link full of brackets.
  for (const eerste of [
    `[GEHEIM](${PUBLIC_URL.toUpperCase()}/x/..${D})`,
    `[a]: ${D} "GEHEIM"\n\n[b](/p)`,
    `[${'\\]'.repeat(MAX_HAKEN)}](${D})`,
  ])
    assert.equal(
      maskeerVerwijzingen(tekst(MAX_HAKEN + 2, eerste), zicht),
      WEG,
      eerste.slice(0, 40),
    );
  // Who may open everything, and a text that hides nothing, keep it as it is.
  assert.equal(maskeerVerwijzingen(over, ieder), over);
  const open = tekst(MAX_HAKEN + 2, '[x](/b/7654321)');
  assert.equal(maskeerVerwijzingen(open, zicht), open);
  // A placeholder hides nothing any more.
  const eigen = tekst(MAX_HAKEN + 2, DICHT);
  assert.equal(maskeerVerwijzingen(eigen, zicht), eigen);
});

test('SAM-136 a withheld text is not translated, and only who may read it can edit it', () => {
  const over = tekst(MAX_HAKEN + 2);
  assert.equal(zonderTitels(over, PUBLIC_URL), undefined);
  assert.throws(() => herstelVerwijzingen('Anders', over, zicht), /vraag de beheerder/);
  assert.equal(herstelVerwijzingen('Anders', over, ieder), 'Anders');
  assert.equal(herstelVerwijzingen(WEG, over, zicht), over);
});

test('SAM-136 a repeated placeholder cannot make the stored text grow without end', () => {
  const lang = `[${'G'.repeat(50_000)}](${D})`;
  assert.equal(herstelVerwijzingen(`${DICHT} x`, lang, zicht), `${lang} x`);
  for (const [nieuw, oud] of [
    [`${DICHT} `.repeat(500), lang],
    [`${DICHT} `.repeat(MAX_HAKEN), `[G](${D})`],
  ] as const)
    assert.throws(() => herstelVerwijzingen(nieuw, oud, zicht), {
      status: 422,
      message: /te groot/,
    });
});

test('SAM-136 a label or title of any length is masked, and gives no error', () => {
  for (const bron of [
    `[${'r'.repeat(98_000)}](${D})`,
    `[${'r\n'.repeat(5_000)}](${D})`,
    `[a]: ${D} "${'r'.repeat(98_000)}"`,
    `[a]: ${D} "${'r\n'.repeat(5_000)}"`,
  ])
    assert.ok(maskeerVerwijzingen(bron, zicht).length < 50, bron.slice(0, 20));
});

const NIET_GETOOND = '(tekst niet getoond: hier staat te veel tekst bij elkaar)';
/** A text of this length with one reference. */
const vol = (lengte: number, ref = `[GEHEIM](${D})`) =>
  ref + ' '.repeat(3) + 'x'.repeat(lengte - ref.length - 3);

test('SAM-138 a restored text is no longer than one that is sent', () => {
  assert.ok(MAX_HERSTELD <= TEXT_MAX);
  const lang = `[${'G'.repeat(TEXT_MAX - 100)}](${D})`;
  assert.throws(() => herstelVerwijzingen(`${DICHT} ${'x'.repeat(200)}`, lang, zicht), {
    status: 422,
    message: /te groot/,
  });
});

test('SAM-138 the texts of one answer share a budget, and what no longer fits is not read', () => {
  assert.equal(LEESBUDGET, 400_000);
  const groot = Array.from({ length: 6 }, (_, i) => vol(TEXT_MAX - i));
  const kaal = 'y'.repeat(TEXT_MAX);
  const antwoord = {
    titel: `[GEHEIM](${D})`,
    tekst: `Zie [GEHEIM](${D})`,
    // The log names the text it became and the text it was: one reading.
    log: [{ van: `Zie [GEHEIM](${D})` }, { van: groot[0], naar: groot[1] }, { van: groot[1] }],
    reacties: [...groot.slice(2), kaal, `Kort [GEHEIM](${D})`, '[x](/b/7654321)'],
  };
  const budget = leesbudget();
  const gezien = maskeerAntwoord(antwoord, { ...zicht, budget }) as typeof antwoord;
  const dicht = (tekst: string | undefined) => tekst!.replace(`[GEHEIM](${D})`, DICHT);
  assert.equal(gezien.titel, antwoord.titel);
  assert.equal(gezien.tekst, `Zie ${DICHT}`);
  assert.deepEqual(gezien.log.slice(1), [
    { van: dicht(groot[0]), naar: dicht(groot[1]) },
    { van: dicht(groot[1]) },
  ]);
  // A text that is too long now leaves room for a short one, and one without an address is free.
  assert.deepEqual(gezien.reacties, [
    dicht(groot[2]),
    NIET_GETOOND,
    NIET_GETOOND,
    NIET_GETOOND,
    kaal,
    `Kort ${DICHT}`,
    '[x](/b/7654321)',
  ]);
  assert.ok(budget.over >= 0 && budget.over < TEXT_MAX);
  // Who may open the target gets the same ones, so it says nothing about the target.
  const open = maskeerAntwoord(antwoord, { ...ieder, budget: leesbudget() }) as typeof antwoord;
  assert.deepEqual(
    open.reacties.map((tekst) => tekst === NIET_GETOOND),
    gezien.reacties.map((tekst) => tekst === NIET_GETOOND),
  );
});

test('SAM-138 each answer has its own budget, and saving does not count', async () => {
  const t = await twoProjects();
  const { taakA } = t.ids;
  const pad = `/v1/taken/${taakA}`;
  const tekst = vol(TEXT_MAX - 1000);
  for (let i = 0; i < 6; i++)
    assert.equal((await t.asDeelnemerA('POST', `${pad}/reacties`, { tekst: 'x' })).status, 201);
  // As long as they could be before SAM-155. Equal texts are one reading, so each gets its own.
  for (let i = 0; i < 6; i++)
    t.db.prepare('UPDATE reacties SET tekst = ? WHERE id = ?').run(tekst + String(i), i + 1);
  const beschrijving = `Zie [GEHEIM](${D}) en doe het`;
  assert.equal((await t.owner('PATCH', pad, { beschrijving })).status, 200);
  for (const lees of [t.asDeelnemerA, t.asBeheerderA, t.owner, t.asAgentA, t.asDeelnemerA]) {
    const { status, body } = await lees('GET', pad);
    assert.equal(status, 200);
    assert.equal(body.beschrijving, `Zie ${DICHT} en doe het`);
    const weg = body.reacties.map((r: { tekst: string }) => r.tekst === NIET_GETOOND);
    assert.deepEqual(weg, [false, false, false, false, true, true]);
    assert.doesNotMatch(JSON.stringify(body), /GEHEIM/);
  }
  // What was not shown is not what the text now says.
  for (const nieuw of [NIET_GETOOND, `${NIET_GETOOND} en meer`]) {
    const res = await t.owner('PATCH', pad, { beschrijving: nieuw });
    assert.equal(res.status, 422);
    assert.match(res.body.error, /niet getoond/);
  }
  assert.equal(herstelVerwijzingen(`${NIET_GETOOND}!`, NIET_GETOOND, zicht), `${NIET_GETOOND}!`);
});

test('SAM-138 a reading for the mask finds the links the page has, whatever stands around them', () => {
  // Bare addresses in the text around a link are left out of it: they do not move one.
  const bron = [
    `**[a](${D})** _x_ ~~[b](/p)~~ http://a.nl/[c](/q) *[d*](/r)*`,
    `![*e* [f](/s)](/t) {:status positive goed} {:status positive [g](/u)}`,
    '- zonder haak\n- [h][1]\n\n[1]: /v',
  ].join('\n\n');
  const adressen = (alsPagina: boolean) =>
    verwijzingTokens(bron, alsPagina).map(({ href }) => href);
  const reactie = [D, '/p', '/r', '/t', '/s', '/u', '/v'];
  assert.deepEqual(adressen(false), reactie);
  assert.deepEqual(
    adressen(true),
    reactie.filter((href) => href !== '/u'),
  );
});

test('SAM-138 a reading for the mask closes the pending text where the page does', () => {
  // After a mark of bold, italic or struck text the page finds no bare address while it looks
  // for the end of a label, so the label ends at its bracket. A reading that leaves those marks
  // out lets the address take the bracket along: no link for the mask, and one on the page.
  const titel = `@Notulen http://a.nl/\\[v2](${D})`;
  const vet = `Zie ook **[${titel}** hier.`;
  const gemaskeerd = maskeerVerwijzingen(vet, zicht);
  assert.equal(gemaskeerd, `Zie ook **${DICHT}** hier.`);
  const getoond = String(renderMarkdown(gemaskeerd));
  assert.match(getoond, /<strong><span class="verwijzing-dicht"/);
  assert.doesNotMatch(getoond, /Notulen/);
  assert.equal(zonderTitels(vet, PUBLIC_URL)?.tekst, 'Zie ook **[@REF1](/b/REF1)** hier.');
  // Whatever the mark, the bracket and the place: no link to the target is left on the page.
  const vormen = [
    (deel: string) => `Zie ook ${deel} hier.`,
    (deel: string) => `- een punt met ${deel}`,
    (deel: string) => `| kolom |\n| --- |\n| een cel met ${deel} |`,
    (deel: string) => `{:status positive goed} en dan ${deel}`,
  ];
  for (const teken of ['*', '**', '***', '_', '__', '~~', '~~~'])
    for (const haak of ['\\[v2', 'x\\[y', '\\]'])
      for (const soort of ['[@', '!['])
        for (const vorm of vormen) {
          const bron = vorm(`${teken}${soort}Notulen https://a.nl/p${haak}](${D})${teken}`);
          const pagina = String(renderMarkdown(maskeerVerwijzingen(bron, zicht)));
          assert.doesNotMatch(pagina, /href="\/b\/1234567"/, bron);
          assert.doesNotMatch(zonderTitels(bron, PUBLIC_URL)?.tekst ?? '', /Notulen/, bron);
        }
  // A text without a definition has no list of them on the page, so the mask reads it without
  // one. With an empty list the parser tries `[ab][…]` as a reference, keeps what it skipped on
  // the way, and then finds no link where the page has one.
  const zonderDefinitie = `[ab][@Notulen http://a.nl/[T](/b/7654321)](${D})`;
  assert.match(String(renderMarkdown(zonderDefinitie)), /<a href="\/b\/1234567"[^>]*>@Notulen /);
  assert.equal(maskeerVerwijzingen(zonderDefinitie, zicht), `[ab]${DICHT}`);
  // The other way round: the page shows a bare address here, so the mask reads no link, leaves
  // the text as it is and takes an edit of it.
  const niemand: Zicht = { basis: PUBLIC_URL, leest: () => false };
  const kaal = `*** [! http://a.nl/[T](${D}#k*)](/b/9999999)`;
  assert.deepEqual(verwijzingTokens(kaal), []);
  assert.equal(maskeerVerwijzingen(kaal, niemand), kaal);
  assert.match(
    String(renderMarkdown(kaal)),
    /<a href="http:\/\/a\.nl\/%5BT%5D\(\/b\/1234567#k\*\)"/,
  );
  assert.equal(herstelVerwijzingen(`${kaal} en meer`, kaal, niemand), `${kaal} en meer`);
  assert.equal(zonderTitels(kaal, PUBLIC_URL)?.tekst, kaal);
});

test('SAM-139 the eigenaar can replace a text that is withheld from everybody, nobody else can', async () => {
  const t = await twoProjects();
  const { gepubliceerdA: pagina, taakA: taak } = t.ids;
  const eigenaar = t.asBeheerderA;
  // A link to an id that does not exist, in a list of more checkboxes than the mask searches.
  const slot = `[GEHEIM](${D})\n\n${'- [ ] taak\n'.repeat(MAX_HAKEN / 2)}`;
  const opSlot = () => {
    t.db
      .prepare('UPDATE paginas SET tekst = ?, klaar_als = ? WHERE id = ?')
      .run(slot, slot, pagina);
    t.db.prepare('UPDATE taken SET beschrijving = ? WHERE id = ?').run(slot, taak);
  };
  const paden = [
    [`/v1/paginas/${pagina}`, 'tekst'],
    [`/v1/paginas/${pagina}`, 'klaar_als'],
    [`/v1/taken/${taak}`, 'beschrijving'],
  ] as const;
  const inLog = () =>
    t.db
      .prepare("SELECT * FROM gebeurtenissen WHERE soort = 'tekst.achtergehouden_vervangen'")
      .all();
  opSlot();
  // A beheerder, a project token and a deelnemer, who wrote the page.
  t.db
    .prepare("UPDATE paginas SET soort = 'notitie', auteur = ?, auteur_persoon = ? WHERE id = ?")
    .run(`persoon:${t.people.deelnemerA.id}`, t.people.deelnemerA.id, pagina);
  for (const [pad, veld] of paden)
    for (const kijker of [t.asDeelnemerA, t.asBeheerderA, t.asAgentA]) {
      assert.equal((await kijker('GET', pad)).body[veld], WEG);
      const res = await kijker('PATCH', pad, { [veld]: 'Nieuw' });
      assert.ok([403, 422].includes(res.status), `${pad} ${veld} ${res.status}`);
      assert.doesNotMatch(JSON.stringify(res.body), /GEHEIM/);
    }
  assert.equal((await t.asDeelnemerA('PATCH', paden[0][0], { tekst: 'Nieuw' })).status, 422);
  assert.equal(inLog().length, 0);

  // With the owner token, and logged in to the app.
  const { id } = t.people.beheerderA;
  assert.equal((await t.owner('PATCH', `/v1/personen/${id}`, { eigenaar: true })).status, 200);
  for (const schrijver of [t.owner, eigenaar]) {
    opSlot();
    const begin = inLog().length;
    for (const [i, [pad, veld]] of paden.entries()) {
      // Around it, or as it stands, is not a replacement.
      const eromheen = await schrijver('PATCH', pad, { [veld]: `${WEG} en meer` });
      assert.equal(eromheen.status, 422);
      assert.match(eromheen.body.error, /in haar geheel/);
      const zelfde = await schrijver('PATCH', pad, { [veld]: WEG });
      assert.equal(zelfde.body[veld], WEG);
      assert.equal(inLog().length, begin + i);

      const res = await schrijver('PATCH', pad, { [veld]: `Nieuwe ${veld}` });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body[veld], `Nieuwe ${veld}`);
      assert.doesNotMatch(JSON.stringify(res.body), /GEHEIM/);
      assert.equal((await t.asDeelnemerA('GET', pad)).body[veld], `Nieuwe ${veld}`);
      const log = inLog();
      assert.equal(log.length, begin + i + 1);
      assert.deepEqual(JSON.parse(String(log.at(-1)!.gegevens)), { velden: [veld] });
      assert.ok(log.at(-1)!.pagina_id === pagina || log.at(-1)!.taak_id === taak);
    }
    // The old text stays in the versions and in the log of the task, withheld there too.
    const versies = (await schrijver('GET', `/v1/paginas/${pagina}/versies`)).body;
    const oud = await schrijver('GET', `/v1/paginas/${pagina}/versies/${versies[0].id}`);
    assert.equal(oud.body.klaar_als, WEG);
    for (const pad of [`/v1/taken/${taak}`, `/v1/paginas/${pagina}`])
      assert.doesNotMatch(JSON.stringify((await schrijver('GET', pad)).body), /GEHEIM/);
  }
});

test('SAM-139 the eigenaar replaces it from the editor too, and nothing changes for a masked text', async () => {
  const t = await twoProjects();
  const { gepubliceerdA: pagina } = t.ids;
  const { id } = t.people.beheerderA;
  await t.owner('PATCH', `/v1/personen/${id}`, { eigenaar: true });
  const slot = `[GEHEIM](${D})\n\n${'- [ ] taak\n'.repeat(MAX_HAKEN / 2)}`;
  t.db.prepare('UPDATE paginas SET tekst = ? WHERE id = ?').run(slot, pagina);
  const nu = (await t.asBeheerderA('GET', `/v1/paginas/${pagina}`)).body;
  const werk = crypto.randomUUID();
  const bewaard = await t.asBeheerderA('POST', '/v1/werkversies', {
    id: werk,
    project: 'a',
    bron: pagina,
    basis: nu.gewijzigd,
    revisie: 0,
    verzoek: crypto.randomUUID(),
    soort: nu.soort,
    titel: nu.titel,
    tekst: 'Vanuit de editor',
    klaar_als: nu.klaar_als,
  });
  assert.equal(bewaard.status, 200, JSON.stringify(bewaard.body));
  const gedeeld = await t.asBeheerderA('POST', `/v1/werkversies/${werk}/delen`, {
    revisie: 1,
    status: 'gepubliceerd',
  });
  assert.equal(gedeeld.status, 200, JSON.stringify(gedeeld.body));
  const log = t.db.prepare('SELECT soort, gegevens FROM gebeurtenissen').all();
  assert.deepEqual(
    log.filter((e) => e.soort === 'tekst.achtergehouden_vervangen').map((e) => e.gegevens),
    ['{"velden":["tekst"]}'],
  );
  assert.equal(
    (await t.asDeelnemerA('GET', `/v1/paginas/${pagina}`)).body.tekst,
    'Vanuit de editor',
  );
  // A text that is masked and not withheld still gets its reference back, for the eigenaar too.
  const eigenaar = { ...zicht, eigenaar: true };
  const nooit = () => assert.fail('nothing was withheld');
  const bron = `Zie [GEHEIM](${D})`;
  assert.equal(herstelVerwijzingen(`${DICHT}!`, bron, eigenaar, nooit), `[GEHEIM](${D})!`);
  assert.equal(herstelVerwijzingen('Weg', bron, eigenaar, nooit), 'Weg');
  // Without somebody to log it there is no replacing.
  assert.throws(() => herstelVerwijzingen('Weg', slot, eigenaar), /vraag de beheerder/);
});
