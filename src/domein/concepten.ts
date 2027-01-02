import { publiekSql, eisPaginaPubliek, eisTaakPubliek } from './publiek.ts';
import { herstelVerwijzingen } from './verwijzingen.ts';
// Concepten (SAM-53): a reaction an agent sets ready for the owner instead of placing it. A
// factual answer the agent places itself; everything else (a judgement, a promise, a date, a question back) waits here until the owner
// places, edits or deletes it.
//
// Invisible by construction. A concept lives in its own table (migration 025), and nothing that
// serves people, project tokens, mail, meldingen, unread counts or the inbox reads that table:
// only the owner token (v1.ts), the eigenaar in the app and the Dash grant of the eigenaar
// (access.ts) reach the functions below. Writing a concept leaves no event, so there is
// nothing in a log, a melding or a mail to leak either. Placing one runs the ordinary write
// (addComment, plaatsPaginaReactie, replyPassage) as whoever places it, so it gives exactly the
// melding a reaction gives, and deletes the concept in the same transaction. Deleting leaves
// nothing. A concept never expires: what is not placed or deleted stays on the list.

import { all, get, run, tx, type Db, type Row } from '../opslag/db.ts';
import { conflict, forbidden, invalid, notFound } from '../errors.ts';
import type { Ctx } from './events.ts';
import { paginaKwestie, taakKwestie } from './kwestie.ts';
import { replyPassage } from './passages.ts';
import type { Principal } from '../toegang/principal.ts';
import { begrensReactie, plaatsPaginaReactie } from './reacties.ts';
import { addComment } from './tasks.ts';
import { beurtVan, verlegt, type Beurt } from './aan-zet.ts';

/** Where a concept would go: under a task, under a page, or in a passage conversation. */
export type ConceptDoel =
  | { soort: 'taak'; taak: string }
  | { soort: 'pagina'; pagina: string }
  | { soort: 'passage'; pagina: string; gesprek: number };

export type ConceptView = {
  id: number;
  soort: ConceptDoel['soort'];
  taak: string | null;
  pagina: string | null;
  gesprek: number | null;
  project: string;
  kwestie: string | null;
  titel: string;
  auteur: string;
  tekst: string;
  /** Under a task: whether the comment asks something (SAM-141); null elsewhere. */
  beurt: Beurt | null;
  aangemaakt: string;
  gewijzigd: string;
  leeftijd_uren: number;
  url: string;
};

const SELECT = `SELECT c.*, COALESCE(t.project_id, b.project_id) AS project_id,
  p.slug AS project, COALESCE(t.titel, b.titel) AS titel
  FROM concepten c
  LEFT JOIN taken t ON t.id = c.taak_id
  LEFT JOIN paginas b ON b.id = c.pagina_id
  LEFT JOIN paginas parent ON parent.id = t.pagina_id
  JOIN projecten p ON p.id = COALESCE(t.project_id, b.project_id)`;

function view(db: Db, row: Row, publicUrl: string, now: string): ConceptView {
  const taak = (row.taak_id as string | null) ?? null;
  const pagina = (row.pagina_id as string | null) ?? null;
  const gesprek = row.gesprek_id == null ? null : Number(row.gesprek_id);
  const anker = `#concept-${row.id}`;
  return {
    id: Number(row.id),
    soort: taak ? 'taak' : gesprek !== null ? 'passage' : 'pagina',
    taak,
    pagina,
    gesprek,
    project: String(row.project),
    kwestie: taak ? taakKwestie(db, taak).kwestie : paginaKwestie(db, pagina!),
    titel: String(row.titel),
    auteur: String(row.auteur),
    tekst: String(row.tekst),
    beurt: taak ? beurtVan(row.verlegt_beurt) : null,
    aangemaakt: String(row.aangemaakt),
    gewijzigd: String(row.gewijzigd),
    leeftijd_uren: Math.max(
      0,
      Math.floor((Date.parse(now) - Date.parse(String(row.aangemaakt))) / 3_600_000),
    ),
    url: `${publicUrl}${taak ? `/t/${taak}` : `/b/${pagina}`}${anker}`,
  };
}

/** Every open concept, oldest first: the list Dash shows. */
export function listConcepten(
  db: Db,
  publicUrl: string,
  now: string,
  lezer?: number | null,
): ConceptView[] {
  return all(
    db,
    `${SELECT} ${lezer !== undefined ? `WHERE ${publiekSql('b', '?')} AND ${publiekSql('parent', '?')}` : ''} ORDER BY c.aangemaakt, c.id`,
    ...(lezer !== undefined ? [lezer, lezer] : []),
  ).map((r) => view(db, r, publicUrl, now));
}

/** The open concepts under one task or page (a page's include those in its passages). */
export function conceptenBij(
  db: Db,
  doel: 'taak' | 'pagina',
  id: string,
  publicUrl: string,
  now: string,
): ConceptView[] {
  return all(db, `${SELECT} WHERE c.${doel}_id = ? ORDER BY c.id`, id).map((r) =>
    view(db, r, publicUrl, now),
  );
}

