import { zietPaginaPubliek } from './publiek.ts';
import { all, get, run, tx, type Db, type Row } from '../opslag/db.ts';
import { conflict, forbidden, invalid, notFound } from '../errors.ts';
import { logEvent, type Ctx } from './events.ts';
import { quoteableMarkdown } from '../blocks/markdown.ts';
import { CITAAT_DICHT, type Zicht } from '../blocks/verwijzing.ts';
import { findPagina, versieDetail } from './paginas.ts';
import { maskeerVerwijzingen } from './verwijzingen.ts';
import type { Principal } from '../toegang/principal.ts';

export const PASSAGE_STATUSES = ['open', 'opgelost', 'gearchiveerd'] as const;
type PassageStatus = (typeof PASSAGE_STATUSES)[number];
type Reactie = { tekst: string; vermeldingen?: number[] };
type Passage = Reactie & { citaat: string; versie: string; voor?: string; na?: string };
type Vermelding = { id: number; naam: string };

type Gesprek = {
  id: number;
  citaat: string;
  versie: string;
  status: PassageStatus;
  auteur: string;
  aangemaakt: string;
  gewijzigd: string;
};
type Passagereactie = Omit<Reactie, 'vermeldingen'> & {
  id: number;
  gesprek_id: number;
  auteur: string;
  aangemaakt: string;
};
type PassageView = Gesprek &
  Partial<Context> & {
    positie: number | null;
    aantal: number;
    reacties: (Omit<Passagereactie, 'gesprek_id'> & { vermeldingen: Vermelding[] })[];
  };

const GESPREK = 'id, citaat, versie, status, auteur, aangemaakt, gewijzigd, citaat_voor, citaat_na';
const normaliseer = (tekst: string) => tekst.trim().replace(/\s+/gu, ' ');

// A snapshot records the text being *replaced* at tijd. Status-only changes also
// advance gewijzigd but do not replace the text. listVersies returns newest first.
export function oorspronkelijkeVersies(
  gesprekken: { id: number; versie: string }[],
  versies: { id: number; tijd: string }[],
) {
  const links = new Map<number, number>();
  for (const gesprek of gesprekken) {
    const bron = versies.findLast((v) => v.tijd > gesprek.versie);
    if (bron) links.set(gesprek.id, bron.id);
  }
  return links;
}

type Bron = { veld: 'titel' | 'tekst' | 'klaar_als'; tekst: string };

// A reference hidden from this reader ends a piece of text, like a block: a quote, its context
// and a guess at the title are only ever weighed against what this reader sees. That is the
// masked text, the one every answer gives them: read from the stored text, a title that a page
// shows as plain text (in a status label, in the alt text of an image) could be quoted.
function bronnen(pagina: Row, zicht?: Zicht): Bron[] {
  const gezien = (tekst: string) => (zicht ? maskeerVerwijzingen(tekst, zicht) : tekst);
  return [
    { veld: 'titel', tekst: normaliseer(String(pagina.titel)) },
    ...(['tekst', 'klaar_als'] as const).flatMap((veld) =>
      quoteableMarkdown(gezien(String(pagina[veld]))).map((tekst) => ({
        veld,
        tekst: normaliseer(tekst),
      })),
    ),
  ];
}

type Context = { voor: string; na: string };

function omgeving(bron: string, start: number, eind: number): Context {
  // Match passages.js, including the boundary between two UTF-16 code units.
  return {
    voor: bron
      .slice(Math.max(0, start - 81), start)
      .trimEnd()
      .slice(-80)
      .replace(/^[\uDC00-\uDFFF]/u, '')
      .trimStart(),
    na: bron
      .slice(eind, eind + 81)
      .trimStart()
      .slice(0, 80)
      .replace(/[\uD800-\uDBFF]$/u, '')
      .trimEnd(),
  };
}

// Only call with a version visible to the reader. These are possible locations,
// not a claim that the author meant the first occurrence.
export function citaatFragmenten(versie: Row, citaten: string[]) {
  const teksten = bronnen(versie);
  return citaten.map((citaat) => {
    const fragmenten: Context[] = [];
    for (const { tekst: bron } of teksten) {
      for (let i = bron.indexOf(citaat); i !== -1; i = bron.indexOf(citaat, i + 1)) {
        fragmenten.push(omgeving(bron, i, i + citaat.length));
        if (fragmenten.length === 6) return fragmenten;
      }
    }
    return fragmenten;
  });
}

