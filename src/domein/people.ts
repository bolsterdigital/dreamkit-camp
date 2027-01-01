// Organisations, people and memberships. A person is someone with (soon) a Dreamkit ID;
// a membership says which project they see and in what role (architectuur § Inlog en
// rechten). Here only the owner token writes; who may do what as a person is access.ts.

import { z } from 'zod';
import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { conflict, forbidden, invalid, notFound } from '../errors.ts';
import { reportPause, reportUnsubscribe } from '../mail/escalations.ts';
import { localToday, logEvent, type Ctx } from './events.ts';
import { bewaarProfieltaal, type Profielwaarneming } from '../taal/profieltaal.ts';

export const MAILNIVEAUS = ['alles', 'dagmail', 'eigen-taken'] as const;
export type Mailniveau = (typeof MAILNIVEAUS)[number];

export const ROLLEN = ['beheerder', 'deelnemer'] as const;
export type Rol = (typeof ROLLEN)[number];

export const Email = z
  .string()
  .trim()
  .max(320)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'geen geldig mailadres');

const isUnique = (err: unknown) => err instanceof Error && /UNIQUE constraint/.test(err.message);

// ------------------------------------------------------------------- organisaties

export function createOrganisation(ctx: Ctx, naam: string): Row {
  try {
    const { lastInsertRowid } = run(
      ctx.db,
      'INSERT INTO organisaties (naam, aangemaakt) VALUES (?, ?)',
      naam,
      ctx.now,
    );
    logEvent(ctx, 'organisatie.aangemaakt', {}, { id: Number(lastInsertRowid), naam });
    return findOrganisation(ctx.db, Number(lastInsertRowid));
  } catch (err) {
    if (isUnique(err)) throw conflict(`organisatie "${naam}" bestaat al`);
    throw err;
  }
}

const metSchakelaar = (org: Row): Row => ({ ...org, opening: org.opening === 1 });

export const listOrganisations = (db: Db) =>
  all(db, 'SELECT id, naam, opening, aangemaakt FROM organisaties ORDER BY naam').map(
    metSchakelaar,
  );

/** By id or by name. */
export function findOrganisation(db: Db, ref: number | string): Row {
  const row =
    typeof ref === 'number' || /^\d+$/.test(ref)
      ? get(db, 'SELECT id, naam, opening, aangemaakt FROM organisaties WHERE id = ?', Number(ref))
      : get(db, 'SELECT id, naam, opening, aangemaakt FROM organisaties WHERE naam = ?', ref);
  if (!row) throw notFound(`onbekende organisatie ${ref}`);
  return metSchakelaar(row);
}

/** Whether Claude may word the opening of a message with tasks of this client (opening.ts). */
export function patchOrganisation(ctx: Ctx, id: number, { opening }: { opening: boolean }): Row {
  const org = findOrganisation(ctx.db, id);
  if (org.opening === opening) return org;
  run(ctx.db, 'UPDATE organisaties SET opening = ? WHERE id = ?', opening ? 1 : 0, id);
  logEvent(ctx, 'organisatie.gewijzigd', {}, { id, opening });
  return findOrganisation(ctx.db, id);
}

// ------------------------------------------------------------------------ personen

const PERSON_COLUMNS =
  'id, naam, email, subject, digest, mailniveau, snooze_tot, afgemeld_op, eigenaar, aangemaakt, gewijzigd';

export const personView = (row: Row) => ({
  ...row,
  digest: row.digest === 1,
  eigenaar: row.eigenaar === 1,
});

/** The person with the flag eigenaar (SAM-18), if anyone has it; at most one does. */
export const owner = (db: Db): Row | undefined =>
  get(db, 'SELECT id, naam FROM personen WHERE eigenaar = 1');

// The three reads the web pages do past the access layer (SAM-92). Each is about the person
// the request is for, never about someone else: the logged-in person for their name and
// language, the person a signed mail link names for pausing or stopping mail.

/** The logged-in person's own name, for the header. */
export const eigenNaam = (db: Db, id: number): Row | undefined =>
  get(db, 'SELECT naam FROM personen WHERE id = ?', id);

/** What decides the logged-in person's own profile language (taal/profieltaal.ts). */
export const eigenTaal = (db: Db, id: number): Row | undefined =>
  get(db, 'SELECT subject, profieltaal, profieltaal_subject FROM personen WHERE id = ?', id);

