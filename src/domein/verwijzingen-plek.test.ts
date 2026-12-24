// SAM-133: the mask works by the place where a reference was read (blocks/plek.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import MarkdownIt, { type Token } from 'markdown-it';
import { definitieTokens, verwijzingTokens } from '../blocks/markdown.ts';
import { PUBLIC_URL } from '../testing.ts';
import {
  herstelVerwijzingen,
  maskeerVerwijzingen,
  zonderTitels,
  type Zicht,
} from './verwijzingen.ts';

const D = '/b/1234567';
const O = '/b/7654321';
const zicht: Zicht = { basis: PUBLIC_URL, leest: ({ id }) => id !== '1234567' };

test('SAM-133 a link is replaced where it was read, a copy only where it touches no other', () => {
  const weg = '(tekst met een niet-beschikbare verwijzing)';
  const X = '/b/2222222';
  const open = 'https://example.org/';
  const niemand: Zicht = { basis: PUBLIC_URL, leest: () => false };
  const lijst = `- [x]: ${D} "GEHEIM begin\n[a]: ${D}\nGEHEIM eind"`;
  for (const [naam, bron] of [
    // The text of `[x][a]` also stands over the start of `[a][GEHEIM plan]`, and a copy in code
    // makes up for the link that goes missing.
    [
      'half over another link',
      `Zie \\[x][a][GEHEIM plan] en [x][a] en \`[a][GEHEIM plan]\`.\n\n[a]: ${X}\n[GEHEIM plan]: ${D}`,
    ],
    // The quote mark ends the paragraph: there `![k]` is an open image and the rest is text.
    [
      'over an open link',
      `Zie ![k][a\n> b] en ![k][a\nb].\n\n[k]: ${open} "open"\n[a b]: ${D} "GEHEIM"`,
    ],
    // A line of the title looks like a definition itself, and the copy is found instead.
    ['a definition in a list, with a copy', `Zie dit.\n\n${lijst}\n\n~~~\n${lijst.slice(2)}\n~~~`],
  ] as const) {
    assert.equal(maskeerVerwijzingen(bron, niemand), weg, naam);
    assert.throws(() => herstelVerwijzingen('Anders', bron, niemand), /vraag de beheerder/, naam);
    assert.equal(zonderTitels(bron, PUBLIC_URL), undefined, naam);
  }
  // An image comes back as one, so the open link around it is still a link.
  const beeld = `Zie [![GEHEIM][1]](${open}).\n\n[1]: ${D}`;
  const gezien = maskeerVerwijzingen(beeld, zicht);
  assert.equal(
    herstelVerwijzingen(gezien.replace('Zie', 'Lees'), beeld, zicht),
    `Lees [![GEHEIM](${D})](${open}).\n\n`,
  );
});

/** Texts with links, definitions and copies of them, each hidden title with a number of its own. */
function willekeurigeTeksten(zaad: number) {
  let nr = 0;
  const onder = (n: number) => {
    zaad = (Math.imul(zaad, 1103515245) + 12345) >>> 0;
    return (zaad >>> 8) % n;
  };
  const kies = <T>(...uit: T[]) => uit[onder(uit.length)]!;
  const doel = () => kies(D, D, '/b/2222222', `${PUBLIC_URL}/t/2222222`, 'https://example.org/', O);
  const label = () => kies('a', 'b', 'a b', 'a\nb', 'a\\|b', 'c');
  const titel = () => {
    const t = `H${nr++}X`;
    return kies(t, `q\n${t}`, `${t} begin\n[z]: ${D}\n${t} eind`, `a\\"${t}`, `${t}\\|p`);
  };
  const inline = () =>
    `${kies('', '!')}[H${nr++}X${kies('', ' plan', '\nplan', ' \\| p')}](${doel()})`;
  const link = () =>
    kies(
      inline,
      inline,
      () => `${kies('', '!')}[${label()}]`,
      () => `${kies('', '!', '\\')}[${kies('x', 'y')}][${label()}]`,
      () => `[![${label()}]](${doel()})`,
      () => `[${label()}][]`,
    )();
  const los: string[] = [];
  const bewaar = (s: string) => (los.push(s), s);
  const deel = () =>
    kies(
      () => `Zie ${bewaar(link())} en ${bewaar(link())}.`,
      () => `Zie ${bewaar(link())}${bewaar(link())} https://example.org/${link()}`,
      () => bewaar(`[${label()}]:${kies(' ', '\n')}${doel()} "${titel()}"`),
      () => bewaar(`[${label()}]: ${doel()} "${titel()}"`),
      () => `| x | y |\n| - | - |\n| ${kies('p', '\\|')} | ${bewaar(link().replace(/\n/g, ' '))} |`,
      () => `## Kop ${bewaar(link().replace(/\n/g, ' '))} ##`,
      () => {
        const s = los.length ? kies(...los) : 'niets';
        return kies(`~~~\n${s}\n~~~`, `tekst \`${s}\``, `tekst\n${s}`, `\\${s}`, s);
      },
    )();
  const inspring = (s: string, eerst: string, rest: string) =>
    eerst + s.replace(/\n/g, '\n' + rest);
  const wikkel = (s: string) =>
    kies(
      s,
      s,
      s,
      inspring(s, '- ', '  '),
      inspring(s, '> ', kies('> ', '>', '')),
      inspring(s, '- > ', '  > '),
      inspring(s, '>\t', '>\t'),
    );
  const tekst = () => Array.from({ length: 2 + onder(4) }, () => wikkel(deel())).join('\n\n');
  return () => {
    nr = 0;
    los.length = 0;
    const blok = onder(3) ? '' : `\n\n\`\`\`samen:details\ntitel: M\n\n${tekst()}\n\`\`\``;
    const heel = tekst() + blok;
    return onder(5) ? heel : heel.replace(/\n/g, '\r\n');
  };
}