function vind(teksten: Bron[], citaat: string, context?: Context) {
  let aantal = 0;
  let treffers = 0;
  let positie: number | null = null;
  let gevonden: Context | undefined;
  let veld: Bron['veld'] | undefined;
  for (const deel of teksten) {
    const bron = deel.tekst;
    for (let i = bron.indexOf(citaat); i !== -1; i = bron.indexOf(citaat, i + 1)) {
      aantal++;
      if (!context && aantal > 1) continue;
      const hier = omgeving(bron, i, i + citaat.length);
      if (aantal === 1) {
        gevonden = hier;
        veld = deel.veld;
      }
      if (context && (hier.voor !== context.voor || hier.na !== context.na)) continue;
      treffers++;
      positie = aantal;
      veld = deel.veld;
      gevonden = hier;
    }
  }
  return { aantal, veld, positie: (context ? treffers : aantal) === 1 ? positie : null, gevonden };
}

// A unique quote can also be deleted and reused elsewhere. Require continuity
// next to it, tolerating edits farther away or a new introduction/conclusion.
function zelfdeOmgeving(oud: Context, nu: Context) {
  const voor = oud.voor.slice(-24);
  const na = oud.na.slice(0, 24);
  if (!voor && !na) return !nu.voor && !nu.na;
  return nu.voor.endsWith(voor) && nu.na.startsWith(na);
}

type BronGesprek = Gesprek & { citaat_voor: string | null; citaat_na: string | null };

function locaties(db: Db, pagina: string, gesprekken: BronGesprek[], zicht: Zicht) {
  const page = findPagina(db, pagina);
  const nu = bronnen(page, zicht);
  const alles = bronnen(page);
  const versies = gesprekken.some((g) => g.versie !== page.gewijzigd)
    ? all(db, 'SELECT id, tijd FROM pagina_versies WHERE pagina_id = ? ORDER BY id DESC', pagina)
    : [];
  const links = oorspronkelijkeVersies(gesprekken, versies as { id: number; tijd: string }[]);
  const cache = new Map<number, { zicht: Bron[]; alles: Bron[] }>();
  return gesprekken.map(({ citaat_voor, citaat_na, ...gesprek }) => {
    const id = links.get(gesprek.id);
    if (id !== undefined && !cache.has(id)) {
      const versie = versieDetail(db, pagina, id);
      cache.set(id, { zicht: bronnen(versie, zicht), alles: bronnen(versie) });
    }
    const bron = id === undefined ? { zicht: nu, alles } : cache.get(id)!;
    const toen = bron.zicht;
    const context =
      citaat_voor !== null && citaat_na !== null ? { voor: citaat_voor, na: citaat_na } : undefined;
    const oud = vind(toen, gesprek.citaat, context);
    // In the text it was taken from, but not in what this reader sees of it.
    if (!oud.aantal && vind(bron.alles, gesprek.citaat).aantal)
      return { ...gesprek, citaat: CITAAT_DICHT, aantal: 0, positie: null };
    const huidig = toen === nu ? oud : vind(nu, gesprek.citaat, context);
    // Compare uniqueness on both sides. Never expose the previous context: readers
    // of a published page need not have access to its history.
    const enkel = oud.aantal === 1 && huidig.aantal === 1;
    let positie = oud.positie !== null && oud.veld === huidig.veld ? huidig.positie : null;
    if (enkel && oud.veld === huidig.veld) {
      positie = zelfdeOmgeving(oud.gevonden!, huidig.gevonden!) ? 1 : null;
    }
    return {
      ...gesprek,
      aantal: huidig.aantal,
      positie,
      ...(positie !== null ? huidig.gevonden : undefined),
    };
  });
}

function eligiblePeople(
  db: Db,
  projectId: number,
  principal: Principal,
  pagina: string,
): Vermelding[] {
  const persoon = principal.soort === 'persoon' ? principal.persoon : null;
  // A person's organisations follow from their memberships in organisation projects.
  // Tokens have no organisation membership of their own.
  return all(
    db,
    `SELECT p.id, p.naam FROM personen p
     WHERE p.eigenaar = 1 OR EXISTS (
       SELECT 1 FROM lidmaatschappen l WHERE l.persoon_id = p.id AND l.project_id = ?
     ) OR EXISTS (
       SELECT 1 FROM lidmaatschappen kandidaat
       JOIN projecten doel ON doel.id = kandidaat.project_id
       JOIN projecten eigen ON eigen.organisatie_id = doel.organisatie_id
       JOIN lidmaatschappen lid ON lid.project_id = eigen.id
       WHERE kandidaat.persoon_id = p.id AND lid.persoon_id = ?
     )
     ORDER BY p.naam COLLATE NOCASE, p.id`,
    projectId,
    persoon,
  ).filter((r) => zietPaginaPubliek(db, pagina, Number(r.id))) as Vermelding[];
}

