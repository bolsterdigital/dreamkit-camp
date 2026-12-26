// SAM-157: the mask reads a text as the display shows it. More than once a form reached `main`
// in which the mask read a link differently from the page and a hidden title stayed, and each
// time a referee outside the suite found it. This test holds the property itself, not the forms
// that are known. For texts from a generator with a fixed seed:
//   1. every link and image to a page or task that the display shows with a text of its own is
//      one that `leesTekst` gives, read as a comment and read as a page;
//   2. after masking for a reader who opens nothing, the display shows none.
// The display is the HTML the renderer itself makes (`renderMarkdown` for a comment, `renderPage`
// for a page with its blocks), not a parser set up to look like it: whatever the renderer comes
// to do, the mask is held to it. An image in a link and a link or image in the label of an image
// show only their text there, without an address in the HTML; those are taken from the renderer
// at the moment it writes that text, and count like any other.
//
// The other direction, a link the mask reads and the display does not show, costs a text (it is
// withheld or an edit is refused) and no title; it is not asked here.
//
// Another seed or a longer run, as a referee for a change to the reading or the mask:
//   MASKER_ZAAD=7 MASKER_N=40000 node --test src/domein/verwijzingen-weergave.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import MarkdownIt, { type Renderer, type Token } from 'markdown-it';
import type { Lezer } from '../blocks/index.ts';
import { leesTekst, renderMarkdown, renderPage } from '../blocks/markdown.ts';
import { DICHT, doelVan } from '../blocks/verwijzing.ts';
import { kopijVoor } from '../taal/kopij.ts';
import { PUBLIC_URL } from '../testing.ts';
import {
  herstelVerwijzingen,
  maskeerVerwijzingen,
  zonderTitels,
  type Zicht,
} from './verwijzingen.ts';

const ZAAD = Number(process.env.MASKER_ZAAD ?? 157);
const N = Number(process.env.MASKER_N ?? 5000);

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
 * a reading went wrong before. Both have images with a status label in their label, some after a
 * status label with a backtick in it: a page then reads as a link what is code in a comment.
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
  const statusbeeld = (): string => {
    const status = `{:status ${kies('positive', 'positive', 'goed')} `;
    const binnen = keer(1, 2, () => kies(verwijzing(1), verwijzing(1), woord(), teken())).join(' ');
    const beeld = `![${kies('', '', 'a ')}${status}${binnen}${kies('}', '}', '')}](${doel()})`;
    return kans(0.5) ? `${status}\`} ${beeld} \`` : beeld;
  };
  const metHaak = () =>
    kies(
      () => woord(),
      () => woord() + ' ',
      () => teken(),
      () => teken() + verwijzing() + teken(),
      () => ' ',
      () => verwijzing(),
      () => (kans(0.3) ? statusbeeld() : verwijzing()),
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
        () => (kans(0.3) ? statusbeeld() : verwijzing(2, 3)),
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
 * Whether this address leads to a page or task and is shown with a text of its own. A link whose
 * text is only an address of that same page or task shows no title: that is a bare address, which
 * the mask leaves as it stands.
 */
function metEigenTekst(adres: string, tekst: string): boolean {
  const doel = doelVan(adres, PUBLIC_URL);
  if (!doel) return false;
  const zelf = doelVan(tekst, PUBLIC_URL) ?? doelVan(`http://${tekst}`, PUBLIC_URL);
  return zelf?.soort !== doel.soort || zelf.id !== doel.id;
}

/** The address of every link in this HTML that `metEigenTekst` holds for. */
function inHtml(html: string): string[] {
  const adressen: string[] = [];
  // A label with an `<address>` in it gives a link in a link, so the ends are counted.
  const open: { href: string; van: number }[] = [];
  for (const deel of html.matchAll(/<a\s[^>]*?href="([^"]*)"[^>]*>|<\/a>/g)) {
    if (deel[1] !== undefined) {
      open.push({ href: deel[1], van: deel.index + deel[0].length });
      continue;
    }
    const { href, van } = open.pop()!;
    const adres = zonderCodes(href);
    const tekst = zonderCodes(html.slice(van, deel.index).replace(/<[^>]*>/g, '')).trim();
    if (metEigenTekst(adres, tekst)) adressen.push(adres);
  }
  return adressen;
}

