import { zietPaginaPubliek, zietTaakPubliek } from '../domein/publiek.ts';
// Meldingen (SAM-19, architectuur § Meldingen): who hears of what
// happened, derived from the log. One rule: you hear what you follow, not everything in a
// project, and never what you did yourself. There is no follow table: who follows a task or a
// page is read from the task, the page and the log at the moment of asking. The one exception
// is what a person chose about a task themselves (taakvolgen, SAM-60).
//
//   - A task is followed by its assignee, its maker, everyone who commented on it and everyone
//     a reaction on it mentions (SAM-58, reactievermeldingen.ts), as long as that reaction stands.
//     Since SAM-60 a person's own choice (volgen.ts, migration 027) wins over the last two and
//     can add a project member; the assignee and the maker always follow (taskFollowReasons).
//   - A page is followed by its author, by whoever has a task under it, by everyone who
//     commented on it and by everyone a reaction on it mentions (SAM-66), as long as that
//     reaction stands.
//   - The maker of a task or page, and the author of a comment, is the person in the actor
//     (persoon:<id>); `eigenaar` and agent:<naam> are the owner (SAM-18): what Jaap's CLI,
//     his agents and the project tokens make is his. So a klaarmelding on a task an agent
//     made reaches Jaap.
//   - Who caused an event is the person in the actor; `eigenaar` is the owner. An agent is
//     nobody: what an agent does is news for Jaap too, so scripts and timers with the owner
//     token send X-Samen-Agent (without it they are Jaap himself, and he hears nothing).
//
// The owner's task notifications (reactions, reopenings) go to his existing push channel. For
// everyone else news stands under Meldingen; only a mention or a page shared with someone is a
// reason for mail (SAM-143, mail/bericht.ts).
//
// Kwestie (SAM-52, kwestie.ts): on a task or page that carries the key of a repo item, every
// reaction, klaarmelding, reopening and passage reaction also reaches the owner, whether he
// follows it or not, and always on his own channel: one push per event, never a mail besides.
// That is how a signal finds its way back to the repo. A
// passage reaction is news only there: elsewhere passage talk stays in the inbox, as before.

// Visibility is the access layer's (access.ts), weighed per person when asked: the event's
// project is one of theirs (a membership, or the flag eigenaar), and nothing from a concept,
// for anyone: not when the page or the task's page is a concept now, and not when it was one
// at the moment of the event. What a mail says about others is a name, never a mail address.

import { zichtVan, zonderVerborgen } from '../domein/verwijzingen.ts';
import { kopijVoor } from '../taal/kopij.ts';
import type { Taal } from '../taal/profieltaal.ts';
import { all, get, type Db, type Row } from '../opslag/db.ts';
import { gedeeldeNaam, naamVoorJaap } from '../domein/auteur.ts';
import { kwestieVan } from '../domein/kwestie.ts';
import { mentionedIn, mentionedUnder } from '../domein/reactievermeldingen.ts';

/** Where someone finds it: under Meldingen, or (the eigenaar) also as a push. */
export type Kanaal = 'inbox' | 'eigenaar';

export type MeldSoort =
  | 'klaar_gemeld'
  | 'reactie'
  | 'heropend'
  | 'gewijzigd'
  | 'afgerond'
  | 'vervallen'
  | 'weggehaald'
  | 'pagina_vermelding'
  | 'pagina_gedeeld'
  | 'pagina_nieuw'
  | 'pagina_gewijzigd'
  | 'verzoek_status'
  | 'verzoek_samenvatting'
  | 'passagereactie';

export type Ontvanger = { persoon: number; kanaal: Kanaal };

/** One event, weighed: what kind of news it is and who hears it, on which channel. */
export type Weging = { soort: MeldSoort; ontvangers: Ontvanger[] };

/** An event row as it is in the database (gegevens still JSON text). */
export type Gebeurtenis = Row & {
  id: number;
  actor: string;
  tijd: string;
  soort: string;
  project_id: number | null;
  pagina_id: string | null;
  taak_id: string | null;
  persoon_id: number | null;
  gegevens: string;
};

const STATUS_SOORTEN = ['aangemaakt', 'concept', 'gepubliceerd', 'afgerond'].flatMap((s) => [
  `pagina.${s}`,
  `briefing.${s}`,
]);

