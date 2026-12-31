// The start page (architectuur § Webpagina's): the work first, then the recent activity.
//
// Everyone but the eigenaar starts with "Dit ligt bij jou" (SAM-141): what someone waits for from
// this person now, by the question of the task or else its title, the most urgent first. Under it
// what they answered, per maker who has it now. The eigenaar keeps "Wacht op jou" (SAM-19) on top.
// Whose turn it is comes from the API (`aan_zet`, domein/aan-zet.ts); this page only groups.
//
// Like every page it reads through the access layer, as the person (web.ts).
import { html } from 'hono/html';
import type { Context } from 'hono';
import type { kopijVoor } from '../taal/kopij.ts';
import type { Db } from '../opslag/db.ts';
import { leesbareVerwijzingen } from '../blocks/verwijzing.ts';
import { owner as ownerPerson } from '../domein/people.ts';
import { makerOf } from '../meldingen/meldingen.ts';
import { werkVersiePad } from './pagina-opslaan.ts';
import type { werkidentiteit } from './werkidentiteit.ts';
import type { Answer, Html, Person } from './web.ts';

type Json = any;
type Kopij = ReturnType<typeof kopijVoor>;

type Deps = {
  db: Db;
  identiteit: ReturnType<typeof werkidentiteit>;
  huidigePersoon: () => Person | null;
  ask: (p: Person, method: string, path: string, json?: unknown) => Promise<Answer>;
  layout: (c: Context, title: string, me: Person | null, body: Html) => Promise<Response>;
  notFoundPage: (c: Context, me: Person | null) => Promise<Response>;
  inlogkaart: (titel: string, zin: string, terug: string) => Html;
  tekstVoor: Kopij['tekst'];
  htmlVoor: Kopij['html'];
  overzichtslink: (href: string, titel: string, meta?: Html | string) => Html;
  deadline: (t: Json) => Html | string;
  day: (iso: string) => Html;
  weekdag: (iso: string) => Html;
  moment: (iso: string) => Html;
  reactieMoment: (iso: string) => Html;
  paginaStatus: (b: Json) => Html | string;
  neemUitstelOver: (t: Json, overzicht?: boolean) => Html;
  wie: (leden: Map<number, string>) => (actor: string) => string;
};