function find(ctx: Ctx, id: number): Row {
  const db = ctx.db;
  const row = get(db, 'SELECT * FROM concepten WHERE id = ?', id);
  if (!row) throw notFound(`onbekend concept ${id}`);
  try {
    if (row.taak_id) eisTaakPubliek(db, String(row.taak_id), ctx.persoon ?? null);
    else eisPaginaPubliek(db, String(row.pagina_id), ctx.persoon ?? null);
  } catch {
    throw notFound(`onbekend concept ${id}`);
  }
  return row;
}

/** The same checks the ordinary write makes, so a concept that is made can also be placed. */
function checkDoel(db: Db, doel: ConceptDoel) {
  if (doel.soort === 'taak') {
    if (!get(db, 'SELECT 1 FROM taken WHERE id = ?', doel.taak))
      throw notFound(`onbekende taak ${doel.taak}`);
    return;
  }
  const page = get(db, 'SELECT status FROM paginas WHERE id = ?', doel.pagina);
  if (!page) throw notFound(`onbekende pagina ${doel.pagina}`);
  if (page.status === 'concept') throw forbidden('op een concept kun je niet reageren');
  if (doel.soort !== 'passage') return;
  const thread = get(
    db,
    'SELECT status FROM passagegesprekken WHERE pagina_id = ? AND id = ?',
    doel.pagina,
    doel.gesprek,
  );
  if (!thread) throw notFound(`onbekend passagegesprek ${doel.gesprek}`);
  if (thread.status === 'gearchiveerd')
    throw conflict('heropen het passagegesprek voordat je reageert');
}

/** Set a reaction ready as a concept; returns it. No event, melding or mail. */
export function maakConcept(
  ctx: Ctx,
  doel: ConceptDoel,
  tekst: string,
  publicUrl: string,
  beurt?: Beurt,
): ConceptView {
  return tx(ctx.db, () => {
    checkDoel(ctx.db, doel);
    const id = Number(
      run(
        ctx.db,
        `INSERT INTO concepten (taak_id, pagina_id, gesprek_id, auteur, oorsprong, tekst, verlegt_beurt,
           aangemaakt, gewijzigd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        doel.soort === 'taak' ? doel.taak : null,
        doel.soort === 'taak' ? null : doel.pagina,
        doel.soort === 'passage' ? doel.gesprek : null,
        ctx.actor,
        ctx.oorsprong ?? null,
        tekst,
        verlegt(beurt),
        ctx.now,
        ctx.now,
      ).lastInsertRowid,
    );
    return view(ctx.db, get(ctx.db, `${SELECT} WHERE c.id = ?`, id)!, publicUrl, ctx.now);
  });
}

/** The choice for a comment under a task: a new one, or the one the concept was written with. */
function beurtBij(row: Row, beurt: Beurt | undefined): Beurt {
  if (beurt && !row.taak_id) throw invalid('beurt hoort alleen bij een reactie op een taak');
  return beurt ?? beurtVan(row.verlegt_beurt);
}

/** Change the text of a concept, or what it does to the turn; still nobody else sees it. */
export function wijzigConcept(
  ctx: Ctx,
  id: number,
  tekst: string,
  publicUrl: string,
  beurt?: Beurt,
) {
  return tx(ctx.db, () => {
    const row = find(ctx, id);
    const oud = String(row.tekst);
    run(
      ctx.db,
      'UPDATE concepten SET tekst = ?, verlegt_beurt = ?, gewijzigd = ? WHERE id = ?',
      begrensReactie(herstelVerwijzingen(tekst, oud, ctx.zicht), oud),
      verlegt(beurtBij(row, beurt)),
      ctx.now,
      id,
    );
    return view(ctx.db, get(ctx.db, `${SELECT} WHERE c.id = ?`, id)!, publicUrl, ctx.now);
  });
}

/**
 * Place a concept as an ordinary reaction by whoever places it (`ctx.actor`), with `tekst` if
 * given (an edit made just before placing), and delete the concept. Returns where it went.
 */
export function plaatsConcept(
  ctx: Ctx,
  principal: Principal,
  id: number,
  tekst?: string,
  keuze?: Beurt,
) {
  return tx(ctx.db, () => {
    const row = find(ctx, id);
    const oud = String(row.tekst);
    const text = begrensReactie(herstelVerwijzingen(tekst ?? oud, oud, ctx.zicht), oud);
    const beurt = beurtBij(row, keuze);
    const taak = row.taak_id as string | null;
    const pagina = row.pagina_id as string | null;
    let reactie: number | null = null;
    if (taak) reactie = addComment(ctx, taak, text, undefined, beurt);
    else if (row.gesprek_id != null)
      replyPassage(ctx, pagina!, Number(row.gesprek_id), principal, { tekst: text });
    else plaatsPaginaReactie(ctx, pagina!, text);
    run(ctx.db, 'DELETE FROM concepten WHERE id = ?', id);
    return {
      ok: true,
      taak,
      pagina,
      gesprek: row.gesprek_id == null ? null : Number(row.gesprek_id),
      ...(reactie !== null && { reactie }),
    };
  });
}

/** Delete a concept. It was never seen, so nothing remains. */
export function verwijderConcept(ctx: Ctx, id: number) {
  return tx(ctx.db, () => {
    find(ctx, id);
    run(ctx.db, 'DELETE FROM concepten WHERE id = ?', id);
    return { ok: true };
  });
}
