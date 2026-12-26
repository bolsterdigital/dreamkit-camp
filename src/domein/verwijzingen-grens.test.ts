// SAM-136: what one text may cost has a bound, above which nothing is searched. SAM-138: so has
// what the texts of one answer cost together.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEXT_MAX } from '../api/bodies.ts';
import { verwijzingTokens } from '../blocks/markdown.ts';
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
    assert.equal((await t.asDeelnemerA('POST', `${pad}/reacties`, { tekst })).status, 201);
  // Equal texts are one reading, so each gets its own.
  for (let i = 0; i < 6; i++)
    t.db.prepare('UPDATE reacties SET tekst = tekst || ? WHERE id = ?').run(String(i), i + 1);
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
  // Marks and bare addresses are left out of it: they do not move a link.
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
