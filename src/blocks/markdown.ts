// The one Markdown renderer (SAM-3): every piece of Markdown a page shows (a task's
// description, a comment, a page and its "klaar als") goes through renderMarkdown, so
// there is one place that decides what user text may become. A page (SAM-7 deel B) goes
// through renderPage instead, the same instance plus its blocks (`samen:taak`,
// `samen:takenlijst`, the register in blocks/): a fence `samen:<naam>` there becomes what
// the register makes of it for this reader; anywhere else it stays an ordinary code block.
//
// What it guarantees, each with a test in markdown.test.ts:
//   - raw HTML in the source is shown as text, never passed through (`html: false`);
//   - a link goes only to http, https, mailto or a path on this site; anything else
//     (javascript:, data:, vbscript:, file:) stays plain text;
//   - every link gets rel="noopener noreferrer nofollow";
//   - no images: `![alt](url)` becomes a link, and inside a link only its text. An image
//     from another server would tell that server who opens the page, and there is no upload
//     yet;
//   - a block is never executed: the register renders it, or it is shown as code.

import MarkdownIt, { type Token } from 'markdown-it';
import { html, raw } from 'hono/html';
import type { z } from 'zod';
import type { details, staven } from './document.ts';
import { blokNaam, leesBlok, renderBlok, type Lezer } from './index.ts';
import { kolommen, registerStatusLabels, renderKolom } from './rich-document.ts';
import type { Html } from './types.ts';
import {
  bronKaart,
  genormaliseerd,
  inhoudKaart,
  inlineKaarten,
  lui,
  regelsVan,
  type Kaart,
  type Plek,
} from './plek.ts';
import { DICHT, doelVan } from './verwijzing.ts';
import { kopijVoor } from '../taal/kopij.ts';

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
registerStatusLabels(md);

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto']);

/** Only http(s), mailto and scheme-less (relative) links; markdown-it's own check on top. */
const builtin = md.validateLink.bind(md);
md.validateLink = (url: string) => {
  const scheme = url.trim().match(SCHEME)?.[1]?.toLowerCase();
  return (scheme === undefined || SAFE_SCHEMES.has(scheme)) && builtin(url);
};

// ---------------------------------------------------- references the reader may not open

// markdown-it gives a link no position in the source. Keep the text it was read from and where
// that starts in the inline text, so a hidden reference can be replaced there too (plek.ts).
for (const naam of ['link', 'image'] as const) {
  const regel = md.inline.ruler.getRules('').find((rule) => rule.name === naam);
  if (!regel) throw new Error(`markdown-it: regel ${naam} ontbreekt`);
  md.inline.ruler.at(naam, (state, silent) => {
    const start = state.pos;
    const eerder = state.tokens.length;
    if (!regel(state, silent)) return false;
    const token = silent
      ? undefined
      : state.tokens.slice(eerder).find(({ type }) => type === 'link_open' || type === 'image');
    if (token) token.meta = { ...token.meta, raw: state.src.slice(start, state.pos), van: start };
    return true;
  });
}

// A cell of a table has no line of its own to look it up by. Keep where its row starts, after the
// marks of a quote or list around the table. `alt` is what markdown-it registers the rule with.
const tabel = md.block.ruler.getRules('').find((rule) => rule.name === 'table');
if (!tabel) throw new Error('markdown-it: regel table ontbreekt');
md.block.ruler.at(
  'table',
  (state, startLine, endLine, silent) => {
    const eerder = state.tokens.length;
    if (!tabel(state, startLine, endLine, silent)) return false;
    for (let i = eerder; i < state.tokens.length; i++) {
      const token = state.tokens[i]!;
      if (token.type !== 'tr_open') continue;
      const regel = token.map![0];
      token.meta = { van: state.bMarks[regel]! + state.tShift[regel]! };
    }
    return true;
  },
  { alt: ['paragraph', 'reference'] },
);

