import { get, run, type Db } from '../opslag/db.ts';

type Profielclaims = { name?: unknown; picture?: unknown };

export function profielfoto(value: unknown, issuer: string, subject: string): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    const asset = /^\/assets\/v1\/[\w-]+\/users\/([\w-]+)\/avatar$/.exec(url.pathname);
    if (
      url.protocol === 'https:' &&
      url.origin === new URL(issuer).origin &&
      !url.username &&
      !url.password &&
      asset?.[1] === subject
    ) {
      url.hash = '';
      return url.href;
    }
  } catch {
    // An unusable picture claim has the same fallback as an absent one.
  }
  return null;
}

function profielnaam(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const naam = value.trim();
  return naam && naam.length <= 100 && !/[\p{Cc}]/u.test(naam) ? naam : null;
}

/** An omitted field here means the optional read failed. Null means a confirmed absence. */
export function bewaarDreamkitProfiel(
  db: Db,
  persoon: number,
  subject: string,
  issuer: string,
  profiel: Profielclaims,
  gezienOp: string,
) {
  run(
    db,
    `UPDATE personen SET
      profielnaam = CASE
        WHEN ? THEN ? WHEN profiel_subject = ? AND profiel_issuer = ? THEN profielnaam END,
      profielfoto = CASE
        WHEN ? THEN ? WHEN profiel_subject = ? AND profiel_issuer = ? THEN profielfoto END,
      profiel_subject = ?, profiel_issuer = ?, profiel_gezien_op = ?
      WHERE id = ? AND subject = ?
        AND (profiel_subject IS NOT ? OR profiel_issuer IS NOT ? OR profiel_gezien_op <= ?)`,
    Number(Object.hasOwn(profiel, 'name')),
    profielnaam(profiel.name),
    subject,
    issuer,
    Number(Object.hasOwn(profiel, 'picture')),
    profielfoto(profiel.picture, issuer, subject),
    subject,
    issuer,
    subject,
    issuer,
    gezienOp,
    persoon,
    subject,
    subject,
    issuer,
    gezienOp,
  );
}

/** Only use this for identities already visible on the current page. */
export function leesDreamkitProfiel(db: Db, persoon: number, issuer: string) {
  const row = get(
    db,
    `SELECT subject, profielnaam, profielfoto FROM personen
      WHERE id = ? AND subject = profiel_subject AND profiel_issuer = ?`,
    persoon,
    issuer,
  );
  return (
    row && {
      naam: profielnaam(row.profielnaam),
      foto: profielfoto(row.profielfoto, issuer, String(row.subject)),
    }
  );
}
