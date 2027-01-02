#!/usr/bin/env node
// The MCP server of Camp (SAM-6): a thin layer over the HTTP API, like the CLI
// (architectuur § CLI en MCP). Every tool is one route of /v1 and one request with
// SAMEN_TOKEN; only `opruim` puts several reads together (SAM-142). So the server can never do
// more or less than the API: the owner token reaches every tool, a project token only what
// access.ts lets it, and every refusal is the API's own Dutch line. The tool list is
// HANDELINGEN below; its input schemas come from the same zod schemas the routes parse with
// (v1.ts), and mcp.test.ts holds the list against the routes of v1.ts, so a new route is
// either a tool or named in NIET_ALS_TOOL with a reason.
//
// Transport: stdio, one JSON-RPC message per line (MCP 2024-11-05 and later). Settings as the
// CLI: SAMEN_URL, SAMEN_TOKEN, SAMEN_AGENT (default `mcp`, so the log says agent:mcp) from
// the environment or ~/.config/samen/env. Visible texts say Camp; inside it stays Samen.

import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ROUTES } from '../toegang/access.ts';
import { KlaarMeldenBody, NoteBody, PersonRef } from './bodies.ts';
import { clientEnv, stuur, type ClientEnv } from './clientenv.ts';
import { opruim, Weigering } from './opruim.ts';
import { Slug } from '../domein/projects.ts';
import {
  BeurtKeuze,
  BewerkReactieBody,
  ConceptBody,
  EscalationQuery,
  MeldingQuery,
  EventQuery,
  Id,
  McpNewProject,
  MemberBody,
  NewOrganisation,
  NewPagina,
  NewPerson,
  NewProject,
  NewTask,
  OwnerNewPagina,
  OwnerMentionCommentBody,
  OwnerTaskCommentBody,
  OwnerNewTask,
  OwnerPatchPagina,
  OwnerPassageReplyBody,
  OwnerPatchTask,
  OwnerTaskQuery,
  PaginaQuery,
  PassageMentionQuery,
  PassagePatchBody,
  PassageReplyBody,
  PassageStartBody,
  PassageThreadId,
  PatchPagina,
  PlaatsConceptBody,
  PatchPerson,
  PatchProject,
  PatchTask,
  MentionCommentBody,
  TaskCommentBody,
  TaskQuery,
  VolgenBody,
  VerzoekStatusBody,
  SamenvattingBody,
  BevestigBody,
  SteunBody,
} from './v1.ts';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Schema = z.ZodObject<z.ZodRawShape>;

export type Handeling = {
  /** `METHOD /path` under /v1, as v1.ts and access.ts name it. */
  route: `${Method} /${string}`;
  titel: string;
  uitleg: string;
  query?: Schema;
  body?: Schema;
  stdioOnly?: true;
  /**
   * Fields this server asks for although the API does without: over HTTP a missing `beurt` counts
   * as a question (SAM-141), but an agent has to choose.
   */
  verplicht?: readonly string[];
  /**
   * The owner-token variant (SAM-52: kwestie), for stdio only. Remote MCP runs every call
   * through the access layer, which never accepts these fields, so its list must not offer
   * them: there the field stays as unknown as it is over the HTTP API.
   */
  eigenaar?: { uitleg: string; query?: Schema; body?: Schema };
};

export type Publiek = 'stdio' | 'remote' | 'remote-owner';

/** The tool as `publiek` sees it: stdio gets the owner variant, remote the plain one. */
export function voor(h: Handeling, publiek: Publiek): Handeling {
  const { eigenaar, ...plain } = h;
  if (publiek !== 'stdio' || !eigenaar) return plain;
  return {
    ...plain,
    uitleg: `${h.uitleg}${eigenaar.uitleg}`,
    query: eigenaar.query ?? h.query,
    body: eigenaar.body ?? h.body,
  };
}

const KWESTIE =
  'Kwestie (alleen met het eigenaarstoken): de sleutel van het repo-item dat dit spiegelt, zoals VBM-132; null haalt hem weg.';

const CONCEPT =
  'Met concept: true (alleen eigenaarstoken) wordt de reactie niet geplaatst maar klaargezet voor Jaap: alleen hij ziet hem, er gaat geen melding of mail uit tot hij hem plaatst. Een feitelijk antwoord plaats je zelf; een oordeel, toezegging, datum of vraag terug zet je als concept.';

