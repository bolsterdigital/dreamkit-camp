// Request bodies and the small validators every route shares.

import type { Context } from 'hono';
import { z } from 'zod';
import { invalid } from '../errors.ts';
import { heeftPlaatshouder } from '../blocks/verwijzing.ts';

const isIsoDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export const IsoDate = z.string().refine(isIsoDate, { message: 'datum moet YYYY-MM-DD zijn' });
/** The most a text field holds; the app's text areas carry it as `maxlength`. */
export const TEXT_MAX = 100_000;
export const normaliseerRegeleinden = (s: string) => s.replace(/\r\n?/g, '\n');
/**
 * A text field. Line breaks become `\n` before anything else (SAM-15): a browser posts a
 * text area with `\r\n`, and a page saved unchanged from the app must compare equal to what
 * the CLI wrote. The limit counts after that, as a text area's `maxlength` does.
 */
export const Text = z
  .string()
  .overwrite(normaliseerRegeleinden)
  .max(TEXT_MAX, 'is te lang: hooguit 100.000 tekens');
/** The most a comment holds (SAM-155): four of 100,000 used up the reading budget of an answer. */
export const REACTIE_MAX = 10_000;
export const REACTIE_TE_LANG = 'is te lang: hooguit 10.000 tekens';
/**
 * A new comment, or a note that becomes one. An edit takes `Text`: the limit counts what is
 * stored, so `begrensReactie` (reacties.ts) checks it once the hidden references are back.
 */
export const ReactieTekst = z
  .string()
  .overwrite(normaliseerRegeleinden)
  .trim()
  .max(REACTIE_MAX, REACTIE_TE_LANG);
/** The most a task's question of one line holds (SAM-141). */
export const VRAAG_MAX = 140;
export const VRAAG_TE_LANG = `is te lang: hooguit ${VRAAG_MAX} tekens`;
/**
 * The most an edited question may hold as sent (SAM-147). Its writer has a placeholder for each
 * reference they may not open, up to three times as long as the reference itself; the limit
 * above counts once the references are back (tasks.ts).
 */
export const VRAAG_INVOER_MAX = 3 * VRAAG_MAX;
/** The `maxlength` of a field for a stored text of at most `max`: that room only if it needs it. */
export const invoerMax = (tekst: string, max: number) => (heeftPlaatshouder(tekst) ? 3 * max : max);
export const Title = z.string().trim().min(1, 'mag niet leeg zijn').max(500);

// External links are stored, never fetched. Reject credentials and parser repairs.
export const WebUrl = z
  .string()
  .max(2048)
  .refine(
    (value) => {
      if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\\u0000-\u001f\u007f]/u.test(value))
        return false;
      try {
        const url = new URL(value);
        return !!url.hostname && !url.username && !url.password;
      } catch {
        return false;
      }
    },
    { message: 'geef een absolute http/https-URL zonder inloggegevens of witruimte' },
  );

/** A person by id or by mail address, as the CLI lets you name them. */
export const PersonRef = z.union([z.number().int().positive(), z.string().trim().min(1).max(320)]);

/** A note on a status change; blank is no note. */
export const NoteBody = z.object({ tekst: ReactieTekst.optional() }).strict();
export const KlaarMeldenBody = NoteBody.extend({ aanleverlink: WebUrl.optional() });
export const blank = (s: string | undefined) => (s?.trim() ? s.trim() : undefined);

/** The raw JSON body; an empty body is `{}`. */
export async function rawBody(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw invalid('body is geen geldige JSON');
  }
}

export async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  return schema.parse(await rawBody(c));
}
