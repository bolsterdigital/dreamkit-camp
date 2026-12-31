// The bar above every page and the sign-in card (SAM-163), in the shared form of the Dreamkit
// services: the classes come from dreamkit-menu/shell.css, a copy of the portal's.
import { html } from 'hono/html';
import type { kopijVoor } from '../taal/kopij.ts';
import type { Taal } from '../taal/profieltaal.ts';
import { bundledDreamkitCatalog, dreamkitMenu } from './dreamkit-menu.ts';
import type { Instellingen } from './kolom.ts';
import type { Html } from './web.ts';

type Tekst = ReturnType<typeof kopijVoor>['tekst'];

/** The mark inline: the narrow bar shows it without the word, which a screen reader still reads. */
const merklink = html`<a class="dreamkit-menu__brand" href="/">
  <svg class="merkteken" viewBox="0 0 84 84" width="28" height="28" aria-hidden="true">
    <circle cx="36" cy="48" r="27" fill="#1c2d6e" />
    <circle cx="48" cy="36" r="27" fill="#ff7c1f" />
  </svg>
  <span class="merknaam">Camp</span>
</a>`;

/** The bar for someone who is not logged in: the mark and the Dreamkit menu. */
export const kaleKopbalk = (taal: Taal) => balk(taal, '', '');

const balk = (taal: Taal, begin: Html | string, eind: Html | string) =>
  html`<header class="kop dreamkit-bar dreamkit-menu__host">
    <div class="dreamkit-bar__start">
      ${begin} ${merklink} ${dreamkitMenu(taal, bundledDreamkitCatalog)}
    </div>
    ${eind}
  </header>`;

export function kopbalk(
  taal: Taal,
  tekstVoor: Tekst,
  account: { naam: string; identiteit: Html; ongelezen: number; instellingen: Instellingen },
) {
  const { naam, identiteit, ongelezen, instellingen } = account;
  const stip = html`<span class="inbox-badge" ${ongelezen ? '' : 'hidden'}
    ><span class="sr-inbox">${ongelezen}</span
    ><span class="sr-only"> ${tekstVoor('inboxUnread')}</span></span
  >`;
  const menuknop = html`<button
    type="button"
    id="kolom-knop"
    class="dreamkit-bar__button"
    aria-expanded="false"
    aria-controls="kolom"
  >
    <span class="kolom-teken" aria-hidden="true"></span>${tekstVoor('menu')}
  </button>`;
  const meldingen = html`<div class="inbox-nav">
    <a
      id="meldingen-link"
      class="dreamkit-bar__button"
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
        <button class="knop dreamkit-button" type="button">${tekstVoor('inboxClose')}</button>
      </div>
      <div id="meldingen-inhoud"></div>
      <div class="inbox-acties">
        <a class="knop dreamkit-button" href="/meldingen">${tekstVoor('inboxAll')}</a>
        <div id="meldingen-acties"></div>
      </div>
    </section>
  </div>`;
  return balk(
    taal,
    menuknop,
    html`<div class="dreamkit-bar__end">
      ${meldingen}
      <details class="camp-menu">
        <summary class="dreamkit-button">
          <span class="sr-only">${tekstVoor('account')}: </span>${identiteit}
          <span class="menu-stip">${stip}</span>
        </summary>
        <div class="camp-menu-inhoud">
          <p class="menu-naam">${naam}</p>
          <a class="menu-rij menu-inbox" href="/meldingen">${tekstVoor('inbox')} ${stip}</a>
          <a
            class="menu-rij"
            href="${instellingen.pad}"
            aria-current="${instellingen.stand ?? 'false'}"
            >${tekstVoor('settings')}</a
          >
          <form method="post" action="/auth/uitloggen">
            <button type="submit" class="menu-rij">${tekstVoor('signOut')}</button>
          </form>
        </div>
      </details>
    </div>`,
  );
}

const kaart = (titel: string, zin: string, rest: Html) =>
  html`<div class="dreamkit-login">
    <div class="dreamkit-login__card">
      <h1 class="dreamkit-title">${titel}</h1>
      <p class="dreamkit-login__text">${zin}</p>
      ${rest}
    </div>
  </div>`;

/** Signing in looks the same in every Dreamkit service: a card with one sentence and one button. */
export const inlogkaartVoor =
  (tekstVoor: Tekst, loginEnabled: boolean) => (titel: string, zin: string, terug: string) =>
    kaart(
      titel,
      zin,
      loginEnabled
        ? html`<a
              class="dreamkit-button dreamkit-button--primary dreamkit-button--wrap"
              href="/auth/login?terug=${encodeURIComponent(terug)}"
              >${tekstVoor('signInWithId')}</a
            >
            <p class="dreamkit-login__help">
              ${tekstVoor('signInTrouble')}
              <a href="https://support.dreamkit.eu/">${tekstVoor('signInSupport')}</a>.
            </p>`
        : html`<p class="dreamkit-login__text">${tekstVoor('signInUnavailable')}</p>`,
    );

/** The card after a failed login, which happens outside the pages and so in Dutch. */
export const weigerkaart = (titel: string, zin: string) =>
  kaart(
    titel,
    zin,
    html`<a class="dreamkit-button dreamkit-button--wrap" href="/">Naar de startpagina</a>`,
  );
