// The text the translation model gets: each reference with its title and id taken out, and put
// back per reader.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PUBLIC_URL } from '../testing.ts';
import { zonderTitels, type Zicht } from './verwijzingen.ts';

const D = '/b/1234567';
const O = '/b/7654321';
const zicht: Zicht = {
  basis: PUBLIC_URL,
  leest: ({ id }) => id !== '1234567',
};
const DICHT = `[@niet beschikbaar](${D})`;

test('a text for the translation model has no titles, and gets them back per reader', () => {
  const bron = `Zie [@GEHEIM](${D}), [@Open](${O} "t"), ![GEHEIM](${PUBLIC_URL}${D}) en ${DICHT}.`;
  const kaal = zonderTitels(bron, PUBLIC_URL)!;
  assert.equal(
    kaal.tekst,
    'Zie [@REF1](/b/REF1), [@REF2](/b/REF2), [@REF3](/b/REF3) en [@REF4](/b/REF4).',
  );
  const alles: Zicht = { basis: PUBLIC_URL, leest: () => true };
  assert.equal(kaal.vulIn(kaal.tekst.replace('Zie', 'See'), alles), bron.replace('Zie', 'See'));
  assert.equal(
    kaal.vulIn(kaal.tekst, zicht),
    `Zie ${DICHT}, [@Open](${O} "t"), ${DICHT} en ${DICHT}.`,
  );
  for (const [naam, fout] of [
    ['missing', kaal.tekst.replace('[@REF1](/b/REF1)', '')],
    ['another address', kaal.tekst.replace('/b/REF1', '/b/REF2')],
    ['a task for a page', kaal.tekst.replace('/b/REF1', '/t/REF1')],
    ['a real address', kaal.tekst.replace('/b/REF1', D)],
    ['another label', kaal.tekst.replace('@REF1', '@Plan')],
    ['twice', `${kaal.tekst} [@REF1](/b/REF1)`],
  ] as const)
    assert.equal(kaal.vulIn(fout, alles), undefined, naam);
  // What the mask withholds does not go to the model either.
  assert.equal(zonderTitels(`> [x[1]: ${D}[@GEHEIM\n> GEHEIM](${D})`, PUBLIC_URL), undefined);
});

test('SAM-129 no id of a reference goes to the translation model', () => {
  const alles: Zicht = { basis: PUBLIC_URL, leest: () => true };
  for (const id of ['0073fce', '0012abc', '0000001']) {
    for (const [bron, model] of [
      [`Zie [@Plan](/b/${id}) nu`, 'Zie [@REF1](/b/REF1) nu'],
      [`Zie [@Taak](/t/${id}) nu`, 'Zie [@REF1](/t/REF1) nu'],
      [`Zie [Plan](${PUBLIC_URL}/b/${id}#reactie-1) nu`, 'Zie [@REF1](/b/REF1) nu'],
      [`Zie ![Plan](/b/${id} "Plan") nu`, 'Zie [@REF1](/b/REF1) nu'],
      [`Zie [@niet beschikbaar](/b/${id}) nu`, 'Zie [@REF1](/b/REF1) nu'],
      [`[@A](/b/${id}) \`[@A](/b/${id})\``, '[@REF1](/b/REF1) `[@REF2](/b/REF2)`'],
    ] as const) {
      const kaal = zonderTitels(bron, PUBLIC_URL)!;
      assert.equal(kaal.tekst, model);
      assert.equal(kaal.vulIn(kaal.tekst, alles), bron);
    }
    const definitie = zonderTitels(`Zie [Plan][1] nu\n\n[1]: /b/${id} "Plan"`, PUBLIC_URL)!;
    assert.equal(definitie.tekst, 'Zie [@REF1](/b/REF1) nu\n\n');
    assert.equal(definitie.vulIn(definitie.tekst, alles), `Zie [Plan](/b/${id}) nu\n\n`);
  }
  // Written by somebody: next to a reference with that number there is no telling them apart.
  const eigen = 'Zie [@REF1](/b/REF1)';
  assert.equal(zonderTitels(`${eigen} en [@Plan](${D})`, PUBLIC_URL), undefined);
  assert.equal(zonderTitels(`\`[@REF1](${D})\` en [@Plan](${D})`, PUBLIC_URL), undefined);
  // Without one it is a link like any other.
  for (const bron of [eigen, `Zie [@REF2](/b/REF2) en [@Plan](${D})`]) {
    const kaal = zonderTitels(bron, PUBLIC_URL)!;
    assert.equal(kaal.vulIn(kaal.tekst, alles), bron);
  }
});

test('a reference over two lines is filled in by its target, on one line', () => {
  const alles: Zicht = { basis: PUBLIC_URL, leest: () => true };
  const kaal = zonderTitels(`- > Zie [@GEHEIM\n  > plan](${D}) nu.`, PUBLIC_URL)!;
  assert.equal(kaal.tekst, '- > Zie [@REF1](/b/REF1) nu.');
  assert.equal(kaal.vulIn(kaal.tekst, zicht), `- > Zie ${DICHT} nu.`);
  assert.equal(kaal.vulIn(kaal.tekst, alles), `- > Zie [@GEHEIM plan](${D}) nu.`);
  // Who may open the target may still not see what stands inside its label.
  const beeld = zonderTitels(`> [Open\n> ![GEHEIM](${D})](${O})`, PUBLIC_URL)!;
  assert.equal(beeld.vulIn(beeld.tekst, zicht), `> [Open ${DICHT}](${O})`);
  // What only the text around it makes a link would be a title without it, and what the mask
  // withholds stays withheld: not translated.
  for (const bron of [
    `[@GEHEIM](${D})https://example.org/[@GEHEIM](${D})[@GEHEIM](${D})a![GEHEIM](${D})`,
    `![a [@GEHEIM][1] b](${O})\n\n[1]: ${D}`,
    `[@GEHEIM](${D}) en ![a \`[@GEHEIM](${D})\` b](${O})`,
  ])
    assert.equal(zonderTitels(bron, PUBLIC_URL), undefined, bron);
});