/** The person a verified signed mail link is for: their mail state and language. */
export const linkPersoon = (db: Db, id: number): Row | undefined =>
  get(
    db,
    `SELECT id, afgemeld_op, snooze_tot, subject, profieltaal, profieltaal_subject
     FROM personen WHERE id = ?`,
    id,
  );

/** By id or by mail address (case-insensitive). */
export function findPerson(db: Db, ref: number | string): Row {
  const row =
    typeof ref === 'number' || /^\d+$/.test(ref)
      ? get(db, `SELECT ${PERSON_COLUMNS} FROM personen WHERE id = ?`, Number(ref))
      : get(db, `SELECT ${PERSON_COLUMNS} FROM personen WHERE email = ?`, ref.trim());
  if (!row) throw notFound(`onbekende persoon ${ref}`);
  return row;
}

export function importProfile(
  ctx: Ctx,
  id: number,
  profiel: Profielwaarneming & { email?: string },
) {
  const person = findPerson(ctx.db, id);
  if (profiel.gezienOp > ctx.now) throw invalid('de profielwaarneming ligt in de toekomst');
  if (person.subject !== null) {
    if (person.subject !== profiel.subject)
      throw conflict('dit is een ander Dreamkit ID dan het gekoppelde account');
  } else if (
    !profiel.email ||
    !get(ctx.db, 'SELECT id FROM personen WHERE id = ? AND email = ?', id, profiel.email)
  ) {
    throw conflict('bevestig het huidige mailadres bij Dreamkit ID vóór de profielimport');
  }
  return { bijgewerkt: bewaarProfieltaal(ctx.db, id, profiel) };
}

export function createPerson(ctx: Ctx, input: { naam: string; email: string }): Row {
  try {
    const { lastInsertRowid } = run(
      ctx.db,
      // nieuws_tot: what the mail tells of the log starts now, not with the history (mailer.ts).
      `INSERT INTO personen (naam, email, aangemaakt, gewijzigd, nieuws_tot)
       SELECT ?, ?, ?, ?, laatste
       FROM (SELECT coalesce(max(id), 0) AS laatste FROM gebeurtenissen)`,
      input.naam,
      input.email,
      ctx.now,
      ctx.now,
    );
    const id = Number(lastInsertRowid);
    logEvent(ctx, 'persoon.aangemaakt', { persoon_id: id }, input);
    return findPerson(ctx.db, id);
  } catch (err) {
    if (isUnique(err)) throw conflict(`er is al een persoon met mailadres ${input.email}`);
    throw err;
  }
}

export type PersonPatch = {
  naam?: string;
  email?: string;
  digest?: boolean;
  mailniveau?: Mailniveau;
  /** Pause reminders until this date, or null to end a pause. */
  snooze_tot?: string | null;
  /** false turns mail back on after an unsubscribe; true stops it, as the owner. */
  afgemeld?: boolean;
  /** The flag eigenaar (SAM-18): at most one person has it; take it off before moving it. */
  eigenaar?: boolean;
};

