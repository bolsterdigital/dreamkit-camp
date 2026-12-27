import { publiekSql, zietPaginaPubliek } from './publiek.ts';
import { herstelVerwijzingen } from './verwijzingen.ts';
import { leverToewijzingen } from '../meldingen/inbox.ts';
import { gesprek } from './reacties.ts';
import { checkMentions, saveMentions, withMentions } from './reactievermeldingen.ts';
import { AAN_ZET, AAN_ZET_SINDS, metBeurt, verlegt, type AanZet, type Beurt } from './aan-zet.ts';
// Tasks: something one person has to do (architectuur § Datamodel). The status moves
// only through the transitions below, each with a line in the log:
//
//   open ──klaar_melden──▶ klaar_gemeld ──afronden──▶ afgerond
//     │                        │
//     └──────afronden──────────┼──────────────────────▶ afgerond
//     └──────vervallen─────────┴──────────────────────▶ vervallen
//   klaar_gemeld | afgerond | vervallen ──heropenen (met reactie)──▶ open
//
// The assignee reports done; a manager or agent closes. Closing straight from open is
// allowed: a manager who got the work by mail should not have to report it on someone's
// behalf first. Reopening always says why, as a comment.

import { all, get, newId, run, type Db, type Params, type Row } from '../opslag/db.ts';
import { bundleMailEscalation, escalate } from '../mail/escalations.ts';
import { conflict, invalid, notFound } from '../errors.ts';
import { VRAAG_MAX, VRAAG_TE_LANG } from '../api/bodies.ts';
import { listEvents, localToday, logEvent, logVervangen, type Ctx } from './events.ts';
import { memberOf, owner } from './people.ts';
import { findProject } from './projects.ts';

