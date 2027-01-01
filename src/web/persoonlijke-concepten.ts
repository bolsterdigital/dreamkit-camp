import { formulierIds, leesPubliek, publiekFormulier } from './publiek-formulier.ts';
import type { Publiek } from '../domein/publiek.ts';
import { html } from 'hono/html';
import type { Context } from 'hono';
import type { kopijVoor } from '../taal/kopij.ts';
import { beschikbarePaginaVermeldingen } from '../domein/paginas.ts';
import { paginaVermeldingen } from '../blocks/markdown.ts';
import { MAX_SCREENSHOTS, SCREENSHOT_MIB, type Bijlage } from '../opslag/bijlagen.ts';
import { bijlagenSectie } from './bijlagen.ts';
import {
  bevestigdeWerk,
  deelFormulier,
  paginaFormulier,
  zelfdePaginaInvoer,
  type PaginaInvoer,
} from './pagina-formulier.ts';
import type { Answer, Html, Person, FormStaat, WebOptions } from './web.ts';

export const PRIVE_PAGINAS = [
  'GET /c/:id',
  'POST /c/:id',
  'POST /c/:id/delen',
  'POST /c/:id/bijlagen',
  'GET /c/:id/bijlagen/:bijlage',
] as const;
const root = '/persoonlijke-concepten';

type Deps = Pick<WebOptions, 'access' | 'publicUrl' | 'sameOrigin'> & {
  page: (
    method: 'GET' | 'POST',
    path: string,
    handler: (c: Context) => Response | Promise<Response>,
  ) => void;
  huidigePersoon: () => Person | null;
  ask: (p: Person, method: string, path: string, json?: unknown) => Promise<Answer>;
  layout: (c: Context, title: string, me: Person, body: Html, status?: number) => Promise<Response>;
  tekstVoor: ReturnType<typeof kopijVoor>['tekst'];
  soortLabel: (s: string) => string;
  voorbeeld: (
    me: Person,
    project: string,
    id: string,
    bijlagen: Bijlage[],
    tekst: string,
    bevestigen?: boolean,
  ) => Promise<Html>;
  notFoundPage: (c: Context, me: Person | null) => Promise<Response>;
  loggedOut: (c: Context, terug: string) => Response | Promise<Response>;
  crossSite: (c: Context, me: Person) => Response | Promise<Response>;
  antwoordFout: (res: Answer) => string;
  persoonMetAvatar: (id: number, naam: string) => ReturnType<typeof html>;
};

