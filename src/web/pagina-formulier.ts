import { html } from 'hono/html';
import { normaliseerRegeleinden, TEXT_MAX } from '../api/bodies.ts';
import { opmaakVoorbeelden } from '../blocks/rich-document-examples.ts';
import type { kopijVoor } from '../taal/kopij.ts';
import type { Bijlage } from '../opslag/bijlagen.ts';
import { PAGINA_SOORTEN } from '../domein/paginas.ts';
import { isBeeld } from '../blocks/media.ts';

import type { Html } from './web.ts';
import { MAX_FORM_BYTES } from './formuliergrens.ts';

/** What a page form carries: the fields as typed, and the version they were loaded from. */
export type PaginaInvoer = {
  werk?: string;
  revisie?: string;
  verzoek?: string;
  nieuwe_basis?: string;
  soort?: string;
  titel: string;
  tekst: string;
  klaar_als?: string;
  status?: string;
  gewijzigd?: string;
};

/** Compare only editable content, with the defaults used in the form. */
export function zelfdePaginaInvoer(a: PaginaInvoer, b: PaginaInvoer) {
  return (
    a.titel === b.titel &&
    normaliseerRegeleinden(a.tekst) === normaliseerRegeleinden(b.tekst) &&
    (a.soort ?? 'notitie') === (b.soort ?? 'notitie') &&
    normaliseerRegeleinden(a.klaar_als ?? '') === normaliseerRegeleinden(b.klaar_als ?? '')
  );
}

/** A confirmation may discard only the text actually accepted by the server. */
export function bevestigdeWerk(
  id: string,
  project: string,
  data: Pick<PaginaInvoer, 'titel' | 'tekst' | 'soort' | 'klaar_als'> & {
    revisie: number;
    bron?: string | null;
  },
) {
  return html`<div
    data-werk-bevestigd="${JSON.stringify({
      id,
      project,
      bron: data.bron,
      revisie: data.revisie,
      data: { titel: data.titel, tekst: data.tekst, soort: data.soort, klaar_als: data.klaar_als },
    })}"
    hidden
  ></div>`;
}

export type BewaarInfo = {
  persoon: number;
  id: string;
  revisie: number;
  publiek: boolean;
  beheerdersConcept?: boolean;
  bevestigdVerzoek?: string;
  basis?: string;
  bronBasis?: string;
  bronInvoer?: Pick<PaginaInvoer, 'titel' | 'tekst' | 'klaar_als' | 'soort'> & {
    status: string;
    lezerstekst: string;
  };
  herstelId?: string;
  werkbewijs?: string;
  herstelPad?: string;
  teruggestuurd?: boolean;
  antwoordVerzoek?: string;
  onbevestigd?: boolean;
  conflict?: boolean;
  afgesloten?: boolean;
  onbekend?: boolean;
  soortGeweigerd?: boolean;
};

type Formulier = {
  bewaar?: BewaarInfo;
  conflictKeuze?: {
    id: string;
    revisie: number;
    basis?: string;
    nieuweBasis?: boolean;
    kopie?: string;
  };
  project: string;
  projectNaam?: string;
  soort?: string;
  publiek?: string;
  pagina?: { id: string; bijlagen: readonly Bijlage[]; werk?: boolean };
  action: string;
  voorbeeld: string;
  annuleren: string;
  invoer: PaginaInvoer;
  fout?: string;
  veld?: string;
  /** The kinds to choose from; none: the kind stays as it is. */
  soorten?: readonly string[];
  /** Offer concept or published (for a new page, by one who sees concepts). */
  statusKeuze?: boolean;
  kanPubliceren?: boolean;
  prive?: 'nieuw' | 'bestaand';
  klaarAls: boolean | 'herstel';
};

