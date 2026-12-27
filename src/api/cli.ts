#!/usr/bin/env node
// `samen`: the CLI for Jaap and the agents, a thin client over the HTTP API:
// every command is one request, every refusal the server's one Dutch line on
// stderr with exit 1. SAMEN_URL, SAMEN_TOKEN and SAMEN_AGENT come from the environment or
// from ~/.config/samen/env (KEY=value lines). --json prints the API's answer as is.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { clientEnv, stuur } from './clientenv.ts';
import { opruim, Weigering, type Punt } from './opruim.ts';
import { parseProjectTokens, sha256 } from '../toegang/project-tokens.ts';

const USAGE = `gebruik: samen <onderwerp> <actie> [opties] [--json]

  samen health
  samen organisatie nieuw <naam> | lijst | wijzig <id> --opening aan|uit
  samen project nieuw <slug> --naam N [--organisatie O] | lijst [--alle] | toon <slug>
  samen project wijzig <slug> [--naam N] [--organisatie O] [--status actief|gearchiveerd]
  samen persoon nieuw --naam N --email E | lijst | toon <id|email>
  samen persoon importeer-profieltaal <id> --subject S --gezien-op TIJD [--locale TAAL] [--email E]
  samen persoon wijzig <id|email> [--naam N] [--email E] [--digest aan|uit]
                       [--mail aan|uit] [--pauze-tot YYYY-MM-DD|geen] [--eigenaar ja|nee]
  samen persoon ontkoppel <id|email>         na het verwijderen van iemands Dreamkit ID: dat id komt
                                            er nooit meer in; een nieuw id met hetzelfde adres wel
  samen lid toevoegen <project> <persoon> [--rol beheerder|deelnemer] | lijst <project>
  samen lid verwijderen <project> <persoon>
  samen pagina nieuw <project> --titel T [--soort briefing|notitie|plan|idee]
    [--publiek project|personen --lezer ID ... --bericht-aan ID ...]
                     [--tekst T | --bestand PAD|-] [--klaar-als K] [--status S] [--kwestie SLEUTEL]
  samen pagina lijst [--project P] [--soort S] | toon <id>
  samen pagina wijzig <id> [--publiek project|personen --lezer ID --gewijzigd ISO] [--soort S] [--titel T] [--tekst T | --bestand PAD|-] [--klaar-als K]
                     [--status concept|gepubliceerd|afgerond] [--kwestie SLEUTEL|geen]
  samen pagina versies <id>                  eerdere versies van de tekst, nieuwste eerst
  samen pagina terugzetten <id> <versie>     zet titel, tekst en klaar-als van die versie terug
  samen briefing nieuw|lijst|toon|wijzig ...  hetzelfde, met --soort briefing
  samen verzoek nieuw <project> --type anders|nieuw|vraag --titel T [--doel D] [--nu N] [--plek URL]
                      [--hoe-vaak dagelijks|wekelijks|af_en_toe] [--wie W] [--datum YYYY-MM-DD --reden R]
                      [--publiek project|personen --lezer ID ... --bericht-aan ID ...]
                      [--status concept|gepubliceerd] [--kwestie SLEUTEL]
  samen verzoek lijst [--project P] [--status ingediend|vragen_open|in_behandeling|live|niet_nu|beantwoord]
  samen verzoek status <id> <status> [--reden R]     een reden komt als reactie op het verzoek
  samen verzoek samenvatting <id> --tekst T | --bestand PAD|-    "Zo begrijp ik het"
  samen verzoek bevestig <id> <samenvatting-op>   bevestig de versie uit pagina toon
  samen verzoek steun <id> aan|uit
  samen taak nieuw <project> --titel T [--vraag V] [--beschrijving B] [--voor PERSOON] [--deadline YYYY-MM-DD]
                   [--pagina ID] [--link URL]... [--herinneren standaard|uit] [--kwestie SLEUTEL]
  samen taak lijst [--project P] [--voor PERSOON] [--pagina ID] [--status S] [--kwestie SLEUTEL] [--alle]
  samen taak toon <id>
  samen taak wijzig <id> [--titel T] [--vraag V|geen] [--beschrijving B] [--voor PERSOON|niemand]
                   [--deadline YYYY-MM-DD|geen] [--pagina ID|geen] [--link URL]... [--herinneren H]
                   [--kwestie SLEUTEL|geen]
  samen taak klaar <id> [--tekst T] [--aanleverlink URL]
  samen taak afronden <id> [--tekst T]
  samen taak heropenen <id> --tekst T
  samen taak vervallen <id> [--tekst T]
  samen taak reactie <id> <tekst> --beurt vraagt|meldt [--concept]
  samen taak volgen <id> aan|uit            reacties op de taak wel of niet meer horen (uit: tot je
                                            zelf weer reageert of opnieuw vermeld wordt)
  samen pagina reactie <id> <tekst> [--gesprek N] [--concept]   met --gesprek in een passagegesprek
  samen pagina gesprek <id> <gesprek> opgelost|open|gearchiveerd   status van een passagegesprek
  samen opruim <project>                    wat er is blijven liggen: beantwoorde taken, taken van
                                            niemand en open passagegesprekken, elk met het commando
                                            dat het afhandelt; leest alleen en sluit zelf niets
  samen concepten                           klaargezette reacties die nog niet geplaatst of weg zijn
  samen concept plaats <id> [--tekst T] [--beurt B]   plaatsen als gewone reactie (met T: die tekst)
  samen concept wijzig <id> <tekst> [--beurt B]
  samen concept verwijder <id>
  samen log [--project P] [--pagina ID] [--taak ID] [--voor PERSOON]
  samen escalaties [--na ID]                wat Jaap moet oppakken: reeks op, afgemeld, pauze, mail mislukt
  samen meldingen [--na ID] [--paginas]     wat Jaap moet horen: klaar gemeld, reacties, heropend;
                                            met --paginas ook over pagina's (passagereacties)
  samen projecttoken <naam> <project>       nieuw token voor een agent, alleen lokaal: het
                                            token voor de agent, de regel voor SAMEN_PROJECT_TOKENS

  Concept (--concept): de reactie wordt niet geplaatst maar klaargezet voor Jaap. Alleen hij ziet
  hem, in de app en met samen concepten; er gaat geen melding of mail uit tot hij geplaatst is.

  Vraag (--vraag): wat je van iemand vraagt, in één regel van hooguit 140 tekens. Die regel leest hij
  op zijn lijst. Een agent die een taak aan iemand toewijst, geeft hem altijd mee.

  Beurt (--beurt): vraagt legt de taak bij de ander, meldt is alleen ter informatie en laat de beurt
  liggen waar hij ligt. De ander is de toegewezene. Gaf een deelnemer de taak aan Jaap, dan antwoordt
  een agent namens Jaap en is de ander die deelnemer. Bij een concept kan wie het plaatst de keuze
  nog wijzigen.

  Verwerkt is dicht: wie een antwoord verwerkt, sluit de taak of het gesprek in dezelfde sessie, of
  legt hem terug met een vraag. Kijk met samen opruim <project> wat er nog ligt.

  Kwestie: de sleutel van het repo-item dat een taak of pagina spiegelt (VBM-132), alleen met het
  eigenaarstoken. Een taak zonder eigen kwestie hoort bij die van zijn pagina.

  Omgeving: SAMEN_URL, SAMEN_TOKEN, SAMEN_AGENT (dan logt het agent:<naam>), of ~/.config/samen/env.
  SAMEN_TOKEN mag ook een projecttoken zijn: dan alleen dat ene project, en logt het de naam van het token.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean' },
    alle: { type: 'boolean' },
    naam: { type: 'string' },
    email: { type: 'string' },
    subject: { type: 'string' },
    locale: { type: 'string' },
    'gezien-op': { type: 'string' },
    organisatie: { type: 'string' },
    opening: { type: 'string' },
    status: { type: 'string' },
    digest: { type: 'string' },
    eigenaar: { type: 'string' },
    rol: { type: 'string' },
    titel: { type: 'string' },
    vraag: { type: 'string' },
    beurt: { type: 'string' },
    tekst: { type: 'string' },
    bestand: { type: 'string' },
    'tekst-bestand': { type: 'string' },
    soort: { type: 'string' },
    'klaar-als': { type: 'string' },
    publiek: { type: 'string' },
    lezer: { type: 'string', multiple: true },
    'bericht-aan': { type: 'string', multiple: true },
    gewijzigd: { type: 'string' },
    beschrijving: { type: 'string' },
    voor: { type: 'string' },
    deadline: { type: 'string' },
    pagina: { type: 'string' },
    briefing: { type: 'string' },
    link: { type: 'string', multiple: true },
    aanleverlink: { type: 'string' },
    herinneren: { type: 'string' },
    project: { type: 'string' },
    taak: { type: 'string' },
    agent: { type: 'string' },
    mail: { type: 'string' },
    'pauze-tot': { type: 'string' },
    na: { type: 'string' },
    kwestie: { type: 'string' },
    paginas: { type: 'boolean' },
    concept: { type: 'boolean' },
    gesprek: { type: 'string' },
    type: { type: 'string' },
    doel: { type: 'string' },
    nu: { type: 'string' },
    plek: { type: 'string' },
    'hoe-vaak': { type: 'string' },
    wie: { type: 'string' },
    datum: { type: 'string' },
    reden: { type: 'string' },
  },
});

// ------------------------------------------------------------------------- config

const env = clientEnv();
env.agent = values.agent ?? env.agent;
const { baseUrl } = env;

// ------------------------------------------------------------------------- client

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
}

/** A refusal, or no connection: one line on stderr and exit 1. */
function weiger(regel: string): never {
  console.error(regel);
  process.exit(1);
}

async function api(method: string, path: string, payload?: unknown): Promise<any> {
  const { ok, data } = await stuur(env, method, path, payload);
  return ok ? data : weiger(data.error);
}

const enc = encodeURIComponent;
const query = (q: Record<string, string | boolean | undefined>) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q))
    if (v !== undefined && v !== false) params.set(k, String(v === true ? 1 : v));
  const s = params.toString();
  return s ? `?${s}` : '';
};

/** A person as the API takes it: a number is an id, anything else a mail address. */
const personRef = (s: string) => (/^\d+$/.test(s) ? Number(s) : s);
const orgRef = (s: string) => (/^\d+$/.test(s) ? Number(s) : s);

// --tekst-bestand and --briefing are the names from before SAM-7; they still work.
function text(): string | undefined {
  if (values.bestand !== undefined && values['tekst-bestand'] !== undefined)
    usage('geef --bestand of --tekst-bestand, niet beide');
  const path = values.bestand ?? values['tekst-bestand'];
  if (path === undefined) return values.tekst;
  if (values.tekst !== undefined) usage('geef --tekst of --bestand, niet beide');
  return readFileSync(path === '-' ? 0 : path, 'utf8');
}

function paginaOption(): string | undefined {
  if (values.pagina !== undefined && values.briefing !== undefined)
    usage('geef --pagina of --briefing, niet beide');
  return values.pagina ?? values.briefing;
}

/** Only the options that were given, so a PATCH changes nothing else. */
const defined = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// ------------------------------------------------------------------------- output

const pad = (s: unknown, n: number) => String(s ?? '').padEnd(n);

function taskLine(t: any): string {
  const who = t.toegewezen_aan ? ` → ${t.toegewezen_aan.naam}` : '';
  const kwestie = t.kwestie ? `  {${t.kwestie}}` : '';
  return `${t.id}  ${pad(t.status, 12)}  ${pad(t.deadline ?? '-', 10)}  ${t.titel}${who}  [${t.project}]${kwestie}`;
}

const kwestieTag = (x: any) => (x.kwestie ? `  {${x.kwestie}}` : '');

function eventLine(e: any): string {
  const about = [
    e.taak_id && `taak ${e.taak_id}`,
    e.pagina_id && `pagina ${e.pagina_id}`,
    e.persoon_id && `persoon ${e.persoon_id}`,
  ]
    .filter(Boolean)
    .join(', ');
  const data = Object.keys(e.gegevens ?? {}).length ? ` ${JSON.stringify(e.gegevens)}` : '';
  return `${e.tijd}  ${pad(e.actor, 16)}  ${e.soort}${about ? ` (${about})` : ''}${data}`;
}

function personLine(p: any): void {
  const mail = p.afgemeld_op
    ? `afgemeld sinds ${String(p.afgemeld_op).slice(0, 10)}`
    : `digest ${p.digest ? 'aan' : 'uit'}${p.snooze_tot ? ` · pauze tot en met ${p.snooze_tot}` : ''}`;
  console.log(`${p.id} ${p.naam} <${p.email}> · ${mail}${p.eigenaar ? ' · eigenaar' : ''}`);
}

function showTask(t: any): void {
  console.log(`${t.titel}`);
  if (t.vraag) console.log(`  vraag: ${t.vraag}`);
  if (t.waarschuwing) console.log(`  Let op: ${t.waarschuwing}`);
  console.log(`  id ${t.id} · ${t.ref} · ${t.url}`);
  console.log(`  project ${t.project}${t.pagina_id ? ` · pagina ${t.pagina_id}` : ''}`);
  console.log(
    `  status ${t.status} · deadline ${t.deadline ?? '-'} · voor ${t.toegewezen_aan ? `${t.toegewezen_aan.naam}${t.toegewezen_aan.email ? ` <${t.toegewezen_aan.email}>` : ''}` : 'niemand'} · herinneren ${t.herinneren}`,
  );
  if (t.aan_zet)
    console.log(
      `  aan zet: ${t.aan_zet === 'maker' ? `de maker (${t.maker})` : (t.toegewezen_aan?.naam ?? 'niemand')} sinds ${t.aan_zet_sinds}`,
    );
  for (const link of t.links) console.log(`  link ${link}`);
  if (t.aanleverlink) console.log(`  aanleverlink ${t.aanleverlink}`);
  if (t.beschrijving) console.log(`\n${t.beschrijving}`);
  if (t.reacties.length) {
    console.log('\nReacties');
    for (const r of t.reacties)
      console.log(
        `  ${r.aangemaakt}  ${r.auteur}${r.beurt === 'meldt' ? ' (meldt)' : ''}: ${r.tekst}`,
      );
  }
  if (t.concepten?.length) {
    console.log('\nConcepten (alleen voor Jaap)');
    for (const k of t.concepten) console.log(`  ${conceptLine(k)}`);
  }
  console.log('\nLog');
  for (const e of t.log) console.log(`  ${eventLine(e)}`);
}

function conceptLine(k: any): string {
  const waar = k.taak
    ? `taak ${k.taak}`
    : `pagina ${k.pagina}${k.gesprek ? ` gesprek ${k.gesprek}` : ''}`;
  return `concept ${k.id} · ${waar} · ${k.project}${k.kwestie ? ` · ${k.kwestie}` : ''} · ${k.leeftijd_uren} uur${k.beurt ? ` · ${k.beurt}` : ''} · ${k.auteur}: ${k.tekst}`;
}

function puntLine(p: Punt): string {
  const waar = p.gesprek ? `${p.id} gesprek ${p.gesprek}` : p.id;
  const stil = p.stil_dagen === 1 ? '1 dag stil' : `${p.stil_dagen} dagen stil`;
  const citaat = p.citaat
    ? ` · “${p.citaat.length > 60 ? `${p.citaat.slice(0, 59)}…` : p.citaat}”`
    : '';
  return `  ${waar}  ${stil}  ${p.titel}${citaat}\n    ${p.url}\n    ${p.commando}`;
}

function print(data: unknown, human: (d: any) => void): void {
  if (values.json) console.log(JSON.stringify(data, null, 2));
  else human(data);
}

const printTask = (d: unknown) => print(d, showTask);

// ----------------------------------------------------------------------- commands

const [given, action, a1, a2, a3] = positionals;
// `samen briefing …` is `samen pagina …` with soort briefing (SAM-7).
const subject = given === 'briefing' ? 'pagina' : given;
function publiek() {
  const modus = values.publiek;
  if (modus === undefined && values.lezer === undefined) return undefined;
  if (modus === 'project' && !values.lezer?.length) return { modus };
  if (
    modus === 'personen' &&
    values.lezer?.length &&
    values.lezer.every((id) => /^[1-9]\d*$/.test(id))
  )
    return { modus, lezers: values.lezer.map(Number) };
  usage('--publiek project of --publiek personen met --lezer ID (herhaalbaar)');
}
function berichtAan() {
  if (!values['bericht-aan']) return undefined;
  if (!values['bericht-aan'].every((id) => /^[1-9]\d*$/.test(id)))
    usage('--bericht-aan ID (herhaalbaar)');
  return values['bericht-aan'].map(Number);
}

function soort(): string | undefined {
  if (given !== 'briefing') return values.soort;
  if (values.soort !== undefined && values.soort !== 'briefing')
    usage(
      'samen briefing is samen pagina --soort briefing; gebruik samen pagina voor een andere soort',
    );
  return action === 'wijzig' ? undefined : 'briefing';
}
const need = (v: string | undefined, what: string): string => v ?? usage(`${what} ontbreekt`);

/** A new project token: nothing goes over the wire; the server only ever gets the hash. */
function projectToken(naam: string, project: string): never {
  const token = randomBytes(32).toString('base64url');
  const entry = `${naam} ${sha256(token).toString('hex')} ${project}`;
  try {
    parseProjectTokens(entry);
  } catch (err) {
    usage((err as Error).message.replace(/^SAMEN_PROJECT_TOKENS regel 1: /, ''));
  }
  if (values.json) console.log(JSON.stringify({ naam, project, token, regel: entry }, null, 2));
  else {
    console.log(`token (alleen voor de agent, in 1Password):\n  ${token}`);
    console.log(`regel voor SAMEN_PROJECT_TOKENS (Coolify-env), daarna herstarten:\n  ${entry}`);
  }
  process.exit(0);
}

async function main(): Promise<void> {
  if (subject === 'projecttoken') projectToken(need(action, 'naam'), need(a1, 'project'));
  if (subject === 'opruim') {
    const lijst = await opruim(
      (pad) => stuur(env, 'GET', pad),
      need(action, 'project'),
      'cli',
    ).catch((err) => (err instanceof Weigering ? weiger(err.message) : Promise.reject(err)));
    return print(lijst, ({ groepen, let_op }) => {
      for (const g of groepen) {
        console.log(`${g.titel}: ${g.punten.length}`);
        if (g.punten.length) console.log(`  ${g.uitleg}`);
        for (const p of g.punten) console.log(puntLine(p));
      }
      if (let_op) console.log(`Let op: ${let_op}`);
    });
  }
  switch (`${subject ?? ''} ${action ?? ''}`.trim()) {
    case 'health': {
      const res = await fetch(new URL('/health', baseUrl));
      console.log(JSON.stringify(await res.json()));
      process.exit(res.ok ? 0 : 1);
    }

    case 'organisatie nieuw':
      return print(await api('POST', '/v1/organisaties', { naam: need(a1, 'naam') }), (o) =>
        console.log(`organisatie ${o.id} ${o.naam}`),
      );
    case 'organisatie lijst':
      return print(await api('GET', '/v1/organisaties'), (l) =>
        l.forEach((o: any) =>
          console.log(`${pad(o.id, 4)}  ${o.naam}${o.opening ? ' · opening door Claude' : ''}`),
        ),
      );
    case 'organisatie wijzig': {
      const opening = need(values.opening, '--opening');
      if (!['aan', 'uit'].includes(opening)) usage('--opening is aan of uit');
      return print(
        await api('PATCH', `/v1/organisaties/${enc(need(a1, 'id'))}`, {
          opening: opening === 'aan',
        }),
        (o) => console.log(`organisatie ${o.id} ${o.naam} · opening ${o.opening ? 'aan' : 'uit'}`),
      );
    }

    case 'project nieuw':
      return print(
        await api(
          'POST',
          '/v1/projecten',
          defined({
            slug: need(a1, 'slug'),
            naam: need(values.naam, '--naam'),
            organisatie: values.organisatie && orgRef(values.organisatie),
          }),
        ),
        (p) => console.log(`project ${p.slug} (${p.naam})`),
      );
    case 'project lijst':
      return print(await api('GET', `/v1/projecten${query({ alle: values.alle })}`), (l) =>
        l.forEach((p: any) =>
          console.log(
            `${pad(p.slug, 24)}  ${pad(p.status, 12)}  ${p.naam}${p.organisatie ? ` · ${p.organisatie}` : ''}`,
          ),
        ),
      );
    case 'project toon':
      return print(await api('GET', `/v1/projecten/${enc(need(a1, 'slug'))}`), (p) => {
        console.log(
          `${p.naam} (${p.slug}) · ${p.status}${p.organisatie ? ` · ${p.organisatie}` : ''}`,
        );
        console.log(`  taken ${JSON.stringify(p.taken)}`);
        for (const l of p.leden) console.log(`  ${pad(l.rol, 10)}  ${l.naam} <${l.email}>`);
      });
    case 'project wijzig':
      return print(
        await api(
          'PATCH',
          `/v1/projecten/${enc(need(a1, 'slug'))}`,
          defined({
            naam: values.naam,
            organisatie:
              values.organisatie === undefined
                ? undefined
                : values.organisatie === 'geen'
                  ? null
                  : orgRef(values.organisatie),
            status: values.status,
          }),
        ),
        (p) => console.log(`project ${p.slug} (${p.naam}) · ${p.status}`),
      );

    case 'persoon nieuw':
      return print(
        await api('POST', '/v1/personen', {
          naam: need(values.naam, '--naam'),
          email: need(values.email, '--email'),
        }),
        (p) => console.log(`persoon ${p.id} ${p.naam} <${p.email}>`),
      );
    case 'persoon lijst':
      return print(await api('GET', '/v1/personen'), (l) =>
        l.forEach((p: any) =>
          console.log(`${pad(p.id, 4)}  ${p.naam} <${p.email}>${p.eigenaar ? ' · eigenaar' : ''}`),
        ),
      );
    case 'persoon toon':
      return print(await api('GET', `/v1/personen/${enc(need(a1, 'persoon'))}`), personLine);
    case 'persoon importeer-profieltaal':
      return print(
        await api('PUT', `/v1/personen/${enc(need(a1, 'persoon-ID'))}/profieltaal`, {
          subject: need(values.subject, '--subject'),
          gezien_op: need(values['gezien-op'], '--gezien-op'),
          locale: values.locale ?? null,
          email: values.email,
        }),
        (p) =>
          console.log(p.bijgewerkt ? 'Profieltaal bijgewerkt.' : 'Profielwaarneming overgeslagen.'),
      );
    case 'persoon wijzig': {
      const { digest, mail } = values;
      const pauze = values['pauze-tot'];
      if (digest !== undefined && digest !== 'aan' && digest !== 'uit')
        usage('--digest aan of uit');
      if (mail !== undefined && mail !== 'aan' && mail !== 'uit') usage('--mail aan of uit');
      const { eigenaar } = values;
      if (eigenaar !== undefined && eigenaar !== 'ja' && eigenaar !== 'nee')
        usage('--eigenaar ja of nee');
      return print(
        await api(
          'PATCH',
          `/v1/personen/${enc(need(a1, 'persoon'))}`,
          defined({
            naam: values.naam,
            email: values.email,
            digest: digest === undefined ? undefined : digest === 'aan',
            afgemeld: mail === undefined ? undefined : mail === 'uit',
            snooze_tot: pauze === undefined ? undefined : pauze === 'geen' ? null : pauze,
            eigenaar: eigenaar === undefined ? undefined : eigenaar === 'ja',
          }),
        ),
        personLine,
      );
    }

    case 'persoon ontkoppel':
      return print(await api('POST', `/v1/personen/${enc(need(a1, 'persoon'))}/ontkoppelen`), (p) =>
        console.log(`persoon ${p.id} ${p.naam} <${p.email}> is ontkoppeld van Dreamkit ID`),
      );

    case 'lid toevoegen':
      return print(
        await api(
          'PUT',
          `/v1/projecten/${enc(need(a1, 'project'))}/leden/${enc(need(a2, 'persoon'))}`,
          defined({ rol: values.rol }),
        ),
        (m) => console.log(`${m.persoon.naam} is ${m.rol} in ${a1}`),
      );
    case 'lid lijst':
      return print(await api('GET', `/v1/projecten/${enc(need(a1, 'project'))}/leden`), (l) =>
        l.forEach((p: any) =>
          console.log(`${pad(p.rol, 10)}  ${pad(p.id, 4)}  ${p.naam} <${p.email}>`),
        ),
      );
    case 'lid verwijderen':
      await api(
        'DELETE',
        `/v1/projecten/${enc(need(a1, 'project'))}/leden/${enc(need(a2, 'persoon'))}`,
      );
      return print({ ok: true }, () => console.log(`${a2} is geen lid meer van ${a1}`));

    case 'pagina nieuw':
      return print(
        await api(
          'POST',
          '/v1/paginas',
          defined({
            project: need(a1, 'project'),
            soort: soort(),
            titel: need(values.titel, '--titel'),
            tekst: text(),
            klaar_als: values['klaar-als'],
            status: values.status,
            publiek: publiek(),
            bericht_aan: berichtAan(),
            deelactie: values['bericht-aan'] ? crypto.randomUUID() : undefined,
            kwestie: values.kwestie,
          }),
        ),
        (b) => console.log(`${b.soort} ${b.id} ${b.titel} · ${b.status}${kwestieTag(b)}`),
      );
    case 'pagina lijst':
      return print(
        await api('GET', `/v1/paginas${query({ project: values.project, soort: soort() })}`),
        (l) =>
          l.forEach((b: any) =>
            console.log(
              `${b.id}  ${pad(b.soort, 8)}  ${pad(b.status, 12)}  ${b.titel}  [${b.project}]${kwestieTag(b)}`,
            ),
          ),
      );
    case 'pagina toon':
      return print(await api('GET', `/v1/paginas/${enc(need(a1, 'id'))}`), (b) => {
        console.log(
          `${b.titel} · ${b.soort} · ${b.status} · ${b.project} · ${b.id}${kwestieTag(b)}`,
        );
        if (b.status === 'concept') console.log('Lezers: alleen beheerders');
        else if (b.publiek?.modus === 'personen')
          console.log(
            `Lezers: ${[`schrijver ${b.auteur_persoon}`, ...b.publiek.lezers].join(', ')}`,
          );
        else if (b.publiek) console.log('Lezers: hele project');
        if (b.tekst) console.log(`\n${b.tekst}`);
        if (b.klaar_als) console.log(`\nKlaar als: ${b.klaar_als}`);
        if (b.samenvatting)
          console.log(`\nSamenvatting (${b.samenvatting_op}):\n${b.samenvatting}`);
        console.log(`\nTaken ${JSON.stringify(b.voortgang)}`);
        for (const t of b.taken) console.log(`  ${taskLine(t)}`);
      });
    case 'pagina wijzig':
      return print(
        await api(
          'PATCH',
          `/v1/paginas/${enc(need(a1, 'id'))}`,
          defined({
            soort: soort(),
            titel: values.titel,
            tekst: text(),
            klaar_als: values['klaar-als'],
            status: values.status,
            publiek: publiek(),
            bericht_aan: berichtAan(),
            gewijzigd: values.gewijzigd,
            kwestie: values.kwestie === 'geen' ? null : values.kwestie,
          }),
        ),
        (b) => console.log(`${b.soort} ${b.id} ${b.titel} · ${b.status}${kwestieTag(b)}`),
      );

    case 'pagina versies':
      return print(await api('GET', `/v1/paginas/${enc(need(a1, 'id'))}/versies`), (l) =>
        l.length
          ? l.forEach((v: any) =>
              console.log(
                `${pad(v.id, 6)}  ${v.tijd}  ${pad(v.actor, 16)}  ${v.titel} (${v.tekens} tekens)`,
              ),
            )
          : console.log('nog geen eerdere versies'),
      );
    case 'pagina terugzetten': {
      // Restoring is saving the old text again, against the version just read: the text it
      // replaces is kept in its turn, and a change in between is a 409, not a loss.
      const id = enc(need(a1, 'id'));
      const versie = await api('GET', `/v1/paginas/${id}/versies/${enc(need(a2, 'versie'))}`);
      const nu = await api('GET', `/v1/paginas/${id}`);
      return print(
        await api('PATCH', `/v1/paginas/${id}`, {
          titel: versie.titel,
          tekst: versie.tekst,
          klaar_als: versie.klaar_als,
          ...(versie.verzoek && { verzoek: versie.verzoek }),
          gewijzigd: nu.gewijzigd,
        }),
        (b) => console.log(`${b.soort} ${b.id} ${b.titel} · versie ${a2} teruggezet`),
      );
    }

    case 'taak nieuw':
      return printTask(
        await api(
          'POST',
          '/v1/taken',
          defined({
            project: need(a1, 'project'),
            titel: need(values.titel, '--titel'),
            vraag: values.vraag,
            beschrijving: values.beschrijving,
            toegewezen_aan: values.voor && personRef(values.voor),
            deadline: values.deadline,
            pagina: paginaOption(),
            links: values.link,
            herinneren: values.herinneren,
            kwestie: values.kwestie,
          }),
        ),
      );
    case 'taak lijst':
      return print(
        await api(
          'GET',
          `/v1/taken${query({
            project: values.project,
            persoon: values.voor,
            pagina: paginaOption(),
            status: values.status,
            kwestie: values.kwestie,
            alle: values.alle,
          })}`,
        ),
        (l) =>
          l.length ? l.forEach((t: any) => console.log(taskLine(t))) : console.log('geen taken'),
      );
    case 'taak toon':
      return printTask(await api('GET', `/v1/taken/${enc(need(a1, 'id'))}`));
    case 'taak wijzig': {
      const none = (v: string | undefined, word: string) => (v === word ? null : v);
      return printTask(
        await api(
          'PATCH',
          `/v1/taken/${enc(need(a1, 'id'))}`,
          defined({
            titel: values.titel,
            vraag: none(values.vraag, 'geen'),
            beschrijving: values.beschrijving,
            toegewezen_aan:
              values.voor === undefined
                ? undefined
                : values.voor === 'niemand'
                  ? null
                  : personRef(values.voor),
            deadline: none(values.deadline, 'geen'),
            pagina: none(paginaOption(), 'geen'),
            links: values.link,
            herinneren: values.herinneren,
            kwestie: none(values.kwestie, 'geen'),
          }),
        ),
      );
    }
    case 'taak klaar':
    case 'taak afronden':
    case 'taak heropenen':
    case 'taak vervallen': {
      const path = {
        klaar: 'klaar-melden',
        afronden: 'afronden',
        heropenen: 'heropenen',
        vervallen: 'vervallen',
      }[action as 'klaar' | 'afronden' | 'heropenen' | 'vervallen'];
      return printTask(
        await api(
          'POST',
          `/v1/taken/${enc(need(a1, 'id'))}/${path}`,
          defined({
            tekst: values.tekst,
            aanleverlink: path === 'klaar-melden' ? values.aanleverlink : undefined,
          }),
        ),
      );
    }
    case 'taak reactie': {
      const answer = await api('POST', `/v1/taken/${enc(need(a1, 'id'))}/reacties`, {
        tekst: need(a2 ?? values.tekst, 'tekst'),
        beurt: need(values.beurt, '--beurt vraagt|meldt'),
        ...(values.concept && { concept: true }),
      });
      return values.concept ? print(answer, (k) => console.log(conceptLine(k))) : printTask(answer);
    }
    // Verzoeken (SAM-96): a page of soort verzoek with its questions, status and support.
    case 'verzoek nieuw': {
      const hoeVaak = defined({ frequentie: values['hoe-vaak'], wie: values.wie });
      const vragen = defined({
        type: need(values.type, '--type'),
        doel: values.doel,
        nu: values.nu,
        plek: values.plek,
        hoe_vaak: Object.keys(hoeVaak).length ? hoeVaak : undefined,
        voor: values.datum ? { datum: values.datum, reden: values.reden ?? '' } : undefined,
      });
      const body = defined({
        project: need(a1, 'project'),
        soort: 'verzoek',
        titel: need(values.titel, '--titel'),
        tekst: text(),
        klaar_als: values['klaar-als'],
        status: values.status ?? 'gepubliceerd',
        publiek: publiek(),
        bericht_aan: berichtAan(),
        deelactie: values['bericht-aan'] ? crypto.randomUUID() : undefined,
        kwestie: values.kwestie,
        verzoek: vragen,
      });
      return print(await api('POST', '/v1/paginas', body), (b) =>
        console.log(`verzoek ${b.id} ${b.titel} · ${b.verzoek_status} · ${b.status}`),
      );
    }
    case 'verzoek lijst':
      return print(
        await api(
          'GET',
          `/v1/paginas${query({ project: values.project, soort: 'verzoek', verzoek_status: values.status })}`,
        ),
        (l) =>
          l.forEach((b: any) =>
            console.log(
              `${b.id}  ${pad(b.verzoek_status, 14)}  ${pad(b.verzoek?.type ?? '', 6)}  +${b.aantal_steun}  ${b.titel}  [${b.project}]`,
            ),
          ),
      );
    case 'verzoek status': {
      const id = enc(need(a1, 'id'));
      const status = need(a2, 'status');
      const b = await api(
        'POST',
        `/v1/paginas/${id}/verzoek-status`,
        defined({ status, reden: values.reden }),
      );
      return print(b, (v) => console.log(`verzoek ${v.id} · ${v.verzoek_status}`));
    }
    case 'verzoek samenvatting': {
      const id = enc(need(a1, 'id'));
      const tekst = need(text(), '--tekst of --bestand');
      const b = await api('POST', `/v1/paginas/${id}/samenvatting`, { tekst });
      return print(b, (v) =>
        console.log(`verzoek ${v.id} · samenvatting gezet, wacht op bevestiging`),
      );
    }
    case 'verzoek bevestig': {
      const id = enc(need(a1, 'id'));
      const b = await api('POST', `/v1/paginas/${id}/bevestigen`, {
        samenvatting_op: need(a2, 'samenvatting-op uit pagina toon'),
      });
      return print(b, (v) => console.log(`verzoek ${v.id} · samenvatting bevestigd`));
    }
    case 'verzoek steun': {
      const keuze = need(a2, 'aan of uit');
      if (keuze !== 'aan' && keuze !== 'uit') usage('samen verzoek steun <id> aan|uit');
      const id = enc(need(a1, 'id'));
      const b = await api('POST', `/v1/paginas/${id}/steun`, { steun: keuze === 'aan' });
      return print(b, (v) =>
        console.log(
          `verzoek ${v.id} · ook gewenst door ${v.steun.map((p: any) => p.naam).join(', ') || 'niemand'}`,
        ),
      );
    }
    case 'taak volgen': {
      const id = need(a1, 'id');
      const keuze = need(a2, 'aan of uit');
      if (keuze !== 'aan' && keuze !== 'uit') usage('samen taak volgen <id> aan|uit');
      const answer = await api('POST', `/v1/taken/${enc(id)}/volgen`, { volgen: keuze === 'aan' });
      return print(answer, ({ volgen }) =>
        console.log(
          volgen.volgt
            ? `je volgt taak ${id}${volgen.vast ? ' (je hebt of maakte hem: altijd)' : ''}`
            : `je volgt taak ${id} niet`,
        ),
      );
    }
    case 'pagina reactie': {
      const id = enc(need(a1, 'id'));
      const tekst = need(a2 ?? values.tekst, 'tekst');
      const gesprek = values.gesprek;
      if (gesprek !== undefined && !/^[1-9]\d*$/.test(gesprek))
        usage('--gesprek is het nummer van een passagegesprek');
      const answer = await api(
        'POST',
        gesprek ? `/v1/paginas/${id}/passages/${gesprek}/reacties` : `/v1/paginas/${id}/reacties`,
        { tekst, ...(values.concept && { concept: true }) },
      );
      return print(answer, (d) => console.log(values.concept ? conceptLine(d) : 'geplaatst'));
    }

    case 'pagina gesprek': {
      const id = enc(need(a1, 'id'));
      const gesprek = enc(need(a2, 'gesprek'));
      const g = await api('PATCH', `/v1/paginas/${id}/passages/${gesprek}`, {
        status: need(a3, 'opgelost, open of gearchiveerd'),
      });
      return print(g, () => console.log(`gesprek ${g.id} bij pagina ${a1} · ${g.status}`));
    }

    case 'concepten':
      return print(await api('GET', '/v1/concepten'), (l) =>
        l.length
          ? l.forEach((k: any) => console.log(conceptLine(k)))
          : console.log('geen concepten'),
      );
    case 'concept plaats':
      return print(
        await api(
          'POST',
          `/v1/concepten/${enc(need(a1, 'id'))}/plaatsen`,
          defined({ tekst: a2 ?? values.tekst, beurt: values.beurt }),
        ),
        (d) =>
          console.log(
            `geplaatst bij ${d.taak ? `taak ${d.taak}` : `pagina ${d.pagina}${d.gesprek ? ` gesprek ${d.gesprek}` : ''}`}`,
          ),
      );
    case 'concept wijzig':
      return print(
        await api(
          'PATCH',
          `/v1/concepten/${enc(need(a1, 'id'))}`,
          defined({ tekst: need(a2 ?? values.tekst, 'tekst'), beurt: values.beurt }),
        ),
        (k) => console.log(conceptLine(k)),
      );
    case 'concept verwijder':
      return print(await api('POST', `/v1/concepten/${enc(need(a1, 'id'))}/verwijderen`), () =>
        console.log('verwijderd'),
      );

    case 'log':
      return print(
        await api(
          'GET',
          `/v1/gebeurtenissen${query({
            project: values.project,
            pagina: paginaOption(),
            taak: values.taak,
            persoon: values.voor,
          })}`,
        ),
        (l) => l.forEach((e: any) => console.log(eventLine(e))),
      );

    case 'escalaties':
      return print(await api('GET', `/v1/escalaties${query({ na: values.na })}`), (l) =>
        l.forEach((e: any) => console.log(`${pad(e.id, 6)}  ${e.tijd}  ${e.titel}  ${e.url}`)),
      );

    case 'meldingen':
      return print(
        await api('GET', `/v1/meldingen${query({ na: values.na, paginas: values.paginas })}`),
        (r) => {
          r.meldingen.forEach((m: any) =>
            console.log(`${pad(m.id, 6)}  ${m.tijd}  ${m.titel}  ${m.url}`),
          );
          console.log(`tot ${r.tot}`);
        },
      );

    default:
      usage(given ? `onbekend commando: ${positionals.join(' ')}` : undefined);
  }
}

await main();