test('SAM-133 whatever the text and its copies: no title, and every open link its own target', () => {
  // A parser of its own says which titles belong to a hidden target.
  const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
  const geheimen = (bron: string, dicht: (href: string) => boolean) => {
    const uit = new Set<string>();
    const neem = (s = '') => s.match(/H\d+X/g)?.forEach((t) => uit.add(t));
    const loop = (tokens: Token[]) => {
      let binnen = false;
      for (const token of tokens) {
        const naar = String(token.attrGet(token.type === 'image' ? 'src' : 'href') ?? '');
        if (token.type === 'link_open') binnen = dicht(naar);
        if (token.type === 'link_close') binnen = false;
        if (binnen || (token.type === 'image' && dicht(naar))) neem(token.content);
        if (token.children) loop(token.children);
      }
    };
    const lees = (tekst: string): Token[] => {
      const env: { references?: Record<string, { href: string; title: string }> } = {};
      const tokens = md.parse(tekst, env);
      loop(tokens);
      for (const { href, title } of Object.values(env.references ?? {}))
        if (dicht(href)) neem(title);
      return tokens;
    };
    for (const { info, content } of lees(bron))
      if (info.trim() === 'samen:details') lees(content.slice(content.indexOf('\n\n') + 2));
    return uit;
  };
  const kaal = (s: string) => s.replace(/[\s>\\]/g, '');
  // More of them, or others: `N=30000 ZAAD=2`.
  const aantal = Number(process.env.N ?? 1200);
  const volgende = willekeurigeTeksten(Number(process.env.ZAAD ?? 133));
  let gemaskeerd = 0;
  let bewerkt = 0;
  for (let i = 0; i < aantal; i++) {
    const bron = volgende();
    for (const { raw, plek } of [...verwijzingTokens(bron), ...definitieTokens(bron)]) {
      const { van, tot } = plek()!;
      assert.equal(kaal(bron.slice(van, tot)), kaal(raw), bron);
    }
    for (const ids of [['1234567'], ['2222222'], ['1234567', '2222222']]) {
      const lezer: Zicht = { basis: PUBLIC_URL, leest: ({ id }) => !ids.includes(id) };
      const dicht = (href: string) =>
        ids.some((id) => href.replace(PUBLIC_URL, '').replace(/^\/[bt]\//, '') === id);
      const seen = maskeerVerwijzingen(bron, lezer);
      if (seen.startsWith('(tekst')) continue;
      for (const t of geheimen(bron, dicht))
        assert.ok(!seen.includes(t), `${t} in ${seen}\n${bron}`);
      if (seen === bron) continue;
      gemaskeerd++;
      let na: string;
      try {
        na = herstelVerwijzingen(`Vooraf\n\n${seen}`, bron, lezer);
      } catch {
        continue;
      }
      bewerkt++;
      for (const alsPagina of [false, true]) {
        const open = (s: string) =>
          verwijzingTokens(s, alsPagina)
            .map(({ href }) => href)
            .filter((href) => !dicht(href));
        assert.deepEqual(open(na), open(bron), `${bron}\n=>\n${na}`);
      }
    }
    const model = zonderTitels(bron, PUBLIC_URL)?.tekst;
    if (model)
      for (const t of geheimen(bron, (href) => /^(?:https:\/\/[^/]*)?\/[bt]\//.test(href)))
        assert.ok(!model.includes(t), `${t} in ${model}\n${bron}`);
  }
  assert.ok(
    gemaskeerd > aantal / 4 && bewerkt > aantal / 8,
    `${gemaskeerd} masked, ${bewerkt} edited`,
  );
});

test('SAM-133 a text full of hidden references is masked without trying each on every place', () => {
  const id = (i: number) => i.toString(16).padStart(7, '0');
  const rij = (n: number, maak: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => maak(i));
  const niemand: Zicht = { basis: PUBLIC_URL, leest: () => false };
  for (const bron of [
    rij(4000, (i) => `[t](/b/${id(i)})`).join(' '),
    rij(3000, (i) => `[a]:\n/b/${id(i)}`).join('\n') + '\n\n~~~\n' + '[a]:\n'.repeat(10000) + '~~~',
    `[${'r'.repeat(40000)}](${D})`,
    `[a]: ${D} "${'r\n'.repeat(2000)}"`,
  ]) {
    const start = performance.now();
    assert.doesNotMatch(maskeerVerwijzingen(bron, niemand), /\[t\]|rrr|r\nr/);
    // Tens of milliseconds; seconds when each shape is looked for by itself.
    assert.ok(performance.now() - start < 1500, bron.slice(0, 40));
  }
});
