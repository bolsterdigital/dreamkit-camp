// SAM-157: the mask reads a text as the display shows it. More than once a form reached `main`
// in which the mask read a link differently from the page and a hidden title stayed, and each
// time a referee outside the suite found it. This test holds the property itself, not the forms
// that are known. For texts from a generator with a fixed seed:
//   1. every link and image to a page or task that the display shows with a text of its own is
//      one that `leesTekst` gives, read as a comment and read as a page;
//   2. after masking for a reader who opens nothing, the display shows none.
// The display is the HTML the renderer itself makes (`renderMarkdown` for a comment, `renderPage`
// for a page with its blocks), not a parser set up to look like it: whatever the renderer comes
// to do, the mask is held to it.
//
// The other direction, a link the mask reads and the display does not show, costs a text (it is
// withheld or an edit is refused) and no title; it is not asked here.
//
// Another seed or a longer run, as a referee for a change to the reading or the mask:
//   MASKER_ZAAD=7 MASKER_N=40000 node --test src/domein/verwijzingen-weergave.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Lezer } from '../blocks/index.ts';
import { leesTekst, renderMarkdown, renderPage } from '../blocks/markdown.ts';
import { doelVan } from '../blocks/verwijzing.ts';
import { kopijVoor } from '../taal/kopij.ts';
import { PUBLIC_URL } from '../testing.ts';
import { maskeerVerwijzingen, type Zicht } from './verwijzingen.ts';

const ZAAD = Number(process.env.MASKER_ZAAD ?? 157);
const N = Number(process.env.MASKER_N ?? 8000);