// markdown-it keeps of a definition (`[label]: /b/<id> "title"`) only the address and title, and
// of two with one label only the first. `definities` in the environment collects each as it is
// read, with its text and place.
type GelezenDefinitie = Plek & { href: string; raw: string };
type Referenties = Record<string, { href: string; title: string }>;
const referentie = md.block.ruler.getRules('').find((rule) => rule.name === 'reference');
if (!referentie) throw new Error('markdown-it: regel reference ontbreekt');
md.block.ruler.at('reference', (state, startLine, endLine, silent) => {
  const definities = state.env?.definities as GelezenDefinitie[] | undefined;
  if (!definities || silent) return referentie(state, startLine, endLine, silent);
  const alle = state.env.references as Referenties | undefined;
  const eigen: Referenties = {};
  state.env.references = eigen;
  const gelezen = referentie(state, startLine, endLine, silent);
  // Without a definition there is no list, as on the page: with an empty one each `[a][b]` is
  // looked up in it, and what the parser skipped on the way it keeps for the rest of the text.
  const gevuld = alle ?? (Object.keys(eigen).length ? {} : undefined);
  state.env.references = gevuld;
  for (const [label, gevonden] of Object.entries(eigen)) {
    gevuld![label] ??= gevonden;
    const van = state.bMarks[startLine]! + state.tShift[startLine]!;
    const tot = state.eMarks[state.line - 1]!;
    definities.push({ href: gevonden.href, raw: state.src.slice(van, tot), van, tot });
  }
  return gelezen;
});

// The mask only asks where links and images stand (`alleenVerwijzingen`), and a bare address has
// no text of its own: this core rule runs after the links are read and only looks in the text
// around them. No inline rule is left out. The rules for bold, italic and struck text close the
// pending text at each run of their marks, and the inline rule for a bare address looks back no
// further than that text is long, also while the parser looks for the end of a label: without
// them `**[a http://b.nl/\[c](/d)**` is no link for the mask and one on the page.
const kaleAdressen = md.core.ruler.getRules('').find((rule) => rule.name.startsWith('linkify'));
if (!kaleAdressen) throw new Error('markdown-it: regel linkify ontbreekt');
md.core.ruler.at('linkify', (state) => {
  if (!state.env?.alleenVerwijzingen) kaleAdressen(state);
});

type Dicht = { label: string; grens?: boolean };

// With `dicht` in the environment a placeholder becomes neutral text, also in a heading's entry
// in the contents list. Who may read what is not weighed here: a text reaches the renderer as
// its reader gets it, masked in domein/verwijzingen.ts, so that there is one reading of it.
md.core.ruler.push('dichte_verwijzing', (state) => {
  const dicht = state.env?.dicht as Dicht | undefined;
  if (!dicht) return;
  const verborgen = (tokens: Token[], i: number) => {
    const token = tokens[i]!;
    if (token.type !== 'link_open' && token.type !== 'image') return false;
    const doel = doelVan(String(token.attrGet(token.type === 'image' ? 'src' : 'href') ?? ''));
    return !!doel && tokens[i + 1]?.content === DICHT;
  };
  for (const inline of state.tokens) {
    if (inline.type !== 'inline' || !inline.children) continue;
    const next: Token[] = [];
    for (let i = 0; i < inline.children.length; i++) {
      const token = inline.children[i]!;
      if (!verborgen(inline.children, i)) {
        next.push(token);
        continue;
      }
      if (token.type === 'link_open') while (inline.children[i]!.type !== 'link_close') i++;
      const open = new state.Token('verwijzing_dicht_open', 'span', 1);
      const text = new state.Token('text', '', 0);
      text.content = dicht.grens ? '' : dicht.label;
      next.push(open, text, new state.Token('verwijzing_dicht_close', 'span', -1));
    }
    inline.children = next;
  }
});
// The boundary of a quote, like a block: passages.js splits the page at the same place.
md.renderer.rules.verwijzing_dicht_open = (_tokens, _idx, _options, env) =>
  (env?.dicht as Dicht).grens ? CITAATGRENS : '<span class="verwijzing-dicht" data-passage-grens>';
md.renderer.rules.verwijzing_dicht_close = (_tokens, _idx, _options, env) =>
  (env?.dicht as Dicht).grens ? '' : '</span>';

const DICHT_LABEL = kopijVoor('nl').tekst('referenceUnavailable');