/** An agent says what its comment does to the turn; the API's own schemas leave it optional. */
const metBeurt = { beurt: BeurtKeuze };

const AllQuery = z
  .object({ alle: z.enum(['0', '1', 'true', 'false']).optional().describe('ook gearchiveerd') })
  .strict();

/** The tools, one per route. The name is what an agent calls; the route is what it does. */
export const HANDELINGEN: Record<string, Handeling> = {
  organisatie_lijst: {
    route: 'GET /organisaties',
    titel: 'Organisaties',
    uitleg: 'Alle organisaties (de klanten).',
  },
  organisatie_nieuw: {
    route: 'POST /organisaties',
    titel: 'Nieuwe organisatie',
    uitleg: 'Een organisatie aanmaken.',
    body: NewOrganisation,
  },
  project_lijst: {
    route: 'GET /projecten',
    titel: 'Projecten',
    uitleg: 'De projecten die dit token ziet; met alle=1 ook de gearchiveerde.',
    query: AllQuery,
  },
  project_nieuw: {
    route: 'POST /projecten',
    titel: 'Nieuw project',
    uitleg: 'Een leeg project aanmaken. Geef de klikbare Camp-link uit het veld url terug.',
    body: NewProject,
  },
  project_toon: {
    route: 'GET /projecten/:slug',
    titel: 'Project',
    uitleg: 'Een project met zijn Camp-link (url), leden en tellingen van taken.',
  },
  project_wijzig: {
    route: 'PATCH /projecten/:slug',
    titel: 'Project wijzigen',
    uitleg: 'Naam, organisatie of status (actief, gearchiveerd) van een project wijzigen.',
    body: PatchProject,
  },
  lid_lijst: {
    route: 'GET /projecten/:slug/leden',
    titel: 'Leden',
    uitleg: 'Wie er in een project zit, met rol.',
  },
  lid_toevoegen: {
    route: 'PUT /projecten/:slug/leden/:persoon',
    titel: 'Lid toevoegen',
    uitleg: 'Iemand lid maken van een project, of zijn rol wijzigen (standaard deelnemer).',
    body: MemberBody,
  },
  lid_verwijderen: {
    route: 'DELETE /projecten/:slug/leden/:persoon',
    titel: 'Lid verwijderen',
    uitleg: 'Iemand uit een project halen.',
  },
  persoon_lijst: {
    route: 'GET /personen',
    titel: 'Personen',
    uitleg: 'Alle personen.',
  },
  persoon_nieuw: {
    route: 'POST /personen',
    titel: 'Nieuwe persoon',
    uitleg: 'Een persoon aanmaken; hij logt in met Dreamkit ID op dit mailadres.',
    body: NewPerson,
  },
  persoon_toon: {
    route: 'GET /personen/:persoon',
    titel: 'Persoon',
    uitleg: 'Een persoon met zijn mailvoorkeuren.',
  },
  persoon_wijzig: {
    route: 'PATCH /personen/:persoon',
    titel: 'Persoon wijzigen',
    uitleg:
      'Naam, mailadres of mailvoorkeuren wijzigen (mailniveau, digest, afgemeld, snooze_tot). De ontvanger kan mail ook in Camp weer aanzetten.',
    body: PatchPerson,
  },
  pagina_lijst: {
    route: 'GET /paginas',
    titel: "Pagina's",
    uitleg: "De pagina's (zonder tekst), eventueel van één project of één soort.",
    query: PaginaQuery,
  },
  pagina_nieuw: {
    route: 'POST /paginas',
    titel: 'Nieuwe pagina',
    uitleg:
      'Een pagina (leesstuk in Markdown met taken eronder) aanmaken. Bij expliciet delen: publiek.modus project of personen met lezers (persoons-ID’s), bericht_aan kiest meldingen afzonderlijk; gebruik deelactie als unieke UUID bij bericht_aan. Soort: briefing (standaard), notitie, plan, idee of verzoek. Status concept (standaard) is verborgen voor deelnemers; gepubliceerd maakt hem zichtbaar. Een verzoek (wens of vraag over de site) heeft verzoek met type anders, nieuw of vraag en de vragen doel en nu (verplicht behalve bij een vraag), plek (verplicht bij anders), hoe_vaak en voor.',
    body: NewPagina,
    eigenaar: { uitleg: ` ${KWESTIE}`, body: OwnerNewPagina },
  },
  pagina_toon: {
    route: 'GET /paginas/:id',
    titel: 'Pagina',
    uitleg: 'Een pagina met zijn tekst, taken en voortgang.',
  },
  pagina_wijzig: {
    route: 'PATCH /paginas/:id',
    titel: 'Pagina wijzigen',
    uitleg:
      'Soort, titel, tekst, klaar_als, status (concept, gepubliceerd, afgerond) of publiek wijzigen. De schrijver kan met de actuele gewijzigd de gekozen lezers aanpassen; bericht_aan blijft afzonderlijk. Geef gewijzigd mee (uit pagina_toon) om niemands werk te overschrijven: is de pagina intussen gewijzigd, dan weigert de API met 409. De vorige tekst blijft bewaard (pagina_versies).',
    body: PatchPagina,
    eigenaar: {
      uitleg: ` ${KWESTIE} Alleen de kwestie wijzigen is geen nieuwe versie.`,
      body: OwnerPatchPagina,
    },
  },
  verzoek_status: {
    route: 'POST /paginas/:id/verzoek-status',
    titel: 'Status van een verzoek',
    uitleg:
      'Status van een verzoek: ingediend, vragen_open, in_behandeling, live of niet_nu; een vraag kent ingediend, vragen_open en beantwoord. niet_nu vraagt een reden; in_behandeling vraagt een bevestigde samenvatting. Alleen de eigenaar mag met een reden toch beginnen. Een reden komt als reactie op het verzoek.',
    body: VerzoekStatusBody,
  },
  verzoek_samenvatting: {
    route: 'POST /paginas/:id/samenvatting',
    titel: 'Samenvatting van een verzoek',
    uitleg:
      '"Zo begrijp ik het": de samenvatting die de indiener bevestigt. Een nieuwe tekst vraagt een nieuwe bevestiging; een lege tekst wist hem.',
    body: SamenvattingBody,
  },
  verzoek_bevestig: {
    route: 'POST /paginas/:id/bevestigen',
    titel: 'Samenvatting bevestigen',
    uitleg:
      'De indiener bevestigt de samenvatting; geef samenvatting_op uit pagina_toon mee. Is de samenvatting intussen gewijzigd, dan weigert de API met 409.',
    body: BevestigBody,
  },
  verzoek_steun: {
    route: 'POST /paginas/:id/steun',
    titel: 'Een verzoek steunen',
    uitleg:
      'Met steun: true sta je bij "Ook gewenst door", met false trek je dat in. Je eigen verzoek steun je niet. Met het eigenaarstoken is het de steun van Jaap; een projecttoken steunt niets.',
    body: SteunBody,
  },
  pagina_reactie: {
    route: 'POST /paginas/:id/reacties',
    titel: 'Reageren op een pagina',
    uitleg:
      'Plaats een reactie onder een gepubliceerde of afgeronde pagina. Geef vermeldingen mee als persoons-id’s uit pagina_reactie_vermeldingen: die mensen krijgen een melding.',
    body: MentionCommentBody,
    eigenaar: { uitleg: ` ${CONCEPT}`, body: OwnerMentionCommentBody },
  },
  pagina_reactie_vermeldingen: {
    route: 'GET /paginas/:id/reacties/vermeldingen',
    titel: 'Personen zoeken voor een vermelding onder een pagina',
    uitleg:
      'Zoek op naam om persoons-id’s te vinden die de pagina zien en die je in een reactie onder de pagina mag vermelden.',
    query: PassageMentionQuery,
  },
  pagina_reactie_bewerken: {
    route: 'POST /paginas/:id/reacties/:reactie/bewerken',
    titel: 'Reactie bewerken',
    uitleg: 'Een eigen reactie op een pagina binnen vijftien minuten bewerken.',
    body: BewerkReactieBody,
  },
  pagina_reactie_intrekken: {
    route: 'POST /paginas/:id/reacties/:reactie/intrekken',
    titel: 'Reactie intrekken',
    uitleg: 'Een eigen reactie op een pagina binnen vijftien minuten intrekken.',
  },
  pagina_passages: {
    route: 'GET /paginas/:id/passages',
    titel: 'Passagegesprekken van een pagina',
    uitleg:
      'Alle passagegesprekken met citaat, versie, antwoorden en status, inclusief het archief.',
    stdioOnly: true,
  },
  pagina_passage_nieuw: {
    route: 'POST /paginas/:id/passages',
    titel: 'Gesprek over een passage starten',
    uitleg:
      'Start met een citaat uit de pagina. Geef bij versie de waarde gewijzigd van pagina_toon mee. Geef vermeldingen mee als persoons-id’s uit pagina_vermeldingen.',
    body: PassageStartBody,
    stdioOnly: true,
  },
  pagina_passage_reactie: {
    route: 'POST /paginas/:id/passages/:thread/reacties',
    titel: 'Antwoorden in een passagegesprek',
    uitleg: 'Plaats een reactie. Heropen eerst een gearchiveerd gesprek.',
    eigenaar: { uitleg: ` ${CONCEPT}`, body: OwnerPassageReplyBody },
    body: PassageReplyBody,
    stdioOnly: true,
  },
  pagina_passage_status: {
    route: 'PATCH /paginas/:id/passages/:thread',
    titel: 'Status van een passagegesprek',
    uitleg: 'Als auteur of beheerder de status wijzigen naar open, opgelost of gearchiveerd.',
    body: PassagePatchBody,
    stdioOnly: true,
  },
  pagina_vermeldingen: {
    route: 'GET /paginas/:id/vermeldingen',
    titel: 'Personen zoeken voor een vermelding',
    uitleg: 'Zoek op naam om persoons-id’s te vinden die je in een passagegesprek mag vermelden.',
    query: PassageMentionQuery,
    stdioOnly: true,
  },
  taak_reactie_bewerken: {
    route: 'POST /taken/:id/reacties/:reactie/bewerken',
    titel: 'Reactie bewerken',
    uitleg: 'Een eigen reactie op een taak binnen vijftien minuten bewerken.',
    body: BewerkReactieBody,
  },
  taak_reactie_intrekken: {
    route: 'POST /taken/:id/reacties/:reactie/intrekken',
    titel: 'Reactie intrekken',
    uitleg: 'Een eigen reactie op een taak binnen vijftien minuten intrekken.',
  },
  pagina_versies: {
    route: 'GET /paginas/:id/versies',
    titel: 'Versies van een pagina',
    uitleg:
      'De eerdere versies van de tekst van een pagina, nieuwste eerst: wie hem wanneer verving, zonder de tekst zelf.',
  },
  pagina_versie: {
    route: 'GET /paginas/:id/versies/:versie',
    titel: 'Versie van een pagina',
    uitleg:
      'Eén eerdere versie met titel, tekst en klaar_als. Terugzetten: pagina_wijzig met die waarden.',
  },
  taak_lijst: {
    route: 'GET /taken',
    titel: 'Taken',
    uitleg:
      'Taken, te filteren op project, persoon (id of mailadres), pagina en status; standaard alleen open en klaar gemeld, met alle=1 alles.',
    query: TaskQuery,
    eigenaar: {
      uitleg:
        ' Met kwestie (alleen eigenaarstoken) de taken die bij dat repo-item horen, ook via hun pagina.',
      query: OwnerTaskQuery,
    },
  },
  taak_nieuw: {
    route: 'POST /taken',
    titel: 'Nieuwe taak',
    uitleg:
      'Een taak aanmaken in een project, eventueel toegewezen aan een persoon (id of mailadres) met deadline (YYYY-MM-DD). Wijs je de taak toe, geef dan vraag mee: in één regel wat je van die persoon vraagt. Camp mailt de toegewezene en herinnert zelf.',
    body: NewTask,
    eigenaar: { uitleg: ` ${KWESTIE}`, body: OwnerNewTask },
  },
  taak_toon: {
    route: 'GET /taken/:id',
    titel: 'Taak',
    uitleg:
      'Een taak met reacties en log. aan_zet zegt wie er nu iets moet doen: toegewezene, maker of null (niemand); aan_zet_sinds sinds wanneer.',
  },
  taak_wijzig: {
    route: 'PATCH /taken/:id',
    titel: 'Taak wijzigen',
    uitleg:
      'Titel, vraag, beschrijving, links, toegewezene, deadline, pagina of herinneren wijzigen; null haalt vraag, toegewezene, deadline of pagina weg.',
    body: PatchTask,
    eigenaar: { uitleg: ` ${KWESTIE}`, body: OwnerPatchTask },
  },
  taak_reactie: {
    route: 'POST /taken/:id/reacties',
    titel: 'Reageren op een taak',
    uitleg:
      'Een reactie bij een taak plaatsen. Zeg met beurt of je iets vraagt (de ander is daarna aan zet: de toegewezene, of de maker als die een deelnemer is die de taak aan Jaap gaf) of alleen iets meldt (de beurt blijft waar hij ligt). Geef vermeldingen mee als persoons-id’s uit taak_vermeldingen: die mensen krijgen een melding.',
    verplicht: ['beurt'],
    body: TaskCommentBody.extend(metBeurt),
    eigenaar: { uitleg: ` ${CONCEPT}`, body: OwnerTaskCommentBody.extend(metBeurt) },
  },
  taak_vermeldingen: {
    route: 'GET /taken/:id/vermeldingen',
    titel: 'Personen zoeken voor een vermelding bij een taak',
    uitleg:
      'Zoek op naam om persoons-id’s te vinden die de taak zien en die je in een reactie mag vermelden.',
    query: PassageMentionQuery,
  },
  taak_volgen: {
    route: 'POST /taken/:id/volgen',
    titel: 'Een taak volgen of niet meer volgen',
    uitleg:
      'Met volgen: false komen nieuwe reacties op de taak niet meer in de inbox of de mail, tot je zelf weer reageert of iemand je opnieuw vermeldt; met volgen: true wel. Wie de taak heeft of maakte, volgt hem altijd. Met het eigenaarstoken is het de keuze van Jaap; een projecttoken volgt niets.',
    body: VolgenBody,
  },
  concepten: {
    stdioOnly: true,
    route: 'GET /concepten',
    titel: 'Open concepten',
    uitleg:
      'Klaargezette reacties die nog niet geplaatst of verwijderd zijn, oudste eerst: taak of pagina, project, kwestie, leeftijd en link.',
  },
  concept_wijzig: {
    stdioOnly: true,
    route: 'PATCH /concepten/:concept',
    titel: 'Concept aanpassen',
    uitleg:
      'De tekst van een concept vervangen, en bij een taak ook beurt; het blijft een concept.',
    body: ConceptBody,
  },
  concept_plaatsen: {
    stdioOnly: true,
    route: 'POST /concepten/:concept/plaatsen',
    titel: 'Concept plaatsen',
    uitleg:
      'Een concept plaatsen als gewone reactie, met de melding die daarbij hoort; met tekst die tekst, en bij een taak met beurt die keuze. Alleen als Jaap dat vraagt.',
    body: PlaatsConceptBody,
  },
  concept_verwijderen: {
    stdioOnly: true,
    route: 'POST /concepten/:concept/verwijderen',
    titel: 'Concept verwijderen',
    uitleg: 'Een concept weggooien; niemand heeft het gezien.',
  },
  taak_klaar_melden: {
    route: 'POST /taken/:id/klaar-melden',
    titel: 'Taak klaar melden',
    uitleg: 'Een open taak klaar melden, namens de toegewezene; daarna rondt een beheerder af.',
    body: KlaarMeldenBody,
  },
  taak_afronden: {
    route: 'POST /taken/:id/afronden',
    titel: 'Taak afronden',
    uitleg: 'Een open of klaar gemelde taak afronden.',
    body: NoteBody,
  },
  taak_vervallen: {
    route: 'POST /taken/:id/vervallen',
    titel: 'Taak laten vervallen',
    uitleg: 'Een open of klaar gemelde taak laten vervallen; er wordt niets gewist.',
    body: NoteBody,
  },
  taak_heropenen: {
    route: 'POST /taken/:id/heropenen',
    titel: 'Taak heropenen',
    uitleg: 'Een klaar gemelde, afgeronde of vervallen taak heropenen, met een reactie (tekst).',
    body: NoteBody,
  },
  log: {
    route: 'GET /gebeurtenissen',
    titel: 'Log',
    uitleg: 'Het logboek: wie deed wat, te filteren op project, pagina, taak of persoon.',
    query: EventQuery,
  },
  escalaties: {
    route: 'GET /escalaties',
    titel: 'Escalaties',
    uitleg:
      'Wat Jaap moet oppakken (reeks op, afgemeld, pauze voorbij deadline, mail mislukt), oudste eerst, na een gebeurtenis-id.',
    query: EscalationQuery,
  },
  meldingen: {
    route: 'GET /meldingen',
    titel: 'Meldingen voor Jaap',
    uitleg:
      'Wat Jaap moet horen (klaar gemeld, een reactie, heropend), oudste eerst, na een gebeurtenis-id; `tot` is de volgende `na`.',
    query: MeldingQuery,
  },
};

