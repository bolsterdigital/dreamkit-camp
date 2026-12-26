import { createHash } from 'node:crypto';
import {
  controleerPubliek,
  deelkeuzeJson,
  paginaPubliek,
  publiekSql,
  schrijfPubliek,
  zietPaginaPubliek,
  type Publiek,
} from './publiek.ts';
import { leverToewijzingen } from '../meldingen/inbox.ts';
import { gesprek } from './reacties.ts';
import { fragment, herstelVerwijzingen, type Zicht } from './verwijzingen.ts';
import { withMentions } from './reactievermeldingen.ts';
// Pages: a piece to read in a project, with tasks under it (architectuur § Datamodel). The
// `soort` says what kind (briefing, notitie, plan, idee); access is the same for every kind.
// A page has no progress of its own: that follows from its tasks, so the detail derives it.
// Until SAM-7 deel A this was the briefing; a briefing is now a page of soort `briefing`.
//
// Blocks (SAM-7 deel B, blocks/): a page is saved only if every `samen:` block in its text
// and its "klaar als" is one the register knows, with content its schema accepts. A
// `samen:taak` must name a task of this page's project; one of another project gets the same
// refusal as an id that does not exist, so saving a page is no way to learn what exists.
//
// Editing (SAM-7 deel C). Every change to titel, tekst or klaar_als keeps what it replaced in
// `pagina_versies`, so an edit is never a loss. Whoever saves may send the `gewijzigd` of the
// version they loaded: if the page changed since, the answer is 409 and nothing is saved, so
// nobody overwrites another's work unnoticed. `gewijzigd` therefore always moves forward, also
// when two saves fall in the same millisecond.

import { all, get, newId, run, type Db, type Params, type Row } from '../opslag/db.ts';
import { controleerBlok } from '../blocks/index.ts';
import { conflict, invalid, notFound } from '../errors.ts';
import { logEvent, logVervangen, type Ctx } from './events.ts';
import { findProject } from './projects.ts';
import { listPeople } from './people.ts';
import { paginaVermeldingen, paginaVerwijzingen, samenBlokken } from '../blocks/markdown.ts';
import { listTasks } from './tasks.ts';
import {
  controleerVerzoek,
  controleerVerzoekStatus,
  steunVan,
  verzoekVan,
  type VerzoekStatus,
  type VerzoekVelden,
} from './verzoeken.ts';

export const PAGINA_STATUSES = ['concept', 'gepubliceerd', 'afgerond'] as const;
export type PaginaStatus = (typeof PAGINA_STATUSES)[number];
/** The kinds of page. No CHECK in the database: this list grows, zod guards it at the edge. */
export const PAGINA_SOORTEN = ['briefing', 'notitie', 'plan', 'idee', 'verzoek'] as const;
export type PaginaSoort = (typeof PAGINA_SOORTEN)[number];

const FROM = 'FROM paginas b JOIN projecten p ON p.id = b.project_id';
const SELECT = `SELECT b.id, p.slug AS project, b.soort, b.titel, b.tekst, b.klaar_als, b.status,
  (SELECT count(*) FROM reacties r WHERE r.pagina_id = b.id AND r.ingetrokken IS NULL) AS aantal_reacties, b.auteur, b.auteur_persoon, b.deelmodus, b.aangemaakt, b.gewijzigd, b.project_id,
  b.verzoek, b.verzoek_status, b.samenvatting, b.samenvatting_op, b.bevestigd_op,
  (SELECT count(*) FROM verzoeksteun s WHERE s.pagina_id = b.id) AS aantal_steun`;

/** A page as it leaves: the request fields (SAM-96) only on a verzoek, parsed. */
const view = (db: Db, r: Row): Row => {
  const {
    project_id: _,
    deelmodus,
    verzoek,
    verzoek_status,
    samenvatting,
    samenvatting_op,
    ...rest
  } = r;
  const { bevestigd_op, aantal_steun, ...row } = rest;
  const publiek = paginaPubliek(db, r);
  return row.soort === 'verzoek'
    ? { ...row, publiek, ...verzoekVan(r), aantal_steun }
    : { ...row, publiek };
};