/** The same for what the renderer showed as text only, filled while it makes the HTML. */
let alleenTekst: string[] = [];
/** The texts of the images in the inline text being rendered, in order; none outside of one. */
let beelden: string[] | undefined;
const tekenaar = Object.getPrototypeOf(new MarkdownIt().renderer) as Renderer;
const { renderInline, renderInlineAsText } = tekenaar;
// One that keeps the method as it was, to ask for a text without it being counted.
const stil = new MarkdownIt().renderer;
stil.renderInlineAsText = renderInlineAsText;
const noteer = (waarde: ReturnType<Token['attrGet']>, tekst: string) => {
  const adres = String(waarde ?? '');
  const kaal = tekst.trim();
  // Without a text the address stands there, and a placeholder holds no title.
  if (kaal && kaal !== DICHT && metEigenTekst(adres, kaal)) alleenTekst.push(adres);
};
/** Inline text: an image in a link gets no `<a>` of its own there. */
tekenaar.renderInline = function (tokens, options, env) {
  const buiten = beelden;
  const teksten: string[] = (beelden = []);
  const html = renderInline.call(this, tokens, options, env);
  beelden = buiten;
  let diep = 0;
  for (const token of tokens) {
    if (token.type === 'link_open') diep++;
    else if (token.type === 'link_close') diep--;
    else if (token.type === 'image') {
      const tekst = teksten.shift();
      assert.notEqual(tekst, undefined, 'the renderer shows an image without asking for its text');
      if (diep) noteer(token.attrGet('src'), tekst!);
    }
  }
  return html;
};
/** The label of an image: of what stands in it only the text is shown. */
tekenaar.renderInlineAsText = function (tokens: Token[], options, env) {
  const tekst = stil.renderInlineAsText(tokens, options, env);
  // The table of contents asks for the text of a heading, which is shown as a heading too.
  if (!beelden) return tekst;
  beelden.push(tekst);
  const loop = (label: Token[]) => {
    for (const [i, token] of label.entries()) {
      if (token.type === 'link_open') {
        const eind = label.findIndex(({ type }, j) => j > i && type === 'link_close');
        const binnen = label.slice(i + 1, eind);
        noteer(token.attrGet('href'), stil.renderInlineAsText(binnen, options, env));
      } else if (token.type === 'image') {
        const binnen = token.children ?? [];
        noteer(token.attrGet('src'), stil.renderInlineAsText(binnen, options, env));
        loop(binnen);
      }
    }
  };
  loop(tokens);
  return tekst;
};

/** Every address in this display of a page or task shown with a text of its own. */
async function getoond(toon: (tekst: string) => Promise<string>, tekst: string) {
  alleenTekst = [];
  const links = inHtml(await toon(tekst));
  return { links, plat: alleenTekst };
}

