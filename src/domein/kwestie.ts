// Kwestie-sleutels (SAM-52): the key of the repo
// item a task or page mirrors, such as VBM-132. The repo item is the source; Camp only carries
// the key, so a reaction, a klaarmelding or a reopening on it can find its way back.
//
// The key is internal. Only the owner token reads and writes it (v1.ts adds it to what it
// gives out); the shared views in tasks.ts and paginas.ts never select the column, so the
// access layer has nothing to leak. One exception reads it there: the eigenaar's own Dash
// grant gets `kwestie` on a task (SAM-56, `dashKwestie` in access.ts). Setting or clearing it
// is its own event (`taak.kwestie`, `pagina.kwestie`), not a `taak.gewijzigd`: it does not bump
// the revision or `gewijzigd`, so nobody else sees a change or a conflict they cannot explain,
// and access.ts drops these events from every log it hands out.

import { z } from 'zod';
import { get, run, type Db } from '../opslag/db.ts';
import { logEvent, type Ctx } from './events.ts';
import { notFound } from '../errors.ts';

/** `<HANDLE>-<item>`: 2-4 capitals, then the number as the repo knows it. */
export const KWESTIE = /^[A-Z]{2,4}-[A-Z]?\d+[a-z]?$/;
export const Kwestie = z.string().regex(KWESTIE, 'kwestie is een sleutel zoals VBM-132');

export type KwestieDoel = 'taak' | 'pagina';

const TABEL = { taak: 'taken', pagina: 'paginas' } as const;

/**
 * The key a task answers to: its own, else that of the page it hangs under. Where it came
 * from, so the owner can tell an inherited key from one set on the task.
 */
export function taakKwestie(
  db: Db,
  taak: string,
): { kwestie: string | null; kwestie_bron: KwestieDoel | null } {
  const row = get(
    db,
    `SELECT t.kwestie AS eigen, b.kwestie AS pagina FROM taken t
     LEFT JOIN paginas b ON b.id = t.pagina_id WHERE t.id = ?`,
    taak,
  );
  if (row?.eigen != null) return { kwestie: String(row.eigen), kwestie_bron: 'taak' };
  if (row?.pagina != null) return { kwestie: String(row.pagina), kwestie_bron: 'pagina' };
  return { kwestie: null, kwestie_bron: null };
}

export function paginaKwestie(db: Db, pagina: string): string | null {
  const row = get(db, 'SELECT kwestie FROM paginas WHERE id = ?', pagina);
  return row?.kwestie == null ? null : String(row.kwestie);
}

/** The key an event is about: the task's (own or inherited), else the page's. */
export function kwestieVan(db: Db, e: { taak_id: string | null; pagina_id: string | null }) {
  if (e.taak_id !== null) return taakKwestie(db, e.taak_id).kwestie;
  if (e.pagina_id !== null) return paginaKwestie(db, e.pagina_id);
  return null;
}

/** Set or clear the key; one event when it changes, nothing when it does not. */
export function zetKwestie(ctx: Ctx, doel: KwestieDoel, id: string, kwestie: string | null) {
  const row = get(
    ctx.db,
    `SELECT kwestie, project_id${doel === 'taak' ? ', pagina_id' : ''} FROM ${TABEL[doel]} WHERE id = ?`,
    id,
  );
  if (!row) throw notFound(`onbekende ${doel} ${id}`);
  const van = row.kwestie == null ? null : String(row.kwestie);
  if (van === kwestie) return;
  run(ctx.db, `UPDATE ${TABEL[doel]} SET kwestie = ? WHERE id = ?`, kwestie, id);
  logEvent(
    ctx,
    `${doel}.kwestie`,
    {
      project_id: Number(row.project_id),
      pagina_id: doel === 'pagina' ? id : ((row.pagina_id as string | null) ?? null),
      taak_id: doel === 'taak' ? id : null,
    },
    { van, naar: kwestie },
  );
}

/** A task as the owner token gives it: with the key it answers to. */
export const metTaakKwestie = <T extends object>(db: Db, taak: T) => ({
  ...taak,
  ...taakKwestie(db, String((taak as { id?: unknown }).id)),
});

/** A page (and the tasks in it) as the owner token gives it. */
export function metPaginaKwestie<T extends object>(db: Db, pagina: T) {
  const { id, taken } = pagina as { id?: unknown; taken?: unknown };
  return {
    ...pagina,
    kwestie: paginaKwestie(db, String(id)),
    ...(Array.isArray(taken) && { taken: taken.map((t: object) => metTaakKwestie(db, t)) }),
  };
}

/** Events about the key: for the owner token only (access.ts drops them). */
export const isKwestieGebeurtenis = (soort: unknown) =>
  soort === 'taak.kwestie' || soort === 'pagina.kwestie';