export function paginaFormulier(
  f: Formulier,
  tekstVoor: ReturnType<typeof kopijVoor>['tekst'],
  soortLabel: (soort: string) => string,
) {
  const kinds = {
    kanttekening: tekstVoor('editorNote'),
    quote: tekstVoor('editorQuote'),
    details: tekstVoor('editorDetails'),
    h1: tekstVoor('editorHeading') + ' 1',
    h2: tekstVoor('editorHeading') + ' 2',
    h3: tekstVoor('editorHeading') + ' 3',
    ul: tekstVoor('editorBulletList'),
    ol: tekstVoor('editorNumberedList'),
    taak: tekstVoor('mentionTask'),
    afbeelding: tekstVoor('editorImage'),
  };
  const fout = f.veld;
  const bewaar = f.bewaar;
  const geblokkeerd = !!bewaar?.soortGeweigerd;
  const disabled = geblokkeerd ? html` disabled` : '';
  const readOnly = geblokkeerd ? html`readonly` : '';
  // The body-size gate cannot read the hidden work ID from a refused form.
  // Put the same ID in the native action URL, including after a preview.
  const werkQuery =
    bewaar && f.prive !== 'bestaand'
      ? '?' +
        new URLSearchParams({
          werk: bewaar.id,
          ...(bewaar.werkbewijs && { werkbewijs: bewaar.werkbewijs }),
        })
      : '';
  const privateSave = !!f.prive || (!!bewaar && !bewaar.beheerdersConcept && !bewaar.publiek);
  const ongeldig = (veld: string) =>
    fout === veld ? html` aria-invalid="true" aria-describedby="pagina-fout"` : '';
  const radio = (name: string, value: string, label: string, checked: boolean) =>
    html`<label
      ><input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''} />
      ${label}</label
    >`;
  const bewaarStatus = bewaar
    ? html`<p class="meta" role="status" data-bewaarstatus>
        ${tekstVoor(geblokkeerd ? 'workRestoreUnavailable' : bewaar.conflict ? 'workConflict' : bewaar.onbevestigd ? 'workPending' : bewaar.revisie ? (bewaar.beheerdersConcept && !bewaar.publiek ? 'workSavedPrivately' : 'workSaved') : 'editorUnsaved')}
      </p>`
    : '';
  return html`<form
    method="post"
    action="${f.action}${werkQuery}"
    class="formulier formulier-breed pagina-formulier"
    ${f.prive === 'bestaand' || f.pagina?.werk ? html`id="prive-formulier"` : ''}
    ${geblokkeerd ? html`data-bewaar-geblokkeerd` : ''}
    ${bewaar ? html`data-bewaar="${JSON.stringify({ ...bewaar, project: f.project, maxFormBytes: MAX_FORM_BYTES, teGroot: tekstVoor('workFormTooLarge'), opgeslagen: tekstVoor('workSaved'), nogNietBewaard: tekstVoor('editorUnsaved'), voorlopigPrive: tekstVoor('workSavedPrivately'), bezig: tekstVoor('workSaving'), wacht: tekstVoor('workPending'), fout: tekstVoor('workFailed'), conflictTekst: tekstVoor('workConflict'), herstel: tekstVoor('workRecover'), herstelKopie: tekstVoor('workRecoverPrivate'), soorten: Object.fromEntries(PAGINA_SOORTEN.map((s) => [s, soortLabel(s)])), soortLabel: tekstVoor('kind'), klaarAlsLabel: tekstVoor('doneWhen'), nieuweBasis: tekstVoor('workRebase'), prive: tekstVoor('editorPrivate'), priveBewaren: tekstVoor('privateSave'), beheerdersBewaren: tekstVoor('workSaveManagers'), beheerders: tekstVoor('editorManagers'), geenHerstel: tekstVoor('workNoRecovery'), herstelNietToegestaan: tekstVoor('workRestoreUnavailable') })}"` : ''}
  >
    ${f.fout ? html`<p class="fout" role="alert" id="pagina-fout">${f.fout}</p>` : ''}
    ${geblokkeerd ? bewaarStatus : ''}
    <div class="pagina-context">
      ${f.projectNaam ? html`<a href="/p/${f.project}">${f.projectNaam}</a>` : ''}
      ${
        f.soorten
          ? html`<label class="sr-only" for="pagina-soort">${tekstVoor('kind')}</label>
              <select
                id="pagina-soort"
                name="soort"
                ${geblokkeerd ? html`inert aria-disabled="true"` : ''}
                ${ongeldig('soort')}
              >
                ${f.soorten.map(
                  (s) =>
                    html`<option
                      value="${s}"
                      ${s === (f.invoer.soort ?? 'notitie') ? 'selected' : ''}
                    >
                      ${soortLabel(s)}
                    </option>`,
                )}
              </select>`
          : f.soort
            ? html`<span>${soortLabel(f.soort)}</span>`
            : ''
      }
      <span class="pagina-publiek"
        >${tekstVoor(privateSave ? 'editorPrivate' : f.publiek === 'concept' ? 'editorManagers' : f.publiek === 'gepubliceerd' ? 'editorMembers' : f.publiek === 'personen' ? 'audienceSpecific' : 'editorUnsaved')}</span
      >
    </div>
    ${bewaar ? html`<p class="hint" data-bewaarpubliek ${bewaar.beheerdersConcept ? '' : 'hidden'}>${tekstVoor('workManagerSave')}</p>` : ''}
    <h1
      class="dreamkit-title leestitel pagina-titel"
      aria-label="${f.invoer.titel || tekstVoor('title')}"
    >
      <label class="sr-only" for="pagina-titel">${tekstVoor('title')}</label>
      <input
        type="text"
        id="pagina-titel"
        name="titel"
        value="${f.invoer.titel}"
        placeholder="${tekstVoor('title')}"
        ${bewaar ? '' : 'required'}
        maxlength="500"
        ${readOnly}
        ${ongeldig('titel')}
      />
    </h1>
    <label class="sr-only" for="pagina-tekst">${tekstVoor('text')}</label>
    <textarea
      id="pagina-tekst"
      name="tekst"
      rows="16"
      maxlength="${TEXT_MAX}"
      ${readOnly}
      aria-describedby="${fout === 'tekst' ? 'pagina-fout ' : ''}pagina-tekst-hint"
      ${fout === 'tekst' ? html`aria-invalid="true"` : ''}
    >
${f.invoer.tekst}</textarea>
    <div
      data-pagina-editor="${JSON.stringify({
        text: tekstVoor('text'),
        bold: tekstVoor('editorBold'),
        italic: tekstVoor('editorItalic'),
        link: tekstVoor('editorLink'),
        linkAddress: tekstVoor('editorLinkAddress'),
        linkApply: tekstVoor('editorLinkApply'),
        linkRemove: tekstVoor('editorLinkRemove'),
        linkInvalid: tekstVoor('editorLinkInvalid'),
        format: tekstVoor('editorFormat'),
        formatUnavailable: tekstVoor('editorFormatUnavailable'),
        title: tekstVoor('title'),
        kinds,
        heading: tekstVoor('editorHeading'),
        project: f.project,
        pageId: f.pagina?.id,
        workDraft: !!f.pagina?.werk,
        privateDraft: f.prive === 'bestaand',
        images: (f.pagina?.bijlagen ?? []).filter(isBeeld).map(({ id, naam }) => ({ id, naam })),
        searchImage: tekstVoor('editorSearchImage'),
        noImages: tekstVoor(f.pagina ? 'editorNoImages' : 'editorNewPageImages'),
        missingImage: tekstVoor('editorMissingImage'),
        changeImage: tekstVoor('editorChangeImage'),
        description: tekstVoor('editorImageDescription'),
        caption: tekstVoor('editorImageCaption'),
        invalidDescription: tekstVoor('editorInvalidImageDescription'),
        invalidCaption: tekstVoor('editorInvalidImageCaption'),
        page: tekstVoor('page'),
        task: tekstVoor('mentionTask'),
        links: tekstVoor('editorReferences'),
        person: tekstVoor('editorPerson'),
        searchTask: tekstVoor('editorSearchTask'),
        noReferences: tekstVoor('editorNoReferences'),
        failedReferences: tekstVoor('editorFailedReferences'),
        keep: tekstVoor('editorKeep'),
        convert: tekstVoor('editorConvert'),
        remove: tekstVoor('editorRemove'),
        source: tekstVoor('editorSource'),
        visual: tekstVoor('editorVisual'),
        slashHint: tekstVoor('editorSlashHint'),
        noMatch: tekstVoor('editorNoMatch'),
        outsideCode: tekstVoor('editorOutsideCode'),
        invalidTitle: tekstVoor('editorInvalidTitle'),
        invalidBody: tekstVoor('editorInvalidBody'),
      })}"
      role="group"
      aria-label="${tekstVoor('text')}"
      hidden
    >
      <button
        type="button"
        class="knop dreamkit-button pagina-editor-invoegen"
        data-editor-insert
        aria-expanded="false"
        aria-controls="pagina-editor-menu"
      >
        + ${tekstVoor('editorInsert')} <span aria-hidden="true">▾</span>
      </button>
      <div id="pagina-editor-menu" data-editor-menu hidden>
        ${Object.entries(kinds).map(
          ([kind, label]) =>
            html`<button type="button" class="knop dreamkit-button" data-kind="${kind}">
              ${label} <span aria-hidden="true">+</span>
            </button>`,
        )}
        <p role="status" hidden>${tekstVoor('editorNoMatch')}</p>
      </div>
      <div data-editor-fields></div>
      <p class="hint" id="pagina-editor-hint">${tekstVoor('editorTaskHint')}</p>
      <details class="pagina-editor-meer" data-editor-more>
        <summary class="knop dreamkit-button">
          ${tekstVoor('editorMore')} <span aria-hidden="true">▾</span>
        </summary>
        <div class="knoppen pagina-editor-acties">
          <button type="button" class="knop dreamkit-button" data-editor-undo>
            ${tekstVoor('editorUndo')}
          </button>
          <button type="button" class="knop dreamkit-button" data-editor-redo>
            ${tekstVoor('editorRedo')}
          </button>
          <button type="button" class="knop dreamkit-button" data-editor-mode>
            ${tekstVoor('editorSource')}
          </button>
        </div>
      </details>
    </div>
    <p class="hint" id="pagina-tekst-hint">${tekstVoor('pageMarkdown')}</p>
    <details class="markdown-voorbeelden">
      <summary>${tekstVoor('pageMarkdownExamples')}</summary>
      <p>${tekstVoor('copyMarkdownExample')}</p>
      ${opmaakVoorbeelden.map((bron) => html`<pre><code>${bron}</code></pre>`)}
    </details>
    ${
      f.klaarAls
        ? html`<div
            data-klaar-als
            ${f.klaarAls === 'herstel' ? html`hidden` : ''}
            ${fout === 'klaar_als' ? html`data-fout` : ''}
          >
            <label for="pagina-klaar-als"
              >${tekstVoor('doneWhen')}
              <span class="hint">${tekstVoor('doneWhenHint')}</span></label
            >
            <textarea
              id="pagina-klaar-als"
              ${f.klaarAls === 'herstel' ? '' : html`name="klaar_als"`}
              rows="4"
              maxlength="${TEXT_MAX}"
              ${readOnly}
              ${ongeldig('klaar_als')}
            >
${f.invoer.klaar_als ?? ''}</textarea>
          </div>`
        : ''
    }
    ${
      f.statusKeuze && !bewaar
        ? html`<fieldset class="keuze">
            <legend>${tekstVoor('audience')}</legend>
            ${radio(
              'status',
              'concept',
              tekstVoor('draftAudience'),
              f.invoer.status !== 'gepubliceerd',
            )}
            ${radio(
              'status',
              'gepubliceerd',
              tekstVoor('publishedAudience'),
              f.invoer.status === 'gepubliceerd',
            )}
          </fieldset>`
        : ''
    }
    ${
      f.invoer.gewijzigd
        ? html`<input type="hidden" name="gewijzigd" value="${f.invoer.gewijzigd}" />`
        : ''
    }
    ${
      bewaar
        ? html`
            <input type="hidden" name="werk" value="${bewaar.id}" />
            <input type="hidden" name="revisie" value="${bewaar.revisie}" />
            <input type="hidden" name="verzoek" value="${crypto.randomUUID()}" />
            ${geblokkeerd ? '' : bewaarStatus}
            <p class="hint" data-herstelwaarschuwing hidden>${tekstVoor('workNoRecovery')}</p>
          `
        : ''
    }
    <div class="knoppen">
      ${bewaar?.afgesloten && !geblokkeerd ? '' : bewaar ? html`<button type="submit" formnovalidate class="knop dreamkit-button dreamkit-button--primary" name="${f.prive ? 'prive' : 'werkactie'}" value="bewaren">${tekstVoor(geblokkeerd ? 'workRetry' : bewaar.beheerdersConcept ? 'workSaveManagers' : privateSave ? 'privateSave' : 'save')}</button>` : f.prive ? html`<button type="submit" class="knop dreamkit-button dreamkit-button--primary" name="prive" value="bewaren">${tekstVoor('privateSave')}</button>` : html`<button type="submit" class="knop dreamkit-button dreamkit-button--primary">${tekstVoor('save')}</button>`}
      ${f.prive && !bewaar?.afgesloten ? html`<button type="submit" class="knop dreamkit-button" name="prive" value="delen">${tekstVoor('privateShare')}</button>` : ''}
      ${
        bewaar && !bewaar.afgesloten && !f.prive && f.statusKeuze
          ? html`<button
                type="submit"
                class="knop dreamkit-button"
                name="werkactie"
                value="concept"
              >
                ${tekstVoor('workManagers')}</button
              ><button
                type="submit"
                class="knop dreamkit-button"
                name="werkactie"
                value="publiceren"
              >
                ${tekstVoor('publishPage')}
              </button>`
          : bewaar && !bewaar.afgesloten && !f.prive && !bewaar.publiek
            ? html`<button
                type="submit"
                ${disabled}
                class="knop dreamkit-button"
                name="werkactie"
                value="publiceren"
              >
                ${tekstVoor('workPublish')}
              </button>`
            : f.kanPubliceren
              ? html`<button
                  type="submit"
                  class="knop dreamkit-button"
                  name="${bewaar ? 'werkactie' : 'status'}"
                  value="${bewaar ? 'publiceren' : 'gepubliceerd'}"
                >
                  ${tekstVoor('publishPage')}
                </button>`
              : ''
      }
      ${f.prive === 'bestaand' ? html`<button type="submit" class="knop dreamkit-button" name="prive" value="voorbeeld">${tekstVoor('preview')}</button>` : html`<button type="submit" class="knop dreamkit-button" value="voorbeeld" ${disabled} formaction="${f.voorbeeld}${werkQuery}">${tekstVoor('preview')}</button>`}
      ${f.conflictKeuze ? html`<button type="submit" ${disabled} formnovalidate class="knop dreamkit-button" name="herstel" value="${JSON.stringify(f.conflictKeuze)}">${tekstVoor(f.conflictKeuze.kopie ? 'workRecoverPrivate' : f.conflictKeuze.nieuweBasis ? 'workRebase' : 'workRecover')}</button>` : ''}
      ${bewaar && !bewaar.afgesloten && !f.pagina?.werk && f.prive !== 'bestaand' ? html`<a class="knop dreamkit-button" data-bewaar-bijlagen hidden href="${f.action}">${tekstVoor('attachments')}</a>` : ''}
      ${bewaar ? html`<button type="button" class="knop dreamkit-button" data-bewaar-opnieuw hidden>${tekstVoor('workRetry')}</button>` : ''}
      <a class="knop dreamkit-button" href="${f.annuleren}">${tekstVoor('cancel')}</a>
    </div>
  </form>`;
}