export function findPagina(db: Db, id: string): Row {
  const row = get(db, `${SELECT} ${FROM} WHERE b.id = ?`, id);
  if (!row) throw notFound(`onbekende pagina ${id}`);
  return row;
}

export type PaginaFilter = {
  project?: string;
  lezer?: number | null;
  soort?: PaginaSoort;
  activiteit?: '1';
  verzoek_status?: VerzoekStatus;
  /** What the reader may open: the excerpt of a reaction is masked before it is cut. */
  zicht?: Zicht;
};

export function listPaginas(db: Db, filter: PaginaFilter = {}): Row[] {
  const where: string[] = [];
  const params: Params = [];
  if (filter.lezer !== undefined) {
    where.push(publiekSql('b', '?'));
    params.push(filter.lezer);
  }
  if (filter.project !== undefined) {
    where.push('b.project_id = ?');
    params.push(Number(findProject(db, filter.project).id));
  }
  if (filter.soort !== undefined) {
    where.push('b.soort = ?');
    params.push(filter.soort);
  }
  if (filter.verzoek_status !== undefined) {
    where.push('b.verzoek_status = ?');
    params.push(filter.verzoek_status);
  }
  const activity = filter.activiteit
    ? `, (SELECT json_object('anker', anker, 'auteur', auteur, 'tekst', tekst, 'tijd', tijd)
      FROM (
        SELECT 'reactie-' || r.id AS anker, r.auteur, r.tekst AS tekst, r.aangemaakt AS tijd, r.id
        FROM reacties r WHERE r.pagina_id = b.id AND r.ingetrokken IS NULL
        UNION ALL
        SELECT 'passage-' || g.id, r.auteur, r.tekst, r.aangemaakt, r.id
        FROM passagegesprekken g JOIN passagereacties r ON r.gesprek_id = g.id
        WHERE g.pagina_id = b.id AND g.status <> 'gearchiveerd'
      ) ORDER BY tijd DESC, id DESC, anker LIMIT 1) AS laatste_reactie,
      CASE WHEN b.soort = 'verzoek' THEN (
        SELECT max(g.tijd) FROM gebeurtenissen g
        WHERE g.pagina_id = b.id AND g.soort IN ('verzoek.status', 'verzoek.samenvatting',
          'verzoek.bevestigd', 'verzoek.gesteund', 'verzoek.steun_ingetrokken')
      ) END AS laatste_verzoekactiviteit`
    : '';
  const rows = all(
    db,
    `${SELECT}${activity} ${FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY b.aangemaakt, b.id`,
    ...params,
  );
  return rows.map(({ tekst: _, laatste_reactie, laatste_verzoekactiviteit, ...row }) => {
    const page = view(db, row);
    if (filter.activiteit) {
      const laatste = laatste_reactie ? JSON.parse(String(laatste_reactie)) : null;
      if (laatste) laatste.tekst = fragment(laatste.tekst, filter.zicht);
      page.laatste_reactie = laatste;
    }
    if (filter.activiteit && page.soort === 'verzoek')
      page.laatste_verzoekactiviteit = laatste_verzoekactiviteit;
    return page;
  });
}

/** The page with its tasks (all of them, closed too) and the progress they add up to. */
export function paginaDetail(db: Db, id: string) {
  const pagina = findPagina(db, id);
  const taken = listTasks(db, { pagina: id, alle: true });
  const voortgang: Record<string, number> = {};
  for (const t of taken) voortgang[String(t.status)] = (voortgang[String(t.status)] ?? 0) + 1;
  return {
    ...view(db, pagina),
    ...(pagina.soort === 'verzoek' && { steun: steunVan(db, id) }),
    reacties: withMentions(db, 'paginas', id, gesprek(db, 'paginas', id)),
    taken,
    voortgang,
  };
}

/** How a page is saved: by one who does not see concepts (a deelnemer), or by one who does. */
export type Opslaan = { zonderConcept?: boolean };