/** The address a link gets from how it stands in the source, with its escapes and entities. */
export const adresVan = (bron: string) =>
  md.normalizeLink(md.utils.unescapeAll(bron.replace(/^<(.*)>$/, '$1')));

/** Where something stands in the source, or undefined when that cannot be told. */
type Geplaatst = { plek: () => Plek | undefined };
/** A link or image, with its text and the link or image it stands in. */
export type VerwijzingToken = Geplaatst & { href: string; raw: string; in?: VerwijzingToken };
export type Definitie = Geplaatst & { href: string; raw: string };

/** The place of a text that starts at `van`, by its first and last character. */
const plekVan = (van: number, lengte: number, ...kaarten: Kaart[]) =>
  lui((): Plek | undefined => {
    const terug = (index: number) =>
      kaarten.reduce<number | undefined>((i, kaart) => (i === undefined ? i : kaart(i)), index);
    const begin = terug(van);
    const eind = terug(van + lengte - 1);
    return begin === undefined || eind === undefined ? undefined : { van: begin, tot: eind + 1 };
  });

/** One reading of a text: its links and images, and its definitions. */
export type TekstLezing = {
  /** As a comment reads them, and as a page does: the same list when the two do not differ. */
  reactie: VerwijzingToken[];
  pagina: VerwijzingToken[];
  /** Used or not, with the text from the label on. A comment and a page read the same ones. */
  definities: Definitie[];
};

/** Without this the parser reads a text for a page exactly as for a comment (rich-document.ts). */
const STATUSLABEL = '{:status ';

type Omgeving = { campPage?: boolean; [key: string]: unknown } | undefined;
/**
 * The label of an image that a page reads again, as a comment: only its text is shown, so a
 * status label in it stays the text it is. Undefined for a label that is shown as it was read.
 * For the renderer and the reading for the mask, so that the two cannot differ (SAM-158).
 */
const labelOpnieuw = (token: Token, env: Omgeving): Token[] | undefined =>
  env?.campPage && token.type === 'image' && token.content.includes(STATUSLABEL)
    ? (md.parseInline(token.content, { ...env, campPage: false })[0]?.children ?? [])
    : undefined;

/**
 * Every link, image and definition in a text and in the Markdown of its blocks. A page takes the
 * text of a status label as it is and reads on after it, so only a text with one is read twice.
 */
export function leesTekst(source: string): TekstLezing {
  const gelezen = lezingen(source);
  const reactie = linksIn(gelezen);
  return {
    reactie,
    pagina: source.includes(STATUSLABEL) ? linksIn(lezingen(source, true)) : reactie,
    definities: gelezen.flatMap(({ definities, naarBron }) =>
      definities.map(({ href, raw, van }) => ({
        href,
        raw,
        plek: plekVan(van, raw.length, naarBron),
      })),
    ),
  };
}

/** The links and images as a comment reads a text or, with `alsPagina`, as a page does. */
export const verwijzingTokens = (source: string, alsPagina = false): VerwijzingToken[] =>
  leesTekst(source)[alsPagina ? 'pagina' : 'reactie'];

export const definitieTokens = (source: string): Definitie[] => leesTekst(source).definities;

function linksIn(gelezen: Lezing[]): VerwijzingToken[] {
  const found: VerwijzingToken[] = [];
  for (const { tekst, tokens, env, naarBron } of gelezen) {
    const kaarten = inlineKaarten(tekst, tokens);
    // `basis` is where the text these tokens come from starts in that of the inline token, and
    // `label` what was found so far in the label of an image that is read twice.
    const visit = (
      tokens: Token[],
      kaart: Kaart,
      basis: number,
      buiten?: VerwijzingToken,
      label?: Set<string>,
    ) => {
      const open = [buiten];
      for (const token of tokens) {
        const om = open.at(-1);
        let hier = om;
        const van = basis + Number(token.meta?.van);
        if (typeof token.meta?.raw === 'string') {
          hier = {
            href: String(token.attrGet(token.type === 'image' ? 'src' : 'href') ?? ''),
            raw: token.meta.raw,
            in: om,
            plek: plekVan(van, token.meta.raw.length, kaart, naarBron),
          };
          const sleutel = `${van} ${token.meta.raw}`;
          if (!label?.has(sleutel)) found.push(hier);
          label?.add(sleutel);
        }
        if (token.type === 'link_open') open.push(hier);
        else if (token.type === 'link_close') open.pop();
        // The label of an image is parsed as a text of its own, from after the `![`. What a page
        // shows of one with a status label is another reading of that text; what either of the
        // two finds counts, once. The second one is a comment's all the way down.
        const opnieuw = label ? undefined : labelOpnieuw(token, env);
        const hierin = opnieuw ? new Set<string>() : label;
        for (const children of [token.children, opnieuw])
          if (children) visit(children, kaart, van + 2, hier, hierin);
      }
    };
    for (const [{ children }, kaart] of kaarten) visit(children ?? [], kaart, 0);
  }
  return found;
}

