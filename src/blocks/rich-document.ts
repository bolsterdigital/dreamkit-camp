import { html } from 'hono/html';
import type { MarkdownIt } from 'markdown-it';
import { z } from 'zod';
import type { Blok, Html } from './types.ts';

// rich-document/1, pinned in docs/reference/rijke-opmaak.md.
const meaning = z.enum(['positive', 'negative', 'unknown']);
const plain = z
  .string()
  .refine((value) => !/[\x00-\x1f\x7f\u2028\u2029]/u.test(value), 'Gebruik één regel tekst.')
  .trim()
  .min(1, 'Voeg tekst toe.')
  .max(200, 'Gebruik hoogstens 200 tekens.');
const inlineStatus = /\{:status ([a-z]+) ([^{}\r\n]*)\}/y;
const statusIcoon = html`<span class="status-icoon" aria-hidden="true"></span>`;

export function registerStatusLabels(md: MarkdownIt) {
  // Set the inline context per token. Fences, headings and code retain their ordinary form.
  md.core.ruler.at('inline', (state) => {
    for (const [i, token] of state.tokens.entries()) {
      if (token.type !== 'inline') continue;
      // A reading for the mask looks for links and images only, and both start with a bracket.
      if (state.env.alleenVerwijzingen && !token.content.includes('[')) continue;
      const parent = state.tokens[i - 1]?.type;
      const status = state.env.campPage && (parent === 'paragraph_open' || parent === 'td_open');
      token.children ??= [];
      state.md.inline.parse(token.content, state.md, { ...state.env, status }, token.children);
    }
  });
  md.inline.ruler.before('link', 'camp_status', (state, silent) => {
    // Let Markdown find link label boundaries and parse their contents.
    if (silent || state.linkLevel || !state.env.status || state.src[state.pos] !== '{')
      return false;
    inlineStatus.lastIndex = state.pos;
    const match = inlineStatus.exec(state.src);
    if (!match || inlineStatus.lastIndex > state.posMax) return false;
    const kind = meaning.safeParse(match[1]);
    const label = plain.safeParse(md.utils.unescapeAll(match[2]!));
    if (!kind.success || !label.success) return false;
    const token = state.push('camp_status', '', 0);
    token.content = label.data;
    token.info = kind.data;
    state.pos = inlineStatus.lastIndex;
    return true;
  });
  md.renderer.rules.camp_status = (tokens, i) => {
    const { content, info } = tokens[i]!;
    return String(
      html`<span class="document-status status-${info}">${statusIcoon}${content}</span>`,
    );
  };
}

const column = z.object({
  titel: plain,
  tekst: z.string().refine((value) => value.trim().length > 0, 'Voeg Markdown-tekst toe.'),
  /** Where `tekst` starts in the block's content. */
  van: z.number(),
});

const columnSource = z
  .string()
  .transform((source) => {
    const markers = [...source.matchAll(/(?:^|\n)titel:[ \t]*([^\n]*)/g)];
    if (source.slice(0, markers[0]?.index).trim()) return [];
    return markers.map((match, i) => ({
      titel: match[1],
      tekst: source.slice(match.index + match[0].length, markers[i + 1]?.index),
      van: match.index + match[0].length,
    }));
  })
  .pipe(
    z
      .array(column)
      .min(2, 'Voeg minstens twee tekstkolommen toe.')
      .max(4, 'Gebruik hoogstens vier tekstkolommen.'),
  );

export const kolommen: Blok<typeof columnSource> = {
  schema: columnSource,
  bron: true,
  render: (columns, _lezer, { markdown }) =>
    html`<div class="document-kolommen">
      <div class="document-kolommen-rij kolommen-${columns.length}">
        ${columns.map((column) => html`<div>${renderKolom(column, markdown)}</div>`)}
      </div>
    </div>`,
};

export function renderKolom(
  { titel, tekst }: z.output<typeof column>,
  markdown: (source: string) => Html,
) {
  return html`<p><strong>${titel}</strong></p>
    ${markdown(tekst)}`;
}