/** Called after the access layer has checked that the principal can see this page. */
export function searchPassageMentions(
  db: Db,
  id: string,
  principal: Principal,
  q: string,
  ids?: number[],
) {
  const page = findPagina(db, id);
  const query = q.trim().toLowerCase();
  const matches = eligiblePeople(db, Number(page.project_id), principal, id).filter(({ naam }) =>
    naam.toLowerCase().includes(query),
  );
  if (ids === undefined) return matches.slice(0, 20);
  const chosen = new Set(ids);
  return matches.filter(({ id }) => chosen.has(id));
}

function list(
  db: Db,
  pagina: string,
  projectId: number,
  principal: Principal,
  zicht: Zicht,
  threadId?: number,
): PassageView[] {
  const where = threadId === undefined ? 'g.pagina_id = ?' : 'g.pagina_id = ? AND g.id = ?';
  const params = threadId === undefined ? [pagina] : [pagina, threadId];
  const threads = all(
    db,
    `SELECT ${GESPREK} FROM passagegesprekken g WHERE ${where} ORDER BY g.id`,
    ...params,
  ) as BronGesprek[];
  if (!threads.length) return [];

  const reacties = all(
    db,
    `SELECT r.id, r.gesprek_id, r.auteur, r.tekst, r.aangemaakt FROM passagereacties r
     JOIN passagegesprekken g ON g.id = r.gesprek_id WHERE ${where} ORDER BY r.id`,
    ...params,
  ) as Passagereactie[];
  const eligible = new Map(eligiblePeople(db, projectId, principal, pagina).map((p) => [p.id, p]));
  const mentions = new Map<number, Vermelding[]>();
  const records = all(
    db,
    `SELECT v.reactie_id, v.persoon_id FROM passagevermeldingen v
     JOIN passagereacties r ON r.id = v.reactie_id
     JOIN passagegesprekken g ON g.id = r.gesprek_id WHERE ${where} ORDER BY v.persoon_id`,
    ...params,
  );
  for (const { reactie_id, persoon_id } of records) {
    const person = eligible.get(Number(persoon_id));
    if (!person) continue;
    const reactie = Number(reactie_id);
    const people = mentions.get(reactie) ?? [];
    people.push(person);
    mentions.set(reactie, people);
  }
  const byThread = new Map<number, PassageView['reacties']>();
  for (const { gesprek_id, ...reactie } of reacties) {
    const replies = byThread.get(gesprek_id) ?? [];
    replies.push({ ...reactie, vermeldingen: mentions.get(reactie.id) ?? [] });
    byThread.set(gesprek_id, replies);
  }
  return locaties(db, pagina, threads, zicht).map((thread) => ({
    ...thread,
    reacties: byThread.get(thread.id) ?? [],
  }));
}

export function listPassages(db: Db, id: string, principal: Principal, zicht: Zicht) {
  return list(db, id, Number(findPagina(db, id).project_id), principal, zicht);
}

function zichtIn(ctx: Ctx): Zicht {
  if (!ctx.zicht) throw new Error('passages.ts: de schrijver heeft geen zicht');
  return ctx.zicht;
}

function paginaVoorPassage(db: Db, id: string) {
  const page = findPagina(db, id);
  if (page.status === 'concept') throw forbidden('op een concept kun je niet reageren');
  return page;
}

function thread(db: Db, id: string, threadId: number) {
  const found = get(
    db,
    'SELECT auteur, status FROM passagegesprekken WHERE pagina_id = ? AND id = ?',
    id,
    threadId,
  );
  if (!found) throw notFound(`onbekend passagegesprek ${threadId}`);
  return found;
}

