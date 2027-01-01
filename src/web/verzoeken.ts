import { html } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';
import { TEXT_MAX, WebUrl } from '../api/bodies.ts';
import type { TaakView } from '../blocks/types.ts';
import {
  HOE_VAAK,
  VERZOEK_STATUSSEN,
  VERZOEK_TYPES,
  type VerzoekStatus,
  type VerzoekType,
  type VerzoekVelden,
} from '../domein/verzoeken.ts';
import type { kopijVoor } from '../taal/kopij.ts';
import { verzoekStatusLabels } from '../taal/kopij-verzoeken.ts';

type Kopij = ReturnType<typeof kopijVoor>;
type Html = HtmlEscapedString | Promise<HtmlEscapedString>;
type Tekstsleutel = Parameters<Kopij['tekst']>[0];
const TYPE_LABELS = {
  anders: 'requestChange',
  nieuw: 'requestNew',
  vraag: 'requestQuestion',
  storing: 'requestBroken',
} as const;
const KORTE_TYPE_LABELS = {
  anders: 'requestChangeKind',
  nieuw: 'requestNewKind',
  vraag: 'requestQuestionKind',
} as const satisfies Record<VerzoekType, Tekstsleutel>;
const FREQUENTIE_LABELS = {
  dagelijks: 'requestDaily',
  wekelijks: 'requestWeekly',
  af_en_toe: 'requestSometimes',
} as const;
const OPEN = new Set<VerzoekStatus>(['ingediend', 'vragen_open', 'in_behandeling']);

export const verzoekType = (value: string | undefined) =>
  VERZOEK_TYPES.find((type) => type === value);
export const verzoekStatus = (value: string | undefined) =>
  VERZOEK_STATUSSEN.find((status) => status === value);

type Invoer = Partial<Record<string, string>>;
type Weigering = { fout: string; veld?: string };
export function verzoekInvoer(type: VerzoekType, invoer: Invoer) {
  const { titel, klaar_als, doel, nu, wie, frequentie, datum, reden, tekst } = invoer;
  const plek = invoer.plek?.trim() || undefined;
  return {
    titel,
    tekst,
    klaar_als: type === 'vraag' ? undefined : klaar_als,
    verzoek: {
      type,
      plek,
      ...(type !== 'vraag' && {
        doel,
        nu,
        hoe_vaak:
          frequentie || wie?.trim() ? { frequentie: frequentie || undefined, wie } : undefined,
        voor: datum || reden?.trim() ? { datum, reden } : undefined,
      }),
    },
  };
}

export function verzoekBevestiging(
  tekst: Kopij['tekst'],
  inhoud: ReturnType<typeof verzoekInvoer>,
) {
  const bron = inhoud.verzoek;
  const regel = (label: string, waarde?: string) =>
    waarde
      ? html`<div>
          <dt>${label}</dt>
          <dd>${waarde}</dd>
        </div>`
      : '';
  const frequentie = HOE_VAAK.find((v) => v === bron.hoe_vaak?.frequentie);
  return html`<section class="verzoekgegevens">
    <h2 class="deel-titel">${inhoud.titel}</h2>
    <dl class="gegevens">
      ${regel(tekst('requestKind'), tekst(KORTE_TYPE_LABELS[bron.type]))}
      ${regel(tekst('requestGoal'), bron.doel)} ${regel(tekst('requestNow'), bron.nu)}
      ${regel(tekst('requestPlace'), bron.plek)}
      ${regel(tekst('requestFrequency'), frequentie ? tekst(FREQUENTIE_LABELS[frequentie]) : bron.hoe_vaak?.frequentie)}
      ${regel(tekst('requestWho'), bron.hoe_vaak?.wie)}
      ${regel(tekst('requestDoneWhen'), inhoud.klaar_als)}
      ${regel(tekst('requestDue'), bron.voor?.datum)}
      ${regel(tekst('requestWhyDue'), bron.voor?.reden)}
      ${regel(tekst('requestNotes'), inhoud.tekst)}
    </dl>
  </section>`;
}

const verloop = (b: VerzoekRij) =>
  [b.gewijzigd, b.laatste_reactie?.tijd, b.laatste_verzoekactiviteit]
    .filter((tijd): tijd is string => !!tijd)
    .sort()
    .at(-1)!;

