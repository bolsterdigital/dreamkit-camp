import { bronLezers } from './publiek-formulier.ts';
import { randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import { html } from 'hono/html';
import type { kopijVoor } from '../taal/kopij.ts';
import { DEELNEMER_SOORTEN, paginaWeigering, type Rol } from '../toegang/access.ts';
import { PAGINA_SOORTEN } from '../domein/paginas.ts';
import { MAX_SCREENSHOTS, SCREENSHOT_MIB } from '../opslag/bijlagen.ts';
import type { Lezer, TaakView } from '../blocks/index.ts';
import type { Answer, FormStaat, Html, Person } from './web.ts';
import { paginaFormulier, zelfdePaginaInvoer, type PaginaInvoer } from './pagina-formulier.ts';
import { bijlagenSectie } from './bijlagen.ts';
import { werkUuid, type werkidentiteit } from './werkidentiteit.ts';
import { geweigerdeSoort, nieuweSchrijfroute } from './nieuwe-schrijfroute.ts';
type Deps = {
  identiteit: ReturnType<typeof werkidentiteit>;
  ask: (p: Person, method: string, path: string, json?: unknown) => Promise<Answer>;
  layout: (c: Context, title: string, me: Person, body: Html, status?: number) => Promise<Response>;
  loggedOut: (c: Context, terug: string) => Response | Promise<Response>;
  notFoundPage: (c: Context, me: Person) => Response | Promise<Response>;
  forbiddenPage: (
    c: Context,
    me: Person,
    reden: string,
    terug: string,
  ) => Response | Promise<Response>;
  tekstVoor: ReturnType<typeof kopijVoor>['tekst'];
  htmlVoor: ReturnType<typeof kopijVoor>['html'];
  soortLabel: (s: string) => string;
  renderTekst: (
    tekst: string,
    klaarAls: string | undefined,
    lezer: Lezer,
  ) => Promise<(Html | string)[]>;
  lezerVoor: (
    me: Person,
    project: string,
    taken: TaakView[],
    bijlagen?: Lezer['bijlagen'],
  ) => Lezer;
  voorbeeldSectie: (rendered: (Html | string)[]) => Html;
};
export function schrijfschermen({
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
}: Deps) {
  /** The edit page of a page; with `staat`, a form that came back. */
  const bewerkPagina = async (c: Context, me: Person, id: string, staat: FormStaat = {}) => {
    const pagina = await ask(me, 'GET', `/paginas/${id}`);
    if (pagina.status === 401) return loggedOut(c, `/b/${id}/bewerken`);
    if (pagina.status !== 200) return notFoundPage(c, me);
    const b = pagina.body;
    const project = await ask(me, 'GET', `/projecten/${b.project}`);
    if (project.status !== 200) return notFoundPage(c, me);
    if (project.body.status !== 'actief') return notFoundPage(c, me);
    const weigering = paginaWeigering(project.body.rol as Rol, me.actor, b, {});
    if (weigering) return forbiddenPage(c, me, weigering, `/b/${id}`);

    // A failed save keeps the exact revision submitted. A separate recovery action
    // names the revision that the writer has compared.
    const typed = staat.invoer;
    const lijst = await ask(me, 'GET', `/werkversies?bron=${id}`);
    if (lijst.status !== 200) return notFoundPage(c, me);
    const pad = `/b/${id}/bewerken`;
    const gevraagd = c.req.query('werk');
    const gevraagdId = typed?.werk ?? gevraagd;
    const actiefId = lijst.body[0]?.id;
    const actief = actiefId ? await ask(me, 'GET', `/werkversies/${actiefId}`) : undefined;
    const werk = actief?.status === 200 && !actief.body.gedeeld_id ? actief.body : undefined;
    const bestaand =
      gevraagdId && werkUuid.test(gevraagdId)
        ? gevraagdId === actiefId
          ? actief
          : await ask(me, 'GET', `/werkversies/${gevraagdId}`)
        : undefined;
    const eigen = bestaand?.status === 200 && bestaand.body.bron === id;
    const afgesloten = eigen && !!bestaand.body.gedeeld_id;
    const voorlopig =
      gevraagdId &&
      bestaand?.status === 404 &&
      identiteit.geldig(me.persoon, pad, gevraagdId, c.req.query('werkbewijs'));
    if (typed && Number(typed.revisie ?? 0) > 0 && !eigen) return notFoundPage(c, me);
    // Foreign and unknown URL hints both need a fresh identity unless this
    // writer received the provisional ID for this very source.
    const herstelWerkId = werk?.id ?? (voorlopig ? gevraagdId : randomUUID());
    const werkId = typed && (eigen || voorlopig) ? gevraagdId! : herstelWerkId;
    const bewaard: PaginaInvoer = {
      titel: werk?.titel ?? b.titel,
      tekst: werk?.tekst ?? b.tekst,
      klaar_als: werk?.klaar_als ?? b.klaar_als,
      soort: b.soort,
      gewijzigd: werk?.basis ?? String(b.gewijzigd),
    };
    const invoer = typed ? { ...typed, soort: b.soort } : bewaard;
    const revisie = Number(typed?.revisie ?? werk?.revisie ?? 0);
    const werkConflict = !!werk && (werk.revisie !== revisie || werk.id !== werkId);
    const conflict =
      staat.conflict ||
      (!!typed && afgesloten) ||
      werkConflict ||
      (!!werk && werk.basis !== b.gewijzigd) ||
      (!!typed && invoer.gewijzigd !== bewaard.gewijzigd);
    const voorbeeld =
      staat.voorbeeld &&
      (await renderTekst(
        invoer.tekst,
        invoer.klaar_als,
        lezerVoor(
          me,
          b.project,
          b.taken,
          werk
            ? { pagina: werk.id, bestanden: werk.bijlagen ?? [], werk: true }
            : { pagina: id, bestanden: b.bijlagen ?? [] },
        ),
      ));
    const fout = conflict ? undefined : staat.fout;
    const lezerstekst = bronLezers(b, project.body.leden, tekstVoor);

    return layout(
      c,
      tekstVoor('editTitle', b.titel),
      me,
      html` ${html`<p class="meta" data-bronlezers>${lezerstekst}</p>`}
      ${
        conflict
          ? html`<details class="huidige" open>
              <summary>${tekstVoor('currentPage')} · ${lezerstekst}</summary>
              <p class="meta">${htmlVoor('showTitle', b.titel)}</p>
              <p>${tekstVoor('kind')}: ${soortLabel(b.soort)}</p>
              <pre>${b.tekst}</pre>
              <p class="meta">${tekstVoor('showDoneWhen')}</p>
              <pre>${b.klaar_als ?? ''}</pre>
            </details>`
          : ''
      }
      ${
        conflict && werk
          ? html`<details class="huidige" open>
              <summary>${tekstVoor('currentPage')} · ${tekstVoor('editorPrivate')}</summary>
              <p>${werk.titel}</p>
              <p>${tekstVoor('kind')}: ${soortLabel(werk.soort)}</p>
              <pre>${werk.tekst}</pre>
              <p>${tekstVoor('doneWhen')}</p>
              <pre>${werk.klaar_als}</pre>
            </details>`
          : ''
      }
      ${voorbeeld ? voorbeeldSectie(voorbeeld) : ''}
      ${paginaFormulier(
        {
          bewaar: {
            persoon: me.persoon,
            id: werkId,
            werkbewijs:
              werkId !== werk?.id && !(eigen && werkId === gevraagdId)
                ? identiteit.bewijs(me.persoon, pad, werkId)
                : undefined,
            revisie,
            publiek: b.status === 'concept' && (!werk || werk.bewaardBijBeheerders),
            beheerdersConcept: b.status === 'concept',
            bevestigdVerzoek: werk?.bevestigdVerzoek,
            basis: invoer.gewijzigd,
            bronBasis: String(b.gewijzigd),
            bronInvoer: {
              titel: b.titel,
              soort: b.soort,
              tekst: b.tekst,
              klaar_als: b.klaar_als,
              status: b.status,
              lezerstekst,
            },
            herstelId:
              gevraagd && werkUuid.test(gevraagd) && gevraagd !== werkId ? gevraagd : undefined,
            teruggestuurd: !!typed,
            antwoordVerzoek: typed?.verzoek,
            onbevestigd: !!typed && (!werk || werkConflict || !zelfdePaginaInvoer(invoer, bewaard)),
            conflict,
          },
          conflictKeuze: conflict
            ? {
                id: herstelWerkId,
                revisie: Number(werk?.revisie ?? 0),
                basis: String(b.gewijzigd),
                nieuweBasis: !werk && !afgesloten,
              }
            : undefined,
          project: b.project,
          projectNaam: project.body.naam,
          soort: b.soort,
          publiek: b.publiek?.modus === 'personen' ? 'personen' : b.status,
          pagina: werk
            ? { id: werk.id, bijlagen: werk.bijlagen ?? [], werk: true }
            : { id: b.id, bijlagen: b.bijlagen ?? [] },
          action: `/b/${b.id}/bewerken`,
          voorbeeld: `/b/${b.id}/voorbeeld`,
          annuleren: `/b/${b.id}`,
          invoer,
          fout,
          veld: staat.veld,
          kanPubliceren:
            b.status === 'concept' &&
            project.body.status === 'actief' &&
            project.body.rol === 'beheerder',
          klaarAls:
            staat.veld === 'klaar_als' ||
            !!invoer.klaar_als ||
            b.soort === 'briefing' ||
            b.soort === 'plan' ||
            'herstel',
        },
        tekstVoor,
        soortLabel,
      )}${werk ? bijlagenSectie(`/w/${werk.id}`, werk.bijlagen ?? [], false, { mib: SCREENSHOT_MIB.deelnemer, aantal: MAX_SCREENSHOTS }, tekstVoor, 'prive-formulier') : ''}`,
      staat.status ?? 200,
    );
  };

  /** The page for a new page in this project; with `staat`, a form that came back. */
  const nieuwePagina = async (c: Context, me: Person, slug: string, staat: FormStaat = {}) => {
    const project = await ask(me, 'GET', `/projecten/${slug}`);
    if (project.status === 401) return loggedOut(c, `/p/${slug}/nieuw`);
    if (project.status !== 200) return notFoundPage(c, me);
    const p = project.body;
    if (p.status !== 'actief') return notFoundPage(c, me);
    const deelnemer = p.rol === 'deelnemer';
    const pad = `/p/${slug}/nieuw`;
    const gevraagd = c.req.query('werk');
    const gevraagdId = staat.invoer?.werk ?? staat.huidigWerk?.id ?? gevraagd;
    if (gevraagdId && !werkUuid.test(gevraagdId)) return notFoundPage(c, me);
    const route = await nieuweSchrijfroute(
      ask,
      identiteit,
      me,
      slug,
      deelnemer,
      gevraagdId,
      c.req.query('werkbewijs'),
      staat.invoer?.klaar_als !== undefined || Number(staat.invoer?.revisie ?? 0) > 0,
    );
    const { werk, klad: huidigeKlad, persoonlijk } = route;
    if (route.ontoegankelijkWerk || (staat.invoer && route.ongeldigBewijs))
      return notFoundPage(c, me);
    const werkbewijs = werk && identiteit.bewijs(me.persoon, `${pad}#bewaard`, werk.id);
    if (werk && c.req.method === 'GET' && c.req.query('werkbewijs') !== werkbewijs) {
      const query = new URLSearchParams(c.req.query());
      query.set('werk', werk.id);
      query.set('werkbewijs', werkbewijs);
      return c.redirect(`${pad}?${query}`, 303);
    }
    const soorten: readonly string[] = (
      persoonlijk ? ['notitie', 'idee'] : deelnemer ? DEELNEMER_SOORTEN : PAGINA_SOORTEN
    ).filter((s) => s !== 'verzoek');
    if (huidigeKlad && !staat.invoer) return c.redirect(`/c/${huidigeKlad.id}`, 303);
    if (!werk && !huidigeKlad && Number(staat.invoer?.revisie ?? 0) > 0) return notFoundPage(c, me);
    const sleutel = huidigeKlad
      ? gevraagdId!
      : (werk?.id ?? (gevraagdId && route.voorlopig ? gevraagdId : randomUUID()));
    const afgesloten = !!(werk?.gedeeld_id || huidigeKlad?.gedeeld_id);
    const bewaard: PaginaInvoer = {
      titel: huidigeKlad?.titel ?? werk?.titel ?? '',
      tekst: huidigeKlad?.tekst ?? werk?.tekst ?? '',
      soort: huidigeKlad?.soort ?? werk?.soort,
      klaar_als: werk?.klaar_als,
    };
    const invoer = staat.invoer ?? bewaard;
    const soortGeweigerd = !!staat.invoer && geweigerdeSoort(route, deelnemer, invoer.soort);
    // Never return a select whose submitted kind would silently select a
    // different option. Unknown or unauthorized document identities stay closed.
    const afwijkendeSoort = !!staat.invoer?.soort && !soorten.includes(staat.invoer.soort);
    // Ordinary validation of a new, unsigned form may return its invalid
    // kind for correction. It cannot provide recovery of a named work ID.
    if (afwijkendeSoort && !soortGeweigerd && (gevraagdId || staat.status !== 422))
      return notFoundPage(c, me);
    const revisie = Number(invoer.revisie ?? werk?.revisie ?? 0);
    const conflict =
      afgesloten || staat.conflict || !!huidigeKlad || (!!werk && werk.revisie !== revisie);
    const huidig = huidigeKlad ?? werk;
    const voorbeeld =
      staat.voorbeeld &&
      !soortGeweigerd &&
      (await renderTekst(
        invoer.tekst,
        invoer.klaar_als,
        lezerVoor(
          me,
          slug,
          [],
          werk ? { pagina: werk.id, bestanden: werk.bijlagen ?? [], werk: true } : undefined,
        ),
      ));
    return layout(
      c,
      tekstVoor('newPageIn', p.naam),
      me,
      html` ${afgesloten ? html`<p>${tekstVoor('workClosed')}</p>` : ''}
      ${
        conflict && huidig
          ? html`<details open class="huidige">
              <summary>${tekstVoor('currentPage')}</summary>
              <p>${huidig.titel}</p>
              <p>${tekstVoor('kind')}: ${soortLabel(huidig.soort)}</p>
              <pre>${huidig.tekst}</pre>
              ${
                !persoonlijk
                  ? html`<p>${tekstVoor('doneWhen')}</p>
                      <pre>${huidig.klaar_als ?? ''}</pre>`
                  : ''
              }
            </details>`
          : ''
      }
      ${voorbeeld ? voorbeeldSectie(voorbeeld) : ''}
      ${paginaFormulier(
        {
          bewaar: {
            persoon: me.persoon,
            id: sleutel,
            werkbewijs:
              werkbewijs ??
              (!huidigeKlad
                ? identiteit.bewijs(me.persoon, persoonlijk ? `${pad}#klad` : pad, sleutel)
                : undefined),
            herstelId:
              gevraagd && gevraagd !== sleutel && !route.ongeldigBewijs ? gevraagd : undefined,
            revisie,
            publiek: false,
            teruggestuurd: !!staat.invoer,
            antwoordVerzoek: staat.invoer?.verzoek,
            onbevestigd:
              !!staat.invoer &&
              (!huidig || huidig.revisie !== revisie || !zelfdePaginaInvoer(invoer, bewaard)),
            conflict,
            afgesloten,
            onbekend: !huidig && !!c.req.query('werk'),
            soortGeweigerd,
          },
          conflictKeuze:
            conflict && huidig
              ? {
                  id: huidig.id,
                  revisie: Number(huidig.revisie),
                  ...(afgesloten && { kopie: randomUUID() }),
                }
              : undefined,
          project: slug,
          projectNaam: p.naam,
          pagina: werk ? { id: werk.id, bijlagen: werk.bijlagen ?? [], werk: true } : undefined,
          action: `/p/${slug}/nieuw`,
          voorbeeld: `/p/${slug}/voorbeeld`,
          annuleren: afgesloten ? `/b/${huidig.gedeeld_id}` : `/p/${slug}`,
          invoer,
          fout: staat.fout,
          veld: staat.veld,
          soorten: afwijkendeSoort ? [...soorten, invoer.soort!] : soorten,
          statusKeuze: !deelnemer && !persoonlijk,
          prive: persoonlijk ? 'nieuw' : undefined,
          klaarAls: !persoonlijk,
        },
        tekstVoor,
        soortLabel,
      )}${werk ? bijlagenSectie(`/w/${werk.id}`, werk.bijlagen ?? [], false, afgesloten || soortGeweigerd ? undefined : { mib: SCREENSHOT_MIB.deelnemer, aantal: MAX_SCREENSHOTS }, tekstVoor, afgesloten || soortGeweigerd ? undefined : 'prive-formulier') : ''}`,
      soortGeweigerd ? 422 : (staat.status ?? 200),
    );
  };

  return { bewerkPagina, nieuwePagina };
}