export const ownerId = (db: Db): number | null => {
  const row = get(db, 'SELECT id FROM personen WHERE eigenaar = 1');
  return row ? Number(row.id) : null;
};

/** The person who caused an event: persoon:<id>, or the owner for `eigenaar`. Agents are nobody. */
export function causer(actor: string, owner: number | null): number | null {
  if (actor.startsWith('persoon:')) return Number(actor.slice(8));
  if (actor === 'eigenaar') return owner;
  return null;
}

/** Whose a thing is that this actor made or wrote: also the owner for his agents. */
export function makerOf(actor: string, owner: number | null): number | null {
  if (actor.startsWith('agent:')) return owner;
  return causer(actor, owner);
}

/** A page's status right after event `id`, from the log. */
function paginaStatusAt(db: Db, pagina: string, id: number): string | null {
  const row = get(
    db,
    `SELECT soort, gegevens FROM gebeurtenissen
     WHERE pagina_id = ? AND id <= ? AND soort IN (${STATUS_SOORTEN.map(() => '?').join(', ')})
     ORDER BY id DESC LIMIT 1`,
    pagina,
    id,
    ...STATUS_SOORTEN,
  );
  if (!row) return null;
  const soort = String(row.soort);
  if (soort.endsWith('.aangemaakt'))
    return (JSON.parse(String(row.gegevens)) as { status?: string }).status ?? 'concept';
  return soort.slice(soort.indexOf('.') + 1);
}

const isConcept = (db: Db, pagina: string | null): boolean =>
  pagina !== null && !!get(db, `SELECT 1 FROM paginas WHERE id = ? AND status = 'concept'`, pagina);

/**
 * Whether this person may hear of this event: it is in one of their projects, and nothing of
 * it is or was in a concept. The same reach as the access layer, asked now.
 */
export function ziet(db: Db, persoon: number, e: Gebeurtenis, owner: number | null): boolean {
  if (e.project_id === null) return false;
  if (
    persoon !== owner &&
    !get(
      db,
      'SELECT 1 FROM lidmaatschappen WHERE persoon_id = ? AND project_id = ?',
      persoon,
      e.project_id,
    )
  )
    return false;
  if (e.pagina_id !== null) {
    if (!zietPaginaPubliek(db, e.pagina_id, persoon) || isConcept(db, e.pagina_id)) return false;
    if (paginaStatusAt(db, e.pagina_id, e.id) === 'concept') return false;
  }
  if (e.taak_id !== null) {
    const task = get(db, 'SELECT pagina_id FROM taken WHERE id = ?', e.taak_id);
    if (
      !task ||
      !zietTaakPubliek(db, e.taak_id, persoon) ||
      isConcept(db, task.pagina_id as string | null)
    )
      return false;
  }
  return true;
}

function taskMaker(db: Db, taak: string, owner: number | null): number | null {
  const row = get(
    db,
    `SELECT actor FROM gebeurtenissen WHERE taak_id = ? AND soort = 'taak.aangemaakt'
     ORDER BY id LIMIT 1`,
    taak,
  );
  return row ? makerOf(String(row.actor), owner) : null;
}

function taskAssignee(db: Db, taak: string): number | null {
  const row = get(db, 'SELECT toegewezen_aan FROM taken WHERE id = ?', taak);
  return row?.toegewezen_aan == null ? null : Number(row.toegewezen_aan);
}

/** Why someone follows a task: the first that applies, in this order (SAM-60). */
export type VolgReden = 'toegewezen' | 'maker' | 'gekozen' | 'vermelding' | 'reactie';

/**
 * Who follows a task now, and why. The assignee and the maker always. Whoever chose to follow
 * (taakvolgen, volgen.ts). Whoever commented, or is mentioned in a standing reaction, unless
 * they chose not to: that choice holds until a later reaction gives a new reason, because they
 * comment again or someone mentions them again. Visibility is weighed after this (`ziet`).
 */