/** Routes of v1.ts that are deliberately no tool, each with the reason. */
export const NIET_ALS_TOOL: Record<string, string> = {
  'POST /paginas/:id/bijlagen':
    'binaire upload via multipart in de eigenaar-API (PDF ook in de app)',
  'POST /paginas/:id/screenshots': 'binaire upload via multipart in de app of eigenaar-API',
  'GET /paginas/:id/bijlagen/:bijlage': 'binaire bijlage via de app of eigenaar-API',
  'POST /taken/:id/bijlagen': 'binaire upload via multipart in de app of eigenaar-API',
  'GET /taken/:id/bijlagen/:bijlage': 'binaire bijlage via de app of eigenaar-API',
  'GET /taken/:id/reacties/:reactie/afbeelding': 'binaire bijlage via de app of eigenaar-API',
  'GET /paginas/:id/reacties/:reactie/afbeelding': 'binaire bijlage via de app of eigenaar-API',
  'PATCH /organisaties/:id{[0-9]+}':
    'bepaalt of taaktekst naar een taalmodel buiten Camp gaat; alleen via de eigenaar-API of CLI',
  'POST /personen/:persoon/ontkoppelen':
    'beheerhandeling na het verwijderen van een Dreamkit ID, niet terug te draaien; alleen via de eigenaar-API of CLI',
  'PUT /personen/:persoon/profieltaal':
    'beheerimport uit een gecontroleerd Dreamkit ID-profiel via de eigenaar-API of CLI',
};

