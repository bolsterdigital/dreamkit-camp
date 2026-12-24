import { schrijfVerzoek } from './verzoek-schrijfroute.ts';
import { publiekRegel } from './publiek-formulier.ts';
import { ASSIGNMENT_WARNINGS } from '../domein/tasks.ts';
import { BEWERKTERMIJN } from '../domein/reacties.ts';
import { readFileSync } from 'node:fs';
// The web pages for the person outside Bolster (SAM-3, architectuur § Webpagina's): my tasks
// across projects, a task at its fixed URL /t/<id> with "klaar melden" and comments, per
// project its open tasks per person and its pages grouped by kind at /p/<slug>, and a page (a briefing, notitie, plan or
// idee; SAM-7) as a piece to read with its blocks and tasks, at /b/<id>. Since SAM-7 deel C a
// page is written here too: /p/<slug>/nieuw and /b/<id>/bewerken, each with a preview route
// that renders what was typed and saves nothing. Since SAM-17 a beheerder closes, reopens and
// lets a task lapse on its page (afronden, heropenen, vervallen). Dutch, server-side rendered,
// ordinary HTML forms, noindex. On published pages an optional script adds passage selection
// and mention search as you type.
//
// A thin layer over the API, as that person. Every piece of data on a page is the answer of
// the access layer (access.ts) to a /v1 request made with this person's principal, and every
// form posts through it too: the pages can show and do nothing the API does not let this
// person see and do, and "hidden is unknown" holds here because it holds there. The only
// thing read directly is the person's own name for the header.
//
// The route list is fixed (PAGINAS) like the access layer's: page() refuses to register a
// route that is not in it, and a test holds the registered routes against it.
//
// Forms post with the same Origin check as a cookie write under /v1 (app.ts), and with a body
// limit. Whether to offer "Bewerken" is the access layer's own rule (paginaWeigering); the
// save itself is its answer, so the offer is never more than a hint. An edit sends the
// `gewijzigd` of the version it loaded: a page changed meanwhile comes back as 409 with what
// was typed still in the form, and the version as it is now beside it. Markdown from users goes through renderMarkdown, a page's text through renderPage
// (markdown.ts), and nowhere else; every other value is escaped by the `html` template. A
// block in a page (blocks/) reads what it shows through the same access layer, as the reader.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';
import { TEXT_MAX } from '../api/bodies.ts';
import { bundledDreamkitCatalog, dreamkitMenu } from './dreamkit-menu.ts';
import { dashGrants, revokeDashGrant, startDashGrant } from '../api/dash.ts';
import { refusalField, Refusal } from '../errors.ts';
import { tx, type Db } from '../opslag/db.ts';
import { leesDreamkitProfiel } from '../toegang/dreamkit-profiel.ts';
import { signLink, verifyLink, type Doel } from '../mail/maillinks.ts';
import { pause, PAUZES, unsubscribe, type selfMailView } from '../mail/mailprefs.ts';
import { EIGENAAR, gedeeldeNaam, naamVoorJaap } from '../domein/auteur.ts';
import { kopijVoor, type KopijSleutel } from '../taal/kopij.ts';
import {
  bijlagenSectie,
  bijlageLink,
  reactieAfbeeldingVeld,
  reactiePayload,
  webBijlageRoutes,
} from './bijlagen.ts';
import { IMAGE_FORM_MAX, SCREENSHOT_MIB } from '../opslag/bijlagen.ts';
import { bekendeProfieltaal, profieltaal, type Taal } from '../taal/profieltaal.ts';
import {
  DEELNEMER_SOORTEN,
  eigenTaak,
  isSessionOwner,
  paginaWeigering,
  type Rol,
} from '../toegang/access.ts';
import type { Lezer, TaakView } from '../blocks/index.ts';
import { CSS } from './stijl.ts';
import { inboxScript, inboxAsset, passageScript } from './browserscripts.ts';
import {
  nieuwVerzoekFormulier,
  verzoekGegevens,
  verzoekOverzicht,
  verzoekStatus,
  type VerzoekFout,
} from './verzoeken.ts';
import { paginaTekst, type PaginaInvoer } from './pagina-formulier.ts';
import { formuliergrens, MAX_FORM_BYTES } from './formuliergrens.ts';
import {
  academyLinkLabel,
  markdownTekst,
  renderMarkdown,
  renderPage,
  samenBlokken,
} from '../blocks/markdown.ts';
import { makerOf } from '../meldingen/meldingen.ts';
import { PAGINA_SOORTEN, type PaginaSoort } from '../domein/paginas.ts';
import { PAGINAS } from './paginas-routes.ts';
import { priveRoutes } from './persoonlijke-concepten.ts';
import { schrijfschermen } from './pagina-schrijven.ts';
import { werkidentiteit } from './werkidentiteit.ts';
import { werkVersiePad, paginaOpslagRoutes } from './pagina-opslaan.ts';
import { CITAAT_DICHT, leesbareVerwijzingen } from '../blocks/verwijzing.ts';
import {
  mentionMarkdown,
  mentionPositions,
  personMention,
  type MentionPosition,
} from './vermeldtekst.ts';
import {
  citaatFragmenten,
  oorspronkelijkeVersies,
  type listPassages,
  type searchPassageMentions,
} from '../domein/passages.ts';
import {
  eigenNaam,
  eigenTaal,
  linkPersoon,
  MAILNIVEAUS,
  owner as ownerPerson,
  type Mailniveau,
} from '../domein/people.ts';
import type { Env, Principal } from '../toegang/principal.ts';
import { Versie } from '../api/v1.ts';

export { PAGINAS } from './paginas-routes.ts';

export type WebOptions = {
  db: Db;
  /** The access layer (access.ts); the pages ask it everything, as the person. */
  access: { fetch: (req: Request, env: Env['Bindings']) => Response | Promise<Response> };
  sessionPerson: (c: Context) => Promise<Principal | null>;
  sameOrigin: (c: Context) => boolean;
  publicUrl: string;
  clock: () => Date;
  timeZone: string;
  /** Whether /auth/login leads anywhere (OIDC configured). */
  loginEnabled: boolean;
  profielIssuer?: string;
  /** Checks the pause and unsubscribe links in a mail (MAIL_LINK_SECRET); empty: none work. */
  linkSecret: string;
  authSecret: string;
};

const ID = /^[0-9a-f]{7}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

function reactielinkPad(pad: string, anker: string, archief = false) {
  return `${pad}?${archief ? 'archief=1&' : ''}reactie=${anker}#${anker}`;
}

function reactielinkTerug(c: Context, pad: string) {
  const anker = c.req.query('reactie') ?? '';
  const pagina = pad.startsWith('/b/');
  const geldig = pagina ? /^(?:passage)?reactie-\d{1,16}$/ : /^reactie-\d{1,16}$/;
  // The fragment never reaches the server. Keep the matching query through Dreamkit ID.
  return geldig.test(anker)
    ? reactielinkPad(pad, anker, pagina && c.req.query('archief') === '1')
    : pad;
}

const webCsp =
  "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; media-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const settingsPath = '/instellingen';
const mailPath = '/mailinstellingen';
const dashPath = '/dash-toegang';
const settingsPages = [settingsPath, mailPath, dashPath];
/** A mail-link form carries a choice and the token; a one-click POST one short line. */
const MAX_LINK_FORM_BYTES = 8 * 1024;

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;
type Json = any;
export type Answer = { status: number; body: Json; veld?: string };
export type Person = Extract<Principal, { soort: 'persoon' }>;

const STATUS: Partial<Record<string, KopijSleutel>> = {
  open: 'open',
  klaar_gemeld: 'reported',
  afgerond: 'completed',
  vervallen: 'cancelled',
};
const PAGINA_STATUS: Partial<Record<string, KopijSleutel>> = {
  concept: 'draft',
  gepubliceerd: 'published',
  afgerond: 'completed',
};
const FIELDS: Partial<Record<string, KopijSleutel>> = {
  titel: 'fieldTitle',
  beschrijving: 'fieldDescription',
  links: 'fieldLinks',
  deadline: 'fieldDeadline',
  briefing: 'fieldPage',
  pagina: 'fieldPage',
  herinneren: 'fieldReminders',
};
const SOORT: Partial<Record<string, KopijSleutel>> = {
  briefing: 'briefing',
  notitie: 'noteKind',
  plan: 'plan',
  idee: 'idea',
  verzoek: 'requestKind',
};
const SOORTEN_MEERVOUD: Partial<Record<string, KopijSleutel>> = {
  briefing: 'briefings',
  notitie: 'notes',
  plan: 'plans',
  idee: 'ideas',
  verzoek: 'requests',
};

/** A page form as it comes back: a refusal, a preview, or the version that is there now. */
export type FormStaat = {
  invoer?: PaginaInvoer;
  fout?: string;
  veld?: string;
  status?: number;
  /** After a 409: the page as it is now; the form then carries its `gewijzigd`. */
  conflict?: boolean;
  huidigWerk?: Answer['body'];
  voorbeeld?: boolean;
};

const field = (form: Record<string, unknown>, name: string) =>
  typeof form[name] === 'string' ? (form[name] as string) : undefined;

/** The fields of a posted page form. */
const paginaInvoer = (form: Record<string, unknown>): PaginaInvoer => ({
  werk: field(form, 'werk'),
  revisie: field(form, 'revisie'),
  verzoek: field(form, 'verzoek'),
  nieuwe_basis: field(form, 'nieuwe_basis'),
  soort: field(form, 'soort'),
  titel: field(form, 'titel') ?? '',
  tekst: field(form, 'tekst') ?? '',
  klaar_als: field(form, 'klaar_als'),
  status: field(form, 'status'),
  gewijzigd: field(form, 'gewijzigd'),
});