export function taskFollowReasons(
  db: Db,
  taak: string,
  owner: number | null,
): Map<number, VolgReden> {
  const reasons = new Map<number, VolgReden>();
  const add = (persoon: number | null, reden: VolgReden) => {
    if (persoon !== null && !reasons.has(persoon)) reasons.set(persoon, reden);
  };
  add(taskAssignee(db, taak), 'toegewezen');
  add(taskMaker(db, taak, owner), 'maker');
  const keuzes = new Map(
    all(db, 'SELECT persoon_id, volgt, tot_reactie FROM taakvolgen WHERE taak_id = ?', taak).map(
      (r) => [
        Number(r.persoon_id),
        { volgt: Number(r.volgt) === 1, tot: Number(r.tot_reactie ?? 0) },
      ],
    ),
  );
  for (const [persoon, keuze] of keuzes) if (keuze.volgt) add(persoon, 'gekozen');
  // A reason from a reaction counts, unless the person turned following off after it.
  const telt = (persoon: number, reactie: number) => {
    const keuze = keuzes.get(persoon);
    return !keuze || reactie > keuze.tot;
  };
  for (const [persoon, reactie] of mentionedUnder(db, 'taken', taak))
    if (telt(persoon, reactie)) add(persoon, 'vermelding');
  for (const r of all(
    db,
    'SELECT auteur, max(id) AS reactie FROM reacties WHERE taak_id = ? GROUP BY auteur',
    taak,
  )) {
    const persoon = makerOf(String(r.auteur), owner);
    if (persoon !== null && telt(persoon, Number(r.reactie))) add(persoon, 'reactie');
  }
  return reasons;
}

/** Everyone who follows the task now (taskFollowReasons). */
const taskFollowers = (db: Db, taak: string, owner: number | null): number[] => [
  ...taskFollowReasons(db, taak, owner).keys(),
];

/**
 * The author, everyone who commented, everyone a standing reaction mentions (SAM-66) and whoever
 * has a task under the page or supports the request.
 */
function pageFollowers(db: Db, pagina: string, owner: number | null): number[] {
  const page = get(db, 'SELECT auteur, auteur_persoon FROM paginas WHERE id = ?', pagina);
  const assignees = all(
    db,
    'SELECT DISTINCT toegewezen_aan FROM taken WHERE pagina_id = ? AND toegewezen_aan IS NOT NULL',
    pagina,
  ).map((r) => Number(r.toegewezen_aan));
  const authors = all(db, 'SELECT DISTINCT auteur FROM reacties WHERE pagina_id = ?', pagina).map(
    (r) => makerOf(String(r.auteur), owner),
  );
  const mentioned = mentionedUnder(db, 'paginas', pagina).keys();
  const supporters = all(db, 'SELECT persoon_id FROM verzoeksteun WHERE pagina_id = ?', pagina).map(
    (r) => Number(r.persoon_id),
  );
  return [
    page
      ? page.auteur_persoon == null
        ? makerOf(String(page.auteur), owner)
        : Number(page.auteur_persoon)
      : null,
    ...assignees,
    ...authors,
    ...mentioned,
    ...supporters,
  ].filter((p): p is number => p !== null);
}

/** Everyone with a role in the project: the members, and the owner. */
function projectMembers(db: Db, project: number, owner: number | null): number[] {
  const members = all(
    db,
    'SELECT persoon_id FROM lidmaatschappen WHERE project_id = ?',
    project,
  ).map((r) => Number(r.persoon_id));
  return owner === null ? members : [...members, owner];
}

type Rule = {
  soort: MeldSoort;
  wie: number[];
  /** About a task: the owner hears it on his own channel. */
  push?: boolean;
  /** The owner hears it as the maker of the task: on his own channel. */
  maker?: boolean;
  /** About a kwestie: the owner hears it on his own channel. */
  kwestie?: boolean;
};

/** What reaches the owner about a kwestie, whatever he follows. */
const KWESTIE_SOORTEN: Record<string, MeldSoort> = {
  'taak.reactie': 'reactie',
  'pagina.reactie': 'reactie',
  'taak.klaar_gemeld': 'klaar_gemeld',
  'taak.heropend': 'heropend',
  'passagegesprek.aangemaakt': 'passagereactie',
  'passagegesprek.reactie': 'passagereactie',
};

/** Which kind of news an event is, and to whom before visibility; null if it is no news. */
function rule(db: Db, e: Gebeurtenis, g: Record<string, unknown>, owner: number | null) {
  const base = followRule(db, e, g, owner);
  const soort = KWESTIE_SOORTEN[e.soort];
  if (soort === undefined || owner === null || kwestieVan(db, e) === null) return base;
  return base
    ? { ...base, wie: [...base.wie, owner], kwestie: true }
    : { soort, wie: [owner], kwestie: true };
}