export type VerzoekRij = {
  id: string;
  titel: string;
  verzoek: VerzoekVelden | null;
  verzoek_status: VerzoekStatus | null;
  aantal_steun: number;
  gewijzigd: string;
  laatste_reactie?: { tijd: string };
  laatste_verzoekactiviteit?: string | null;
};
type VerzoekDetail = VerzoekRij & {
  auteur: string;
  samenvatting: string | null;
  samenvatting_op: string | null;
  bevestigd_op: string | null;
  steun: { id: number; naam: string }[];
  taken: readonly TaakView[];
};
export type VerzoekFout = {
  status: number;
  fout: string;
  samenvatting?: string;
  bevestigingVerouderd: boolean;
};

export function verzoekOverzicht(
  kopij: Kopij,
  pad: string,
  status: VerzoekStatus | undefined,
  verzoeken: VerzoekRij[],
  overzichtslink: (href: string, titel: string, meta: Html) => Html,
  lijstMoment: (iso: string) => Html,
) {
  const open = (b: VerzoekRij) => Number(b.verzoek_status !== null && OPEN.has(b.verzoek_status));
  const gesorteerd = [...verzoeken].sort(
    (a, b) =>
      open(b) - open(a) || b.aantal_steun - a.aantal_steun || verloop(b).localeCompare(verloop(a)),
  );
  return html`<p>
      <a class="knop dreamkit-button dreamkit-button--primary" href="${pad}/nieuw"
        >${kopij.tekst('newRequest')}</a
      >
    </p>
    <form method="get" action="${pad}" class="projectfilter verzoekfilter">
      <label for="verzoek-status">${kopij.tekst('status')}</label>
      <select id="verzoek-status" name="status">
        <option value="">${kopij.tekst('requestAllStatuses')}</option>
        ${VERZOEK_STATUSSEN.map(
          (s) =>
            html`<option value="${s}" ${status === s ? 'selected' : ''}>
              ${kopij.tekst(verzoekStatusLabels[s])}
            </option>`,
        )}
      </select>
      <button type="submit" class="knop dreamkit-button">${kopij.tekst('filterProject')}</button>
    </form>
    ${
      gesorteerd.length
        ? html`<ul class="overzichtsrijen" role="list">
            ${gesorteerd.map(
              (b) =>
                html`<li>
                  ${overzichtslink(
                    '/b/' + b.id,
                    b.titel,
                    html`${b.verzoek ? html`${kopij.tekst(KORTE_TYPE_LABELS[b.verzoek.type])} · ` : ''}
                      ${b.verzoek_status ? html`${kopij.tekst(verzoekStatusLabels[b.verzoek_status])} · ` : ''}
                      ${kopij.tekst(b.aantal_steun === 1 ? 'requestSupportCountOne' : 'requestSupportCountMany', b.aantal_steun)}
                      <br />${kopij.html('requestActivity', lijstMoment(verloop(b)))}`,
                  )}
                </li>`,
            )}
          </ul>`
        : html`<p>${kopij.tekst(status ? 'requestNone' : 'requestEmpty')}</p>`
    }`;
}

/**
 * Under a page: a task for someone, or a request (SAM-165). Both buttons weigh the same, because
 * wishes arrived as tasks while only "Nieuwe taak" stood there. Every member may do both.
 */
export const taakOfVerzoek = ({ tekst }: Kopij, project: string, pagina: string) =>
  html`<p class="pagina-keuze">${tekst('requestOrTask', tekst('newRequest'))}</p>
    <div class="acties pagina-vervolg">
      <a class="knop dreamkit-button" href="/p/${project}/taak?pagina=${pagina}"
        >${tekst('newTask')}</a
      >
      <a class="knop dreamkit-button" href="/p/${project}/verzoeken/nieuw"
        >${tekst('newRequest')}</a
      >
    </div>`;

