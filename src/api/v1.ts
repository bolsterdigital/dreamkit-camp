import { plaatsPaginaReactie, veranderReactie } from '../domein/reacties.ts';
// The /v1 routes: everything the owner token can do (SAM-1). The token check and the
// actor live in app.ts; every write here runs in one transaction and leaves an event.
// Only the owner reaches this app. People and project tokens get access.ts, which has a
// fixed route list per role (CLAUDE.md, frozen decision 4): a route added here is closed to
// them until that list names it.

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  blank,
  body,
  IsoDate,
  KlaarMeldenBody,
  NoteBody,
  PersonRef,
  ReactieTekst,
  Text,
  Title,
  VRAAG_INVOER_MAX,
  VRAAG_MAX,
  VRAAG_TE_LANG,
  WebUrl,
} from './bodies.ts';
import {
  BIJLAGE_PATH,
  BIJLAGEN_PATH,
  SCREENSHOTS_PATH,
  bewaarBijlage,
  downloadBijlage,
  leesBijlage,
  leesScreenshot,
  listBijlagen,
} from '../opslag/bijlagen.ts';
import {
  TAAK_BIJLAGEN,
  TAAK_BIJLAGE,
  bewaarTaakAfbeelding,
  downloadTaakAfbeelding,
  downloadReactieAfbeelding,
  listTaakBijlagen,
  reactieAfbeeldingPad,
  leesReactie,
  bewaarReactieAfbeelding,
} from '../opslag/afbeeldingen.ts';
import {
  conceptenBij,
  listConcepten,
  maakConcept,
  plaatsConcept,
  verwijderConcept,
  wijzigConcept,
} from '../domein/concepten.ts';
import { PubliekBody, lezerVan, eisPaginaPubliek, eisTaakPubliek } from '../domein/publiek.ts';
import { tx, type Db } from '../opslag/db.ts';
import { conflict, invalid, notFound } from '../errors.ts';
import { listEscalations } from '../mail/escalations.ts';
import { leesbudget, maskeerResponse, zichtVan } from '../domein/verwijzingen.ts';
import { listMeldingen, ownerId } from '../meldingen/meldingen.ts';
import { zetVolgen } from '../meldingen/volgen.ts';
import { searchMentions } from '../domein/reactievermeldingen.ts';
import { Kwestie, metPaginaKwestie, metTaakKwestie, zetKwestie } from '../domein/kwestie.ts';
import { BEURTEN } from '../domein/aan-zet.ts';
import type { Env } from '../toegang/principal.ts';
import { listEvents, type Ctx } from '../domein/events.ts';
import {
  createPagina,
  findPagina,
  listPaginas,
  PAGINA_SOORTEN,
  PAGINA_STATUSES,
  paginaDetail,
  patchPagina,
  listVersies,
  versieDetail,
} from '../domein/paginas.ts';
import {
  bevestigSamenvatting,
  HOE_VAAK,
  VERZOEK_STATUSSEN,
  VERZOEK_TYPES,
  zetSamenvatting,
  zetSteun,
  zetVerzoekStatus,
} from '../domein/verzoeken.ts';
import {
  listPassages,
  patchPassage,
  replyPassage,
  searchPassageMentions,
  startPassage,
} from '../domein/passages.ts';
import {
  createOrganisation,
  patchOrganisation,
  createPerson,
  Email,
  findPerson,
  importProfile,
  listOrganisations,
  listPeople,
  MAILNIVEAUS,
  patchPerson,
  personView,
  removeMember,
  ROLLEN,
  setMember,
  unlinkPerson,
} from '../domein/people.ts';
import {
  createProject,
  findProject,
  listProjects,
  patchProject,
  projectDetail,
  PROJECT_STATUSES,
  RegisterRef,
  Slug,
  withProjectUrl,
} from '../domein/projects.ts';
import {
  ACTIONS,
  addComment,
  createTask,
  findTask,
  HERINNEREN,
  listTasks,
  patchTask,
  taskDetail,
  TASK_STATUSES,
  transition,
  type Action,
} from '../domein/tasks.ts';

export type V1Options = {
  db: Db;
  clock: () => Date;
  publicUrl: string;
  timeZone?: string;
  gerichtDelen?: boolean;
};

const Naam = z.string().trim().min(1, 'mag niet leeg zijn').max(200);
const OrgRef = z.union([z.number().int().positive(), Naam]);
export const Id = z.string().regex(/^[0-9a-f]{7}$/, 'id is 7 hex-tekens');
const Links = z.array(WebUrl).max(20);