/** The news for who follows a task or page (the rules at the top of this file). */
function followRule(
  db: Db,
  e: Gebeurtenis,
  g: Record<string, unknown>,
  owner: number | null,
): Rule | null {
  const taak = e.taak_id;
  switch (e.soort) {
    case 'taak.klaar_gemeld': {
      const maker = taak === null ? null : taskMaker(db, taak, owner);
      return maker === null ? null : { soort: 'klaar_gemeld', wie: [maker], maker: true };
    }
    case 'taak.reactie':
      return taak === null
        ? null
        : { soort: 'reactie', wie: taskFollowers(db, taak, owner), push: true };
    case 'pagina.gedeeld':
      return e.pagina_id !== null && e.persoon_id !== null
        ? { soort: 'pagina_gedeeld', wie: [e.persoon_id], push: true }
        : null;
    case 'pagina.vermelding':
      return e.pagina_id !== null && e.persoon_id !== null
        ? { soort: 'pagina_vermelding', wie: [e.persoon_id], push: true }
        : null;
    case 'pagina.reactie':
      return e.pagina_id === null
        ? null
        : { soort: 'reactie', wie: pageFollowers(db, e.pagina_id, owner), push: true };
    case 'verzoek.samenvatting':
    case 'verzoek.status':
      if (e.pagina_id === null) return null;
      if (
        e.soort === 'verzoek.samenvatting' &&
        (g.samenvatting !== 'gewijzigd' ||
          !get(db, 'SELECT samenvatting FROM paginas WHERE id = ?', e.pagina_id)?.samenvatting)
      )
        return null;
      return {
        soort: e.soort === 'verzoek.status' ? 'verzoek_status' : 'verzoek_samenvatting',
        wie: pageFollowers(db, e.pagina_id, owner),
        push: true,
      };
    case 'taak.heropend':
      return e.persoon_id === null || taak === null || taskAssignee(db, taak) !== e.persoon_id
        ? null
        : { soort: 'heropend', wie: [e.persoon_id], push: true };
    case 'taak.gewijzigd': {
      if (!taak || !['titel', 'vraag', 'beschrijving', 'deadline'].some((k) => k in g)) return null;
      // The assignee who had the task then: whoever got it later had it new, by mail.
      const row = get(db, 'SELECT toegewezen_aan, toegewezen_op FROM taken WHERE id = ?', taak);
      return row?.toegewezen_aan == null || String(row.toegewezen_op) > String(e.tijd)
        ? null
        : { soort: 'gewijzigd', wie: [Number(row.toegewezen_aan)] };
    }
    case 'taak.afgerond':
    case 'taak.vervallen':
      return e.persoon_id === null
        ? null
        : {
            soort: e.soort === 'taak.afgerond' ? 'afgerond' : 'vervallen',
            wie: [e.persoon_id],
          };
    case 'taak.toegewezen': {
      const van = g.van == null ? null : Number(g.van);
      return van === null || van === (g.naar == null ? null : Number(g.naar))
        ? null
        : { soort: 'weggehaald', wie: [van] };
    }
    case 'pagina.aangemaakt':
      return g.status === 'gepubliceerd' && e.project_id !== null
        ? { soort: 'pagina_nieuw', wie: projectMembers(db, e.project_id, owner) }
        : null;
    case 'pagina.gepubliceerd': {
      if (e.pagina_id === null || e.project_id === null) return null;
      // A completed page was already visible too. The old briefing events survived migration 004.
      const wasVisible = get(
        db,
        `SELECT 1 FROM gebeurtenissen WHERE pagina_id = ? AND id < ? AND (
        soort IN ('pagina.gepubliceerd', 'briefing.gepubliceerd', 'pagina.afgerond', 'briefing.afgerond')
        OR (soort IN ('pagina.aangemaakt', 'briefing.aangemaakt')
            AND json_extract(gegevens, '$.status') IN ('gepubliceerd', 'afgerond'))) LIMIT 1`,
        e.pagina_id,
        e.id,
      );
      return wasVisible
        ? { soort: 'pagina_gewijzigd', wie: pageFollowers(db, e.pagina_id, owner) }
        : { soort: 'pagina_nieuw', wie: projectMembers(db, e.project_id, owner) };
    }
    case 'pagina.gewijzigd':
    case 'pagina.afgerond':
      return e.pagina_id === null
        ? null
        : { soort: 'pagina_gewijzigd', wie: pageFollowers(db, e.pagina_id, owner) };
    default:
      return null;
  }
}