type Lezing = {
  tekst: string;
  tokens: Token[];
  /** What the parser was given, with the definitions it found. */
  env: Omgeving;
  definities: GelezenDefinitie[];
  naarBron: Kaart;
};

/** A text as the parser reads it, and after it the Markdown of each of its blocks. */
function lezingen(source: string, campPage = false): Lezing[] {
  const lees = (tekst: string, naarBron: Kaart): Lezing => {
    const definities: GelezenDefinitie[] = [];
    const env = { campPage, definities, alleenVerwijzingen: true };
    return { tekst, tokens: md.parse(tekst, env), env, definities, naarBron };
  };
  const hoofd = lees(genormaliseerd(source), bronKaart(source));
  const regels = lui(() => regelsVan(hoofd.tekst));
  const blokken = hoofd.tokens.flatMap((token) => {
    // Without a bracket a block holds no link, image or definition.
    if (token.type !== 'fence' || !token.content.includes('[')) return [];
    // The first line of a fence is its opening.
    const kaart = lui(() => inhoudKaart(regels(), token.content, token.map![0] + 1));
    return blokTeksten(token).map(({ tekst, van }) =>
      lees(tekst, (index) => {
        const inHoofd = kaart()?.(van + index);
        return inHoofd === undefined ? undefined : hoofd.naarBron(inHoofd);
      }),
    );
  });
  return [hoofd, ...blokken];
}

/** The Markdown inside a block that has some, and where each starts in the block's content. */
function blokTeksten(token: Token): { tekst: string; van: number }[] {
  const naam = token.type === 'fence' ? blokNaam(token.info) : undefined;
  if (naam !== 'kanttekening' && naam !== 'details' && naam !== 'kolommen') return [];
  const gelezen = leesBlok(naam, token.content);
  if (!gelezen.ok) return [];
  if (naam === 'kolommen') return gelezen.input as z.output<typeof kolommen.schema>;
  // The text of these two is all that follows the blank line.
  const { tekst } = gelezen.input as z.output<typeof details.schema>;
  return [{ tekst, van: token.content.length - tekst.length }];
}

const defaultLinkOpen =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

export function academyLinkLabel(href: string, newTabLabel: string) {
  const url = URL.parse(href);
  if (
    url?.origin !== 'https://docs.dreamkit.eu' ||
    url.username ||
    url.password ||
    !/^\/academy(?:\/[a-z0-9-]+)?\/?$/.test(url.pathname)
  )
    return undefined;
  return html`<span class="academy-link"
    >Docs · Academy <span aria-hidden="true">↗</span
    ><span class="sr-only"> ${newTabLabel}</span></span
  > `;
}

// A page mention is an ordinary Markdown link with a reserved local fragment. The
// identifier remains in the source across edits and versions; the page shows a name.
function documentMention(tokens: Token[], index: number) {
  const open = tokens[index];
  const label = tokens[index + 1];
  const id = /^#persoon-([1-9]\d*)$/.exec(String(open?.attrGet('href') ?? ''))?.[1];
  if (
    open?.type !== 'link_open' ||
    !id ||
    !Number.isSafeInteger(Number(id)) ||
    label?.type !== 'text' ||
    !label.content.startsWith('@') ||
    label.content.length < 2 ||
    tokens[index + 2]?.type !== 'link_close'
  )
    return undefined;
  return { id: Number(id), naam: label.content.slice(1) };
}