export function priveRoutes({
  page,
  huidigePersoon,
  ask,
  layout,
  tekstVoor,
  soortLabel,
  voorbeeld,
  notFoundPage,
  loggedOut,
  crossSite,
  antwoordFout,
  persoonMetAvatar,
  access,
  publicUrl,
  sameOrigin,
}: Deps) {
  async function scherm(
    c: Context,
    me: Person,
    id: string,
    staat: FormStaat = {},
    delen = false,
    keuze?: Publiek,
    publieksfout = false,
  ) {
    const result = await ask(me, 'GET', `${root}/${id}`);
    if (result.status !== 200) return notFoundPage(c, me);
    const draft = result.body;
    const project = await ask(me, 'GET', `/projecten/${draft.project}`);
    const base = `/c/${id}`;
    if (delen && (project.status !== 200 || project.body.status !== 'actief')) {
      staat = { ...staat, fout: tekstVoor('workShareUnavailable'), status: 403 };
      delen = false;
    }
    const bewaard: PaginaInvoer = {
      soort: draft.soort,
      titel: draft.titel,
      tekst: draft.tekst,
      gewijzigd: String(draft.revisie),
    };
    const invoer = staat.invoer ?? bewaard;
    const conflict = !!draft.gedeeld_id || staat.conflict || invoer.gewijzigd !== bewaard.gewijzigd;
    const history = draft.versies as { revisie: number; titel: string; tekst: string }[];
    const attachments = bijlagenSectie(
      base,
      draft.bijlagen,
      false,
      draft.gedeeld_id || delen
        ? undefined
        : { mib: SCREENSHOT_MIB.deelnemer, aantal: MAX_SCREENSHOTS },
      tekstVoor,
      draft.gedeeld_id || delen ? undefined : 'prive-formulier',
    );
    if (delen && project.status === 200 && !draft.gedeeld_id) {
      const leden = project.body.leden as { id: number; naam: string }[];
      const beschikbaar = beschikbarePaginaVermeldingen(draft.tekst, leden);
      return layout(
        c,
        tekstVoor('privateShare'),
        me,
        html`${draft.kladsleutel ? bevestigdeWerk(draft.kladsleutel, draft.project, draft) : ''}
          ${bevestigdeWerk(id, draft.project, draft)}
          <h1 class="dreamkit-title">${tekstVoor('shareDestination', project.body.naam)}</h1>
          <p>${tekstVoor('editorPrivate')} · ${tekstVoor('privateRevision', draft.revisie)}</p>
          <h2 class="deel-titel">${draft.titel}</h2>
          ${await voorbeeld(me, draft.project, id, draft.bijlagen, draft.tekst, true)}
          ${attachments}
          ${draft.gerichtDelen ? publiekFormulier({ actie: `${base}/delen`, invoer: { titel: '', tekst: '', gewijzigd: String(draft.revisie), verzoek: crypto.randomUUID() }, leden, persoon: me.persoon, keuze, fout: publieksfout }, tekstVoor) : deelFormulier({ action: `${base}/delen`, invoer: { titel: '', tekst: '', gewijzigd: String(draft.revisie), verzoek: crypto.randomUUID() }, leden: beschikbaar.map((lid) => ({ id: Number(lid.id), label: html`${persoonMetAvatar(Number(lid.id), String(lid.naam))}${leden.some((ander) => ander.id !== lid.id && ander.naam === lid.naam) ? ` · #${lid.id}` : ''}` })), ontbreekt: beschikbaar.length < new Set(paginaVermeldingen(draft.tekst).map((m) => m.id)).size }, tekstVoor)}`,
      );
    }
    return layout(
      c,
      tekstVoor('privateDrafts'),
      me,
      html` ${draft.gedeeld_id ? html`<p>${tekstVoor('privateShared')}</p>` : ''}
      ${staat.voorbeeld ? await voorbeeld(me, draft.project, id, draft.bijlagen, invoer.tekst) : ''}
      ${
        conflict
          ? html`<details class="huidige" open>
              <summary>${tekstVoor('currentPage')}</summary>
              <h2>${draft.titel}</h2>
              <p>${tekstVoor('kind')}: ${soortLabel(draft.soort)}</p>
              <pre>${draft.tekst}</pre>
            </details>`
          : ''
      }
      ${paginaFormulier(
        {
          bewaar: {
            persoon: me.persoon,
            id,
            revisie: Number(invoer.gewijzigd),
            publiek: false,
            teruggestuurd: !!staat.invoer,
            antwoordVerzoek: staat.invoer?.verzoek,
            herstelId: draft.kladsleutel ?? undefined,
            herstelPad: draft.kladsleutel ? `/p/${draft.project}/nieuw` : undefined,
            onbevestigd:
              !!staat.invoer &&
              (invoer.gewijzigd !== bewaard.gewijzigd || !zelfdePaginaInvoer(invoer, bewaard)),
            conflict,
            afgesloten: !!draft.gedeeld_id,
          },
          conflictKeuze: conflict
            ? {
                id,
                revisie: Number(draft.revisie),
                ...(draft.gedeeld_id && { kopie: crypto.randomUUID() }),
              }
            : undefined,
          project: draft.project,
          projectNaam: project.status === 200 ? project.body.naam : undefined,
          pagina: { id, bijlagen: draft.bijlagen },
          action: base,
          voorbeeld: base,
          annuleren:
            draft.gedeeld_id && project.status === 200
              ? `/b/${draft.gedeeld_id}`
              : project.status === 200
                ? `/p/${draft.project}`
                : '/',
          invoer,
          fout: staat.fout,
          veld: staat.veld,
          soorten: ['notitie', 'idee'],
          prive: 'bestaand',
          klaarAls: false,
        },
        tekstVoor,
        soortLabel,
      )}
      ${attachments}
      ${history.map(
        (v) =>
          html`<details class="huidige">
            <summary>${tekstVoor('privateRevision', v.revisie)}</summary>
            <h3>${v.titel}</h3>
            <pre>${v.tekst}</pre>
          </details>`,
      )}`,
      staat.status ?? 200,
    );
  }
  for (const [method, suffix, handle] of [
    [
      'GET',
      '',
      async (c: Context, me: Person, id: string) =>
        scherm(c, me, id, {}, c.req.query('delen') === '1'),
    ],
    [
      'POST',
      '',
      async (c: Context, me: Person, id: string) => {
        const form = await c.req.parseBody();
        const invoer = {
          soort: String(form.soort ?? ''),
          titel: String(form.titel ?? ''),
          tekst: String(form.tekst ?? ''),
          gewijzigd: String(form.gewijzigd ?? ''),
          verzoek: typeof form.verzoek === 'string' ? form.verzoek : undefined,
        };
        if (form.prive === 'voorbeeld') return scherm(c, me, id, { invoer, voorbeeld: true });
        let revisie = Number(invoer.gewijzigd || form.revisie);
        let kopie: string | undefined;
        if (typeof form.herstel === 'string') {
          try {
            const keuze = JSON.parse(form.herstel);
            if (keuze?.id !== id) return notFoundPage(c, me);
            revisie = Number(keuze.revisie);
            kopie = keuze.kopie;
          } catch {
            return notFoundPage(c, me);
          }
        }
        const result = await ask(me, 'POST', `${root}/${id}/bewaren`, {
          soort: invoer.soort,
          titel: invoer.titel,
          tekst: invoer.tekst,
          revisie,
          ...(kopie && { kopie }),
          verzoek: typeof form.verzoek === 'string' ? form.verzoek : crypto.randomUUID(),
        });
        if (c.req.header('Accept') === 'application/json') {
          if (result.status !== 200) {
            const huidig =
              result.status === 409 ? await ask(me, 'GET', `${root}/${id}`) : undefined;
            return c.json(
              { error: result.body.error, ...(huidig?.status === 200 && { huidig: huidig.body }) },
              result.status as 404 | 409 | 422,
            );
          }
          return c.json({
            id: result.body.id,
            revisie: result.body.revisie,
            pad: `/c/${result.body.id}`,
            prive: true,
            data: { titel: result.body.titel, tekst: result.body.tekst, soort: result.body.soort },
          });
        }
        if (result.status === 200)
          return form.prive === 'delen' && !kopie
            ? scherm(c, me, id, {}, true)
            : c.redirect(`/c/${result.body.id}`, 303);
        return scherm(c, me, id, {
          invoer,
          fout: antwoordFout(result),
          veld: result.veld,
          status: result.status,
          conflict: result.status === 409,
        });
      },
    ],
    [
      'POST',
      '/delen',
      async (c: Context, me: Person, id: string) => {
        const form = await c.req.parseBody({ all: true });
        if (form.delen === 'annuleren') return c.redirect(`/c/${id}`, 303);
        const deelFout = async (result: Answer) => {
          const draft = await ask(me, 'GET', `${root}/${id}`);
          if (draft.status !== 200) return notFoundPage(c, me);
          const bevestigd =
            draft.body.versies.find(
              (v: { revisie: number }) => v.revisie === Number(form.gewijzigd),
            ) ?? draft.body;
          return scherm(c, me, id, {
            invoer:
              typeof form.verzoek === 'string'
                ? {
                    titel: bevestigd.titel,
                    tekst: bevestigd.tekst,
                    soort: bevestigd.soort,
                    gewijzigd: String(form.gewijzigd),
                    verzoek: form.verzoek,
                  }
                : undefined,
            fout: antwoordFout(result),
            veld: result.veld,
            status: result.status,
            conflict: result.status === 409,
          });
        };
        let publiek: Publiek | undefined;
        if (form.delen === 'lezers' || form.delen === 'bevestigd') {
          const draft = await ask(me, 'GET', `${root}/${id}`);
          if (draft.status !== 200 || !draft.body.gerichtDelen) return notFoundPage(c, me);
          const project = await ask(me, 'GET', `/projecten/${draft.body.project}`);
          if (project.status !== 200) return notFoundPage(c, me);
          if (Number(form.gewijzigd) !== draft.body.revisie)
            return deelFout({ status: 409, body: { error: tekstVoor('workConflict') } });
          publiek = leesPubliek(form, project.body.leden, me.persoon);
          if (form.delen === 'lezers' || !publiek)
            return scherm(c, me, id, {}, true, publiek, !publiek);
        } else if (form.delen !== 'met' && form.delen !== 'zonder') return notFoundPage(c, me);
        const ids = form.bericht_aan;
        const result = await ask(me, 'POST', `${root}/${id}/delen`, {
          revisie: Number(form.gewijzigd),
          ...(publiek && { publiek }),
          bericht_aan: publiek
            ? formulierIds(form.bericht_aan)
            : form.delen === 'zonder'
              ? []
              : (Array.isArray(ids) ? ids : ids === undefined ? [] : [ids]).map(Number),
        });
        if (result.status === 200) return c.redirect(`/b/${result.body.id}`, 303);
        return deelFout(result);
      },
    ],
    [
      'POST',
      '/bijlagen',
      async (c: Context, me: Person, id: string) => {
        const form = await c.req.raw.formData().catch(() => null);
        if (!form) return scherm(c, me, id, { fout: tekstVoor('screenshotInvalid'), status: 422 });
        const res = await ask(me, 'POST', `${root}/${id}/bijlagen`, form);
        if (res.status === 201) return c.redirect(`/c/${id}#bijlagen`, 303);
        return scherm(c, me, id, {
          invoer: {
            soort: String(form.get('soort') ?? ''),
            titel: String(form.get('titel') ?? ''),
            tekst: String(form.get('tekst') ?? ''),
            gewijzigd: String(form.get('gewijzigd') ?? ''),
            verzoek:
              typeof form.get('verzoek') === 'string' ? String(form.get('verzoek')) : undefined,
          },
          fout: antwoordFout(res),
          veld: res.veld,
          status: res.status,
          conflict: res.status === 409,
        });
      },
    ],
    [
      'GET',
      '/bijlagen/:bijlage',
      async (c: Context, me: Person, id: string) => {
        const bijlage = c.req.param('bijlage') ?? '';
        if (!/^[1-9]\d{0,15}$/.test(bijlage)) return notFoundPage(c, me);
        const variant = c.req.query('preview') === '1' ? '?preview=1' : '';
        const res = await access.fetch(
          new Request(`${publicUrl}/v1${root}/${id}/bijlagen/${bijlage}${variant}`, {
            method: c.req.raw.method,
          }),
          { principal: me },
        );
        return res.ok ? res : notFoundPage(c, me);
      },
    ],
  ] as const)
    page(method, `/c/:id${suffix}`, async (c) => {
      const me = huidigePersoon();
      const id = c.req.param('id') ?? '';
      if (!/^[a-f0-9]{7}$/.test(id)) return notFoundPage(c, me);
      if (!me) return loggedOut(c, `/c/${id}`);
      if (method === 'POST' && !sameOrigin(c)) return crossSite(c, me);
      return handle(c, me, id);
    });
}