export function patchPerson(ctx: Ctx, ref: number | string, patch: PersonPatch): Row {
  const person = findPerson(ctx.db, ref);
  if (patch.eigenaar === true && !person.subject)
    throw conflict('deze persoon is nog nooit ingelogd; de vlag kan pas na de eerste login');
  const id = Number(person.id);
  const changed: Record<string, unknown> = {};
  if (patch.naam !== undefined && patch.naam !== person.naam) changed.naam = patch.naam;
  if (patch.email !== undefined && patch.email !== person.email) changed.email = patch.email;
  if (patch.digest !== undefined && (patch.digest ? 1 : 0) !== person.digest)
    changed.digest = patch.digest;
  if (patch.mailniveau !== undefined && patch.mailniveau !== person.mailniveau)
    changed.mailniveau = patch.mailniveau;
  if (patch.snooze_tot !== undefined && patch.snooze_tot !== person.snooze_tot)
    changed.snooze_tot = patch.snooze_tot;
  if (patch.afgemeld !== undefined && patch.afgemeld !== (person.afgemeld_op !== null))
    changed.afgemeld = patch.afgemeld;
  if (patch.eigenaar !== undefined && (patch.eigenaar ? 1 : 0) !== person.eigenaar)
    changed.eigenaar = patch.eigenaar;
  if (!Object.keys(changed).length) return person;
  if (changed.eigenaar) {
    const current = owner(ctx.db);
    if (current)
      throw conflict(
        `${current.naam} is al eigenaar; haal de vlag daar eerst weg (samen persoon wijzig ${current.id} --eigenaar nee)`,
      );
  }
  try {
    run(
      ctx.db,
      `UPDATE personen SET naam = ?, email = ?, digest = ?, snooze_tot = ?, afgemeld_op = ?,
         eigenaar = ?, mailniveau = ?, gewijzigd = ? WHERE id = ?`,
      (changed.naam as string) ?? person.naam,
      (changed.email as string) ?? person.email,
      changed.digest === undefined ? Number(person.digest) : changed.digest ? 1 : 0,
      'snooze_tot' in changed
        ? (changed.snooze_tot as string | null)
        : (person.snooze_tot as string | null),
      'afgemeld' in changed
        ? changed.afgemeld
          ? ctx.now
          : null
        : (person.afgemeld_op as string | null),
      changed.eigenaar === undefined ? Number(person.eigenaar) : changed.eigenaar ? 1 : 0,
      (changed.mailniveau as Mailniveau) ?? (person.mailniveau as Mailniveau),
      ctx.now,
      id,
    );
  } catch (err) {
    // The index on eigenaar is the last word, should two writes race past the check above.
    if (isUnique(err) && /eigenaar/.test(String(err)))
      throw conflict('er is al een eigenaar; haal de vlag daar eerst weg');
    if (isUnique(err)) throw conflict(`er is al een persoon met mailadres ${patch.email}`);
    throw err;
  }
  if (
    person.subject === null &&
    typeof changed.email === 'string' &&
    !get(ctx.db, 'SELECT id FROM personen WHERE id = ? AND email = ?', id, person.email as string)
  ) {
    // Invalidate the snapshot and retain a write barrier, even if the old address returns.
    run(
      ctx.db,
      `UPDATE personen SET profieltaal = NULL, profieltaal_subject = NULL,
         profieltaal_gezien_op = ? WHERE id = ?`,
      ctx.now,
      id,
    );
  }
  const current = findPerson(ctx.db, id);
  if (!wantsNews(person) || !wantsNews(current)) discardNews(ctx.db, id);
  logEvent(ctx, 'persoon.gewijzigd', { persoon_id: id }, changed);
  if (changed.afgemeld) reportUnsubscribe(ctx, id, false);
  else if (!current.afgemeld_op && typeof changed.snooze_tot === 'string') {
    const today = localToday(ctx);
    const previous = String(person.snooze_tot ?? '');
    if (changed.snooze_tot >= today && changed.snooze_tot > previous)
      reportPause(ctx, id, changed.snooze_tot, previous >= today ? previous : null);
  }
  return current;
}

export const wantsNews = (person: Row) =>
  person.afgemeld_op === null && person.digest === 1 && person.mailniveau !== 'eigen-taken';

/** A subscription without news neither receives nor builds up news for later. */
export function discardNews(db: Db, persoon: number): void {
  run(
    db,
    `UPDATE personen SET nieuws_tot = (SELECT coalesce(max(id), 0) FROM gebeurtenissen)
    WHERE id = ?`,
    persoon,
  );
  run(
    db,
    `UPDATE mail_gebeurtenissen SET uitgesteld = 0
    WHERE uitgesteld = 1 AND mail_id IN (SELECT id FROM mails WHERE persoon_id = ?)`,
    persoon,
  );
  run(
    db,
    `DELETE FROM mail_gebeurtenissen
    WHERE mail_id IN (
      SELECT id FROM mails WHERE persoon_id = ? AND status = 'wachtrij' AND verzendclaim_tot IS NULL
    )`,
    persoon,
  );
}

export function listPeople(db: Db, projectId?: number): Row[] {
  const rows =
    projectId === undefined
      ? all(db, `SELECT ${PERSON_COLUMNS} FROM personen ORDER BY naam, id`)
      : all(
          db,
          `SELECT ${PERSON_COLUMNS.split(', ')
            .map((c) => `p.${c}`)
            .join(', ')}, l.rol
           FROM personen p JOIN lidmaatschappen l ON l.persoon_id = p.id
           WHERE l.project_id = ? ORDER BY p.naam, p.id`,
          projectId,
        );
  return rows.map(personView);
}

// ------------------------------------------------------------------------ inloggen

export type LoginClaims = {
  /** The Dreamkit ID (ZITADEL) subject: who this is, for good. */
  subject: string;
  email: string;
  emailVerified: boolean;
  /** The Dreamkit ID organisation of the account (ZITADEL resource owner id); null if unsaid. */
  org: string | null;
};

export const NO_ACCESS =
  'dit Dreamkit ID heeft geen toegang tot Camp; vraag wie je uitnodigde om je toe te voegen';