test('SAM-157 the mask reads the links the display shows, and after masking no title is left', async (t) => {
  const tekst = generator(reeks(ZAAD));
  const tel = {
    metLink: 0,
    metAlleenTekst: 0,
    metDefinitie: 0,
    gemaskeerd: 0,
    achtergehouden: 0,
    mis: 0,
  };
  const voorbeelden: string[] = [];
  for (let i = 0; i < N; i++) {
    const bron = tekst();
    const lezing = leesTekst(bron);
    const gemaskeerd = maskeerVerwijzingen(bron, niemand);
    const mis: object[] = [];
    let link = false;
    let plat = false;
    for (const [wijze, toon] of weergaven) {
      const toont = await getoond(toon, bron);
      link ||= toont.links.length > 0;
      plat ||= toont.plat.length > 0;
      const gelezen = lezing[wijze].map(({ href }) => href);
      const over = [...gelezen];
      const gelezenAls = (href: string) => {
        const j = over.indexOf(href);
        if (j !== -1) over.splice(j, 1);
        return j !== -1;
      };
      const gemist = [...toont.links, ...toont.plat].filter((href) => !gelezenAls(href));
      if (gemist.length) mis.push({ nietGelezenAls: wijze, gemist, gelezen });
      // A text the mask left as it is shows what it showed.
      const na = gemaskeerd === bron ? toont : await getoond(toon, gemaskeerd);
      const blijft = [...na.links, ...na.plat];
      if (blijft.length) mis.push({ titelBlijftAls: wijze, blijft });
    }
    if (link) tel.metLink++;
    if (plat) tel.metAlleenTekst++;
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
  assert.ok(tel.metAlleenTekst > N / 50, JSON.stringify(tel));
  assert.ok(tel.metDefinitie > N / 20, JSON.stringify(tel));
  assert.ok(tel.gemaskeerd > N / 4, JSON.stringify(tel));
  assert.ok(tel.achtergehouden > N / 400, JSON.stringify(tel));
});

test('SAM-158 a title in a status label in an image is masked on a page, also where a comment reads code', async () => {
  const titel = '[Geheime titel](/b/1111111)';
  const dicht = '[@niet beschikbaar](/b/1111111)';
  const beeld = (link: string) => `![{:status positive ${link}}](https://example.org/p)`;
  // The backtick in the first label opens code for a comment, so only a page sees the image.
  const inCode = (link: string, na = '') => `{:status positive \`} ${beeld(link)} \`${na}`;
  const ander = ' en [Ander](/b/2222222)';
  const pagina = async (tekst: string) => String(await renderPage(tekst, lezer()));
  for (const [bron, gemaskeerd, model] of [
    [beeld(titel), beeld(dicht), beeld('[@REF1](/b/1111111)')],
    [inCode(titel), inCode(dicht), inCode('[@REF1](/b/1111111)')],
    [
      inCode(titel, ander),
      inCode(dicht, ' en [@niet beschikbaar](/b/2222222)'),
      inCode('[@REF1](/b/1111111)', ' en [@REF2](/b/2222222)'),
    ],
    [`> ${inCode(titel)}`, `> ${inCode(dicht)}`, `> ${inCode('[@REF1](/b/1111111)')}`],
  ] as const) {
    assert.match(await pagina(bron), /Geheime titel/);
    assert.equal(maskeerVerwijzingen(bron, niemand), gemaskeerd);
    assert.doesNotMatch(await pagina(gemaskeerd), /Geheime titel/);
    assert.equal(zonderTitels(bron, PUBLIC_URL)?.tekst, model);
    // Each is read once, at its own place.
    const { pagina: gelezen } = leesTekst(bron);
    for (const { raw, plek } of gelezen) {
      const { van, tot } = plek()!;
      assert.equal(bron.slice(van, tot), raw);
    }
    assert.equal(new Set(gelezen.map(({ plek }) => plek()!.van)).size, gelezen.length);
    // An edit gives the title back where a comment reads the link too, and is refused elsewhere.
    const bewerk = () => herstelVerwijzingen(`${gemaskeerd}\n\nNieuw`, bron, niemand);
    if (bron === beeld(titel)) assert.equal(bewerk(), `${bron}\n\nNieuw`);
    else assert.throws(bewerk, /alleen als gewone link/);
  }
  // Both readings of such a label can find the same link. It counts once, or an open link next to
  // a hidden one would cost the reader the whole text.
  const open: Zicht = { basis: PUBLIC_URL, leest: ({ id }) => id !== '1111111' };
  const beide = `![{:status goed [Open](/b/2222222) ${titel}}](https://example.org/p)`;
  assert.equal(leesTekst(beide).pagina.length, 3);
  assert.equal(maskeerVerwijzingen(beide, open), beide.replace(titel, dicht));
  // And what only the first of the two finds stays one to mask: the second reads it as code.
  const eerste = `![{:status positive \`} ${titel} \`](https://example.org/p)`;
  assert.equal(maskeerVerwijzingen(eerste, niemand), eerste.replace(titel, dicht));
  // In a table too, where the text of a cell has a pipe and its source an escaped one.
  const cel = (link: string) => `| a |\n| - |\n| ${inCode(link)} |`;
  const bron = cel('[Geheime \\| titel](/b/1111111)');
  assert.match(await pagina(bron), /Geheime \| titel/);
  assert.equal(maskeerVerwijzingen(bron, niemand), cel(dicht));
});