/** A fixed sequence, so a text that fails is made again by the next run. */
function reeks(zaad: number) {
  return () => {
    zaad = (zaad + 0x6d2b79f5) | 0;
    let t = Math.imul(zaad ^ (zaad >>> 15), 1 | zaad);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Texts aimed at what a reading can take differently from the display. Half of them are broad:
 * one to five blocks with marks of bold, italic, struck text and code around and in a label, bare
 * addresses of every kind before, in and after one, brackets that are escaped, written as an
 * entity or left open, references with and without a definition, definitions before, between and
 * after their use, status labels, tables, quotes, lists and blocks with and without Markdown of
 * their own. The other half is one paragraph dense in references, whose labels more often hold a
 * bare address: what stands in and right around a label decides where it ends, and that is where
 * a reading went wrong before.
 */
function generator(rnd: () => number) {
  const kies = <T>(...xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const kans = (p: number) => rnd() < p;
  const keer = <T>(min: number, max: number, f: () => T): T[] =>
    Array.from({ length: min + Math.floor(rnd() * (max - min + 1)) }, () => f());

  const woord = () =>
    kies(
      ...['Zie', 'ook', 'de', 'notulen', 'plan', 'x', 'a.b', 'v2', '1+1', 'e-mail', 'T'],
      ...['@Notulen', '&#91;x&#93;', '&lbrack;', '{:status positive goed}'],
      ...['{:status negative [n](/b/1111111)}', '{:status positive ', '}', '!'],
    );
  const teken = () => kies('*', '**', '***', '_', '__', '~~', '~~~', '`', '``', '');
  const adres = () =>
    kies(
      ...['http://a.nl/', 'https://b.nl/p', 'http://a.nl/x?q=', 'www.c.nl/', 'mailto:a@b.nl'],
      ...['a@b.nl', 'ftp://c.nl/', 'http://a.nl', `${PUBLIC_URL}/b/1111111`],
      ...['camp.dreamkit.eu/b/2222222', '<http://a.nl/x>', '<a@b.nl>', 'http://', '//a.nl/'],
      'http:/a.nl',
    );
  const staart = () =>
    kies(
      ...['', '\\[v2', '[v2]', '(x', '(x)', '\\[', '"q', "'q", '{z', '[T](/b/2222222)'],
      ...['![i](/b/3333333)', '`c`', '\\]', 'x\\[y', '<b', '&amp;', '&#91;', '*', '_', '~~'],
      ...['][', '](', ')](', '[]', '[r1]', '][r2]', '\\', '\\\\'],
    );
  const naam = () => kies('r1', 'r2', 'r3', 'T', 'ab', 'v2', 'x', 'R1', 'a b', '*r1*', 'r1\\]', '');
  const doel = () =>
    kies(
      ...['/b/1111111', '/b/1111111', '/t/3333333', '/b/2222222', `${PUBLIC_URL}/b/1111111`],
      ...['/b/1111111 "t"', '</b/1111111>', '/b/1111111#k', '/b/1111111#k*'],
      ...['https://example.org/p', '/b/9999999', '1111111', '<>', ''],
    );
  /** With more `adressen` a label more often holds a bare address and what follows it. */
  const label = (diep: number, adressen = 1): string => {
    let s = kans(0.5) ? '@' : '';
    for (const deel of keer(1, 3, () =>
      kies(
        () => woord() + ' ',
        () => woord(),
        () => teken(),
        () => (diep ? verwijzing(diep - 1, adressen) : woord()),
        () => kies('\n', '  \n', '\\\n', ' '),
        ...Array.from({ length: adressen }, () => () => adres() + staart() + kies('', ' ')),
      )(),
    ))
      s += deel;
    return s.trimEnd() || 'T';
  };
  const verwijzing = (diep = 2, adressen = 1): string => {
    const L = label(diep, adressen);
    return (
      kies('', '', '!') +
      kies(
        () => `[${L}](${doel()})`,
        () => `[${L}](${doel()})`,
        () => `[${L}](${doel()})`,
        () => `[${L}][${naam()}]`,
        () => `[${L}][]`,
        () => `[${naam()}]`,
        () => `[${naam()}][${L}](${doel()})`,
        () => `[${L}] [${naam()}]`,
        () => `[${L}](${doel()}`,
        () => `[${L}]( ${doel()} )`,
        () => `[${L}]\n(${doel()})`,
        () => `\\[${L}](${doel()})`,
      )()
    );
  };
  const metHaak = () =>
    kies(
      () => woord(),
      () => woord() + ' ',
      () => teken(),
      () => teken() + verwijzing() + teken(),
      () => ' ',
      () => verwijzing(),
      () => adres() + staart(),
      () => '[',
      () => ']',
      () => '\\',
      () => '`',
      () => '\n',
      () => '| ',
      () => ')',
      () => '"',
      () => '  \n',
      () => adres(),
    )();
  const zonderHaak = () =>
    kies(woord(), teken(), adres(), ' ', '\\', '`', ')', '"', teken() + adres() + teken()).replace(
      /[[\]]/g,
      '',
    );
  const alinea = (haak = kans(0.7)) => keer(2, 8, haak ? metHaak : zonderHaak).join('');
  const definitie = () =>
    kies(
      () => `[${naam() || 'r1'}]: ${doel() || '/b/1111111'}`,
      () => `[${naam() || 'r1'}]: ${doel() || '/b/1111111'} "${label(0)}"`,
      () => `[${naam() || 'r1'}]:\n${doel() || '/b/1111111'}\n'T'`,
      () => ` [${label(1)}]: /b/1111111`,
      () => `[${naam() || 'r2'}]: <${adres()}> (t)`,
      () => `[r1]: /b/1111111 "a\n[r2]: /b/2222222\nb"`,
    )();
  const blok = (diep: number): string => {
    const soort = rnd();
    if (soort < 0.4) return alinea();
    if (soort < 0.5) return definitie();
    if (soort < 0.56)
      return `${kies('#', '##', '###')} ${alinea().replaceAll('\n', ' ')}${kies('', ' ##')}`;
    if (soort < 0.6) return `${alinea()}\n${kies('===', '---')}`;
    if (soort < 0.7) {
      const cel = () =>
        alinea()
          .replaceAll('\n', ' ')
          .replaceAll('|', kies('\\|', '\\|', '¦'));
      const rijen = keer(1, 3, () => `| ${cel()} | ${cel()} |`);
      return [`| a | b |`, kies('| - | - |', '|---|:-:|'), ...rijen].join('\n');
    }
    if (soort < 0.8 && diep) {
      const binnen = () => keer(1, 3, () => blok(0)).join('\n\n');
      const hek = kies('```', '~~~', '````');
      const b = kies('details', 'kanttekening', 'kolommen', 'onbekend');
      const inhoud =
        b === 'kolommen'
          ? `titel: Een\n${binnen()}\ntitel: Twee\n${binnen()}`
          : `titel: Kop\n\n${binnen()}`;
      return `${hek}samen:${b}\n${inhoud}\n${hek}`;
    }
    if (soort < 0.84)
      return `${kies('```', '~~~', '    ')}\n${verwijzing()}\n${kies('```', '~~~', '')}`;
    if (soort < 0.9) return kies('---', '***', '- [ ] taak', '<div>', '    code [a](/b/1111111)');
    return alinea(false);
  };
  const omhul = (t: string) => {
    const soort = kies('citaat', 'lijst', 'genummerd', 'inspring');
    return t
      .split('\n')
      .map((r, i) => {
        if (i && kans(0.15)) return r;
        if (soort === 'citaat') return kies('> ', '>', '>\t') + r;
        if (soort === 'lijst') return (i ? kies('  ', '\t') : kies('- ', '* ')) + r;
        if (soort === 'genummerd') return (i ? '   ' : '1. ') + r;
        return kies(' ', '  ', '   ') + r;
      })
      .join('\n');
  };
  const dicht = () =>
    keer(2, 6, () =>
      kies(
        () => teken() + verwijzing(2, 3) + teken(),
        () => verwijzing(2, 3),
        () => verwijzing(2, 3),
        () => adres() + staart(),
        () => woord() + ' ',
        () => teken(),
        () => kies('[', ']', '\\', '`', '\n', ' ', ')', '"'),
      )(),
    ).join('');
  return () => {
    if (kans(0.5)) return dicht();
    let t = keer(1, 5, () => blok(1)).reduce(
      (s, b, i) => s + (i ? kies('\n\n', '\n\n', '\n', '\n \n') : '') + b,
      '',
    );
    while (kans(0.3)) t = omhul(t);
    if (kans(0.08)) t = t.replaceAll('\n', '\r\n');
    if (kans(0.03)) t = t.replace(' ', '\0');
    return t;
  };
}

const niemand: Zicht = { basis: PUBLIC_URL, leest: () => false };
const lezer = (): Lezer => ({
  taak: async () => null,
  takenVanPagina: [],
  getoondeTaken: new Set(),
  toon: { kopij: kopijVoor('nl'), status: (s) => s, deadline: () => '' },
});
/** The two ways a text is shown, each with the reading that belongs to it. */
const weergaven = [
  ['reactie', async (tekst: string) => String(renderMarkdown(tekst))],
  ['pagina', async (tekst: string) => String(await renderPage(tekst, lezer()))],
] as const;

const zonderCodes = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot);/g,
    (_, c: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[c]!,
  );

/**
 * The address of every link in this HTML that leads to a page or task and shows a text of its
 * own. A link whose text is only an address of that same page or task shows no title: that is a
 * bare address, which the mask leaves as it stands.
 */
function getoond(html: string): string[] {
  const adressen: string[] = [];
  for (const [, href, binnen] of html.matchAll(/<a\s[^>]*?href="([^"]*)"[^>]*>(.*?)<\/a>/gs)) {
    const adres = zonderCodes(href!);
    const doel = doelVan(adres, PUBLIC_URL);
    if (!doel) continue;
    const tekst = zonderCodes(binnen!.replace(/<[^>]*>/g, '')).trim();
    const zelf = doelVan(tekst, PUBLIC_URL) ?? doelVan(`http://${tekst}`, PUBLIC_URL);
    if (zelf?.soort !== doel.soort || zelf.id !== doel.id) adressen.push(adres);
  }
  return adressen;
}

test('SAM-157 the mask reads the links the display shows, and after masking no title is left', async (t) => {
  const tekst = generator(reeks(ZAAD));
  const tel = { metLink: 0, metDefinitie: 0, gemaskeerd: 0, achtergehouden: 0, mis: 0 };
  const voorbeelden: string[] = [];
  for (let i = 0; i < N; i++) {
    const bron = tekst();
    const lezing = leesTekst(bron);
    const gemaskeerd = maskeerVerwijzingen(bron, niemand);
    const mis: object[] = [];
    let link = false;
    for (const [wijze, toon] of weergaven) {
      const toont = getoond(await toon(bron));
      link ||= toont.length > 0;
      const gelezen = lezing[wijze].map(({ href }) => href);
      const over = [...gelezen];
      const gemist = toont.filter((href) => {
        const j = over.indexOf(href);
        if (j !== -1) over.splice(j, 1);
        return j === -1;
      });
      if (gemist.length) mis.push({ nietGelezenAls: wijze, gemist, gelezen });
      // A text the mask left as it is shows what it showed.
      const blijft = gemaskeerd === bron ? toont : getoond(await toon(gemaskeerd));
      if (blijft.length) mis.push({ titelBlijftAls: wijze, blijft });
    }
    if (link) tel.metLink++;
    if (lezing.definities.length) tel.metDefinitie++;
    if (gemaskeerd.startsWith('(tekst')) tel.achtergehouden++;
    else if (gemaskeerd !== bron) tel.gemaskeerd++;
    if (!mis.length) continue;
    if (tel.mis++ < 3) voorbeelden.push(JSON.stringify({ tekst: i, bron, gemaskeerd, mis }));
  }
  t.diagnostic(JSON.stringify({ zaad: ZAAD, teksten: N, ...tel }));
  const eerste = voorbeelden.join('\n');
  assert.equal(tel.mis, 0, `${tel.mis} van ${N} teksten op zaad ${ZAAD}, de eerste:\n${eerste}`);
  // The run has to be about something: a display that no longer shows a link as `<a href>` or a
  // generator that lost its aim would let everything above pass.
  assert.ok(tel.metLink > N / 4, JSON.stringify(tel));
  assert.ok(tel.metDefinitie > N / 20, JSON.stringify(tel));
  assert.ok(tel.gemaskeerd > N / 4, JSON.stringify(tel));
  assert.ok(tel.achtergehouden > N / 400, JSON.stringify(tel));
});
