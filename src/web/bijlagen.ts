import { html } from 'hono/html';
import type { Bijlage } from '../opslag/bijlagen.ts';
import type { Context } from 'hono';
import type { HtmlEscapedString } from 'hono/utils/html';
import type { Principal } from '../toegang/principal.ts';
import type { WebOptions } from './web.ts';
import type { kopijVoor, KopijSleutel } from '../taal/kopij.ts';

type Tekst = ReturnType<typeof kopijVoor>['tekst'];

export function bijlagenSectie(
  base: string,
  bijlagen: readonly Bijlage[],
  eigenaar: boolean,
  screenshot: { mib: number; aantal: number } | undefined,
  tekst: Tekst,
  formulier?: string,
) {
  if (!eigenaar && !screenshot && !bijlagen.length) return '';
  const actie = `${base}/bijlagen`;
  const toevoegen = screenshot || eigenaar;
  return html`<section class="paginabijlagen" aria-labelledby="bijlagen">
    <h2 id="bijlagen">
      ${tekst('attachments')}${bijlagen.length ? html` <span>(${bijlagen.length})</span>` : ''}
    </h2>
    ${
      bijlagen.length
        ? html`<ul class="bijlagenlijst">
            ${bijlagen.map(
              (bijlage) => html`<li>${bijlageLink(`${actie}/${bijlage.id}`, bijlage)}</li>`,
            )}
          </ul>`
        : ''
    }
    ${
      toevoegen
        ? html`<details class="bijlagen-toevoegen">
            <summary>${tekst('attachmentAdd')}</summary>
            ${
              screenshot
                ? formulier
                  ? html`<div class="formulier">
                      ${afbeeldingVeld('bijlage-screenshot', screenshot.mib, tekst, false, screenshot.aantal, formulier)}
                      <button
                        class="knop dreamkit-button dreamkit-button--primary"
                        type="submit"
                        form="${formulier}"
                        formaction="${actie}"
                        formenctype="multipart/form-data"
                      >
                        ${tekst('screenshotAdd')}
                      </button>
                    </div>`
                  : html`<form
                      class="formulier"
                      method="post"
                      enctype="multipart/form-data"
                      action="${actie}${base.startsWith('/b/') ? '?soort=screenshot' : ''}"
                    >
                      ${afbeeldingVeld('bijlage-screenshot', screenshot.mib, tekst, false, screenshot.aantal)}
                      <button class="knop dreamkit-button dreamkit-button--primary" type="submit">
                        ${tekst('screenshotAdd')}
                      </button>
                    </form>`
                : ''
            }
            ${
              eigenaar
                ? html`<form
                    class="formulier"
                    method="post"
                    enctype="multipart/form-data"
                    action="${actie}"
                  >
                    <label for="bijlage-pdf">${tekst('pdfChoose')}</label>
                    <input
                      id="bijlage-pdf"
                      name="pdf"
                      type="file"
                      accept=".pdf,application/pdf"
                      aria-describedby="pdf-upload-hint"
                      required
                    />
                    <p class="hint" id="pdf-upload-hint">${tekst('pdfUploadHint')}</p>
                    <button class="knop dreamkit-button dreamkit-button--primary" type="submit">
                      ${tekst('pdfAdd')}
                    </button>
                  </form>`
                : ''
            }
          </details>`
        : ''
    }
  </section>`;
}

export function bijlageLink(url: string, bijlage: Bijlage) {
  return html`<a class="bijlage-link" href="${url}">
    ${
      bijlage.type.startsWith('image/')
        ? html`<img src="${url}?preview=1" alt="" loading="lazy" decoding="async" />`
        : html`<span class="bijlage-type" aria-hidden="true"
            >${bijlage.type === 'application/pdf' ? 'PDF' : 'MP4'}</span
          >`
    }
    <span class="bijlage-naam">${bijlage.naam}</span>
    <span class="bijlage-teken" aria-hidden="true">›</span>
  </a>`;
}

function afbeeldingVeld(
  id: string,
  mib: number,
  tekst: Tekst,
  reactie: boolean,
  aantal = 0,
  formulier?: string,
) {
  const hint = reactie ? 'reactie-afbeelding-hint' : 'screenshot-upload-hint';
  return html`<div
    class="afbeelding-upload"
    data-image-upload
    data-target="${tekst(reactie ? 'imageDropReaction' : 'imageDropAttachment')}"
    data-drop-title="${tekst('imageDropTitle')}"
    data-max-bytes="${mib * 1024 * 1024}"
    data-count-error="${tekst('imageDropOne')}"
    data-type-error="${tekst('imageDropType')}"
    data-size-error="${tekst('imageDropSize', mib)}"
    data-selected="${tekst('imageSelected')}"
    data-empty="${tekst('imageRemoved')}"
  >
    <label for="${id}"
      >${tekst('screenshotChoose')}${reactie ? html` <span class="hint">${tekst('optional')}</span>` : ''}</label
    >
    <span class="hint afbeelding-sleephint" hidden>${tekst('imageDragHint')}</span>
    <input
      id="${id}"
      name="bestand"
      type="file"
      accept=".png,.jpeg,.jpg,.webp,image/png,image/jpeg,image/webp"
      aria-describedby="${hint} ${id}-status"
      ${formulier ? html`form="${formulier}"` : reactie ? '' : 'required'}
    />
    <p class="hint" id="${hint}">
      ${reactie ? tekst('reactionImageHint', mib) : tekst('screenshotHint', mib, aantal)}
    </p>
    <p class="afbeelding-status" id="${id}-status" role="status" aria-atomic="true"></p>
    <button class="knop dreamkit-button afbeelding-verwijder" type="button" hidden>
      ${tekst('imageRemove')}
    </button>
  </div>`;
}

