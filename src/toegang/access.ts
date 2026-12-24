import { logFor } from './taaklog.ts';
import { scopeOf, type Rol, type Scope } from './scope.ts';
import { maskeerResponse, zichtVan, type Zicht } from '../domein/verwijzingen.ts';
import { lezerVan, zietPaginaPubliek, zietTaakPubliek } from '../domein/publiek.ts';
import { z } from 'zod';
import { ROUTES } from './route-lijsten.ts';
import { persoonlijkeConceptRoutes } from './persoonlijke-concept-routes.ts';
import { inboxStand, inboxLijst, openInbox, leesInbox } from '../meldingen/inbox.ts';
import { leesVertaling } from '../taal/vertaling.ts';
import { normaliseerTaal } from '../taal/profieltaal.ts';
import { plaatsPaginaReactie, veranderReactie } from '../domein/reacties.ts';
import { taakKwestie } from '../domein/kwestie.ts';
import {
  conceptenBij,
  listConcepten,
  plaatsConcept,
  verwijderConcept,
  wijzigConcept,
} from '../domein/concepten.ts';
// The one access layer (CLAUDE.md frozen decision 4, architectuur § Inlog en rechten): what a
// person logged in with Dreamkit ID and an agent with a project token can reach under /v1.
// A separate app with its own fixed route
// list per role. The owner routes in v1.ts are never reached from here, so a route added
// there is closed to people and project tokens until ROUTES below names it and this app
// registers it. Only the owner token (app.ts) gets v1.ts.
//
// Roles. A person has a role per project (lidmaatschappen): `deelnemer` reads the project,
// reports their own task done, comments, makes tasks for themselves and asks the owner a
// question. They also write notities and ideeën of their own. A `beheerder` assigns, sets
// deadlines, closes other people's tasks and writes every kind of page. A
// project token has role `projecttoken` in its one project only: what a beheerder can do
// there, except reporting done (that is the assignee's).
//
// The eigenaar (SAM-18). The one person with the flag eigenaar (migration 006, at most one)
// is `beheerder` in every project, without a membership and whatever role a membership of his
// says: Jaap sees and manages in the app what his CLI does. The flag is read with the rest of
// the rights, at the moment allow() asks, so taking it off holds at once. Who has the flag is
// set only with the owner token (PATCH /v1/personen, v1.ts), never from this layer. Nothing
// changes for someone without the flag.
//
// Refusals, in this order, so no answer betrays what lies outside:
//   - a route not in any of this principal's lists: 404 `onbekende route …`, the same as a
//     route that does not exist;
//   - a project, page, task or person outside what this principal sees: for a person the
//     same 404 as an unknown id (no existence oracle); for a project token always the same
//     403 `dit token ziet alleen project …`, also for an id that exists nowhere;
//   - visible, but not for this role: 403.
// Visible always comes before the role: what a deelnemer does not see answers as unknown on
// every route, also on one a deelnemer does not have. A deelnemer sees no page in `concept`
// and no task under one; beheerder and project token see them.
//
// When rights are read. Nothing about rights is kept across an await: a route reads its body
// first, and only then does allow() look up who this still is and what role they have in the
// project, in the same synchronous run as the write. A request that parks its body therefore
// gets the rights of the moment the body is in, not of the moment it was opened.
//
// What leaves this layer about people is id, naam and rol: no mail addresses, Dreamkit ID
// subjects or mail preferences of others. For the same reason a person names someone else by
// numeric id only (a mail address would confirm who is a member); a project token is one of
// our own agents and may use the mail address, within its project.

import { Hono, type Context } from 'hono';
import { BIJLAGEN_UPLOAD } from '../opslag/bijlagen.ts';
import { afbeeldingRoutes, leesReactieVoor, taakBijlagenVoor } from './afbeelding-routes.ts';
import { bewaarReactieAfbeelding, controleerAfbeelding } from '../opslag/afbeeldingen.ts';
import { blank, body, KlaarMeldenBody, NoteBody } from '../api/bodies.ts';
import {
  checkDashGrant,
  checkTaskRevision,
  dashCommand,
  DASH_ROUTES,
  requireDashOwner,
  type DashPrincipal,
} from '../api/dash.ts';
import { listEscalations } from '../mail/escalations.ts';
import { all, get, tx, type Db, type Row } from '../opslag/db.ts';
import {
  forbidden,
  invalid,
  notFound,
  respondToError,
  unauthorized,
  type Refusal,
} from '../errors.ts';
import type { Ctx } from '../domein/events.ts';
import {
  createPagina,
  listPaginas,
  listVersies,
  paginaDetail,
  patchPagina,
  versieDetail,
} from '../domein/paginas.ts';
import {
  listPassages,
  patchPassage,
  replyPassage,
  searchPassageMentions,
  startPassage,
} from '../domein/passages.ts';
import { searchMentions } from '../domein/reactievermeldingen.ts';
import { volgStand, zetVolgen } from '../meldingen/volgen.ts';
import { selfMailView, ZelfMailBody } from '../mail/mailprefs.ts';
import { findPerson, listPeople, owner, patchPerson } from '../domein/people.ts';
import type { Env, Principal } from './principal.ts';
import { ALLEEN_BEHEERDER, DEELNEMER_SOORTEN, paginaWeigering } from './paginaweigering.ts';
import { bijlagenVoor, verzoekRoutes } from './verzoek-routes.ts';
import {
  createProject,
  listProjects,
  patchProject,
  projectDetail,
  withProjectUrl,
} from '../domein/projects.ts';
import {
  addComment,
  behandelUitstel,
  createTask,
  listTasks,
  patchTask,
  readTaskRow,
  taskDetail,
  transition,
  vraagUitstel,
  type Action,
  type Links,
  type TaskView,
} from '../domein/tasks.ts';
import {
  BehandelUitstelBody,
  CommentBody,
  ConceptBody,
  ConceptId,
  PlaatsConceptBody,
  EscalationQuery,
  Id,
  McpNewProject,
  NewPagina,
  NewProject,
  NewTask,
  PaginaQuery,
  PassageMentionQuery,
  PassagePatchBody,
  PassageReplyBody,
  PassageStartBody,
  PassageThreadId,
  PatchPagina,
  MentionCommentBody,
  TaskCommentBody,
  PatchProject,
  PatchTask,
  TaskQuery,
  UitstelBody,
  VraagBody,
  Versie,
  VolgenBody,
  yes,
} from '../api/v1.ts';