export const NO_ORG =
  'Dreamkit ID gaf niet door bij welke organisatie je account hoort; log opnieuw in';

/**
 * `Dreamkit Proef` on Dreamkit ID, where the administrator makes throwaway accounts
 * (SAM-90). By id: an organisation's name can change or be taken by another.
 */
export const PROEF_ORG = '403384175974940675';
/** The name in a test address: 1 to 30 of a-z, 0-9 and -, without a - at either end. */
const PROEF_NAAM = '[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?';
/**
 * A test address, the whole of it, in one of the two forms the administrator's script gives
 * out: the first until the end of 2026, kept by accounts that stay, the second since (SAM-162).
 * Each mailbox goes with its own domain only; the bare mailbox is a person's own address.
 */
const PROEF_ADRES = new RegExp(
  `^(?:jaapstronks\\+proef-${PROEF_NAAM}@bureaubolster\\.nl|jaap\\+proef-${PROEF_NAAM}@jaapstronks\\.nl)$`,
);

/**
 * The person a Dreamkit ID login is. Known subject: that person, whatever the mail address
 * or organisation says now. Otherwise the first login links the person with this mail
 * address, but only if Dreamkit ID vouches for the address (email_verified): an unverified
 * address could be anyone's. A person already linked to another subject is not taken over,
 * and a subject the owner unlinked never links again (unlinkPerson).
 *
 * An account from `Dreamkit Proef` links only a test address (SAM-90): whoever holds that
 * organisation's key can make an account with any address, marked verified, and would
 * otherwise take over an invited person who never logged in. Without the organisation
 * nothing links, so the check cannot be dodged or silently fall away.
 */
export function personForLogin(ctx: Ctx, claims: LoginClaims): Row {
  const linked = get(
    ctx.db,
    `SELECT ${PERSON_COLUMNS} FROM personen WHERE subject = ?`,
    claims.subject,
  );
  if (linked) return linked;
  // An unlinked ID (unlinkPerson) stays refused, also with the address of the person it was.
  if (get(ctx.db, 'SELECT 1 FROM ontkoppelde_ids WHERE subject = ?', claims.subject))
    throw forbidden(NO_ACCESS);
  // Before the lookup, so the answer does not say whether an unverified address is known here.
  if (!claims.emailVerified)
    throw forbidden(
      'je mailadres is bij Dreamkit ID nog niet bevestigd; bevestig het en log opnieuw in',
    );
  const email = claims.email.trim();
  // Also before the lookup: the same answer whether or not the address is invited here.
  if (!claims.org) throw forbidden(NO_ORG);
  if (claims.org === PROEF_ORG && !PROEF_ADRES.test(email)) throw forbidden(NO_ACCESS);
  const person = email
    ? get(ctx.db, `SELECT ${PERSON_COLUMNS} FROM personen WHERE email = ?`, email)
    : undefined;
  if (!person) throw forbidden(NO_ACCESS);
  if (person.subject !== null)
    throw forbidden('dit mailadres hoort al bij een ander Dreamkit ID; vraag wie je uitnodigde');
  const id = Number(person.id);
  run(
    ctx.db,
    'UPDATE personen SET subject = ?, gewijzigd = ? WHERE id = ?',
    claims.subject,
    ctx.now,
    id,
  );
  run(
    ctx.db,
    `UPDATE personen SET profieltaal = NULL, profieltaal_subject = NULL,
       profieltaal_gezien_op = NULL WHERE id = ? AND profieltaal_subject <> ?`,
    id,
    claims.subject,
  );
  logEvent({ ...ctx, actor: `persoon:${id}` }, 'persoon.gekoppeld', { persoon_id: id });
  return findPerson(ctx.db, id);
}

/**
 * Take the Dreamkit ID off a person, for when that account was deleted (SAM-131): Camp does not
 * hear of it, and the ID of a deleted account may be free to choose for whoever manages users.
 * Their sessions end, their grants for Dash and Claude go, and the ID is refused for good. The
 * person, their work, memberships and mail stay; a first login with another ID and the same
 * confirmed address links them again (personForLogin).
 */
