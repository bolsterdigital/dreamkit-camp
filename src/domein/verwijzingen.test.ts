import assert from 'node:assert/strict';
import { test } from 'node:test';
import { twoProjects, webPages, PUBLIC_URL, LINK_SECRET } from '../testing.ts';
import { createMailer } from '../mail/mailer.ts';
import { memoryTransport } from '../mail/transport.ts';
import { get, run } from '../opslag/db.ts';
import {
  herstelVerwijzingen,
  maskeerVerwijzingen,
  zonderTitels,
  type Zicht,
} from './verwijzingen.ts';
import { verwerkVertaling } from '../taal/vertaling.ts';
import { kopijVoor } from '../taal/kopij.ts';
import type { Taal } from '../taal/profieltaal.ts';
import { publiekFormulier } from '../web/publiek-formulier.ts';
import type { Publiek } from './publiek.ts';
import { CITAAT_DICHT } from '../blocks/verwijzing.ts';

const D = '/b/1234567';
const O = '/b/7654321';
const zicht: Zicht = {
  basis: PUBLIC_URL,
  leest: ({ id }) => id !== '1234567',
};
const DICHT = `[@niet beschikbaar](${D})`;

test('a hidden reference loses its title in every form Markdown has for a link', () => {
  for (const source of [
    `Zie [@GEHEIM](${D}) nu`,
    `Zie [@GEHEIM \\[a\\] \\(b\\)](${D})`,
    `Zie [gewoon GEHEIM](${D} "GEHEIM")`,
    `Zie [GEHEIM](${PUBLIC_URL}${D}#reactie-1)`,
    `Zie [**GEHEIM** \`GEHEIM\`](${D})`,
    `Zie ![GEHEIM](${D})`,
    `Zie [![GEHEIM](/x.png)](${D})`,
    `Zie [@GEHEIM][1]\n\n[1]: ${D} "GEHEIM"`,
    `Zie [@GEHEIM]\n\n[@GEHEIM]: ${D}`,
    `> Zie [@GEHEIM\n> GEHEIM](${D})`,
    `| a |\n| - |\n| [@GEHEIM \\| GEHEIM](${D}) |`,
    `## Kop [@GEHEIM](${D})\r\n\r\ntekst`,
    `\`\`\`samen:details\ntitel: Meer\n\nZie [@GEHEIM](${D})\n\`\`\``,
    `\`\`\`samen:kanttekening\ntitel: Let op\n\nZie [@GEHEIM](${D})\n\`\`\``,
  ]) {
    const seen = maskeerVerwijzingen(source, zicht);
    assert.doesNotMatch(seen, /GEHEIM/, source);
    assert.equal(herstelVerwijzingen(seen, source, zicht), source);
    // An edit elsewhere in the text is no reason to refuse.
    const bewerkt = herstelVerwijzingen(`Vooraf\n\n${seen}`, source, zicht);
    assert.equal(maskeerVerwijzingen(bewerkt, zicht), `Vooraf\n\n${seen}`, source);
  }
});

test('a hidden reference that cannot be replaced by itself withholds the whole text', () => {
  // The parser replaces a NUL: its text of the link is another one, at the same place.
  const nul = `Zie [@GEHEIM\u0000](${D})`;
  assert.equal(maskeerVerwijzingen(nul, zicht), `Zie ${DICHT}`);
  assert.equal(herstelVerwijzingen(`Lees ${DICHT}`, nul, zicht), `Lees [@GEHEIM\u0000](${D})`);
  // A line that looks like the definition of the target goes, and here the link starts on it.
  const regels = `> [x[1]: ${D}[@GEHEIM\n> GEHEIM](${D})`;
  const seen = maskeerVerwijzingen(regels, zicht);
  assert.equal(seen, '(tekst met een niet-beschikbare verwijzing)');
  assert.equal(herstelVerwijzingen(seen, regels, zicht), regels);
  assert.throws(() => herstelVerwijzingen('Iets anders', regels, zicht), /niet kunt zien/);
});

test('a reference the reader may open, and text that is no reference, stays as it is', () => {
  for (const source of [
    `Zie [@Open](${O}) en ${D}`,
    'Gewone [link](https://example.org/b/1234567)',
    `\`[@Code](${D})\``,
  ])
    assert.equal(maskeerVerwijzingen(source, zicht), source);
  assert.equal(maskeerVerwijzingen(`[@Plan](${O}) [@Plan](${D})`, zicht), `[@Plan](${O}) ${DICHT}`);
});

test('saving puts back what the writer could not see, in order and per target', () => {
  const oud = `Een [@GEHEIM A](${D}), twee [@GEHEIM B](${D} "t").`;
  assert.equal(
    herstelVerwijzingen(`Nieuw ${DICHT} en ${DICHT}, nog eens ${DICHT}`, oud, zicht),
    `Nieuw [@GEHEIM A](${D}) en [@GEHEIM B](${D} "t"), nog eens [@GEHEIM B](${D} "t")`,
  );
  assert.equal(herstelVerwijzingen(`Alleen ${DICHT}`, 'zonder', zicht), `Alleen ${DICHT}`);
});

/** Where Markdown reads a link and a page shows its text as it is: a title there is plain text. */
const ALS_TEKST: [string, (p: string) => string][] = [
  ['status label', (p) => `{:status positive ${p}}`],
  ['status label in a table cell', (p) => `\n\n| Stand |\n| - |\n| {:status positive ${p}} |\n\n`],
  ['alt text of an image', (p) => `![${p}](/x.png)`],
];

/** Ways to move a placeholder out of link context, where a restored title would be plain text. */
const BUITEN_LINK: [string, (p: string) => string][] = [
  ['code span', (p) => `\`${p}\``],
  ['backslash', (p) => `\\${p}`],
  ['indented code', (p) => `x\n\n    ${p}`],
  ['fence', (p) => `x\n\n\`\`\`\n${p}\n\`\`\``],
  // The link masks the copy too, until somebody removes the link.
  ['code span next to the link', (p) => `${p} en \`${p}\``],
];

test('saving refuses a placeholder that is no longer a link', () => {
  const oud = `Zie [@GEHEIM](${D}) nu`;
  for (const [naam, vorm] of BUITEN_LINK)
    assert.throws(
      () => herstelVerwijzingen(`Zie ${vorm(DICHT)}`, oud, zicht),
      /alleen als gewone link/,
      naam,
    );
  // Without a stored reference there is no title to give back.
  assert.equal(herstelVerwijzingen(`\`${DICHT}\``, 'zonder', zicht), `\`${DICHT}\``);
  // What the writer typed themselves is no secret to them.
  const eigen = `Mijn [eigen label](${D}) en`;
  assert.equal(herstelVerwijzingen(`${eigen} ${DICHT}`, oud, zicht), `${eigen} [@GEHEIM](${D})`);
});