export const NewOrganisation = z.object({ naam: Naam }).strict();
export const PatchOrganisation = z.object({ opening: z.boolean() }).strict();
export const NewProject = z
  .object({
    slug: Slug,
    naam: Naam,
    organisatie: OrgRef.optional(),
    register_ref: RegisterRef.nullable().optional(),
  })
  .strict();
export const McpNewProject = NewProject.pick({ slug: true, naam: true });
export const PatchProject = z
  .object({
    naam: Naam.optional(),
    organisatie: OrgRef.nullable().optional(),
    status: z.enum(PROJECT_STATUSES).optional(),
    register_ref: RegisterRef.nullable().optional(),
  })
  .strict();
export const NewPerson = z.object({ naam: Naam, email: Email }).strict();
export const PatchPerson = z
  .object({
    naam: Naam.optional(),
    email: Email.optional(),
    digest: z.boolean().optional(),
    mailniveau: z.enum(MAILNIVEAUS).optional(),
    snooze_tot: IsoDate.nullable().optional(),
    afgemeld: z.boolean().optional(),
    eigenaar: z.boolean().optional(),
  })
  .strict();
const ProfileImport = z
  .object({
    subject: z.string().min(1).max(255),
    locale: z.string().nullable(),
    gezien_op: z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString()),
    email: Email.optional(),
  })
  .strict();

export const MemberBody = z.object({ rol: z.enum(ROLLEN).default('deelnemer') }).strict();
export const Soort = z.enum(PAGINA_SOORTEN);
/** The fixed questions of a verzoek (SAM-96); which ones are required is verzoeken.ts's. */
const Vraag = z.string().trim().max(5000, 'is te lang: hooguit 5.000 tekens');
export const VerzoekVeldenBody = z
  .object({
    type: z.enum(VERZOEK_TYPES),
    doel: Vraag.optional(),
    nu: Vraag.optional(),
    plek: WebUrl.optional(),
    hoe_vaak: z
      .object({ frequentie: z.enum(HOE_VAAK).optional(), wie: Vraag.optional() })
      .strict()
      .optional(),
    voor: z
      .object({ datum: IsoDate, reden: Vraag.pipe(z.string().min(1, 'zeg waarom die datum')) })
      .strict()
      .optional(),
  })
  .strict();
export const NewPagina = z
  .object({
    project: Slug,
    soort: Soort.optional(),
    titel: Title,
    tekst: Text.optional(),
    klaar_als: Text.optional(),
    status: z.enum(PAGINA_STATUSES).optional(),
    bericht_aan: z.array(z.number().int().positive()).max(100).optional(),
    publiek: PubliekBody.optional(),
    deelactie: z.uuid().optional(),
    verzoek: VerzoekVeldenBody.optional(),
  })
  .strict();
export const VerzoekStatusBody = z
  .object({ status: z.enum(VERZOEK_STATUSSEN), reden: ReactieTekst.optional() })
  .strict();
export const SamenvattingBody = z.object({ tekst: Text }).strict();
export const BevestigBody = z.object({ samenvatting_op: z.string().min(1).max(40) }).strict();
export const SteunBody = z.object({ steun: z.boolean() }).strict();
export const PatchPagina = NewPagina.omit({ project: true, deelactie: true })
  .partial()
  .extend({
    // The `gewijzigd` of the version the writer loaded: another one is a 409, nothing saved.
    gewijzigd: z.string().max(40).optional(),
  })
  .strict();
export const Versie = z
  .string()
  .regex(/^[1-9]\d{0,15}$/, 'versie is een getal')
  .transform(Number);
export const PaginaQuery = z
  .object({
    project: Slug.optional(),
    soort: Soort.optional(),
    activiteit: z.literal('1').optional(),
    verzoek_status: z.enum(VERZOEK_STATUSSEN).optional(),
  })
  .strict();
/** What a task asks, in one line (SAM-141); null or left out shows the title. */
const taakVraag = (max: number) =>
  z
    .string()
    .trim()
    .min(1, 'mag niet leeg zijn')
    .max(max, VRAAG_TE_LANG)
    .regex(/^[^\r\n\u2028\u2029]*$/, 'past op één regel')
    .describe(
      `Wat je van de toegewezene vraagt, in één regel van hooguit ${VRAAG_MAX} tekens; dit leest hij op zijn lijst. Verplicht als een agent een taak aan iemand toewijst.`,
    );
export const TaakVraag = taakVraag(VRAAG_MAX);
export const NewTask = z
  .object({
    project: Slug,
    titel: Title,
    vraag: TaakVraag.nullish(),
    beschrijving: Text.optional(),
    links: Links.optional(),
    toegewezen_aan: PersonRef.nullish(),
    deadline: IsoDate.nullish(),
    pagina: Id.nullish(),
    herinneren: z.enum(HERINNEREN).optional(),
  })
  .strict();