export function nieuwsregel(db: Db, e: Gebeurtenis, owner: number | null): Rule | null {
  const regel = rule(db, e, JSON.parse(e.gegevens), owner);
  if (regel?.soort === 'reactie' && reactionText(db, e) === null) return null;
  if (regel?.soort === 'passagereactie' && passageText(db, e) === null) return null;
  return regel;
}

/**
 * One event weighed: its kind of news and who hears it, on which channel, as it is now. Not
 * the one who caused it, and nobody who does not see it. Null when it is no news to anyone.
 */
export function weeg(db: Db, e: Gebeurtenis, owner = ownerId(db)): Weging | null {
  const r = nieuwsregel(db, e, owner);
  if (!r) return null;
  const self = causer(e.actor, owner);
  const ontvangers: Ontvanger[] = [];
  for (const persoon of new Set(r.wie)) {
    if (persoon === self || !ziet(db, persoon, e, owner)) continue;
    const kanaal: Kanaal =
      persoon === owner && (r.maker || r.kwestie || (r.push && e.taak_id !== null))
        ? 'eigenaar'
        : 'inbox';
    ontvangers.push({ persoon, kanaal });
  }
  return ontvangers.length ? { soort: r.soort, ontvangers } : null;
}

export const EVENT_COLUMNS = `id, tijd, actor, soort, project_id, pagina_id, taak_id, persoon_id, gegevens`;

export function eventById(db: Db, id: number): Gebeurtenis | undefined {
  return get(db, `SELECT ${EVENT_COLUMNS} FROM gebeurtenissen WHERE id = ?`, id) as
    Gebeurtenis | undefined;
}

// ------------------------------------------------------------------- the words

/** An actor as a name for this person to read: Jaap or a member of the project. */
export function actorName(
  db: Db,
  actor: string,
  project: number | null,
  taal: Taal = 'nl',
): string {
  const lid = (persoon: number) => {
    const row = get(
      db,
      `SELECT pe.naam FROM personen pe JOIN lidmaatschappen l ON l.persoon_id = pe.id
       WHERE pe.id = ? AND l.project_id = ?`,
      persoon,
      project,
    );
    return row ? String(row.naam) : undefined;
  };
  return gedeeldeNaam(actor, ownerId(db), lid, kopijVoor(taal).tekst) ?? 'Camp';
}

function reactionText(db: Db, e: Gebeurtenis): string | null {
  const { reactie } = JSON.parse(e.gegevens) as { reactie?: number };
  if (reactie === undefined) return null;
  const row = get(
    db,
    `SELECT tekst FROM reacties WHERE id = ? AND ingetrokken IS NULL
      AND (${e.taak_id === null ? 'pagina_id' : 'taak_id'}) = ?`,
    reactie,
    e.taak_id ?? e.pagina_id,
  );
  return row ? String(row.tekst) : null;
}

function passageText(db: Db, e: Gebeurtenis): string | null {
  const { reactie } = JSON.parse(e.gegevens) as { reactie?: number };
  if (reactie === undefined || e.pagina_id === null) return null;
  const row = get(
    db,
    `SELECT r.tekst FROM passagereacties r JOIN passagegesprekken g ON g.id = r.gesprek_id
     WHERE r.id = ? AND g.pagina_id = ?`,
    reactie,
    e.pagina_id,
  );
  return row ? String(row.tekst) : null;
}

// ------------------------------------------------------------- Jaap's channel

/**
 * Who a reaction mentions, for the title of a push: "je" when the owner is among them, else
 * the names ("A", "A en B", "A, B en C", "A, B en 2 anderen").
 */
function wieVermeld(mensen: readonly { id: number; naam: string }[], owner: number): string {
  if (mensen.some(({ id }) => id === owner)) return 'je';
  const namen = mensen.map(({ naam }) => naam);
  if (namen.length > 3) return `${namen.slice(0, 2).join(', ')} en ${namen.length - 2} anderen`;
  return namen.length > 1 ? `${namen.slice(0, -1).join(', ')} en ${namen.at(-1)}` : namen[0]!;
}

