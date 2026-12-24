// SAM-136: what one text may cost has a bound, above which nothing is searched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PUBLIC_URL } from '../testing.ts';
import {
  herstelVerwijzingen,
  maskeerVerwijzingen,
  MAX_HAKEN,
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
