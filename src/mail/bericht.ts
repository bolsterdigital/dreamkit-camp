// What a mail is about (SAM-143, architectuur § Mail): which tasks lie with someone, what is
// newly asked of them, and what else happened. The mailer (mailer.ts) decides when a mail goes
// and sends it; the words are in mailtext.ts. Nothing here writes.
//
// One message per working day says what is asked of a person now. Reasons to send it:
//   - something newly asked since the last mail that told them: a task assigned, given back or
//     reopened, a mention, or a page shared with them in particular;
//   - a step of the reminder rhythm (rhythm.ts) falls today;
//   - it is their first message of the week and something lies with them.
// News alone is none. Whose turn a task is comes from domein/aan-zet.ts, as on the start page.

import { AAN_ZET, AAN_ZET_DOOR, AAN_ZET_SINDS, LIGT_BIJ, MAKER } from '../domein/aan-zet.ts';
import { naamVoorJaap } from '../domein/auteur.ts';
import { publiekSql } from '../domein/publiek.ts';
import { mentions } from '../domein/reactievermeldingen.ts';
import {
  actorName,
  causer,
  EVENT_COLUMNS,
  ownerId,
  weeg,
  type Gebeurtenis,
} from '../meldingen/meldingen.ts';
import { ongelezenSinds } from '../meldingen/inbox.ts';
import { all, get, type Db, type Row } from '../opslag/db.ts';
import { kopijVoor } from '../taal/kopij.ts';
import type { Taal } from '../taal/profieltaal.ts';
import type { Step } from './rhythm.ts';

/**
 * Why a task stands in a mail (mail_taken.stap): a step of its reminder series, newly assigned,
 * given back, the first message of the week, or no reason of its own.
 */
export type Stap = Step | 'toegewezen' | 'terug' | 'week' | 'ligt';

/** A mail that told its tasks: sent, on its way or failed (then Jaap knows), or held back on purpose. */
const VERTELD = `(m.status <> 'overgeslagen' OR m.fout IS NULL OR m.fout = 'digest uit')`;

/** Visible in the mail to person `pe`: a live project of theirs, and not under a concept. */
const ZICHTBAAR = `p.status = 'actief' AND pe.afgemeld_op IS NULL
  AND (pe.eigenaar = 1 OR EXISTS (SELECT 1 FROM lidmaatschappen l
                                  WHERE l.persoon_id = pe.id AND l.project_id = t.project_id))
  AND NOT EXISTS (SELECT 1 FROM paginas b
                  WHERE b.id = t.pagina_id AND (b.status = 'concept' OR NOT ${publiekSql('b', 'pe.id')}))`;

/**
 * The tasks that lie with people now, most urgent first, each with its person's mail settings:
 * all of them, those with a deadline up to `tot`, or those a mail carries (with their `stap`).
 * A question to the eigenaar reaches him through Taken, not here.
 */
export function ligtBij(db: Db, keuze: { tot?: string; mail?: number } = {}): Row[] {
  const { tot, mail } = keuze;
  return all(
    db,
    `SELECT t.id, t.titel, t.vraag, t.deadline, t.status, t.herinneren, t.project_id,
            t.toegewezen_aan, t.toegewezen_op, t.reeks_sinds, p.naam AS project,
            (SELECT ta.naam FROM personen ta WHERE ta.id = t.toegewezen_aan) AS toegewezene,
            EXISTS (SELECT 1 FROM taakuitstel u WHERE u.taak_id = t.id) AS uitstel,
            pe.id AS persoon, pe.mailniveau, pe.digest, pe.snooze_tot,
            ${AAN_ZET_SINDS} AS sinds, ${AAN_ZET_DOOR} AS door,
            (SELECT max(m.aangemaakt) FROM mail_taken v JOIN mails m ON m.id = v.mail_id
             WHERE v.taak_id = t.id AND m.persoon_id = pe.id AND ${VERTELD}) AS verteld
            ${mail === undefined ? '' : ', mt.stap'}
     FROM ${mail === undefined ? '' : 'mail_taken mt JOIN mails ma ON ma.id = mt.mail_id JOIN'} taken t
       ${mail === undefined ? '' : 'ON t.id = mt.taak_id'}
       JOIN projecten p ON p.id = t.project_id JOIN personen pe ON pe.id = ${LIGT_BIJ}
     WHERE t.status IN ('open', 'klaar_gemeld') AND ${ZICHTBAAR}
       AND (t.vraag_aan_eigenaar = 0 OR pe.id <> t.toegewezen_aan)
       ${tot === undefined ? '' : 'AND t.deadline <= ?'}
       ${mail === undefined ? '' : 'AND mt.mail_id = ? AND ma.persoon_id = pe.id'}
     ORDER BY t.deadline IS NULL, t.deadline, t.aangemaakt, t.id`,
    ...(tot === undefined ? [] : [tot]),
    ...(mail === undefined ? [] : [mail]),
  );
}

/** What is newly asked with a row of `ligtBij`, since a mail last told them; null if nothing. */
export function nieuwGevraagd(taak: Row, owner: number | null): 'toegewezen' | 'terug' | null {
  // What someone gives themselves is not asked of them.
  if (causer(String(taak.door), owner) === taak.persoon) return null;
  const naVorige = (moment: unknown) =>
    moment !== null && (taak.verteld === null || String(taak.verteld) < String(moment));
  if (taak.persoon === taak.toegewezen_aan && naVorige(taak.toegewezen_op)) return 'toegewezen';
  return naVorige(taak.sinds) ? 'terug' : null;
}