export const VraagBody = NewTask.pick({
  titel: true,
  vraag: true,
  beschrijving: true,
  pagina: true,
  deadline: true,
}).strict();
export const PatchTask = NewTask.omit({ project: true })
  .partial()
  .extend({
    // patchTask counts the question itself, with the hidden references back in it.
    vraag: taakVraag(VRAAG_INVOER_MAX).nullish(),
    revisie: z.number().int().positive().optional(),
  })
  .strict();
export const UitstelBody = z.object({ deadline: IsoDate, tekst: Text.trim().min(1) }).strict();
export const BehandelUitstelBody = z
  .object({ verzoek: z.number().int().positive(), antwoord: ReactieTekst.min(1).optional() })
  .strict();
export const CommentBody = z.object({ tekst: ReactieTekst.min(1, 'mag niet leeg zijn') }).strict();
/** An edit of a comment or a concept: its length counts as it is stored (begrensReactie). */
export const BewerkReactieBody = z
  .object({
    tekst: Text.trim()
      .min(1, 'mag niet leeg zijn')
      .describe('De hele nieuwe tekst, hooguit 10.000 tekens zoals hij wordt opgeslagen.'),
  })
  .strict();
/** Follow a task or not (SAM-60, volgen.ts): the caller's own choice. */
export const VolgenBody = z.object({ volgen: z.boolean() }).strict();
/**
 * A reaction under a task (SAM-58) or a page (SAM-66), with whom it mentions
 * (reactievermeldingen.ts).
 */
export const MentionCommentBody = CommentBody.extend({
  vermeldingen: z.array(z.number().int().positive()).max(100).optional(),
}).strict();
/** Whether a comment under a task asks something or only reports (SAM-141, aan-zet.ts). */
export const BeurtKeuze = z
  .enum(BEURTEN)
  .describe(
    'vraagt: de ander is daarna aan zet; meldt: alleen ter informatie, de beurt blijft waar hij ligt',
  );
export const TaskCommentBody = MentionCommentBody.extend({ beurt: BeurtKeuze.optional() }).strict();
export const PassageReplyBody = z
  .object({
    tekst: ReactieTekst.min(1, 'mag niet leeg zijn'),
    vermeldingen: z.array(z.number().int().positive()).max(100).optional(),
  })
  .strict();
export const PassageStartBody = PassageReplyBody.extend({
  citaat: Text.refine((s) => s.trim(), 'mag niet leeg zijn'),
  voor: z.string().max(80).optional(),
  na: z.string().max(80).optional(),
  versie: z.string().min(1).max(40),
});
export const PassagePatchBody = z
  .object({ status: z.enum(['open', 'opgelost', 'gearchiveerd']) })
  .strict();
// Concepten (SAM-53, concepten.ts) are for the owner as well: `concept: true` sets a reaction
// ready instead of placing it. Only these owner variants accept the field.
export const OwnerMentionCommentBody = MentionCommentBody.extend({
  concept: z.boolean().optional(),
}).strict();
export const OwnerTaskCommentBody = OwnerMentionCommentBody.extend({
  beurt: BeurtKeuze.optional(),
}).strict();
export const OwnerPassageReplyBody = PassageReplyBody.extend({
  concept: z.boolean().optional(),
}).strict();
/** A concept (SAM-53) mentions nobody: who places it, mentions (SAM-58, SAM-66). */
function geenVermeldingInConcept(vermeldingen?: readonly number[]) {
  if (vermeldingen?.length)
    throw invalid('een concept vermeldt niemand: vermeld bij het plaatsen', 'vermeldingen');
}
export const ConceptBody = BewerkReactieBody.extend({ beurt: BeurtKeuze.optional() }).strict();
export const PlaatsConceptBody = z
  .object({
    tekst: BewerkReactieBody.shape.tekst.optional(),
    beurt: BeurtKeuze.optional(),
  })
  .strict();
export const ConceptId = z
  .string()
  .regex(/^[1-9]\d{0,15}$/, 'concept-id is een positief geheel getal')
  .transform(Number)
  .pipe(z.number().int().positive());
export const PassageThreadId = z
  .string()
  .regex(/^[1-9]\d*$/, 'thread-id is een positief geheel getal')
  .transform(Number)
  .pipe(z.number().int().positive());
export const PassageMentionQuery = z
  .object({
    q: z.string().trim().max(100).default(''),
    ids: z
      .string()
      .max(1700)
      .regex(/^[1-9]\d*(?:,[1-9]\d*)*$/, 'ids zijn positieve gehele getallen')
      .transform((ids) => ids.split(',').map(Number))
      .pipe(z.array(z.number().int().positive()).max(100))
      .optional(),
  })
  .strict();