export function nieuwVerzoekFormulier(
  kopij: Kopij,
  pad: string,
  keuze: string | undefined,
  invoer: Invoer = {},
  weigering?: Weigering,
) {
  const { tekst, html: zin } = kopij;
  const supportLink = html`<a href="https://support.dreamkit.eu">support.<wbr />dreamkit.eu</a>`;
  const type = verzoekType(keuze);
  const terug = html`<a class="knop dreamkit-button" href="${pad}">${tekst('back')}</a>`;
  const melding = weigering
    ? html`<p class="fout" id="verzoek-fout" role="alert">${weigering.fout}</p>`
    : '';
  if (keuze === 'storing')
    return html`<p>${zin('requestSupportLink', supportLink)}</p>
      <p>${terug}</p>`;
  if (!type)
    return html`<p>${zin('requestSupportLink', supportLink)}</p>
      ${melding}
      <form class="formulier" method="get" action="${pad}">
        <fieldset class="keuze mailkeuze">
          <legend>${tekst('requestType')}</legend>
          ${(['storing', ...VERZOEK_TYPES] as const).map(
            (v) =>
              html`<label
                ><input type="radio" name="type" value="${v}" required />
                <span>${tekst(TYPE_LABELS[v])}</span></label
              >`,
          )}
        </fieldset>
        <button class="knop dreamkit-button dreamkit-button--primary" type="submit">
          ${tekst('requestContinue')}
        </button>
      </form>`;

  const foutBij = (apiVeld: string) =>
    weigering?.veld === apiVeld || weigering?.veld === 'verzoek.' + apiVeld
      ? html`aria-invalid="true" aria-describedby="verzoek-fout"`
      : '';
  const gebied = (
    veld: string,
    label: string,
    voorbeeld: string,
    max: number,
    verplicht = false,
    apiVeld = veld,
  ) =>
    html`<label for="verzoek-${veld}">${label}</label>
      <textarea
        id="verzoek-${veld}"
        name="${veld}"
        rows="3"
        maxlength="${max}"
        placeholder="${voorbeeld}"
        ${foutBij(apiVeld)}
        ${verplicht ? 'required' : ''}
      >
${invoer[veld] ?? ''}</textarea>`;

  return html`<p>${zin('requestSupportLink', supportLink)}</p>
    <p class="meta">${tekst(TYPE_LABELS[type])}</p>
    <form class="formulier formulier-breed verzoekformulier" method="post" action="${pad}">
      ${melding}
      <input type="hidden" name="type" value="${type}" />
      <label for="verzoek-titel">${tekst(type === 'vraag' ? 'requestAsk' : 'title')}</label>
      <input
        type="text"
        name="titel"
        id="verzoek-titel"
        maxlength="500"
        required
        value="${invoer.titel ?? ''}"
        placeholder="${tekst(type === 'vraag' ? 'requestAskExample' : 'requestTitleExample')}"
        ${foutBij('titel')}
      />
      ${
        type === 'vraag'
          ? ''
          : html`${gebied('doel', tekst('requestGoal'), tekst('requestGoalExample'), 5000, true)}
            ${gebied('nu', tekst('requestNow'), tekst('requestNowExample'), 5000, true)}`
      }
      <label for="verzoek-plek">${tekst('requestPlace')}</label>
      <input
        type="url"
        name="plek"
        id="verzoek-plek"
        maxlength="2048"
        value="${invoer.plek ?? ''}"
        placeholder="https://voorbeeld.nl/gasten"
        ${type === 'anders' ? 'required' : ''}
        ${foutBij('plek')}
      />
      ${
        type === 'vraag'
          ? ''
          : html`<label for="verzoek-frequentie">${tekst('requestFrequency')}</label>
              <select id="verzoek-frequentie" name="frequentie" ${foutBij('hoe_vaak.frequentie')}>
                <option value="">${tekst('requestFrequencyExample')}</option>
                ${HOE_VAAK.map(
                  (v) =>
                    html`<option value="${v}" ${invoer.frequentie === v ? 'selected' : ''}>
                      ${tekst(FREQUENTIE_LABELS[v])}
                    </option>`,
                )}
              </select>
              ${gebied('wie', tekst('requestWho'), tekst('requestWhoExample'), 5000, false, 'hoe_vaak.wie')}
              ${gebied('klaar_als', tekst('requestDoneWhen'), tekst('requestDoneExample'), TEXT_MAX)}
              <label for="verzoek-datum">${tekst('requestDue')}</label>
              <input
                type="date"
                name="datum"
                id="verzoek-datum"
                value="${invoer.datum ?? ''}"
                ${foutBij('voor.datum')}
              />
              ${gebied('reden', tekst('requestWhyDue'), tekst('requestWhyDueExample'), 5000, false, 'voor.reden')}`
      }
      ${gebied('tekst', tekst('requestNotes'), '', TEXT_MAX)}
      <div class="acties verzoekacties">
        <button class="knop dreamkit-button dreamkit-button--primary" type="submit">
          ${tekst('requestSubmit')}
        </button>
        ${terug}
      </div>
    </form>`;
}