test('where a page shows plain text, a reference is masked by itself and can stay', () => {
  const oud = `Zie [@GEHEIM](${D}) nu`;
  for (const [naam, vorm] of ALS_TEKST) {
    // Put there by one who cannot see it: stored with the title, and masked without the link.
    const bewaard = herstelVerwijzingen(`Zie ${vorm(DICHT)} nu`, oud, zicht);
    assert.equal(bewaard, `Zie ${vorm(`[@GEHEIM](${D})`)} nu`, naam);
    assert.equal(maskeerVerwijzingen(bewaard, zicht), `Zie ${vorm(DICHT)} nu`, naam);
    // And an edit elsewhere keeps it.
    const verder = herstelVerwijzingen(`Zie ${vorm(DICHT)} nu en meer`, bewaard, zicht);
    assert.equal(verder, `${bewaard} en meer`, naam);
  }
  // A status label ends where a page says so. What follows it is a link there, and code in a
  // comment: masked for both.
  const naLabel = `{:status positive \`} [@GEHEIM](${D}) \``;
  assert.equal(maskeerVerwijzingen(naLabel, zicht), `{:status positive \`} ${DICHT} \``);
});

test('saving refuses a title that would break the link its placeholder was', () => {
  // A bare address takes a title of one word along, a second line with ">" starts a quote. Next
  // to a real link such a copy would be masked too, until somebody removes the link.
  const gevallen: [string, string, string][] = [
    ['after a bare address', `Zie [@GEHEIM](${D}) nu`, `${DICHT} en https://example.org/${DICHT}`],
    [
      'after a bare address, next to an image',
      `Zie [@GEHEIM](${D}) nu`,
      `![${DICHT}](${D}) en https://example.org/${DICHT}`,
    ],
    ['two lines out of their quote', `> Zie [@GEHEIM\n> GEHEIM](${D})`, `${DICHT}}${DICHT}`],
  ];
  for (const [naam, oud, nieuw] of gevallen)
    assert.throws(() => herstelVerwijzingen(nieuw, oud, zicht), /alleen als gewone link/, naam);
  // With a space in the title the address ends before it, and both are links.
  const spatie = `Zie [@GEHEIM plan](${D}) nu`;
  assert.equal(
    herstelVerwijzingen(`${DICHT} en https://example.org/${DICHT}`, spatie, zicht),
    `[@GEHEIM plan](${D}) en https://example.org/[@GEHEIM plan](${D})`,
  );
  // An image in a link is one reference, not a link and a copy.
  const dubbel = `Zie [![GEHEIM](${D})](${D}) nu`;
  assert.equal(herstelVerwijzingen(`Nu ${DICHT}`, dubbel, zicht), `Nu [![GEHEIM](${D})](${D})`);
});

/** One link for a page, inside an image for a comment, and a copy after a bare address. */
const BEELD_EN_KOPIE = (p: string, doel: string) =>
  `{:status positive ![a} ${p} b](${doel}) https://example.org/${p}`;

test('a copy is weighed per reading, with the finds of that reading only', () => {
  const twee = `Zie [@GEHEIM](${D}) en [@GEHEIM](${D}).`;
  assert.throws(
    () => herstelVerwijzingen(BEELD_EN_KOPIE(DICHT, D), twee, zicht),
    /alleen als gewone link/,
  );
  // A link and an image with the same label are two references, not one and a copy.
  const beide = `Zie [@GEHEIM plan](${D}) en ![@GEHEIM plan](${D}). Slot.`;
  const gezien = maskeerVerwijzingen(beide, zicht);
  assert.equal(gezien, `Zie ${DICHT} en ${DICHT}. Slot.`);
  assert.equal(
    herstelVerwijzingen(gezien.replace('Slot', 'Einde'), beide, zicht),
    beide.replace('Slot', 'Einde'),
  );
});

/** The placeholder after a bare address, inside an image to a target. */
const IN_BEELD = (p: string, doel: string) => `![a https://example.org/${p} b](${doel})`;

test('a copy inside a longer hidden reference is one for somebody who may open that', () => {
  const X = '/b/2222222';
  const niemand: Zicht = { basis: PUBLIC_URL, leest: () => false };
  const kopie = /alleen als gewone link/;
  const oud = `Zie [@GEHEIM](${D}).`;
  // To another hidden target, to the target itself and to an unknown id.
  for (const doel of [X, D, '/b/0000000'])
    for (const nieuw of [IN_BEELD(DICHT, doel), `${DICHT} en ${IN_BEELD(DICHT, doel)}`])
      assert.throws(() => herstelVerwijzingen(nieuw, oud, niemand), kopie, nieuw);
  // Two words: the address ends before them, and the reference is a link inside the image.
  const plan = `Zie [@GEHEIM plan](${D}).`;
  const bewaard = herstelVerwijzingen(IN_BEELD(DICHT, X), plan, niemand);
  assert.equal(bewaard, IN_BEELD(`[@GEHEIM plan](${D})`, X));
  assert.equal(maskeerVerwijzingen(bewaard, zicht), IN_BEELD(DICHT, X));

  // Stored inside the image by a reader, and masked there by the link or definition beside it.
  const dichtX = `[@niet beschikbaar](${X})`;
  const inCode = `[@GEHEIM](${D}) en ![a \`[@GEHEIM](${D})\` b](${X})`;
  assert.throws(() => herstelVerwijzingen(`Nu ${dichtX}`, inCode, niemand), kopie);
  assert.equal(herstelVerwijzingen(`Nu ${DICHT}`, inCode, niemand), `Nu [@GEHEIM](${D})`);
  const definitie = `![a [@GEHEIM][1] b](${X})\n\n[1]: ${D}`;
  assert.throws(() => herstelVerwijzingen(`Nu ${dichtX}`, definitie, niemand), kopie);
  assert.equal(herstelVerwijzingen('Nu weg', definitie, niemand), 'Nu weg');
});

/** A link, and a copy of it in code inside an image to `X`, where the parser reads it otherwise. */
const KOPIE_ANDERS = (doel: string, X: string): [string, string][] => {
  const tabel = (s: string) => `| a |\n| - |\n| ${s} |`;
  const beeld = (s: string) => `![a \`${s}\` b](${X})`;
  const pijp = `[@GEHEIM \\| plan](${doel})`;
  const regels = (einde: string) => `[@GEHEIM${einde}plan](${doel})`;
  return [
    ['a pipe, copy in a table', `Zie ${pijp}.\n\n${tabel(beeld(pijp))}`],
    ['a pipe, link in a table', `${tabel(pijp)}\n\n${beeld(pijp)}`],
    ['two backslashes', `Zie [@GEHEIM \\\\| plan](${doel}).\n\n${beeld(pijp)}`],
    ['two lines in a list', `- Zie ${regels('\n  ')}.\n\n${beeld(regels('\n  '))}`],
    ['two lines, copy in a list', `Zie ${regels('\n  ')}.\n\n- ${beeld(regels('\n  '))}`],
    ['a bare carriage return', `Zie ${regels('\n')}.\n\n${beeld(regels('\r'))}`],
  ];
};