const defaultLinkClose =
  md.renderer.rules.link_close ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_close = (tokens, idx, options, env, self) =>
  env?.campPage && documentMention(tokens, idx - 2)
    ? '</strong>'
    : defaultLinkClose(tokens, idx, options, env, self);

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  if (env?.campPage && documentMention(tokens, idx)) return '<strong>';
  const token = tokens[idx]!;
  token.attrSet('rel', 'noopener noreferrer nofollow');
  const label =
    typeof env?.newTabLabel === 'string'
      ? academyLinkLabel(String(token.attrGet('href') ?? ''), env.newTabLabel)
      : undefined;
  if (label) token.attrSet('target', '_blank');
  return defaultLinkOpen(tokens, idx, options, env, self) + (label || '');
};

// An image is a link to it, with its alt text (or the address) as the text: never an <img>,
// and no stray "!" before it. Its address passed validateLink like any link's. Inside a link
// (`[![alt](plaatje)](url)`) it is only its text: a link in a link is no valid HTML.
const { escapeHtml } = md.utils;
const inLink = (tokens: { type: string }[], idx: number) => {
  let depth = 0;
  for (let i = 0; i < idx; i++)
    if (tokens[i]!.type === 'link_open') depth++;
    else if (tokens[i]!.type === 'link_close') depth--;
  return depth > 0;
};
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!;
  const src = String(token.attrGet('src') ?? '');
  const children = labelOpnieuw(token, env) ?? token.children;
  const alt = self.renderInlineAsText(children ?? [], options, env).trim();
  if (inLink(tokens, idx)) return escapeHtml(alt || src);
  return `<a href="${escapeHtml(src)}" rel="noopener noreferrer nofollow">${escapeHtml(alt || src)}</a>`;
};

// A wide table scrolls within the page, including with a keyboard.
md.renderer.rules.table_open = (tokens, idx, options, _env, self) =>
  `<div class="md-tabel" tabindex="0">${self.renderToken(tokens, idx, options)}`;
md.renderer.rules.table_close = (tokens, idx, options, _env, self) =>
  `${self.renderToken(tokens, idx, options)}</div>\n`;
for (const type of ['th_open', 'td_open']) {
  md.renderer.rules[type] = (tokens, idx, options, _env, self) => {
    const cell = tokens[idx]!;
    if (type === 'th_open') cell.attrSet('scope', 'col');
    const style = cell.attrIndex('style');
    if (style !== -1) {
      // markdown-it emits a fixed text-align style; use CSS classes under Camp's CSP.
      const [, value] = cell.attrs!.splice(style, 1)[0]!;
      cell.attrSet('class', String(value).replace('text-align:', 'uitlijning-'));
    }
    return self.renderToken(tokens, idx, options);
  };
}

/** Translation may change prose, but must preserve everything else the reader sees. */
export function markdownVorm(source: string): string {
  const shape = (token: Token): unknown => [
    token.type,
    token.tag,
    token.attrs,
    token.info,
    token.type === 'text' ? token.content.match(/\d+/g) : token.children ? null : token.content,
    token.children?.map(shape),
  ];
  return JSON.stringify(md.parse(source, {}).map(shape));
}

/** Markdown from a user as HTML that is safe to put in a page as it is. */
export function renderMarkdown(source: string, newTabLabel?: string, dichtLabel = DICHT_LABEL) {
  return raw(md.render(source, { newTabLabel, dicht: { label: dichtLabel } }));
}

/** Plain text for compact previews. The caller still escapes it as text. */
export function markdownTekst(source: string, dichtLabel = DICHT_LABEL): string {
  return md
    .parse(source, { dicht: { label: dichtLabel } })
    .filter((token) => token.type === 'inline')
    .map((token) => md.renderer.renderInlineAsText(token.children ?? [], md.options, {}))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderDocumentMarkdown(source: string, dicht: Dicht) {
  return raw(md.render(source, { campPage: true, dicht }));
}

// A fence that renderPage resolved carries the block's HTML in its meta; every other fence,
// also a `samen:` one outside a page, is rendered as markdown-it does (escaped code).
const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const blok = tokens[idx]!.meta?.samenHtml;
  return typeof blok === 'string' ? blok : defaultFence(tokens, idx, options, env, self);
};

