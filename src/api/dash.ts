import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { all, get, run, tx, type Db } from '../opslag/db.ts';
import { conflict, forbidden, invalid, notFound, unauthorized } from '../errors.ts';
import type { Principal } from '../toegang/principal.ts';
import { sha256 } from '../toegang/project-tokens.ts';

type Person = Extract<Principal, { soort: 'persoon' }>;
export type DashPrincipal = Person & { machtiging: number };

export const DASH_ROUTES = [
  'GET /dash/mij',
  'GET /dash/escalaties',
  'GET /concepten',
  'GET /projecten',
  'POST /projecten',
  'GET /projecten/:slug',
  'PATCH /projecten/:slug',
  'GET /projecten/:slug/leden',
  'GET /taken',
  'POST /taken',
  'GET /taken/:id',
  'PATCH /taken/:id',
  'POST /taken/:id/reacties',
  'POST /taken/:id/afronden',
  'POST /taken/:id/heropenen',
  'POST /taken/:id/vervallen',
  'POST /taken/:id/uitstel-behandelen',
] as const;

const digest = (value: string) => sha256(value).toString('hex');
const secret = (prefix: string) => prefix + randomBytes(32).toString('base64url');
export const dashToken = /^dash_[A-Za-z0-9_-]{43}$/;
export const DashCode = z.object({ code: z.string().regex(/^camp_[A-Za-z0-9_-]{43}$/) }).strict();

const isCurrent = (db: Db, me: Person) =>
  get(
    db,
    'SELECT id, naam, eigenaar FROM personen WHERE id = ? AND subject = ?',
    me.persoon,
    me.subject,
  );

export function requireDashOwner(db: Db, me: Principal) {
  if (me.soort !== 'persoon' || !isCurrent(db, me)?.eigenaar)
    throw forbidden('alleen de eigenaar van Camp kan dit doen');
}

export function startDashGrant(db: Db, me: Person, now: Date) {
  return tx(db, () => {
    requireDashOwner(db, me);
    const code = secret('camp_');
    run(
      db,
      `INSERT INTO dash_machtigingen (persoon_id, subject, client, aangemaakt, code_hash, code_tot)
       VALUES (?, ?, 'dash', ?, ?, ?)`,
      me.persoon,
      me.subject,
      now.toISOString(),
      digest(code),
      new Date(now.getTime() + 10 * 60_000).toISOString(),
    );
    return code;
  });
}

export function exchangeDashCode(db: Db, code: string, now: string) {
  return tx(db, () => {
    const row = get(
      db,
      `SELECT m.id FROM dash_machtigingen m JOIN personen p ON p.id = m.persoon_id
      AND p.subject = m.subject AND p.eigenaar = 1
      WHERE m.client = 'dash' AND m.code_hash = ? AND m.code_tot > ? AND m.ingetrokken IS NULL`,
      digest(code),
      now,
    );
    if (!row) throw unauthorized('de koppelcode is ongeldig of verlopen');
    const token = secret('dash_');
    run(
      db,
      'UPDATE dash_machtigingen SET code_hash = NULL, token_hash = ?, gekoppeld = ? WHERE id = ?',
      digest(token),
      now,
      Number(row.id),
    );
    return { token, machtiging: Number(row.id) };
  });
}

export function dashGrants(db: Db, me: Person, now: string) {
  return all(
    db,
    `SELECT id, gekoppeld FROM dash_machtigingen
     WHERE persoon_id = ? AND subject = ? AND client = 'dash' AND ingetrokken IS NULL
       AND (gekoppeld IS NOT NULL OR code_tot > ?) ORDER BY id DESC`,
    me.persoon,
    me.subject,
    now,
  );
}

export function revokeDashGrant(db: Db, me: Person, id: number, now: string) {
  if (!isCurrent(db, me)) throw unauthorized('geen geldig token');
  const result = run(
    db,
    `UPDATE dash_machtigingen SET ingetrokken = ?, token_hash = NULL, code_hash = NULL
    WHERE id = ? AND persoon_id = ? AND subject = ? AND client = 'dash' AND ingetrokken IS NULL`,
    now,
    id,
    me.persoon,
    me.subject,
  );
  if (!result.changes) throw notFound('onbekende Dash-machtiging');
}

export function matchDashToken(db: Db, token: string): DashPrincipal | null {
  if (!dashToken.test(token)) return null;
  const row = get(
    db,
    `SELECT m.id, m.persoon_id, m.subject FROM dash_machtigingen m JOIN personen p
    ON p.id = m.persoon_id AND p.subject = m.subject
    WHERE m.client = 'dash' AND m.token_hash = ? AND m.ingetrokken IS NULL`,
    digest(token),
  );
  if (!row) return null;
  return {
    soort: 'persoon',
    persoon: Number(row.persoon_id),
    subject: String(row.subject),
    actor: `persoon:${row.persoon_id}`,
    machtiging: Number(row.id),
  };
}

export function checkDashGrant(db: Db, me: DashPrincipal) {
  const grant = get(
    db,
    `SELECT 1 FROM dash_machtigingen WHERE id = ? AND persoon_id = ?
    AND subject = ? AND client = 'dash' AND token_hash IS NOT NULL AND ingetrokken IS NULL`,
    me.machtiging,
    me.persoon,
    me.subject,
  );
  const person = isCurrent(db, me);
  if (!grant || !person) throw unauthorized('geen geldig token');
  return { id: person.id, naam: person.naam };
}

export function checkTaskRevision(header: string | undefined, revision: unknown) {
  if (!header || !/^"[1-9][0-9]*"$/.test(header))
    throw invalid('stuur de taakrevisie mee in If-Match');
  if (header !== `"${revision}"`)
    throw conflict('de taak is intussen gewijzigd; open de taak opnieuw');
}

/** Called inside the same transaction as the write, after the route has checked current access. */
export function dashCommand(
  db: Db,
  me: DashPrincipal,
  key: string | undefined,
  request: unknown,
  write: () => { id: string },
) {
  if (!key || !/^[a-zA-Z0-9_-]{16,128}$/.test(key))
    throw invalid('stuur een opdracht-ID mee in Idempotency-Key');
  const hash = digest(JSON.stringify(request));
  const previous = get(
    db,
    `SELECT aanvraag_hash, taak_id FROM dash_opdrachten
    WHERE machtiging_id = ? AND sleutel = ?`,
    me.machtiging,
    key,
  );
  if (previous) {
    if (previous.aanvraag_hash !== hash)
      throw conflict('dit opdracht-ID hoort bij een andere opdracht');
    return { id: String(previous.taak_id) };
  }
  const result = write();
  run(db, 'INSERT INTO dash_opdrachten VALUES (?, ?, ?, ?)', me.machtiging, key, hash, result.id);
  return result;
}
