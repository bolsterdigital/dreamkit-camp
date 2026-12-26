import { zietPaginaPubliek, zietTaakPubliek } from './publiek.ts';
// Vermeldingen in a reaction under a task (SAM-58) or under a page (SAM-66): `@` and a name, as
// in a passage conversation (SAM-38, passages.ts). Who is mentioned is stored per reaction
// (migration 026); the text keeps the name as typed. Tasks and pages follow one set of rules,
// so `doel` is the only difference ('taken' or 'paginas', as in reacties.ts).
//
// Who can be mentioned is who sees the task or page, as the access layer weighs it: the owner
// (beheerder everywhere, SAM-18) and the members of its project. Narrower than eligiblePeople
// for passages, which also offers colleagues of the same organisation outside the project: a
// mention in a reaction is news (meldingen.ts), and news only goes to whom sees the target.
//
// Under a page in concept nobody can be mentioned (SAM-59). Only its beheerders see the task
// there, but news from a concept reaches nobody (`ziet` in meldingen.ts) and nothing is delivered
// once the page is published, so a mention would be a promise that never arrives. The search
// offers no names and writing one is refused (422) until the page is published. A page in concept
// takes no reactions at all (reacties.ts), so there the reaction itself is refused first.
//
// A mentioned person follows the task or page from then on, like everyone who commented on it
// (meldingen.ts, taskFollowReasons and pageFollowers): this reaction and later ones reach them
// in the inbox, and the mention itself in the next message (mail/bericht.ts). A withdrawn
// reaction mentions nobody any more. A concept (SAM-53) mentions nobody: placing one writes a reaction
// without vermeldingen.

import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { invalid, notFound } from '../errors.ts';
import type { Doel } from './reacties.ts';

export type Vermelding = { id: number; naam: string };

/** How many names one search gives; the same as for passages. */
const ZOEK_MAX = 20;

/** Refusal for a mention under a page in concept: nothing would arrive (SAM-59). */
const NA_PUBLICEREN = 'vermelden kan zodra de pagina gepubliceerd is';

/** The column of `reacties` that points at the target. */
const KOLOM = { taken: 'taak_id', paginas: 'pagina_id' } as const;

/** The target's project, and whether it is (or sits under) a page in concept. */
function plek(db: Db, doel: Doel, id: string): { project: number; concept: boolean } {
  const row =
    doel === 'taken'
      ? get(
          db,
          `SELECT t.project_id, b.status AS pagina_status FROM taken t
           LEFT JOIN paginas b ON b.id = t.pagina_id WHERE t.id = ?`,
          id,
        )
      : get(db, 'SELECT project_id, status AS pagina_status FROM paginas WHERE id = ?', id);
  if (!row) throw notFound(`onbekende ${doel === 'taken' ? 'taak' : 'pagina'} ${id}`);
  return { project: Number(row.project_id), concept: row.pagina_status === 'concept' };
}

/** Everyone who sees this task or page now, by name; under a concept only its beheerders. */
function zien(db: Db, doel: Doel, id: string): Vermelding[] {
  const { project, concept } = plek(db, doel, id);
  return all(
    db,
    `SELECT p.id, p.naam FROM personen p
     WHERE p.eigenaar = 1 OR EXISTS (
       SELECT 1 FROM lidmaatschappen l WHERE l.persoon_id = p.id AND l.project_id = ?
       ${concept ? "AND l.rol = 'beheerder'" : ''}
     )
     ORDER BY p.naam COLLATE NOCASE, p.id`,
    project,
  )
    .filter((r) =>
      doel === 'taken'
        ? zietTaakPubliek(db, id, Number(r.id))
        : zietPaginaPubliek(db, id, Number(r.id)),
    )
    .map((r) => ({ id: Number(r.id), naam: String(r.naam) }));
}

/**
 * Names to mention under this task or page, matching `q`; with `ids` only those of them. Called
 * after the access layer has checked that the principal sees the target.
 */
export function searchMentions(db: Db, doel: Doel, id: string, q: string, ids?: number[]) {
  if (plek(db, doel, id).concept) return [];
  const query = q.trim().toLowerCase();
  const matches = zien(db, doel, id).filter(({ naam }) => naam.toLowerCase().includes(query));
  if (ids === undefined) return matches.slice(0, ZOEK_MAX);
  const chosen = new Set(ids);
  return matches.filter(({ id }) => chosen.has(id));
}

