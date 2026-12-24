// SAM-135: a link leads to a page however its address is written, and the mask reads it like
// the browser and the server do.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doelVan } from '../blocks/verwijzing.ts';
import { PUBLIC_URL } from '../testing.ts';
import {
  herstelVerwijzingen,
  maskeerResponse,
  maskeerVerwijzingen,
  zonderTitels,
  type Zicht,
} from './verwijzingen.ts';

const HOST = PUBLIC_URL.replace(/^https?:\/\//, '');
const zicht: Zicht = { basis: PUBLIC_URL, leest: ({ id }) => id !== '1234567' };
const ieder: Zicht = { basis: PUBLIC_URL, leest: () => true };
const DICHT = '[@niet beschikbaar](/b/1234567)';

/** Each of these was followed in Chrome and WebKit and ended up on the page. */
const OP_DE_PAGINA = [
  '/b/&#49;234567',
  '/b/&#x31;234567',
  '/b\\/1234567',
  '/&#98;/1234567',
  '&sol;b&sol;1234567',
  `${PUBLIC_URL}/b\\/1234567`,
  `HTTPS://${HOST.toUpperCase()}/b/1234567`,
  `http://${HOST}/b/1234567`,
  `https://x@${HOST}/b/1234567`,
  `//${HOST}/b/1234567`,
  '/b/%31234567',
  '/%62/1234567',
  '/b/\\%31234567',
  '/b/&percnt;31234567',
  '/b/&#37;&#51;1234567',
  '/x/../b/1234567',
  '/x/%2e%2e/b/1234567',
  '/b/7654321/../1234567',
  '/b//1234567',
  '../b/1234567',
  'b/1234567',
  '1234567',
  './1234567',
  '</x/../b/1234567>',
  '/x/../b/1234567?x=1#k',
];
const ERNAAST = [
  '//b/1234567',
  '/B/1234567',
  '/b%2F1234567',
  '/b/%2531234567',
  '/b\\\\1234567',
  '/b/12345678',
  '/b/1234567/../7654321',
  'https://example.org/b/1234567',
  `https://example.org/?x=${PUBLIC_URL}/b/1234567`,
  'mailto:1234567',
  '#1234567',
];

test('SAM-135 a hidden title goes out by no way to write the address', async () => {
  for (const adres of OP_DE_PAGINA) {
    for (const [bron, gezien] of [
      [`Zie [GEHEIM](${adres}).`, `Zie ${DICHT}.`],
      [`Zie ![GEHEIM](${adres} "GEHEIM").`, `Zie ${DICHT}.`],
      [`Zie [GEHEIM][1].\n\n[1]: ${adres}\n`, `Zie ${DICHT}.\n\n\n`],
      [`Zie dit.\n\n[1]: ${adres} "GEHEIM"\n`, 'Zie dit.\n\n\n'],
      [`Zie [GEHEIM](${adres}) en \`[GEHEIM](${adres})\`.`, `Zie ${DICHT} en \`${DICHT}\`.`],
      [`[1]: ${adres} "GEHEIM"\n\n~~~\n[2]: ${adres} "GEHEIM"\n~~~`, '\n\n~~~\n\n~~~'],
    ] as const) {
      assert.equal(maskeerVerwijzingen(bron, zicht), gezien, bron);
      assert.equal(maskeerVerwijzingen(bron, ieder), bron, bron);
      const antwoord = await maskeerResponse(Response.json({ tekst: bron }), () => zicht);
      assert.deepEqual(await antwoord.json(), { tekst: gezien }, bron);
    }
  }
});

test('SAM-135 an address that ends up elsewhere stays, and one that passes another page counts', () => {
  for (const adres of ERNAAST) {
    const bron = `Zie [open](${adres}).`;
    assert.equal(maskeerVerwijzingen(bron, zicht), bron);
  }
  assert.deepEqual(doelVan('/b/1234567/../7654321', PUBLIC_URL), { soort: 'b', id: '7654321' });
  assert.deepEqual(doelVan('/b/1234567/versies/2', PUBLIC_URL), { soort: 'b', id: '1234567' });
  assert.deepEqual(doelVan('../t/1234567', PUBLIC_URL), { soort: 't', id: '1234567' });
  assert.equal(doelVan('/b/%zz1234567', PUBLIC_URL), undefined);
});

test('SAM-135 an edit keeps the address as it was written, and refuses a copy of it', () => {
  for (const adres of OP_DE_PAGINA) {
    const bron = `Zie [GEHEIM](${adres}) hier.`;
    const gezien = maskeerVerwijzingen(bron, zicht);
    assert.equal(
      herstelVerwijzingen(gezien.replace('Zie', 'Lees'), bron, zicht),
      bron.replace('Zie', 'Lees'),
      adres,
    );
    assert.throws(
      () => herstelVerwijzingen(gezien.replace(DICHT, `\`${DICHT}\``), bron, zicht),
      /alleen als gewone link/,
      adres,
    );
  }
});

test('SAM-135 the translation model gets no title, and each reader their own text back', () => {
  for (const adres of OP_DE_PAGINA) {
    const bron = `Zie [GEHEIM](${adres}) hier.`;
    const kaal = zonderTitels(bron, PUBLIC_URL);
    assert.equal(kaal?.tekst, 'Zie [@REF1](/b/1234567) hier.', adres);
    const vertaald = kaal.tekst.replace('Zie', 'See').replace('hier', 'here');
    assert.equal(kaal.vulIn(vertaald, zicht), `See ${DICHT} here.`, adres);
    assert.equal(kaal.vulIn(vertaald, ieder), `See [GEHEIM](${adres}) here.`, adres);
  }
});