/**
 * Not a route but a reading of several (SAM-142), so it stands beside HANDELINGEN. Over stdio
 * only, like the passage tools whose threads it lists.
 */
const OpruimBody = z.object({ project: Slug.describe('project-slug') }).strict();
const OPRUIM = {
  name: 'opruim',
  title: 'Wat is blijven liggen',
  description:
    'Wat er in een project is blijven liggen, in vier groepen: beantwoorde open taken, open taken zonder toegewezene, passagegesprekken met het laatste woord van Jaap of een agent, en passagegesprekken die op hen wachten. Elk punt heeft een id, titel, link, hoe lang het stil is en de tool die het afhandelt. Leest alleen en sluit zelf niets.',
  annotations: {
    title: 'Wat is blijven liggen',
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
};

/** Path parameters: what the route names, and how an agent fills it in. */
const PARAMS: Record<string, z.ZodType> = {
  slug: Slug.describe('project-slug'),
  persoon: PersonRef.describe('persoon: id of mailadres'),
  id: Id.describe('id: 7 hex-tekens'),
  reactie: z.string().regex(/^[1-9]\d{0,15}$/),
  thread: PassageThreadId.describe('thread: het id uit pagina_passages'),
  concept: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .describe('concept: het id uit concepten'),
  versie: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .describe('versie: het nummer uit pagina_versies'),
};

const pathParams = (route: string) => [...route.matchAll(/:([a-z]+)/g)].map((m) => m[1]!);
const methodOf = (h: Handeling) => h.route.split(' ')[0] as Method;
const pathOf = (h: Handeling) => h.route.slice(h.route.indexOf(' ') + 1);

type JsonSchema = { properties?: Record<string, unknown>; required?: string[] };
const jsonSchema = (s: z.ZodType) =>
  z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as JsonSchema;

/** One input schema per tool: path parameters, then query, then body; a name is used once. */
export function inputSchema(h: Handeling) {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const add = (key: string, schema: unknown, needed: boolean) => {
    if (key in properties) throw new Error(`${h.route}: veld ${key} komt twee keer voor`);
    properties[key] = schema;
    if (needed) required.push(key);
  };
  for (const p of pathParams(h.route)) {
    const schema = PARAMS[p];
    if (!schema) throw new Error(`${h.route}: onbekende parameter :${p}`);
    const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: 'input' }) as Record<
      string,
      unknown
    >;
    add(p, rest, true);
  }
  for (const part of [h.query, h.body]) {
    if (!part) continue;
    const js = jsonSchema(part);
    for (const [key, schema] of Object.entries(js.properties ?? {}))
      add(key, schema, js.required?.includes(key) ?? false);
  }
  return { type: 'object' as const, properties, required, additionalProperties: false };
}