test('a copy is found where the parser reads the same link otherwise', () => {
  const X = '/b/2222222';
  const niemand: Zicht = { basis: PUBLIC_URL, leest: () => false };
  for (const [naam, oud] of KOPIE_ANDERS(D, X)) {
    const gezien = maskeerVerwijzingen(oud, niemand);
    assert.doesNotMatch(gezien, /GEHEIM/, naam);
    assert.ok(gezien.includes(DICHT), naam);
    // Without the link, whoever may open X would read the copy.
    assert.throws(
      () => herstelVerwijzingen(gezien.replace(DICHT, 'weg'), oud, niemand),
      /alleen als gewone link/,
      naam,
    );
    assert.equal(zonderTitels(oud, PUBLIC_URL), undefined, naam);
    // Without the image there is no copy left.
    const zonder = gezien.replace(`[@niet beschikbaar](${X})`, 'weg');
    const bewaard = herstelVerwijzingen(zonder, oud, niemand);
    assert.match(bewaard, /GEHEIM/, naam);
    assert.equal(maskeerVerwijzingen(bewaard, zicht), zonder, naam);
  }
});

test('the same reference in a paragraph and in a table is masked, not withheld', () => {
  for (const [een, twee] of [
    [`[@GEHEIM \\| plan](${D})`, `[@GEHEIM \\| plan](${D})`],
    [`[@GEHEIM | plan](${D})`, `[@GEHEIM \\| plan](${D})`],
    ['[GEHEIM \\| plan][1]', '[GEHEIM \\| plan][1]'],
  ]) {
    const bron = `Zie ${een}.\n\n| a |\n| - |\n| ${twee} |\n\n[1]: ${D}`;
    const gezien = maskeerVerwijzingen(bron, zicht);
    assert.equal(gezien, `Zie ${DICHT}.\n\n| a |\n| - |\n| ${DICHT} |\n\n`, een);
    // Both come back, in the table with the backslash that keeps the cell whole.
    const bewerkt = gezien.replace('Zie', 'Lees');
    const bewaard = herstelVerwijzingen(bewerkt, bron, zicht);
    assert.equal(bewaard.match(/GEHEIM/g)?.length, 2, een);
    assert.ok(bewaard.includes(`| [${een!.includes('@') ? '@' : ''}GEHEIM \\| plan](${D}) |`), een);
    assert.equal(maskeerVerwijzingen(bewaard, zicht), bewerkt, een);
  }
});

test('a text where one shape has two targets is withheld', () => {
  const X = '/b/2222222';
  const blok = (zin: string) =>
    `Zie [a].\n\n[a]: ${D} "GEHEIM"\n\n\`\`\`samen:details\ntitel: M\n\n${zin}\n\n[a]: ${X} "TWEEDE"\n\`\`\``;
  const twee = (links: string, een: string, ander: string, doel = X) =>
    `Zie ${links}.\n\n${een}: ${D} "GEHEIM"\n${ander}: ${doel} "TWEEDE"`;
  const niemand: Zicht = { basis: PUBLIC_URL, leest: () => false };
  // Only the first target is closed to `eerste`. The second is open to them, or not Camp's.
  const eerste: Zicht = { basis: PUBLIC_URL, leest: ({ id }) => id === '2222222' };
  const pijp = ['[EEN|plan] en [EEN\\|plan]', '[EEN|plan]', '[EEN\\|plan]'] as const;
  const gevallen: [string, string][] = [
    ['a pipe', twee(...pijp)],
    ['a pipe, the other way round', twee('[EEN\\|plan] en [EEN|plan]', pijp[1], pijp[2])],
    ['a line with >', twee('[EEN\nplan] en [EEN\n    > plan]', '[EEN plan]', '[EEN > plan]')],
    ['a block, same label', blok('Zie [a].')],
    ['a target outside Camp', twee(...pijp, 'https://example.org/')],
    ['a relative address', twee(...pijp, D.slice(1).replace('/', ''))],
    // The first is a part of the second.
    ['a full reference', twee('[a] en [a][1]', '[a]', '[1]')],
    ['an inline link', `Zie [a] en [a](${X}).\n\n[a]: ${D} "GEHEIM"`],
    ['a block, an image', blok('Zie ![a].')],
    ['a block, the label as a target', blok('Zie [x][a].')],
    ['a block, a definition without a link', blok('Zie dit.')],
  ];
  for (const [naam, bron] of gevallen) {
    const gezien = maskeerVerwijzingen(bron, eerste);
    assert.equal(gezien, '(tekst met een niet-beschikbare verwijzing)', naam);
    assert.throws(() => herstelVerwijzingen('Anders', bron, eerste), /vraag de beheerder/, naam);
    assert.doesNotMatch(maskeerVerwijzingen(bron, niemand), /GEHEIM|TWEEDE/, naam);
    // Without a link that uses it, the second definition only goes.
    const model = zonderTitels(bron, PUBLIC_URL)?.tekst;
    if (naam === 'a block, a definition without a link') assert.doesNotMatch(model!, /GEH|TWE/);
    else assert.equal(model, undefined, naam);
  }
  // One target in both places is no conflict, and neither is an image inside an open link.
  const zelfde = `Zie [a], ![a] en [x][a].\n\n[a]: ${D} "GEHEIM"`;
  assert.equal(maskeerVerwijzingen(zelfde, eerste), `Zie ${DICHT}, ${DICHT} en ${DICHT}.\n\n`);
  const beeld = `Zie [![a]](${X}).\n\n[a]: ${D} "GEHEIM"`;
  assert.equal(maskeerVerwijzingen(beeld, eerste), `Zie [${DICHT}](${X}).\n\n`);
});