export function webApp(opts: WebOptions) {
  const { db, access, sessionPerson, sameOrigin, publicUrl, clock, timeZone, loginEnabled } = opts;
  const { linkSecret, profielIssuer } = opts;
  const issuer = profielIssuer ? new URL(profielIssuer) : null;
  const accountCsp =
    issuer?.protocol === 'https:'
      ? webCsp.replace("img-src 'self'", `img-src 'self' ${issuer.origin}/assets/v1/`)
      : webCsp;
  const app = new Hono();
  // The stylesheet's URL changes with its content, so a deploy never meets an old copy.
  const cssVersion = cssVersion_();

  // ------------------------------------------------------------------ formatting

  const taalOpVerzoek = new AsyncLocalStorage<{
    taal: Taal;
    profieltaal: Taal | null;
    me: Person | null;
    fotos: Map<string, number>;
  }>();
  const huidigePersoon = () => taalOpVerzoek.getStore()?.me ?? null;
  const kopij = () => kopijVoor(taalOpVerzoek.getStore()?.taal ?? 'nl');
  const tekstVoor: ReturnType<typeof kopijVoor>['tekst'] = (sleutel, ...args) =>
    kopij().tekst(sleutel, ...args);
  const htmlVoor: ReturnType<typeof kopijVoor>['html'] = (sleutel, ...args) =>
    kopij().html(sleutel, ...args);

  const label = (labels: Partial<Record<string, KopijSleutel>>, value: string) => {
    const sleutel = Object.hasOwn(labels, value) ? labels[value] : undefined;
    return sleutel ? tekstVoor(sleutel) : value;
  };
  const soortLabel = (value: string) =>
    Object.hasOwn(SOORT, value) ? label(SOORT, value) : tekstVoor('page');

  const dayFormat = (iso: string) =>
    kopij().datum(iso, { day: 'numeric', month: 'long', year: 'numeric' });
  const momentFormat = (iso: string) =>
    kopij().datum(iso, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    });
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone });
  const today = () => calendar.format(clock());
  const addDays = (iso: string, n: number) =>
    new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86_400_000)
      .toISOString()
      .replace(/T.*$/, '')
      .replace(/^\+0+/, '');
  const day = (iso: string) => html`<time datetime="${iso}">${dayFormat(iso)}</time>`;
  const moment = (iso: string) => html`<time datetime="${iso}">${momentFormat(iso)}</time>`;
  const narrowUnit = (count: number, unit: 'minute' | 'hour' | 'day') =>
    new Intl.NumberFormat(kopij().tag, { style: 'unit', unit, unitDisplay: 'narrow' }).format(
      count,
    );

  const reactieMoment = (iso: string) => {
    const now = clock();
    const date = calendar.format(new Date(iso));
    const currentDate = calendar.format(now);
    const days = (Date.parse(currentDate) - Date.parse(date)) / 86_400_000;
    const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
    let short: string;
    if (minutes < 1) {
      short = tekstVoor('commentNow');
    } else if (days === 0) {
      short = narrowUnit(
        minutes < 60 ? minutes : Math.floor(minutes / 60),
        minutes < 60 ? 'minute' : 'hour',
      ).replace(/\s/g, '');
    } else if (days <= 3) {
      short = narrowUnit(days, 'day').replace(/\s/g, '');
    } else {
      short = kopij().datum(iso, {
        day: 'numeric',
        month: 'short',
        year: date.slice(0, 4) === currentDate.slice(0, 4) ? undefined : 'numeric',
        timeZone,
      });
    }
    const full = momentFormat(iso);
    return html`<time datetime="${iso}" title="${full}"
      ><span aria-hidden="true">${short}</span><span class="sr-only">${full}</span></time
    >`;
  };

  /** A deadline, with "te laat" when it has passed and the task is still open. */
  const deadline = (t: Json, withLabel = true) => {
    if (!t.deadline) return tekstVoor('noDeadline');
    const late = t.status === 'open' && t.deadline < today();
    return html`${withLabel ? htmlVoor('deadlineDate', day(t.deadline)) : day(t.deadline)}${late ? html` <strong class="laat">${tekstVoor('late')}</strong>` : ''}`;
  };

  /** A page's status after its kind, when it is not simply published. */
  const paginaStatus = (b: Json) =>
    b.status === 'gepubliceerd' ? '' : html` · ${label(PAGINA_STATUS, b.status)}`;

  const overzichtslink = (href: string, titel: string, meta?: Html | string) =>
    html`<a class="overzichtslink" href="${href}">
      <span>
        <span class="overzichtstitel">${titel}</span>
        ${meta ? html`<span class="overzicht-meta">${meta}</span>` : ''}
      </span>
    </a>`;

  const persoonMetAvatar = (id: number, standaardNaam: string) => {
    const profiel = profielIssuer && leesDreamkitProfiel(db, id, profielIssuer);
    const naam = (profiel && profiel.naam) || standaardNaam;
    const foto = profiel && profiel.foto;
    const beginletters = naam.match(/(?:^|\s)([\p{L}\p{N}])/gu) ?? [];
    const initialen = beginletters.slice(0, 2).join('').replace(/\s/g, '').toUpperCase() || '?';
    const fotos = taalOpVerzoek.getStore()?.fotos;
    const fotoNr = foto && fotos ? (fotos.get(foto) ?? fotos.size + 1) : 0;
    if (foto && fotos) fotos.set(foto, fotoNr);
    return html`<span class="persoon-met-avatar">
      <span class="avatar" aria-hidden="true" ${fotoNr ? html`data-foto="${fotoNr}"` : ''}>
        <span class="avatar-initialen">${initialen}</span>
      </span>
      <bdi>${naam}</bdi>
    </span>`;
  };

  // ----------------------------------------------------------------- the layout

  const layout = async (
    c: Context,
    title: string,
    me: Person | null,
    body: Html,
    status = 200,
    passageEditor = false,
    previewDescription?: string,
  ) => {
    const person = me && eigenNaam(db, me.persoon);
    const identiteit = me && persoonMetAvatar(me.persoon, String(person?.naam ?? ''));
    // A background image leaves the initials visible on a failed load, even without JS.
    // Escape the CSS string delimiters and the HTML raw-text end tag before hashing.
    const fotos = taalOpVerzoek.getStore()?.fotos;
    const fotoCss = Array.from(fotos ?? [], ([url, nr]) => {
      const escaped = url.replace(/["\\<]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `);
      return `.avatar[data-foto="${nr}"]::after{background-image:url("${escaped}")}`;
    }).join('');
    const nonce = passageEditor ? randomBytes(18).toString('base64') : undefined;
    const inbox = !previewDescription || me !== null ? inboxAsset(c.req.path) : null;
    let csp = me ? accountCsp : webCsp;
    if (fotoCss) {
      const hash = createHash('sha256').update(fotoCss).digest('base64');
      csp = csp.replace("style-src 'self'", `style-src 'self' 'sha256-${hash}'`);
    }
    if (inbox)
      c.header(
        'Content-Security-Policy',
        `${csp}; script-src '${nonce ? 'nonce-' + nonce : inbox.integrity}'${me ? "; connect-src 'self'" : ''}`,
      );
    const stand = me && (await ask(me, 'GET', '/mijn-meldingen/stand'));
    const aantal = (stand && stand.body.ongelezen) ?? 0;
    const woorden = kopij();
    const instellingen = html`<a
      class="knop knop-stil"
      href="${settingsPath}"
      aria-current="${
        c.req.path === settingsPath
          ? 'page'
          : settingsPages.includes(c.req.path)
            ? 'location'
            : 'false'
      }"
      >${tekstVoor('settings')}</a
    >`;
    const uitloggen = html`<form method="post" action="/auth/uitloggen">
      <button type="submit" class="knop knop-stil">${tekstVoor('signOut')}</button>
    </form>`;
    const wisselaar = dreamkitMenu(woorden.taal, bundledDreamkitCatalog);
    const stip = html`<span class="inbox-badge" ${aantal ? '' : 'hidden'}
      ><span class="sr-inbox">${aantal}</span
      ><span class="sr-only"> ${tekstVoor('inboxUnread')}</span></span
    >`;
    return c.html(
      html`<!doctype html>
        <html lang="${woorden.taal}">
          <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1" />
            <meta name="robots" content="noindex, nofollow" />
            <title>${previewDescription ? title : `${title} · Camp`}</title>
            ${
              previewDescription
                ? html`<meta property="og:title" content="${title}" />
                    <meta property="og:description" content="${previewDescription}" />`
                : ''
            }
            <link rel="stylesheet" href="/stijl.css?v=${cssVersion}" />
            <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
            ${fotoCss ? raw(`<style>${fotoCss}</style>`) : ''}
            ${inbox ? html`<script src="${inbox.src}" integrity="${inbox.integrity}" ${nonce ? html`nonce="${nonce}"` : ''} defer></script>` : ''}
            ${passageEditor ? html`<script src="/passages.js" nonce="${nonce}" defer></script>` : ''}
          </head>
          <body data-camp-persoon="${me?.persoon ?? ''}" data-camp-status="${status}">
            ${c.get('campWerk') ? html`<span hidden data-camp-werk="${c.get('campWerk')}"></span>` : ''}
            <a class="skip" href="#inhoud">${tekstVoor('skip')}</a>
            <header class="kop dreamkit-menu__host">
              <a class="merk" href="/">Camp</a>
              ${wisselaar}
              ${
                me
                  ? html`<div class="acties">
                      <span class="wie">${identiteit}</span>
                      <div class="inbox-nav">
                        <a
                          id="meldingen-link"
                          class="knop knop-stil"
                          href="/meldingen"
                          aria-controls="meldingen-paneel"
                          >${tekstVoor('inbox')} ${stip}</a
                        >
                        <section
                          hidden
                          id="meldingen-paneel"
                          aria-label="${tekstVoor('inbox')}"
                          data-fout="${tekstVoor('inboxError')}"
                        >
                          <div class="inbox-paneel-kop">
                            <h2>${tekstVoor('inbox')}</h2>
                            <button class="knop knop-stil" type="button">
                              ${tekstVoor('inboxClose')}
                            </button>
                          </div>
                          <div id="meldingen-inhoud"></div>
                          <div class="inbox-acties">
                            <a class="knop knop-stil" href="/meldingen">${tekstVoor('inboxAll')}</a>
                            <div id="meldingen-acties"></div>
                          </div>
                        </section>
                      </div>
                      ${instellingen} ${uitloggen}
                      <details class="camp-menu">
                        <summary class="knop knop-stil">
                          ${tekstVoor('campMenu')}<span class="menu-stip">${stip}</span>
                        </summary>
                        <div class="camp-menu-inhoud">
                          <div class="menu-identiteit">${identiteit}</div>
                          <a class="knop knop-stil menu-inbox" href="/meldingen"
                            >${tekstVoor('inbox')}</a
                          >
                          ${instellingen} ${uitloggen}
                        </div>
                      </details>
                    </div>`
                  : ''
              }
            </header>
            <main id="inhoud" tabindex="-1">${body}</main>
          </body>
        </html>`,
      status as 200,
    );
  };
  const notFoundPage = (c: Context, me: Person | null) =>
    layout(
      c,
      tekstVoor('notFound'),
      me,
      html`<h1>${tekstVoor('notFound')}</h1>
        <p>${tekstVoor('notFoundDetail')}</p>
        <p><a href="/">${tekstVoor('toTasks')}</a></p>`,
      404,
    );

  const loginLink = (terug: string) =>
    loginEnabled
      ? html`<p>
          <a class="knop" href="/auth/login?terug=${encodeURIComponent(terug)}"
            >${tekstVoor('signInWithId')}</a
          >
        </p>`
      : html`<p>${tekstVoor('signInUnavailable')}</p>`;

  /** Not (or no longer) logged in, where a redirect would lose what was typed. */
  const loggedOut = (c: Context, terug: string) =>
    layout(
      c,
      tekstVoor('signIn'),
      null,
      html`<h1>${tekstVoor('signedOut')}</h1>
        <p>${tekstVoor('signInReturn')}</p>
        ${loginLink(terug)}`,
      401,
    );

  /** A page that needs a login: to Dreamkit ID and back again. */
  const toLogin = (c: Context, terug: string) =>
    loginEnabled
      ? c.redirect(`/auth/login?terug=${encodeURIComponent(terug)}`, 303)
      : loggedOut(c, terug);

  // Show the same public preview before looking up any shared resource.
  const gedeeldeLink = (c: Context, terug: string) => {
    const titel = 'Dreamkit Camp';
    const omschrijving = tekstVoor('sharedLink');
    return layout(
      c,
      titel,
      null,
      html`<h1>${titel}</h1>
        <p>${omschrijving}</p>
        ${loginLink(terug)}`,
      200,
      false,
      omschrijving,
    );
  };
  // ------------------------------------------------------------------ the API
  /** The members of a project answer, id → name (of others the access layer gives no more). */
  const ledenVan = (project: Answer) =>
    new Map<number, string>(
      (project.status === 200 ? project.body.leden : []).map((l: Json) => [l.id, l.naam]),
    );

  /**
   * An actor of the log (eigenaar, agent:<naam>, persoon:<id>) as a name to show, by the rule in
   * domein/auteur.ts. The person with the flag eigenaar is Jaap, also where he is no member
   * (SAM-18): since then his CLI writes persoon:<id> where it wrote eigenaar.
   */
  const wie = (leden: Map<number, string>) => (actor: string) => {
    const eigenaar = ownerPerson(db);
    const id = eigenaar ? Number(eigenaar.id) : null;
    return gedeeldeNaam(actor, id, (persoon) => leden.get(persoon), tekstVoor) ?? actor;
  };

  const conceptAuteur = (actor: string, who: (actor: string) => string) =>
    naamVoorJaap(actor, who(actor), tekstVoor);

  const reactieAuteur = (
    leden: Map<number, string>,
    who: (actor: string) => string,
    actor: string,
  ) => {
    const naam = who(actor);
    const id = /^persoon:([0-9]+)$/.exec(actor)?.[1];
    return id && leden.has(Number(id)) ? persoonMetAvatar(Number(id), naam) : naam;
  };

  /** Not from a page of this site: no change (the Origin check of app.ts, for the forms). */
  const crossSite = (c: Context, me: Person) =>
    layout(
      c,
      tekstVoor('notAllowed'),
      me,
      html`<h1>${tekstVoor('notAllowed')}</h1>
        <p>${tekstVoor('campOnly')}</p>`,
      403,
    );

  const webFout = (
    status: number,
    reden: string,
    bijValidatie: KopijSleutel = 'validationRefusal',
  ) => {
    if (status === 422 && bijValidatie === 'audienceTaskConflict') return tekstVoor(bijValidatie);
    if (kopij().taal === 'nl') return reden;
    switch (status) {
      case 403:
        return tekstVoor('cannotEdit');
      case 409:
        return tekstVoor('conflictRefusal');
      case 422:
        return tekstVoor(bijValidatie);
      default:
        return tekstVoor('genericRefusal');
    }
  };

  const validatieTekst: Partial<Record<string, KopijSleutel>> = {
    aanleverlink: 'invalidWorkLink',
    titel: 'invalidTitle',
    bericht_aan: 'shareUnavailable',
    tekst: 'invalidPageText',
    klaar_als: 'invalidPageText',
    'publiek.taak': 'audienceTaskConflict',
    publiek: 'audienceSelectError',
  };
  const antwoordFout = (res: Answer, bijValidatie?: KopijSleutel) =>
    webFout(res.status, String(res.body.error), bijValidatie ?? validatieTekst[res.veld ?? '']);

  /** Visible, but not this person's to change: the access layer's reason as a page. */
  const forbiddenPage = (c: Context, me: Person, reden: string, terug: string) =>
    layout(
      c,
      tekstVoor('forbidden'),
      me,
      html`<h1>${tekstVoor('cannotEdit')}</h1>
        <p>${webFout(403, reden.charAt(0).toUpperCase() + reden.slice(1))}.</p>
        <p><a href="${terug}">${tekstVoor('back')}</a></p>`,
      403,
    );

  /** One request to the access layer, as this person. */
  const ask = async (p: Person, method: string, path: string, json?: unknown): Promise<Answer> => {
    const res = await access.fetch(
      new Request(`${publicUrl}/v1${path}`, {
        method,
        headers:
          json === undefined || json instanceof FormData
            ? {}
            : { 'content-type': 'application/json' },
        body:
          json instanceof FormData ? json : json === undefined ? undefined : JSON.stringify(json),
      }),
      { principal: p },
    );
    return { status: res.status, body: await res.json(), veld: refusalField(res) };
  };

  // --------------------------------------------------------------- the routes

  const listed = new Set<string>(PAGINAS);
  const page = (
    method: 'GET' | 'POST',
    path: string,
    handler: (c: Context) => Response | Promise<Response>,
  ) => {
    if (!listed.has(`${method} ${path}`))
      throw new Error(`web.ts: ${method} ${path} staat niet in PAGINAS`);
    app.on(method, path, handler);
  };

  const webPerson = async (c: Context) => {
    const me = await sessionPerson(c);
    return me?.soort === 'persoon' ? me : null;
  };
  const taalVan = (me: Person | null) => bekendeProfieltaal(me && eigenTaal(db, me.persoon));

  app.use('*', async (c, next) => {
    const isMailLink = c.req.path.startsWith('/m/');
    const me = isMailLink ? null : await webPerson(c);
    const voorkeur = taalVan(me);
    await taalOpVerzoek.run(
      { taal: voorkeur ?? 'nl', profieltaal: voorkeur, me, fotos: new Map() },
      async () => {
        await next();
        // Keep the API's JSON fallback. Browser navigation gets the same screen as
        // an unknown task or project.
        if (
          c.res.status === 404 &&
          c.res.headers.get('Content-Type')?.startsWith('application/json') &&
          c.req.header('Accept')?.includes('text/html') &&
          !/^\/(v1|auth|mcp)(\/|$)/.test(c.req.path)
        )
          c.res = await notFoundPage(c, me);
      },
    );
    const h = c.res.headers;
    if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', webCsp);
    h.set('X-Robots-Tag', 'noindex, nofollow');
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'same-origin');
    if (!h.has('Cache-Control')) h.set('Cache-Control', 'no-store');
  });
  const begrensFormulier = formuliergrens({ layout, huidigePersoon, tekstVoor, publicUrl });
  const begrensPaginaFormulier = begrensFormulier(MAX_FORM_BYTES);
  const begrensTaakFormulier = begrensFormulier(MAX_FORM_BYTES, 'messageTooLarge');
  const begrensBeeldreactie = begrensFormulier(IMAGE_FORM_MAX, 'screenshotInvalid');
  for (const prefix of ['t', 'b'])
    app.use(`/${prefix}/*`, (c, next) => {
      if (c.req.method === 'POST' && /^\/[tb]\/[a-f0-9]{7}\/bijlagen$/.test(c.req.path))
        return next();
      if (
        c.req.method === 'POST' &&
        /^\/[tb]\/[a-f0-9]{7}\/reacties$/.test(c.req.path) &&
        /^multipart\/form-data\s*;/i.test(c.req.header('content-type') ?? '')
      )
        return begrensBeeldreactie(c, next);
      return (prefix === 't' ? begrensTaakFormulier : begrensPaginaFormulier)(c, next);
    });
  app.use('/p/*', begrensPaginaFormulier);
  app.use('/c/*', (c, next) =>
    c.req.path.endsWith('/bijlagen')
      ? begrensBeeldreactie(c, next)
      : begrensPaginaFormulier(c, next),
  );
  app.use(
    '/m/*',
    bodyLimit({
      maxSize: MAX_LINK_FORM_BYTES,
      onError: (c) => {
        if (c.req.path === '/m/pauzeren') linkPerson(c, 'pauzeren');
        if (c.req.path === '/m/afmelden') linkPerson(c, 'afmelden');
        return layout(
          c,
          tekstVoor('tooLarge'),
          null,
          html`<h1>${tekstVoor('tooLarge')}</h1>
            <p>${tekstVoor('requestTooLarge')}</p>`,
          422,
        );
      },
    }),
  );
  app.onError((err, c) => {
    console.error(err);
    return layout(
      c,
      tekstVoor('failed'),
      null,
      html`<h1>${tekstVoor('failed')}</h1>
        <p>${tekstVoor('tryLater')}</p>`,
      500,
    );
  });

  for (const font of ['bricolage-grotesque', 'funnel-sans']) {
    const bytes = readFileSync(new URL(`./fonts/${font}.woff2`, import.meta.url));
    page('GET', `/fonts/${font}.woff2`, (c) =>
      c.body(bytes, 200, { 'Content-Type': 'font/woff2' }),
    );
  }
  page('GET', '/stijl.css', (c) => {
    c.header('Cache-Control', 'public, max-age=31536000, immutable');
    return c.body(CSS, 200, { 'Content-Type': 'text/css; charset=utf-8' });
  });
  const jsHeaders = { 'Content-Type': 'text/javascript; charset=utf-8' };
  page('GET', '/passages.js', (c) => c.body(passageScript, 200, jsHeaders));
  page('GET', '/favicon.svg', (c) => {
    c.header('Cache-Control', 'public, max-age=86400');
    return c.body(FAVICON, 200, { 'Content-Type': 'image/svg+xml' });
  });
  page('GET', '/robots.txt', (c) => c.text('User-agent: *\nDisallow: /\n'));

  page('GET', '/inbox.js', (c) => c.body(inboxScript(c.req.query('editor')), 200, jsHeaders));
  const soorten: Record<string, KopijSleutel> = {
    'taak.aangemaakt': 'inboxAssigned',
    'taak.reactie': 'inboxReply',
    'pagina.reactie': 'inboxReply',
    'taak.klaar_gemeld': 'reported',
    'taak.heropend': 'inboxReopened',
    'taak.afgerond': 'completed',
    'taak.vervallen': 'cancelled',
    'pagina.gedeeld': 'inboxShared',
    'pagina.aangemaakt': 'newPage',
    'pagina.gepubliceerd': 'published',
    'pagina.afgerond': 'completed',
    'passagegesprek.aangemaakt': 'inboxMention',
    'passagegesprek.reactie': 'inboxPassage',
  };
  const inboxMoment = (iso: string, now: number) => {
    const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
    const unit = minutes < 60 ? 'minute' : minutes < 1440 ? 'hour' : 'day';
    const count = Math.floor(minutes / (unit === 'minute' ? 1 : unit === 'hour' ? 60 : 1440));
    const short = minutes ? narrowUnit(count, unit) : tekstVoor('inboxNow');
    const full = momentFormat(iso);
    return html`<time class="inbox-tijd" datetime="${iso}" title="${full}">
      <span aria-hidden="true">${short}</span><span class="sr-inbox">${full}</span>
    </time>`;
  };
  const inboxRij = (item: Json, now: number) => {
    const soort =
      item.soort === 'taak.toegewezen'
        ? item.toegewezen
          ? 'inboxAssigned'
          : 'newsUnassigned'
        : item.soort === 'pagina.vermelding'
          ? 'inboxPageMention'
          : item.vermeld
            ? 'inboxMentionComment'
            : (soorten[item.soort] ?? 'inboxChanged');
    const icoon =
      item.vermeld || item.soort === 'passagegesprek.aangemaakt'
        ? '@'
        : item.soort.endsWith('.reactie')
          ? 'reactie'
          : item.doel === 'taak'
            ? '✓'
            : '▤';
    const samenvatting = item.fragment
      ? markdownTekst(item.fragment, tekstVoor('referenceUnavailable'))
      : '';
    const fragment =
      samenvatting?.length > 132 ? samenvatting.slice(0, 132).trimEnd() + '…' : samenvatting;
    const open = `/meldingen/${item.id}/open`;
    return html`<li class="inbox-item">
      <a class="inbox-rij" href="${item.url}" data-open-melding="${item.gelezen ? '' : open}">
        <span class="inbox-icoon" aria-hidden="true">
          ${icoon === 'reactie' ? html`<span class="inbox-reactie-icoon"></span>` : icoon}
        </span>
        <span class="inbox-tekst">
          <span class="inbox-titel">${item.titel}</span>
          <span class="inbox-context">
            ${item.door ? html`<span class="inbox-persoon">@${item.door}</span>` : ''}
            <span>${tekstVoor(soort)}</span>
          </span>
          ${fragment ? html`<span class="inbox-fragment">${fragment}</span>` : ''}
          <span class="inbox-project">${item.project}</span>
        </span>
        <span class="inbox-status">
          ${inboxMoment(item.tijd, now)}
          ${item.gelezen ? '' : html`<span class="inbox-stip"><span class="sr-inbox">${tekstVoor('inboxUnread')}</span></span>`}
        </span>
      </a>
      ${
        item.gelezen
          ? ''
          : html`<noscript
              ><form class="inbox-zonder-js" method="post" action="${open}">
                <button type="submit">${tekstVoor('inboxReadOpen')}</button>
              </form></noscript
            >`
      }
    </li>`;
  };
  const inboxItems = (data: Json) => {
    const now = clock().getTime();
    return html`<div data-ongelezen="${data.ongelezen}">
      ${!data.ongelezen ? html`<p class="inbox-stand">${tekstVoor(data.leeg ? 'inboxEmpty' : 'inboxCaughtUp')}</p>` : ''}
      <ul class="inbox-lijst">
        ${data.items.map((item: Json) => inboxRij(item, now))}
      </ul>
    </div>`;
  };
  const inboxMarkeren = (data: Json) =>
    data.ongelezen && data.tot
      ? html`<form method="post" action="/meldingen/gelezen">
          <input type="hidden" name="tot" value="${data.tot}" /><button
            type="submit"
            class="knop knop-stil"
          >
            ${tekstVoor('inboxMark')}
          </button>
        </form>`
      : '';
  for (const path of ['/meldingen', '/meldingen/paneel'])
    page('GET', path, async (c) => {
      const me = huidigePersoon();
      if (!me) return toLogin(c, '/meldingen');
      const params = new URLSearchParams();
      const unread = c.req.query('filter') === 'ongelezen';
      if (unread) params.set('filter', 'ongelezen');
      if (c.req.query('voor')) params.set('voor', c.req.query('voor')!);
      if (path.endsWith('/paneel')) params.set('limiet', '5');
      const res = await ask(me, 'GET', '/mijn-meldingen?' + params);
      if (res.status !== 200)
        return layout(
          c,
          tekstVoor('inbox'),
          me,
          html`<p>${tekstVoor('inboxError')}</p>`,
          res.status,
        );
      if (path.endsWith('/paneel'))
        return c.html(
          html`${inboxItems(res.body)}
            <div data-inbox-acties>${inboxMarkeren(res.body)}</div>`,
        );
      const filterLink = (only: boolean) =>
        html`<a
          class="knop knop-stil"
          aria-current="${unread === only ? 'page' : 'false'}"
          href="${only ? '/meldingen?filter=ongelezen' : '/meldingen'}"
          >${tekstVoor(only ? 'inboxUnread' : 'inboxFilterAll')}</a
        >`;
      return layout(
        c,
        tekstVoor('inbox'),
        me,
        html`<h1>${tekstVoor('inbox')}</h1>
          <div class="inbox-acties inbox-werkbalk">
            <nav class="acties inbox-filters" aria-label="${tekstVoor('inbox')}">
              ${filterLink(false)}${filterLink(true)}
            </nav>
            ${inboxMarkeren(res.body)}
          </div>
          ${inboxItems(res.body)}${res.body.volgende ? html`<a class="knop knop-stil" href="/meldingen?voor=${res.body.volgende}${unread ? '&filter=ongelezen' : ''}">${tekstVoor('inboxOlder')}</a>` : ''}`,
      );
    });
  app.use(
    '/meldingen/*',
    bodyLimit({
      maxSize: MAX_LINK_FORM_BYTES,
      onError: (c) => c.text(tekstVoor('formTooLarge'), 422),
    }),
  );
  for (const path of ['/meldingen/gelezen', '/meldingen/:id/open'])
    page('POST', path, async (c) => {
      const me = huidigePersoon();
      if (!me) return loggedOut(c, '/meldingen');
      if (!sameOrigin(c)) return crossSite(c, me);
      const bulk = path === '/meldingen/gelezen';
      const form = await c.req.parseBody();
      const res = bulk
        ? await ask(me, 'POST', '/mijn-meldingen/gelezen', {
            tot: typeof form.tot === 'string' && /^\d+$/.test(form.tot) ? Number(form.tot) : null,
          })
        : await ask(
            me,
            'POST',
            '/mijn-meldingen/' + encodeURIComponent(c.req.param('id') ?? '') + '/open',
            {},
          );
      if (res.status === 404) return notFoundPage(c, me);
      if (res.status !== 200)
        return layout(
          c,
          tekstVoor('inbox'),
          me,
          html`<p>${tekstVoor('inboxError')}</p>`,
          res.status,
        );
      return c.redirect(bulk ? '/meldingen' : res.body.url, 303);
    });

  // ------------------------------------------------------------- mijn taken

  page('GET', '/', async (c) => {
    const me = huidigePersoon();
    if (!me)
      return layout(
        c,
        tekstVoor('welcome'),
        null,
        html`<h1>Camp</h1>
          <p>${tekstVoor('welcomeDetail')}</p>
          ${loginLink('/')}`,
      );
    const alle = c.req.query('alle') === '1';
    // The owner (SAM-18) also gets "Wacht op jou": every open task in his projects, as the
    // access layer gives them to him (SAM-19).
    const eigenaar = ownerPerson(db);
    const isEigenaar = eigenaar !== undefined && Number(eigenaar.id) === me.persoon;
    const [projecten, taken, paginas, open, prive, werk] = await Promise.all([
      ask(me, 'GET', isEigenaar ? '/projecten?alle=1' : '/projecten'),
      ask(me, 'GET', `/taken?persoon=${me.persoon}${alle ? '&alle=1' : ''}`),
      ask(me, 'GET', '/paginas?activiteit=1'),
      isEigenaar ? ask(me, 'GET', '/taken') : null,
      ask(me, 'GET', '/persoonlijke-concepten'),
      ask(me, 'GET', '/werkversies'),
    ]);
    // Without any project the person filter answers "unknown": then there is nothing.
    const list = (a: Answer): Json[] => (a.status === 200 ? a.body : []);
    const names = new Map(list(projecten).map((p) => [p.slug, p.naam]));

    const active = list(projecten).filter((p) => p.status === 'actief');
    const project = c.req.query('project') || '';
    if (project && !active.some((p) => p.slug === project)) return notFoundPage(c, me);
    const matches = (item: Json) => !project || item.project === project;
    const homeUrl = (all: boolean) => {
      const params = new URLSearchParams();
      if (project) params.set('project', project);
      if (all) params.set('alle', '1');
      return params.size ? '/?' + params : '/';
    };
    const taskItem = (t: Json) =>
      html`<li>
        ${overzichtslink(`/t/${t.id}`, t.titel, html`${names.get(t.project) ?? t.project} · ${deadline(t)}`)}
      </li>`;
    const group = (title: string, items: Json[], empty?: string) =>
      items.length
        ? html`<h2>${title}</h2>
            <ul class="overzichtsrijen" role="list">
              ${items.map(taskItem)}
            </ul>`
        : empty
          ? html`<h2>${title}</h2>
              <p>${empty}</p>`
          : '';
    const mine = list(taken).filter(matches);
    // Whose turn it is: a task reported done waits for him to close it; an open task whose
    // newest comment is not his (nor his agents') waits for an answer.
    const wachtOpJou = (() => {
      if (!open) return '';
      const owner = Number(eigenaar!.id);
      const all = list(open).filter(matches);
      const sub = (title: string, items: Json[], anchor: string) =>
        items.length
          ? html`<h3>${title}</h3>
              <ul class="overzichtsrijen" role="list">
                ${items.map(
                  (t) =>
                    html`<li>
                      ${overzichtslink(
                        `/t/${t.id}#${anchor}`,
                        t.titel,
                        html`${t.toegewezen_aan?.naam ?? tekstVoor('nobody')} ·
                        ${names.get(t.project) ?? t.project} · ${deadline(t)}`,
                      )}
                    </li>`,
                )}
              </ul>`
          : '';
      const klaar = all.filter((t) => t.status === 'klaar_gemeld');
      const uitstel = all.filter((t) => t.uitstel);
      const vragen = all.filter(
        (t) =>
          t.status === 'open' &&
          !t.uitstel &&
          typeof t.laatste_reactie_van === 'string' &&
          makerOf(t.laatste_reactie_van, owner) !== owner,
      );
      if (!klaar.length && !vragen.length && !uitstel.length)
        return html`<span id="wacht-op-jou" hidden></span>`;
      return html`<section class="wacht" aria-labelledby="wacht-op-jou">
        <h2 id="wacht-op-jou">${tekstVoor('waitingOnYou')}</h2>
        ${sub(tekstVoor('reported'), klaar, 'afhandelen-kop')}
        ${sub(tekstVoor('unanswered'), vragen, 'reacties')}
        ${
          uitstel.length
            ? html`<h3>${tekstVoor('extensionRequests')}</h3>
                <ul class="overzichtsrijen" role="list">
                  ${uitstel.map(
                    (t) =>
                      html`<li>
                        ${overzichtslink(
                          `/t/${t.id}#uitstel`,
                          t.titel,
                          htmlVoor(
                            'projectNewDate',
                            names.get(t.project) ?? t.project,
                            day(t.uitstel.deadline),
                          ),
                        )}
                        <div class="uitstel-inhoud">
                          <p>${t.uitstel.tekst}</p>
                          <div class="acties">
                            ${neemUitstelOver(t, true)}
                            <a class="knop knop-stil" href="/t/${t.id}#uitstel-antwoord"
                              >${tekstVoor('reply')}</a
                            >
                          </div>
                        </div>
                      </li>`,
                  )}
                </ul>`
            : ''
        }
      </section>`;
    })();
    const activeSlugs = new Set(active.map((p) => p.slug));
    const activity = list(paginas)
      .filter((b) => activeSlugs.has(b.project) && matches(b))
      .map((b) => {
        const comment = b.laatste_reactie?.tijd >= b.gewijzigd ? b.laatste_reactie : null;
        return { b, comment, time: comment?.tijd ?? b.gewijzigd };
      })
      .sort((a, b) => b.time.localeCompare(a.time) || a.b.id.localeCompare(b.b.id))
      .slice(0, 8);
    const writers = new Map(
      await Promise.all(
        [...new Set(activity.filter((row) => row.b.laatste_reactie).map(({ b }) => b.project))].map(
          async (slug) => {
            const members = await ask(me, 'GET', '/projecten/' + slug + '/leden');
            return [
              slug,
              wie(new Map(list(members).map((person) => [person.id, person.naam]))),
            ] as const;
          },
        ),
      ),
    );
    const archief = list(projecten).filter((p) => p.status === 'gearchiveerd');
    const projects = active.filter((p) => !project || p.slug === project);

    return layout(
      c,
      tekstVoor('dashboard'),
      me,
      html`<div class="overzicht">
        <header class="overzicht-kop">
          <h1>${tekstVoor('dashboard')}</h1>
          ${
            active.length
              ? html`<form class="projectfilter" action="/" method="get">
                  <label for="projectfilter"
                    >${project ? tekstVoor('currentProject', names.get(project)) : tekstVoor('project')}</label
                  >
                  <select id="projectfilter" name="project">
                    <option value="">${tekstVoor('allProjects')}</option>
                    ${active.map((p) => html`<option value="${p.slug}" ${p.slug === project ? 'selected' : ''}>${p.naam}</option>`)}
                  </select>
                  ${alle ? html`<input type="hidden" name="alle" value="1" />` : ''}
                  <button class="knop knop-stil" type="submit">
                    ${tekstVoor('filterProject')}
                  </button>
                </form>`
              : ''
          }
        </header>
        <a class="werk-sprong" href="#mijn-werk">${tekstVoor('workJump')}</a>
        <div class="kolommen startkolommen">
          <section class="activiteit" aria-labelledby="recente-activiteit">
            <h2 id="recente-activiteit">${tekstVoor('activity')}</h2>
            ${
              activity.length
                ? html`<ol class="activiteiten" role="list">
                    ${activity.map(
                      ({ b, comment, time }) =>
                        html`<li>
                          <a
                            class="overzichtslink activiteit-rij"
                            href="/b/${b.id}${comment ? '#' + comment.anker : ''}"
                            aria-labelledby="activiteit-${b.id}"
                          >
                            <div>
                              <p class="activiteit-meta">
                                <span>${names.get(b.project) ?? b.project}</span>
                                ${comment ? reactieMoment(time) : moment(time)}
                              </p>
                              <span class="overzichtstitel" id="activiteit-${b.id}"
                                >${b.titel}</span
                              >
                              <p class="overzicht-meta">
                                ${comment ? tekstVoor('homeComment', writers.get(b.project)!(comment.auteur)) : tekstVoor(b.gewijzigd === b.aangemaakt ? 'homeCreated' : 'homeChanged')}${paginaStatus(b)}
                              </p>
                              ${comment ? html`<blockquote>${leesbareVerwijzingen(comment.tekst, tekstVoor('referenceUnavailable'))}</blockquote>` : ''}
                            </div>
                          </a>
                          ${
                            !comment && b.laatste_reactie
                              ? html`<a
                                  class="overzichtslink laatste-reactie"
                                  href="/b/${b.id}#${b.laatste_reactie.anker}"
                                >
                                  <span
                                    >${tekstVoor('homeComment', writers.get(b.project)!(b.laatste_reactie.auteur))}
                                    · ${reactieMoment(b.laatste_reactie.tijd)}</span
                                  >
                                </a>`
                              : ''
                          }
                        </li>`,
                    )}
                  </ol>`
                : html`<p>${tekstVoor('noActivity')}</p>`
            }
          </section>
          <aside class="werkbalk" id="mijn-werk" tabindex="-1">
            ${wachtOpJou}
            ${
              [...list(prive), ...list(werk)].filter(matches).length
                ? html`<section>
                    <h2>${tekstVoor('privateDrafts')}</h2>
                    <ul class="overzichtsrijen" role="list">
                      ${[...list(prive), ...list(werk).map((b) => ({ ...b, werk: true }))]
                        .filter(matches)
                        .map(
                          (b) =>
                            html`<li>
                              ${overzichtslink(b.werk ? werkVersiePad(b, me.persoon, identiteit) : `/c/${b.id}`, b.titel || tekstVoor('workUntitled'), html`${names.get(b.project) ?? b.project}${b.gedeeld ? html` · ${tekstVoor('published')}` : ''}`)}
                            </li>`,
                        )}
                    </ul>
                  </section>`
                : ''
            }
            <section id="eigen-taken">
              ${group(
                tekstVoor('toDo'),
                mine.filter((t) => t.status === 'open'),
                tekstVoor('noOpenTasks'),
              )}
              ${group(
                tekstVoor('awaitingCompletion'),
                mine.filter((t) => t.status === 'klaar_gemeld'),
              )}
              ${
                alle
                  ? group(
                      tekstVoor('completedOrCancelled'),
                      mine.filter((t) => t.status === 'afgerond' || t.status === 'vervallen'),
                    )
                  : ''
              }
              <p>
                ${
                  alle
                    ? html`<a href="${homeUrl(false)}">${tekstVoor('showOpenOnly')}</a>`
                    : html`<a href="${homeUrl(true)}">${tekstVoor('showClosedToo')}</a>`
                }
              </p>
            </section>
            ${
              projects.length
                ? html`<section class="projecten">
                    <h2>${tekstVoor('homeProjects')}</h2>
                    <ul class="overzichtsrijen" role="list">
                      ${projects.map(
                        (p) => html`<li>${overzichtslink(`/p/${p.slug}`, p.naam)}</li>`,
                      )}
                    </ul>
                  </section>`
                : ''
            }
          </aside>
        </div>
        ${
          archief.length
            ? html`<details class="geschiedenis">
                <summary>${tekstVoor('archivedProjects')}</summary>
                <ul class="overzichtsrijen" role="list">
                  ${archief.map((p) => html`<li>${overzichtslink(`/p/${p.slug}`, p.naam)}</li>`)}
                </ul>
              </details>`
            : ''
        }
      </div>`,
    );
  });

  // ------------------------------------------------------------------- taak

  type Form = {
    reactie?: string;
    concept?: string;
    veld: 'klaar-melden' | 'reacties' | 'afhandelen' | 'uitstel' | 'concept' | 'volgen';
    aanleverlink?: string;
    deadline?: string;
    tekst: string;
    fout: string;
    foutVeld?: string;
    status: number;
    /** A refused comment under a task: who it mentioned, and where in the text (SAM-58). */
    vermeldingen?: number[];
    posities?: MentionPosition[];
  };
  type Mention = ReturnType<typeof searchPassageMentions>[number];

  /**
   * The concepts under this task or page (SAM-53): only the eigenaar gets them from the access
   * layer, so for anyone else `rows` is empty and nothing renders. One form per concept: Plaatsen
   * places the text as it stands in the field, Opslaan keeps it as a concept, Verwijderen drops it.
   */
  const concepten = (
    base: string,
    rows: Json[] | undefined,
    who: (a: string) => string,
    form?: Form,
  ) => {
    if (!rows?.length) return '';
    const inGesprek = rows[0].gesprek;
    return html`<div class="concepten" ${inGesprek ? '' : html`aria-labelledby="concepten-kop"`}>
      ${
        inGesprek
          ? html`<strong>${tekstVoor('privateDraft')}</strong>`
          : html`<h3 id="concepten-kop">${tekstVoor('draftsHeading')}</h3>
              <p class="hint">${tekstVoor('draftsOnlyYou')}</p>`
      }

      <ol class="reacties">
        ${rows.map((k) => {
          const url = `${base}/concepten/${k.id}`;
          const maker = conceptAuteur(k.auteur, who);
          const err = form?.veld === 'concept' && form.concept === String(k.id) ? form : undefined;
          const veld = `concept-tekst-${k.id}`;
          return html`<li id="concept-${k.id}" class="concept" tabindex="-1">
            ${
              inGesprek
                ? ''
                : html`<p class="meta">
                    <strong class="concept-label">${tekstVoor('draftLabel')}</strong> ·
                    ${tekstVoor('draftBy', maker)} · ${moment(k.aangemaakt)}
                  </p>`
            }
            <form class="formulier" method="post" action="${url}/plaatsen">
              <label for="${veld}" class="${inGesprek ? 'sr-inbox' : ''}"
                >${tekstVoor('draftText')}</label
              >
              ${err ? html`<p id="${veld}-fout" class="fout" role="alert">${err.fout}</p>` : ''}
              <textarea
                id="${veld}"
                name="tekst"
                rows="4"
                maxlength="${TEXT_MAX}"
                required
                ${err ? html`aria-invalid="true" aria-describedby="${veld}-fout"` : ''}
              >
${err?.tekst ?? k.tekst}</textarea>
              <div class="knoppen">
                <button class="knop">${tekstVoor('draftPlace')}</button>
                <button class="knop knop-stil" formaction="${url}/opslaan">
                  ${tekstVoor('draftSave')}
                </button>
                <button class="knop knop-stil" formnovalidate formaction="${url}/verwijderen">
                  ${tekstVoor('draftDelete')}
                </button>
              </div>
            </form>
          </li>`;
        })}
      </ol>
    </div>`;
  };

  const reactieKopieerlink = (href: string) =>
    html`<a
      class="reactie-link"
      href="${href}"
      aria-label="${tekstVoor('copyCommentLink')}"
      data-copied-label="${tekstVoor('commentLinkCopied')}"
      ><span aria-live="polite">${tekstVoor('copyCommentLink')}</span></a
    >`;

  /**
   * The comments under a task or page, with the form for a new one. With `namen` (a task,
   * SAM-58, or a page, SAM-66) that form mentions people as in a passage conversation: `@` and a
   * name with the script, the list of names without it. `'na-publiceren'` is a task under a page
   * in concept: nobody can be mentioned yet, and one line says so (SAM-59). A page in concept
   * takes no comments at all, so it never needs that line.
   */
  const thread = (
    base: string,
    rows: Json[],
    me: Person,
    leden: Map<number, string>,
    writable: boolean,
    form?: Form,
    concepts?: Json[],
    namen?: Mention[] | 'na-publiceren',
  ) => {
    const who = wie(leden);
    const error = form?.veld === 'reacties' ? form : undefined;
    const field = (id: string, text: string, err?: Form, mention = false) =>
      html`<label for="${id}"
          >${id === 'reactie-tekst' ? tekstVoor('yourComment') : tekstVoor('commentText')}</label
        >
        ${err ? html`<p id="${id}-fout" class="fout" role="alert">${err.fout} ${err.status === 422 && kopij().taal === 'nl' ? tekstVoor('retryComment') : ''}</p>` : ''}
        <textarea
          id="${id}"
          name="tekst"
          rows="4"
          maxlength="${TEXT_MAX}"
          required
          ${
            mention
              ? html`data-mention-text aria-describedby="reactie-hint${err ? ` ${id}-fout` : ''}"
                ${err ? html`aria-invalid="true"` : ''}`
              : err
                ? html`aria-invalid="true" aria-describedby="${id}-fout"`
                : ''
          }
        >
${text}</textarea>`;
    const nieuw = error && !error.reactie ? error : undefined;
    const vermelden = writable && Array.isArray(namen);
    // The search for names: /t/<id>/vermeldingen; under a page /b/<id>/reacties/vermeldingen,
    // because /b/<id>/vermeldingen is the wider search of passage conversations.
    const zoekUrl = base.startsWith('/b/')
      ? `${base}/reacties/vermeldingen`
      : `${base}/vermeldingen`;
    return html`<section
      aria-labelledby="reacties-kop"
      id="reacties"
      tabindex="-1"
      ${base.startsWith('/t/') ? html`data-leave-warning="${tekstVoor('leaveWithUnsentReply')}"` : ''}
    >
      <h2 id="reacties-kop">${tekstVoor('comments')}</h2>
      ${
        rows.length
          ? html`<ol class="reacties">
              ${rows.map((r) => {
                const url = base + '/reacties/' + r.id;
                const err = error?.reactie === String(r.id) ? error : undefined;
                const editable =
                  writable &&
                  !r.ingetrokken &&
                  r.auteur === me.actor &&
                  clock().getTime() - Date.parse(r.aangemaakt) < BEWERKTERMIJN;
                const anker = `reactie-${r.id}`;
                return html`<li id="${anker}" tabindex="-1">
                  <div class="reactie-kop">
                    <p class="meta">
                      <strong>${reactieAuteur(leden, who, r.auteur)}</strong> ·
                      ${reactieMoment(r.aangemaakt)} ${r.bewerkt ? ` · ${tekstVoor('edited')}` : ''}
                    </p>
                    ${r.ingetrokken ? '' : reactieKopieerlink(reactielinkPad(base, anker))}
                  </div>
                  ${r.ingetrokken ? html`<p>${tekstVoor('withdrawnComment')}</p>` : commentBody(r.tekst, r.vermeldingen)}
                  ${!r.ingetrokken && r.afbeelding ? bijlageLink(`${url}/afbeelding`, r.afbeelding) : ''}
                  ${
                    editable || err
                      ? html`<details class="wijzig" ${err ? 'open' : ''}>
                          <summary>${tekstVoor('editComment')}</summary>
                          <form class="formulier" method="post" action="${url}/bewerken">
                            ${field('reactie-bewerken-' + r.id, err?.tekst ?? r.tekst, err)}
                            ${editable ? html`<div class="knoppen"><button class="knop">${tekstVoor('saveComment')}</button><button class="knop knop-stil" formnovalidate formaction="${url}/intrekken">${tekstVoor('withdrawComment')}</button></div>` : ''}
                          </form>
                        </details>`
                      : ''
                  }
                </li>`;
              })}
            </ol>`
          : html`<p>${tekstVoor('noComments')}</p>`
      }
      ${concepten(base, concepts, who, form)}
      ${
        writable || nieuw
          ? html`<form
              method="post"
              class="formulier"
              action="${base}/reacties"
              enctype="multipart/form-data"
              ${vermelden ? html`data-mention-editor data-mention-url="${zoekUrl}"` : ''}
            >
              ${vermelden ? html`<input type="hidden" name="vermeldingposities" value="${JSON.stringify(nieuw?.posities ?? [])}" />` : ''}
              ${field('reactie-tekst', nieuw ? nieuw.tekst : '', nieuw, vermelden)}
              ${vermelden ? mentionParts('reactie', namen, nieuw?.vermeldingen) : ''}
              <p class="hint">${tekstVoor('commentMarkdown')}</p>
              ${writable ? reactieAfbeeldingVeld(SCREENSHOT_MIB[isSessionOwner(db, me) ? 'eigenaar' : 'deelnemer'], tekstVoor) : ''}
              ${namen === 'na-publiceren' ? html`<p class="hint">${tekstVoor('mentionsAfterPublishing')}</p>` : ''}
              ${writable ? html`<button class="knop" type="submit">${tekstVoor('postComment')}</button>` : ''}
            </form>`
          : html`<p>${tekstVoor('commentsAfterPublishing')}</p>`
      }
    </section>`;
  };
  const projectLink = (slug: string, p: Answer) =>
    p.status === 200 ? html` · <a href="/p/${slug}">${p.body.naam}</a>` : '';
  const neemUitstelOver = (t: Json, overzicht = false) =>
    html`<form method="post" action="/t/${t.id}/uitstel-behandelen">
      <input type="hidden" name="verzoek" value="${t.uitstel.id}" />
      ${overzicht ? html`<input type="hidden" name="overzicht" value="1" />` : ''}
      <button class="knop" type="submit">${tekstVoor('acceptExtension')}</button>
    </form>`;
  const isEigenTaak = (t: Json, me: Person) =>
    eigenTaak({ ...t, toegewezen_aan: t.toegewezen_aan?.id }, me.actor, me.persoon);
  /**
   * Names for the comment field under a task or page (SAM-58, SAM-66), from `api`, its search
   * route. A refused comment keeps the choices that still name someone who sees the target, and
   * the positions in the text that still read as that name. Undefined when the search is refused.
   */
  const reactieNamen = async (
    me: Person,
    api: string,
    form?: Form,
  ): Promise<Mention[] | undefined> => {
    const nieuw = form?.veld === 'reacties' && !form.reactie ? form : undefined;
    const gekozen = [...new Set(nieuw?.vermeldingen)].slice(0, 100);
    const [vermeldbaar, gekozenNamen] = await Promise.all([
      ask(me, 'GET', api),
      gekozen.length
        ? ask(me, 'GET', `${api}?${new URLSearchParams({ ids: gekozen.join(',') })}`)
        : null,
    ]);
    const namen: Mention[] = vermeldbaar.status === 200 ? vermeldbaar.body : [];
    if (nieuw) {
      const geldigeNamen = gekozenNamen?.status === 200 ? (gekozenNamen.body as Mention[]) : [];
      const geldig = new Map<number, string>(geldigeNamen.map(({ id, naam }) => [id, '@' + naam]));
      for (const naam of geldigeNamen)
        if (!namen.some(({ id }) => id === naam.id)) namen.push(naam);
      const inline = new Set((nieuw.posities ?? []).map(({ id }) => id));
      nieuw.posities = (nieuw.posities ?? []).filter(
        ({ id, start, end }) =>
          id === undefined || nieuw.tekst.slice(start, end) === geldig.get(id),
      );
      const inlineGeldig = new Set(nieuw.posities.map(({ id }) => id));
      nieuw.vermeldingen = gekozen.filter(
        (id) => geldig.has(id) && (!inline.has(id) || inlineGeldig.has(id)),
      );
    }
    return vermeldbaar.status === 200 ? namen : undefined;
  };

  /** The task page; with `form`, a form that came back refused, with what was typed. */
  const taskPage = async (c: Context, me: Person, id: string, form?: Form) => {
    const taal = kopij().taal;
    const taak = await ask(me, 'GET', `/taken/${id}?leestaal=${taal}`);
    if (taak.status === 401) return toLogin(c, reactielinkTerug(c, `/t/${id}`));
    if (taak.status !== 200) return notFoundPage(c, me);
    const t = taak.body;
    const vertaling = t.vertaling;
    const vertaald = vertaling?.status === 'klaar';
    const bron = typeof vertaling?.bron === 'string' ? vertaling.bron : '';
    const titel = vertaald ? String(vertaling.titel) : t.titel;
    const beschrijving = vertaald ? String(vertaling.beschrijving) : t.beschrijving;
    const tekstTaal = vertaald ? taal : bron;
    const taalAttribuut = tekstTaal ? html` lang="${tekstTaal}"` : html``;
    const melding = vertaald
      ? 'automaticTranslation'
      : vertaling?.status === 'origineel'
        ? null
        : ['wacht', 'bezig'].includes(String(vertaling?.status))
          ? 'translationPending'
          : 'translationUnavailable';
    const noticeCode = c.req.query('mail');
    const notice =
      noticeCode === 'afgemeld'
        ? tekstVoor('warningUnsubscribed')
        : noticeCode === 'pauze'
          ? tekstVoor('warningPaused')
          : noticeCode === 'pauze_concept'
            ? tekstVoor('warningDraft')
            : undefined;
    const [project, pagina, namen] = await Promise.all([
      ask(me, 'GET', `/projecten/${t.project}`),
      t.pagina_id ? ask(me, 'GET', `/paginas/${t.pagina_id}`) : null,
      reactieNamen(me, `/taken/${id}/vermeldingen`, form),
    ]);
    // Under a page in concept nobody can be mentioned yet; the form says so (SAM-59).
    const vermeldOpties =
      pagina?.status === 200 && pagina.body.status === 'concept'
        ? ('na-publiceren' as const)
        : namen;
    const leden = ledenVan(project);
    const who = wie(leden);
    // Whether to offer the beheerder's actions: a hint from the role, the API decides.
    const beheerder = project.status === 200 && project.body.rol === 'beheerder';
    const personName = (id: unknown) => (id == null ? tekstVoor('nobody') : who(`persoon:${id}`));
    const valueLabel = (key: string, value: unknown): string => {
      if (value == null || value === '') return tekstVoor('none');
      if (key === 'toegewezen_aan') return personName(value);
      if (key === 'deadline') return dayFormat(String(value));
      if (Array.isArray(value)) return value.length ? value.join(', ') : tekstVoor('none');
      return String(value);
    };
    const sentence = (e: Json) => {
      const actor = who(String(e.actor));
      const g = e.gegevens ?? {};
      switch (e.soort) {
        case 'taak.aangemaakt':
          return tekstVoor('logCreated', actor);
        case 'taak.toegewezen':
          return tekstVoor('logReassigned', actor, personName(g.van), personName(g.naar));
        case 'taak.gewijzigd': {
          const what = Object.entries(g).map(([k, v]) =>
            v && typeof v === 'object' && 'van' in v && 'naar' in v
              ? tekstVoor(
                  'logFieldChange',
                  label(FIELDS, k),
                  valueLabel(k, v.van),
                  valueLabel(k, v.naar),
                )
              : label(FIELDS, k),
          );
          return tekstVoor('logChanged', actor, what.join(', ') || tekstVoor('fieldTask'));
        }
        case 'taak.uitstel_gevraagd':
          return tekstVoor('logExtension', actor, dayFormat(g.deadline), g.tekst);
        case 'taak.uitstel_overgenomen':
          return tekstVoor('logExtensionAccepted', actor);
        case 'taak.uitstel_beantwoord':
          return tekstVoor('logExtensionAnswered', actor, g.tekst);
        case 'taak.uitstel_vervallen':
          return tekstVoor('logExtensionExpired');
        case 'taak.reactie':
          return tekstVoor('logCommented', actor);
        case 'taak.bijlage-opgeslagen':
          return tekstVoor('logImageAdded', actor);
        case 'taak.klaar_gemeld':
          return tekstVoor('logReported', actor);
        case 'taak.afgerond':
          return tekstVoor('logCompleted', actor);
        case 'taak.vervallen':
          return tekstVoor('logCancelled', actor) + (g.reden ? `: ${g.reden}` : '');
        case 'taak.heropend':
          return tekstVoor('logReopened', actor);
        default:
          return `${actor}: ${e.soort}`;
      }
    };

    const fout = (veld: Form['veld']) =>
      form?.veld === veld
        ? html`<p class="fout" role="alert" id="${veld}-fout">${form.fout}</p>`
        : '';
    const typed = (veld: Form['veld']) => (form?.veld === veld ? form.tekst : '');
    const invalid = (veld: Form['veld']) =>
      form?.veld === veld ? html` aria-invalid="true" aria-describedby="${veld}-fout"` : '';

    const mine = t.toegewezen_aan?.id === me.persoon;
    const zelf = isEigenTaak(t, me);
    const maker = t.maker === me.actor;
    const isEigenaar = Number(ownerPerson(db)?.id) === me.persoon;
    const canReport = t.status === 'open' && mine && !isEigenaar;
    const magUitstel = !beheerder && mine && !zelf && t.status === 'open' && !t.uitstel;
    const gesloten = t.status === 'afgerond' || t.status === 'vervallen';
    const magAfhandelen = beheerder || (gesloten ? zelf : maker);
    const kanBewerken = !gesloten && (beheerder || maker);
    // Following (SAM-60, volgen.ts): who follows by a reaction, a mention or their own choice
    // can stop, a member who sees the task can start. The assignee and the maker always follow,
    // so they get no button; a project token or the Dash grant gets no `volgen` at all.
    const volgStand = t.volgen as { volgt: boolean; vast: boolean } | undefined;
    const magVolgen = !!volgStand && !volgStand.vast;
    // A refusal for a form this page does not show (a crafted post, or the task changed
    // meanwhile) still says why, at the top.
    const shown = (veld: Form['veld']) =>
      veld === 'reacties' ||
      (veld === 'volgen' && magVolgen) ||
      (veld === 'klaar-melden' && canReport) ||
      (veld === 'afhandelen' && magAfhandelen) ||
      (veld === 'uitstel' && (magUitstel || t.uitstel));
    const loose =
      form && !shown(form.veld) ? html`<p class="fout" role="alert">${form.fout}</p>` : '';

    // The beheerder's actions (SAM-17): one note, and the buttons the status allows. Closing
    // straight from open is allowed (tasks.ts); reopening and letting lapse need the note,
    // which the API (heropenen) and this page (vervallen) ask for.
    const afhandelen = magAfhandelen
      ? html`<section aria-labelledby="afhandelen-kop">
          <h2 id="afhandelen-kop">${tekstVoor('resolveTask')}</h2>
          <form
            method="post"
            action="/t/${t.id}/${gesloten ? 'heropenen' : beheerder ? 'afronden' : 'vervallen'}"
            class="formulier formulier-breed"
          >
            ${fout('afhandelen')}
            <label for="afhandelen-tekst"
              >${gesloten ? tekstVoor('remainingWork') : tekstVoor('note')}</label
            >
            <textarea
              id="afhandelen-tekst"
              name="tekst"
              rows="3"
              maxlength="${TEXT_MAX}"
              aria-describedby="${form?.veld === 'afhandelen' ? 'afhandelen-fout ' : ''}afhandelen-hint"
              ${gesloten || !beheerder ? 'required' : ''}
              ${form?.veld === 'afhandelen' ? html`aria-invalid="true"` : ''}
            >
${typed('afhandelen')}</textarea>
            <p class="hint" id="afhandelen-hint">
              ${
                gesloten
                  ? tekstVoor('reopenHint', t.toegewezen_aan?.naam ?? tekstVoor('nextAssignee'))
                  : beheerder
                    ? tekstVoor('resolveHint')
                    : tekstVoor('cancelHint')
              }
            </p>
            <div class="knoppen">
              ${
                gesloten
                  ? html`<button type="submit" class="knop">${tekstVoor('reopen')}</button>`
                  : html`${beheerder ? html`<button type="submit" class="knop">${tekstVoor('complete')}</button>` : ''}
                      ${
                        t.status === 'klaar_gemeld' && (beheerder || zelf)
                          ? html`<button
                              type="submit"
                              class="knop knop-stil"
                              formaction="/t/${t.id}/heropenen"
                            >
                              ${tekstVoor('reopen')}
                            </button>`
                          : ''
                      }
                      <button
                        type="submit"
                        class="knop knop-stil"
                        formaction="/t/${t.id}/vervallen"
                      >
                        ${tekstVoor('dropTask')}
                      </button>`
              }
            </div>
          </form>
        </section>`
      : '';
    const volgen = magVolgen
      ? html`<form
          method="post"
          action="/t/${t.id}/volgen"
          class="volgen"
          id="volgen"
          tabindex="-1"
        >
          ${fout('volgen')}
          <input type="hidden" name="volgen" value="${volgStand!.volgt ? 'uit' : 'aan'}" />
          <p>${tekstVoor(volgStand!.volgt ? 'followingTask' : 'notFollowingTask')}</p>
          <button type="submit" class="knop knop-stil">
            ${tekstVoor(volgStand!.volgt ? 'unfollowTask' : 'followTask')}
          </button>
        </form>`
      : '';
    const linkFout = form?.veld === 'klaar-melden' && form.foutVeld === 'aanleverlink';
    const stand =
      t.status === 'open'
        ? canReport
          ? html`<section aria-labelledby="klaar-kop">
              <h2 id="klaar-kop">${tekstVoor('reportDone')}</h2>
              <form method="post" action="/t/${t.id}/klaar-melden" class="formulier">
                ${fout('klaar-melden')}
                <label for="klaar-tekst"
                  >${tekstVoor('note')} <span class="hint">${tekstVoor('optional')}</span></label
                >
                <textarea
                  id="klaar-tekst"
                  name="tekst"
                  rows="3"
                  maxlength="${TEXT_MAX}"
                  ${linkFout ? '' : invalid('klaar-melden')}
                >
${typed('klaar-melden')}</textarea>
                <label for="aanleverlink"
                  >${tekstVoor('workLink')}
                  <span class="hint">${tekstVoor('optional')}</span></label
                >
                <input
                  id="aanleverlink"
                  name="aanleverlink"
                  type="url"
                  maxlength="2048"
                  value="${form?.aanleverlink ?? ''}"
                  ${linkFout ? invalid('klaar-melden') : ''}
                />
                <button type="submit" class="knop">
                  ${!beheerder && zelf ? tekstVoor('complete') : tekstVoor('reportDone')}
                </button>
              </form>
            </section>`
          : ''
        : html`<p class="stand">
            ${
              t.status === 'klaar_gemeld'
                ? html`${htmlVoor('reportedAt', moment(t.klaar_gemeld_op))}`
                : html`${htmlVoor('statusAt', label(STATUS, t.status), moment(t.gesloten_op))}`
            }
          </p>`;

    const uitstel = t.uitstel
      ? html`<section id="uitstel" aria-labelledby="uitstel-kop">
          <h2 id="uitstel-kop">${tekstVoor('extensionRequest')}</h2>
          <p>${htmlVoor('extensionPending', day(t.uitstel.deadline))}</p>
          <p>${t.uitstel.tekst}</p>
          ${fout('uitstel')}
          ${
            isEigenaar
              ? html`${neemUitstelOver(t)}
                  <form
                    method="post"
                    action="/t/${t.id}/uitstel-behandelen"
                    class="formulier taakformulier"
                  >
                    <input type="hidden" name="verzoek" value="${t.uitstel.id}" />
                    <label for="uitstel-antwoord">${tekstVoor('replyKeepDeadline')}</label>
                    <textarea
                      name="antwoord"
                      id="uitstel-antwoord"
                      rows="3"
                      maxlength="${TEXT_MAX}"
                      required
                    >
${typed('uitstel')}</textarea>
                    <button type="submit" class="knop knop-stil">${tekstVoor('postReply')}</button>
                  </form>`
              : ''
          }
        </section>`
      : magUitstel
        ? html`<section id="uitstel" aria-labelledby="uitstel-kop">
            <h2 id="uitstel-kop">${tekstVoor('requestExtension')}</h2>
            <form method="post" action="/t/${t.id}/uitstel" class="formulier taakformulier">
              ${fout('uitstel')}
              <label for="uitstel-datum">${tekstVoor('newDeadline')}</label>
              <input
                type="date"
                name="deadline"
                id="uitstel-datum"
                ${t.deadline ? html`min="${addDays(t.deadline, 1)}"` : ''}
                value="${form?.deadline ?? ''}"
                required
              />
              <label for="uitstel-tekst">${tekstVoor('whyExtension')}</label>
              <textarea name="tekst" id="uitstel-tekst" rows="3" maxlength="${TEXT_MAX}" required>
${typed('uitstel')}</textarea>
              <button type="submit" class="knop">${tekstVoor('requestExtension')}</button>
            </form>
          </section>`
        : '';

    return layout(
      c,
      titel,
      me,
      html`<p class="meta">
          <a href="/">${tekstVoor('dashboard')}</a> ${projectLink(t.project, project)}
        </p>
        ${melding ? html`<p class="meta">${tekstVoor(melding)}</p>` : ''}
        <h1${taalAttribuut}>${titel}</h1>
        ${notice ? html`<p class="stand" role="status">${notice}</p>` : ''} ${loose}
        ${kanBewerken ? html`<p><a class="knop knop-stil" href="/t/${t.id}/bewerken">${tekstVoor('editTask')}</a></p>` : ''}
        <dl class="gegevens">
          <div>
            <dt>${tekstVoor('status')}</dt>
            <dd>${label(STATUS, t.status)}</dd>
          </div>
          <div>
            <dt>${tekstVoor('forPerson')}</dt>
            <dd>${t.toegewezen_aan ? persoonMetAvatar(t.toegewezen_aan.id, t.toegewezen_aan.naam) : tekstVoor('unassignedValue')}</dd>
          </div>
          <div>
            <dt>${tekstVoor('deadline')}</dt>
            <dd>${t.deadline ? deadline(t, false) : tekstVoor('none')}</dd>
          </div>
          <div>
            <dt>${tekstVoor('project')}</dt>
            <dd>${project.status === 200 ? project.body.naam : t.project}</dd>
          </div>
          ${
            pagina?.status === 200
              ? html`<div>
                  <dt>${soortLabel(pagina.body.soort)}</dt>
                  <dd><a href="/b/${pagina.body.id}">${pagina.body.titel}</a></dd>
                </div>`
              : ''
          }
        </dl>
        ${beschrijving ? html`<div class="md" ${taalAttribuut}>${renderMarkdown(beschrijving, tekstVoor('opensInNewTab'), tekstVoor('referenceUnavailable'))}</div>` : ''}
        ${
          vertaald
            ? html`<details>
                <summary>${tekstVoor('showOriginal')}</summary>
                <div lang="${bron}">
                  <h2>${t.titel}</h2>
                  ${t.beschrijving ? html`<div class="md">${renderMarkdown(t.beschrijving, tekstVoor('opensInNewTab'), tekstVoor('referenceUnavailable'))}</div>` : ''}
                </div>
              </details>`
            : ''
        }
        ${
          t.links.length
            ? html`<h2>${tekstVoor('links')}</h2>
                <ul>
                  ${t.links.map((link: string) => {
                    const academy = academyLinkLabel(link, tekstVoor('opensInNewTab'));
                    return html`<li>
                      <a
                        href="${link}"
                        rel="noopener noreferrer nofollow"
                        ${academy ? html`target="_blank"` : ''}
                        >${academy}${link}</a
                      >
                    </li>`;
                  })}
                </ul>`
            : ''
        }
        ${stand}
        ${
          t.aanleverlink
            ? html`<p>
                <a href="${t.aanleverlink}" rel="noopener noreferrer nofollow"
                  >${tekstVoor('submittedWork')}</a
                >
              </p>`
            : ''
        }
        ${bijlagenSectie('/t/' + id, t.bijlagen ?? [], false, t.screenshot_upload, tekstVoor)}
        ${afhandelen} ${uitstel} ${volgen}
        ${thread('/t/' + id, t.reacties, me, leden, true, form, t.concepten, vermeldOpties)}
        <details class="geschiedenis">
          <summary>${tekstVoor('history')}</summary>
          <ol>
            ${t.log.map((e: Json) => html`<li>${moment(e.tijd)}: ${sentence(e)}${e.oorsprong === 'dash' ? ` ${tekstVoor('viaDash')}` : ''}</li>`)}
          </ol>
        </details>`,
      form?.status ?? 200,
      Array.isArray(vermeldOpties),
    );
  };

  page('GET', '/t/:id', async (c) => {
    const id = c.req.param('id') ?? '';
    const me = huidigePersoon();
    if (!me) return gedeeldeLink(c, ID.test(id) ? reactielinkTerug(c, `/t/${id}`) : '/');
    if (!ID.test(id)) return notFoundPage(c, me);
    return taskPage(c, me, id);
  });

  /** A task form posts to the route of the same name under /v1; its refusal shows at `veld`. */
  const TAAK_FORMULIEREN = {
    'klaar-melden': 'klaar-melden',

    afronden: 'afhandelen',
    vervallen: 'afhandelen',
    heropenen: 'afhandelen',
  } as const satisfies Record<string, Form['veld']>;

  for (const [pad, veld] of Object.entries(TAAK_FORMULIEREN))
    page('POST', `/t/:id/${pad}`, async (c) => {
      const id = c.req.param('id') ?? '';
      const me = huidigePersoon();
      if (!me) return loggedOut(c, ID.test(id) ? `/t/${id}` : '/');
      if (!sameOrigin(c)) return crossSite(c, me);
      if (!ID.test(id)) return notFoundPage(c, me);
      const form = await c.req.parseBody();
      const tekst = typeof form.tekst === 'string' ? form.tekst : '';
      // Letting a task lapse says why: the person who had it reads it. The API leaves the
      // note optional (an agent may close in bulk); this page asks for it.
      if (pad === 'vervallen' && !tekst.trim())
        return taskPage(c, me, id, {
          veld,
          tekst,
          fout: tekstVoor('cancelReasonRequired'),
          status: 422,
        });
      const aanleverlink =
        pad === 'klaar-melden' && typeof form.aanleverlink === 'string'
          ? form.aanleverlink.trim() || undefined
          : undefined;
      const res = await ask(me, 'POST', `/taken/${id}/${pad}`, { tekst, aanleverlink });
      if (res.status < 300) return c.redirect(`/t/${id}`, 303);
      if (res.status === 401) return loggedOut(c, `/t/${id}`);
      if (res.status === 404) return notFoundPage(c, me);
      return taskPage(c, me, id, {
        veld,
        tekst,
        aanleverlink,
        fout: antwoordFout(res),
        foutVeld: res.veld,
        status: res.status,
      });
    });

  // Following a task or not (SAM-60): the API route, as the person; back to the button.
  page('POST', '/t/:id/volgen', async (c) => {
    const id = c.req.param('id') ?? '';
    const me = huidigePersoon();
    if (!me) return loggedOut(c, ID.test(id) ? `/t/${id}` : '/');
    if (!sameOrigin(c)) return crossSite(c, me);
    if (!ID.test(id)) return notFoundPage(c, me);
    const keuze = (await c.req.parseBody()).volgen;
    const volgen = keuze === 'aan' ? true : keuze === 'uit' ? false : undefined;
    const res = await ask(me, 'POST', `/taken/${id}/volgen`, { volgen });
    if (res.status < 300) return c.redirect(`/t/${id}#volgen`, 303);
    if (res.status === 401) return loggedOut(c, `/t/${id}`);
    if (res.status === 404) return notFoundPage(c, me);
    return taskPage(c, me, id, {
      veld: 'volgen',
      tekst: '',
      fout: antwoordFout(res),
      status: res.status,
    });
  });

  // ----------------------------------------------------------------- pagina

  /**
   * How this person reads the blocks of a page of this project, through the access layer.
   * The project's tasks are asked once, and only if a block wants one: a task of another
   * project is never in that answer, and for a deelnemer neither is one under a concept, so
   * all three come out as "unknown" alike.
   */
  const lezerVoor = (
    me: Person,
    project: string,
    takenVanPagina: TaakView[],
    bijlagen?: Lezer['bijlagen'],
  ): Lezer => {
    let projectTaken: Promise<Map<string, TaakView>> | undefined;
    return {
      taak: async (taakId) => {
        projectTaken ??= ask(me, 'GET', `/taken?project=${project}&alle=1`).then(
          (a) => new Map(a.status === 200 ? a.body.map((t: TaakView) => [t.id, t]) : []),
        );
        const t = (await projectTaken).get(taakId);
        return t && t.project === project ? t : null;
      },
      bijlagen,
      takenVanPagina,
      getoondeTaken: new Set(),
      toon: { status: (s) => label(STATUS, s), deadline: (t) => deadline(t), kopij: kopij() },
    };
  };

  /** A page's text and its "klaar als", rendered for this reader. */
  const renderTekst = async (
    tekst: string,
    klaarAls: string | undefined,
    lezer: Lezer,
    zijkolom?: () => Html,
  ) => {
    const explicietInKlaarAls = klaarAls
      ? samenBlokken(klaarAls).some(
          ({ naam, inhoud }) => naam === 'inhoudsopgave' && !inhoud.trim(),
        )
      : false;
    return [
      tekst ? await renderPage(tekst, lezer, { automatisch: !explicietInKlaarAls, zijkolom }) : '',
      klaarAls ? await renderPage(klaarAls, lezer, { veld: 'klaar-als', automatisch: false }) : '',
    ];
  };

  const { tekstEnKlaarAls, voorbeeldSectie } = paginaTekst(tekstVoor);

  page('GET', '/p/:slug', async (c) => {
    const slug = c.req.param('slug') ?? '';
    const me = huidigePersoon();
    if (!me) return gedeeldeLink(c, SLUG.test(slug) ? `/p/${slug}` : '/');
    if (!SLUG.test(slug)) return notFoundPage(c, me);
    const project = await ask(me, 'GET', `/projecten/${slug}`);
    if (project.status === 401) return toLogin(c, `/p/${slug}`);
    if (project.status !== 200) return notFoundPage(c, me);
    const [paginas, taken, prive, werk] = await Promise.all([
      ask(me, 'GET', `/paginas?project=${slug}`),
      ask(me, 'GET', `/taken?project=${slug}`),
      ask(me, 'GET', `/persoonlijke-concepten?project=${slug}`),
      ask(me, 'GET', `/werkversies?project=${slug}`),
    ]);
    const items: Json[] = paginas.status === 200 ? paginas.body : [];
    const p = project.body;
    const open: Json[] = taken.status === 200 ? taken.body : [];
    const isLate = (t: Json) => t.status === 'open' && !!t.deadline && t.deadline < today();
    // Open tasks per person (SAM-17), by name, "nog niemand" last; in a group the API's
    // order: nearest deadline first.
    const perPersoon = [
      ...open
        .reduce((m, t) => {
          const key = t.toegewezen_aan ? Number(t.toegewezen_aan.id) : null;
          const g = m.get(key) ?? { naam: t.toegewezen_aan?.naam ?? null, taken: [] as Json[] };
          g.taken.push(t);
          return m.set(key, g);
        }, new Map<number | null, { naam: string | null; taken: Json[] }>())
        .values(),
    ].sort((a, b) =>
      a.naam === null ? 1 : b.naam === null ? -1 : a.naam.localeCompare(b.naam, kopij().tag),
    );
    const telling = (ts: Json[]) => {
      const laat = ts.filter(isLate).length;
      const open = tekstVoor('openCount', ts.length);
      return laat ? tekstVoor('openAndLate', open, laat) : open;
    };
    // The known kinds in their fixed order, then any kind the list does not know yet.
    const soorten = [...new Set([...PAGINA_SOORTEN, ...items.map((b) => String(b.soort))])];
    const groups = soorten
      .map((soort) => ({ soort, items: items.filter((b) => b.soort === soort) }))
      .filter((g) => g.items.length);

    return layout(
      c,
      p.naam,
      me,
      html`<p class="meta"><a href="/">${tekstVoor('dashboard')}</a></p>
        <h1>${p.naam}</h1>
        ${p.status === 'gearchiveerd' ? html`<p class="meta">${tekstVoor('archivedProject')}</p>` : ''}
        <nav aria-label="${tekstVoor('inProject')}" class="acties">
          <a class="knop knop-stil" href="#paginas">${tekstVoor('pages')}</a
          ><a class="knop knop-stil" href="#open-kop">${tekstVoor('tasks')}</a>
          <a class="knop knop-stil" href="/p/${slug}/verzoeken">${tekstVoor('requests')}</a>
        </nav>
        ${
          isSessionOwner(db, me)
            ? html`<details class="geschiedenis">
                <summary>${tekstVoor('manageProject')}</summary>
                ${p.status === 'actief' ? html`<p>${tekstVoor('archiveProjectDetail')}</p>` : ''}
                <form method="post" action="/p/${slug}/status">
                  <button
                    type="submit"
                    class="knop knop-stil"
                    name="status"
                    value="${p.status === 'actief' ? 'gearchiveerd' : 'actief'}"
                  >
                    ${tekstVoor(p.status === 'actief' ? 'archiveProject' : 'reactivateProject')}
                  </button>
                </form>
              </details>`
            : ''
        }
        <div class="kolommen projectkolommen">
          <section aria-labelledby="open-kop">
            <h2 id="open-kop">${tekstVoor('openTasks')}</h2>
            ${p.status === 'actief' ? html`<p><a class="knop" href="/p/${slug}/taak">${tekstVoor('newTask')}</a></p>` : ''}
            ${
              perPersoon.length
                ? perPersoon.map(
                    (g) =>
                      html`<h3>${g.naam ?? tekstVoor('unassigned')}</h3>
                        <p class="meta">${telling(g.taken)}</p>
                        <ul class="overzichtsrijen" role="list">
                          ${g.taken.map(
                            (t: Json) =>
                              html`<li>
                                ${overzichtslink(
                                  `/t/${t.id}`,
                                  t.titel,
                                  html`${t.status === 'open' ? '' : html`${label(STATUS, t.status)} · `}${deadline(t)}`,
                                )}
                              </li>`,
                          )}
                        </ul>`,
                  )
                : html`<p>${tekstVoor('noOpenInProject')}</p>`
            }
          </section>
          <section aria-labelledby="paginas">
            <h2 id="paginas">${tekstVoor('pages')}</h2>
            <p><a class="knop" href="/p/${slug}/nieuw">${tekstVoor('newPage')}</a></p>
            ${
              (prive.status === 200 && prive.body.length) ||
              (werk.status === 200 && werk.body.length)
                ? html`<h3>${tekstVoor('privateDrafts')}</h3>
                    <ul class="overzichtsrijen" role="list">
                      ${prive.status === 200 ? prive.body.map((b: Json) => html`<li>${overzichtslink(`/c/${b.id}`, b.titel || tekstVoor('workUntitled'))}</li>`) : ''}
                      ${werk.status === 200 ? werk.body.map((b: Json) => html`<li>${overzichtslink(werkVersiePad(b, me.persoon, identiteit), b.titel || tekstVoor('workUntitled'))}</li>`) : ''}
                    </ul>`
                : ''
            }
            ${
              groups.length
                ? groups.map(
                    (g) =>
                      html`<h3>
                          ${Object.hasOwn(SOORTEN_MEERVOUD, g.soort) ? label(SOORTEN_MEERVOUD, g.soort) : tekstVoor('otherPages')}
                        </h3>
                        <ul class="overzichtsrijen" role="list">
                          ${g.items.map(
                            (b) =>
                              html`<li>
                                ${overzichtslink(
                                  `/b/${b.id}`,
                                  b.titel,
                                  htmlVoor(
                                    'pageUpdatedWithTag',
                                    tekstVoor(
                                      b.aantal_reacties === 1
                                        ? 'commentCountOne'
                                        : 'commentCountMany',
                                      b.aantal_reacties,
                                    ),
                                    moment(String(b.gewijzigd)),
                                    paginaStatus(b),
                                  ),
                                )}
                              </li>`,
                          )}
                        </ul>`,
                  )
                : html`<p>${tekstVoor('noPagesInProject')}</p>`
            }
          </section>
        </div>`,
    );
  });

  page('GET', '/b/:id', async (c) => {
    const id = c.req.param('id') ?? '';
    const me = huidigePersoon();
    if (!me) return gedeeldeLink(c, ID.test(id) ? reactielinkTerug(c, `/b/${id}`) : '/');
    if (!ID.test(id)) return notFoundPage(c, me);
    return readPage(c, me, id);
  });
  type Passage = ReturnType<typeof listPassages>[number];
  type PassageForm = {
    status: number;
    fout: string;
    gesprek?: string;
    tekst: string;
    citaat: string;
    voor?: string;
    na?: string;
    statusOnly: boolean;
    zoekterm: string;
    vermeldingen: number[];
    posities: MentionPosition[];
  };
  function commentBody(text: string, mentions: Mention[] = []) {
    const fallback = mentions.filter(({ naam }) => !text.includes(personMention(naam)));
    return html`<div class="md">
        ${renderMarkdown(text, undefined, tekstVoor('referenceUnavailable'))}
      </div>
      ${
        fallback.length
          ? html`<p class="comment-mentions" aria-label="${tekstVoor('passageMentions')}">
              ${fallback.map(({ naam }) => html`<strong data-legacy-mention>@${naam}</strong>`)}
            </p>`
          : ''
      }`;
  }

  const passageStatus = {
    open: 'passageOpen',
    opgelost: 'passageResolved',
    gearchiveerd: 'passageArchived',
  } as const;

  /**
   * What makes a comment field a mention editor (SAM-38, SAM-58), after its textarea with
   * `data-mention-text`: the suggestions the script fills, the names chosen so far, and without
   * the script a list to choose from. `id` prefixes the ids; `gekozen` are chosen already.
   */
  const mentionParts = (id: string, namen: Mention[], gekozen: number[] = []) => {
    const opties = new Map(namen.map((naam) => [naam.id, naam]));
    return html`<div
        hidden
        popover="manual"
        role="listbox"
        id="${id}-suggesties"
        data-mention-suggestions
        data-people-label="${tekstVoor('mentionPeople')}"
        data-links-label="${tekstVoor('mentionLinks')}"
        data-task-label="${tekstVoor('mentionTask')}"
        data-page-label="${tekstVoor('page')}"
        aria-label="${tekstVoor('passageMentions')}"
      ></div>
      <span class="sr-inbox" role="status" data-mention-status></span>
      <span id="${id}-hint" class="hint" data-mention-hint hidden
        >${tekstVoor('passageMentionHint')}</span
      >
      <div data-mention-selected>
        ${gekozen.map((id) => {
          const naam = opties.get(id);
          return naam
            ? html`<label class="passage-mention">
                <input type="checkbox" name="vermeldingen" value="${id}" checked />
                @${naam.naam}
              </label>`
            : '';
        })}
      </div>
      ${
        namen.length
          ? html`<noscript>
              <label for="${id}-vermeldingen">${tekstVoor('passageMentions')}</label>
              <select id="${id}-vermeldingen" name="vermeldingen" multiple>
                ${namen
                  .filter((naam) => !gekozen.includes(naam.id))
                  .map((naam) => html`<option value="${naam.id}">${naam.naam}</option>`)}
              </select>
            </noscript>`
          : ''
      }`;
  };

  const passageEditor = (
    base: string,
    id: string,
    namen: Mention[],
    zoekterm: string,
    form?: PassageForm,
    versie?: string,
  ) => {
    return html`<form class="formulier" method="post" action="${base}" data-mention-editor>
      ${form ? html`<input type="hidden" name="vermeldingposities" value="${JSON.stringify(form.posities)}" />` : ''}
      ${zoekterm ? html`<input type="hidden" name="vermeldzoekterm" value="${zoekterm}" />` : ''}
      ${form ? html`<p id="${id}-fout" class="fout" role="alert">${form.fout}</p>` : ''}
      ${
        versie === undefined
          ? ''
          : html`<input type="hidden" name="versie" value="${versie}" />
              <input
                type="hidden"
                name="voor"
                value="${form?.status === 409 ? '' : (form?.voor ?? '')}"
              />
              <input
                type="hidden"
                name="na"
                value="${form?.status === 409 ? '' : (form?.na ?? '')}"
              />
              ${
                form?.status === 409
                  ? html`<p class="meta">${htmlVoor('passageVersion', moment(versie))}</p>
                      <blockquote class="passage-citaat">${form.citaat}</blockquote>`
                  : ''
              }
              <label for="passage-citaat">${tekstVoor('passageQuote')}</label>
              <textarea id="passage-citaat" name="citaat" rows="2" required>
${form?.status === 409 ? '' : (form?.citaat ?? '')}</textarea>
              <blockquote class="passage-citaat-weergave" hidden></blockquote>`
      }
      <div class="formulier" data-passage-message>
        <label for="${id}-tekst">${tekstVoor('yourComment')}</label>
        <textarea
          id="${id}-tekst"
          name="tekst"
          rows="4"
          maxlength="${TEXT_MAX}"
          required
          data-mention-text
          aria-describedby="${id}-hint${form ? ` ${id}-fout` : ''}"
          ${form && form.status !== 409 ? html`autofocus` : ''}
        >
${form?.tekst ?? ''}</textarea>
        ${mentionParts(id, namen, form?.vermeldingen)}
        <button class="knop">
          ${tekstVoor(versie === undefined ? 'postComment' : 'passageStart')}
        </button>
      </div>
    </form>`;
  };

  type Fragmenten = Map<number, ReturnType<typeof citaatFragmenten>[number]>;
  const passageSection = (
    id: string,
    versie: string,
    rows: Passage[],
    namen: Mention[],
    me: Person,
    leden: Map<number, string>,
    beheerder: boolean,
    writable: boolean,
    zoekterm: string,
    archiefOpen: boolean,
    gedeeldeReactie: string | undefined,
    versies: Map<number, number>,
    fragmenten: Fragmenten,
    bericht: { gesprek?: string; actie?: string },
    conceptRows: Json[] = [],
    conceptForm?: Form,
    form?: PassageForm,
  ) => {
    const base = `/b/${id}/passages`;
    const who = wie(leden);
    const perGesprek = (row: Passage) => conceptRows.filter((k) => k.gesprek === row.id);
    const waarschuwing = (row: Passage) =>
      html`<span class="hint" data-passage-warning ${row.positie ? 'hidden' : ''}
        >${tekstVoor(row.aantal === 0 ? 'passageMissing' : 'passageUncertain')}</span
      >`;
    const gesprek = (row: Passage) => {
      const origineel = versies.get(row.id);
      const plaatsen = fragmenten.get(row.id);
      const melding =
        String(row.id) === bericht.gesprek && bericht.actie
          ? bericht.actie === 'opslaan'
            ? tekstVoor('draftSaved')
            : bericht.actie === 'plaatsen'
              ? tekstVoor('draftPosted')
              : bericht.actie === 'verwijderen'
                ? tekstVoor('draftDeleted')
                : ''
          : '';
      const drafts = perGesprek(row);
      const draftError =
        conceptForm?.veld === 'concept' && drafts.some((k) => String(k.id) === conceptForm.concept);
      const rowUrl = `${base}/${row.id}`;
      const fout = form?.gesprek === String(row.id) ? form : undefined;
      const geweigerdAntwoordOmTeKopieren =
        fout?.status === 409 && !fout.statusOnly && row.status === 'gearchiveerd'
          ? fout.tekst
          : undefined;
      const acties: (keyof typeof passageStatus)[] =
        row.status === 'open'
          ? ['opgelost', 'gearchiveerd']
          : row.status === 'opgelost'
            ? ['open', 'gearchiveerd']
            : ['open'];
      return html`<section
        id="passage-${row.id}"
        class="passage"
        aria-labelledby="passage-${row.id}-kop"
        tabindex="-1"
        data-passage-panel
        data-version="${row.versie}"
        data-state="${row.status}"
        data-position="${row.positie ?? ''}"
        data-count="${row.aantal}"
        data-before="${row.voor ?? ''}"
        data-after="${row.na ?? ''}"
        ${fout || draftError ? 'data-passage-error' : ''}
      >
        <h3 id="passage-${row.id}-kop" tabindex="-1">${tekstVoor(passageStatus[row.status])}</h3>
        <p data-passage-heading></p>
        <blockquote>${row.citaat}</blockquote>
        ${waarschuwing(row)}
        ${
          plaatsen?.length
            ? html`<details class="passage-bron">
                <summary>${tekstVoor('passageOriginalContext')}</summary>
                ${plaatsen.map(({ voor, na }) => html`<p>${voor} <mark>${preview(row.citaat)}</mark> ${na}</p>`)}
              </details>`
            : ''
        }
        <p class="meta">${htmlVoor('passageVersion', moment(row.versie))}</p>
        ${row.versie !== versie ? html`<p class="meta">${tekstVoor('passageEarlierVersion')} ${origineel ? html`<a href="/b/${id}/versies/${origineel}">${tekstVoor('originalVersion')}</a>` : ''}</p>` : ''}
        <ol class="reacties">
          ${row.reacties.map((reactie) => {
            const anker = `passagereactie-${reactie.id}`;
            return html`<li id="${anker}" tabindex="-1">
              <div class="reactie-kop">
                <p class="meta passage-reactie-meta">
                  <strong>${reactieAuteur(leden, who, reactie.auteur)}</strong>
                  ${reactieMoment(reactie.aangemaakt)}
                </p>
                ${reactieKopieerlink(reactielinkPad(`/b/${id}`, anker, row.status === 'gearchiveerd'))}
              </div>
              ${commentBody(reactie.tekst, reactie.vermeldingen)}
            </li>`;
          })}
        </ol>
        ${melding ? html`<p class="passage-feedback" role="status">${melding}</p>` : ''}
        ${concepten('/b/' + id, drafts, who, conceptForm)}
        ${row.status !== 'gearchiveerd' && writable ? passageEditor(`${rowUrl}/reacties`, `passage-${row.id}-reactie`, namen, zoekterm, fout?.statusOnly ? undefined : fout) : ''}
        ${fout && (fout.statusOnly || !writable || row.status === 'gearchiveerd') ? html`<p class="fout" role="alert">${geweigerdAntwoordOmTeKopieren !== undefined ? tekstVoor('passageReplyArchived') : fout.fout}</p>` : ''}
        ${
          geweigerdAntwoordOmTeKopieren !== undefined
            ? html`<div class="formulier">
                <label for="passage-${row.id}-concept">${tekstVoor('yourComment')}</label>
                <textarea id="passage-${row.id}-concept" rows="4" readonly>
${geweigerdAntwoordOmTeKopieren}</textarea>
              </div>`
            : ''
        }
        ${
          writable && (beheerder || row.auteur === me.actor)
            ? html`<form class="knoppen" method="post" action="${rowUrl}/status">
                ${acties.map(
                  (status) =>
                    html`<button class="knop knop-stil" name="status" value="${status}">
                      ${tekstVoor(status === 'open' ? 'passageReopen' : status === 'opgelost' ? 'passageResolve' : 'passageArchive')}
                    </button>`,
                )}
              </form>`
            : ''
        }
      </section>`;
    };
    const archief = rows.filter((row) => row.status === 'gearchiveerd');
    const toonArchief =
      archiefOpen ||
      archief.some(
        (row) =>
          String(row.id) === form?.gesprek ||
          (gedeeldeReactie &&
            row.reacties.some(({ id }) => `passagereactie-${id}` === gedeeldeReactie)),
      );
    const actueleGesprekken = rows.filter((row) => row.status !== 'gearchiveerd');
    const preview = (text: string) =>
      text.length > 120 ? text.slice(0, 120).trimEnd() + '…' : text;
    const links = (gesprekken: Passage[]) =>
      gesprekken.length
        ? html`<ul class="lijst" data-passage-links>
            ${gesprekken.map(
              (row) =>
                html`<li>
                  <a
                    href="${row.status === 'gearchiveerd' ? `/b/${id}?archief=1` : ''}#passage-${row.id}"
                  >
                    <span data-passage-heading></span>
                    <span class="passage-fragment">“${preview(row.citaat)}”</span>
                    ${waarschuwing(row)}
                    <span class="passage-vraag"
                      >${who(row.auteur)} ·
                      ${markdownTekst(row.reacties[0]?.tekst ?? '', tekstVoor('referenceUnavailable')) || row.reacties[0]?.tekst}</span
                    >
                    ${perGesprek(row).map((k) => html`<span data-concept-preview="${k.id}"><strong>${tekstVoor('draftLabel')}</strong> · <span data-preview-text>${preview(k.tekst)}</span></span>`)}
                    <span class="meta"
                      >${tekstVoor(passageStatus[row.status])} · ${moment(row.aangemaakt)}</span
                    >
                  </a>
                </li>`,
            )}
          </ul>`
        : '';
    return html`<section
      id="passages"
      aria-labelledby="passages-kop"
      tabindex="-1"
      data-mention-url="/b/${id}/vermeldingen"
      data-project-leden="${[...leden.keys()].join(',')}"
      data-version="${versie}"
      data-close-label="${tekstVoor('passageClose')}"
      data-lookup-label="${tekstVoor('passageLookup')}"
      data-link-label="${tekstVoor('passageDiscussions')}"
      data-draft-error="${tekstVoor('draftCheck')}"
      data-choices-label="${tekstVoor('passageChoose')}"
    >
      <h2 id="passages-kop">${tekstVoor('passageDiscussions')}</h2>
      ${
        writable
          ? html`<section
              id="passage-aanmaken"
              class="passage"
              aria-labelledby="passage-aanmaken-kop"
              data-passage-panel
              ${form && !form.gesprek ? 'data-passage-error' : ''}
            >
              <h3 id="passage-aanmaken-kop" tabindex="-1">${tekstVoor('passageStart')}</h3>
              <p data-passage-instruction>${tekstVoor('passageCopyHint')}</p>
              <noscript>
                <form method="get" action="/b/${id}#passages" class="formulier">
                  <label for="vermeldzoekterm">${tekstVoor('passageMentionSearch')}</label>
                  <input
                    id="vermeldzoekterm"
                    type="text"
                    name="vermeldzoekterm"
                    maxlength="100"
                    value="${zoekterm}"
                  />
                  <p class="hint">${tekstVoor('passageSearchBeforeWriting')}</p>
                  <button type="submit" class="knop knop-stil">
                    ${tekstVoor('passageSearch')}
                  </button>
                  ${zoekterm && !namen.length ? html`<p class="hint">${tekstVoor('passageNoNames')}</p>` : ''}
                </form>
              </noscript>
              ${passageEditor(base, 'passage-nieuw', namen, zoekterm, form?.gesprek ? undefined : form, versie)}
            </section>`
          : form && !form.gesprek
            ? html`<p class="fout" role="alert">${form.fout}</p>`
            : ''
      }
      ${links(actueleGesprekken)} ${actueleGesprekken.map(gesprek)}
      ${
        archief.length
          ? html`<details id="passage-archief" class="geschiedenis" ${toonArchief ? 'open' : ''}>
              <summary>${tekstVoor('passageArchiveTitle')}</summary>
              ${links(archief)} ${archief.map(gesprek)}
            </details>`
          : ''
      }
    </section>`;
  };

  const readPage = async (
    c: Context,
    me: Person,
    id: string,
    form?: Form,
    passageForm?: PassageForm,
    verzoekFout?: VerzoekFout,
  ) => {
    const pagina = await ask(me, 'GET', `/paginas/${id}`);
    if (pagina.status === 401) return toLogin(c, reactielinkTerug(c, `/b/${id}`));
    if (pagina.status !== 200) return notFoundPage(c, me);
    const b = pagina.body;
    const eigenaar = isSessionOwner(db, me);
    const bijlagen: NonNullable<Lezer['bijlagen']>['bestanden'] = b.bijlagen ?? [];
    const writable = b.status !== 'concept';
    const zoekterm = (passageForm?.zoekterm ?? c.req.query('vermeldzoekterm') ?? '')
      .trim()
      .slice(0, 100);
    const gekozenIds = [...new Set(passageForm?.vermeldingen)]
      .filter((id) => Number.isSafeInteger(id) && id > 0)
      .slice(0, 100);
    const [project, passages, namen, gekozenNamen, reactieOpties] = await Promise.all([
      ask(me, 'GET', `/projecten/${b.project}`),
      ask(me, 'GET', `/paginas/${id}/passages`),
      writable
        ? ask(me, 'GET', `/paginas/${id}/vermeldingen?${new URLSearchParams({ q: zoekterm })}`)
        : null,
      writable && gekozenIds.length
        ? ask(
            me,
            'GET',
            `/paginas/${id}/vermeldingen?${new URLSearchParams({ ids: gekozenIds.join(',') })}`,
          )
        : null,
      // Names for the comment field under the page (SAM-66): who sees the page, not the wider
      // circle of the passage conversations above.
      writable ? reactieNamen(me, `/paginas/${id}/reacties/vermeldingen`, form) : undefined,
    ]);
    if (passages.status === 200)
      for (const row of passages.body as Passage[])
        if (row.citaat === CITAAT_DICHT) row.citaat = tekstVoor('quoteUnavailable');
    const leden = ledenVan(project);
    const opties = new Map<number, Mention>();
    for (const antwoord of [namen, gekozenNamen])
      if (antwoord?.status === 200)
        for (const naam of antwoord.body as Mention[]) opties.set(naam.id, naam);
    const passagesVisible =
      passages.status === 200 && (writable || passages.body.length > 0 || !!passageForm);
    const passageEditor = passagesVisible;
    if (passageForm) {
      const geldig = new Map<number, string>(
        (gekozenNamen?.status === 200 ? (gekozenNamen.body as Mention[]) : []).map(
          ({ id, naam }) => [id, '@' + naam],
        ),
      );
      const inlineIds = new Set(passageForm.posities.map(({ id }) => id));
      passageForm.posities = passageForm.posities.filter(
        ({ id, start, end }) =>
          id === undefined || passageForm.tekst.slice(start, end) === geldig.get(id),
      );
      // Keep native choices and inline choices that still name the same eligible person.
      const inlineGeldig = new Set(passageForm.posities.map(({ id }) => id));
      passageForm.vermeldingen = gekozenIds.filter(
        (id) => geldig.has(id) && (!inlineIds.has(id) || inlineGeldig.has(id)),
      );
    }
    const lezer = lezerVoor(me, b.project, b.taken, { pagina: id, bestanden: bijlagen });
    // On a wide screen the page's own tasks stay in reach next to the contents list.
    const zijTaken = () => {
      const taken = lezer.takenVanPagina.filter((t) => !lezer.getoondeTaken.has(t.id));
      return taken.length
        ? html`<section class="document-zijtaken" aria-labelledby="zijtaken-kop">
            <p id="zijtaken-kop"><strong>${tekstVoor('tasks')}</strong></p>
            <ul role="list">
              ${taken.map(
                (t) =>
                  html`<li>
                    <a href="/t/${t.id}">${t.titel}</a>
                    <span class="meta">${label(STATUS, t.status)}</span>
                  </li>`,
              )}
            </ul>
          </section>`
        : html``;
    };
    const tekst = await renderTekst(b.tekst, b.klaar_als, lezer, zijTaken);
    const overigeTaken = lezer.takenVanPagina.filter((t) => !lezer.getoondeTaken.has(t.id));
    const aantallen = new Map<string, number>();
    for (const taak of overigeTaken)
      aantallen.set(taak.status, (aantallen.get(taak.status) ?? 0) + 1);
    const progress = new Intl.ListFormat(kopij().tag).format(
      [...aantallen].map(([status, n]) => {
        switch (status) {
          case 'open':
            return tekstVoor(n === 1 ? 'pendingCountOne' : 'pendingCountMany', n);
          case 'klaar_gemeld':
            return tekstVoor(n === 1 ? 'reportedCountOne' : 'reportedCountMany', n);
          case 'afgerond':
            return tekstVoor(n === 1 ? 'completedCountOne' : 'completedCountMany', n);
          default:
            return tekstVoor(n === 1 ? 'cancelledCountOne' : 'cancelledCountMany', n);
        }
      }),
    );
    const rol = project.status === 200 ? (project.body.rol as Rol) : undefined;
    const magWijzigen = rol !== undefined && paginaWeigering(rol, me.actor, b, {}) === null;
    // The author as a name: of others the access layer gives id, naam and rol, no more.
    const who = wie(ledenVan(project));
    const actor = String(b.auteur ?? '');
    const naam = b.status === 'concept' ? conceptAuteur(actor, who) : who(actor);
    const auteur = naam ? html` ${htmlVoor('byAuthor', naam)}` : '';
    const geschiedenis =
      magWijzigen &&
      passagesVisible &&
      passages.body.some((row: Passage) => row.versie !== b.gewijzigd)
        ? await ask(me, 'GET', `/paginas/${id}/versies`)
        : null;
    const versies =
      geschiedenis?.status === 200
        ? oorspronkelijkeVersies(passages.body, geschiedenis.body)
        : new Map<number, number>();
    const fragmenten: Fragmenten = new Map();
    for (const versie of new Set(versies.values())) {
      const onzeker = (passages.body as Passage[]).filter(
        (row) => !row.positie && versies.get(row.id) === versie,
      );
      if (!onzeker.length) continue;
      const oud = await ask(me, 'GET', `/paginas/${id}/versies/${versie}`);
      if (oud.status !== 200) continue;
      const context = citaatFragmenten(
        oud.body,
        onzeker.map((row) => row.citaat),
      );
      onzeker.forEach((row, i) => fragmenten.set(row.id, context[i]!));
    }

    return layout(
      c,
      b.titel,
      me,
      html`<p class="meta">
          <a href="/">${tekstVoor('dashboard')}</a> ${projectLink(b.project, project)}
        </p>
        ${b.soort === 'verzoek' ? html`<p class="meta"><a href="/p/${b.project}/verzoeken">${tekstVoor('requests')}</a></p>` : ''}
        <h1 id="pagina-titel-lezen">${b.titel}</h1>
        <p class="meta">
          ${htmlVoor('pageUpdated', soortLabel(b.soort), auteur, moment(String(b.gewijzigd)), paginaStatus(b))}
          ${publiekRegel(b, leden, tekstVoor)}
        </p>
        ${
          magWijzigen
            ? html`<div class="acties pagina-acties">
                <a class="knop knop-stil" href="/b/${b.id}/bewerken">${tekstVoor('edit')}</a>
                <a class="knop knop-stil" href="/b/${b.id}/versies"
                  >${tekstVoor('earlierVersions')}</a
                >
              </div>`
            : ''
        }
        ${
          passagesVisible && writable
            ? html`<p>
                  <a id="passage-opener" href="#passage-aanmaken">${tekstVoor('passageRespond')}</a>
                </p>
                <div id="passage-selectie-houder" hidden>
                  <button type="button" class="knop" id="passage-selectie" disabled>
                    ${tekstVoor('passageSelected')}
                  </button>
                </div>`
            : ''
        }
        ${passagesVisible && passages.body.length ? html`<p class="passage-snel"><a href="#passages">${tekstVoor('passageDiscussions')} (${passages.body.length})</a></p>` : ''}
        ${b.soort === 'verzoek' ? verzoekGegevens(kopij(), b, me, rol === 'beheerder' || eigenaar, makerOf(b.auteur, Number(ownerPerson(db)?.id) || null), day, verzoekFout) : ''}
        <div class="pagina-lezer">
          <div id="pagina-tekst-lezen">${tekstEnKlaarAls(tekst)}</div>
          ${
            passagesVisible
              ? passageSection(
                  id,
                  b.gewijzigd,
                  passages.body,
                  [...opties.values()],
                  me,
                  leden,
                  rol === 'beheerder' || eigenaar,
                  writable,
                  zoekterm,
                  c.req.query('archief') === '1',
                  c.req.query('reactie'),
                  versies,
                  fragmenten,
                  eigenaar
                    ? { gesprek: c.req.query('gesprek'), actie: c.req.query('conceptactie') }
                    : {},
                  b.concepten,
                  form,
                  passageForm,
                )
              : ''
          }
        </div>
        ${bijlagenSectie('/b/' + id, bijlagen, eigenaar, b.screenshot_upload, tekstVoor)}
        ${overigeTaken.length ? html`<h2>${tekstVoor('tasks')}</h2>` : ''}
        ${
          project.status === 200 && project.body.status === 'actief'
            ? html`<p>
                <a class="knop" href="/p/${b.project}/taak?pagina=${b.id}"
                  >${tekstVoor('newTask')}</a
                >
              </p>`
            : ''
        }
        ${
          overigeTaken.length
            ? html`<p>${progress}.</p>
                <ul class="lijst">
                  ${overigeTaken.map(
                    (t) =>
                      html`<li>
                        <a href="/t/${t.id}">${t.titel}</a>
                        <p class="meta">
                          ${htmlVoor('taskSummary', label(STATUS, t.status), t.toegewezen_aan ? t.toegewezen_aan.naam : tekstVoor('unassignedValue'), deadline(t))}
                        </p>
                      </li>`,
                  )}
                </ul>`
            : ''
        }
        ${thread(
          '/b/' + id,
          b.reacties,
          me,
          leden,
          writable,
          form,
          b.concepten?.filter((k: Json) => !k.gesprek),
          reactieOpties,
        )}`,
      verzoekFout?.status ?? passageForm?.status ?? form?.status ?? 200,
      passageEditor || (writable && reactieOpties !== undefined),
    );
  };
  webBijlageRoutes({
    page,
    access,
    publicUrl,
    sameOrigin,
    huidigePersoon,
    notFoundPage,
    toLogin,
    loggedOut,
    crossSite,
    layout,
    tekstVoor,
    webFout,
  });

  // The searches for names behind the @ in a comment field: under a task (SAM-58), under a page
  // (SAM-66) and in a passage conversation (SAM-38). Each asks its own API route.
  for (const [pad, api] of [
    ['/t/:id/vermeldingen', (id: string) => `/taken/${id}/vermeldingen`],
    ['/b/:id/reacties/vermeldingen', (id: string) => `/paginas/${id}/reacties/vermeldingen`],
    ['/b/:id/vermeldingen', (id: string) => `/paginas/${id}/vermeldingen`],
  ] as const)
    page('GET', pad, async (c) => {
      const me = huidigePersoon();
      const id = c.req.param('id') ?? '';
      if (!me) return c.json({ error: tekstVoor('signedOut') }, 401);
      if (!ID.test(id)) return c.json({ error: tekstVoor('notFound') }, 404);
      const q = c.req.query('q') ?? '';
      const res = await ask(me, 'GET', `${api(id)}?${new URLSearchParams({ q })}`);
      if (res.status !== 200 || c.req.query('links') !== '1')
        return c.json(res.body, res.status === 200 ? 200 : res.status === 422 ? 422 : 404);

      const query = q.trim().toLocaleLowerCase(kopij().taal);
      if (!query) return c.json(res.body);
      const [taken, paginas] = await Promise.all([
        ask(me, 'GET', '/taken?alle=1'),
        ask(me, 'GET', '/paginas'),
      ]);
      const matches = (answer: Answer, prefix: 't' | 'b') =>
        answer.status !== 200
          ? []
          : (answer.body as Json[])
              .filter(({ titel }) => titel.toLocaleLowerCase(kopij().taal).includes(query))
              .slice(0, 5)
              .map(({ id, titel }) => ({
                href: `/${prefix}/${id}`,
                naam: titel.replace(/[\r\n]+/g, ' '),
              }));
      return c.json([...res.body, ...matches(taken, 't'), ...matches(paginas, 'b')]);
    });
  for (const actie of ['', '/:gesprek/reacties', '/:gesprek/status']) {
    page('POST', '/b/:id/passages' + actie, async (c) => {
      const r = await posted(c, 'id', (id) => `/b/${id}`, true);
      if (!r.ok) return r.done;
      const base = `/b/${r.value}`;
      const gesprek = c.req.param('gesprek');
      if (actie && !/^[1-9]\d*$/.test(gesprek ?? '')) return notFoundPage(c, r.me);
      const rc = r.form.vermeldingen;
      // Hono's all option preserves multiple checked fields with the same name.
      const fields = rc === undefined ? [] : Array.isArray(rc) ? rc : [rc];
      const vermeldingen = fields.map((value) =>
        typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0,
      );
      // Form line breaks are serialized as CRLF, while textarea offsets are based on LF.
      const tekst = r.invoer.tekst.replaceAll('\r\n', '\n');
      const posities = mentionPositions(field(r.form, 'vermeldingposities'), tekst, vermeldingen);
      const markdown = mentionMarkdown(tekst, posities);
      const citaat = field(r.form, 'citaat') ?? '';
      const voor = field(r.form, 'voor');
      const na = field(r.form, 'na');
      const versie = field(r.form, 'versie');
      const status = field(r.form, 'status');
      const api = `/paginas/${r.value}/passages`;
      const statusOnly = actie.endsWith('/status');
      const res = !gesprek
        ? await ask(r.me, 'POST', api, {
            tekst: markdown,
            citaat,
            versie,
            vermeldingen,
            ...(voor || na ? { voor, na } : {}),
          })
        : statusOnly
          ? await ask(r.me, 'PATCH', `${api}/${gesprek}`, { status })
          : await ask(r.me, 'POST', `${api}/${gesprek}/reacties`, {
              tekst: markdown,
              vermeldingen,
            });
      if (res.status < 300)
        return c.redirect(
          `${base}${status === 'gearchiveerd' ? '?archief=1' : ''}#passage-${gesprek ?? res.body.id}`,
          303,
        );
      if (res.status === 401) return loggedOut(c, base);
      if (res.status === 404) return notFoundPage(c, r.me);
      return readPage(c, r.me, r.value, undefined, {
        gesprek,
        tekst,
        citaat,
        voor,
        na,
        statusOnly,
        zoekterm: field(r.form, 'vermeldzoekterm') ?? '',
        vermeldingen,
        posities,
        status: res.status,
        fout:
          !gesprek && res.status === 409
            ? tekstVoor('passageVersionConflict')
            : antwoordFout(res, !gesprek ? 'passageQuoteInvalid' : 'retryComment'),
      });
    });
  }
  for (const prefix of ['t', 'b'] as const) {
    for (const action of ['', 'bewerken', 'intrekken']) {
      const suffix = action ? `/:reactie/${action}` : '';
      // A new comment under a task (SAM-58) or a page (SAM-66) can mention people, as a passage
      // reply does.
      const vermelden = !action;
      page('POST', `/${prefix}/:id/reacties${suffix}`, async (c) => {
        const r = await posted(c, 'id', (id) => `/${prefix}/${id}`, vermelden);
        if (!r.ok) return r.done;
        const reactie = c.req.param('reactie');
        if (action && !/^[1-9]\d*$/.test(reactie ?? '')) return notFoundPage(c, r.me);
        const base = `/${prefix}/${r.value}`;
        const url = `/${prefix === 't' ? 'taken' : 'paginas'}/${r.value}/reacties${action ? `/${reactie}/${action}` : ''}`;
        let mention: Pick<Form, 'tekst' | 'vermeldingen' | 'posities'> | undefined;
        let payload: object = { tekst: r.invoer.tekst };
        if (vermelden) {
          const rc = r.form.vermeldingen;
          // Hono's all option preserves multiple checked fields with the same name.
          const fields = rc === undefined ? [] : Array.isArray(rc) ? rc : [rc];
          const vermeldingen = fields.map((value) =>
            typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : 0,
          );
          // Form line breaks are serialized as CRLF, while textarea offsets are based on LF.
          const tekst = r.invoer.tekst.replaceAll('\r\n', '\n');
          const posities = mentionPositions(
            field(r.form, 'vermeldingposities'),
            tekst,
            vermeldingen,
          );
          mention = { tekst, vermeldingen, posities };
          payload = {
            tekst: mentionMarkdown(tekst, posities),
            ...(vermeldingen.length && { vermeldingen }),
          };
        }
        const res = await ask(
          r.me,
          'POST',
          url,
          vermelden ? reactiePayload(payload, r.form.bestand) : payload,
        );
        if (res.status < 300) return c.redirect(base + '#reacties', 303);
        if (res.status === 401) return loggedOut(c, base);
        if (res.status === 404) return notFoundPage(c, r.me);
        const form: Form = {
          veld: 'reacties',
          tekst: r.invoer.tekst,
          reactie,
          status: res.status,
          fout: antwoordFout(res, 'retryComment'),
          ...mention,
        };
        return prefix === 't' ? taskPage(c, r.me, r.value, form) : readPage(c, r.me, r.value, form);
      });
    }
  }

  // Concepten (SAM-53): the access layer refuses these to anyone but the eigenaar.
  for (const prefix of ['t', 'b'] as const) {
    for (const action of ['plaatsen', 'opslaan', 'verwijderen'] as const) {
      page('POST', `/${prefix}/:id/concepten/:concept/${action}`, async (c) => {
        const r = await posted(c, 'id', (id) => `/${prefix}/${id}`);
        if (!r.ok) return r.done;
        const concept = c.req.param('concept') ?? '';
        if (!/^[1-9]\d{0,15}$/.test(concept)) return notFoundPage(c, r.me);
        const base = `/${prefix}/${r.value}`;
        // SAM-55: the concept must belong to the task or page in the path, so a form on one task
        // cannot place another task's concept and redirect to the wrong page. The /v1 routes act
        // on the concept id alone and stay as they are.
        const lijst = await ask(r.me, 'GET', '/concepten');
        if (lijst.status === 401) return loggedOut(c, base);
        const hoort = Array.isArray(lijst.body)
          ? (
              lijst.body as {
                id: number;
                taak: string | null;
                pagina: string | null;
                gesprek: number | null;
              }[]
            ).find(
              (k) =>
                String(k.id) === concept &&
                (prefix === 't' ? k.taak === r.value : k.pagina === r.value),
            )
          : false;
        if (!hoort) return notFoundPage(c, r.me);
        const tekst = r.invoer.tekst;
        const res =
          action === 'plaatsen'
            ? await ask(r.me, 'POST', `/concepten/${concept}/plaatsen`, { tekst })
            : action === 'opslaan'
              ? await ask(r.me, 'PATCH', `/concepten/${concept}`, { tekst })
              : await ask(r.me, 'POST', `/concepten/${concept}/verwijderen`);
        if (res.status < 300) {
          if (hoort.gesprek) {
            const anker = action === 'opslaan' ? `concept-${concept}` : `passage-${hoort.gesprek}`;
            return c.redirect(
              `${base}?conceptactie=${action}&gesprek=${hoort.gesprek}#${anker}`,
              303,
            );
          }
          const anker =
            action === 'opslaan'
              ? `#concept-${concept}`
              : res.body?.gesprek
                ? `#passage-${res.body.gesprek}`
                : '#reacties';
          return c.redirect(base + anker, 303);
        }
        if (res.status === 401) return loggedOut(c, base);
        if (res.status === 404) return notFoundPage(c, r.me);
        const form: Form = {
          veld: 'concept',
          concept,
          tekst,
          status: res.status,
          fout: antwoordFout(res, 'retryComment'),
        };
        return prefix === 't' ? taskPage(c, r.me, r.value, form) : readPage(c, r.me, r.value, form);
      });
    }
  }

  // ------------------------------------------------------------ pagina schrijven

  const identiteit = werkidentiteit(opts.authSecret);
  const { bewerkPagina, nieuwePagina } = schrijfschermen({
    identiteit,
    ask,
    layout,
    loggedOut,
    notFoundPage,
    forbiddenPage,
    tekstVoor,
    htmlVoor,
    soortLabel,
    renderTekst,
    lezerVoor,
    voorbeeldSectie,
  });

  page('GET', '/p/:slug/nieuw', async (c) => {
    const slug = c.req.param('slug') ?? '';
    const me = huidigePersoon();
    if (!me) return toLogin(c, SLUG.test(slug) ? `/p/${slug}/nieuw` : '/');
    if (!SLUG.test(slug)) return notFoundPage(c, me);
    return nieuwePagina(c, me, slug);
  });

  page('GET', '/b/:id/bewerken', async (c) => {
    const id = c.req.param('id') ?? '';
    const me = huidigePersoon();
    if (!me) return toLogin(c, ID.test(id) ? `/b/${id}/bewerken` : '/');
    if (!ID.test(id)) return notFoundPage(c, me);
    return bewerkPagina(c, me, id);
  });

  /** A posted page form: logged in, from this site, a well-formed address; or the page to show. */
  const posted = async (
    c: Context,
    param: 'slug' | 'id',
    terug: (v: string) => string,
    all = false,
  ) => {
    const value = c.req.param(param) ?? '';
    const valid = (param === 'slug' ? SLUG : ID).test(value);
    const me = huidigePersoon();
    if (!me) return { ok: false as const, done: loggedOut(c, valid ? terug(value) : '/') };
    if (!sameOrigin(c)) return { ok: false as const, done: crossSite(c, me) };
    if (!valid) return { ok: false as const, done: notFoundPage(c, me) };
    const form = await c.req.parseBody({ all });
    return { ok: true as const, me, value, form, invoer: paginaInvoer(form) };
  };

  const verzoekenPad = (slug: string) => `/p/${slug}/verzoeken`;
  const nieuwVerzoekPad = (slug: string) => `${verzoekenPad(slug)}/nieuw`;
  const verzoekScherm = async (
    c: Context,
    me: Person,
    slug: string,
    titel: string,
    inhoud: () => Html | Promise<Html>,
    status = 200,
  ) => {
    const project = await ask(me, 'GET', `/projecten/${slug}`);
    if (project.status === 401) return loggedOut(c, c.req.path);
    if (project.status !== 200) return notFoundPage(c, me);
    return layout(
      c,
      titel,
      me,
      html`<p class="meta"><a href="/p/${slug}">${project.body.naam}</a></p>
        <h1>${titel}</h1>
        ${await inhoud()}`,
      status,
    );
  };

  page('GET', '/p/:slug/verzoeken', async (c) => {
    const slug = c.req.param('slug') ?? '';
    const me = huidigePersoon();
    const pad = verzoekenPad(slug);
    if (!me) return gedeeldeLink(c, SLUG.test(slug) ? pad : '/');
    if (!SLUG.test(slug)) return notFoundPage(c, me);
    return verzoekScherm(c, me, slug, tekstVoor('requests'), async () => {
      const status = verzoekStatus(c.req.query('status'));
      const query = new URLSearchParams({ project: slug, soort: 'verzoek', activiteit: '1' });
      if (status) query.set('verzoek_status', status);
      const lijst = await ask(me, 'GET', `/paginas?${query}`);
      return lijst.status === 200
        ? verzoekOverzicht(kopij(), pad, status, lijst.body, overzichtslink, moment)
        : html`<p class="fout" role="alert">${antwoordFout(lijst)}</p>`;
    });
  });
  page('GET', '/p/:slug/verzoeken/nieuw', async (c) => {
    const slug = c.req.param('slug') ?? '';
    const me = huidigePersoon();
    const pad = nieuwVerzoekPad(slug);
    const type = c.req.query('type');
    if (!me) return toLogin(c, SLUG.test(slug) ? pad : '/');
    if (!SLUG.test(slug)) return notFoundPage(c, me);
    return verzoekScherm(c, me, slug, tekstVoor('newRequest'), () =>
      nieuwVerzoekFormulier(kopij(), pad, type),
    );
  });
  page('POST', '/p/:slug/verzoeken/nieuw', async (c) => {
    const r = await posted(c, 'slug', nieuwVerzoekPad, true);
    if (!r.ok) return r.done;
    return schrijfVerzoek(c, r, {
      ask,
      kopij: kopij(),
      field,
      scherm: verzoekScherm,
      antwoordFout,
      loggedOut,
      notFoundPage,
    });
  });

  for (const actie of ['bevestigen', 'steun', 'samenvatting'] as const) {
    page('POST', `/b/:id/${actie}`, async (c) => {
      const r = await posted(c, 'id', (id) => `/b/${id}`);
      if (!r.ok) return r.done;
      const pad = `/b/${r.value}`;
      const tekst = field(r.form, 'tekst');
      const steun = field(r.form, 'steun');
      const invoer = {
        bevestigen: { samenvatting_op: field(r.form, 'samenvatting_op') },
        steun: { steun: steun === 'aan' ? true : steun === 'uit' ? false : undefined },
        samenvatting: { tekst },
      }[actie];
      const res = await ask(r.me, 'POST', `/paginas/${r.value}/${actie}`, invoer);
      if (res.status === 200)
        return c.redirect(`${pad}#${actie === 'steun' ? 'steun' : 'samenvatting'}`, 303);
      if (res.status === 401) return loggedOut(c, pad);
      if (res.status === 404) return notFoundPage(c, r.me);
      return readPage(c, r.me, r.value, undefined, undefined, {
        status: res.status,
        fout: antwoordFout(res),
        bevestigingVerouderd: actie === 'bevestigen' && res.status === 409,
        samenvatting: actie === 'samenvatting' ? tekst : undefined,
      });
    });
  }

  page('POST', '/p/:slug/status', async (c) => {
    const terug = (slug: string) => `/p/${slug}`;
    const r = await posted(c, 'slug', terug);
    if (!r.ok) return r.done;
    const pad = terug(r.value);
    const res = await ask(r.me, 'PATCH', `/projecten/${r.value}/status`, {
      status: field(r.form, 'status'),
    });
    if (res.status === 200) return c.redirect(pad, 303);
    if (res.status === 401) return loggedOut(c, pad);
    if (res.status === 404) return notFoundPage(c, r.me);
    return layout(
      c,
      tekstVoor('notAllowed'),
      r.me,
      html`<h1>${tekstVoor('notAllowed')}</h1>
        <p>${antwoordFout(res)}</p>
        <p><a href="${pad}">${tekstVoor('back')}</a></p>`,
      res.status,
    );
  });

  const leesVersies = async (c: Context) => {
    const id = c.req.param('id') ?? '';
    const versie = c.req.param('versie');
    const suffix = versie === undefined ? '/versies' : `/versies/${versie}`;
    const overzicht = `/b/${id}/versies`;
    const pad = `/b/${id}${suffix}`;
    const geldig = ID.test(id) && (versie === undefined || Versie.safeParse(versie).success);
    const me = huidigePersoon();
    if (!me) return toLogin(c, geldig ? pad : '/');
    if (!geldig) return notFoundPage(c, me);
    const geschiedenis = await ask(me, 'GET', `/paginas/${id}${suffix}`);
    if (geschiedenis.status === 401) return loggedOut(c, pad);
    if (geschiedenis.status !== 200) return notFoundPage(c, me);
    const pagina = await ask(me, 'GET', `/paginas/${id}`);
    if (pagina.status === 401) return loggedOut(c, pad);
    if (pagina.status !== 200) return notFoundPage(c, me);
    const b = pagina.body;

    if (versie === undefined)
      return layout(
        c,
        tekstVoor('versionsOf', b.titel),
        me,
        html`<p class="meta"><a href="/b/${id}">${b.titel}</a></p>
          <h1>${tekstVoor('earlierVersions')}</h1>
          ${
            geschiedenis.body.length
              ? html`<ul class="lijst">
                  ${geschiedenis.body.map(
                    (v: Json) =>
                      html`<li>
                        <a href="${overzicht}/${v.id}">${v.titel}</a>
                        <p class="meta">${htmlVoor('replacedAt', moment(v.tijd))}</p>
                      </li>`,
                  )}
                </ul>`
              : html`<p>${tekstVoor('noEarlierVersions')}</p>`
          }`,
      );

    const v = geschiedenis.body;
    const tekst = await renderTekst(
      v.tekst,
      v.klaar_als,
      lezerVoor(me, b.project, b.taken, { pagina: id, bestanden: b.bijlagen ?? [] }),
    );
    return layout(
      c,
      tekstVoor('versionOf', v.titel),
      me,
      html`<p class="meta">
          <a href="/b/${id}">${b.titel}</a> ·
          <a href="${overzicht}">${tekstVoor('earlierVersions')}</a>
        </p>
        <h1>${v.titel}</h1>
        <p class="meta">${htmlVoor('earlierVersionAt', moment(v.tijd))}</p>
        ${tekstEnKlaarAls(tekst)}
        <p>${tekstVoor('restoreHint')}</p>
        <div class="acties pagina-acties">
          <form method="post" action="${pad}">
            <input type="hidden" name="gewijzigd" value="${b.gewijzigd}" />
            <button type="submit" class="knop">${tekstVoor('restoreVersion')}</button>
          </form>
          <a class="knop knop-stil" href="${overzicht}">${tekstVoor('backToVersions')}</a>
        </div>`,
    );
  };

  page('GET', '/b/:id/versies', leesVersies);
  page('GET', '/b/:id/versies/:versie', leesVersies);
  page('POST', '/b/:id/versies/:versie', async (c) => {
    const versie = Versie.safeParse(c.req.param('versie'));
    const r = await posted(c, 'id', (id) => `/b/${id}/versies`);
    if (!r.ok) return r.done;
    if (!versie.success) return notFoundPage(c, r.me);
    const id = r.value;
    const pad = `/b/${id}/versies/${versie.data}`;
    const oud = await ask(r.me, 'GET', `/paginas/${id}/versies/${versie.data}`);
    if (oud.status === 401) return loggedOut(c, pad);
    if (oud.status !== 200) return notFoundPage(c, r.me);
    const { titel, tekst, klaar_als } = oud.body;
    const { gewijzigd } = r.invoer;
    const res = gewijzigd
      ? await ask(r.me, 'PATCH', `/paginas/${id}`, { titel, tekst, klaar_als, gewijzigd })
      : { status: 422, body: { error: tekstVoor('restoreReload') } };
    if (res.status === 200) return c.redirect(`/b/${id}`, 303);
    if (res.status === 401) return loggedOut(c, pad);
    if (res.status === 403 || res.status === 404) return notFoundPage(c, r.me);
    return layout(
      c,
      tekstVoor('restoreVersion'),
      r.me,
      html`<h1>${tekstVoor('restoreVersion')}</h1>
        <p class="fout">${gewijzigd ? antwoordFout(res) : res.body.error}</p>
        <p><a href="${pad}">${tekstVoor('viewEarlierVersion')}</a></p>`,
      res.status,
    );
  });

  type TaakInvoer = {
    titel: string;
    beschrijving: string;
    deadline: string;
    voor: string;
    pagina?: string;
  };

  const taakFormulier = async (
    c: Context,
    me: Person,
    target: { slug: string } | { id: string },
    ingevuld?: TaakInvoer,
    fout?: Answer,
  ) => {
    const bewerken = 'id' in target;
    const taak = bewerken ? await ask(me, 'GET', `/taken/${target.id}`) : null;
    const terug = bewerken ? `/t/${target.id}` : `/p/${target.slug}`;
    if (taak?.status === 401) return toLogin(c, terug);
    if (taak && taak.status !== 200) return notFoundPage(c, me);
    const t = taak?.body;
    const slug = 'slug' in target ? target.slug : String(t.project);
    const project = await ask(me, 'GET', `/projecten/${slug}`);
    if (project.status === 401) return toLogin(c, terug);
    if (project.status !== 200) return notFoundPage(c, me);
    const beheerder = project.body.rol === 'beheerder';
    if (bewerken && !beheerder && t.maker !== me.actor)
      return forbiddenPage(c, me, 'alleen de maker of een beheerder kan deze taak wijzigen', terug);
    const magDatum = !bewerken || beheerder || isEigenTaak(t, me);
    const title = bewerken ? tekstVoor('editTask') : tekstVoor('newTask');
    const invoer = ingevuld ?? {
      titel: t?.titel ?? '',
      beschrijving: t?.beschrijving ?? '',
      deadline: t?.deadline ?? '',
      voor: String(t?.toegewezen_aan?.id ?? ''),
      pagina: c.req.query('pagina'),
    };
    const pagina =
      !bewerken && invoer.pagina && ID.test(invoer.pagina)
        ? await ask(me, 'GET', `/paginas/${invoer.pagina}`)
        : null;
    if (!bewerken && invoer.pagina && (pagina?.status !== 200 || pagina.body.project !== slug))
      return notFoundPage(c, me);
    const opties = ledenVan(project);
    const huidige = t?.toegewezen_aan;
    const buitenLeden = huidige && !opties.has(huidige.id);
    const kanVragen = !bewerken && !beheerder && !!ownerPerson(db);
    const action = bewerken ? `${terug}/bewerken` : `${terug}/taak`;
    const annuleren = pagina ? `/b/${invoer.pagina}` : terug;

    return layout(
      c,
      title,
      me,
      html`<p class="meta">
          <a href="${annuleren}"
            >${bewerken ? t.titel : pagina ? pagina.body.titel : project.body.naam}</a
          >
        </p>
        <h1>${title}</h1>
        <form method="post" action="${action}" class="formulier taakformulier">
          ${fout ? html`<p class="fout" role="alert">${antwoordFout(fout)}</p>` : ''}
          ${
            fout?.status === 409 && bewerken
              ? html`<p>${htmlVoor('currentTitle', t.titel)}</p>
                  <pre class="huidige">${t.beschrijving}</pre>
                  <p>${htmlVoor('currentDeadline', deadline(t, false))}</p>`
              : ''
          }
          ${bewerken ? html`<input type="hidden" name="revisie" value="${t.revisie}" />` : ''}
          ${pagina ? html`<input type="hidden" name="pagina" value="${invoer.pagina}" />` : ''}
          <label for="taak-titel">${tekstVoor('title')}</label>
          <input
            type="text"
            name="titel"
            id="taak-titel"
            maxlength="500"
            required
            value="${invoer.titel}"
          />
          <label for="taak-beschrijving">${tekstVoor('description')}</label>
          <textarea name="beschrijving" id="taak-beschrijving" rows="5" maxlength="${TEXT_MAX}">
${invoer.beschrijving}</textarea>
          ${
            beheerder
              ? html`<label for="taak-voor">${tekstVoor('assignTo')}</label>
                  <select id="taak-voor" name="voor">
                    <option value="">${tekstVoor('unassigned')}</option>
                    ${buitenLeden ? html`<option value="behouden" ${invoer.voor === String(huidige.id) || invoer.voor === 'behouden' ? 'selected' : ''}>${huidige.naam}</option>` : ''}
                    ${[...opties].map(([id, naam]) => html`<option value="${id}" ${String(id) === invoer.voor ? 'selected' : ''}>${naam}</option>`)}
                  </select>`
              : kanVragen
                ? html`<fieldset class="keuze">
                      <legend>${tekstVoor('forWhom')}</legend>
                      <label
                        ><input
                          type="radio"
                          name="voor"
                          value=""
                          ${invoer.voor !== 'vraag' ? 'checked' : ''}
                        />
                        ${tekstVoor('forMyself')}</label
                      >
                      <label
                        ><input
                          type="radio"
                          name="voor"
                          value="vraag"
                          ${invoer.voor === 'vraag' ? 'checked' : ''}
                        />
                        ${tekstVoor('askJaap')}</label
                      >
                    </fieldset>
                    <p class="hint">
                      ${tekstVoor('askJaapHint')}
                      <a href="https://support.dreamkit.eu">Dreamkit Support</a>.
                    </p>`
                : ''
          }
          ${
            magDatum
              ? html`<label for="taak-deadline">${tekstVoor('deadline')}</label>
                  <input
                    type="date"
                    id="taak-deadline"
                    name="deadline"
                    value="${invoer.deadline}"
                  />`
              : ''
          }
          <div class="knoppen">
            <button type="submit" class="knop">
              ${bewerken ? tekstVoor('saveChanges') : tekstVoor('createTask')}
            </button>
            <a class="knop knop-stil" href="${annuleren}">${tekstVoor('cancel')}</a>
          </div>
        </form>`,
      fout?.status ?? 200,
    );
  };

  for (const [param, path] of [
    ['slug', '/p/:slug/taak'],
    ['id', '/t/:id/bewerken'],
  ] as const) {
    const terug = (v: string) => path.replace(`:${param}`, v);
    const target = (v: string) => (param === 'slug' ? { slug: v } : { id: v });
    page('GET', path, async (c) => {
      const v = c.req.param(param) ?? '';
      const valid = (param === 'slug' ? SLUG : ID).test(v);
      const me = huidigePersoon();
      if (!me) return toLogin(c, valid ? terug(v) : '/');
      return valid ? taakFormulier(c, me, target(v)) : notFoundPage(c, me);
    });
    page('POST', path, async (c) => {
      const r = await posted(c, param, terug);
      if (!r.ok) return r.done;
      const invoer: TaakInvoer = {
        titel: field(r.form, 'titel') ?? '',
        beschrijving: field(r.form, 'beschrijving') ?? '',
        deadline: field(r.form, 'deadline') ?? '',
        voor: field(r.form, 'voor') ?? '',
        pagina: field(r.form, 'pagina'),
      };
      const basis = {
        titel: invoer.titel,
        beschrijving: invoer.beschrijving,
        ...(field(r.form, 'deadline') !== undefined && { deadline: invoer.deadline || null }),
      };
      const res =
        param === 'id'
          ? await ask(r.me, 'PATCH', `/taken/${r.value}`, {
              ...basis,
              revisie:
                field(r.form, 'revisie') === undefined
                  ? undefined
                  : Number(field(r.form, 'revisie')),
              ...(field(r.form, 'voor') !== undefined &&
                invoer.voor !== 'behouden' && { toegewezen_aan: invoer.voor || null }),
            })
          : invoer.voor === 'vraag'
            ? await ask(r.me, 'POST', `/projecten/${r.value}/vraag`, {
                ...basis,
                pagina: invoer.pagina,
              })
            : await ask(r.me, 'POST', '/taken', {
                ...basis,
                project: r.value,
                pagina: invoer.pagina,
                toegewezen_aan: invoer.voor || null,
              });
      if (res.status < 300) {
        const code = Object.entries(ASSIGNMENT_WARNINGS).find(
          ([, text]) => text === res.body.waarschuwing,
        )?.[0];
        return c.redirect(`/t/${res.body.id}${code ? `?mail=${code}` : ''}`, 303);
      }
      if (res.status === 401) return loggedOut(c, terug(r.value));
      if (res.status === 404) return notFoundPage(c, r.me);
      return taakFormulier(c, r.me, target(r.value), invoer, res);
    });
  }

  for (const actie of ['uitstel', 'uitstel-behandelen'] as const) {
    page('POST', `/t/:id/${actie}`, async (c) => {
      const r = await posted(c, 'id', (id) => `/t/${id}`);
      if (!r.ok) return r.done;
      const base = `/t/${r.value}`;
      const deadline = field(r.form, 'deadline') ?? '';
      const antwoord = field(r.form, 'antwoord');
      const tekst = field(r.form, 'tekst') ?? '';
      const payload =
        actie === 'uitstel'
          ? { deadline, tekst }
          : { verzoek: Number(field(r.form, 'verzoek')), antwoord };
      const res = await ask(r.me, 'POST', `/taken/${r.value}/${actie}`, payload);
      if (res.status < 300)
        return c.redirect(field(r.form, 'overzicht') === '1' ? '/#wacht-op-jou' : base, 303);
      if (res.status === 401) return loggedOut(c, base);
      if (res.status === 404) return notFoundPage(c, r.me);
      const uitstelFouten = {
        tekst: 'invalidExtensionReason',
        deadline: 'invalidExtensionDate',
      } as const;
      const veld = res.veld;
      return taskPage(c, r.me, r.value, {
        veld: 'uitstel',
        tekst: antwoord ?? tekst,
        deadline,
        fout: antwoordFout(
          res,
          actie === 'uitstel' && (veld === 'tekst' || veld === 'deadline')
            ? uitstelFouten[veld]
            : undefined,
        ),
        status: res.status,
      });
    });
  }

  priveRoutes({
    page,
    huidigePersoon,
    ask,
    layout,
    tekstVoor,
    soortLabel,
    voorbeeld: async (me, project, id, bestanden, tekst, bevestigen) => {
      const inhoud = await renderTekst(
        tekst,
        undefined,
        lezerVoor(me, project, [], { pagina: id, bestanden, prive: true }),
      );
      return bevestigen ? tekstEnKlaarAls(inhoud) : voorbeeldSectie(inhoud);
    },
    notFoundPage,
    loggedOut,
    crossSite,
    antwoordFout,
    persoonMetAvatar,
    access,
    publicUrl,
    sameOrigin,
  });
  paginaOpslagRoutes({
    identiteit,
    huidigePersoon,
    access,
    publicUrl,
    sameOrigin,
    page,
    posted,
    nieuwePagina,
    bewerkPagina,
    layout,
    ask,
    tekstVoor,
    persoonMetAvatar,
    field,
    notFoundPage,
    forbiddenPage,
    antwoordFout,
    loggedOut,
  });

  // ------------------------------------------------------------- instellingen

  const dashAccess = (me: Person) => {
    const eigenaar = ownerPerson(db)?.id === me.persoon;
    const grants = dashGrants(db, me, clock().toISOString());
    return { eigenaar, grants, zichtbaar: eigenaar || grants.length > 0 };
  };
  const backToSettings = () =>
    html`<p><a href="${settingsPath}">${tekstVoor('backToSettings')}</a></p>`;

  page('GET', settingsPath, async (c) => {
    const me = huidigePersoon();
    if (me?.soort !== 'persoon') return toLogin(c, settingsPath);
    const voorkeur = taalOpVerzoek.getStore()?.profieltaal;
    return layout(
      c,
      tekstVoor('settings'),
      me,
      html`<h1>${tekstVoor('settings')}</h1>
        <ul>
          <li><a href="${mailPath}">${tekstVoor('mailSettings')}</a></li>
          ${dashAccess(me).zichtbaar ? html`<li><a href="${dashPath}">${tekstVoor('dashAccess')}</a></li>` : ''}
        </ul>
        <h2>${tekstVoor('language')}</h2>
        ${voorkeur ? html`<p>${tekstVoor('currentProfileLanguage')}</p>` : ''}
        <div class="profiel-links">
          <a href="https://portal.dreamkit.eu/settings#profile-language"
            >${tekstVoor('changeProfileLanguage')}</a
          >
          <a href="https://portal.dreamkit.eu/settings#dreamkit-profile"
            >${tekstVoor('changeDreamkitProfile')}</a
          >
        </div>
        <p>${tekstVoor('languageHint')}</p>`,
    );
  });

  const dashSettings = (
    c: Context,
    me: Person,
    options: { code?: string; error?: { status: number; message: string } } = {},
  ) => {
    const { eigenaar, grants, zichtbaar } = dashAccess(me);
    if (!zichtbaar)
      return layout(
        c,
        tekstVoor('dashAccess'),
        me,
        html`<h1>${tekstVoor('pageForbidden')}</h1>`,
        404,
      );
    return layout(
      c,
      tekstVoor('dashAccess'),
      me,
      html`
        ${backToSettings()}
        <h1>${tekstVoor('dashAccess')}</h1>
        <p>${tekstVoor('dashAccessHint')}</p>
        ${options.error ? html`<p class="fout" role="alert">${options.error.message}</p>` : ''}
        ${
          options.code
            ? html`<p>${tekstVoor('pairCodeHint')}</p>
                <label for="dash-code">${tekstVoor('pairCode')}</label>
                <input
                  id="dash-code"
                  class="dash-code"
                  type="text"
                  value="${options.code}"
                  readonly
                  spellcheck="false"
                />`
            : eigenaar
              ? html`<form method="post" action="${dashPath}">
                  <button class="knop" type="submit" name="actie" value="koppelen">
                    ${tekstVoor('createPairCode')}
                  </button>
                </form>`
              : ''
        }
        <h2>${tekstVoor('grants')}</h2>
        ${
          grants.length
            ? html`<ul class="dash-machtigingen">
                ${grants.map(
                  (grant) =>
                    html` <li>
                      <p>
                        Dash ·
                        ${grant.gekoppeld ? html`${htmlVoor('pairedAt', moment(String(grant.gekoppeld)))}` : tekstVoor('waitingForPairing')}
                      </p>
                      <form method="post" action="${dashPath}">
                        <input type="hidden" name="machtiging" value="${grant.id}" />
                        <button class="knop knop-stil" type="submit" name="actie" value="intrekken">
                          ${htmlVoor('revokeGrant', String(grant.id))}
                        </button>
                      </form>
                    </li>`,
                )}
              </ul>`
            : html`<p>${tekstVoor('noGrants')}</p>`
        }
      `,
      options.error?.status,
    );
  };
  page('GET', dashPath, async (c) => {
    const me = huidigePersoon();
    return me?.soort === 'persoon' ? dashSettings(c, me) : toLogin(c, dashPath);
  });
  app.use(
    dashPath,
    bodyLimit({
      maxSize: MAX_LINK_FORM_BYTES,
      onError: (c) =>
        layout(c, tekstVoor('tooLarge'), null, html`<h1>${tekstVoor('formTooLarge')}</h1>`, 422),
    }),
  );
  page('POST', dashPath, async (c) => {
    const me = huidigePersoon();
    if (me?.soort !== 'persoon') return loggedOut(c, dashPath);
    if (!sameOrigin(c)) return crossSite(c, me);
    const form = await c.req.parseBody({ all: true });
    try {
      if (form.actie === 'koppelen')
        return dashSettings(c, me, { code: startDashGrant(db, me, clock()) });
      const grantId = Number(form.machtiging);
      if (
        form.actie !== 'intrekken' ||
        typeof form.machtiging !== 'string' ||
        !Number.isSafeInteger(grantId) ||
        grantId < 1
      )
        return dashSettings(c, me, {
          error: { status: 422, message: tekstVoor('chooseGrant') },
        });
      revokeDashGrant(db, me, grantId, clock().toISOString());
      return c.redirect(dashPath, 303);
    } catch (error) {
      if (error instanceof Refusal)
        return dashSettings(c, me, {
          error: { status: error.status, message: webFout(error.status, error.message) },
        });
      throw error;
    }
  });

  const MAIL_LABELS: Record<Mailniveau, KopijSleutel> = {
    alles: 'allMail',
    dagmail: 'digestOnly',
    'eigen-taken': 'ownRemindersOnly',
  };
  const mailSettings = (
    c: Context,
    me: Person,
    prefs: ReturnType<typeof selfMailView>,
    error?: string,
  ) => {
    const paused = typeof prefs.snooze_tot === 'string' && prefs.snooze_tot >= today();
    return layout(
      c,
      tekstVoor('mailSettings'),
      me,
      html`${backToSettings()}
        <h1>${tekstVoor('mailSettings')}</h1>
        <p>${tekstVoor('mailSettingsHint')} ${tekstVoor('inboxMailHint')}</p>
        ${c.req.query('opgeslagen') === '1' && !error ? html`<p class="stand" role="status">${tekstVoor('mailSettingsSaved')}</p>` : ''}
        ${
          prefs.afgemeld
            ? html`<p class="stand">${tekstVoor('unsubscribedAll')}</p>`
            : prefs.herinneringen_uit
              ? html`<p class="stand">${tekstVoor('remindersOff')}</p>`
              : ''
        }
        ${paused ? html`<p class="stand">${htmlVoor('mailPausedUntil', day(String(prefs.snooze_tot)))}</p>` : ''}
        <form method="post" action="/mailinstellingen" class="formulier">
          ${error ? html`<p class="fout" role="alert">${error}</p>` : ''}
          <fieldset class="keuze mailkeuze">
            <legend>${tekstVoor('campMail')}</legend>
            ${MAILNIVEAUS.map(
              (niveau) =>
                html`<label>
                  <input
                    type="radio"
                    name="niveau"
                    value="${niveau}"
                    ${prefs.niveau === niveau ? 'checked' : ''}
                    required
                  />
                  <span>
                    ${tekstVoor(MAIL_LABELS[niveau])}${niveau === 'alles' ? html`<small class="hint">${tekstVoor('allMailHint')}</small>` : ''}
                  </span>
                </label>`,
            )}
          </fieldset>
          ${
            prefs.afgemeld
              ? html`<div class="keuze">
                  <label
                    ><input type="checkbox" name="hervatten" value="ja" />
                    ${tekstVoor('reenableMail')}</label
                  >
                </div>`
              : ''
          }
          ${
            paused
              ? html`<div class="keuze">
                  <label
                    ><input type="checkbox" name="pauze_stoppen" value="ja" />
                    ${tekstVoor('endPause')}</label
                  >
                </div>`
              : ''
          }
          <button type="submit" class="knop">${tekstVoor('saveMailSettings')}</button>
        </form>`,
      error ? 422 : 200,
    );
  };
  const selfMailPath = '/mijn-mailinstellingen';
  page('GET', mailPath, async (c) => {
    const me = huidigePersoon();
    if (!me) return toLogin(c, mailPath);
    const res = await ask(me, 'GET', selfMailPath);
    return res.status === 200 ? mailSettings(c, me, res.body) : toLogin(c, mailPath);
  });
  app.use(
    mailPath,
    bodyLimit({
      maxSize: MAX_LINK_FORM_BYTES,
      onError: (c) =>
        layout(c, tekstVoor('tooLarge'), null, html`<h1>${tekstVoor('formTooLarge')}</h1>`, 422),
    }),
  );
  page('POST', mailPath, async (c) => {
    const me = huidigePersoon();
    if (!me) return loggedOut(c, mailPath);
    if (!sameOrigin(c)) return crossSite(c, me);
    const form = await c.req.parseBody({ all: true });
    const res = await ask(me, 'PATCH', selfMailPath, {
      niveau: form.niveau,
      hervatten: form.hervatten === 'ja',
      pauze_stoppen: form.pauze_stoppen === 'ja',
    });
    if (res.status === 200) return c.redirect(`${mailPath}?opgeslagen=1`, 303);
    if (res.status === 401) return loggedOut(c, mailPath);
    const prefs = await ask(me, 'GET', selfMailPath);
    return prefs.status === 200
      ? mailSettings(c, me, prefs.body, tekstVoor('chooseMail'))
      : loggedOut(c, mailPath);
  });

  // ------------------------------------------------------------- links in een mail
  //
  // The exception to "a thin layer over the API as that person": nobody is logged in here.
  // The signed link (maillinks.ts) is the authority, for one person and one thing: pausing
  // their reminders or stopping their mail. GET only shows a page with a button, so a mail
  // scanner that opens links changes nothing. The POST needs no Origin: a mail client's
  // one-click unsubscribe (RFC 8058, List-Unsubscribe-Post) comes from no page at all, and the
  // token is the proof. A link that does not check out (forged, expired, for something else,
  // for a person who is gone) changes nothing and gets the same page.

  /** The person the link in this request is for; null when it does not check out. */
  const linkPerson = (c: Context, doel: Doel) => {
    const id = verifyLink(linkSecret, doel, c.req.query('t'), clock());
    const person = id && linkPersoon(db, id);
    if (person) {
      const verzoek = taalOpVerzoek.getStore();
      if (verzoek) verzoek.taal = profieltaal(person);
    }
    return person || null;
  };

  const badLink = (c: Context) =>
    layout(
      c,
      tekstVoor('unknownLink'),
      null,
      html`<h1>${tekstVoor('linkInvalid')}</h1>
        <p>${htmlVoor('linkInvalidDetail', EIGENAAR)}</p>
        <p><a href="/">${tekstVoor('toTasks')}</a></p>`,
      404,
    );

  const linkAction = (doel: Doel, token: string) => `/m/${doel}?t=${encodeURIComponent(token)}`;

  page('GET', '/m/pauzeren', (c) => {
    const person = linkPerson(c, 'pauzeren');
    if (!person) return badLink(c);
    const token = c.req.query('t') ?? '';
    return layout(
      c,
      tekstVoor('pauseTitle'),
      null,
      html`<h1>${tekstVoor('pauseHeading')}</h1>
        <p>${htmlVoor('pauseDetail', EIGENAAR)} ${tekstVoor('inboxMailHint')}</p>
        ${
          person.snooze_tot && String(person.snooze_tot) >= today()
            ? html`<p class="stand">
                ${htmlVoor('alreadyPausedUntil', day(String(person.snooze_tot)))}
              </p>`
            : ''
        }
        <form method="post" action="${linkAction('pauzeren', token)}" class="formulier">
          <fieldset class="keuze">
            <legend>${tekstVoor('howLong')}</legend>
            ${PAUZES.map(
              (n, i) =>
                html`<label
                  ><input type="radio" name="dagen" value="${n}" ${i === 0 ? 'checked' : ''} />
                  ${htmlVoor('pauseOption', n === 7 ? tekstVoor('oneWeek') : tekstVoor('twoWeeks'), day(addDays(today(), n)))}</label
                >`,
            )}
          </fieldset>
          <button type="submit" class="knop">${tekstVoor('pause')}</button>
        </form>`,
      200,
    );
  });

  page('POST', '/m/pauzeren', async (c) => {
    const person = linkPerson(c, 'pauzeren');
    if (!person) return badLink(c);
    const form = await c.req.parseBody();
    const dagen = Number(form.dagen);
    if (!(PAUZES as readonly number[]).includes(dagen))
      return layout(
        c,
        tekstVoor('pauseTitle'),
        null,
        html`<h1>${tekstVoor('pauseTitle')}</h1>
          <p>${tekstVoor('choosePauseLength')}</p>
          <p>
            <a href="${linkAction('pauzeren', c.req.query('t') ?? '')}">${tekstVoor('back')}</a>
          </p>`,
        404,
      );
    const vandaag = today();
    const tot = tx(db, () =>
      pause(
        { db, now: clock().toISOString(), actor: `persoon:${person.id}` },
        Number(person.id),
        addDays(vandaag, dagen),
        vandaag,
      ),
    );
    return layout(
      c,
      tekstVoor('paused'),
      null,
      html`<h1>${tekstVoor('paused')}</h1>
        <p>${htmlVoor('pauseConfirmed', day(tot))}</p>
        <p><a href="/">${tekstVoor('toTasks')}</a></p>`,
      200,
    );
  });

  page('GET', '/m/afmelden', (c) => {
    const person = linkPerson(c, 'afmelden');
    if (!person) return badLink(c);
    if (person.afgemeld_op)
      return layout(
        c,
        'Afgemeld',
        null,
        html`<h1>${tekstVoor('alreadyUnsubscribed')}</h1>
          <p>
            ${tekstVoor('unsubscribedDetail')}
            <a href="/mailinstellingen">${tekstVoor('mailSettings')}</a>.
          </p>`,
        200,
      );
    const token = c.req.query('t') ?? '';
    const pauze = signLink(linkSecret, 'pauzeren', Number(person.id), clock());
    return layout(
      c,
      tekstVoor('unsubscribe'),
      null,
      html`<h1>${tekstVoor('unsubscribeHeading')}</h1>
        <p>${htmlVoor('unsubscribeHint', EIGENAAR)}</p>
        <form method="post" action="${linkAction('afmelden', token)}" class="formulier">
          <button type="submit" class="knop">${tekstVoor('unsubscribe')}</button>
        </form>
        <p>
          ${tekstVoor('preferPause')}
          <a href="${linkAction('pauzeren', pauze)}">${tekstVoor('pauseReminders')}</a>.
        </p>`,
      200,
    );
  });

  page('POST', '/m/afmelden', (c) => {
    const person = linkPerson(c, 'afmelden');
    if (!person) return badLink(c);
    tx(db, () =>
      unsubscribe(
        { db, now: clock().toISOString(), actor: `persoon:${person.id}` },
        Number(person.id),
      ),
    );
    return layout(
      c,
      'Afgemeld',
      null,
      html`<h1>${tekstVoor('unsubscribed')}</h1>
        <p>
          ${tekstVoor('unsubscribedDetail')}
          <a href="/mailinstellingen">${tekstVoor('mailSettings')}</a>.
        </p>`,
      200,
    );
  });

  return app;
}

/** The stylesheet's content hash, for its URL (computed on first use: CSS is defined below). */
let cssHash = '';
const cssVersion_ = () => (cssHash ||= createHash('sha256').update(CSS).digest('hex').slice(0, 10));

/**
 * A refusal outside the pages (the login callback) as a page: same look and headers as the
 * pages, the API's one line as the text, and a way back.
 */
export function refusalPage(c: Context, status: number, message: string) {
  const titel = status === 403 ? 'Geen toegang' : 'Inloggen mislukt';
  const tekst = message.charAt(0).toUpperCase() + message.slice(1) + '.';
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('Cache-Control', 'no-store');
  return c.html(
    html`<!doctype html>
      <html lang="nl">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="robots" content="noindex, nofollow" />
          <title>${titel} · Camp</title>
          <link rel="stylesheet" href="/stijl.css?v=${cssVersion_()}" />
          <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        </head>
        <body>
          <header class="kop"><a class="merk" href="/">Camp</a></header>
          <main>
            <h1>${titel}</h1>
            <p>${tekst}</p>
            <p><a href="/">Naar de startpagina</a></p>
          </main>
        </body>
      </html>`,
    status as 401 | 403,
  );
}

// A tent, for "setting up camp" (camp.dreamkit.eu), in the accent colour of the stylesheet.
const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
<rect width="32" height="32" rx="7" fill="#1c2d6e"/>
<path d="M16 6 27 25H5z" fill="#fff"/><path d="M16 14 20.5 25h-9z" fill="#1c2d6e"/>
</svg>
`;