const ownerOnly = (h: Handeling) =>
  ![...ROUTES.projecttoken, ...ROUTES.deelnemer, ...ROUTES.beheerder].includes(h.route);

export function tools(audience: Publiek = 'stdio') {
  const perRoute = Object.entries(HANDELINGEN)
    .filter(([, h]) => audience === 'stdio' || !h.stdioOnly)
    .filter(([name]) => audience !== 'remote' || name !== 'project_nieuw')
    .map(([name, full]) => {
      const h = voor(full, audience);
      const remoteCreate = audience === 'remote-owner' && name === 'project_nieuw';
      const method = methodOf(h);
      const restriction = remoteCreate
        ? ' Alleen voor de Camp-eigenaar.'
        : ownerOnly(h)
          ? ' Alleen met het eigenaarstoken.'
          : '';
      return {
        name,
        title: h.titel,
        description: `${h.uitleg}${restriction} (${method} /v1${pathOf(h)})`,
        inputSchema: inputSchema(remoteCreate ? { ...h, body: McpNewProject } : h),
        annotations: {
          title: h.titel,
          readOnlyHint: method === 'GET',
          destructiveHint: method === 'DELETE',
          openWorldHint: false,
        },
      };
    });
  if (audience !== 'stdio') return perRoute;
  const { properties = {}, required = [] } = jsonSchema(OpruimBody);
  const invoer = { type: 'object' as const, properties, required, additionalProperties: false };
  return [...perRoute, { ...OPRUIM, inputSchema: invoer }];
}