export type { Rol } from './scope.ts';

export { DEELNEMER_SOORTEN, paginaWeigering };
export { ROUTES, INBOX_ROUTES, ZELF_MAIL_ROUTES, PERSOON_TAAK_ROUTES } from './route-lijsten.ts';

/** The routes a principal can call at all; a person's role then depends on the project. */
function isDash(p: Principal): p is DashPrincipal {
  return p.soort === 'persoon' && p.machtiging !== undefined;
}

function reachable(p: Principal): readonly string[] {
  if (isDash(p)) return DASH_ROUTES;
  if (p.soort === 'persoon') return [...ROUTES.deelnemer, ...ROUTES.beheerder];
  if (p.soort === 'projecttoken') return ROUTES.projecttoken;
  return [];
}

const PROJECT_STATUS_PATH = '/projecten/:slug/status';
export const PROJECT_STATUS_ROUTE = `PATCH ${PROJECT_STATUS_PATH}`;
const ProjectStatus = PatchProject.pick({ status: true }).required();

const EIGEN_WERK = /^\/(?:werkversies|persoonlijke-concepten)(?:\/|$)/;

const MCP_OWNER_ROUTES: readonly string[] = ['POST /projecten'];

/**
 * Concepten (SAM-53, concepten.ts): only the eigenaar logged in to the app reaches these, like
 * PROJECT_STATUS_ROUTE; for anyone else they are an unknown route. The list is also in
 * DASH_ROUTES, for the grant of the eigenaar. No role list names them, so no
 * deelnemer, beheerder or project token ever gets near a concept. Making one is the owner
 * token's (v1.ts): the app only places, edits and deletes.
 */
export const CONCEPT_ROUTES: readonly string[] = [
  'GET /concepten',
  'PATCH /concepten/:concept',
  'POST /concepten/:concept/plaatsen',
  'POST /concepten/:concept/verwijderen',
];

const isOwnerPerson = (db: Db, p: { persoon: number; subject: string }) =>
  !!get(
    db,
    'SELECT 1 FROM personen WHERE id = ? AND subject = ? AND eigenaar = 1',
    p.persoon,
    p.subject,
  );

export function isSessionOwner(db: Db, p: Principal): boolean {
  return p.soort === 'persoon' && !isDash(p) && isOwnerPerson(db, p);
}

/**
 * The eigenaar's own Dash grant (SAM-56). Dash shows a kwestie with a Dash and a Camp mirror
 * once, so this grant reads the kwestie-sleutel of a task, like the owner token: it is the
 * same person (SAM-54). A grant whose person is no longer eigenaar reads nothing extra.
 */
function isDashOwner(db: Db, p: Principal): boolean {
  return isDash(p) && isOwnerPerson(db, p);
}

export function eigenTaak(
  t: { maker?: unknown; oorspronkelijk_voor?: unknown; toegewezen_aan?: unknown },
  actor: string,
  persoon: number,
) {
  return t.maker === actor && t.oorspronkelijk_voor === persoon && t.toegewezen_aan === persoon;
}

export const unknownRoute = (c: Context) =>
  notFound(`onbekende route ${c.req.method} ${c.req.path}`);

/** Outside what this principal sees: the unknown-id answer for a person, one 403 for a token. */
function hidden(p: Principal, unknown: string): Refusal {
  return p.soort === 'projecttoken'
    ? forbidden(`dit token ziet alleen project ${p.project}`)
    : notFound(unknown);
}

// What leaves this layer about other people.
const member = (r: Row) => ({ id: r.id, naam: r.naam, rol: r.rol });
const outsiderTask = (t: TaskView) => ({
  ...t,
  toegewezen_aan: t.toegewezen_aan && { id: t.toegewezen_aan.id, naam: t.toegewezen_aan.naam },
});

const ACTION_ROUTES: Record<string, Action> = {
  afronden: 'afronden',
  vervallen: 'vervallen',
  heropenen: 'heropenen',
};

export type AccessOptions = {
  db: Db;
  clock: () => Date;
  publicUrl: string;
  timeZone?: string;
  gerichtDelen?: boolean;
};