export function deelFormulier(
  f: {
    action: string;
    invoer: PaginaInvoer;
    deelactie?: string;
    leden: { id: number; label: ReturnType<typeof html> }[];
    ontbreekt: boolean;
  },
  tekstVoor: ReturnType<typeof kopijVoor>['tekst'],
) {
  return html`<form method="post" action="${f.action}" class="formulier formulier-breed">
    ${Object.entries(f.invoer)
      .filter(([, value]) => value !== undefined)
      .map(([naam, waarde]) => html`<input type="hidden" name="${naam}" value="${waarde}" />`)}
    ${f.deelactie ? html`<input type="hidden" name="deelactie" value="${f.deelactie}" />` : ''}
    <fieldset class="keuze deelkeuze">
      <legend>${tekstVoor('shareRecipients')}</legend>
      <p class="hint">${tekstVoor('shareRecipientsHint')}</p>
      ${f.leden.map(({ id, label }) => html`<label><input type="checkbox" name="bericht_aan" value="${id}" /> <span class="deel-persoon">${label}</span></label>`)}
    </fieldset>
    ${f.ontbreekt ? html`<p class="hint">${tekstVoor('shareUnavailable')}</p>` : ''}
    <div class="knoppen">
      ${f.leden.length ? html`<button type="submit" class="knop dreamkit-button dreamkit-button--primary" name="delen" value="met">${tekstVoor('shareWithMessage')}</button>` : ''}
      <button
        type="submit"
        class="knop dreamkit-button${f.leden.length ? '' : ' dreamkit-button--primary'}"
        name="delen"
        value="zonder"
      >
        ${tekstVoor('shareWithoutMessage')}
      </button>
      <button type="submit" class="knop dreamkit-button" name="delen" value="annuleren">
        ${tekstVoor('cancel')}
      </button>
    </div>
  </form>`;
}

export function paginaTekst(tekstVoor: ReturnType<typeof kopijVoor>['tekst']) {
  const tekstEnKlaarAls = ([tekst, klaarAls]: (Html | string)[]) =>
    html`${String(tekst) ? html`<div class="md">${tekst}</div>` : ''}
    ${
      String(klaarAls)
        ? html`<h2 data-passage-skip>${tekstVoor('doneWhen')}</h2>
            <div class="md">${klaarAls}</div>`
        : ''
    }`;

  /** What was typed, rendered as it will look; nothing is saved. */
  const voorbeeldSectie = (rendered: (Html | string)[]) =>
    html`<section aria-labelledby="voorbeeld-kop" class="voorbeeld">
      <h2 id="voorbeeld-kop">${tekstVoor('preview')}</h2>
      <p class="hint">${tekstVoor('previewHint')}</p>
      ${
        rendered.some((veld) => String(veld))
          ? tekstEnKlaarAls(rendered)
          : html`<p class="meta">${tekstVoor('noText')}</p>`
      }
    </section>`;
  return { tekstEnKlaarAls, voorbeeldSectie };
}