/** A mention or a shared page among events, by person: where to look before `weeg` decides. */
const VRAAGT_AANDACHT = `((g.soort IN ('pagina.gedeeld', 'pagina.vermelding') AND g.persoon_id = $persoon)
  OR (g.soort IN ('taak.reactie', 'pagina.reactie') AND EXISTS (
    SELECT 1 FROM reactievermeldingen v WHERE v.persoon_id = $persoon
      AND v.reactie_id = json_extract(g.gegevens, '$.reactie'))))`;

/** The mentions and shared pages after event `na`, up to `tot`, oldest first. */
export const aandachtTussen = (db: Db, persoon: number, na: number, tot: number): Gebeurtenis[] =>
  all(
    db,
    `SELECT ${EVENT_COLUMNS} FROM gebeurtenissen g
     WHERE g.id > ? AND g.id <= ? AND ${VRAAGT_AANDACHT.replaceAll('$persoon', '?')} ORDER BY g.id`,
    na,
    tot,
    persoon,
    persoon,
  ) as Gebeurtenis[];

export type Aandacht = {
  project: number;
  taak: string | null;
  pagina: string | null;
  /** Who mentioned or shared, as this person reads the name. */
  door: string;
  tekst: string;
  url: string;
};

/**
 * Of these events the mentions and shares that reach this person now, one line per task or page.
 * What goes to the eigenaar's own channel is not repeated. Other news may be among them: the
 * mailer before SAM-143 held back every kind, and none of that is a reason or a line.
 */
export function aandacht(
  db: Db,
  persoon: number,
  events: Gebeurtenis[],
  publicUrl: string,
  taal: Taal,
): Aandacht[] {
  const { tekst } = kopijVoor(taal);
  const owner = ownerId(db);
  const regels = new Map<string, Aandacht>();
  for (const e of events) {
    const w = weeg(db, e, owner);
    if (!w?.ontvangers.some((o) => o.persoon === persoon && o.kanaal === 'inbox')) continue;
    const { reactie } = JSON.parse(e.gegevens) as { reactie?: number };
    const vermeld =
      w.soort === 'pagina_vermelding' ||
      (w.soort === 'reactie' && reactie !== undefined && mentions(db, reactie, persoon));
    if (!vermeld && w.soort !== 'pagina_gedeeld') continue;
    const doel =
      e.taak_id !== null
        ? get(db, 'SELECT titel FROM taken WHERE id = ?', e.taak_id)
        : get(db, 'SELECT titel FROM paginas WHERE id = ?', e.pagina_id);
    if (!doel) continue;
    const door = actorName(db, e.actor, e.project_id, taal);
    const pad = e.taak_id !== null ? `/t/${e.taak_id}` : `/b/${e.pagina_id}`;
    regels.set(pad, {
      project: Number(e.project_id),
      taak: e.taak_id,
      pagina: e.taak_id === null ? e.pagina_id : null,
      door,
      tekst: tekst(
        vermeld ? 'newsMention' : 'newsShared',
        door,
        tekst('quotedTitle', String(doel.titel)),
      ),
      url: publicUrl + pad,
    });
  }
  return [...regels.values()];
}

/** How many tasks this person answered that are with their maker now, and who those makers are. */
export function beantwoord(db: Db, persoon: number, taal: Taal): { n: number; namen: string[] } {
  const rows = all(
    db,
    `SELECT t.project_id, ${MAKER} AS maker
     FROM taken t JOIN projecten p ON p.id = t.project_id JOIN personen pe ON pe.id = t.toegewezen_aan
     WHERE pe.id = ? AND t.status IN ('open', 'klaar_gemeld') AND ${ZICHTBAAR}
       AND (${AAN_ZET}) = 'maker' AND ${MAKER} <> 'persoon:' || pe.id
     ORDER BY t.id`,
    persoon,
  );
  const { tekst } = kopijVoor(taal);
  const vanJaap = ownerId(db) === persoon;
  const namen = rows.map(({ maker, project_id }) => {
    const naam = actorName(db, String(maker), Number(project_id), taal);
    return vanJaap ? naamVoorJaap(String(maker), naam, tekst) : naam;
  });
  return { n: rows.length, namen: [...new Set(namen)] };
}

/** How many unread meldingen came since the message before `mail`, besides what this one tells. */
export function overigNieuws(
  db: Db,
  persoon: number,
  mail: number,
  verteld: { taken: ReadonlySet<string>; paginas: ReadonlySet<string> },
): number {
  const vorige = get(
    db,
    `SELECT max(aangemaakt) AS t FROM mails
     WHERE persoon_id = ? AND soort = 'herinnering' AND status = 'verstuurd' AND id < ?`,
    persoon,
    mail,
  )!.t;
  return ongelezenSinds(db, persoon, String(vorige ?? '')).filter(
    (i) => !verteld.taken.has(String(i.taak)) && !verteld.paginas.has(String(i.pagina)),
  ).length;
}
