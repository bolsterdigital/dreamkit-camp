// Whose turn a task is (SAM-141): the one derivation that the start page, the API and the mailer
// share. A list shows what is asked of someone now, so an answered task leaves it.
//
//   - Reported done, or with an open request for more time: the maker.
//   - Closed, or without an assignee: nobody.
//   - Otherwise the newest standing comment that moves the turn decides, counted from the
//     assignment. From the assignee: the maker. From the maker, a beheerder, the eigenaar or an
//     agent: the assignee. Without one: the assignee. Another member of the project moves nothing.
//   - An agent speaks for the eigenaar. On a task a person gave to the eigenaar its comment is
//     therefore the answer of the assignee: the maker (SAM-145).
//   - Reopening a task and settling a request for more time give it back to the assignee, so only
//     comments after that count.
//   - A task someone made for themselves stays with them.
//
// Actors are compared as the log and `auteur` have them. An agent is the eigenaar elsewhere
// (makerOf in meldingen.ts), not here: a task an agent gave to Jaap is with the agent once Jaap
// has answered. On such a task any agent asks Jaap something, also another one than the maker:
// taken as his answer, the question would leave his list for an agent that reads no list.

import { get, run } from '../opslag/db.ts';
import type { Ctx } from './events.ts';

/** What a comment does to the turn: it asks (or answers) something, or it only reports. */
export const BEURTEN = ['vraagt', 'meldt'] as const;
export type Beurt = (typeof BEURTEN)[number];

export const verlegt = (beurt: Beurt | undefined) => Number(beurt !== 'meldt');
export const beurtVan = (verlegtBeurt: unknown): Beurt =>
  Number(verlegtBeurt) === 0 ? 'meldt' : 'vraagt';

export type AanZet = 'toegewezene' | 'maker' | null;

const TOEGEWEZENE = `'persoon:' || t.toegewezen_aan`;
export const MAKER = `(SELECT m.actor FROM gebeurtenissen m
  WHERE m.taak_id = t.id AND m.soort = 'taak.aangemaakt' ORDER BY m.id LIMIT 1)`;
const TERUG = `(SELECT max(h.tijd) FROM gebeurtenissen h WHERE h.taak_id = t.id
  AND h.soort IN ('taak.heropend', 'taak.uitstel_overgenomen', 'taak.uitstel_vervallen'))`;
const UITSTEL = `(SELECT max(h.tijd) FROM taakuitstel u JOIN gebeurtenissen h ON h.id = u.gebeurtenis_id
  WHERE u.taak_id = t.id)`;

/** Whether comment `r` speaks for the assignee: their own, or an agent's for the eigenaar. */
const NAMENS_TOEGEWEZENE = `(r.auteur = ${TOEGEWEZENE}
  OR (r.auteur LIKE 'agent:%' AND ${MAKER} LIKE 'persoon:%'
    AND t.toegewezen_aan IN (SELECT o.id FROM personen o WHERE o.eigenaar = 1)))`;

/** What the comment that decides says, for task `t`; null without one. */
const beslissend = (wat: string) => `(SELECT ${wat} FROM reacties r
  WHERE r.taak_id = t.id AND r.ingetrokken IS NULL AND r.verlegt_beurt = 1
    AND r.aangemaakt >= coalesce(t.toegewezen_op, '') AND r.aangemaakt > coalesce(${TERUG}, '')
    AND (r.auteur IN (${TOEGEWEZENE}, ${MAKER}, 'eigenaar') OR r.auteur LIKE 'agent:%'
      OR r.auteur IN (SELECT 'persoon:' || o.id FROM personen o WHERE o.eigenaar = 1)
      OR r.auteur IN (SELECT 'persoon:' || l.persoon_id FROM lidmaatschappen l
                      WHERE l.project_id = t.project_id AND l.rol = 'beheerder'))
  ORDER BY r.id DESC LIMIT 1)`;

/** SQL: whose turn task `t` is, as AanZet. */
export const AAN_ZET = `CASE
  WHEN t.status = 'klaar_gemeld' OR ${UITSTEL} IS NOT NULL THEN 'maker'
  WHEN t.status <> 'open' OR t.toegewezen_aan IS NULL THEN NULL
  WHEN ${MAKER} = ${TOEGEWEZENE} THEN 'toegewezene'
  WHEN ${beslissend(NAMENS_TOEGEWEZENE)} THEN 'maker'
  ELSE 'toegewezene' END`;

/** SQL: since when, by the report, request, comment or assignment that made it so. */
export const AAN_ZET_SINDS = `CASE
  WHEN t.status = 'klaar_gemeld' THEN t.klaar_gemeld_op
  WHEN t.status <> 'open' OR t.toegewezen_aan IS NULL THEN NULL
  ELSE coalesce(${UITSTEL}, ${beslissend('r.aangemaakt')},
    max(coalesce(t.toegewezen_op, t.aangemaakt), coalesce(${TERUG}, ''))) END`;

const laatste = (...soorten: string[]) => `(SELECT h.actor FROM gebeurtenissen h
  WHERE h.taak_id = t.id AND h.soort IN (${soorten.map((s) => `'${s}'`).join(', ')})
  ORDER BY h.id DESC LIMIT 1)`;

/** SQL: by whom, the actor of what AAN_ZET_SINDS dates. */
export const AAN_ZET_DOOR = `CASE
  WHEN t.status = 'klaar_gemeld' THEN ${laatste('taak.klaar_gemeld')}
  WHEN ${UITSTEL} IS NOT NULL THEN ${laatste('taak.uitstel_gevraagd')}
  ELSE coalesce(${beslissend('r.auteur')}, ${laatste(
    'taak.aangemaakt',
    'taak.toegewezen',
    'taak.heropend',
    'taak.uitstel_overgenomen',
    'taak.uitstel_vervallen',
  )}) END`;

/**
 * SQL: the person task `t` lies with, as the start page lists it under "Dit ligt bij jou" and the
 * mail repeats it (SAM-143). What comes back to the eigenaar as a maker is not here: he has
 * "Wacht op jou" and his own channel for that.
 */
export const LIGT_BIJ = `CASE (${AAN_ZET}) WHEN 'toegewezene' THEN t.toegewezen_aan
  WHEN 'maker' THEN (SELECT o.id FROM personen o
    WHERE o.eigenaar = 0 AND 'persoon:' || o.id = ${MAKER}) END`;

export const aanZet = (db: Ctx['db'], id: string) =>
  (get(db, `SELECT ${AAN_ZET} AS aan_zet FROM taken t WHERE t.id = ?`, id)?.aan_zet ??
    null) as AanZet;

/** Run a write; a task that comes back to its assignee starts a new reminder series. */
export function metBeurt<T>(ctx: Ctx, id: string, schrijf: () => T): T {
  const voor = aanZet(ctx.db, id);
  const uit = schrijf();
  if (voor === 'maker' && aanZet(ctx.db, id) === 'toegewezene')
    run(
      ctx.db,
      'UPDATE taken SET reeks_sinds = ? WHERE id = ? AND reeks_sinds IS NOT NULL',
      ctx.now,
      id,
    );
  return uit;
}