// ------------------------------------------------------------------------ calling

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };
const result = (text: string, isError = false): ToolResult => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError } : {}),
});

/** One tool call is one request to the API, with the token and agent of this server. */
export async function callTool(
  env: ClientEnv,
  h: Handeling,
  args: unknown,
  request: typeof fetch = fetch,
): Promise<ToolResult> {
  if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args)))
    return result('de argumenten zijn geen object', true);
  const rest: Record<string, unknown> = { ...(args as Record<string, unknown> | undefined) };

  let path = pathOf(h);
  for (const p of pathParams(h.route)) {
    const v = rest[p];
    delete rest[p];
    if (typeof v !== 'string' && typeof v !== 'number') return result(`${p} ontbreekt`, true);
    if (v === '.' || v === '..' || !PARAMS[p]!.safeParse(String(v)).success)
      return result(`${p} is ongeldig`, true);
    path = path.replace(`:${p}`, () => encodeURIComponent(String(v)));
  }
  const search = new URLSearchParams();
  for (const key of Object.keys(h.query?.shape ?? {})) {
    const v = rest[key];
    delete rest[key];
    if (v !== undefined && v !== null) search.set(key, String(v));
  }
  const method = methodOf(h);
  const unknown = Object.keys(rest);
  for (const veld of h.verplicht ?? [])
    if (rest[veld] === undefined) return result(`${veld} ontbreekt`, true);
  if (!h.body && unknown.length) return result(`onbekend veld: ${unknown.join(', ')}`, true);

  const qs = search.toString();
  const { ok, status, data } = await stuur(
    env,
    method,
    `/v1${path}${qs ? `?${qs}` : ''}`,
    h.body ? rest : undefined,
    request,
  );
  if (!ok) return result(data.error, true);
  return result(status === 204 ? JSON.stringify({ ok: true }) : JSON.stringify(data, null, 2));
}