/** Refuse a text whose blocks the register does not know, or that name what is not here. */
export function checkBlocks(
  db: Db,
  projectId: number,
  fields: Record<string, string | undefined>,
  { zonderConcept }: Opslaan,
  pagina?: string,
  vorige?: Row,
) {
  for (const [veld, source] of Object.entries(fields)) {
    if (!source) continue;
    const ouder = new Set(
      paginaVerwijzingen(String(vorige?.[veld] ?? '')).map((ref) => `${ref.soort}/${ref.id}`),
    );
    for (const ref of paginaVerwijzingen(source)) {
      if (ouder.has(`${ref.soort}/${ref.id}`)) continue;
      const doel =
        ref.soort === 'b'
          ? get(db, 'SELECT id, project_id, deelmodus, status FROM paginas WHERE id=?', ref.id)
          : get(
              db,
              'SELECT t.project_id, b.id, b.deelmodus, b.status FROM taken t LEFT JOIN paginas b ON b.id=t.pagina_id WHERE t.id=?',
              ref.id,
            );
      if (
        !doel ||
        doel.project_id !== projectId ||
        doel.status === 'concept' ||
        (doel.deelmodus === 'personen' && doel.id !== pagina)
      )
        throw invalid(
          `${veld}: een verwijzing is niet beschikbaar om in deze pagina te delen`,
          veld,
        );
    }
    for (const { naam, inhoud } of samenBlokken(source)) {
      const reden = controleerBlok(naam, inhoud, { db, projectId, pagina, zonderConcept });
      if (reden) throw invalid(`${veld}: ${reden}`, veld);
    }
  }
}

export function beschikbarePaginaVermeldingen(tekst: string, leden: readonly Row[]) {
  const genoemd = paginaVermeldingen(tekst);
  return leden.filter((lid) =>
    genoemd.some(
      ({ id, naam }) => id === lid.id && naam === String(lid.naam).replace(/[\r\n]+/g, ' '),
    ),
  );
}

function ontvangersBijDelen(db: Db, project: number, tekst: string, gekozen: readonly number[]) {
  if (!gekozen.length) return [];
  const beschikbaar = new Set(
    beschikbarePaginaVermeldingen(tekst, listPeople(db, project)).map((lid) => Number(lid.id)),
  );
  const uniek = [...new Set(gekozen)];
  if (uniek.some((id) => !beschikbaar.has(id)))
    throw invalid('een gekozen vermelding is niet meer beschikbaar', 'bericht_aan');
  return uniek;
}

function controleerOntvangers(db: Db, project: number, publiek: Publiek, ontvangers: number[]) {
  const beschikbaar = new Set(listPeople(db, project).map((lid) => Number(lid.id)));
  if (
    ontvangers.some(
      (id) =>
        !beschikbaar.has(id) || (publiek.modus === 'personen' && !publiek.lezers.includes(id)),
    )
  )
    throw invalid('kies berichtontvangers uit de lezers', 'bericht_aan');
}

function meldDelen(
  ctx: Ctx,
  project: number,
  pagina: string,
  ontvangers: number[],
  expliciet = false,
) {
  for (const persoon of ontvangers)
    logEvent(ctx, expliciet ? 'pagina.gedeeld' : 'pagina.vermelding', {
      project_id: project,
      pagina_id: pagina,
      persoon_id: persoon,
    });
}

export type NewPagina = {
  project: string;
  soort?: PaginaSoort;
  titel: string;
  tekst?: string;
  klaar_als?: string;
  status?: PaginaStatus;
  bericht_aan?: number[];
  publiek?: Publiek;
  deelactie?: string;
  /** The fixed questions of a verzoek (SAM-96); required on one, refused on any other kind. */
  verzoek?: VerzoekVelden;
};

/** The questions of a page of this kind, as stored; refuses them on a page of another kind. */
function verzoekKolom(soort: unknown, verzoek: VerzoekVelden | undefined, nieuw: boolean) {
  if (soort !== 'verzoek') {
    if (verzoek !== undefined)
      throw invalid('verzoek: alleen een pagina van soort verzoek heeft deze vragen', 'verzoek');
    return null;
  }
  if (verzoek === undefined) {
    if (nieuw) throw invalid('verzoek: ontbreekt', 'verzoek');
    return undefined;
  }
  controleerVerzoek(verzoek);
  return JSON.stringify(verzoek);
}

