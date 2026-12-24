// The register of blocks (SAM-7 deel B, CLAUDE.md frozen decision 9): the fixed list of what
// a page may contain besides Markdown. A name that is not here is not a block: the page shows
// it as a visible code block with a line above it, never leaves it out and never runs it. The
// same goes for content its schema refuses. A new block type is a PR; this file and every
// render function ask for an independent review.
//
// A block in a page is a fenced code block with info string `samen:<naam>`, and as content
// either one bare value (for a block with `kaal`) or `key: value` lines. A Markdown
// body, when enabled for the block, starts after a blank line.
//
//   ```samen:taak            ```samen:takenlijst
//   abc1234                  status: open
//   ```                      ```

import { html } from 'hono/html';
import type { z } from 'zod';
import { kopijVoor } from '../taal/kopij.ts';
import { afbeelding } from './afbeelding.ts';
import { details, inhoudsopgave, kanttekening, staven } from './document.ts';
import { kolommen } from './rich-document.ts';
import { taak } from './taak.ts';
import { takenlijst } from './takenlijst.ts';
import { video } from './video.ts';
import type { Blok, DocumentWeergave, Lezer, Opslag } from './types.ts';

export type { Lezer, Opslag, TaakView } from './types.ts';

export const BLOKKEN: Readonly<Record<string, Blok>> = Object.freeze({
  afbeelding: afbeelding as unknown as Blok,
  details: details as unknown as Blok,
  inhoudsopgave: inhoudsopgave as unknown as Blok,
  kanttekening: kanttekening as unknown as Blok,
  kolommen: kolommen as unknown as Blok,
  staven: staven as unknown as Blok,
  taak: taak as unknown as Blok,
  takenlijst: takenlijst as unknown as Blok,
  video: video as unknown as Blok,
});

const PREFIX = 'samen:';

/** The block name in a fence's info string (`samen:taak` → `taak`); undefined for any other fence. */
export function blokNaam(info: string): string | undefined {
  const first = info.trim().split(/\s+/)[0] ?? '';
  return first.startsWith(PREFIX) ? first.slice(PREFIX.length) : undefined;
}

type Gelezen = { ok: true; blok: Blok; input: unknown } | { ok: false; reden: string };

/** zod's first complaint as a short line, like the API's refusals. */
function zodRegel(err: z.ZodError, kopij: ReturnType<typeof kopijVoor>): string {
  const issue = err.issues[0];
  if (!issue) return kopij.tekst('blockInvalid');
  const waar = issue.path.join('.');
  if (issue.code === 'unrecognized_keys')
    return kopij.tekst('blockUnknownField', issue.keys.join(', '));
  const velden = { id: 'blockTaskId', persoon: 'blockPersonId', status: 'blockStatus' } as const;
  const sleutel =
    waar === 'id' || waar === 'persoon' || waar === 'status' ? velden[waar] : 'blockInvalid';
  const wat = kopij.taal === 'nl' ? issue.message : kopij.tekst(sleutel);
  return waar ? `${waar}: ${wat}` : wat;
}

/** A block's name and content as a register entry and its parsed input, or why not. */
export function leesBlok(naam: string, inhoud: string, kopij = kopijVoor('nl')): Gelezen {
  // Own keys only: `constructor` or `__proto__` is no block.
  if (!Object.hasOwn(BLOKKEN, naam)) return { ok: false, reden: kopij.tekst('unknownBlock') };
  const blok = BLOKKEN[naam]!;
  if (blok.bron) return parseBlok(blok.schema.safeParse(inhoud), blok, kopij);
  const scheiding = blok.markdown ? /\n[^\S\n]*\n/.exec(inhoud) : null;
  const kop = scheiding ? inhoud.slice(0, scheiding.index) : inhoud;
  const regels = kop
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean);
  // A Map, then an object with own keys: a line `__proto__: x` becomes a key like any other,
  // which the schema refuses as unknown, instead of a prototype that is silently ignored.
  const velden = new Map<string, string>();
  const kv = /^([a-z_]+):\s*(.*)$/;
  if (blok.kaal && regels.length === 1 && !kv.test(regels[0]!)) velden.set(blok.kaal, regels[0]!);
  else
    for (const regel of regels) {
      const m = regel.match(kv);
      if (!m) return { ok: false, reden: kopij.tekst('blockKeyValue') };
      if (velden.has(m[1]!)) return { ok: false, reden: kopij.tekst('blockDuplicate', m[1]!) };
      velden.set(m[1]!, m[2]!);
    }
  if (blok.markdown) {
    if (velden.has('tekst')) return { ok: false, reden: kopij.tekst('blockUnknownField', 'tekst') };
    velden.set('tekst', scheiding ? inhoud.slice(scheiding.index + scheiding[0].length) : '');
  }
  return parseBlok(blok.schema.safeParse(Object.fromEntries(velden)), blok, kopij);
}

function parseBlok(
  parsed: z.ZodSafeParseResult<unknown>,
  blok: Blok,
  kopij: ReturnType<typeof kopijVoor>,
): Gelezen {
  return parsed.success
    ? { ok: true, blok, input: parsed.data }
    : { ok: false, reden: zodRegel(parsed.error, kopij) };
}

/** One block as HTML for this reader. */
export async function renderBlok(
  naam: string,
  inhoud: string,
  lezer: Lezer,
  document: DocumentWeergave,
): Promise<string> {
  const kopij = lezer.toon.kopij;
  const gelezen = leesBlok(naam, inhoud, kopij);
  if (!gelezen.ok)
    return String(
      await html`<div class="blok blok-onbekend">
        <p class="meta">${kopij.html('unknownBlockExplanation', PREFIX + naam, gelezen.reden)}</p>
        <pre><code>${inhoud}</code></pre>
      </div>`,
    );
  return String(await gelezen.blok.render(gelezen.input, lezer, document));
}

/** At save: why this block may not be in a page of this project, or null. */
export function controleerBlok(naam: string, inhoud: string, opslag: Opslag): string | null {
  const gelezen = leesBlok(naam, inhoud);
  if (!gelezen.ok) return `${PREFIX}${naam}: ${gelezen.reden}`;
  const reden = gelezen.blok.controleer?.(gelezen.input, opslag) ?? null;
  return reden && `${PREFIX}${naam}: ${reden}`;
}