export const TASK_STATUSES = ['open', 'klaar_gemeld', 'afgerond', 'vervallen'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
/** The reminder rule per task; SAM-4 gives 'standaard' its rhythm. */
export const HERINNEREN = ['standaard', 'uit'] as const;

export const ACTIONS = {
  klaar_melden: { from: ['open'], to: 'klaar_gemeld', soort: 'taak.klaar_gemeld' },
  afronden: { from: ['open', 'klaar_gemeld'], to: 'afgerond', soort: 'taak.afgerond' },
  vervallen: { from: ['open', 'klaar_gemeld'], to: 'vervallen', soort: 'taak.vervallen' },
  heropenen: {
    from: ['klaar_gemeld', 'afgerond', 'vervallen'],
    to: 'open',
    soort: 'taak.heropend',
  },
} as const satisfies Record<string, { from: TaskStatus[]; to: TaskStatus; soort: string }>;
export type Action = keyof typeof ACTIONS;

const OPEN: TaskStatus[] = ['open', 'klaar_gemeld'];

export type Links = { publicUrl: string };

const SELECT = `SELECT t.id, p.slug AS project, t.pagina_id, t.titel, t.vraag, t.beschrijving, t.links,
  t.toegewezen_aan, pe.naam AS toegewezen_naam, pe.email AS toegewezen_email, t.deadline,
  t.status, t.herinneren, t.klaar_gemeld_op, t.aanleverlink, t.gesloten_op, t.aangemaakt, t.gewijzigd,
  t.project_id, t.toegewezen_op, t.reeks_sinds, t.vraag_aan_eigenaar, t.revisie, b.status AS pagina_status,
  g.actor AS maker, g.persoon_id AS oorspronkelijk_voor,
  u.gebeurtenis_id AS uitstel_id, u.deadline AS uitstel_deadline, u.tekst AS uitstel_tekst,
  (SELECT r.auteur FROM reacties r WHERE r.taak_id = t.id AND r.ingetrokken IS NULL ORDER BY r.id DESC LIMIT 1)
    AS laatste_reactie_van,
  ${AAN_ZET} AS aan_zet, ${AAN_ZET_SINDS} AS aan_zet_sinds
  FROM taken t JOIN projecten p ON p.id = t.project_id
  LEFT JOIN paginas b ON b.id = t.pagina_id
  LEFT JOIN personen pe ON pe.id = t.toegewezen_aan
  LEFT JOIN gebeurtenissen g ON g.id = (
    SELECT id FROM gebeurtenissen WHERE taak_id = t.id AND soort = 'taak.aangemaakt'
    ORDER BY id LIMIT 1
  )
  LEFT JOIN taakuitstel u ON u.taak_id = t.id`;

/**
 * A task as the API gives it. `laatste_reactie_van` is the actor of the newest comment (or
 * note with a transition), null without one (SAM-19). `aan_zet` says whose turn it is and
 * `aan_zet_sinds` since when (SAM-141, aan-zet.ts). `vraag` is what the task asks in one line.
 * Who wrote which comment is no news to anyone who sees the task.
 */
export type TaskView = Row & {
  titel: string;
  vraag: string | null;
  beschrijving: string;
  aan_zet: AanZet;
  aan_zet_sinds: string | null;
  ref: string;
  links: string[];
  toegewezen_aan: { id: unknown; naam: unknown; email: unknown } | null;
};

function view(row: Row): TaskView {
  const {
    project_id: _,
    pagina_status: _paginaStatus,
    toegewezen_op: _op,
    reeks_sinds: _reeks,
    toegewezen_aan,
    toegewezen_naam,
    toegewezen_email,
    links,
    uitstel_id,
    uitstel_deadline,
    uitstel_tekst,
    ...rest
  } = row;
  return {
    ...rest,
    titel: String(row.titel),
    vraag: row.vraag as string | null,
    beschrijving: String(row.beschrijving),
    aan_zet: row.aan_zet as AanZet,
    aan_zet_sinds: row.aan_zet_sinds as string | null,
    uitstel:
      uitstel_id === null
        ? null
        : { id: uitstel_id, deadline: uitstel_deadline, tekst: uitstel_tekst },
    ref: `samen:task:${row.id}`,
    links: JSON.parse(String(links)) as string[],
    toegewezen_aan:
      toegewezen_aan === null
        ? null
        : { id: toegewezen_aan, naam: toegewezen_naam, email: toegewezen_email },
  };
}

export function readTaskRow(db: Db, id: string) {
  return get(db, `${SELECT} WHERE t.id = ?`, id);
}

function findRow(db: Db, id: string): Row {
  const row = readTaskRow(db, id);
  if (!row) throw notFound(`onbekende taak ${id}`);
  return row;
}

export function findTask(db: Db, id: string, links?: Links) {
  const task = view(findRow(db, id));
  return links ? { ...task, url: `${links.publicUrl}/t/${id}` } : task;
}

/** The task with its comments and its history. */
export function taskDetail(db: Db, id: string, links?: Links, lezer?: number | null) {
  return {
    ...findTask(db, id, links),
    reacties: withMentions(db, 'taken', id, gesprek(db, 'taken', id)),
    log: listEvents(db, { taak_id: id, lezer }),
  };
}

/** SQL: task `t` hangs under a page that is not published yet. */
const UNDER_CONCEPT = `EXISTS (SELECT 1 FROM paginas b WHERE b.id = t.pagina_id AND b.status = 'concept')`;

const isConcept = (db: Db, pagina: string | null) =>
  pagina !== null && !!get(db, "SELECT 1 FROM paginas WHERE id = ? AND status = 'concept'", pagina);

export type ListFilter = {
  project?: string;
  /** Only these projects (by id): what a person or project token sees (access.ts). */
  projects?: number[];
  lezer?: number | null;
  /** In these projects (by id), leave out the tasks under a page still in concept. */
  zonderConcept?: number[];
  persoon?: number;
  pagina?: string;
  status?: TaskStatus;
  /** Closed tasks too; without it (and without status) only open and klaar_gemeld. */
  alle?: boolean;
  /** The key the task answers to, its own or its page's (kwestie.ts); the owner token only. */
  kwestie?: string;
};

/** Nearest deadline first, tasks without one after, then oldest first. */
export function listTasks(db: Db, filter: ListFilter) {
  const where: string[] = [];
  const params: Params = [];
  if (filter.lezer !== undefined) {
    where.push(publiekSql('b', '?'));
    params.push(filter.lezer);
  }
  if (filter.project !== undefined) {
    where.push('t.project_id = ?');
    params.push(Number(findProject(db, filter.project).id));
  }
  if (filter.projects !== undefined) {
    where.push(`t.project_id IN (${filter.projects.map(() => '?').join(', ') || 'NULL'})`);
    params.push(...filter.projects);
  }
  if (filter.zonderConcept?.length) {
    where.push(
      `(t.project_id NOT IN (${filter.zonderConcept.map(() => '?').join(', ')}) OR NOT ${UNDER_CONCEPT})`,
    );
    params.push(...filter.zonderConcept);
  }
  if (filter.persoon !== undefined) {
    where.push('t.toegewezen_aan = ?');
    params.push(filter.persoon);
  }
  if (filter.pagina !== undefined) {
    where.push('t.pagina_id = ?');
    params.push(filter.pagina);
  }
  if (filter.kwestie !== undefined) {
    where.push('coalesce(t.kwestie, b.kwestie) = ?');
    params.push(filter.kwestie);
  }
  if (filter.status !== undefined) {
    where.push('t.status = ?');
    params.push(filter.status);
  } else if (!filter.alle) where.push(`t.status IN ('open', 'klaar_gemeld')`);
  return all(
    db,
    `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY t.deadline IS NULL, t.deadline, t.aangemaakt, t.id`,
    ...params,
  ).map(view);
}

/** A page a task hangs under must be in the task's project. */
function paginaIn(db: Db, projectId: number, paginaId: string): string {
  const row = get(db, 'SELECT project_id FROM paginas WHERE id = ?', paginaId);
  if (!row) throw notFound(`onbekende pagina ${paginaId}`);
  if (Number(row.project_id) !== projectId)
    throw invalid(`pagina ${paginaId} hoort bij een ander project`);
  return paginaId;
}

export type NewTask = {
  project: string;
  titel: string;
  vraag?: string | null;
  beschrijving?: string;
  links?: string[];
  toegewezen_aan?: number | string | null;
  deadline?: string | null;
  pagina?: string | null;
  herinneren?: (typeof HERINNEREN)[number];
};

export const ASSIGNMENT_WARNINGS = {
  afgemeld: 'Deze persoon heeft zich afgemeld. Er gaat geen mail.',
  pauze:
    'Deze persoon krijgt wel een mail over deze nieuwe taak. De herinneringen staan op pauze tot en met de deadline of langer.',
  pauze_concept:
    'Deze persoon krijgt pas mail over de taak zodra je de briefing publiceert. De herinneringen staan op pauze tot en met de deadline of langer.',
};

function assignmentNotice(
  ctx: Ctx,
  id: string,
  person: Row,
  deadline: string | null,
  pagina: string | null,
) {
  if (person.afgemeld_op) {
    bundleMailEscalation(ctx, Number(person.id), 'afgemeld', [id]);
    return { waarschuwing: ASSIGNMENT_WARNINGS.afgemeld };
  }
  const tot = person.snooze_tot;
  if (typeof tot === 'string' && deadline && deadline <= tot && tot >= localToday(ctx)) {
    bundleMailEscalation(ctx, Number(person.id), 'pauze_voorbij_deadline', [id], { tot });
    const code = isConcept(ctx.db, pagina) ? 'pauze_concept' : 'pauze';
    return { waarschuwing: ASSIGNMENT_WARNINGS[code] };
  }
  return {};
}

/**
 * What an agent gives someone says in one line what it asks (SAM-141): that line is what they
 * read on their list. A person may leave it out; Camp then shows the title.
 */
function eisVraag(ctx: Ctx, vraag: string | null | undefined) {
  if (ctx.actor.startsWith('agent:') && !vraag)
    throw invalid(
      'geef vraag mee: één regel van hooguit 140 tekens met wat je van deze persoon vraagt',
      'vraag',
    );
}

export function createTask(ctx: Ctx, input: NewTask, vrager?: number) {
  const vraag = vrager !== undefined;
  const project = findProject(ctx.db, input.project);
  const projectId = Number(project.id);
  if (project.status !== 'actief')
    throw conflict(`project ${input.project} is gearchiveerd; daar komen geen taken meer bij`);
  const eigenaar = owner(ctx.db);
  if (vraag && !eigenaar) throw conflict('er is nog geen eigenaar om je vraag te ontvangen');
  const assignee = vraag
    ? eigenaar!
    : input.toegewezen_aan == null
      ? null
      : memberOf(ctx.db, projectId, input.toegewezen_aan);
  const paginaId = input.pagina == null ? null : paginaIn(ctx.db, projectId, input.pagina);
  if (paginaId && !zietPaginaPubliek(ctx.db, paginaId, ctx.persoon ?? null))
    throw notFound(`onbekende pagina ${paginaId}`);
  if (paginaId && assignee && !zietPaginaPubliek(ctx.db, paginaId, Number(assignee.id)))
    throw invalid('wijs de taak toe aan iemand die de pagina kan lezen');
  if (assignee && !vraag) eisVraag(ctx, input.vraag);
  const id = newId(ctx.db, 'taken');
  run(
    ctx.db,
    `INSERT INTO taken (id, project_id, pagina_id, titel, beschrijving, links, toegewezen_aan,
       deadline, herinneren, aangemaakt, gewijzigd, toegewezen_op, reeks_sinds, vraag_aan_eigenaar,
       vraag)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    projectId,
    paginaId,
    input.titel,
    input.beschrijving ?? '',
    JSON.stringify(input.links ?? []),
    assignee ? Number(assignee.id) : null,
    input.deadline ?? null,
    vraag ? 'uit' : (input.herinneren ?? 'standaard'),
    ctx.now,
    ctx.now,
    assignee && !vraag ? ctx.now : null,
    assignee && !vraag ? ctx.now : null,
    Number(vraag),
    input.vraag ?? null,
  );
  logEvent(
    ctx,
    'taak.aangemaakt',
    {
      project_id: projectId,
      pagina_id: paginaId,
      taak_id: id,
      persoon_id: assignee ? Number(assignee.id) : null,
    },
    { titel: input.titel, deadline: input.deadline ?? null },
  );
  if (vraag)
    escalate(
      ctx,
      'vraag_aan_eigenaar',
      { persoon_id: vrager, project_id: projectId },
      { taken: [id] },
    );
  if (vraag || !assignee) return { id };
  return { id, ...assignmentNotice(ctx, id, assignee, input.deadline ?? null, paginaId) };
}

export type TaskPatch = {
  titel?: string;
  vraag?: string | null;
  beschrijving?: string;
  links?: string[];
  toegewezen_aan?: number | string | null;
  deadline?: string | null;
  pagina?: string | null;
  herinneren?: (typeof HERINNEREN)[number];
  revisie?: number;
};

/**
 * Change what the task asks, of whom, by when. Not the status: that is a transition. A
 * closed task is not edited; reopen it first, so the log says why it came back.
 */
export function patchTask(ctx: Ctx, id: string, patch: TaskPatch) {
  const row = findRow(ctx.db, id);
  const projectId = Number(row.project_id);
  if (!OPEN.includes(row.status as TaskStatus))
    throw conflict(`taak ${id} is ${row.status}; heropen hem eerst`);

  if (patch.revisie !== undefined && patch.revisie !== row.revisie)
    throw conflict('de taak is intussen gewijzigd; open de taak opnieuw');

  const next = {
    titel: String(row.titel),
    vraag: row.vraag as string | null,
    beschrijving: String(row.beschrijving),
    links: String(row.links),
    toegewezen_aan: row.toegewezen_aan as number | null,
    deadline: row.deadline as string | null,
    pagina_id: row.pagina_id as string | null,
    herinneren: String(row.herinneren),
  };
  const vervangen: string[] = [];
  const herstel = <T extends string | null | undefined>(nieuw: T, oud: string, veld: string) =>
    herstelVerwijzingen(nieuw, oud, ctx.zicht, () => vervangen.push(veld));
  const beschrijving = herstel(patch.beschrijving, next.beschrijving, 'beschrijving');
  const vraag = herstel(patch.vraag, next.vraag ?? '', 'vraag');
  // Counted as it is stored (SAM-147), and only when it changes: a longer one from before this
  // rule is no reason to refuse an edit of another field.
  if (vraag && vraag !== next.vraag && vraag.length > VRAAG_MAX)
    throw invalid(`vraag: ${VRAAG_TE_LANG}`, 'vraag');
  const changed: Record<string, unknown> = {};
  if (patch.titel !== undefined && patch.titel !== next.titel) {
    changed.titel = { van: next.titel, naar: patch.titel };
    next.titel = patch.titel;
  }
  if (vraag !== undefined && vraag !== next.vraag) {
    changed.vraag = { van: next.vraag, naar: vraag };
    next.vraag = vraag;
  }
  if (beschrijving !== undefined && beschrijving !== next.beschrijving) {
    changed.beschrijving = {
      van: next.beschrijving,
      naar: beschrijving,
    };
    next.beschrijving = beschrijving;
  }
  if (patch.links !== undefined && JSON.stringify(patch.links) !== next.links) {
    changed.links = { van: JSON.parse(next.links), naar: patch.links };
    next.links = JSON.stringify(patch.links);
  }
  if (patch.toegewezen_aan !== undefined) {
    const to =
      patch.toegewezen_aan === null
        ? null
        : Number(memberOf(ctx.db, projectId, patch.toegewezen_aan).id);
    if (to !== next.toegewezen_aan) {
      changed.toegewezen_aan = { van: next.toegewezen_aan, naar: to };
      next.toegewezen_aan = to;
    }
  }
  if (patch.deadline !== undefined && patch.deadline !== next.deadline) {
    changed.deadline = { van: next.deadline, naar: patch.deadline };
    next.deadline = patch.deadline;
  }
  if (patch.pagina !== undefined && patch.pagina !== next.pagina_id) {
    const pagina = patch.pagina === null ? null : paginaIn(ctx.db, projectId, patch.pagina);
    changed.pagina = { van: next.pagina_id, naar: pagina };
    next.pagina_id = pagina;
  }
  if (patch.herinneren !== undefined && patch.herinneren !== next.herinneren) {
    changed.herinneren = { van: next.herinneren, naar: patch.herinneren };
    next.herinneren = patch.herinneren;
  }
  if (
    next.pagina_id !== row.pagina_id &&
    row.pagina_id &&
    get(
      ctx.db,
      "SELECT 1 FROM paginas WHERE id = ? AND deelmodus = 'personen'",
      String(row.pagina_id),
    )
  )
    throw invalid('een taak onder een beperkt gedeelde pagina kan niet worden verplaatst');
  if (next.pagina_id && !zietPaginaPubliek(ctx.db, next.pagina_id, ctx.persoon ?? null))
    throw notFound(`onbekende pagina ${next.pagina_id}`);
  if (
    next.pagina_id &&
    next.toegewezen_aan !== null &&
    !zietPaginaPubliek(ctx.db, next.pagina_id, next.toegewezen_aan)
  )
    throw invalid('wijs de taak toe aan iemand die de pagina kan lezen');
  if (!Object.keys(changed).length) return;
  if (next.toegewezen_aan !== null && ('toegewezen_aan' in changed || 'vraag' in changed))
    eisVraag(ctx, next.vraag);

  // A new assignee is a new assignment (its own mail) and a new reminder series; a new
  // deadline is a new series (mailer.ts, rhythm.ts). So is moving out from under a concept
  // page: that is when the assignee first sees the task (as at publishing, paginas.ts).
  const reassigned = 'toegewezen_aan' in changed;
  const surfaced =
    'pagina' in changed &&
    isConcept(ctx.db, row.pagina_id as string | null) &&
    !isConcept(ctx.db, next.pagina_id);
  const newSeries = reassigned || 'deadline' in changed || surfaced;
  if (reassigned || 'deadline' in changed) sluitUitstel(ctx, row);

  run(
    ctx.db,
    `UPDATE taken SET toegewezen_op = ?, reeks_sinds = ? WHERE id = ?`,
    reassigned
      ? next.toegewezen_aan === null
        ? null
        : ctx.now
      : (row.toegewezen_op as string | null),
    newSeries
      ? next.toegewezen_aan === null
        ? null
        : ctx.now
      : (row.reeks_sinds as string | null),
    id,
  );
  run(
    ctx.db,
    `UPDATE taken SET titel = ?, vraag = ?, beschrijving = ?, links = ?, toegewezen_aan = ?, deadline = ?,
       pagina_id = ?, herinneren = ?, gewijzigd = ?, revisie = revisie + 1 WHERE id = ?`,
    next.titel,
    next.vraag,
    next.beschrijving,
    next.links,
    next.toegewezen_aan,
    next.deadline,
    next.pagina_id,
    next.herinneren,
    ctx.now,
    id,
  );
  const refs = { project_id: projectId, pagina_id: next.pagina_id, taak_id: id };
  logVervangen(ctx, refs, vervangen);
  // A new assignee is its own event: SAM-4 mails on it.
  if ('toegewezen_aan' in changed) {
    const { toegewezen_aan, ...rest } = changed;
    logEvent(ctx, 'taak.toegewezen', { ...refs, persoon_id: next.toegewezen_aan }, toegewezen_aan!);
    if (Object.keys(rest).length) logEvent(ctx, 'taak.gewijzigd', refs, rest);
  } else logEvent(ctx, 'taak.gewijzigd', refs, changed);
  if (surfaced) leverToewijzingen(ctx.db, { taak: id });
  if (reassigned && next.toegewezen_aan && !row.vraag_aan_eigenaar && row.status === 'open')
    return assignmentNotice(
      ctx,
      id,
      get(
        ctx.db,
        'SELECT afgemeld_op, snooze_tot, id FROM personen WHERE id = ?',
        next.toegewezen_aan,
      )!,
      next.deadline,
      next.pagina_id,
    );
}

function insertComment(ctx: Ctx, id: string, tekst: string, beurt?: Beurt): number {
  const { lastInsertRowid } = run(
    ctx.db,
    `INSERT INTO reacties (taak_id, auteur, tekst, aangemaakt, oorsprong, verlegt_beurt)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    ctx.actor,
    tekst,
    ctx.now,
    ctx.oorsprong ?? null,
    verlegt(beurt),
  );
  return Number(lastInsertRowid);
}

/**
 * Add a comment; returns its id. `vermeldingen` are the people it mentions (SAM-58,
 * reactievermeldingen.ts): each must see the task, or nothing is written (422). They are stored
 * before the event, so its meldingen reach them. With `beurt` 'meldt' the turn stays where it is
 * (aan-zet.ts).
 */
export function addComment(
  ctx: Ctx,
  id: string,
  tekst: string,
  vermeldingen?: readonly number[],
  beurt?: Beurt,
): number {
  const row = findRow(ctx.db, id);
  const mentioned = checkMentions(ctx.db, 'taken', id, vermeldingen);
  const reactie = metBeurt(ctx, id, () => insertComment(ctx, id, tekst, beurt));
  saveMentions(ctx.db, reactie, mentioned);
  logEvent(
    ctx,
    'taak.reactie',
    {
      project_id: Number(row.project_id),
      pagina_id: row.pagina_id as string | null,
      taak_id: id,
    },
    { reactie },
  );
  return reactie;
}

/** One status transition, with an optional note (required for heropenen). */
export function transition(
  ctx: Ctx,
  id: string,
  action: Action,
  {
    tekst,
    direct = false,
    aanleverlink,
  }: {
    tekst?: string;
    direct?: boolean;
    aanleverlink?: string;
  } = {},
): void {
  const row = findRow(ctx.db, id);
  const rule = direct
    ? ({ ...ACTIONS.klaar_melden, to: 'afgerond', soort: 'taak.afgerond' } as const)
    : ACTIONS[action];
  const status = row.status as TaskStatus;
  if (!(rule.from as readonly TaskStatus[]).includes(status))
    throw conflict(
      `taak ${id} is ${status}; ${action.replace('_', ' ')} kan alleen vanuit ${rule.from.join(' of ')}`,
    );
  if (action === 'heropenen' && !tekst)
    throw invalid('heropenen vraagt een reactie: zeg wat er nog moet gebeuren');

  sluitUitstel(ctx, row);
  const reported =
    direct || rule.to === 'klaar_gemeld'
      ? ctx.now
      : rule.to === 'open'
        ? null
        : row.klaar_gemeld_op;
  const levering =
    action === 'klaar_melden'
      ? (aanleverlink ?? null)
      : rule.to === 'open'
        ? null
        : row.aanleverlink;
  const closed = rule.to === 'afgerond' || rule.to === 'vervallen' ? ctx.now : null;
  // Reopening starts a new reminder series: the old one ended with the task.
  const series = action === 'heropenen' && row.toegewezen_aan !== null ? ctx.now : row.reeks_sinds;
  run(
    ctx.db,
    `UPDATE taken SET status = ?, klaar_gemeld_op = ?, aanleverlink = ?, gesloten_op = ?,
       reeks_sinds = ?, gewijzigd = ?, revisie = revisie + 1 WHERE id = ?`,
    rule.to,
    reported as string | null,
    levering as string | null,
    closed,
    series as string | null,
    ctx.now,
    id,
  );
  // The note is part of this one event, not a separate taak.reactie line.
  const reactie = tekst ? insertComment(ctx, id, tekst) : undefined;
  logEvent(
    ctx,
    rule.soort,
    {
      project_id: Number(row.project_id),
      pagina_id: row.pagina_id as string | null,
      taak_id: id,
      persoon_id: row.toegewezen_aan as number | null,
    },
    {
      van: status,
      naar: rule.to,
      ...(reactie !== undefined && { reactie }),
      ...(action === 'vervallen' && tekst && { reden: tekst }),
    },
  );
}

/** Closing or reassigning a task, or setting a different date, supersedes its request. */
function sluitUitstel(ctx: Ctx, row: Row) {
  if (row.uitstel_id === null) return;
  run(ctx.db, 'DELETE FROM taakuitstel WHERE taak_id = ?', String(row.id));
  logEvent(ctx, 'taak.uitstel_vervallen', taskRefs(row), { verzoek: row.uitstel_id });
}

function taskRefs(row: Row) {
  return {
    taak_id: String(row.id),
    project_id: Number(row.project_id),
    pagina_id: row.pagina_id as string | null,
  };
}

export function vraagUitstel(ctx: Ctx, id: string, deadline: string, tekst: string) {
  const row = findRow(ctx.db, id);
  if (row.status !== 'open') throw conflict('je kunt alleen uitstel vragen voor een open taak');
  if (row.uitstel_id !== null) throw conflict('er staat al een uitstelverzoek open');
  if (row.deadline !== null && deadline <= String(row.deadline))
    throw invalid('kies een datum na de huidige deadline', 'deadline');
  const event = logEvent(ctx, 'taak.uitstel_gevraagd', taskRefs(row), { deadline, tekst });
  run(ctx.db, 'INSERT INTO taakuitstel VALUES (?, ?, ?, ?)', id, event, deadline, tekst);
  // A queued message can still be useful for other tasks or news. Remove this reminder
  // before a transport retry, so it cannot count as a sent reminder for this task.
  run(
    ctx.db,
    `DELETE FROM mail_taken WHERE taak_id = ? AND mail_id IN (
    SELECT id FROM mails WHERE soort = 'herinnering' AND status = 'wachtrij' AND verzendclaim_tot IS NULL
  )`,
    id,
  );
}

export function behandelUitstel(ctx: Ctx, id: string, verzoek: number, antwoord?: string) {
  const row = findRow(ctx.db, id);
  if (row.uitstel_id !== verzoek) throw conflict('dit uitstelverzoek staat niet meer open');
  metBeurt(ctx, id, () => {
    run(ctx.db, 'DELETE FROM taakuitstel WHERE taak_id = ?', id);
    if (antwoord) addComment(ctx, id, antwoord);
    else patchTask(ctx, id, { deadline: String(row.uitstel_deadline) });
  });
  logEvent(ctx, antwoord ? 'taak.uitstel_beantwoord' : 'taak.uitstel_overgenomen', taskRefs(row), {
    verzoek,
    ...(antwoord && { tekst: antwoord }),
  });
}
