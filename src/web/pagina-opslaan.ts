import { bronLezers, formulierIds, leesPubliek, publiekFormulier } from './publiek-formulier.ts';
import type { Publiek } from '../domein/publiek.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { bodyLimit } from 'hono/body-limit';
import { SCREENSHOT_MIB } from '../opslag/bijlagen.ts';
import type { WebOptions } from './web.ts';
import type { Context } from 'hono';
import { html } from 'hono/html';
import type { kopijVoor } from '../taal/kopij.ts';
import { paginaWeigering } from '../toegang/paginaweigering.ts';
import { paginaVermeldingen } from '../blocks/markdown.ts';
import { beschikbarePaginaVermeldingen } from '../domein/paginas.ts';
import { bevestigdeWerk, deelFormulier, type PaginaInvoer } from './pagina-formulier.ts';
import type { Answer, FormStaat, Html, Person } from './web.ts';
import { werkUuid as uuid, type werkidentiteit } from './werkidentiteit.ts';
import { geweigerdeSoort, nieuweSchrijfroute } from './nieuwe-schrijfroute.ts';
import { normaliseerRegeleinden } from '../api/bodies.ts';
import { verzoekBevestiging } from './verzoeken.ts';

const KladHerstel = z.strictObject({
  id: z.uuid(),
  revisie: z.number().int().positive(),
  basis: z.null().optional(),
  kopie: z.uuid().optional(),
});

type Posted =
  | { ok: false; done: Response | Promise<Response> }
  | { ok: true; me: Person; value: string; form: Record<string, unknown>; invoer: PaginaInvoer };
type Routes = Pick<WebOptions, 'access' | 'publicUrl' | 'sameOrigin'> & {
  identiteit: ReturnType<typeof werkidentiteit>;
  huidigePersoon: () => Person | null;
  page: (
    method: 'GET' | 'POST',
    path: string,
    handler: (c: Context) => Response | Promise<Response>,
  ) => void;
  posted: (
    c: Context,
    param: 'slug' | 'id',
    terug: (v: string) => string,
    all?: boolean,
  ) => Promise<Posted>;
  nieuwePagina: (c: Context, me: Person, slug: string, staat?: FormStaat) => Promise<Response>;
  bewerkPagina: (c: Context, me: Person, id: string, staat?: FormStaat) => Promise<Response>;
  layout: (c: Context, title: string, me: Person, body: Html) => Promise<Response>;
  ask: (p: Person, method: string, path: string, json?: unknown) => Promise<Answer>;
  tekstVoor: ReturnType<typeof kopijVoor>['tekst'];
  persoonMetAvatar: (id: number, naam: string) => ReturnType<typeof html>;
  field: (form: Record<string, unknown>, name: string) => string | undefined;
  notFoundPage: (c: Context, me: Person) => Response | Promise<Response>;
  forbiddenPage: (
    c: Context,
    me: Person,
    reden: string,
    terug: string,
  ) => Response | Promise<Response>;
  antwoordFout: (res: Answer) => string;
  loggedOut: (c: Context, terug: string) => Response | Promise<Response>;
};