/**
 * The chosen people once each, or 422 when one of them does not see the task or page, or it is
 * (or sits under) a page in concept.
 */
export function checkMentions(
  db: Db,
  doel: Doel,
  id: string,
  ids: readonly number[] = [],
): number[] {
  const unique = [...new Set(ids)];
  if (!unique.length) return unique;
  if (plek(db, doel, id).concept) throw invalid(NA_PUBLICEREN, 'vermeldingen');
  const eligible = new Set(zien(db, doel, id).map(({ id }) => id));
  if (unique.some((id) => !eligible.has(id)))
    throw invalid('een vermelding is niet beschikbaar', 'vermeldingen');
  return unique;
}

/** Store the mentions of a new reaction; `ids` come from checkMentions. */
export function saveMentions(db: Db, reactie: number, ids: readonly number[]) {
  for (const persoon of ids)
    run(
      db,
      'INSERT INTO reactievermeldingen (reactie_id, persoon_id) VALUES (?, ?)',
      reactie,
      persoon,
    );
}

/**
 * The reactions under a task or page, each with who it mentions: only who still sees the
 * target, and nobody for a withdrawn reaction.
 */
export function withMentions<R extends Row>(
  db: Db,
  doel: Doel,
  id: string,
  reacties: R[],
): (R & { vermeldingen: Vermelding[] })[] {
  const records = all(
    db,
    `SELECT v.reactie_id, v.persoon_id FROM reactievermeldingen v
     JOIN reacties r ON r.id = v.reactie_id
     WHERE r.${KOLOM[doel]} = ? AND r.ingetrokken IS NULL ORDER BY v.reactie_id, v.persoon_id`,
    id,
  );
  const byReactie = new Map<number, Vermelding[]>();
  if (records.length) {
    const eligible = new Map(zien(db, doel, id).map((p) => [p.id, p]));
    for (const { reactie_id, persoon_id } of records) {
      const person = eligible.get(Number(persoon_id));
      if (!person) continue;
      const people = byReactie.get(Number(reactie_id)) ?? [];
      people.push(person);
      byReactie.set(Number(reactie_id), people);
    }
  }
  return reacties.map((r) => ({ ...r, vermeldingen: byReactie.get(Number(r.id)) ?? [] }));
}

/**
 * Who this reaction under a task or page mentions: only who still sees the target, and nobody
 * once the reaction is withdrawn. For the owner's channel (meldingen.ts, listMeldingen).
 */
export function mentionedIn(db: Db, doel: Doel, id: string, reactie: number): Vermelding[] {
  const ids = new Set(
    all(
      db,
      `SELECT v.persoon_id FROM reactievermeldingen v JOIN reacties r ON r.id = v.reactie_id
       WHERE v.reactie_id = ? AND r.${KOLOM[doel]} = ? AND r.ingetrokken IS NULL`,
      reactie,
      id,
    ).map((r) => Number(r.persoon_id)),
  );
  return ids.size ? zien(db, doel, id).filter(({ id }) => ids.has(id)) : [];
}

/**
 * Who a standing reaction under this task or page mentions, each with the last such reaction:
 * a reason to follow it (meldingen.ts).
 */
export function mentionedUnder(db: Db, doel: Doel, id: string): Map<number, number> {
  return new Map(
    all(
      db,
      `SELECT v.persoon_id, max(r.id) AS reactie FROM reactievermeldingen v
       JOIN reacties r ON r.id = v.reactie_id
       WHERE r.${KOLOM[doel]} = ? AND r.ingetrokken IS NULL GROUP BY v.persoon_id`,
      id,
    ).map((r) => [Number(r.persoon_id), Number(r.reactie)]),
  );
}

/** Whether this reaction mentions this person. */
export const mentions = (db: Db, reactie: number, persoon: number): boolean =>
  !!get(
    db,
    'SELECT 1 FROM reactievermeldingen WHERE reactie_id = ? AND persoon_id = ?',
    reactie,
    persoon,
  );