export const TaskQuery = z
  .object({
    project: Slug.optional(),
    persoon: z.string().min(1).optional(),
    pagina: Id.optional(),
    status: z.enum(TASK_STATUSES).optional(),
    alle: z.enum(['0', '1', 'true', 'false']).optional(),
  })
  .strict();

// The kwestie-sleutel (SAM-52, kwestie.ts) is for the owner token only: these variants are
// what v1.ts and the MCP tools accept. access.ts keeps the schemas above, which refuse the
// field, so no person or project token sets or filters on it.
export const OwnerNewTask = NewTask.extend({ kwestie: Kwestie.nullish() }).strict();
export const OwnerPatchTask = PatchTask.extend({ kwestie: Kwestie.nullable().optional() }).strict();
export const OwnerNewPagina = NewPagina.extend({ kwestie: Kwestie.nullish() }).strict();
export const OwnerPatchPagina = PatchPagina.extend({
  kwestie: Kwestie.nullable().optional(),
}).strict();
export const OwnerTaskQuery = TaskQuery.extend({ kwestie: Kwestie.optional() }).strict();
export const EscalationQuery = z
  .object({
    na: z
      .string()
      .regex(/^\d{1,15}$/, 'na is een gebeurtenis-id')
      .transform(Number)
      .optional(),
    limit: z
      .string()
      .regex(/^[1-9]\d{0,2}$/, 'limit is een getal van 1 tot 500')
      .transform(Number)
      .pipe(z.number().max(500))
      .optional(),
  })
  .strict();
/**
 * The same cursor as the escalations: an event id (meldingen.ts). `paginas=1` also gives
 * meldingen about a page (url /b/…, `taak` null), such as a passage reaction on a page with a
 * kwestie: opt-in, because the push timer accepts only task links.
 */
export const MeldingQuery = EscalationQuery.extend({
  paginas: z.enum(['0', '1', 'true', 'false']).optional(),
}).strict();
export const EventQuery = z
  .object({
    project: Slug.optional(),
    pagina: Id.optional(),
    taak: Id.optional(),
    persoon: z.string().min(1).optional(),
    limit: z
      .string()
      .regex(/^[1-9]\d{0,3}$/, 'limit is een getal van 1 tot 1000')
      .transform(Number)
      .pipe(z.number().max(1000))
      .optional(),
  })
  .strict();

export const yes = (v: string | undefined) => v === '1' || v === 'true';

/** URL path segments for the transitions: /v1/taken/:id/klaar-melden etc. */
export const ACTION_PATHS = Object.fromEntries(
  (Object.keys(ACTIONS) as Action[]).map((a) => [a.replace('_', '-'), a]),
) as Record<string, Action>;