// The saved address is writer-bound, including resume links shown before a
// role change. Revoked work must never become a provisional personal klad.
export function werkVersiePad(
  w: { id: string; project: string; bron?: string },
  persoon: number,
  identiteit: ReturnType<typeof werkidentiteit>,
) {
  if (w.bron) return `/b/${w.bron}/bewerken?werk=${w.id}`;
  const pad = `/p/${w.project}/nieuw`;
  return `${pad}?werk=${w.id}&werkbewijs=${identiteit.bewijs(persoon, `${pad}#bewaard`, w.id)}`;
}
export function paginaOpslagRoutes({
  identiteit,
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
  huidigePersoon,
  access,
  publicUrl,
  sameOrigin,
  loggedOut,
}: Routes) {
  const wantsJson = (c: Context) => c.req.header('Accept') === 'application/json';
  function berichtAan(form: Record<string, unknown>) {
    if (form.delen !== 'met') return [];
    const ids = form.bericht_aan;
    return (Array.isArray(ids) ? ids : ids === undefined ? [] : [ids]).map(Number);
  }
  async function bevestiging(
    c: Context,
    me: Person,
    w: Answer['body'],
    project: Answer,
    status: 'concept' | 'gepubliceerd',
    keuze?: Publiek,
    fout = false,
  ) {
    const action = werkVersiePad(w, me.persoon, identiteit);
    const leden = project.body.leden as { id: number; naam: string }[];
    const beschikbaar = beschikbarePaginaVermeldingen(w.tekst, leden);
    const genoemd = new Set(paginaVermeldingen(w.tekst).map(({ id }) => id));
    const invoer = {
      titel: '',
      tekst: '',
      werk: w.id,
      revisie: String(w.revisie),
      verzoek: randomUUID(),
      status,
    };
    const ontvangers = status === 'gepubliceerd' && (!w.bron || w.huidig?.status === 'concept');
    const huidigeLezers = !w.huidig
      ? tekstVoor('editorPrivate')
      : bronLezers(w.huidig, leden, tekstVoor);
    return layout(
      c,
      tekstVoor('shareRecipients'),
      me,
      html`
        ${bevestigdeWerk(w.id, w.project, w)}
        <h1 class="dreamkit-title">${tekstVoor('shareDestination', project.body.naam)}</h1>
        <p>
          ${tekstVoor('audienceCurrent', huidigeLezers)} ·
          ${tekstVoor('privateRevision', w.revisie)}
        </p>
        ${status === 'concept' && w.huidig?.status !== 'concept' ? html`<p>${tekstVoor('audienceDestination', tekstVoor('editorManagers'))}</p>` : ontvangers && !w.gerichtDelen ? html`<p>${tekstVoor('audienceDestination', tekstVoor('audienceProjectFuture'))}</p>` : ''}
        ${
          w.huidig?.verzoek
            ? verzoekBevestiging(tekstVoor, {
                titel: w.titel || tekstVoor('workUntitled'),
                tekst: w.tekst,
                klaar_als: w.klaar_als,
                verzoek: w.huidig.verzoek,
              })
            : html`<h2 class="deel-titel">${w.titel || tekstVoor('workUntitled')}</h2>
                <pre class="huidige">${w.tekst}</pre>
                ${
                  w.klaar_als
                    ? html`<p>${tekstVoor('doneWhen')}</p>
                        <pre class="huidige">${w.klaar_als}</pre>`
                    : ''
                }`
        }
        ${
          status === 'gepubliceerd' && w.gerichtDelen
            ? publiekFormulier(
                {
                  actie: action,
                  invoer,
                  leden,
                  persoon: me.persoon,
                  oud: w.huidig?.status !== 'concept' ? w.huidig?.publiek : undefined,
                  keuze,
                  fout,
                },
                tekstVoor,
              )
            : ontvangers
              ? deelFormulier(
                  {
                    action,
                    invoer,
                    leden: beschikbaar.map((lid) => ({
                      id: Number(lid.id),
                      label: html`${persoonMetAvatar(Number(lid.id), String(lid.naam))}${leden.some((ander) => ander.id !== lid.id && ander.naam === lid.naam) ? ` · #${lid.id}` : ''}`,
                    })),
                    ontbreekt: beschikbaar.length < genoemd.size,
                  },
                  tekstVoor,
                )
              : html` <form method="post" action="${action}" class="formulier formulier-breed">
                  <input type="hidden" name="werk" value="${w.id}" />
                  <input type="hidden" name="revisie" value="${w.revisie}" />
                  <input type="hidden" name="verzoek" value="${invoer.verzoek}" />
                  <input type="hidden" name="status" value="${status}" />
                  <div class="knoppen">
                    <button
                      class="knop dreamkit-button dreamkit-button--primary"
                      name="delen"
                      value="zonder"
                    >
                      ${tekstVoor(status === 'concept' ? 'workManagers' : 'workPublish')}
                    </button>
                    <button class="knop dreamkit-button" name="delen" value="annuleren">
                      ${tekstVoor('cancel')}
                    </button>
                  </div>
                </form>`
        }
      `,
    );
  }
  page('GET', '/w/:id/bijlagen/:bijlage', async (c) => {
    const me = huidigePersoon();
    const id = c.req.param('id') ?? '';
    const nr = c.req.param('bijlage') ?? '';
    if (!me) return loggedOut(c, '/');
    if (!uuid.test(id) || !/^\d{1,16}$/.test(nr)) return notFoundPage(c, me);
    const headers = new Headers();
    for (const naam of ['Range', 'If-Range']) {
      const waarde = c.req.header(naam);
      if (waarde !== undefined) headers.set(naam, waarde);
    }
    const res = await access.fetch(
      new Request(
        `${publicUrl}/v1/werkversies/${id}/bijlagen/${nr}${c.req.query('preview') === '1' ? '?preview=1' : ''}`,
        { method: c.req.raw.method, headers },
      ),
      { principal: me },
    );
    return res.ok || res.status === 416 ? res : notFoundPage(c, me);
  });
  page('POST', '/w/:id/bijlagen', async (c) => {
    const me = huidigePersoon();
    const id = c.req.param('id') ?? '';
    if (!me) return loggedOut(c, '/');
    if (!sameOrigin(c))
      return forbiddenPage(c, me, 'een wijziging kan alleen vanaf Camp zelf', '/');
    if (!uuid.test(id)) return notFoundPage(c, me);
    const w = await ask(me, 'GET', `/werkversies/${id}`);
    if (w.status !== 200) return notFoundPage(c, me);
    let teGroot = false;
    await bodyLimit({
      maxSize: SCREENSHOT_MIB.deelnemer * 1024 * 1024 + 1_500_000,
      onError: () => {
        teGroot = true;
        return c.text('', 422);
      },
    })(c, async () => {});
    const form = teGroot ? null : await c.req.raw.formData().catch(() => null);
    const res = form
      ? await ask(me, 'POST', `/werkversies/${id}/bijlagen`, form)
      : { status: 422, body: { error: tekstVoor('screenshotInvalid') } };
    if (res.status === 201)
      return c.redirect(werkVersiePad(res.body, me.persoon, identiteit) + '#bijlagen', 303);
    const invoer = form
      ? {
          werk: id,
          revisie: String(form.get('revisie') ?? w.body.revisie),
          verzoek:
            typeof form.get('verzoek') === 'string' ? String(form.get('verzoek')) : undefined,
          gewijzigd: String(form.get('gewijzigd') ?? w.body.basis ?? ''),
          soort: String(form.get('soort') ?? w.body.soort),
          titel: String(form.get('titel') ?? w.body.titel),
          tekst: String(form.get('tekst') ?? w.body.tekst),
          klaar_als: String(form.get('klaar_als') ?? w.body.klaar_als),
        }
      : undefined;
    const render = w.body.bron ? bewerkPagina : nieuwePagina;
    if (res.status === 404) {
      if (w.body.bron || !invoer) return notFoundPage(c, me);
      const project = await ask(me, 'GET', `/projecten/${w.body.project}`);
      if (project.status !== 200 || project.body.rol !== 'deelnemer') return notFoundPage(c, me);
      const route = await nieuweSchrijfroute(
        ask,
        identiteit,
        me,
        w.body.project,
        true,
        id,
        undefined,
        true,
      );
      if (!route.werk || !geweigerdeSoort(route, true, invoer.soort)) return notFoundPage(c, me);
      return render(c, me, w.body.project, { invoer });
    }
    return render(c, me, w.body.bron ?? w.body.project, {
      invoer,
      huidigWerk: w.body,
      conflict: res.status === 409,
      fout: antwoordFout(res),
      status: res.status,
    });
  });
  for (const [param, path, voorbeeld, render] of [
    ['slug', '/p/:slug/nieuw', '/p/:slug/voorbeeld', nieuwePagina],
    ['id', '/b/:id/bewerken', '/b/:id/voorbeeld', bewerkPagina],
  ] as const) {
    const terug = (v: string) => (param === 'slug' ? `/p/${v}/nieuw` : `/b/${v}/bewerken`);
    page('POST', voorbeeld, async (c) => {
      const r = await posted(c, param, terug);
      if (!r.ok) return r.done;
      if (r.invoer.werk && uuid.test(r.invoer.werk)) c.set('campWerk', r.invoer.werk);
      return render(c, r.me, r.value, { invoer: r.invoer, voorbeeld: true });
    });
    page('POST', path, async (c) => {
      const r = await posted(c, param, terug, true);
      if (!r.ok) return r.done;
      const { me, invoer, form } = r;
      if (invoer.werk && uuid.test(invoer.werk)) c.set('campWerk', invoer.werk);
      const pagina = param === 'id' ? await ask(me, 'GET', `/paginas/${r.value}`) : undefined;
      if (pagina && pagina.status !== 200) return notFoundPage(c, me);
      const slug = pagina ? pagina.body.project : r.value;
      const project = await ask(me, 'GET', `/projecten/${slug}`);
      if (project.status !== 200) return notFoundPage(c, me);
      if (pagina) {
        const weigering = paginaWeigering(project.body.rol, me.actor, pagina.body, {});
        if (weigering) return forbiddenPage(c, me, weigering, `/b/${r.value}`);
      }
      const json = wantsJson(c);
      const action = terug(r.value);
      const metLezers = (bron: Answer['body']) =>
        bron && { ...bron, lezerstekst: bronLezers(bron, project.body.leden, tekstVoor) };
      const fail = async (res: Answer, werk?: Answer['body']) => {
        if (json)
          return c.json(
            { error: res.body.error, ...(werk && { huidig: werk }) },
            res.status as 404 | 409 | 422,
          );
        if (res.status === 404) return notFoundPage(c, me);
        return render(c, me, r.value, {
          invoer,
          fout: antwoordFout(res),
          veld: res.veld,
          status: res.status,
          conflict: res.status === 409,
          huidigWerk: werk,
        });
      };
      let id = invoer.werk ?? randomUUID();
      if (!uuid.test(id)) return notFoundPage(c, me);
      const route =
        param === 'slug'
          ? await nieuweSchrijfroute(
              ask,
              identiteit,
              me,
              slug,
              project.body.rol === 'deelnemer',
              id,
              c.req.query('werkbewijs'),
              !!form.delen ||
                !!form.werkactie ||
                !!form.herstel ||
                invoer.klaar_als !== undefined ||
                Number(invoer.revisie ?? 0) > 0,
            )
          : undefined;
      if (
        route?.ongeldigBewijs ||
        route?.ontoegankelijkWerk ||
        (param === 'slug' && project.body.status !== 'actief')
      )
        return fail({ status: 404, body: { error: 'onbekende schrijfversie' } });
      const herstel = field(form, 'herstel');
      const bewijs = c.req.query('werkbewijs');
      let keuze: unknown;
      if (form.herstel !== undefined) {
        if (!herstel) return notFoundPage(c, me);
        try {
          keuze = JSON.parse(herstel);
        } catch {
          return notFoundPage(c, me);
        }
      }
      // A refused kind is recoverable only on the writer's authorized original
      // work. A recovery button must name that work and a recorded revision;
      // an arbitrary destination or basis must never qualify for this response.
      const geldigKladHerstel = async (werk: Answer['body']) => {
        const parsed = KladHerstel.safeParse(keuze);
        if (!parsed.success || !werk) return false;
        const { id: doel, revisie, kopie } = parsed.data;
        const oorspronkelijk = Number(invoer.revisie);
        const versieBestaat = (nr: number) =>
          nr === werk.revisie || werk.versies.some((v: { revisie: number }) => v.revisie === nr);
        if (
          doel !== invoer.werk ||
          doel !== werk.id ||
          (c.req.query('werk') && c.req.query('werk') !== doel) ||
          invoer.gewijzigd ||
          invoer.nieuwe_basis ||
          !/^\d+$/.test(invoer.revisie ?? '') ||
          !Number.isSafeInteger(oorspronkelijk) ||
          oorspronkelijk > revisie ||
          (oorspronkelijk !== 0 && !versieBestaat(oorspronkelijk)) ||
          !versieBestaat(revisie) ||
          (kopie && (!werk.gedeeld_id || kopie === doel))
        )
          return false;
        if (!kopie) return true;
        const bestemming = await ask(me, 'GET', `/werkversies/${kopie}`);
        // A replay of an already committed copy still goes through the API's
        // idempotency checks. A foreign or inaccessible occupied ID stays closed.
        return bestemming.status === 404
          ? bestemming.veld !== 'werk'
          : bestemming.status === 200 &&
              bestemming.body.project === slug &&
              !bestemming.body.bron &&
              !bestemming.body.gedeeld_id &&
              bestemming.body.bevestigdVerzoek === invoer.verzoek;
      };
      if (route && !route.persoonlijk && herstel && !(await geldigKladHerstel(route.werk)))
        return notFoundPage(c, me);
      const mogelijkGeweigerdeSoort =
        route &&
        !form.delen &&
        (route.werk || (!herstel && Number(invoer.revisie ?? 0) === 0)) &&
        geweigerdeSoort(route, true, invoer.soort);
      const soortFout = () =>
        json
          ? c.json({ error: tekstVoor('workRestoreUnavailable'), soortGeweigerd: true }, 422)
          : render(c, me, r.value, { invoer });
      if (mogelijkGeweigerdeSoort && project.body.rol === 'deelnemer') return soortFout();
      if (route?.persoonlijk) {
        const sleutel = id;
        if (
          form.delen ||
          form.werkactie ||
          invoer.klaar_als !== undefined ||
          Number(invoer.revisie ?? 0) > 0
        )
          return fail({ status: 404, body: { error: 'onbekende schrijfversie' } });
        const klad = () =>
          ask(
            me,
            'GET',
            `/persoonlijke-concepten/klad?project=${slug}&sleutel=${sleutel}&afgesloten=1`,
          );
        const inhoud = {
          soort: invoer.soort,
          titel: invoer.titel,
          tekst: invoer.tekst,
        };
        let res: Answer;
        if (typeof form.herstel === 'string') {
          let keuze;
          try {
            keuze = JSON.parse(form.herstel);
          } catch {
            return notFoundPage(c, me);
          }
          const current = await klad();
          if (current.status !== 200 || keuze?.id !== current.body.id) return notFoundPage(c, me);
          res = await ask(me, 'POST', `/persoonlijke-concepten/${current.body.id}/bewaren`, {
            ...inhoud,
            revisie: keuze.revisie,
            ...(keuze.kopie && { kopie: keuze.kopie }),
            verzoek: invoer.verzoek ?? randomUUID(),
          });
        } else {
          res = await ask(me, 'POST', '/persoonlijke-concepten/klad', {
            project: slug,
            sleutel,
            ...inhoud,
          });
        }
        if (res.status !== 201 && res.status !== 200) {
          const current = json && res.status === 409 ? await klad() : undefined;
          return fail(res, current?.status === 200 ? current.body : undefined);
        }
        const doel = `/c/${res.body.id}`;
        if (json)
          return c.json({
            id: res.body.id,
            revisie: res.body.revisie,
            pad: doel,
            prive: true,
            data: {
              titel: res.body.titel ?? inhoud.titel,
              tekst: res.body.tekst ?? normaliseerRegeleinden(inhoud.tekst),
              soort: res.body.soort ?? inhoud.soort,
            },
          });
        return c.redirect(doel + (form.prive === 'delen' ? '?delen=1' : ''), 303);
      }
      if (form.delen) {
        const res = await ask(me, 'GET', `/werkversies/${id}`);
        if (
          res.status !== 200 ||
          res.body.project !== slug ||
          res.body.bron !== (pagina?.body.id ?? null)
        )
          return notFoundPage(c, me);
        const w = res.body;
        if (form.delen === 'annuleren')
          return c.redirect(werkVersiePad(w, me.persoon, identiteit), 303);
        // A confirmation names a particular revision, even if another tab
        // has saved since it was rendered. Keep that input for comparison.
        const bevestigd =
          w.versies.find((v: { revisie: number }) => v.revisie === Number(invoer.revisie)) ?? w;
        invoer.titel = bevestigd.titel;
        invoer.tekst = bevestigd.tekst;
        invoer.klaar_als = bevestigd.klaar_als;
        invoer.gewijzigd = bevestigd.basis;
        invoer.soort = bevestigd.soort;
        let publiek: Publiek | undefined;
        if (form.delen === 'lezers' || form.delen === 'bevestigd') {
          if (!w.gerichtDelen || invoer.status !== 'gepubliceerd') return notFoundPage(c, me);
          const project = await ask(me, 'GET', `/projecten/${slug}`);
          if (project.status !== 200) return notFoundPage(c, me);
          if (Number(invoer.revisie) !== w.revisie)
            return fail({ status: 409, body: { error: tekstVoor('workConflict') } }, w);
          publiek = leesPubliek(form, project.body.leden, me.persoon);
          if (form.delen === 'lezers' || !publiek) {
            if (w.huidig && w.basis !== w.huidig.gewijzigd)
              return fail(
                { status: 409, body: { error: 'de bronpagina is intussen gewijzigd' } },
                w,
              );
            return bevestiging(c, me, w, project, 'gepubliceerd', publiek, !publiek);
          }
        } else if (!['met', 'zonder'].includes(String(form.delen))) return notFoundPage(c, me);
        const gedeeld = await ask(me, 'POST', `/werkversies/${id}/delen`, {
          revisie: Number(invoer.revisie),
          status: invoer.status,
          bericht_aan: publiek ? formulierIds(form.bericht_aan) : berichtAan(form),
          ...(publiek && { publiek }),
        });
        if (gedeeld.status === 200) return c.redirect(`/b/${gedeeld.body.id}`, 303);
        if (gedeeld.status === 404) return notFoundPage(c, me);
        const current = await ask(me, 'GET', `/werkversies/${id}`);
        if (current.status !== 200) return notFoundPage(c, me);
        return fail(gedeeld, current.body);
      }
      let revisie = Number(invoer.revisie ?? 0);
      if (route && !route.werk && revisie > 0)
        return fail({ status: 404, body: { error: 'onbekende schrijfversie' } });
      let nieuwe_basis: string | undefined;
      let kopie: string | undefined;
      if (
        !route &&
        !herstel &&
        revisie === 0 &&
        bewijs &&
        !identiteit.geldig(me.persoon, action, id, bewijs)
      )
        return notFoundPage(c, me);
      if (herstel) {
        try {
          const keuze = JSON.parse(herstel);
          id = keuze.id;
          revisie = keuze.revisie;
          nieuwe_basis = keuze.basis;
          kopie = keuze.kopie;
        } catch {
          return notFoundPage(c, me);
        }
      }
      const api = await ask(me, 'POST', '/werkversies', {
        id,
        project: slug,
        ...(pagina && { bron: r.value, basis: invoer.gewijzigd }),
        revisie,
        verzoek: invoer.verzoek ?? randomUUID(),
        soort: pagina?.body.soort ?? invoer.soort ?? 'notitie',
        titel: invoer.titel,
        tekst: invoer.tekst,
        klaar_als: invoer.klaar_als ?? '',
        ...(nieuwe_basis && { nieuwe_basis }),
        ...(kopie && { kopie }),
        ...(herstel &&
          pagina &&
          invoer.werk !== id &&
          Number(invoer.revisie) > 0 && {
            herstel_van: invoer.werk,
          }),
      });
      if (api.status !== 200) {
        // Rights can change after the form's project lookup. The private
        // write is authoritative; only a still accessible editor may recover.
        if (api.status === 404 && mogelijkGeweigerdeSoort) {
          const actueel = await ask(me, 'GET', `/projecten/${slug}`);
          if (
            actueel.status === 200 &&
            actueel.body.status === 'actief' &&
            actueel.body.rol === 'deelnemer'
          ) {
            const schrijfrecht = await nieuweSchrijfroute(
              ask,
              identiteit,
              me,
              slug,
              true,
              id,
              bewijs,
              true,
            );
            if (
              !schrijfrecht.ongeldigBewijs &&
              !schrijfrecht.ontoegankelijkWerk &&
              (schrijfrecht.werk || revisie === 0) &&
              (!herstel || (await geldigKladHerstel(schrijfrecht.werk))) &&
              geweigerdeSoort(schrijfrecht, true, invoer.soort)
            )
              return soortFout();
          }
        }
        const lijst =
          pagina && api.status === 409
            ? await ask(me, 'GET', `/werkversies?bron=${r.value}`)
            : undefined;
        const current =
          api.status === 409
            ? await ask(me, 'GET', `/werkversies/${lijst?.body?.[0]?.id ?? id}`)
            : undefined;
        if (pagina && api.status === 409 && !lijst?.body?.length) {
          const bron = await ask(me, 'GET', `/paginas/${r.value}`);
          if (bron.status !== 200) return notFoundPage(c, me);
          // Recover onto a new work ID when the original has been published.
          // The existing receipt is never changed by a recovery request.
          if (json && current?.status === 200 && current.body.gedeeld_id)
            return fail(api, {
              id: randomUUID(),
              revisie: 0,
              titel: bron.body.titel,
              soort: bron.body.soort,
              tekst: bron.body.tekst,
              klaar_als: bron.body.klaar_als,
              status: bron.body.status,
              lezerstekst: bronLezers(bron.body, project.body.leden, tekstVoor),
              basis: bron.body.gewijzigd,
            });
          return fail(api);
        }
        if (current?.status !== 200) return fail(api);
        const werk = current.body;
        return fail(api, json && werk.huidig ? { ...werk, huidig: metLezers(werk.huidig) } : werk);
      }
      const w = api.body;
      const pad = werkVersiePad(w, me.persoon, identiteit);
      if (json)
        return c.json({
          id: w.id,
          revisie: w.revisie,
          basis: w.basis,
          pad,
          publiek: w.bewaardBijBeheerders,
          conflict: !!w.huidig && w.basis !== w.huidig.gewijzigd,
          huidig: metLezers(w.huidig),
          data: { titel: w.titel, tekst: w.tekst, soort: w.soort, klaar_als: w.klaar_als },
        });
      if (w.huidig && w.basis !== w.huidig.gewijzigd && !herstel) {
        invoer.revisie = String(w.revisie);
        invoer.werk = w.id;
        return fail({ status: 409, body: { error: 'de bronpagina is intussen gewijzigd' } }, w);
      }
      if (form.werkactie === 'concept' && project.body.rol === 'deelnemer') {
        invoer.revisie = String(w.revisie);
        invoer.werk = w.id;
        return fail(
          { status: 403, body: { error: 'alleen beheerders kunnen een gedeeld concept maken' } },
          w,
        );
      }
      if (form.werkactie === 'concept' || form.werkactie === 'publiceren') {
        if (w.huidig && w.basis !== w.huidig.gewijzigd) {
          invoer.revisie = String(w.revisie);
          invoer.werk = w.id;
          return fail({ status: 409, body: { error: 'de bronpagina is intussen gewijzigd' } }, w);
        }
        return bevestiging(
          c,
          me,
          w,
          project,
          form.werkactie === 'concept' ? 'concept' : 'gepubliceerd',
        );
      }
      return c.redirect(pad, 303);
    });
  }
}
