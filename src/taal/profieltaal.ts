import { run, type Db, type Row } from '../opslag/db.ts';

const TALEN = ['nl', 'en', 'de', 'it'] as const;
export type Taal = (typeof TALEN)[number];

/** Null means the profile was read and supplied no supported preference. */
export function normaliseerTaal(locale: unknown): Taal | null {
  if (typeof locale !== 'string') return null;
  const tag = locale.trim().toLowerCase();
  // This grandfathered BCP 47 tag predates the syntax Intl.Locale accepts.
  if (tag === 'en-gb-oed') return 'en';
  const taal = TALEN.find((supported) => tag === supported || tag.startsWith(`${supported}-`));
  if (!taal) return null;
  try {
    new Intl.Locale(tag);
    return taal;
  } catch {
    return null;
  }
}

/** Before first login, the owner has confirmed the address of the imported account. */
export function bekendeProfieltaal(persoon?: Row | null): Taal | null {
  if (!persoon || (persoon.subject !== null && persoon.subject !== persoon.profieltaal_subject))
    return null;
  return TALEN.find((taal) => taal === persoon.profieltaal) ?? null;
}

export function profieltaal(persoon?: Row | null): Taal {
  return bekendeProfieltaal(persoon) ?? 'nl';
}

export type Profielwaarneming = {
  subject: string;
  locale: unknown;
  gezienOp: string;
};

/** The caller establishes the identity in the same write transaction. */
export function bewaarProfieltaal(db: Db, id: number, profiel: Profielwaarneming): boolean {
  const { changes } = run(
    db,
    `UPDATE personen SET profieltaal = ?, profieltaal_subject = ?, profieltaal_gezien_op = ?
      WHERE id = ? AND (profieltaal_gezien_op IS NULL OR profieltaal_gezien_op < ?)`,
    normaliseerTaal(profiel.locale),
    profiel.subject,
    profiel.gezienOp,
    id,
    profiel.gezienOp,
  );
  return changes === 1;
}
