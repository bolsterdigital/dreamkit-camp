// Projects: the unit of access (architectuur § Datamodel). Addressed by slug, which never
// changes; an archived project keeps its tasks and log but drops out of the default list.

import { publiekSql } from './publiek.ts';
import { z } from 'zod';
import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { conflict, notFound } from '../errors.ts';
import { logEvent, type Ctx } from './events.ts';
import { findOrganisation, listPeople } from './people.ts';

export const PROJECT_STATUSES = ['actief', 'gearchiveerd'] as const;

export const withProjectUrl = <T extends Row>(project: T, publicUrl: string) => ({
  ...project,
  url: `${publicUrl}/p/${project.slug}`,
});

export const Slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'slug: kleine letters, cijfers en streepjes, hooguit 63');

export const RegisterRef = z
  .string()
  .regex(
    /^project:[a-z0-9][a-z0-9-]{0,63}$/,
    'gebruik een projectreferentie zoals project:onderzoeksweek',
  );

const SELECT = `SELECT p.id, p.slug, p.naam, o.naam AS organisatie, p.status, p.register_ref, p.aangemaakt, p.gewijzigd
  FROM projecten p LEFT JOIN organisaties o ON o.id = p.organisatie_id`;

export function findProject(db: Db, slug: string): Row {
  const row = get(db, `${SELECT} WHERE p.slug = ?`, slug);
  if (!row) throw notFound(`onbekend project ${slug}`);
  return row;
}

export function listProjects(db: Db, alle = false): Row[] {
  return all(db, `${SELECT} ${alle ? '' : "WHERE p.status = 'actief'"} ORDER BY p.naam, p.slug`);
}

/**
 * The project with its members and how much work is open. `zonderConcept` leaves the tasks
 * under a page still in concept out of the counts: what a deelnemer sees (access.ts).
 */
export function projectDetail(
  db: Db,
  slug: string,
  { zonderConcept = false, lezer }: { zonderConcept?: boolean; lezer?: number | null } = {},
) {
  const project = findProject(db, slug);
  const counts = all(
    db,
    `SELECT t.status, count(*) AS n FROM taken t LEFT JOIN paginas b ON b.id = t.pagina_id WHERE t.project_id = ?
     ${zonderConcept ? "AND NOT EXISTS (SELECT 1 FROM paginas b WHERE b.id = t.pagina_id AND b.status = 'concept')" : ''}
     ${lezer !== undefined ? `AND ${publiekSql('b', '?')}` : ''}
     GROUP BY t.status`,
    Number(project.id),
    ...(lezer !== undefined ? [lezer] : []),
  );
  return {
    ...project,
    leden: listPeople(db, Number(project.id)),
    taken: Object.fromEntries(counts.map((r) => [r.status, r.n])),
  };
}

export type NewProject = {
  slug: string;
  naam: string;
  organisatie?: number | string;
  register_ref?: string | null;
};

export function createProject(ctx: Ctx, input: NewProject): Row {
  const orgId =
    input.organisatie === undefined ? null : findOrganisation(ctx.db, input.organisatie).id;
  if (get(ctx.db, 'SELECT 1 FROM projecten WHERE slug = ?', input.slug))
    throw conflict(`project ${input.slug} bestaat al`);
  const { lastInsertRowid } = run(
    ctx.db,
    `INSERT INTO projecten (slug, naam, organisatie_id, register_ref, aangemaakt, gewijzigd) VALUES (?, ?, ?, ?, ?, ?)`,
    input.slug,
    input.naam,
    orgId as number | null,
    input.register_ref ?? null,
    ctx.now,
    ctx.now,
  );
  logEvent(ctx, 'project.aangemaakt', { project_id: Number(lastInsertRowid) }, input);
  return findProject(ctx.db, input.slug);
}

export type ProjectPatch = {
  naam?: string;
  organisatie?: number | string | null;
  status?: (typeof PROJECT_STATUSES)[number];
  register_ref?: string | null;
};

export function patchProject(ctx: Ctx, slug: string, patch: ProjectPatch): Row {
  const project = findProject(ctx.db, slug);
  const id = Number(project.id);
  const current = get(ctx.db, 'SELECT organisatie_id FROM projecten WHERE id = ?', id);
  const orgId =
    patch.organisatie === undefined
      ? (current?.organisatie_id as number | null)
      : patch.organisatie === null
        ? null
        : Number(findOrganisation(ctx.db, patch.organisatie).id);
  const changed: Record<string, unknown> = {};
  if (patch.naam !== undefined && patch.naam !== project.naam) changed.naam = patch.naam;
  if (orgId !== current?.organisatie_id) changed.organisatie = patch.organisatie;
  if (patch.status !== undefined && patch.status !== project.status) changed.status = patch.status;
  const registerRef =
    patch.register_ref === undefined ? (project.register_ref as string | null) : patch.register_ref;
  if (registerRef !== project.register_ref)
    changed.register_ref = { van: project.register_ref, naar: registerRef };
  if (!Object.keys(changed).length) return project;
  run(
    ctx.db,
    'UPDATE projecten SET naam = ?, organisatie_id = ?, status = ?, register_ref = ?, gewijzigd = ? WHERE id = ?',
    patch.naam ?? String(project.naam),
    orgId,
    patch.status ?? String(project.status),
    registerRef,
    ctx.now,
    id,
  );
  logEvent(ctx, 'project.gewijzigd', { project_id: id }, changed);
  return findProject(ctx.db, slug);
}