function schrijfReactie(
  ctx: Ctx,
  projectId: number,
  principal: Principal,
  threadId: number,
  input: Reactie,
) {
  const vermeldingen = [...new Set(input.vermeldingen)];
  if (vermeldingen.length) {
    const eligible = new Set(
      eligiblePeople(
        ctx.db,
        projectId,
        principal,
        String(
          get(ctx.db, 'SELECT pagina_id FROM passagegesprekken WHERE id = ?', threadId)?.pagina_id,
        ),
      ).map(({ id }) => id),
    );
    if (vermeldingen.some((id) => !eligible.has(id)))
      throw invalid('een vermelding is niet beschikbaar', 'vermeldingen');
  }
  const reactie = Number(
    run(
      ctx.db,
      'INSERT INTO passagereacties (gesprek_id, auteur, tekst, aangemaakt) VALUES (?, ?, ?, ?)',
      threadId,
      ctx.actor,
      input.tekst,
      ctx.now,
    ).lastInsertRowid,
  );
  for (const persoon of vermeldingen)
    run(
      ctx.db,
      'INSERT INTO passagevermeldingen (reactie_id, persoon_id) VALUES (?, ?)',
      reactie,
      persoon,
    );
  return reactie;
}

export function startPassage(ctx: Ctx, id: string, principal: Principal, input: Passage) {
  return tx(ctx.db, () => {
    const page = paginaVoorPassage(ctx.db, id);
    if (input.versie !== page.gewijzigd)
      throw conflict('de pagina is intussen gewijzigd; laad hem opnieuw en selecteer de passage');
    const citaat = normaliseer(input.citaat);
    const teksten = bronnen(page, zichtIn(ctx));
    if (!citaat || !teksten.some((bron) => bron.tekst.includes(citaat)))
      throw invalid('selecteer een passage uit de pagina', 'citaat');
    const context =
      input.voor !== undefined && input.na !== undefined
        ? { voor: normaliseer(input.voor), na: normaliseer(input.na) }
        : undefined;
    const selectie = context && vind(teksten, citaat, context).positie ? context : undefined;
    const projectId = Number(page.project_id);
    const threadId = Number(
      run(
        ctx.db,
        `INSERT INTO passagegesprekken (pagina_id, versie, citaat, auteur, aangemaakt, gewijzigd, citaat_voor, citaat_na)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.versie,
        citaat,
        ctx.actor,
        ctx.now,
        ctx.now,
        selectie?.voor ?? null,
        selectie?.na ?? null,
      ).lastInsertRowid,
    );
    const reactie = schrijfReactie(ctx, projectId, principal, threadId, input);
    logEvent(
      ctx,
      'passagegesprek.aangemaakt',
      { project_id: projectId, pagina_id: id },
      { id: threadId, reactie },
    );
    return list(ctx.db, id, projectId, principal, zichtIn(ctx), threadId)[0]!;
  });
}

export function replyPassage(
  ctx: Ctx,
  id: string,
  threadId: number,
  principal: Principal,
  input: Reactie,
) {
  return tx(ctx.db, () => {
    const projectId = Number(paginaVoorPassage(ctx.db, id).project_id);
    if (thread(ctx.db, id, threadId).status === 'gearchiveerd')
      throw conflict('heropen het passagegesprek voordat je reageert');
    const reactie = schrijfReactie(ctx, projectId, principal, threadId, input);
    run(ctx.db, 'UPDATE passagegesprekken SET gewijzigd = ? WHERE id = ?', ctx.now, threadId);
    logEvent(
      ctx,
      'passagegesprek.reactie',
      { project_id: projectId, pagina_id: id },
      { id: threadId, reactie },
    );
    return list(ctx.db, id, projectId, principal, zichtIn(ctx), threadId)[0]!;
  });
}

export function patchPassage(
  ctx: Ctx,
  id: string,
  threadId: number,
  principal: Principal,
  status: PassageStatus,
  moderator: boolean,
) {
  return tx(ctx.db, () => {
    const projectId = Number(paginaVoorPassage(ctx.db, id).project_id);
    const current = thread(ctx.db, id, threadId);
    if (!moderator && current.auteur !== ctx.actor)
      throw forbidden(
        'alleen de schrijver van dit passagegesprek of een beheerder kan de status wijzigen',
      );
    if (current.status !== status) {
      run(
        ctx.db,
        'UPDATE passagegesprekken SET status = ?, gewijzigd = ? WHERE id = ?',
        status,
        ctx.now,
        threadId,
      );
      logEvent(
        ctx,
        'passagegesprek.status',
        { project_id: projectId, pagina_id: id },
        { id: threadId, status },
      );
    }
    return list(ctx.db, id, projectId, principal, zichtIn(ctx), threadId)[0]!;
  });
}