export function unlinkPerson(ctx: Ctx, ref: number | string): Row {
  const person = findPerson(ctx.db, ref);
  const id = Number(person.id);
  if (person.subject === null)
    throw conflict(`${person.naam} is niet gekoppeld aan een Dreamkit ID`);
  // The flag needs a linked ID (patchPerson); left on, it would go to the next login.
  if (person.eigenaar === 1)
    throw conflict(
      `${person.naam} is eigenaar; haal de vlag eerst weg (samen persoon wijzig ${id} --eigenaar nee)`,
    );
  run(
    ctx.db,
    'INSERT INTO ontkoppelde_ids (subject, persoon_id, ontkoppeld_op) VALUES (?, ?, ?)',
    person.subject as string,
    id,
    ctx.now,
  );
  // The trigger dash_machtigingen_subject (migration 014) revokes the Dash grants. The profile
  // language stays, for the mail; it goes once another ID links.
  run(
    ctx.db,
    `UPDATE personen SET subject = NULL, profielnaam = NULL, profielfoto = NULL,
       profiel_subject = NULL, profiel_issuer = NULL, profiel_gezien_op = NULL, gewijzigd = ?
     WHERE id = ?`,
    ctx.now,
    id,
  );
  run(ctx.db, 'DELETE FROM mcp_grants WHERE persoon = ?', id);
  logEvent(ctx, 'persoon.ontkoppeld', { persoon_id: id });
  return findPerson(ctx.db, id);
}

// ----------------------------------------------------------------- lidmaatschappen

export function membership(db: Db, personId: number, projectId: number): Rol | undefined {
  const row = get(
    db,
    'SELECT rol FROM lidmaatschappen WHERE persoon_id = ? AND project_id = ?',
    personId,
    projectId,
  );
  return row?.rol as Rol | undefined;
}

/** Add a member, or change their role; the same call twice changes nothing. */
export function setMember(ctx: Ctx, projectId: number, personRef: number | string, rol: Rol) {
  const person = findPerson(ctx.db, personRef);
  const personId = Number(person.id);
  const current = membership(ctx.db, personId, projectId);
  if (current === rol) return { persoon: personView(person), rol };
  if (current)
    run(
      ctx.db,
      'UPDATE lidmaatschappen SET rol = ? WHERE persoon_id = ? AND project_id = ?',
      rol,
      personId,
      projectId,
    );
  else
    run(
      ctx.db,
      'INSERT INTO lidmaatschappen (persoon_id, project_id, rol, aangemaakt) VALUES (?, ?, ?, ?)',
      personId,
      projectId,
      rol,
      ctx.now,
    );
  logEvent(
    ctx,
    current ? 'lid.rol_gewijzigd' : 'lid.toegevoegd',
    { project_id: projectId, persoon_id: personId },
    current ? { van: current, naar: rol } : { rol },
  );
  return { persoon: personView(person), rol };
}

/** A member with open work in the project stays until that work is reassigned or closed. */
export function removeMember(ctx: Ctx, projectId: number, personRef: number | string): void {
  const person = findPerson(ctx.db, personRef);
  const personId = Number(person.id);
  if (!membership(ctx.db, personId, projectId))
    throw notFound(`${person.naam} is geen lid van dit project`);
  const open = get(
    ctx.db,
    `SELECT count(*) AS n FROM taken
     WHERE project_id = ? AND toegewezen_aan = ? AND status IN ('open', 'klaar_gemeld')`,
    projectId,
    personId,
  );
  if (Number(open?.n) > 0)
    throw conflict(
      `${person.naam} heeft nog ${open?.n} open taak/taken in dit project; wijs die eerst anders toe of sluit ze`,
    );
  // A disappearing explicit reader changes the shared revision. The membership FK removes the grant.
  for (const page of all(
    ctx.db,
    'SELECT b.id, b.gewijzigd FROM paginas b JOIN pagina_lezers l ON l.pagina_id=b.id WHERE l.project_id=? AND l.persoon_id=?',
    projectId,
    personId,
  )) {
    const vorige = String(page.gewijzigd);
    const now = ctx.now > vorige ? ctx.now : new Date(Date.parse(vorige) + 1).toISOString();
    run(ctx.db, 'UPDATE paginas SET gewijzigd=? WHERE id=?', now, String(page.id));
  }
  run(
    ctx.db,
    'DELETE FROM lidmaatschappen WHERE persoon_id = ? AND project_id = ?',
    personId,
    projectId,
  );
  logEvent(ctx, 'lid.verwijderd', { project_id: projectId, persoon_id: personId });
}

/** For assigning work: the person must be in the project. */
export function memberOf(db: Db, projectId: number, personRef: number | string): Row {
  const person = findPerson(db, personRef);
  if (!membership(db, Number(person.id), projectId))
    throw invalid(
      `${person.naam} is geen lid van dit project; voeg die persoon eerst toe met samen lid`,
    );
  return person;
}
