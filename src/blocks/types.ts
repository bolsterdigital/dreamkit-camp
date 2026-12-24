// What a block is (SAM-7 deel B, CLAUDE.md frozen decision 9). A block is data in a page:
// a fenced code block whose info string is `samen:<naam>`, with its content as `key: value`
// lines. A schema says what content is valid; a render function makes HTML of it for one
// reader. Nothing in a page is ever executed: a block is only ever rendered by code here.
//
// Changing this register or a render function asks for an independent review.

import type { z } from 'zod';
import type { HtmlEscapedString } from 'hono/utils/html';
import type { kopijVoor } from '../taal/kopij.ts';
import type { Bijlage } from '../opslag/bijlagen.ts';
import type { Db } from '../opslag/db.ts';

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** A task as the reader may see it (the access layer's view: of others only id and name). */
export type TaakView = {
  id: string;
  project: string;
  titel: string;
  status: string;
  deadline: string | null;
  toegewezen_aan: { id: number; naam: string } | null;
};

/**
 * The one who reads the page, and what they may see. Every lookup goes through the access
 * layer as this reader, so a block shows nothing the API would not show them.
 */
export type Lezer = {
  /**
   * A task of the page's project as this reader may see it. `null` for a task of another
   * project, a task under a concept (for a deelnemer) and an id that does not exist: all the
   * same, so a block is no existence oracle.
   */
  taak(id: string): Promise<TaakView | null>;
  /** Attachment metadata from the authorized page read; absent on a new-page preview. */
  bijlagen?: { pagina: string; bestanden: readonly Bijlage[]; prive?: boolean; werk?: boolean };
  /** The tasks under the page being read (closed ones too), as this reader sees them. */
  takenVanPagina: readonly TaakView[];
  /** Task ids already rendered, shared by the page text and its "klaar als". */
  getoondeTaken: Set<string>;
  /** How the pages write a status and a deadline, so a block looks like the rest. */
  toon: {
    status(status: string): string;
    deadline(t: TaakView): Html | string;
    kopij: ReturnType<typeof kopijVoor>;
  };
};

/**
 * What a block may check when a page is saved: the project the page belongs to, and whether
 * the one saving sees what is in concept (a deelnemer does not: for him a task under a
 * concept is as unknown as one that does not exist).
 */
export type Opslag = { db: Db; projectId: number; pagina?: string; zonderConcept?: boolean };

export type DocumentWeergave = {
  markdown: (source: string) => Html;
  inhoudsopgave: Html;
};

export type Blok<S extends z.ZodType = z.ZodType> = {
  /** The content, as an object of the `key: value` lines. */
  schema: S;
  /** The key a content of one bare line (no `key:`) stands for, e.g. `id` for `samen:taak`. */
  kaal?: string;
  /** Read the Markdown body after the blank line as the field `tekst`. */
  markdown?: true;
  /** Give a block with its own structural delimiters the full fence body. */
  bron?: true;
  /**
   * At save: a reason to refuse this content, or null. For what only the database knows,
   * such as whether a task is in this project; the answer must not tell more than "unknown".
   */
  controleer?: (input: z.output<S>, opslag: Opslag) => string | null;
  render: (input: z.output<S>, lezer: Lezer, document: DocumentWeergave) => Html;
};