/** How far one call looks in the log, at most. */
const SCAN = 1000;

/**
 * The meldingen for the owner after event `na`, oldest first, each ready to become one push:
 * a title, the text of the comment or note if there is one, and a link. `tot` is the last
 * event looked at: the caller's next `na`, also when nothing in between was for Jaap.
 *
 * `kwestie` is the key of the repo item the task or page mirrors (kwestie.ts), null without
 * one; the title then starts with it. Meldingen about a page (a reaction or passage reaction
 * on a page with a kwestie) come only with `paginas`: their link is /b/…, and `taak` is null.
 */
export function listMeldingen(
  db: Db,
  opts: { na?: number; limit?: number; publicUrl: string; paginas?: boolean },
) {
  const owner = ownerId(db);
  const na = opts.na ?? 0;
  const limit = opts.limit ?? 100;
  const events = all(
    db,
    `SELECT ${EVENT_COLUMNS} FROM gebeurtenissen WHERE id > ? ORDER BY id LIMIT ?`,
    na,
    SCAN,
  ) as Gebeurtenis[];
  const meldingen = [];
  let tot = na;
  for (const e of events) {
    if (meldingen.length >= limit) break;
    tot = e.id;
    if (owner === null) continue;
    const w = weeg(db, e, owner);
    if (!w?.ontvangers.some((o) => o.persoon === owner && o.kanaal === 'eigenaar')) continue;
    const t =
      e.taak_id === null
        ? undefined
        : get(
            db,
            `SELECT t.id, t.titel, t.status, p.slug AS project FROM taken t
             JOIN projecten p ON p.id = t.project_id WHERE t.id = ?`,
            e.taak_id,
          );
    const b =
      t || !opts.paginas || e.pagina_id === null
        ? undefined
        : get(
            db,
            `SELECT b.id, b.titel, b.status, p.slug AS project FROM paginas b
             JOIN projecten p ON p.id = b.project_id WHERE b.id = ?`,
            e.pagina_id,
          );
    const doel = t ?? b;
    if (!doel) continue;
    const g = JSON.parse(e.gegevens) as { reactie?: number };
    const tekst =
      w.soort === 'passagereactie'
        ? passageText(db, e)
        : g.reactie
          ? (get(db, 'SELECT tekst FROM reacties WHERE id = ? AND ingetrokken IS NULL', g.reactie)
              ?.tekst ?? null)
          : null;
    const door = naamVoorJaap(e.actor, actorName(db, e.actor, e.project_id), kopijVoor('nl').tekst);
    const kwestie = kwestieVan(db, e);
    // A reaction that mentions someone says so, as the mail does (SAM-59; under a page SAM-66).
    const vermeld =
      w.soort === 'reactie' && g.reactie
        ? mentionedIn(db, t ? 'taken' : 'paginas', String(doel.id), g.reactie)
        : [];
    const wat =
      w.soort === 'klaar_gemeld'
        ? `meldde "${doel.titel}" klaar`
        : vermeld.length
          ? `vermeldde ${wieVermeld(vermeld, owner)} bij "${doel.titel}"`
          : w.soort === 'reactie'
            ? `reageerde op "${doel.titel}"`
            : w.soort === 'passagereactie'
              ? `reageerde op een passage in "${doel.titel}"`
              : `heropende "${doel.titel}"`;
    meldingen.push({
      id: e.id,
      ref: `samen:melding:${e.id}`,
      tijd: e.tijd,
      soort: w.soort,
      titel: `Camp: ${kwestie ? `${kwestie} · ` : ''}${door} ${wat}`,
      tekst:
        tekst === null
          ? null
          : zonderVerborgen(
              String(tekst),
              zichtVan(db, opts.publicUrl, owner),
              kopijVoor('nl').tekst('referenceUnavailable'),
            ).slice(0, 500),
      url: t ? `${opts.publicUrl}/t/${t.id}` : `${opts.publicUrl}/b/${b!.id}`,
      project: doel.project,
      kwestie,
      taak: t ? { id: t.id, titel: t.titel, status: t.status } : null,
      ...(b && { pagina: { id: b.id, titel: b.titel, status: b.status } }),
      door: { actor: e.actor, naam: door },
    });
  }
  return { meldingen, tot };
}
