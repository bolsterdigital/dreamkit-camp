import { html } from 'hono/html';
import type { Publiek } from '../domein/publiek.ts';
import type { kopijVoor } from '../taal/kopij.ts';
import type { PaginaInvoer } from './pagina-formulier.ts';

type Tekst = ReturnType<typeof kopijVoor>['tekst'];
type Lid = { id: number; naam: string };

export function formulierIds(value: unknown): number[] {
  return (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(Number);
}

export function leesPubliek(
  form: Record<string, unknown>,
  leden: Lid[],
  persoon: number,
): Publiek | undefined {
  if (form.deelmodus === 'project') return { modus: 'project' };
  if (form.deelmodus !== 'personen') return;
  const lezers = formulierIds(form.lezers);
  if (
    !lezers.length ||
    lezers.length > 100 ||
    new Set(lezers).size !== lezers.length ||
    lezers.some((id) => id === persoon || !leden.some((l) => l.id === id))
  )
    return;
  return { modus: 'personen', lezers };
}

const naamVan = (lid: Lid, leden: Lid[]) =>
  leden.some((ander) => ander.id !== lid.id && ander.naam === lid.naam)
    ? `${lid.naam} · #${lid.id}`
    : lid.naam;

function leesLeden(publiek: Publiek | undefined, leden: Lid[]) {
  return publiek?.modus === 'personen'
    ? leden.filter((lid) => publiek.lezers.includes(lid.id))
    : leden;
}

export function publiekTekst(publiek: Publiek | undefined, leden: Lid[], tekst: Tekst) {
  return publiek?.modus === 'personen'
    ? tekst(
        'audienceNamed',
        leesLeden(publiek, leden)
          .map((lid) => naamVan(lid, leden))
          .join(', ') || tekst('audienceNobody'),
      )
    : tekst('audienceProjectFuture');
}

export function bronLezers(
  pagina: { status: string; publiek: Publiek },
  leden: Lid[],
  tekst: Tekst,
) {
  return pagina.status === 'concept'
    ? tekst('editorManagers')
    : publiekTekst(pagina.publiek, leden, tekst);
}

export function publiekRegel(
  pagina: { status: string; publiek?: Publiek },
  leden: Map<number, string>,
  tekst: Tekst,
) {
  return pagina.status === 'concept'
    ? ''
    : html`<span>
        ·
        ${publiekTekst(
          pagina.publiek,
          [...leden].map(([id, naam]) => ({ id, naam })),
          tekst,
        )}</span
      >`;
}

type Deel = {
  actie: string;
  invoer: PaginaInvoer | Record<string, string | undefined>;
  leden: Lid[];
  persoon: number;
  oud?: Publiek;
  keuze?: Publiek;
  fout?: boolean;
};

export function publiekFormulier(f: Deel, tekst: Tekst) {
  const opties = f.leden.filter((lid) => lid.id !== f.persoon);
  const gekozen = f.keuze ?? f.oud;
  const lezers = leesLeden(f.keuze, opties);
  const eerder = f.oud ? leesLeden(f.oud, opties) : [];
  const erbij = lezers.filter((lid) => !eerder.some((oud) => oud.id === lid.id));
  const eraf = eerder.filter((lid) => !lezers.some((nieuw) => nieuw.id === lid.id));
  const versmalt = f.keuze?.modus === 'personen' && (f.oud?.modus === 'project' || eraf.length > 0);
  return html`<form
    method="post"
    action="${f.actie}"
    class="formulier formulier-breed publiek-formulier"
  >
    ${Object.entries(f.invoer)
      .filter(([, value]) => value !== undefined)
      .map(([naam, waarde]) => html`<input type="hidden" name="${naam}" value="${waarde}" />`)}
    ${f.fout ? html`<p role="alert" class="fout">${tekst('audienceSelectError')}</p>` : ''}
    ${
      f.keuze
        ? html` <h2>${tekst('audienceConfirm')}</h2>
            <p>${publiekTekst(f.keuze, opties, tekst)}</p>
            <p class="hint">${tekst('audienceYou')}</p>
            ${
              f.oud
                ? html`<p>
                      ${tekst('audienceAdded', erbij.map((lid) => naamVan(lid, f.leden)).join(', ') || tekst('audienceNobody'))}
                    </p>
                    <p>
                      ${tekst('audienceRemoved', eraf.map((lid) => naamVan(lid, f.leden)).join(', ') || tekst('audienceNobody'))}
                    </p>
                    <p>${tekst('audienceHistory')}</p>
                    ${versmalt ? html`<p>${tekst('audienceReferences')}</p>` : ''}
                    <p class="hint">${tekst('audienceWarning')}</p>`
                : ''
            }
            <input type="hidden" name="deelmodus" value="${f.keuze.modus}" />
            ${f.keuze.modus === 'personen' ? f.keuze.lezers.map((id) => html`<input type="hidden" name="lezers" value="${id}" />`) : ''}
            <fieldset class="keuze deelkeuze">
              <legend>${tekst('shareRecipients')}</legend>
              <p class="hint">${tekst('audienceNotificationHint')}</p>
              ${lezers.map((lid) => html`<label><input type="checkbox" name="bericht_aan" value="${lid.id}" /> <span class="deel-persoon">${naamVan(lid, f.leden)}</span></label>`)}
            </fieldset>
            <div class="knoppen">
              <button
                type="submit"
                class="knop dreamkit-button dreamkit-button--primary"
                name="delen"
                value="bevestigd"
              >
                ${tekst('audiencePublish')}
              </button>
              <button type="submit" class="knop dreamkit-button" name="delen" value="annuleren">
                ${tekst('cancel')}
              </button>
            </div>`
        : html` <fieldset class="keuze deelkeuze">
              <legend>${tekst('audienceQuestion')}</legend>
              <label
                ><input
                  type="radio"
                  name="deelmodus"
                  value="personen"
                  ${gekozen?.modus === 'personen' ? 'checked' : ''}
                  required
                />
                <span>${tekst('audienceSpecific')}</span></label
              >
              ${opties.map((lid) => html`<label><input type="checkbox" name="lezers" value="${lid.id}" ${gekozen?.modus === 'personen' && gekozen.lezers.includes(lid.id) ? 'checked' : ''} /> <span class="deel-persoon">${naamVan(lid, f.leden)}</span></label>`)}
              <label
                ><input
                  type="radio"
                  name="deelmodus"
                  value="project"
                  ${gekozen?.modus === 'project' ? 'checked' : ''}
                  required
                />
                <span>${tekst('audienceProjectFuture')}</span></label
              >
            </fieldset>
            <div class="knoppen">
              <button
                type="submit"
                class="knop dreamkit-button dreamkit-button--primary"
                name="delen"
                value="lezers"
              >
                ${tekst('audienceNext')}
              </button>
              <button
                type="submit"
                class="knop dreamkit-button"
                name="delen"
                value="annuleren"
                formnovalidate
              >
                ${tekst('cancel')}
              </button>
            </div>`
    }
  </form>`;
}