export function v1App(opts: V1Options) {
  const { db, clock, publicUrl, timeZone } = opts;
  const app = new Hono<Env>();
  const links = { publicUrl };

  const lezer = (c: Context<Env>) => lezerVan(db, c.env.principal);
  // The owner token reads every project, also what is in concept, but not what is shared with
  // others by name.
  const budgetten = new WeakMap<Context, ReturnType<typeof leesbudget>>();
  const zicht = (c: Context<Env>) => {
    const budget = budgetten.get(c) ?? leesbudget();
    budgetten.set(c, budget);
    return { ...zichtVan(db, publicUrl, lezer(c), () => 'beheerder', budget), eigenaar: true };
  };
  app.use('*', async (c, next) => {
    await next();
    c.res = await maskeerResponse(c.res, () => zicht(c));
  });
  const doelGuard = (c: Context<Env>) => {
    const id = c.req.param('id');
    if (!id || !Id.safeParse(id).success) return;
    if (c.req.routePath.includes('/paginas/:id')) eisPaginaPubliek(db, id, lezer(c));
    if (c.req.routePath.includes('/taken/:id')) eisTaakPubliek(db, id, lezer(c));
  };
  for (const doel of ['paginas', 'taken']) {
    for (const suffix of ['', '/*'])
      app.use(`/${doel}/:id${suffix}`, async (c, next) => {
        doelGuard(c);
        await next();
      });
  }

  /** Run a write in one transaction with this request's actor and moment. */
  const write = <T>(c: Context<Env>, fn: (ctx: Ctx) => T): T =>
    tx(db, () => {
      doelGuard(c);
      return fn({
        db,
        now: clock().toISOString(),
        timeZone,
        actor: c.env.principal.actor,
        persoon: lezerVan(db, c.env.principal) ?? undefined,
        gerichtDelen: opts.gerichtDelen,
        oorsprong: c.env.principal.soort,
        zicht: zicht(c),
      });
    });

  // ------------------------------------------------------------------ organisaties

  app.get('/organisaties', (c) => c.json(listOrganisations(db)));
  app.post('/organisaties', async (c) => {
    const input = await body(c, NewOrganisation);
    return c.json(
      write(c, (ctx) => createOrganisation(ctx, input.naam)),
      201,
    );
  });
  // Decides whether text of tasks leaves Camp: the owner token only, like the rest of this file.
  app.patch('/organisaties/:id{[0-9]+}', async (c) => {
    const input = await body(c, PatchOrganisation);
    return c.json(write(c, (ctx) => patchOrganisation(ctx, Number(c.req.param('id')), input)));
  });

  // --------------------------------------------------------------------- projecten

  app.get('/projecten', (c) => c.json(listProjects(db, yes(c.req.query('alle')))));
  app.post('/projecten', async (c) => {
    const input = await body(c, NewProject);
    const project = write(c, (ctx) => createProject(ctx, input));
    return c.json(withProjectUrl(project, publicUrl), 201);
  });
  app.get('/projecten/:slug', (c) =>
    c.json(withProjectUrl(projectDetail(db, c.req.param('slug'), { lezer: lezer(c) }), publicUrl)),
  );
  app.patch('/projecten/:slug', async (c) => {
    const patch = await body(c, PatchProject);
    return c.json(write(c, (ctx) => patchProject(ctx, c.req.param('slug'), patch)));
  });

  // ------------------------------------------------------------------------- leden

  const projectId = (slug: string) => Number(findProject(db, slug).id);
  app.get('/projecten/:slug/leden', (c) => c.json(listPeople(db, projectId(c.req.param('slug')))));
  app.put('/projecten/:slug/leden/:persoon', async (c) => {
    const { rol } = await body(c, MemberBody);
    return c.json(
      write(c, (ctx) =>
        setMember(ctx, projectId(c.req.param('slug')), c.req.param('persoon'), rol),
      ),
    );
  });
  app.delete('/projecten/:slug/leden/:persoon', (c) => {
    write(c, (ctx) => removeMember(ctx, projectId(c.req.param('slug')), c.req.param('persoon')));
    return c.body(null, 204);
  });

  // ---------------------------------------------------------------------- personen

  app.get('/personen', (c) => c.json(listPeople(db)));
  app.post('/personen', async (c) => {
    const input = await body(c, NewPerson);
    return c.json(personView(write(c, (ctx) => createPerson(ctx, input))), 201);
  });
  app.get('/personen/:persoon', (c) => c.json(personView(findPerson(db, c.req.param('persoon')))));
  app.patch('/personen/:persoon', async (c) => {
    const patch = await body(c, PatchPerson);
    return c.json(personView(write(c, (ctx) => patchPerson(ctx, c.req.param('persoon'), patch))));
  });

  app.post('/personen/:persoon/ontkoppelen', (c) =>
    c.json(personView(write(c, (ctx) => unlinkPerson(ctx, c.req.param('persoon'))))),
  );

  app.put('/personen/:persoon/profieltaal', async (c) => {
    const id = z
      .string()
      .regex(/^[1-9]\d*$/, 'persoon is een numeriek ID')
      .transform(Number)
      .pipe(z.number().int())
      .parse(c.req.param('persoon'));
    const profiel = await body(c, ProfileImport);
    return c.json(
      write(c, (ctx) =>
        importProfile(ctx, id, {
          subject: profiel.subject,
          locale: profiel.locale,
          gezienOp: profiel.gezien_op,
          email: profiel.email,
        }),
      ),
    );
  });

  // ----------------------------------------------------------------------- pagina's

  const pagina = <T extends object>(p: T) => metPaginaKwestie(db, p);
  const taak = <T extends object>(t: T) => metTaakKwestie(db, t);

  app.get('/paginas', (c) =>
    c.json(
      listPaginas(db, {
        ...PaginaQuery.parse(c.req.query()),
        lezer: lezer(c),
        zicht: zicht(c),
      }).map((p) => pagina(p)),
    ),
  );
  app.post('/paginas', async (c) => {
    const { kwestie, ...input } = await body(c, OwnerNewPagina);
    const detail = write(c, (ctx) => {
      const made = createPagina(ctx, input);
      if (kwestie) zetKwestie(ctx, 'pagina', String((made as { id?: unknown }).id), kwestie);
      return made;
    });
    return c.json(pagina(detail), 201);
  });
  app.get('/paginas/:id', (c) => {
    const id = Id.parse(c.req.param('id'));
    return c.json({
      ...pagina(paginaDetail(db, id)),
      bijlagen: listBijlagen(db, id),
      concepten: conceptenBij(db, 'pagina', id, publicUrl, clock().toISOString()),
    });
  });
  app.post(BIJLAGEN_PATH, async (c) => {
    const id = Id.parse(c.req.param('id'));
    const bijlage = await leesBijlage(c);
    return c.json(write(c, (ctx) => bewaarBijlage(ctx, id, bijlage)));
  });
  app.post(SCREENSHOTS_PATH, async (c) => {
    const id = Id.parse(c.req.param('id'));
    findPagina(db, id);
    const bestand = await leesScreenshot(c, true);
    return c.json(write(c, (ctx) => bewaarBijlage(ctx, id, bestand, true)));
  });
  app.get(BIJLAGE_PATH, (c) => {
    const id = Id.parse(c.req.param('id'));
    findPagina(db, id);
    return downloadBijlage(db, id, Versie.parse(c.req.param('bijlage')), c.req.raw);
  });
  app.patch('/paginas/:id', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const { kwestie, ...patch } = await body(c, OwnerPatchPagina);
    const detail = write(c, (ctx) => {
      // The key alone is no edit of the page: no new version, no conflict for a writer.
      const changed = Object.keys(patch).length ? patchPagina(ctx, id, patch) : null;
      if (kwestie !== undefined) zetKwestie(ctx, 'pagina', id, kwestie);
      return changed ?? paginaDetail(ctx.db, id);
    });
    return c.json(pagina(detail));
  });
  // Verzoeken (SAM-96, verzoeken.ts). The answer is the page, as after a PATCH. With the owner
  // token, supporting is the owner's own choice, like following a task.
  const verzoekRoute = <S extends z.ZodType>(
    pad: string,
    schema: S,
    doe: (ctx: Ctx, id: string, invoer: z.output<S>) => unknown,
  ) =>
    app.post(`/paginas/:id/${pad}`, async (c) => {
      const id = Id.parse(c.req.param('id'));
      const invoer = await body(c, schema);
      return c.json(
        pagina(
          write(c, (ctx) => {
            doe(ctx, id, invoer);
            return paginaDetail(ctx.db, id);
          }),
        ),
      );
    });
  verzoekRoute('verzoek-status', VerzoekStatusBody, (ctx, id, b) =>
    zetVerzoekStatus(ctx, id, b, { eigenaar: true }),
  );
  verzoekRoute('samenvatting', SamenvattingBody, (ctx, id, b) => zetSamenvatting(ctx, id, b.tekst));
  verzoekRoute('bevestigen', BevestigBody, (ctx, id, b) =>
    bevestigSamenvatting(ctx, id, b.samenvatting_op),
  );
  verzoekRoute('steun', SteunBody, (ctx, id, b) => {
    const persoon = ownerId(db);
    if (persoon === null) throw conflict('er is geen eigenaar die het verzoek kan steunen');
    zetSteun(ctx, id, persoon, b.steun);
  });
  // Earlier versions of the text, for restoring one with the CLI. Not in the app yet (later).
  app.get('/paginas/:id/versies', (c) => c.json(listVersies(db, Id.parse(c.req.param('id')))));
  app.get('/paginas/:id/versies/:versie', (c) =>
    c.json(versieDetail(db, Id.parse(c.req.param('id')), Versie.parse(c.req.param('versie')))),
  );
  app.get('/paginas/:id/passages', (c) =>
    c.json(listPassages(db, Id.parse(c.req.param('id')), c.env.principal, zicht(c))),
  );
  app.post('/paginas/:id/passages', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const input = await body(c, PassageStartBody);
    return c.json(
      write(c, (ctx) => startPassage(ctx, id, c.env.principal, input)),
      201,
    );
  });
  app.post('/paginas/:id/passages/:thread/reacties', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const thread = PassageThreadId.parse(c.req.param('thread'));
    const { concept, ...input } = await body(c, OwnerPassageReplyBody);
    if (concept) {
      if (input.vermeldingen?.length)
        throw invalid('een concept vermeldt niemand: vermeld bij het plaatsen', 'vermeldingen');
      const doel = { soort: 'passage', pagina: id, gesprek: thread } as const;
      return c.json(
        write(c, (ctx) => maakConcept(ctx, doel, input.tekst, publicUrl)),
        201,
      );
    }
    return c.json(
      write(c, (ctx) => replyPassage(ctx, id, thread, c.env.principal, input)),
      201,
    );
  });
  app.patch('/paginas/:id/passages/:thread', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const thread = PassageThreadId.parse(c.req.param('thread'));
    const { status } = await body(c, PassagePatchBody);
    return c.json(write(c, (ctx) => patchPassage(ctx, id, thread, c.env.principal, status, true)));
  });
  app.get('/paginas/:id/vermeldingen', (c) => {
    const id = Id.parse(c.req.param('id'));
    const { q, ids } = PassageMentionQuery.parse(c.req.query());
    return c.json(searchPassageMentions(db, id, c.env.principal, q, ids));
  });

  // ------------------------------------------------------------------------- taken

  const detail = (id: string, c: Context<Env>) => ({
    ...taak(taskDetail(db, id, links, lezer(c))),
    bijlagen: listTaakBijlagen(db, id),
    concepten: conceptenBij(db, 'taak', id, publicUrl, clock().toISOString()),
  });
  app.get('/taken', (c) => {
    const q = OwnerTaskQuery.parse(c.req.query());
    return c.json(
      listTasks(db, {
        project: q.project,
        lezer: lezer(c),
        persoon: q.persoon === undefined ? undefined : Number(findPerson(db, q.persoon).id),
        pagina: q.pagina,
        status: q.status,
        alle: yes(q.alle),
        kwestie: q.kwestie,
      }).map((t) => taak(t)),
    );
  });
  app.post('/taken', async (c) => {
    const { kwestie, ...input } = await body(c, OwnerNewTask);
    const { id, ...notice } = write(c, (ctx) => {
      const made = createTask(ctx, input);
      if (kwestie) zetKwestie(ctx, 'taak', made.id, kwestie);
      return made;
    });
    return c.json({ ...detail(id, c), ...notice }, 201);
  });
  app.get('/taken/:id', (c) => c.json(detail(Id.parse(c.req.param('id')), c)));
  app.patch('/taken/:id', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const { kwestie, ...patch } = await body(c, OwnerPatchTask);
    const notice = write(c, (ctx) => {
      // The key alone is no edit of the task: also on a closed one, without a new revision.
      const result = Object.keys(patch).length ? patchTask(ctx, id, patch) : undefined;
      if (kwestie !== undefined) zetKwestie(ctx, 'taak', id, kwestie);
      return result;
    });
    return c.json({ ...detail(id, c), ...notice });
  });
  app.post('/paginas/:id/reacties', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const {
      invoer: { tekst, concept, vermeldingen },
      afbeelding,
    } = await leesReactie(c, OwnerMentionCommentBody, true);
    if (concept) {
      if (afbeelding) throw invalid('een conceptreactie kan nog geen afbeelding bevatten');
      geenVermeldingInConcept(vermeldingen);
      const doel = { soort: 'pagina', pagina: id } as const;
      return c.json(
        write(c, (ctx) => maakConcept(ctx, doel, tekst, publicUrl)),
        201,
      );
    }
    write(c, (ctx) => {
      const reactie = plaatsPaginaReactie(ctx, id, tekst, vermeldingen);
      if (afbeelding) bewaarReactieAfbeelding(db, reactie, afbeelding);
    });
    return c.json({ ok: true }, 201);
  });
  app.get('/paginas/:id/reacties/vermeldingen', (c) => {
    const id = Id.parse(c.req.param('id'));
    const { q, ids } = PassageMentionQuery.parse(c.req.query());
    return c.json(searchMentions(db, 'paginas', id, q, ids));
  });
  for (const doel of ['paginas', 'taken'] as const)
    for (const actie of ['bewerken', 'intrekken'] as const)
      app.post(`/${doel}/:id/reacties/:reactie/${actie}`, async (c) => {
        const id = Id.parse(c.req.param('id'));
        const tekst = actie === 'bewerken' ? (await body(c, BewerkReactieBody)).tekst : null;
        write(c, (ctx) => veranderReactie(ctx, doel, id, c.req.param('reactie'), tekst));
        return c.json({ ok: true });
      });
  app.post('/taken/:id/reacties', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const {
      invoer: { tekst, concept, vermeldingen, beurt },
      afbeelding,
    } = await leesReactie(c, OwnerTaskCommentBody, true);
    if (concept) {
      if (afbeelding) throw invalid('een conceptreactie kan nog geen afbeelding bevatten');
      geenVermeldingInConcept(vermeldingen);
      const doel = { soort: 'taak', taak: id } as const;
      return c.json(
        write(c, (ctx) => maakConcept(ctx, doel, tekst, publicUrl, beurt)),
        201,
      );
    }
    write(c, (ctx) => {
      const reactie = addComment(ctx, id, tekst, vermeldingen, beurt);
      if (afbeelding) bewaarReactieAfbeelding(db, reactie, afbeelding);
    });
    return c.json(detail(id, c), 201);
  });
  app.post(TAAK_BIJLAGEN, async (c) => {
    const id = Id.parse(c.req.param('id'));
    findTask(db, id);
    const bestand = await leesScreenshot(c, true);
    return c.json(write(c, (ctx) => bewaarTaakAfbeelding(ctx, id, bestand)));
  });
  app.get(TAAK_BIJLAGE, (c) => {
    const id = Id.parse(c.req.param('id'));
    findTask(db, id);
    return downloadTaakAfbeelding(db, id, Versie.parse(c.req.param('bijlage')), c.req.raw);
  });
  for (const doel of ['taken', 'paginas'] as const) {
    app.get(reactieAfbeeldingPad(doel), (c) => {
      const id = Id.parse(c.req.param('id'));
      if (doel === 'taken') findTask(db, id);
      else findPagina(db, id);
      return downloadReactieAfbeelding(
        db,
        doel,
        id,
        Versie.parse(c.req.param('reactie')),
        c.req.raw,
      );
    });
  }
  app.get('/taken/:id/vermeldingen', (c) => {
    const id = Id.parse(c.req.param('id'));
    const { q, ids } = PassageMentionQuery.parse(c.req.query());
    return c.json(searchMentions(db, 'taken', id, q, ids));
  });
  // Following (SAM-60, volgen.ts). With the owner token it is the owner's own choice: his CLI
  // and his agents act for him, as everywhere in this app.
  app.post('/taken/:id/volgen', async (c) => {
    const id = Id.parse(c.req.param('id'));
    const { volgen } = await body(c, VolgenBody);
    const stand = write(c, (ctx) => {
      findTask(db, id);
      const persoon = ownerId(db);
      if (persoon === null) throw conflict('er is geen eigenaar die de taak kan volgen');
      return zetVolgen(db, ctx.now, id, persoon, volgen);
    });
    return c.json({ taak: id, volgen: stand });
  });

  // --------------------------------------------------------------------- concepten

  // Reactions set ready for the owner (SAM-53, concepten.ts): the list for Dash, and placing,
  // editing and deleting one. Whoever places it becomes its writer.
  app.get('/concepten', (c) =>
    c.json(listConcepten(db, publicUrl, clock().toISOString(), lezer(c))),
  );
  app.patch('/concepten/:concept', async (c) => {
    const id = ConceptId.parse(c.req.param('concept'));
    const { tekst, beurt } = await body(c, ConceptBody);
    return c.json(write(c, (ctx) => wijzigConcept(ctx, id, tekst, publicUrl, beurt)));
  });
  app.post('/concepten/:concept/plaatsen', async (c) => {
    const id = ConceptId.parse(c.req.param('concept'));
    const { tekst, beurt } = await body(c, PlaatsConceptBody);
    return c.json(
      write(c, (ctx) => plaatsConcept(ctx, c.env.principal, id, tekst, beurt)),
      201,
    );
  });
  app.post('/concepten/:concept/verwijderen', (c) => {
    const id = ConceptId.parse(c.req.param('concept'));
    return c.json(write(c, (ctx) => verwijderConcept(ctx, id)));
  });
  // One route per transition, so the route list is explicit (access.ts tests against it).
  for (const [path, action] of Object.entries(ACTION_PATHS))
    app.post(`/taken/:id/${path}`, async (c) => {
      const id = Id.parse(c.req.param('id'));
      const { tekst, ...levering } = await body(
        c,
        action === 'klaar_melden' ? KlaarMeldenBody : NoteBody,
      );
      write(c, (ctx) => transition(ctx, id, action, { tekst: blank(tekst), ...levering }));
      return c.json(detail(id, c));
    });

  // ----------------------------------------------------------------- gebeurtenissen

  app.get('/gebeurtenissen', (c) => {
    const q = EventQuery.parse(c.req.query());
    return c.json(
      listEvents(db, {
        project_id: q.project === undefined ? undefined : projectId(q.project),
        pagina_id: q.pagina,
        taak_id: q.taak,
        persoon_id: q.persoon === undefined ? undefined : Number(findPerson(db, q.persoon).id),
        limit: q.limit,
        lezer: lezer(c),
      }),
    );
  });

  // ------------------------------------------------------------------- escalaties

  // For the timer on the tailnet that turns them into tasks in Taken (escalations.ts).
  app.get('/escalaties', (c) => {
    const q = EscalationQuery.parse(c.req.query());
    return c.json(listEscalations(db, { na: q.na, limit: q.limit, publicUrl, lezer: lezer(c) }));
  });

  // -------------------------------------------------------------------- meldingen

  // Jaap's channel (SAM-19, meldingen.ts): for the timer on the tailnet that sends a push for
  // each. The cursor is `tot` of the answer, also when no melding came with it.
  app.get('/meldingen', (c) => {
    const q = MeldingQuery.parse(c.req.query());
    return c.json(
      listMeldingen(db, { na: q.na, limit: q.limit, publicUrl, paginas: yes(q.paginas) }),
    );
  });

  return app;
}