export function reactieAfbeeldingVeld(mib: number, tekst: Tekst) {
  return afbeeldingVeld('reactie-afbeelding', mib, tekst, true);
}

export function reactiePayload(payload: object, bestand: unknown): object | FormData {
  const bestanden = (Array.isArray(bestand) ? bestand : [bestand]).filter(
    (b) => b instanceof File && (b.name || b.size),
  );
  if (!bestanden.length) return payload;
  const form = new FormData();
  form.set('reactie', JSON.stringify(payload));
  for (const file of bestanden) form.append('bestand', file);
  return form;
}

type Person = Extract<Principal, { soort: 'persoon' }>;
type Deps = Pick<WebOptions, 'access' | 'publicUrl' | 'sameOrigin'> & {
  page: (
    method: 'GET' | 'POST',
    path: string,
    handler: (c: Context) => Response | Promise<Response>,
  ) => void;
  huidigePersoon: () => Person | null;
  notFoundPage: (c: Context, me: Person | null) => Promise<Response>;
  toLogin: (c: Context, terug: string) => Response | Promise<Response>;
  loggedOut: (c: Context, terug: string) => Response | Promise<Response>;
  crossSite: (c: Context, me: Person) => Response | Promise<Response>;
  layout: (
    c: Context,
    title: string,
    me: Person | null,
    body: HtmlEscapedString | Promise<HtmlEscapedString>,
    status: number,
  ) => Promise<Response>;
  tekstVoor: Tekst;
  webFout: (status: number, reden: string, bijValidatie: KopijSleutel) => string;
};

export function webBijlageRoutes({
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
}: Deps) {
  const idGeldig = (id: string) => /^[a-f0-9]{7}$/.test(id);
  const nummerGeldig = (id: string) => /^[1-9]\d{0,15}$/.test(id);
  for (const [prefix, doel] of [
    ['t', 'taken'],
    ['b', 'paginas'],
  ] as const) {
    for (const [route, bestandPad] of [
      ['bijlagen/:bijlage', (id: string) => `bijlagen/${id}`],
      ['reacties/:bijlage/afbeelding', (id: string) => `reacties/${id}/afbeelding`],
    ] as const) {
      page('GET', `/${prefix}/:id/${route}`, async (c) => {
        const id = c.req.param('id') ?? '';
        const bijlage = c.req.param('bijlage') ?? '';
        const me = huidigePersoon();
        if (!idGeldig(id) || !nummerGeldig(bijlage)) return notFoundPage(c, me);
        const variant = c.req.query('preview') === '1' ? '?preview=1' : '';
        const terug = `/${prefix}/${id}/${bestandPad(bijlage)}${variant}`;
        if (!me) return toLogin(c, terug);
        const headers = new Headers();
        for (const naam of ['Range', 'If-Range']) {
          const waarde = c.req.header(naam);
          if (waarde !== undefined) headers.set(naam, waarde);
        }
        const res = await access.fetch(
          new Request(`${publicUrl}/v1/${doel}/${id}/${bestandPad(bijlage)}${variant}`, {
            method: c.req.raw.method,
            headers,
          }),
          { principal: me },
        );
        if (res.status === 401) return toLogin(c, terug);
        return res.ok || res.status === 416 ? res : notFoundPage(c, me);
      });
    }
    page('POST', `/${prefix}/:id/bijlagen`, async (c) => {
      const id = c.req.param('id') ?? '';
      const me = huidigePersoon();
      if (!idGeldig(id)) return notFoundPage(c, me);
      const terug = `/${prefix}/${id}#bijlagen`;
      if (!me) return loggedOut(c, terug);
      if (!sameOrigin(c)) return crossSite(c, me);
      const screenshot = prefix === 't' || c.req.query('soort') === 'screenshot';
      const api = prefix === 'b' && screenshot ? 'screenshots' : 'bijlagen';
      const mislukt = screenshot ? 'screenshotFailed' : 'pdfUploadFailed';
      const res = await access.fetch(
        new Request(`${publicUrl}/v1/${doel}/${id}/${api}`, c.req.raw),
        { principal: me },
      );
      if (res.ok) return c.redirect(terug, 303);
      if (res.status === 401) return loggedOut(c, terug);
      if (res.status !== 422) return notFoundPage(c, me);
      const fout = await res.json();
      return layout(
        c,
        tekstVoor(mislukt),
        me,
        html`<h1 class="dreamkit-title">${tekstVoor(mislukt)}</h1>
          <p>
            ${webFout(422, String(fout.error), screenshot ? 'screenshotInvalid' : 'pdfInvalid')}
          </p>
          <p><a href="${terug}">${tekstVoor('back')}</a></p>`,
        422,
      );
    });
  }
}