/** The most urgent first: by deadline, without one last, then the oldest. */
const dringendst = (a: Json, b: Json) =>
  (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999') ||
  a.aangemaakt.localeCompare(b.aangemaakt);

export function startpagina(deps: Deps) {
  const { db, identiteit, huidigePersoon, ask, layout, notFoundPage, inlogkaart } = deps;
  const { tekstVoor, htmlVoor, overzichtslink, deadline, day, weekdag, moment } = deps;
  const { reactieMoment, paginaStatus, neemUitstelOver, wie } = deps;
  // Without any project the person filter answers "unknown": then there is nothing.
  const list = (a: Answer | null): Json[] => (a?.status === 200 ? a.body : []);
  const rijen = (items: Html[]) =>
    html`<ul class="overzichtsrijen" role="list">
      ${items.map((item) => html`<li>${item}</li>`)}
    </ul>`;

  return async (c: Context) => {
    const me = huidigePersoon();
    if (!me)
      return layout(
        c,
        tekstVoor('welcome'),
        null,
        inlogkaart('Camp', tekstVoor('welcomeDetail'), '/'),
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
      ask(me, 'GET', '/taken'),
      ask(me, 'GET', '/persoonlijke-concepten'),
      ask(me, 'GET', '/werkversies'),
    ]);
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
    const projectNaam = (item: Json) => names.get(item.project) ?? item.project;

    const activeSlugs = new Set(active.map((p) => p.slug));
    const activity = list(paginas)
      .filter((b) => activeSlugs.has(b.project) && matches(b))
      .map((b) => {
        const comment = b.laatste_reactie?.tijd >= b.gewijzigd ? b.laatste_reactie : null;
        return { b, comment, time: comment?.tijd ?? b.gewijzigd };
      })
      .sort((a, b) => b.time.localeCompare(a.time) || a.b.id.localeCompare(b.b.id))
      .slice(0, 8);

    const mine = list(taken).filter(matches);
    const allOpen = list(open).filter(matches);
    // The maker of a task gets the answers to it back here too; the eigenaar reads those in
    // "Wacht op jou".
    const mijnBeurt = (t: Json) =>
      (t.aan_zet === 'toegewezene' && t.toegewezen_aan?.id === me.persoon) ||
      (!isEigenaar && t.aan_zet === 'maker' && t.maker === me.actor);
    const bijMij = allOpen.filter(mijnBeurt).sort(dringendst);
    const beantwoord = mine.filter((t) => t.aan_zet === 'maker' && !mijnBeurt(t));

    // Names of makers and writers, per project that needs them.
    const naamIn = new Map(
      await Promise.all(
        [
          ...new Set<string>([
            ...activity.filter((row) => row.b.laatste_reactie).map(({ b }) => b.project),
            ...beantwoord.map((t) => t.project),
          ]),
        ].map(async (slug) => {
          const members = await ask(me, 'GET', '/projecten/' + slug + '/leden');
          return [
            slug,
            wie(new Map(list(members).map((person) => [person.id, person.naam]))),
          ] as const;
        }),
      ),
    );

    /** What a row says: the question of the task, or its title. */
    const vraagVan = (t: Json): string =>
      t.vraag ? leesbareVerwijzingen(t.vraag, tekstVoor('referenceUnavailable')) : t.titel;
    const taakRij = (t: Json) =>
      overzichtslink(`/t/${t.id}`, vraagVan(t), html`${projectNaam(t)} · ${deadline(t)}`);
    /** A task back with its maker: by its title, with what the assignee did. */
    const terugRij = (t: Json) => {
      const [sleutel, anker] =
        t.status === 'klaar_gemeld'
          ? (['reportedBy', 'afhandelen-kop'] as const)
          : t.uitstel
            ? (['extensionAskedBy', 'uitstel'] as const)
            : (['answerFrom', 'reacties'] as const);
      return overzichtslink(
        `/t/${t.id}#${anker}`,
        t.titel,
        html`${tekstVoor(sleutel, t.toegewezen_aan?.naam ?? tekstVoor('nobody'))} ·
        ${projectNaam(t)} · ${deadline(t)}`,
      );
    };
    const beantwoordRij = (t: Json) =>
      overzichtslink(
        `/t/${t.id}`,
        vraagVan(t),
        html`${htmlVoor(
          t.status === 'klaar_gemeld'
            ? 'reportedOn'
            : t.uitstel
              ? 'extensionAskedOn'
              : 'youAnsweredOn',
          weekdag(t.aan_zet_sinds),
        )}
        · ${projectNaam(t)}`,
      );
    const perMaker = new Map<string, Json[]>();
    for (const t of beantwoord) {
      const naam = naamIn.get(t.project)!(t.maker);
      perMaker.set(naam, [...(perMaker.get(naam) ?? []), t]);
    }

    // What waits for the owner: a task reported done, a request for more time, and an open task
    // that is with its maker or whose newest comment is not his (nor his agents'). A report of an
    // agent does not take an answered task away here.
    const wachtOpJou = () => {
      const owner = Number(eigenaar!.id);
      const sub = (title: string, items: Json[], anchor: string) =>
        items.length
          ? html`<h3>${title}</h3>
              ${rijen(
                items.map((t) =>
                  overzichtslink(
                    `/t/${t.id}#${anchor}`,
                    t.titel,
                    html`${t.toegewezen_aan?.naam ?? tekstVoor('nobody')} · ${projectNaam(t)} ·
                    ${deadline(t)}`,
                  ),
                ),
              )}`
          : '';
      const klaar = allOpen.filter((t) => t.status === 'klaar_gemeld');
      const uitstel = allOpen.filter((t) => t.uitstel);
      const vragen = allOpen.filter(
        (t) =>
          t.status === 'open' &&
          !t.uitstel &&
          ((t.aan_zet === 'maker' && t.toegewezen_aan?.id !== owner) ||
            (typeof t.laatste_reactie_van === 'string' &&
              makerOf(t.laatste_reactie_van, owner) !== owner)),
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
                          htmlVoor('projectNewDate', projectNaam(t), day(t.uitstel.deadline)),
                        )}
                        <div class="uitstel-inhoud">
                          <p>${t.uitstel.tekst}</p>
                          <div class="acties">
                            ${neemUitstelOver(t, true)}
                            <a class="knop dreamkit-button" href="/t/${t.id}#uitstel-antwoord"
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
    };

    const gesloten = mine.filter((t) => t.status === 'afgerond' || t.status === 'vervallen');
    const eigenConcepten = [
      ...list(prive),
      ...list(werk).map((b): Json => ({ ...b, werk: true })),
    ].filter(matches);
    const projects = active.filter((p) => !project || p.slug === project);
    const archief = list(projecten).filter((p) => p.status === 'gearchiveerd');

    const werkKolom = html`<div class="werkbalk" id="mijn-werk">
      ${isEigenaar ? wachtOpJou() : ''}
      <section id="bij-jou" aria-labelledby="bij-jou-kop">
        <h2 id="bij-jou-kop">${tekstVoor(isEigenaar ? 'toDo' : 'withYou')}</h2>
        ${
          bijMij.length
            ? rijen(bijMij.map((t) => (t.aan_zet === 'maker' ? terugRij(t) : taakRij(t))))
            : html`<p>${tekstVoor(beantwoord.length ? 'nothingWithYou' : 'noOpenTasks')}</p>`
        }
      </section>
      ${
        perMaker.size
          ? html`<section id="beantwoord">
              ${[...perMaker].map(
                ([naam, items]) =>
                  html`<h2>${tekstVoor('answeredNowWith', naam)}</h2>
                    ${rijen(items.map(beantwoordRij))}`,
              )}
            </section>`
          : ''
      }
      ${
        alle && gesloten.length
          ? html`<section id="gesloten">
              <h2>${tekstVoor('completedOrCancelled')}</h2>
              ${rijen(gesloten.map(taakRij))}
            </section>`
          : ''
      }
      <p class="werkfilter">
        <a href="${homeUrl(!alle)}">${tekstVoor(alle ? 'showOpenOnly' : 'showClosedToo')}</a>
      </p>
      ${
        eigenConcepten.length
          ? html`<section>
              <h2>${tekstVoor('privateDrafts')}</h2>
              ${rijen(
                eigenConcepten.map((b) =>
                  overzichtslink(
                    b.werk ? werkVersiePad(b, me.persoon, identiteit) : `/c/${b.id}`,
                    b.titel || tekstVoor('workUntitled'),
                    html`${projectNaam(b)}${b.gedeeld ? html` · ${tekstVoor('published')}` : ''}`,
                  ),
                ),
              )}
            </section>`
          : ''
      }
      ${
        projects.length
          ? html`<section class="projecten">
              <h2>${tekstVoor('homeProjects')}</h2>
              ${rijen(projects.map((p) => overzichtslink(`/p/${p.slug}`, p.naam)))}
            </section>`
          : ''
      }
    </div>`;

    const activiteitRij = ({ b, comment, time }: Json) =>
      html`<li>
        <a
          class="overzichtslink activiteit-rij"
          href="/b/${b.id}${comment ? '#' + comment.anker : ''}"
          aria-labelledby="activiteit-${b.id}"
        >
          <div>
            <p class="activiteit-meta">
              <span>${projectNaam(b)}</span>
              ${comment ? reactieMoment(time) : moment(time)}
            </p>
            <span class="overzichtstitel" id="activiteit-${b.id}">${b.titel}</span>
            <p class="overzicht-meta">
              ${comment ? tekstVoor('homeComment', naamIn.get(b.project)!(comment.auteur)) : tekstVoor(b.gewijzigd === b.aangemaakt ? 'homeCreated' : 'homeChanged')}${paginaStatus(b)}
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
                  >${tekstVoor('homeComment', naamIn.get(b.project)!(b.laatste_reactie.auteur))} ·
                  ${reactieMoment(b.laatste_reactie.tijd)}</span
                >
              </a>`
            : ''
        }
      </li>`;

    return layout(
      c,
      tekstVoor('dashboard'),
      me,
      html`<div class="overzicht">
        <header class="overzicht-kop">
          <h1 class="dreamkit-title">${tekstVoor('dashboard')}</h1>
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
                  <button class="knop dreamkit-button" type="submit">
                    ${tekstVoor('filterProject')}
                  </button>
                </form>`
              : ''
          }
        </header>
        <div class="kolommen startkolommen">
          ${werkKolom}
          <section class="activiteit" aria-labelledby="recente-activiteit">
            <h2 id="recente-activiteit">${tekstVoor('activity')}</h2>
            ${
              activity.length
                ? html`<ol class="activiteiten" role="list">
                    ${activity.map(activiteitRij)}
                  </ol>`
                : html`<p>${tekstVoor('noActivity')}</p>`
            }
          </section>
        </div>
        ${
          archief.length
            ? html`<details class="geschiedenis">
                <summary>${tekstVoor('archivedProjects')}</summary>
                ${rijen(archief.map((p) => overzichtslink(`/p/${p.slug}`, p.naam)))}
              </details>`
            : ''
        }
      </div>`,
    );
  };
}