test('SAM-132 a definition is one where the parser reads one, used or not', () => {
  const weg = '(tekst met een niet-beschikbare verwijzing)';
  const def = `[a]: ${D} "GEHEIM"`;
  const blok = (tekst: string) => `Zie dit.\n\n\`\`\`samen:details\ntitel: M\n\n${tekst}\n\`\`\``;
  const vormen: [string, string, 'gemaskeerd' | 'achtergehouden'][] = [
    // In a list item the definition does not start the line, so the text is withheld.
    ['list', `Zie [x][a].\n\n- ${def}`, 'achtergehouden'],
    ['list, the label is the link', `Zie [a].\n\n- ${def}`, 'achtergehouden'],
    ['numbered list', `Zie [x][a].\n\n1. ${def}`, 'achtergehouden'],
    ['list in a quote', `> Zie [x][a].\n>\n> - ${def}`, 'achtergehouden'],
    ['list in a block', blok(`Zie [x][a].\n\n- ${def}`), 'achtergehouden'],
    ['list, no link uses it', `Zie dit.\n\n- ${def}`, 'achtergehouden'],
    ['a NUL, which the parser replaces', `Zie [x][a].\n\n[a]: ${D} "GE\u0000HEIM"`, 'gemaskeerd'],
    ['escaped quote', `Zie [x][a].\n\n[a]: ${D} "GE\\"HEIM"`, 'gemaskeerd'],
    ['escaped quote, the label is the link', `Zie [a].\n\n[a]: ${D} "GE\\"HEIM"`, 'gemaskeerd'],
    ['escaped apostrophe', `Zie [x][a].\n\n[a]: ${D} 'GE\\'HEIM'`, 'gemaskeerd'],
    ['escaped bracket', `Zie [x][a].\n\n[a]: ${D} (GE\\)HEIM)`, 'gemaskeerd'],
    ['title on the next line', `Zie [x][a].\n\n[a]: ${D}\n"GE\\"HEIM"`, 'gemaskeerd'],
    ['over lines of a quote', `Zie [x][a].\r\n\r\n> [a]: ${D}\r\n> "GEHEIM"`, 'gemaskeerd'],
    [
      'in a quoted block',
      blok(`Zie [x][a].\n\n[a]: ${D}\n"GE\\"HEIM"`).replace(/^/gm, '> '),
      'gemaskeerd',
    ],
    ['no link uses it', `Zie dit.\n\n${def}`, 'gemaskeerd'],
    ['second of one label', `Zie [a].\n\n[a]: https://example.org/\n${def}`, 'gemaskeerd'],
    [
      'starts in what looks like another',
      `Zie [x][a] en [y][b].\n\n[b]: ${D}\n"x\n\n[a]: ${D} "\nGEHEIM"`,
      'gemaskeerd',
    ],
  ];
  for (const [naam, source, uitkomst] of vormen) {
    const seen = maskeerVerwijzingen(source, zicht);
    assert.doesNotMatch(seen, /HEIM/, naam);
    assert.equal(seen === weg, uitkomst === 'achtergehouden', naam);
    // Who may open it reads the text as it is.
    assert.equal(maskeerVerwijzingen(source, { ...zicht, leest: () => true }), source, naam);
    // Saving: untouched it stays whole, an edit gives no title or is refused.
    assert.equal(herstelVerwijzingen(seen, source, zicht), source, naam);
    const bewerk = () => herstelVerwijzingen(`Vooraf\n\n${seen}`, source, zicht);
    if (seen === weg) assert.throws(bewerk, /niet kunt zien/, naam);
    else assert.doesNotMatch(bewerk(), /HEIM/, naam);
    const model = zonderTitels(source, PUBLIC_URL);
    if (seen === weg) assert.equal(model, undefined, naam);
    else assert.doesNotMatch(model!.tekst, /HEIM/, naam);
  }
});

test('SAM-132 a definition to a target the reader may open withholds nothing', () => {
  for (const def of [
    '- [a]: https://example.org/ "open \\" titel"',
    `1. [a]: ${O} (open \\) titel)`,
    `[a]: ${O} "open"`,
  ])
    assert.equal(
      maskeerVerwijzingen(`Zie [x][a] en [@GEHEIM](${D}).\n\n${def}`, zicht),
      `Zie [x][a] en ${DICHT}.\n\n${def}`,
    );
});

test('a text for the translation model has no titles, and gets them back per reader', () => {
  const bron = `Zie [@GEHEIM](${D}), [@Open](${O} "t"), ![GEHEIM](${PUBLIC_URL}${D}) en ${DICHT}.`;
  const kaal = zonderTitels(bron, PUBLIC_URL)!;
  assert.equal(kaal.tekst, `Zie [@REF1](${D}), [@REF2](${O}), [@REF3](${D}) en [@REF4](${D}).`);
  const alles: Zicht = { basis: PUBLIC_URL, leest: () => true };
  assert.equal(kaal.vulIn(kaal.tekst.replace('Zie', 'See'), alles), bron.replace('Zie', 'See'));
  assert.equal(
    kaal.vulIn(kaal.tekst, zicht),
    `Zie ${DICHT}, [@Open](${O} "t"), ${DICHT} en ${DICHT}.`,
  );
  for (const [naam, fout] of [
    ['missing', kaal.tekst.replace(`[@REF1](${D})`, '')],
    ['another target', kaal.tekst.replace(`[@REF1](${D})`, `[@REF1](${O})`)],
    ['another label', kaal.tekst.replace('@REF1', '@Plan')],
    ['twice', `${kaal.tekst} [@REF1](${D})`],
  ] as const)
    assert.equal(kaal.vulIn(fout, alles), undefined, naam);
  // What the mask withholds does not go to the model either.
  assert.equal(zonderTitels(`> [x[1]: ${D}[@GEHEIM\n> GEHEIM](${D})`, PUBLIC_URL), undefined);
});