export function verzoekGegevens(
  kopij: Kopij,
  b: VerzoekDetail,
  me: { persoon: number; actor: string },
  beheer: boolean,
  indiener: number | null,
  day: (datum: string) => Html,
  fout?: VerzoekFout,
) {
  const { tekst } = kopij;
  const bron = b.verzoek;
  const eigen = b.auteur === me.actor;
  const steunt = b.steun.some((p) => p.id === me.persoon);
  const pad = '/b/' + b.id;
  const regel = (label: string, waarde?: Html | string | null) =>
    waarde
      ? html`<div>
          <dt>${label}</dt>
          <dd>${waarde}</dd>
        </div>`
      : '';
  const frequentie = bron?.hoe_vaak?.frequentie;
  const plek = bron?.plek;
  const statusadvies =
    beheer &&
    b.verzoek_status !== null &&
    OPEN.has(b.verzoek_status) &&
    b.verzoek_status !== 'vragen_open' &&
    indiener !== null &&
    b.taken.some((t) => t.status === 'open' && t.toegewezen_aan?.id === indiener);
  const advies = statusadvies
    ? html`<p class="meta" id="verzoek-statusadvies">${tekst('requestQuestionsAdvice')}</p>`
    : '';
  const melding = fout?.bevestigingVerouderd
    ? tekst(b.samenvatting ? 'requestSummaryConflict' : 'requestSummaryWithdrawn')
    : fout?.fout;
  return html`<section class="verzoekgegevens" aria-label="${tekst('requestKind')}">
    <dl class="gegevens">
      ${regel(tekst('requestKind'), bron && tekst(KORTE_TYPE_LABELS[bron.type]))}
      ${regel(
        tekst('status'),
        b.verzoek_status && html`${tekst(verzoekStatusLabels[b.verzoek_status])}${advies}`,
      )}
      ${regel(tekst('requestGoal'), bron?.doel)} ${regel(tekst('requestNow'), bron?.nu)}
      ${regel(tekst('requestPlace'), plek && WebUrl.safeParse(plek).success ? html`<a href="${plek}" rel="nofollow">${plek}</a>` : plek)}
      ${regel(tekst('requestFrequency'), frequentie && tekst(FREQUENTIE_LABELS[frequentie]))}
      ${regel(tekst('requestWho'), bron?.hoe_vaak?.wie)}
      ${regel(tekst('requestDue'), bron?.voor ? html`${day(bron.voor.datum)} · ${bron.voor.reden}` : null)}
    </dl>
    <div id="verzoekterugmelding">
      ${melding ? html`<p class="fout" role="alert">${melding}</p>` : ''}
    </div>
    ${
      b.samenvatting || beheer
        ? html`<section id="samenvatting" aria-labelledby="samenvatting-kop">
            <h2 id="samenvatting-kop">${tekst('requestSummary')}</h2>
            ${b.samenvatting ? html`<p class="verzoeksamenvatting">${b.samenvatting}</p>` : ''}
            ${
              b.bevestigd_op
                ? html`<p>${tekst('requestConfirmed')}</p>`
                : eigen && b.samenvatting && b.samenvatting_op
                  ? html`<p>${tekst('requestConfirmQuestion')}</p>
                      <form method="post" action="${pad}/bevestigen">
                        <input type="hidden" name="samenvatting_op" value="${b.samenvatting_op}" />
                        <button type="submit" class="knop dreamkit-button dreamkit-button--primary">
                          ${tekst('requestConfirm')}
                        </button>
                      </form>
                      <p><a href="#reacties">${tekst('requestReply')}</a></p>`
                  : ''
            }
            ${
              beheer
                ? html`<details class="wijzig" ${fout?.samenvatting !== undefined ? 'open' : ''}>
                    <summary>${tekst('requestEditSummary')}</summary>
                    <form method="post" action="${pad}/samenvatting" class="formulier">
                      <label for="verzoek-samenvatting">${tekst('requestSummary')}</label>
                      <textarea
                        id="verzoek-samenvatting"
                        name="tekst"
                        rows="4"
                        maxlength="${TEXT_MAX}"
                      >
${fout?.samenvatting ?? b.samenvatting ?? ''}</textarea>
                      <button type="submit" class="knop dreamkit-button dreamkit-button--primary">
                        ${tekst('save')}
                      </button>
                    </form>
                  </details>`
                : ''
            }
          </section>`
        : ''
    }
    <section id="steun" aria-labelledby="steun-kop">
      <h2 id="steun-kop">${tekst('requestSupportTitle')}</h2>
      ${
        b.steun.length
          ? html`<ul>
              ${b.steun.map(({ naam }) => html`<li>${naam}</li>`)}
            </ul>`
          : html`<p>${tekst('requestSupportEmpty')}</p>`
      }
      ${
        eigen
          ? ''
          : html`<form method="post" action="${pad}/steun">
              <button
                type="submit"
                class="knop dreamkit-button"
                name="steun"
                value="${steunt ? 'uit' : 'aan'}"
              >
                ${tekst(steunt ? 'requestWithdrawSupport' : 'requestSupport')}
              </button>
            </form>`
      }
    </section>
  </section>`;
}