export type Req = {
  c: Context<Env>;
  p: Principal;
  /** Every project this principal is in, read now: for the lists. Never keep it across an await. */
  scope: () => Scope;
  /** What this principal may open, for the references in a text (SAM-124). As `scope`, read now. */
  zicht: () => Zicht;
  /**
   * Allowed in this project for this route, or the refusal; returns the role. Reads the
   * rights at the moment it is called, so call it after the body. `visible` says whether
   * this role sees the thing at all; if not, the answer is the one for an unknown id, before
   * the role is weighed.
   */
  allow: (projectId: number | undefined, unknown: string, visible?: (rol: Rol) => boolean) => Rol;
  ctx: () => Ctx;
  write: <T>(fn: () => T) => T;
};

export function accessApp({ db, clock, publicUrl, timeZone, gerichtDelen }: AccessOptions) {
  const app = new Hono<Env>().basePath('/v1');
  const links: Links = { publicUrl };
  app.onError(respondToError);
  app.notFound((c) => c.json({ error: unknownRoute(c).message }, 404));

  const listed = new Set([
    ...Object.values(ROUTES).flat(),
    ...DASH_ROUTES,
    ...MCP_OWNER_ROUTES,
    ...CONCEPT_ROUTES,
    PROJECT_STATUS_ROUTE,
    BIJLAGEN_UPLOAD,
  ]);

  /** Register one route of the lists above; a route not in any list cannot be registered. */
  const route = (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    handler: (r: Req) => Response | Promise<Response>,
  ) => {
    const key = `${method} ${path}`;
    if (!listed.has(key)) throw new Error(`access.ts: ${key} staat in geen routelijst`);
    app.on(method, path, async (c) => {
      const p = c.env.principal;
      const mcpOwnerRoute =
        c.env.mcpProjectCreate && MCP_OWNER_ROUTES.includes(key) && isSessionOwner(db, p);
      const projectStatusRoute = key === PROJECT_STATUS_ROUTE && isSessionOwner(db, p);
      const bijlagenUpload = key === BIJLAGEN_UPLOAD && isSessionOwner(db, p);
      const conceptRoute = CONCEPT_ROUTES.includes(key) && isSessionOwner(db, p);
      if (
        !mcpOwnerRoute &&
        !projectStatusRoute &&
        !bijlagenUpload &&
        !conceptRoute &&
        !reachable(p).includes(key)
      )
        throw unknownRoute(c);
      if (isDash(p)) checkDashGrant(db, p);
      const scope = () => scopeOf(db, p);
      const zicht = () => {
        const rollen = scope();
        return zichtVan(db, publicUrl, lezerVan(db, p), (project) => rollen.get(project));
      };
      const write: Req['write'] = (fn) =>
        tx(db, () => {
          if (isDash(p)) checkDashGrant(db, p);
          return fn();
        });
      const allow: Req['allow'] = (projectId, unknown, visible) => {
        // The session of app.ts, once more: the person may have been unlinked since.
        if (
          p.soort === 'persoon' &&
          !get(db, 'SELECT 1 FROM personen WHERE id = ? AND subject = ?', p.persoon, p.subject)
        )
          throw unauthorized('geen geldig token');
        const rol = projectId === undefined ? undefined : scope().get(projectId);
        if (!rol || (visible && !visible(rol))) throw hidden(p, unknown);
        if (!ROUTES[rol].includes(key)) throw forbidden(ALLEEN_BEHEERDER);
        return rol;
      };
      const ctx = (): Ctx => ({
        db,
        now: clock().toISOString(),
        timeZone,
        actor: p.actor,
        persoon: lezerVan(db, p) ?? undefined,
        gerichtDelen,
        oorsprong: isDash(p) ? 'dash' : p.soort,
        zicht: zicht(),
      });
      const answer = await handler({ c, p, scope, zicht, allow, ctx, write });
      // Every answer, so a new field or route needs no thought of its own. Only the writer's own
      // private text stays as they typed it: the editor compares it with what is on the screen.
      return EIGEN_WERK.test(path) ? answer : maskeerResponse(answer, zicht);
    });
  };

  // ------------------------------------------------------------- lookups, no oracle

  /** A path parameter; route() registers paths with a literal string, so hono cannot type them. */
  const projectFields = (p: Principal, { register_ref, ...record }: Row) =>
    isDash(p) ? { ...record, register_ref } : record;

  const param = (c: Context<Env>, name: string) => c.req.param(name) ?? '';

  const projectBySlug = (slug: string) =>
    get(db, 'SELECT id FROM projecten WHERE slug = ?', slug)?.id as number | undefined;
  const paginaRow = (id: string) =>
    get(db, 'SELECT project_id, status, soort, auteur FROM paginas WHERE id = ?', id);

  /**
   * Whether a role sees a page with this status, or a task under one (`undefined`: the task
   * hangs under no page). A deelnemer sees nothing that is still in concept.
   */
  const seesPagina = (rol: Rol, status: unknown) => rol !== 'deelnemer' || status !== 'concept';

  /** allow() for a page by id; returns its role. */
  const allowPagina = (r: Req, id: string) => {
    const row = paginaRow(id);
    return r.allow(
      row && Number(row.project_id),
      `onbekende pagina ${id}`,
      (rol) => seesPagina(rol, row!.status) && zietPaginaPubliek(db, id, lezerVan(db, r.p)),
    );
  };

  /** allow() for a task by id; returns the role and who has the task. */
  const allowTask = (r: Req, id: string) => {
    const row = readTaskRow(db, id);
    const rol = r.allow(
      row && Number(row.project_id),
      `onbekende taak ${id}`,
      (rol) => seesPagina(rol, row!.pagina_status) && zietTaakPubliek(db, id, lezerVan(db, r.p)),
    );
    return { rol, projectId: Number(row!.project_id), taak: row! };
  };

  /**
   * The person a request names. A project token may name them by mail address; a person only
   * by numeric id, so an address never confirms that someone is a member.
   */
  const personNamed = (p: Principal, ref: number | string): Row | undefined => {
    if (p.soort === 'persoon' && typeof ref !== 'number' && !/^\d+$/.test(ref)) return undefined;
    try {
      return findPerson(db, ref);
    } catch {
      return undefined;
    }
  };

  /** A person a query names, but only among the members of these projects. */
  const personAmong = (r: Req, ref: number | string, projects: number[]): number => {
    const person = personNamed(r.p, ref);
    const id = person && Number(person.id);
    const isMember =
      id !== undefined &&
      projects.length > 0 &&
      get(
        db,
        `SELECT 1 FROM lidmaatschappen WHERE persoon_id = ? AND project_id IN (${projects.map(() => '?').join(', ')})`,
        id,
        ...projects,
      );
    const isOwner =
      r.p.soort === 'persoon' && id === r.p.persoon && projects.length > 0 && id === owner(db)?.id;
    if (!isMember && !isOwner) throw hidden(r.p, `onbekende persoon ${ref}`);
    return id!;
  };

  /** What a write names besides its target must be in the same project; unknown looks the same. */
  const assigneeIn = (p: Principal, projectId: number, ref: number | string | null | undefined) => {
    if (ref == null) return;
    const person = personNamed(p, ref);
    const isMember =
      person &&
      get(
        db,
        'SELECT 1 FROM lidmaatschappen WHERE persoon_id = ? AND project_id = ?',
        Number(person.id),
        projectId,
      );
    if (!isMember) throw invalid(`${ref} is geen lid van dit project`);
  };
  const paginaIn = (p: Principal, rol: Rol, projectId: number, id: string | null | undefined) => {
    if (id == null) return;
    const row = paginaRow(id);
    if (
      !row ||
      Number(row.project_id) !== projectId ||
      !seesPagina(rol, row.status) ||
      !zietPaginaPubliek(db, id, lezerVan(db, p))
    )
      throw notFound(`onbekende pagina ${id}`);
  };

  // --------------------------------------------------------------------- projecten

  // A person's own settings belong to their session, even without project memberships.
  const self = (r: Req) => {
    const p = r.p;
    const person =
      p.soort === 'persoon' &&
      get(db, 'SELECT * FROM personen WHERE id = ? AND subject = ?', p.persoon, p.subject);
    if (!person) throw unauthorized('geen geldig token');
    return person;
  };
  const cursor = z.coerce.number().int().positive();
  route('GET', '/mijn-meldingen/stand', (r) => r.c.json(inboxStand(db, Number(self(r).id))));
  route('GET', '/mijn-meldingen', (r) => {
    const voor = cursor.default(Number.MAX_SAFE_INTEGER).parse(r.c.req.query('voor'));
    const limit = cursor.max(30).default(30).parse(r.c.req.query('limiet'));
    return r.c.json(
      inboxLijst(
        db,
        Number(self(r).id),
        voor,
        r.c.req.query('filter') === 'ongelezen',
        limit,
        r.zicht(),
      ),
    );
  });
  route('POST', '/mijn-meldingen/gelezen', async (r) => {
    const { tot } = await body(r.c, z.object({ tot: z.number().int().nonnegative() }));
    r.write(() => leesInbox(db, Number(self(r).id), tot));
    return r.c.json({ ok: true });
  });
  route('POST', '/mijn-meldingen/:id/open', (r) => {
    const id = cursor.parse(param(r.c, 'id'));
    return r.c.json({ url: r.write(() => openInbox(db, Number(self(r).id), id)) });
  });
  route('GET', '/mijn-mailinstellingen', (r) => r.c.json(selfMailView(self(r))));
  route('PATCH', '/mijn-mailinstellingen', async (r) => {
    const input = await body(r.c, ZelfMailBody);
    const person = tx(db, () =>
      patchPerson(r.ctx(), Number(self(r).id), {
        mailniveau: input.niveau,
        digest: true,
        ...(input.hervatten && { afgemeld: false }),
        ...(input.pauze_stoppen && { snooze_tot: null }),
      }),
    );
    return r.c.json(selfMailView(person));
  });

  route('GET', '/dash/mij', ({ c, p }) => {
    if (!isDash(p)) throw unknownRoute(c);
    return c.json(checkDashGrant(db, p));
  });

  route('GET', '/dash/escalaties', ({ c, p }) => {
    requireDashOwner(db, p);
    const q = EscalationQuery.parse(c.req.query());
    const records = listEscalations(db, {
      na: q.na,
      limit: q.limit,
      publicUrl,
      lezer: lezerVan(db, p),
    });
    return c.json(records.map(({ mail, soort, fout, ...record }) => record));
  });

  // ---------------------------------------------------------------------- concepten

  /** The eigenaar in the app; anyone else gets the unknown-route answer. */
  const requireConceptOwner = (r: Req) => {
    if (!isSessionOwner(db, r.p)) throw unknownRoute(r.c);
  };

  route('GET', '/concepten', (r) => {
    if (isDash(r.p)) requireDashOwner(db, r.p);
    else requireConceptOwner(r);
    return r.c.json(listConcepten(db, publicUrl, clock().toISOString(), lezerVan(db, r.p)));
  });

  route('PATCH', '/concepten/:concept', async (r) => {
    const id = ConceptId.parse(param(r.c, 'concept'));
    const { tekst, beurt } = await body(r.c, ConceptBody);
    return r.c.json(
      r.write(() => {
        requireConceptOwner(r);
        return wijzigConcept(r.ctx(), id, tekst.trim(), publicUrl, beurt);
      }),
    );
  });

  route('POST', '/concepten/:concept/plaatsen', async (r) => {
    const id = ConceptId.parse(param(r.c, 'concept'));
    const { tekst, beurt } = await body(r.c, PlaatsConceptBody);
    return r.c.json(
      r.write(() => {
        requireConceptOwner(r);
        return plaatsConcept(r.ctx(), r.p, id, tekst?.trim(), beurt);
      }),
      201,
    );
  });

  route('POST', '/concepten/:concept/verwijderen', (r) =>
    r.c.json(
      r.write(() => {
        requireConceptOwner(r);
        return verwijderConcept(r.ctx(), ConceptId.parse(param(r.c, 'concept')));
      }),
    ),
  );

  route('POST', '/projecten', async (r) => {
    const mcpProjectCreate = r.c.env.mcpProjectCreate;
    const input = await body(
      r.c,
      mcpProjectCreate ? McpNewProject : NewProject.omit({ organisatie: true }),
    );
    const project = r.write(() => {
      if (mcpProjectCreate) {
        if (!isSessionOwner(db, r.p)) throw unknownRoute(r.c);
      } else {
        requireDashOwner(db, r.p);
      }
      return createProject(r.ctx(), input);
    });
    return r.c.json(withProjectUrl(project, publicUrl), 201);
  });

  route('PATCH', '/projecten/:slug', async (r) => {
    const patch = await body(r.c, PatchProject.omit({ organisatie: true }));
    const project = r.write(() => {
      requireDashOwner(db, r.p);
      return patchProject(r.ctx(), param(r.c, 'slug'), patch);
    });
    return r.c.json(project);
  });

  route('PATCH', PROJECT_STATUS_PATH, async (r) => {
    const patch = await body(r.c, ProjectStatus);
    const project = r.write(() => {
      if (!isSessionOwner(db, r.p)) throw unknownRoute(r.c);
      return patchProject(r.ctx(), param(r.c, 'slug'), patch);
    });
    return r.c.json(projectFields(r.p, project));
  });

  route('GET', '/projecten', (r) => {
    const scope = r.scope();
    return r.c.json(
      listProjects(db, yes(r.c.req.query('alle')))
        .filter((p) => scope.has(Number(p.id)))
        .map((p) => ({ ...projectFields(r.p, p), rol: scope.get(Number(p.id)) })),
    );
  });

  route('GET', '/projecten/:slug', ({ c, p, allow }) => {
    const slug = param(c, 'slug');
    const rol = allow(projectBySlug(slug), `onbekend project ${slug}`);
    // The counts are of what this role sees: for a deelnemer without tasks under a concept.
    const detail = projectDetail(db, slug, {
      zonderConcept: !seesPagina(rol, 'concept'),
      lezer: lezerVan(db, p),
    });
    const project = {
      ...projectFields(p, detail),
      rol,
      leden: detail.leden.map(member),
      ...(gerichtDelen && p.soort === 'persoon' && { gerichtDelen: true }),
    };
    return c.json(withProjectUrl(project, publicUrl));
  });

  route('GET', '/projecten/:slug/leden', ({ c, allow }) => {
    const slug = param(c, 'slug');
    const id = projectBySlug(slug);
    allow(id, `onbekend project ${slug}`);
    return c.json(listPeople(db, id).map(member));
  });

  // ----------------------------------------------------------------------- pagina's

  route('GET', '/paginas', ({ c, p, scope: readScope, zicht: leesZicht, allow }) => {
    const q = PaginaQuery.parse(c.req.query());
    const scope = readScope();
    let projects = [...scope.keys()];
    if (q.project !== undefined) {
      const id = projectBySlug(q.project);
      allow(id, `onbekend project ${q.project}`);
      projects = [id!];
    }
    const slugs = new Map(
      all(db, 'SELECT id, slug FROM projecten').map((r) => [Number(r.id), String(r.slug)]),
    );
    const zicht = leesZicht();
    const rows = projects
      .flatMap((id) =>
        listPaginas(db, { ...q, project: slugs.get(id)!, lezer: lezerVan(db, p), zicht }).filter(
          (b) => seesPagina(scope.get(id)!, b.status),
        ),
      )
      .sort(
        (a, b) =>
          String(a.aangemaakt).localeCompare(String(b.aangemaakt)) ||
          String(a.id).localeCompare(String(b.id)),
      );
    return c.json(rows);
  });

  route('GET', '/paginas/:id', (r) => {
    const id = Id.parse(param(r.c, 'id'));
    allowPagina(r, id);
    const detail = paginaDetail(db, id);
    const bijlagen = bijlagenVoor(db, r, id, detail);
    const concepten = isSessionOwner(db, r.p)
      ? conceptenBij(db, 'pagina', id, publicUrl, clock().toISOString())
      : undefined;
    return r.c.json({ ...detail, taken: detail.taken.map(outsiderTask), ...bijlagen, concepten });
  });

  afbeeldingRoutes(db, route, allowPagina, allowTask);
  persoonlijkeConceptRoutes(db, route);

  const paginaVoorVersies = (r: Req) => {
    const id = Id.parse(param(r.c, 'id'));
    const rol = allowPagina(r, id);
    if (paginaWeigering(rol, r.p.actor, paginaRow(id)!, {}))
      throw notFound(`onbekende pagina ${id}`);
    return id;
  };

  route('GET', '/paginas/:id/versies', (r) => r.c.json(listVersies(db, paginaVoorVersies(r))));
  route('GET', '/paginas/:id/versies/:versie', (r) =>
    r.c.json(versieDetail(db, paginaVoorVersies(r), Versie.parse(param(r.c, 'versie')))),
  );

  route('GET', '/paginas/:id/passages', (r) => {
    const id = Id.parse(param(r.c, 'id'));
    allowPagina(r, id);
    return r.c.json(listPassages(db, id, r.p, r.zicht()));
  });
  route('POST', '/paginas/:id/passages', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const input = await body(r.c, PassageStartBody);
    return r.c.json(
      r.write(() => {
        allowPagina(r, id);
        return startPassage(r.ctx(), id, r.p, input);
      }),
      201,
    );
  });
  route('POST', '/paginas/:id/passages/:thread/reacties', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const input = await body(r.c, PassageReplyBody);
    return r.c.json(
      r.write(() => {
        allowPagina(r, id);
        const thread = PassageThreadId.parse(param(r.c, 'thread'));
        return replyPassage(r.ctx(), id, thread, r.p, input);
      }),
      201,
    );
  });
  route('PATCH', '/paginas/:id/passages/:thread', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const { status } = await body(r.c, PassagePatchBody);
    return r.c.json(
      r.write(() => {
        const rol = allowPagina(r, id);
        const thread = PassageThreadId.parse(param(r.c, 'thread'));
        return patchPassage(r.ctx(), id, thread, r.p, status, rol !== 'deelnemer');
      }),
    );
  });
  route('GET', '/paginas/:id/vermeldingen', (r) => {
    const id = Id.parse(param(r.c, 'id'));
    allowPagina(r, id);
    const { q, ids } = PassageMentionQuery.parse(r.c.req.query());
    return r.c.json(searchPassageMentions(db, id, r.p, q, ids));
  });

  // A deelnemer's own page is published at once: a concept he would not see himself. What he
  // embeds is weighed as he sees it, so a task under a concept is unknown to him here too.
  route('POST', '/paginas', async (r) => {
    const input = await body(r.c, NewPagina);
    const detail = r.write(() => {
      const id = projectBySlug(input.project);
      const rol = r.allow(id, `onbekend project ${input.project}`);
      const weigering = paginaWeigering(rol, r.p.actor, null, input);
      if (weigering) throw forbidden(weigering);
      const zonderConcept = !seesPagina(rol, 'concept');
      const values = zonderConcept ? { ...input, status: input.status ?? 'gepubliceerd' } : input;
      return createPagina(r.ctx(), values, { zonderConcept });
    });
    return r.c.json({ ...detail, taken: detail.taken.map(outsiderTask) }, 201);
  });

  route('PATCH', '/paginas/:id', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const patch = await body(r.c, PatchPagina);
    const detail = r.write(() => {
      const rol = allowPagina(r, id);
      const weigering = paginaWeigering(rol, r.p.actor, paginaRow(id)!, patch);
      if (weigering) throw forbidden(weigering);
      return patchPagina(r.ctx(), id, patch, { zonderConcept: !seesPagina(rol, 'concept') });
    });
    return r.c.json({ ...detail, taken: detail.taken.map(outsiderTask) });
  });

  verzoekRoutes({
    db,
    route,
    allowPagina,
    toon: (d) => ({ ...d, taken: d.taken.map(outsiderTask) }),
  });

  // ------------------------------------------------------------------------- taken

  /**
   * The kwestie-sleutel on a task, own or inherited from its page (SAM-56): only for the
   * eigenaar's Dash grant, on the list and the detail, and without `kwestie_bron`. Everyone
   * else in this layer, also the eigenaar in the app, never gets the field.
   */
  const dashKwestie = (dashOwner: boolean, taak: unknown) =>
    dashOwner ? { kwestie: taakKwestie(db, String(taak)).kwestie } : {};

  route('GET', '/taken', (r) => {
    const q = TaskQuery.parse(r.c.req.query());
    const scope = r.scope();
    let projects = [...scope.keys()];
    if (q.project !== undefined) {
      const id = projectBySlug(q.project);
      r.allow(id, `onbekend project ${q.project}`);
      projects = [id!];
    }
    const persoon = q.persoon === undefined ? undefined : personAmong(r, q.persoon, projects);
    const dashOwner = isDashOwner(db, r.p);
    return r.c.json(
      listTasks(db, {
        projects,
        lezer: lezerVan(db, r.p),
        zonderConcept: projects.filter((id) => !seesPagina(scope.get(id)!, 'concept')),
        persoon,
        pagina: q.pagina,
        status: q.status,
        alle: yes(q.alle),
      }).map((t) => ({ ...outsiderTask(t), ...dashKwestie(dashOwner, t.id) })),
    );
  });

  const detail = (id: string, rol: Rol, p: Principal) => {
    const t = taskDetail(db, id, links, lezerVan(db, p));
    return { ...outsiderTask(t), reacties: t.reacties, log: logFor(db, rol, t.log) };
  };

  route('GET', '/taken/:id', (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const { rol } = allowTask(r, id);
    const taak = {
      ...detail(id, rol, r.p),
      ...taakBijlagenVoor(db, r, id),
      ...dashKwestie(isDashOwner(db, r.p), id),
      // Whether this person follows the task (SAM-60): their own state, never someone else's.
      // Not for a project token (nobody) and not for the Dash grant (its own JSON contract).
      ...(r.p.soort === 'persoon' && !isDash(r.p) && { volgen: volgStand(db, id, r.p.persoon) }),
      // Only for the eigenaar as session owner (SAM-53): in the app and through his Claude
      // connection (SAM-54); nobody else gets the field at all.
      ...(isSessionOwner(db, r.p) && {
        concepten: conceptenBij(db, 'taak', id, publicUrl, clock().toISOString()),
      }),
    };
    const doel = normaliseerTaal(r.c.req.query('leestaal'));
    if (!doel || r.p.soort !== 'persoon') return r.c.json(taak);
    const resultaat = leesVertaling(db, id, taak, doel, clock().getTime(), r.zicht());
    if (!resultaat) return r.c.json(taak);
    const { status, bron, titel, beschrijving } = resultaat;
    return r.c.json({ ...taak, vertaling: { status, bron, titel, beschrijving } });
  });

  route('POST', '/taken', async (r) => {
    const input = await body(r.c, NewTask);
    const result = r.write(() => {
      const projectId = projectBySlug(input.project);
      const rol = r.allow(projectId, `onbekend project ${input.project}`);
      const create = () => {
        const persoon = r.p.soort === 'persoon' ? r.p.persoon : null;
        if (rol === 'deelnemer') {
          if (
            input.toegewezen_aan != null &&
            ![persoon, String(persoon)].includes(input.toegewezen_aan)
          )
            throw forbidden('je kunt alleen een taak voor jezelf aanmaken');
          input.toegewezen_aan = persoon;
        }
        assigneeIn(r.p, projectId!, input.toegewezen_aan);
        paginaIn(r.p, rol, projectId!, input.pagina);
        return createTask(r.ctx(), input);
      };
      const { id, ...notice } = isDash(r.p)
        ? dashCommand(db, r.p, r.c.req.header('Idempotency-Key'), ['aanmaken', input], create)
        : create();
      // A retry can only return the task if it is still visible.
      return { ...detail(id, allowTask(r, id).rol, r.p), ...notice };
    });
    return r.c.json(result, 201);
  });

  route('POST', '/projecten/:slug/vraag', async (r) => {
    const project = param(r.c, 'slug');
    const input = await body(r.c, VraagBody);
    const projectId = projectBySlug(project);
    const rol = r.allow(projectId, `onbekend project ${project}`);
    if (r.p.soort !== 'persoon')
      throw forbidden('alleen een deelnemer kan de eigenaar een vraag stellen');
    paginaIn(r.p, rol, projectId!, input.pagina);
    const vrager = r.p.persoon;
    const { id } = tx(db, () => createTask(r.ctx(), { ...input, project }, vrager));
    return r.c.json(detail(id, rol, r.p), 201);
  });

  route('PATCH', '/taken/:id', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const patch = await body(r.c, PatchTask);
    const result = r.write(() => {
      const { rol, projectId, taak } = allowTask(r, id);
      if (rol === 'deelnemer') {
        if (taak.maker !== r.p.actor)
          throw forbidden('alleen de maker of een beheerder kan deze taak wijzigen');
        const eigen = ['titel', 'vraag', 'beschrijving', 'deadline', 'revisie'];
        if (Object.keys(patch).some((key) => !eigen.includes(key)))
          throw forbidden(ALLEEN_BEHEERDER);
        if (
          patch.deadline !== undefined &&
          !(r.p.soort === 'persoon' && eigenTaak(taak, r.p.actor, r.p.persoon))
        )
          throw forbidden('vraag uitstel aan om de deadline van deze taak te wijzigen');
      }
      assigneeIn(r.p, projectId, patch.toegewezen_aan);
      paginaIn(r.p, rol, projectId, patch.pagina);
      if (isDash(r.p)) checkTaskRevision(r.c.req.header('If-Match'), taak.revisie);
      const notice = patchTask(r.ctx(), id, patch);
      return { ...detail(id, rol, r.p), ...notice };
    });
    return r.c.json(result);
  });

  route('POST', '/taken/:id/uitstel', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const input = await body(r.c, UitstelBody);
    const { rol, taak } = allowTask(r, id);
    if (
      r.p.soort !== 'persoon' ||
      taak.toegewezen_aan !== r.p.persoon ||
      eigenTaak(taak, r.p.actor, r.p.persoon)
    )
      throw forbidden('alleen wie de taak toegewezen kreeg kan uitstel vragen');
    tx(db, () => vraagUitstel(r.ctx(), id, input.deadline, input.tekst));
    return r.c.json(detail(id, rol, r.p));
  });

  route('POST', '/taken/:id/uitstel-behandelen', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const { verzoek, antwoord } = await body(r.c, BehandelUitstelBody);
    const result = r.write(() => {
      const { rol, taak } = allowTask(r, id);
      if (r.p.soort !== 'persoon' || owner(db)?.id !== r.p.persoon)
        throw forbidden('alleen de eigenaar kan dit uitstelverzoek behandelen');
      if (isDash(r.p)) checkTaskRevision(r.c.req.header('If-Match'), taak.revisie);
      behandelUitstel(r.ctx(), id, verzoek, antwoord);
      return detail(id, rol, r.p);
    });
    return r.c.json(result);
  });

  route('POST', '/paginas/:id/reacties', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const {
      invoer: { tekst, vermeldingen },
      afbeelding,
    } = await leesReactieVoor(db, r, MentionCommentBody);
    r.write(() => {
      allowPagina(r, id);
      controleerAfbeelding(afbeelding, isSessionOwner(db, r.p));
      const reactie = plaatsPaginaReactie(r.ctx(), id, tekst.trim(), vermeldingen);
      if (afbeelding) bewaarReactieAfbeelding(db, reactie, afbeelding);
    });
    return r.c.json({ ok: true }, 201);
  });
  for (const doel of ['paginas', 'taken'] as const)
    for (const actie of ['bewerken', 'intrekken'] as const)
      route('POST', `/${doel}/:id/reacties/:reactie/${actie}`, async (r) => {
        const id = Id.parse(param(r.c, 'id'));
        const tekst = actie === 'bewerken' ? (await body(r.c, CommentBody)).tekst.trim() : null;
        if (doel === 'paginas') allowPagina(r, id);
        else allowTask(r, id);
        tx(db, () => veranderReactie(r.ctx(), doel, id, param(r.c, 'reactie'), tekst));
        return r.c.json({ ok: true });
      });
  route('GET', '/taken/:id/vermeldingen', (r) => {
    const id = Id.parse(param(r.c, 'id'));
    allowTask(r, id);
    const { q, ids } = PassageMentionQuery.parse(r.c.req.query());
    return r.c.json(searchMentions(db, 'taken', id, q, ids));
  });
  route('GET', '/paginas/:id/reacties/vermeldingen', (r) => {
    const id = Id.parse(param(r.c, 'id'));
    allowPagina(r, id);
    const { q, ids } = PassageMentionQuery.parse(r.c.req.query());
    return r.c.json(searchMentions(db, 'paginas', id, q, ids));
  });
  route('POST', '/taken/:id/volgen', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const { volgen } = await body(r.c, VolgenBody);
    const stand = r.write(() => {
      allowTask(r, id);
      // Only people reach this route (ROUTES); the check keeps the type honest.
      if (r.p.soort !== 'persoon') throw unknownRoute(r.c);
      return zetVolgen(db, r.ctx().now, id, r.p.persoon, volgen);
    });
    return r.c.json({ taak: id, volgen: stand });
  });
  route('POST', '/taken/:id/reacties', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    // The Dash grant comments without mentions or `beurt`: its schema knows neither (422).
    const schema = isDash(r.p) ? CommentBody : TaskCommentBody;
    const { invoer, afbeelding } = await leesReactieVoor(db, r, schema);
    const { tekst, vermeldingen, beurt } = invoer as z.output<typeof TaskCommentBody>;
    const result = r.write(() => {
      const { rol, taak } = allowTask(r, id);
      const comment = () => {
        // Who is mentioned must see the task (reactievermeldingen.ts), checked in this transaction.
        controleerAfbeelding(afbeelding, isSessionOwner(db, r.p));
        const reactie = addComment(r.ctx(), id, tekst.trim(), vermeldingen, beurt);
        if (afbeelding) bewaarReactieAfbeelding(db, reactie, afbeelding);
        return { id };
      };
      if (isDash(r.p))
        dashCommand(
          db,
          r.p,
          r.c.req.header('Idempotency-Key'),
          ['reactie', id, tekst.trim()],
          () => {
            checkTaskRevision(r.c.req.header('If-Match'), taak.revisie);
            return comment();
          },
        );
      else comment();
      return detail(id, rol, r.p);
    });
    return r.c.json(result, 201);
  });

  route('POST', '/taken/:id/klaar-melden', async (r) => {
    const id = Id.parse(param(r.c, 'id'));
    const { tekst, aanleverlink } = await body(r.c, KlaarMeldenBody);
    const { rol, taak } = allowTask(r, id);
    if (rol === 'deelnemer' && (r.p.soort !== 'persoon' || taak.toegewezen_aan !== r.p.persoon))
      throw forbidden('alleen wie de taak heeft kan hem klaar melden');
    const direct =
      rol === 'deelnemer' && r.p.soort === 'persoon' && eigenTaak(taak, r.p.actor, r.p.persoon);
    tx(db, () =>
      transition(r.ctx(), id, 'klaar_melden', { tekst: blank(tekst), direct, aanleverlink }),
    );
    return r.c.json(detail(id, rol, r.p));
  });

  for (const [path, action] of Object.entries(ACTION_ROUTES))
    route('POST', `/taken/:id/${path}`, async (r) => {
      const id = Id.parse(param(r.c, 'id'));
      const { tekst } = await body(r.c, NoteBody);
      const result = r.write(() => {
        const { rol, taak } = allowTask(r, id);
        if (rol === 'deelnemer') {
          const toegestaan =
            action === 'vervallen'
              ? taak.maker === r.p.actor
              : r.p.soort === 'persoon' && eigenTaak(taak, r.p.actor, r.p.persoon);
          if (!toegestaan) throw forbidden(ALLEEN_BEHEERDER);
        }
        if (rol !== 'projecttoken' && action === 'vervallen' && !blank(tekst))
          throw invalid('zeg waarom de taak vervalt');
        if (isDash(r.p)) checkTaskRevision(r.c.req.header('If-Match'), taak.revisie);
        transition(r.ctx(), id, action, { tekst: blank(tekst) });
        return detail(id, rol, r.p);
      });
      return r.c.json(result);
    });

  return app;
}