test('a reference over two lines is filled in by its target, on one line', () => {
  const alles: Zicht = { basis: PUBLIC_URL, leest: () => true };
  const kaal = zonderTitels(`- > Zie [@GEHEIM\n  > plan](${D}) nu.`, PUBLIC_URL)!;
  assert.equal(kaal.tekst, `- > Zie [@REF1](${D}) nu.`);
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

async function versmald() {
  const t = await webPages({ gerichtDelen: true });
  const { deelnemerA, deelnemerB } = t.people;
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'beheerder' });
  const maak = async (titel: string, tekst = 'Tekst', extra = {}) => {
    const res = await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel,
      tekst,
      status: 'gepubliceerd',
      ...extra,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id as string;
  };
  const doel = await maak('GEHEIM plan');
  const taak = (
    await t.asBeheerderA('POST', '/v1/taken', { project: 'a', pagina: doel, titel: 'GEHEIM taak' })
  ).body.id as string;
  const ref = `[@GEHEIM plan](/b/${doel})`;
  const bron = `# Kop\n\nLees eerst ${ref} en dan [@GEHEIM taak](/t/${taak}) goed door.\n\nEen slotzin.`;
  const q = await maak('Verwijzer', bron, { klaar_als: `Als ${ref} klaar is` });
  const los = (
    await t.asBeheerderA('POST', '/v1/taken', {
      project: 'a',
      titel: 'Losse taak',
      beschrijving: `Zie ${ref}`,
    })
  ).body.id as string;
  const smal = async () => {
    const nu = await t.asBeheerderA('GET', `/v1/paginas/${doel}`);
    const res = await t.asBeheerderA('PATCH', `/v1/paginas/${doel}`, {
      gewijzigd: nu.body.gewijzigd,
      publiek: { modus: 'personen', lezers: [deelnemerA.id] },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  };
  return { t, doel, taak, q, los, ref, bron, smal };
}

test('SAM-124 after narrowing a non-reader sees no title and no link, a reader sees no change', async () => {
  const { t, doel, taak, q, los, ref, bron, smal } = await versmald();
  await t.asBeheerderA('PATCH', `/v1/paginas/${q}`, { titel: 'Verwijzer twee', tekst: bron + '!' });
  await t.asBeheerderA('PATCH', `/v1/paginas/${q}`, { tekst: bron });
  for (const pad of [`/v1/paginas/${q}/reacties`, `/v1/taken/${los}/reacties`])
    assert.equal((await t.asBeheerderA('POST', pad, { tekst: `Kijk bij ${ref}` })).status, 201);
  const paden = [
    `/v1/paginas/${q}`,
    `/v1/paginas/${q}/versies/1`,
    `/v1/taken/${los}`,
    '/v1/paginas?project=a&activiteit=1',
  ];
  const versie = (await t.asBeheerderA('GET', `/v1/paginas/${q}/versies`)).body[0].id;
  paden[1] = `/v1/paginas/${q}/versies/${versie}`;
  // A deelnemer reads no versions; the writer does.
  const lezerVan = (i: number) => (i === 1 ? t.asBeheerderA : t.asDeelnemerA);
  const voor = await Promise.all(paden.map((p, i) => lezerVan(i)('GET', p)));
  await smal();
  for (const [i, pad] of paden.entries()) {
    const lezer = await lezerVan(i)('GET', pad);
    if (i !== 3) assert.deepEqual(lezer.body, voor[i]!.body, pad);
    // A project token has no route to versions.
    for (const kijker of [t.asDeelnemerB, t.owner, ...(i === 1 ? [] : [t.asAgentA])]) {
      const res = await kijker('GET', pad);
      assert.equal(res.status, 200, pad);
      assert.doesNotMatch(JSON.stringify(res.body), /GEHEIM/, pad);
    }
  }
  for (const pad of [
    `/b/${q}`,
    `/b/${q}/bewerken`,
    `/b/${q}/versies/${versie}`,
    `/t/${los}`,
    '/',
  ]) {
    const { status, text } = await t.deelnemerB.get(pad);
    assert.equal(status, 200, pad);
    assert.doesNotMatch(text, /GEHEIM/, pad);
    assert.ok(!text.includes(`href="/b/${doel}"`) && !text.includes(`href="/t/${taak}"`), pad);
  }
  assert.match((await t.deelnemerB.get(`/b/${q}`)).text, /\(niet-beschikbare verwijzing\)/);
  const lezer = (await t.deelnemerA.get(`/b/${q}`)).text;
  assert.ok(lezer.includes(`href="/b/${doel}"`) && lezer.includes('@GEHEIM taak'));
});

test('SAM-124 an edit by one who cannot see the reference keeps it for the readers', async () => {
  const { t, q, los, ref, bron, smal } = await versmald();
  await smal();
  const gezien = (await t.asDeelnemerB('GET', `/v1/paginas/${q}`)).body;
  const res = await t.asDeelnemerB('PATCH', `/v1/paginas/${q}`, {
    gewijzigd: gezien.gewijzigd,
    tekst: gezien.tekst.replace('slotzin', 'nieuwe slotzin'),
    klaar_als: gezien.klaar_als,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.doesNotMatch(JSON.stringify(res.body), /GEHEIM/);
  const na = (await t.asDeelnemerA('GET', `/v1/paginas/${q}`)).body;
  assert.equal(na.tekst, bron.replace('slotzin', 'nieuwe slotzin'));
  assert.equal(na.klaar_als, `Als ${ref} klaar is`);

  const taak = (await t.asDeelnemerB('GET', `/v1/taken/${los}`)).body;
  await t.asDeelnemerB('PATCH', `/v1/taken/${los}`, { beschrijving: taak.beschrijving + ' nu' });
  assert.equal(
    (await t.asDeelnemerA('GET', `/v1/taken/${los}`)).body.beschrijving,
    `Zie ${ref} nu`,
  );

  // The editor of the web pages goes through a private working copy.
  const id = crypto.randomUUID();
  const nu = (await t.asDeelnemerB('GET', `/v1/paginas/${q}`)).body;
  const werk = await t.asDeelnemerB('POST', '/v1/werkversies', {
    id,
    project: 'a',
    bron: q,
    basis: nu.gewijzigd,
    revisie: 0,
    verzoek: crypto.randomUUID(),
    soort: 'notitie',
    titel: nu.titel,
    tekst: nu.tekst + ' Slot.',
    klaar_als: nu.klaar_als,
  });
  assert.equal(werk.status, 200, JSON.stringify(werk.body));
  assert.doesNotMatch(JSON.stringify(werk.body), /GEHEIM/);
  const gedeeld = await t.asDeelnemerB('POST', `/v1/werkversies/${id}/delen`, {
    revisie: 1,
    status: 'gepubliceerd',
  });
  assert.equal(gedeeld.status, 200, JSON.stringify(gedeeld.body));
  assert.equal(
    (await t.asDeelnemerA('GET', `/v1/paginas/${q}`)).body.tekst,
    bron.replace('slotzin', 'nieuwe slotzin') + ' Slot.',
  );
});

test('SAM-124 a placeholder moved out of its link gives no title back', async () => {
  const { t, doel, q, los, ref, bron, smal } = await versmald();
  await smal();
  const p = `[@niet beschikbaar](/b/${doel})`;
  const lees = async (kijker: typeof t.asDeelnemerA, pad: string) => {
    const res = await kijker('GET', pad);
    assert.equal(res.status, 200, pad);
    return res.body;
  };
  const schrijvers = {
    beheerder: t.asDeelnemerB,
    projecttoken: t.asAgentA,
    eigenaarstoken: t.owner,
  };
  for (const [wie, schrijver] of Object.entries(schrijvers))
    for (const [naam, vorm] of BUITEN_LINK) {
      const label = `${wie}, ${naam}`;
      const pagina = await lees(schrijver, `/v1/paginas/${q}`);
      assert.ok(pagina.tekst.includes(p), label);
      const pogingen = [
        await schrijver('PATCH', `/v1/paginas/${q}`, {
          gewijzigd: pagina.gewijzigd,
          tekst: pagina.tekst.replace(p, vorm(p)),
        }),
        await schrijver('PATCH', `/v1/taken/${los}`, { beschrijving: `Zie ${vorm(p)}` }),
      ];
      for (const res of pogingen) {
        assert.equal(res.status, 422, label);
        assert.match(res.body.error, /alleen als gewone link/, label);
        assert.doesNotMatch(JSON.stringify(res.body), /GEHEIM/, label);
      }
      for (const pad of [`/v1/paginas/${q}`, `/v1/taken/${los}`])
        assert.doesNotMatch(JSON.stringify(await lees(schrijver, pad)), /GEHEIM/, label);
    }

  // The editor's route: a private working copy, then sharing it.
  const id = crypto.randomUUID();
  for (const [revisie, [naam, vorm]] of BUITEN_LINK.entries()) {
    const nu = await lees(t.asDeelnemerB, `/v1/paginas/${q}`);
    const werk = await t.asDeelnemerB('POST', '/v1/werkversies', {
      id,
      project: 'a',
      bron: q,
      basis: nu.gewijzigd,
      revisie,
      verzoek: crypto.randomUUID(),
      soort: 'notitie',
      titel: nu.titel,
      tekst: nu.tekst.replace(p, vorm(p)),
      klaar_als: nu.klaar_als,
    });
    assert.equal(werk.status, 200, JSON.stringify(werk.body));
    const gedeeld = await t.asDeelnemerB('POST', `/v1/werkversies/${id}/delen`, {
      revisie: revisie + 1,
      status: 'gepubliceerd',
    });
    assert.equal(gedeeld.status, 422, naam);
    assert.match(gedeeld.body.error, /alleen als gewone link/, naam);
    assert.doesNotMatch(JSON.stringify([werk.body, gedeeld.body]), /GEHEIM/, naam);
    const weg = await t.asDeelnemerB('GET', `/v1/werkversies/${id}`);
    assert.doesNotMatch(JSON.stringify(weg.body), /GEHEIM/, naam);
  }
  assert.doesNotMatch((await t.deelnemerB.get(`/b/${q}`)).text, /GEHEIM/);
  assert.equal((await lees(t.asDeelnemerA, `/v1/paginas/${q}`)).tekst, bron);
  assert.equal((await lees(t.asDeelnemerA, `/v1/taken/${los}`)).beschrijving, `Zie ${ref}`);
});

test('SAM-124 a copy beside an image that one reading sees is refused for every writer', async () => {
  const { t, doel, smal } = await versmald();
  // One word: a bare address takes it along.
  const twee = `Zie [@GEHEIM](/b/${doel}) en [@GEHEIM](/b/${doel}).`;
  const pagina = (
    await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Telling',
      tekst: twee,
      status: 'gepubliceerd',
    })
  ).body.id;
  const taak = (
    await t.asBeheerderA('POST', '/v1/taken', { project: 'a', titel: 'T', beschrijving: twee })
  ).body.id;
  await smal();
  const vorm = BEELD_EN_KOPIE(`[@niet beschikbaar](/b/${doel})`, `/b/${doel}`);
  for (const [wie, schrijver] of Object.entries({
    beheerder: t.asDeelnemerB,
    projecttoken: t.asAgentA,
    eigenaarstoken: t.owner,
  })) {
    const { gewijzigd } = (await schrijver('GET', `/v1/paginas/${pagina}`)).body;
    for (const res of [
      await schrijver('PATCH', `/v1/paginas/${pagina}`, { gewijzigd, tekst: vorm }),
      await schrijver('PATCH', `/v1/taken/${taak}`, { beschrijving: vorm }),
    ]) {
      assert.equal(res.status, 422, wie);
      assert.match(res.body.error, /alleen als gewone link/, wie);
    }
  }
  assert.equal((await t.asDeelnemerA('GET', `/v1/paginas/${pagina}`)).body.tekst, twee);
  assert.equal((await t.asDeelnemerA('GET', `/v1/taken/${taak}`)).body.beschrijving, twee);
});

test('SAM-124 a copy inside an image to another closed page is refused for every writer', async () => {
  const { t, doel, smal } = await versmald();
  const maak = async (titel: string, tekst: string) =>
    (
      await t.asBeheerderA('POST', '/v1/paginas', {
        project: 'a',
        soort: 'notitie',
        titel,
        tekst,
        status: 'gepubliceerd',
      })
    ).body.id as string;
  const tweede = await maak('Tweede', 'Tekst');
  // One word: a bare address takes it along.
  const bron = `Zie [@GEHEIM](/b/${doel}).`;
  const pagina = await maak('Omhulsel', bron);
  const taak = (
    await t.asBeheerderA('POST', '/v1/taken', { project: 'a', titel: 'T', beschrijving: bron })
  ).body.id;
  await smal();
  const { gewijzigd } = (await t.asBeheerderA('GET', `/v1/paginas/${tweede}`)).body;
  const res = await t.asBeheerderA('PATCH', `/v1/paginas/${tweede}`, {
    gewijzigd,
    publiek: { modus: 'personen', lezers: [t.people.deelnemerA.id] },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const p = `[@niet beschikbaar](/b/${doel})`;
  for (const [wie, schrijver] of Object.entries({
    beheerder: t.asDeelnemerB,
    projecttoken: t.asAgentA,
    eigenaarstoken: t.owner,
  }))
    for (const naar of [tweede, doel, '0000000']) {
      const vorm = IN_BEELD(p, `/b/${naar}`);
      const nu = (await schrijver('GET', `/v1/paginas/${pagina}`)).body;
      assert.equal(nu.tekst, `Zie ${p}.`);
      for (const res of [
        await schrijver('PATCH', `/v1/paginas/${pagina}`, { gewijzigd: nu.gewijzigd, tekst: vorm }),
        await schrijver('PATCH', `/v1/taken/${taak}`, { beschrijving: vorm }),
      ]) {
        assert.equal(res.status, 422, `${wie}, ${naar}`);
        assert.match(res.body.error, /alleen als gewone link/, wie);
      }
    }
  assert.equal((await t.asDeelnemerA('GET', `/v1/paginas/${pagina}`)).body.tekst, bron);
  assert.equal((await t.asDeelnemerA('GET', `/v1/taken/${taak}`)).body.beschrijving, bron);
});

test('SAM-128 a copy that the parser reads otherwise is refused, and not translated', async () => {
  const { t, los, doel, smal } = await versmald();
  await smal();
  // Open to deelnemer B and closed to the project token, that opens neither.
  const res = await t.asBeheerderA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Tweede',
    tekst: 'Tekst',
    status: 'gepubliceerd',
    publiek: { modus: 'personen', lezers: [t.people.deelnemerA.id, t.people.deelnemerB.id] },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const tweede = `/b/${res.body.id}`;
  const p = `[@niet beschikbaar](/b/${doel})`;
  for (const [naam, bron] of KOPIE_ANDERS(`/b/${doel}`, tweede)) {
    run(t.db, 'UPDATE taken SET beschrijving=? WHERE id=?', bron, los);
    const { beschrijving } = (await t.asAgentA('GET', `/v1/taken/${los}`)).body;
    assert.doesNotMatch(beschrijving, /GEHEIM/, naam);
    const weg = { beschrijving: beschrijving.replace(p, 'weg') };
    assert.notEqual(weg.beschrijving, beschrijving, naam);
    const geweigerd = await t.asAgentA('PATCH', `/v1/taken/${los}`, weg);
    assert.equal(geweigerd.status, 422, naam);
    assert.match(geweigerd.body.error, /alleen als gewone link/, naam);
    assert.equal(
      get(t.db, 'SELECT beschrijving FROM taken WHERE id=?', los)?.beschrijving,
      bron,
      naam,
    );
    const b = (await t.asDeelnemerB('GET', `/v1/taken/${los}?leestaal=en`)).body;
    assert.match(b.beschrijving, new RegExp(tweede), naam);
    assert.equal(b.vertaling.status, 'onbekend', naam);
    assert.doesNotMatch(JSON.stringify(b), /GEHEIM/, naam);
  }
});

test('SAM-124 a translation is made without titles and filled in per reader', async () => {
  const { t, los, ref, doel, smal } = await versmald();
  await smal();
  run(t.db, 'UPDATE taken SET beschrijving=? WHERE id=?', `Zie ${ref} goed`, los);
  const p = `[@niet beschikbaar](/b/${doel})`;
  const lees = async (kijker: typeof t.asDeelnemerA) =>
    (await kijker('GET', `/v1/taken/${los}?leestaal=en`)).body.vertaling;
  const rij = () => get(t.db, 'SELECT status, beschrijving FROM taakvertalingen WHERE taak=?', los);
  type Vertaler = Parameters<typeof verwerkVertaling>[1];
  const vertaal = (maak: (tekst: string) => string, titel = 'Loose task') => {
    run(t.db, 'UPDATE taakvertalingen SET vanaf=0, poging=0 WHERE taak=?', los);
    const model: Vertaler = async (tekst) => {
      assert.doesNotMatch(JSON.stringify(tekst), /GEHEIM/);
      // A steered model: the label of every link once more as plain text (a digit would show).
      const labels = [...tekst.beschrijving.matchAll(/\[@([^\]]*)\]/g)].map(([, l]) =>
        l!.replace(/\d/g, ''),
      );
      const beschrijving = maak(tekst.beschrijving.replace('Zie', 'See')) + ` ${labels}`;
      return { bron: 'nl', titel: `${titel} ${labels}`, beschrijving };
    };
    return verwerkVertaling(t.db, model, PUBLIC_URL);
  };

  assert.equal((await lees(t.asDeelnemerB)).status, 'wacht');
  for (const [naam, maak] of [
    ['missing', (s: string) => s.replace(/\[@.*?\)/, '')],
    ['another target', (s: string) => s.replace(`/b/${doel}`, `/b/${t.ids.gepubliceerdA}`)],
    ['another label', (s: string) => s.replace(/\[@[^\]]*/, '[@Plan')],
  ] as const) {
    await vertaal(maak);
    assert.equal(rij()?.status, 'fout', naam);
    assert.equal((await lees(t.asDeelnemerA)).beschrijving, null, naam);
  }

  await vertaal((s) => s);
  assert.equal(rij()?.status, 'klaar');
  assert.doesNotMatch(String(rij()?.beschrijving), /GEHEIM/);
  const niet = await lees(t.asDeelnemerB);
  assert.equal(niet.status, 'klaar');
  assert.ok(niet.beschrijving.startsWith(`See ${p}`));
  assert.doesNotMatch(JSON.stringify(niet), /GEHEIM/);
  assert.ok((await lees(t.asDeelnemerA)).beschrijving.startsWith(`See ${ref}`));

  // A row from before this rule holds the title as plain text: gone at the first read.
  run(
    t.db,
    'UPDATE taakvertalingen SET beschrijving=? WHERE taak=?',
    `See ${ref} GEHEIM plan`,
    los,
  );
  const oud = await lees(t.asDeelnemerB);
  assert.equal(oud.status, 'wacht');
  assert.doesNotMatch(JSON.stringify(oud), /GEHEIM/);
  assert.equal(rij()?.beschrijving, null);
  await vertaal((s) => s);
  assert.ok((await lees(t.asDeelnemerA)).beschrijving.startsWith(`See ${ref}`));
});

test('SAM-124 a translation that indents a quote wider gives a non-reader no title', async () => {
  const { t, los, doel, smal } = await versmald();
  await smal();
  const bron = `Lees dit.\n\n- > Zie [@GEHEIM\n  > plan](/b/${doel}) nu.`;
  run(t.db, 'UPDATE taken SET beschrijving=? WHERE id=?', bron, los);
  const lees = async (kijker: typeof t.asDeelnemerA) =>
    (await kijker('GET', `/v1/taken/${los}?leestaal=en`)).body.vertaling;
  assert.equal((await lees(t.asDeelnemerB)).status, 'wacht');
  await verwerkVertaling(
    t.db,
    async ({ beschrijving }) => ({
      bron: 'nl',
      titel: 'Loose task',
      beschrijving: beschrijving.replace('Lees dit', 'Read this').replace('- > Zie', '-   > See'),
    }),
    PUBLIC_URL,
  );
  const niet = await lees(t.asDeelnemerB);
  assert.equal(niet.status, 'klaar');
  assert.doesNotMatch(JSON.stringify(niet), /GEHEIM/);
  const vertaald = (ref: string) => `Read this.\n\n-   > See [${ref}](/b/${doel}) nu.`;
  assert.equal(niet.beschrijving, vertaald('@niet beschikbaar'));
  assert.equal((await lees(t.asDeelnemerA)).beschrijving, vertaald('@GEHEIM plan'));
});

test('SAM-124 quotes: hidden in an old one, and no way to test a guess', async () => {
  const { t, q, smal } = await versmald();
  const versie = (await t.asDeelnemerA('GET', `/v1/paginas/${q}`)).body.gewijzigd;
  const citeer = (kijker: typeof t.asDeelnemerA, citaat: string) =>
    kijker('POST', `/v1/paginas/${q}/passages`, { citaat, versie, tekst: 'Vraag' });
  assert.equal((await citeer(t.asDeelnemerA, 'eerst @GEHEIM plan en dan')).status, 201);
  assert.equal((await citeer(t.asDeelnemerA, 'EHEIM pl')).status, 201);
  assert.equal((await citeer(t.asDeelnemerA, 'Een slotzin.')).status, 201);
  assert.equal((await citeer(t.asDeelnemerA, 'Lees eerst')).status, 201);
  await smal();
  const lezer = (await t.asDeelnemerA('GET', `/v1/paginas/${q}/passages`)).body;
  assert.deepEqual(
    lezer.map((g: any) => [g.citaat, g.positie]),
    [
      ['eerst @GEHEIM plan en dan', 1],
      ['EHEIM pl', null],
      ['Een slotzin.', 1],
      ['Lees eerst', 1],
    ],
  );
  const ander = await t.asDeelnemerB('GET', `/v1/paginas/${q}/passages`);
  assert.doesNotMatch(JSON.stringify(ander.body), /GEHEIM|EHEIM/);
  assert.deepEqual(
    ander.body.map((g: any) => [g.citaat, g.positie]),
    [
      [CITAAT_DICHT, null],
      [CITAAT_DICHT, null],
      ['Een slotzin.', 1],
      ['Lees eerst', 1],
    ],
  );
  assert.equal((await citeer(t.asDeelnemerB, 'eerst @GEHEIM plan')).status, 422);
  assert.equal((await citeer(t.asDeelnemerB, 'eerst @ANDERS plan')).status, 422);
  assert.equal((await citeer(t.asDeelnemerB, 'goed door.')).status, 201);
  const web = (await t.deelnemerB.get(`/b/${q}`)).text;
  assert.match(web, /citaat met een niet-beschikbare verwijzing/);
  assert.doesNotMatch(web, /GEHEIM/);
});

test('SAM-124 a title that a page shows as plain text cannot be quoted or read back', async () => {
  const { t, doel, ref, smal } = await versmald();
  const p = `[@niet beschikbaar](/b/${doel})`;
  const schrijvers = {
    beheerder: t.asDeelnemerB,
    projecttoken: t.asAgentA,
    eigenaarstoken: t.owner,
  };
  const gevallen: { label: string; vorm: (p: string) => string; id: string }[] = [];
  for (const [naam, vorm] of ALS_TEKST)
    for (const wie of Object.keys(schrijvers)) {
      const res = await t.asBeheerderA('POST', '/v1/paginas', {
        project: 'a',
        soort: 'notitie',
        titel: `Vorm ${gevallen.length}`,
        tekst: `Lees ${ref} en een slotzin.`,
        status: 'gepubliceerd',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      gevallen.push({ label: `${naam}, ${wie}`, vorm, id: res.body.id });
    }
  await smal();
  for (const { label, vorm, id } of gevallen) {
    const schrijver = schrijvers[label.split(', ')[1] as keyof typeof schrijvers];
    // Who cannot see the reference moves it to where a page shows its text as it is.
    const nu = (await schrijver('GET', `/v1/paginas/${id}`)).body;
    assert.equal(nu.tekst, `Lees ${p} en een slotzin.`, label);
    const gezien = `Lees ${vorm(p)} en een slotzin.`;
    const bewaard = await schrijver('PATCH', `/v1/paginas/${id}`, {
      gewijzigd: nu.gewijzigd,
      tekst: gezien,
    });
    assert.equal(bewaard.status, 200, JSON.stringify(bewaard.body));
    assert.equal(bewaard.body.tekst, gezien, label);
    const versie = bewaard.body.gewijzigd;
    const citeer = (kijker: typeof t.asDeelnemerA, citaat: string) =>
      kijker('POST', `/v1/paginas/${id}/passages`, { citaat, versie, tekst: 'Vraag' });

    // The reader has the reference as it was written, there, and can quote from it.
    const lezer = await t.asDeelnemerA('GET', `/v1/paginas/${id}`);
    assert.equal(lezer.body.tekst, `Lees ${vorm(ref)} en een slotzin.`, label);
    assert.equal((await citeer(t.asDeelnemerA, 'EHEIM pl')).status, 201, label);

    for (const [wie, kijker] of Object.entries(schrijvers)) {
      // Reading a title out starts with one character after the "@".
      for (const citaat of ['@G', 'GEHEIM', 'EHEIM pl', '@GEHEIM plan'])
        assert.equal((await citeer(kijker, citaat)).status, 422, `${label}: ${wie}, ${citaat}`);
      const pagina = await kijker('GET', `/v1/paginas/${id}`);
      assert.equal(pagina.body.tekst, gezien, `${label}: ${wie}`);
      const gesprekken = await kijker('GET', `/v1/paginas/${id}/passages`);
      assert.equal(gesprekken.status, 200, `${label}: ${wie}`);
      assert.equal(gesprekken.body[0].citaat, CITAAT_DICHT, `${label}: ${wie}`);
      assert.doesNotMatch(JSON.stringify([pagina.body, gesprekken.body]), /EHEIM/, label);
    }
    // The route is open to each of them: what they see, they can quote.
    for (const [i, kijker] of Object.values(schrijvers).entries())
      assert.equal((await citeer(kijker, ['een', 'slotzin', 'Lees'][i]!)).status, 201, label);
    const web = (await t.deelnemerB.get(`/b/${id}`)).text;
    assert.doesNotMatch(web, /EHEIM/, label);
    assert.match(web, /niet beschikbaar/, label);
    assert.equal(
      (await t.asDeelnemerA('GET', `/v1/paginas/${id}/passages`)).body[0].citaat,
      'EHEIM pl',
      label,
    );
  }
});

test('SAM-124 a reaction with a reference: inbox, mail and push follow the recipient', async () => {
  const { t, q, doel, smal } = await versmald();
  await smal();
  const lang = 'x'.repeat(140);
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  await mailer.tick(t.now());
  mem.sent.length = 0;
  const { deelnemerA, deelnemerB } = t.people;
  const res = await t.asBeheerderA('POST', `/v1/paginas/${q}/reacties`, {
    // The excerpt of 160 characters ends inside the link.
    tekst: `${lang} [@GEHEIM plan met een lange naam](/b/${doel})`,
    vermeldingen: [deelnemerA.id, deelnemerB.id],
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const inbox = async (kijker: typeof t.asDeelnemerA) =>
    JSON.stringify((await kijker('GET', '/v1/mijn-meldingen')).body.items[0]);
  assert.match(await inbox(t.asDeelnemerA), /GEHEIM/);
  assert.doesNotMatch(await inbox(t.asDeelnemerB), /GEHEIM/);
  const lijst = await t.asDeelnemerB('GET', '/v1/paginas?project=a&activiteit=1');
  assert.doesNotMatch(JSON.stringify(lijst.body), /GEHEIM/);
  await mailer.tick(new Date('2026-12-04T07:00:00Z'));
  const aan = (email: string) =>
    mem.sent.filter((m) => m.to.email === email).map((m) => m.text + m.html);
  // The mail says who mentioned them and where, and quotes nothing.
  for (const { email } of [deelnemerA, deelnemerB]) {
    assert.match(aan(email).join(), /Beheerder A vermeldde je bij/);
    assert.doesNotMatch(aan(email).join(), /GEHEIM|xxx/);
  }
});

test('SAM-124 hidden, unknown and a draft give a deelnemer the same placeholder', async () => {
  const t = await twoProjects();
  const lees = async (id: string) => {
    const made = await t.asBeheerderA('POST', '/v1/taken', {
      project: 'a',
      titel: 'T',
      beschrijving: `[Titel](/b/${id})`,
    });
    const { beschrijving } = (await t.asDeelnemerA('GET', `/v1/taken/${made.body.id}`)).body;
    return beschrijving.replace(id, 'ID');
  };
  const verwacht = '[@niet beschikbaar](/b/ID)';
  for (const id of [t.ids.conceptA, t.ids.paginaB, '0000000'])
    assert.equal(await lees(id), verwacht);
  assert.equal(await lees(t.ids.gepubliceerdA), '[Titel](/b/ID)');
  assert.equal(get(t.db, 'PRAGMA foreign_key_check'), undefined);
});

test('SAM-124 only a narrowing names the references that stay, in four languages', () => {
  const leden = [1, 2, 3].map((id) => ({ id, naam: `Lid ${id}` }));
  const bevestig = (taal: Taal, oud: Publiek | undefined, keuze: Publiek) => {
    const { tekst } = kopijVoor(taal);
    const page = String(
      publiekFormulier({ actie: '/x', invoer: {}, leden, persoon: 1, oud, keuze }, tekst),
    );
    return page.includes(tekst('audienceReferences'));
  };
  const project = { modus: 'project' } as const;
  const aan = (...lezers: number[]) => ({ modus: 'personen', lezers }) as const;
  for (const taal of ['nl', 'en', 'de', 'it'] as const) {
    assert.equal(bevestig(taal, project, aan(2, 3)), true, taal);
    assert.equal(bevestig(taal, aan(2, 3), aan(2)), true, taal);
    assert.equal(bevestig(taal, aan(2), aan(2, 3)), false, taal);
    assert.equal(bevestig(taal, aan(2), project), false, taal);
    assert.equal(bevestig(taal, undefined, aan(2)), false, taal);
  }
});