/** The one tool that is not one route: it puts several reads together (opruim.ts). */
async function callOpruim(
  env: ClientEnv,
  args: unknown,
  request: typeof fetch,
): Promise<ToolResult> {
  const invoer = OpruimBody.safeParse(args ?? {});
  if (!invoer.success) return result('opruim vraagt alleen project: een project-slug', true);
  const get = (pad: string) => stuur(env, 'GET', pad, undefined, request);
  try {
    return result(JSON.stringify(await opruim(get, invoer.data.project, 'mcp'), null, 2));
  } catch (err) {
    if (err instanceof Weigering) return result(err.message, true);
    throw err;
  }
}

// ---------------------------------------------------------------------- JSON-RPC

/** Newest first; a client asking for one of these gets it, any other the newest. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `Camp (camp.dreamkit.eu): taken en pagina's die Jaap bij mensen buiten Bolster legt, met deadlines en herinneringsmail die Camp zelf stuurt.
- Een project heeft een slug; een persoon noem je met id of mailadres; een taak of pagina heeft een id van 7 hex-tekens; datums zijn YYYY-MM-DD.
- Een pagina is een leesstuk voor het hele project, van een soort: briefing, notitie, plan of idee. Taken kunnen eronder hangen (veld pagina bij een taak).
- In de Markdown van een pagina kunnen blokken staan: een omheind codeblok \`\`\`samen:taak met als inhoud het id van een taak uit hetzelfde project (toont de actuele stand), of \`\`\`samen:takenlijst met optioneel regels "status: open" en "persoon: <id>" (de taken onder de pagina). Een ander blok of een taak uit een ander project weigert de API.
- Taakstatus: open → klaar_gemeld (de toegewezene) → afgerond (een beheerder), of vervallen; heropenen kan met een reactie. Er wordt nooit iets gewist.
- Een taak ligt bij de toegewezene of bij de maker (veld aan_zet). Antwoordt de toegewezene, dan ligt hij bij de maker en stoppen de herinneringen; een reactie van een agent met beurt vraagt legt hem terug. Gaf een deelnemer de taak aan Jaap, dan antwoordt een agent met beurt vraagt namens Jaap en ligt de taak daarna bij die deelnemer; wil je Jaap zelf iets vragen, gebruik dan een eigen taak.
- Verwerkt is dicht: wie een antwoord verwerkt, sluit de taak of het gesprek in dezelfde sessie, of legt hem terug met een vraag. De tool opruim (alleen over stdio; in de CLI samen opruim <project>) toont wat er is blijven liggen.
- Een weigering is één Nederlandse regel van de API. Met een projecttoken werk je alleen in dat ene project; tools met "Alleen met het eigenaarstoken" weigeren dan.`;

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };
type Reply = { jsonrpc: '2.0'; id: string | number | null } & (
  { result: unknown } | { error: { code: number; message: string } }
);

/** Answer one JSON-RPC message; a notification gets no answer (undefined). */
export async function handle(
  env: ClientEnv,
  msg: Message,
  request: typeof fetch = fetch,
  listTools: () => ReturnType<typeof tools> = tools,
  publiek: Publiek = 'stdio',
): Promise<Reply | undefined> {
  const id = msg.id;
  if (id === undefined) return undefined; // notifications/initialized, cancelled, ...
  const ok = (result: unknown): Reply => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string): Reply => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  });
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
    return fail(-32600, 'geen geldig JSON-RPC 2.0-verzoek');

  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'camp', title: 'Camp', version: '1' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: listTools() });
    case 'tools/call': {
      const name = msg.params?.name;
      if (name === OPRUIM.name && listTools().some((tool) => tool.name === name))
        return ok(await callOpruim(env, msg.params?.arguments, request));
      const h = typeof name === 'string' ? HANDELINGEN[name] : undefined;
      if (
        !h ||
        !Object.hasOwn(HANDELINGEN, name) ||
        (h.stdioOnly && !listTools().some((tool) => tool.name === name))
      )
        return fail(-32602, `onbekende tool: ${name}`);
      return ok(await callTool(env, voor(h, publiek), msg.params?.arguments, request));
    }
    default:
      return fail(-32601, `onbekende methode: ${msg.method}`);
  }
}

/** Serve stdio: one message per line in, one answer per line out. Logs go to stderr. */
export function serveStdio(env: ClientEnv): void {
  const write = (reply: Reply | undefined) => {
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  };
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'geen JSON' } });
    }
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg))
      return write({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'één JSON-RPC-bericht per regel' },
      });
    handle(env, msg as Message).then(write, (err: Error) =>
      write({
        jsonrpc: '2.0',
        id: (msg as Message).id ?? null,
        error: { code: -32603, message: err.message },
      }),
    );
  });
}

const isMain = (() => {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const env = clientEnv();
  env.agent ??= 'mcp';
  if (!env.token) console.error('Camp MCP: SAMEN_TOKEN ontbreekt; elke tool krijgt 401');
  console.error(`Camp MCP: ${env.baseUrl}, ${tools().length} tools`);
  serveStdio(env);
}