export function createPagina(
  ctx: Ctx,
  input: NewPagina,
  opslaan: Opslaan = {},
  bijlagen?: (id: string) => void,
) {
  const project = findProject(ctx.db, input.project);
  if (!bijlagen)
    checkBlocks(
      ctx.db,
      Number(project.id),
      { tekst: input.tekst, klaar_als: input.klaar_als },
      opslaan,
    );
  const soort = input.soort ?? 'briefing';
  const verzoek = verzoekKolom(soort, input.verzoek, true) ?? null;
  const id = newId(ctx.db, 'paginas');
  const status = input.status ?? 'concept';
  const deelverzoek =
    input.publiek && input.deelactie
      ? createHash('sha256').update(deelkeuzeJson(input)).digest('hex')
      : null;
  if (input.bericht_aan !== undefined || input.deelactie !== undefined) {
    if (
      status !== 'gepubliceerd' ||
      !input.deelactie ||
      (!input.publiek && input.bericht_aan === undefined)
    )
      throw invalid('kies ontvangers bij het publiceren', 'bericht_aan');
    const bestaand = get(
      ctx.db,
      `SELECT b.id, b.deelverzoek, b.auteur_persoon FROM gebeurtenissen g JOIN paginas b ON b.id=g.pagina_id WHERE g.actor = ? AND g.project_id = ? AND g.soort = 'pagina.aangemaakt' AND json_extract(g.gegevens, '$.deelactie') = ?`,
      ctx.actor,
      Number(project.id),
      input.deelactie,
    );
    if (bestaand) {
      if (
        deelverzoek &&
        bestaand.deelverzoek === deelverzoek &&
        bestaand.auteur_persoon === (ctx.persoon ?? null) &&
        zietPaginaPubliek(ctx.db, String(bestaand.id), ctx.persoon ?? null)
      )
        return paginaDetail(ctx.db, String(bestaand.id));
      throw conflict('deze deelactie is al uitgevoerd');
    }
  }
  if (input.publiek) controleerPubliek(ctx, Number(project.id), null, input.publiek, status);
  const ontvangers = input.publiek
    ? [...new Set(input.bericht_aan ?? [])]
    : ontvangersBijDelen(ctx.db, Number(project.id), input.tekst ?? '', input.bericht_aan ?? []);
  if (input.publiek) controleerOntvangers(ctx.db, Number(project.id), input.publiek, ontvangers);
  run(
    ctx.db,
    `INSERT INTO paginas (id, project_id, soort, titel, tekst, klaar_als, status, auteur, aangemaakt, gewijzigd,
       verzoek, verzoek_status, auteur_persoon, deelverzoek)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    Number(project.id),
    soort,
    input.titel,
    input.tekst ?? '',
    input.klaar_als ?? '',
    status,
    ctx.actor,
    ctx.now,
    ctx.now,
    verzoek,
    verzoek === null ? null : 'ingediend',
    ctx.persoon ?? null,
    deelverzoek,
  );
  if (input.publiek) schrijfPubliek(ctx.db, id, Number(project.id), input.publiek);
  if (bijlagen) {
    bijlagen(id);
    checkBlocks(
      ctx.db,
      Number(project.id),
      { tekst: input.tekst, klaar_als: input.klaar_als },
      opslaan,
      id,
    );
  }
  logEvent(
    ctx,
    'pagina.aangemaakt',
    { project_id: Number(project.id), pagina_id: id },
    { soort, titel: input.titel, status, ...(input.deelactie && { deelactie: input.deelactie }) },
  );
  meldDelen(ctx, Number(project.id), id, ontvangers, !!input.publiek);
  return paginaDetail(ctx.db, id);
}

export type PaginaPatch = {
  soort?: PaginaSoort;
  titel?: string;
  tekst?: string;
  klaar_als?: string;
  status?: PaginaStatus;
  bericht_aan?: number[];
  publiek?: Publiek;
  /** The questions of a verzoek, as a whole: what is left out is no longer there. */
  verzoek?: VerzoekVelden;
  /** The `gewijzigd` of the version the writer loaded; another one means 409. */
  gewijzigd?: string;
};

/** The answers of a request, with the references its writer could not see. */
function herstelVragen(
  nieuw: VerzoekVelden,
  bewaard: unknown,
  zicht: Zicht | undefined,
  vervangen: () => void,
) {
  const herstel = (value: unknown, oud: unknown): unknown =>
    typeof value === 'string'
      ? herstelVerwijzingen(value, String(oud ?? ''), zicht, vervangen)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, herstel(v, (oud as Row | undefined)?.[k])]),
          )
        : value;
  return herstel(nieuw, bewaard ? JSON.parse(String(bewaard)) : {}) as VerzoekVelden;
}

/** The text fields a version keeps. */
const VERSIE_VELDEN = ['titel', 'tekst', 'klaar_als', 'verzoek'] as const;

export function patchPagina(ctx: Ctx, id: string, patch: PaginaPatch, opslaan: Opslaan = {}) {
  const pagina = findPagina(ctx.db, id);
  const { gewijzigd: geladen, verzoek, bericht_aan, publiek, ...velden } = patch;
  const vervangen = new Set<string>();
  for (const veld of ['tekst', 'klaar_als'] as const)
    if (velden[veld] !== undefined)
      velden[veld] = herstelVerwijzingen(velden[veld], String(pagina[veld]), ctx.zicht, () =>
        vervangen.add(veld),
      );
  const vragen =
    verzoek &&
    herstelVragen(verzoek, pagina.verzoek, ctx.zicht, () => void vervangen.add('verzoek'));
  if (publiek && geladen === undefined)
    throw conflict('laad de pagina opnieuw om de lezers te wijzigen');
  if (pagina.deelmodus === 'personen' && velden.status === 'concept')
    throw invalid('een beperkt gedeelde pagina kan geen beheerdersconcept worden');
  if (publiek)
    controleerPubliek(
      ctx,
      Number(pagina.project_id),
      pagina,
      publiek,
      velden.status ?? pagina.status,
    );
  const publiekGewijzigd =
    publiek !== undefined &&
    JSON.stringify(
      publiek.modus === 'personen'
        ? { modus: publiek.modus, lezers: [...publiek.lezers].sort((a, b) => a - b) }
        : publiek,
    ) !== JSON.stringify(paginaPubliek(ctx.db, pagina));
  if (geladen !== undefined && geladen !== pagina.gewijzigd)
    throw conflict('de pagina is intussen gewijzigd; laad hem opnieuw en kijk wat er veranderd is');
  if (
    bericht_aan !== undefined &&
    (geladen === undefined ||
      (!publiek && (pagina.status !== 'concept' || velden.status !== 'gepubliceerd')))
  )
    throw invalid('kies ontvangers bij het publiceren van de actuele conceptversie', 'bericht_aan');
  const ontvangers = publiek
    ? [...new Set(bericht_aan ?? [])]
    : ontvangersBijDelen(
        ctx.db,
        Number(pagina.project_id),
        String(velden.tekst ?? pagina.tekst),
        bericht_aan ?? [],
      );
  if (publiek) controleerOntvangers(ctx.db, Number(pagina.project_id), publiek, ontvangers);
  if (velden.soort !== undefined && (velden.soort === 'verzoek') !== (pagina.soort === 'verzoek'))
    throw invalid(
      'soort: een verzoek blijft een verzoek, en een andere pagina wordt er geen',
      'soort',
    );
  const fields: Record<string, unknown> = {
    ...velden,
    verzoek: verzoekKolom(pagina.soort, vragen, false),
  };
  if (vragen && fields.verzoek !== undefined)
    controleerVerzoekStatus(vragen.type, String(pagina.verzoek_status));
  const changed = Object.fromEntries(
    Object.entries(fields).filter(([k, v]) => v !== undefined && v !== null && v !== pagina[k]),
  ) as Omit<PaginaPatch, 'verzoek'> & { verzoek?: string };
  if (!Object.keys(changed).length && !publiekGewijzigd && !ontvangers.length)
    return paginaDetail(ctx.db, id);
  checkBlocks(
    ctx.db,
    Number(pagina.project_id),
    { tekst: changed.tekst, klaar_als: changed.klaar_als },
    opslaan,
    id,
    pagina,
  );
  const next = { ...pagina, ...changed };
  // Strictly later than the version it replaces, so `gewijzigd` names one version only. The
  // version row gets the same moment: the old text went away when the new `gewijzigd` began.
  const vorige = String(pagina.gewijzigd);
  const now = ctx.now > vorige ? ctx.now : new Date(Date.parse(vorige) + 1).toISOString();
  if (VERSIE_VELDEN.some((k) => changed[k] !== undefined))
    run(
      ctx.db,
      `INSERT INTO pagina_versies (pagina_id, titel, tekst, klaar_als, verzoek, actor, tijd)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      String(pagina.titel),
      String(pagina.tekst),
      String(pagina.klaar_als),
      pagina.verzoek == null ? null : String(pagina.verzoek),
      ctx.actor,
      now,
    );
  run(
    ctx.db,
    'UPDATE paginas SET soort = ?, titel = ?, tekst = ?, klaar_als = ?, status = ?, verzoek = ?, gewijzigd = ? WHERE id = ?',
    String(next.soort),
    String(next.titel),
    String(next.tekst),
    String(next.klaar_als),
    String(next.status),
    next.verzoek ?? null,
    now,
    id,
  );
  if (publiekGewijzigd) schrijfPubliek(ctx.db, id, Number(pagina.project_id), publiek!);
  // Out of concept, the tasks under it become visible to the people they are assigned to.
  // That is where their reminder series starts (mailer.ts, rhythm.ts): not at creation, or the
  // first reminder would go out with the first word of the task, and the series would already be
  // half run before anyone saw the task.
  if (pagina.status === 'concept' && changed.status && changed.status !== 'concept') {
    leverToewijzingen(ctx.db, { pagina: id });
    run(
      ctx.db,
      `UPDATE taken SET reeks_sinds = ?
       WHERE pagina_id = ? AND toegewezen_aan IS NOT NULL AND status = 'open'`,
      ctx.now,
      id,
    );
  }
  logVervangen(ctx, { project_id: Number(pagina.project_id), pagina_id: id }, [...vervangen]);
  // The log keeps which fields changed and the new status, not the full text twice.
  const { tekst, klaar_als, verzoek: antwoorden, ...short } = changed;
  logEvent(
    ctx,
    changed.status ? `pagina.${changed.status}` : 'pagina.gewijzigd',
    { project_id: Number(pagina.project_id), pagina_id: id },
    {
      ...short,
      ...(publiekGewijzigd && { publiek: publiek!.modus }),
      ...(tekst !== undefined && { tekst: 'gewijzigd' }),
      ...(klaar_als !== undefined && { klaar_als: 'gewijzigd' }),
      ...(antwoorden !== undefined && { verzoek: 'gewijzigd' }),
    },
  );
  meldDelen(ctx, Number(pagina.project_id), id, ontvangers, !!publiek);
  return paginaDetail(ctx.db, id);
}

/** The versions a page's text had, newest first, without the text itself. */
export function listVersies(db: Db, id: string): Row[] {
  findPagina(db, id);
  return all(
    db,
    `SELECT id, pagina_id AS pagina, titel, length(tekst) AS tekens, actor, tijd
     FROM pagina_versies WHERE pagina_id = ? ORDER BY id DESC`,
    id,
  );
}

/** One earlier version of a page, with its text: what it was before `actor` changed it at `tijd`. */
export function versieDetail(db: Db, id: string, versie: number) {
  findPagina(db, id);
  const row = get(
    db,
    `SELECT id, pagina_id AS pagina, titel, tekst, klaar_als, verzoek, actor, tijd
     FROM pagina_versies WHERE pagina_id = ? AND id = ?`,
    id,
    versie,
  );
  if (!row) throw notFound(`onbekende versie ${versie} van pagina ${id}`);
  const { verzoek, ...versieRij } = row;
  return verzoek ? { ...versieRij, verzoek: JSON.parse(String(verzoek)) } : versieRij;
}
