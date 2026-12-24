import { z } from 'zod';
import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { forbidden, invalid, notFound } from '../errors.ts';
import type { Principal } from '../toegang/principal.ts';
import type { Ctx } from './events.ts';

export const PubliekBody = z.discriminatedUnion('modus', [
  z.strictObject({ modus: z.literal('project') }),
  z.strictObject({
    modus: z.literal('personen'),
    lezers: z.array(z.number().int().positive()).max(100),
  }),
]);
export type Publiek = z.infer<typeof PubliekBody>;

/** Choices with the same readers and recipients have the same meaning on retry. */
export function deelkeuzeJson<T extends { publiek?: Publiek; bericht_aan?: number[] }>(input: T) {
  const { publiek, bericht_aan, ...rest } = input;
  return JSON.stringify({
    ...rest,
    publiek:
      publiek?.modus === 'personen'
        ? { modus: 'personen', lezers: [...publiek.lezers].sort((a, b) => a - b) }
        : publiek,
    bericht_aan: [...new Set(bericht_aan ?? [])].sort((a, b) => a - b),
  });
}

/** A token without a bound person has only project-wide access. */
export function lezerVan(db: Db, p: Principal): number | null {
  if (p.soort === 'projecttoken' || p.persoon === undefined) return null;
  const row =
    p.soort === 'eigenaar'
      ? get(db, 'SELECT id FROM personen WHERE id=? AND eigenaar=1', p.persoon)
      : get(db, 'SELECT id FROM personen WHERE id=? AND subject=?', p.persoon, p.subject);
  return row ? Number(row.id) : null;
}

/** SQL for the audience boundary, in addition to the existing project and concept checks.
 * `pagina` and `persoon` are SQL expressions supplied by code (never user input).
 * A LEFT JOIN with no parent page is also used for standalone tasks. */
export function publiekSql(pagina: string, persoon: string) {
  return `(${pagina}.id IS NULL OR ${pagina}.deelmodus = 'project' OR EXISTS (
    SELECT 1 FROM personen publiek_persoon WHERE publiek_persoon.id = ${persoon}
    AND ((${pagina}.auteur_persoon = publiek_persoon.id AND (publiek_persoon.eigenaar = 1 OR EXISTS (
      SELECT 1 FROM lidmaatschappen publiek_lid WHERE publiek_lid.project_id = ${pagina}.project_id
        AND publiek_lid.persoon_id = publiek_persoon.id))) OR EXISTS (
      SELECT 1 FROM pagina_lezers publiek_lezer JOIN lidmaatschappen publiek_lid
        ON publiek_lid.persoon_id = publiek_lezer.persoon_id AND publiek_lid.project_id = publiek_lezer.project_id
      WHERE publiek_lezer.pagina_id = ${pagina}.id AND publiek_lezer.persoon_id = publiek_persoon.id))))`;
}

export function zietPaginaPubliek(db: Db, id: string, persoon: number | null) {
  return !!get(
    db,
    `SELECT 1 FROM paginas b WHERE b.id = ? AND ${publiekSql('b', '?')}`,
    id,
    persoon,
  );
}

export function zietTaakPubliek(db: Db, id: string, persoon: number | null) {
  return !!get(
    db,
    `SELECT 1 FROM taken t LEFT JOIN paginas b ON b.id = t.pagina_id
    WHERE t.id = ? AND ${publiekSql('b', '?')}`,
    id,
    persoon,
  );
}

export function eisPaginaPubliek(db: Db, id: string, persoon: number | null) {
  if (!zietPaginaPubliek(db, id, persoon)) throw notFound(`onbekende pagina ${id}`);
}

export function eisTaakPubliek(db: Db, id: string, persoon: number | null) {
  if (!zietTaakPubliek(db, id, persoon)) throw notFound(`onbekende taak ${id}`);
}

export function paginaPubliek(db: Db, pagina: Row): Publiek {
  if (pagina.deelmodus !== 'personen') return { modus: 'project' };
  return {
    modus: 'personen',
    lezers: all(
      db,
      'SELECT persoon_id FROM pagina_lezers WHERE pagina_id = ? ORDER BY persoon_id',
      String(pagina.id),
    ).map((r) => Number(r.persoon_id)),
  };
}

export function magPubliekWijzigen(ctx: Ctx, pagina: Row) {
  return ctx.persoon != null && pagina.auteur_persoon === ctx.persoon;
}

export function controleerPubliek(
  ctx: Ctx,
  project: number,
  pagina: Row | null,
  publiek: Publiek,
  status: unknown,
) {
  if (!ctx.gerichtDelen) throw forbidden('gericht delen is nog niet beschikbaar');
  if (
    (ctx.persoon == null && (pagina || publiek.modus === 'personen')) ||
    (pagina && !magPubliekWijzigen(ctx, pagina))
  )
    throw forbidden('alleen de oorspronkelijke schrijver kan de lezers wijzigen');
  const projectRow = get(ctx.db, 'SELECT status FROM projecten WHERE id = ?', project);
  if (
    ctx.persoon != null &&
    !get(
      ctx.db,
      'SELECT 1 FROM personen p WHERE p.id=? AND (p.eigenaar=1 OR EXISTS (SELECT 1 FROM lidmaatschappen l WHERE l.persoon_id=p.id AND l.project_id=?))',
      ctx.persoon,
      project,
    )
  )
    throw forbidden('je kunt hier niet meer delen');
  if (projectRow?.status !== 'actief') throw invalid('dit project is gearchiveerd');
  if (status === 'concept') throw invalid('een beheerdersconcept heeft zijn eigen lezers');
  if (publiek.modus === 'project') return;
  const schrijver = ctx.persoon!;
  const lezers = [...new Set(publiek.lezers)];
  if (!lezers.length || lezers.length !== publiek.lezers.length || lezers.includes(schrijver))
    throw invalid('kies minimaal één andere lezer uit het project', 'publiek');
  for (const lezer of lezers) {
    if (
      !get(
        ctx.db,
        'SELECT 1 FROM lidmaatschappen WHERE project_id = ? AND persoon_id = ?',
        project,
        lezer,
      )
    )
      throw invalid('een gekozen lezer is geen lid meer; kies de lezers opnieuw', 'publiek');
  }
  if (
    pagina &&
    get(
      ctx.db,
      `SELECT 1 FROM taken WHERE pagina_id = ? AND toegewezen_aan IS NOT NULL
    AND status IN ('open','klaar_gemeld') AND toegewezen_aan NOT IN (${[schrijver, ...lezers].map(() => '?').join(',')})`,
      String(pagina.id),
      schrijver,
      ...lezers,
    )
  )
    throw invalid(
      'wijs taken van lezers die afvallen eerst anders toe of sluit ze',
      'publiek.taak',
    );
}

export function schrijfPubliek(db: Db, pagina: string, project: number, publiek: Publiek) {
  run(db, 'UPDATE paginas SET deelmodus = ? WHERE id = ?', publiek.modus, pagina);
  run(db, 'DELETE FROM pagina_lezers WHERE pagina_id = ?', pagina);
  if (publiek.modus === 'personen') {
    for (const lezer of publiek.lezers)
      run(
        db,
        'INSERT INTO pagina_lezers (pagina_id, project_id, persoon_id) VALUES (?, ?, ?)',
        pagina,
        project,
        lezer,
      );
  }
}