/** The blocks in a piece of Markdown, as the renderer sees them: name and content. */
export function samenBlokken(source: string): { naam: string; inhoud: string }[] {
  return md
    .parse(source, {})
    .filter((t) => t.type === 'fence')
    .flatMap((t) => {
      const naam = blokNaam(t.info);
      return naam === undefined ? [] : [{ naam, inhoud: t.content }];
    });
}

/** Local document links inserted by the editor carry the linked title in the source. */
export function paginaVerwijzingen(source: string): { soort: 'b' | 't'; id: string }[] {
  const verwijzingen: { soort: 'b' | 't'; id: string }[] = [];
  const collect = (text: string, blocks: boolean) => {
    for (const token of md.parse(text, { campPage: true })) {
      if (token.type === 'inline' && token.children) {
        for (const [index, child] of token.children.entries()) {
          const match = /^\/(b|t)\/([a-f0-9]{7})$/.exec(String(child.attrGet('href') ?? ''));
          if (
            child.type === 'link_open' &&
            match &&
            token.children[index + 1]?.content.startsWith('@')
          )
            verwijzingen.push({ soort: match[1] as 'b' | 't', id: match[2]! });
        }
      }
      if (!blocks || token.type !== 'fence') continue;
      const naam = blokNaam(token.info);
      if (naam !== 'kanttekening' && naam !== 'details' && naam !== 'kolommen') continue;
      const gelezen = leesBlok(naam, token.content);
      if (!gelezen.ok) continue;
      const delen =
        naam === 'kolommen'
          ? (gelezen.input as z.output<typeof kolommen.schema>)
          : [gelezen.input as z.output<typeof details.schema>];
      for (const deel of delen) collect(deel.tekst, false);
    }
  };
  collect(source, true);
  return verwijzingen;
}

/** The mentions in the rendered document text, including Markdown in supported blocks. */
export function paginaVermeldingen(source: string) {
  const mentions: { id: number; naam: string }[] = [];
  const collect = (text: string, blocks: boolean) => {
    for (const token of md.parse(text, { campPage: true })) {
      if (token.type === 'inline' && token.children) {
        for (const [index] of token.children.entries()) {
          const mention = documentMention(token.children, index);
          if (mention) mentions.push(mention);
        }
      }
      if (!blocks || token.type !== 'fence') continue;
      const naam = blokNaam(token.info);
      if (naam !== 'kanttekening' && naam !== 'details' && naam !== 'kolommen') continue;
      const gelezen = leesBlok(naam, token.content);
      if (!gelezen.ok) continue;
      const delen =
        naam === 'kolommen'
          ? (gelezen.input as z.output<typeof kolommen.schema>)
          : [gelezen.input as z.output<typeof details.schema>];
      for (const deel of delen) collect(deel.tekst, false);
    }
  };
  collect(source, true);
  return mentions;
}

/** A page's Markdown, with its blocks rendered for this reader. */
export async function renderPage(
  source: string,
  lezer: Lezer,
  {
    veld = 'tekst',
    automatisch = true,
    zijkolom,
  }: {
    veld?: string;
    automatisch?: boolean;
    /** More for the sticky side column, asked after the blocks are rendered. */
    zijkolom?: () => Html;
  } = {},
) {
  const dicht: Dicht = { label: lezer.toon.kopij.tekst('referenceUnavailable') };
  const env = { campPage: true, dicht };
  const tokens = md.parse(source, env);
  const blocks = tokens.flatMap((token) => {
    const naam = token.type === 'fence' ? blokNaam(token.info) : undefined;
    return naam === undefined ? [] : [{ token, naam }];
  });
  const koppen: { id: string; tag: string; label: string; token: (typeof tokens)[number] }[] = [];
  const expliciet = blocks.some(
    ({ token, naam }) => naam === 'inhoudsopgave' && !token.content.trim(),
  );
  if (expliciet || automatisch) {
    for (const [i, token] of tokens.entries()) {
      if (token.type !== 'heading_open' || token.level !== 0 || !['h2', 'h3'].includes(token.tag))
        continue;
      const label = md.renderer.renderInlineAsText(tokens[i + 1]!.children ?? [], md.options, env);
      if (!label.trim()) continue;
      const id = `document-${veld}-kop-${koppen.length + 1}`;
      koppen.push({ id, tag: token.tag, label, token });
    }
  }
  const automatischTonen = automatisch && !expliciet && koppen.length >= 4;
  const tonen = expliciet || automatischTonen;
  if (tonen) {
    for (const { id, token } of koppen) {
      token.attrSet('id', id);
      token.attrSet('tabindex', '-1');
    }
  }
  const titel = lezer.toon.kopij.tekst('tableOfContents');
  const inhoudsopgave =
    tonen && koppen.length
      ? html`<nav class="document-inhoud" aria-label="${titel}">
          <p><strong>${titel}</strong></p>
          <ul role="list">
            ${koppen.map(({ id, tag, label }) => html`<li class="${tag}"><a href="#${id}">${label}</a></li>`)}
          </ul>
        </nav>`
      : html``;
  for (const { token, naam } of blocks) {
    token.meta = {
      samenHtml: await renderBlok(naam, token.content, lezer, {
        markdown: (deel) => renderDocumentMarkdown(deel, dicht),
        inhoudsopgave,
      }),
    };
  }
  const tekst = raw(md.renderer.render(tokens, md.options, env));
  return automatischTonen
    ? html`<div class="document-met-inhoud">
        <div class="document-zijkolom">${inhoudsopgave}${zijkolom?.() ?? ''}</div>
        <div class="document-tekst">${tekst}</div>
      </div>`
    : tekst;
}

const CITAATGRENS = '<!--samen:blok-->';

function citeerbaarBlok(naam: string, inhoud: string, dicht: Dicht): string {
  if (naam !== 'details' && naam !== 'kanttekening' && naam !== 'staven' && naam !== 'kolommen')
    return CITAATGRENS;
  const gelezen = leesBlok(naam, inhoud);
  if (!gelezen.ok) return CITAATGRENS;
  if (naam === 'kolommen') {
    const columns = gelezen.input as z.output<typeof kolommen.schema>;
    // Keep the text in the same contiguous order as a browser selection across the columns.
    return columns
      .map((col) => String(renderKolom(col, (deel) => renderDocumentMarkdown(deel, dicht))))
      .join('');
  }
  if (naam === 'staven') {
    const { titel, bijschrift, waarden } = gelezen.input as z.output<typeof staven.schema>;
    return [
      '',
      `<p>${escapeHtml(titel)}</p><p>${escapeHtml(bijschrift)}</p>`,
      ...waarden.map(([label]) => escapeHtml(label)),
      '',
    ].join(CITAATGRENS);
  }
  const { titel, tekst } = gelezen.input as z.output<typeof details.schema>;
  return `<p>${escapeHtml(titel)}</p>${renderDocumentMarkdown(tekst, dicht)}`;
}

/**
 * Text that can be quoted from Markdown and static document blocks. For a reader that is the
 * text as they get it: a placeholder ends a piece, like a block.
 */
export function quoteableMarkdown(source: string): string[] {
  const dicht: Dicht = { label: '', grens: true };
  const env = { campPage: true, dicht };
  const tokens = md.parse(source, env);
  for (const token of tokens) {
    const naam = token.type === 'fence' ? blokNaam(token.info) : undefined;
    if (naam !== undefined) token.meta = { samenHtml: citeerbaarBlok(naam, token.content, dicht) };
  }
  return md.renderer
    .render(tokens, md.options, env)
    .split(CITAATGRENS)
    .map((part) =>
      part
        .replace(
          /<\/?(?:address|blockquote|br|caption|dd|div|dl|dt|h[1-6]|hr|li|ol|p|pre|table|tbody|td|th|thead|tr|ul)\b[^>]*>/gi,
          ' ',
        )
        .replace(/<[^>]*>/g, '')
        .replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => md.utils.unescapeAll(entity)),
    );
}
