import { createHash } from 'node:crypto';
import { mediaCss } from '../blocks/media.ts';
import { menuCss, shellCss } from './dreamkit-menu.ts';

// One small stylesheet, served from /stijl.css so the CSP needs no inline style. Contrast
// AA or better; every control at least 44 px high; action groups wrap whole buttons.
export const CSS = `
${menuCss}
${shellCss}
@font-face { font-family: Funnel; src: url('/fonts/funnel-sans.woff2') format('woff2'); font-weight: 300 800; font-display: swap; }
@font-face { font-family: 'Bricolage Grotesque'; src: url('/fonts/bricolage-grotesque.woff2') format('woff2'); font-weight: 200 800; font-display: swap; }
.skip:not(:focus) { position:absolute; clip-path:inset(50%); }
h1,h2,h3 { font-family:var(--dreamkit-font-title); }
.wijzig summary { min-height:44px; padding-block:.7rem; cursor:pointer; color:var(--accent); }

/* What the bar takes from the top of the window: a link into the page ends below it. */
:root { --kop-hoogte:var(--dreamkit-column-top, var(--dreamkit-bar-height)); }
@media (max-height:30rem) and (max-width:1023px) {
  :root { --kop-hoogte:0px; }
  .kop { position:relative; }
}
html { scroll-padding-block-start:calc(var(--kop-hoogte) + .5rem); }
:root {
  --tekst: #0a0e1a;
  --zacht: #5b6072;
  --lijn: #d4d4dc;
  --vlak: #f1f3fa;
  --rij-hover: #edf0fa;
  --rij-ingedrukt: #dce3f6;
  --accent: #1c2d6e;
  --accent-donker: #142151;
  --fout: #a4161a;
  font-family: Funnel, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  line-height: 1.5;
  color: var(--tekst);
  background: #fff;
}
* { box-sizing: border-box; }
body { margin: 0; }
.acties { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; }

/* The bar (SAM-163) is the shared .dreamkit-bar. It stays in view, above the drawer and the
   conversation cards; on a phone with little height it scrolls along. */
.kop {
  position:sticky; inset-block-start:0; z-index:6; padding-inline:clamp(.5rem, 1.6vw, 1.5rem);
  --color-text-primary: var(--dreamkit-ink);
  --color-text-secondary: var(--dreamkit-ink-soft);
  --color-bg-hover: var(--dreamkit-hover);
  --color-bg-active: var(--dreamkit-active);
  --color-border: var(--dreamkit-line);
}
.kop .dreamkit-menu__panel { z-index: 4; }
.merkteken { flex:none; }
.merkteken circle + circle { mix-blend-mode:multiply; }
.kolom-teken { inline-size:1.1rem; block-size:.8rem; border-block:1.6px solid currentColor; background:linear-gradient(currentColor 0 0) center / 100% 1.6px no-repeat; }
/* Without a script nothing opens the drawer. All of it is also on the page or under your name. */
@media (scripting:none) { #kolom-knop { display:none; } }
.camp-menu { position:relative; }
.camp-menu > summary { position:relative; min-inline-size:44px; padding-inline:.3rem .8rem; border-radius:99px; gap:.5rem; list-style:none; }
.camp-menu > summary::-webkit-details-marker { display:none; }
.camp-menu > summary::after { content:""; flex:none; inline-size:.44em; block-size:.44em; border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:translateY(-.1em) rotate(45deg); }
.camp-menu[open] > summary::after { transform:translateY(.1em) rotate(225deg); }
.camp-menu bdi { max-inline-size:14em; overflow:hidden; text-overflow:ellipsis; font-weight:500; }
.camp-menu .avatar { background:var(--dreamkit-tint); color:var(--dreamkit-tint-text); }
.camp-menu-inhoud {
  position:absolute; z-index:4; inset-block-start:calc(100% + .35rem); inset-inline-end:0;
  inline-size:min(17rem, 100vw - 1rem); max-block-size:70dvh; overflow-y:auto; padding:.5rem;
  border:1px solid var(--dreamkit-line); border-radius:.75rem; background:var(--dreamkit-surface);
  box-shadow:0 .3em 1em rgb(0 0 0 / 15%);
}
.menu-naam { margin:0 0 .35rem; padding:.35rem .75rem .6rem; border-block-end:1px solid var(--dreamkit-line); color:var(--dreamkit-ink-soft); font-size:.875rem; overflow-wrap:anywhere; }
.menu-rij {
  display:flex; align-items:center; inline-size:100%; min-block-size:44px; padding:.5rem .75rem;
  border:0; border-radius:6px; background:none; color:var(--dreamkit-ink); font:inherit;
  font-weight:500; text-align:start; text-decoration:none; cursor:pointer;
}
.menu-rij:is([aria-current='page'],[aria-current='location']) { background:var(--dreamkit-tint); color:var(--dreamkit-tint-text); font-weight:600; }
@media (hover:hover) { .menu-rij:hover { background:var(--dreamkit-hover); color:var(--dreamkit-ink); } }
.menu-rij:active { background:var(--dreamkit-active); }
.menu-rij:focus-visible { outline:2px solid var(--dreamkit-focus); outline-offset:-2px; }
.menu-inbox, .menu-stip { display:none; }
/* Not enough room for the longest labels in one row: initials instead of the name, the
   notifications behind them, and the mark without the word next to Menu. */
@container dreamkit-bar (max-width:42em) {
  .inbox-nav, .camp-menu bdi { display:none; }
  .menu-inbox { display:flex; }
  .menu-stip { display:block; position:absolute; inset-block-start:.1rem; inset-inline-start:1.4rem; }
  .menu-stip .inbox-badge { margin:0; box-shadow:0 0 0 2px var(--dreamkit-surface); }
  .camp-menu > summary { padding-inline:.3rem .6rem; }
  #kolom-knop ~ .dreamkit-menu__brand .merknaam { position:absolute; inline-size:1px; block-size:1px; overflow:hidden; clip-path:inset(50%); }
}
@container dreamkit-bar (max-width:22em) {
  #kolom-knop { gap:.3rem; }
  .camp-menu > summary { gap:.3rem; padding-inline:.2rem .45rem; }
  .camp-menu { position:static; }
  .camp-menu-inhoud { inset-inline-end:.5rem; }
}
/* The column: a row you are in, without the page itself being a row. */
.dreamkit-column__row[aria-current='location'] { background:var(--dreamkit-tint); color:var(--dreamkit-tint-text); font-weight:600; }
@media (min-width:1024px) {
  #kolom-knop, .kruimel, .projectnav, .werkbalk > .projecten { display:none; }
  .dreamkit-with-column { --kolom:min(16rem, 32vw); }
}
.inbox-nav {position:relative;max-width:100%}
.inbox-badge:not([hidden]) {display:inline-block;background:#ba162d;width:.65em;height:.65em;border-radius:50%;margin-inline-start:.35em}
.sr-inbox,.sr-only {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
#meldingen-paneel {
  position:absolute; z-index:5; inset-inline-end:0; inset-block-start:calc(100% + .35rem);
  inline-size:27rem; max-block-size:70vh; overflow:auto; background:white;
  border:1px solid var(--lijn); border-radius:.6rem; box-shadow:0 .4rem 1.4rem #0002;
}
.inbox-paneel-kop,.inbox-acties {
  display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.4rem .75rem;
}
.inbox-paneel-kop, #meldingen-paneel .inbox-acties {padding:.35rem .75rem;}
.inbox-paneel-kop h2 {margin:0; font-size:1.05rem;}
#meldingen-paneel .inbox-acties {border-block-start:1px solid var(--lijn);}
#meldingen-acties:empty {display:none;}
.inbox-acties form {margin:0; max-inline-size:100%;}
.inbox-acties .knop {white-space:normal; overflow-wrap:normal;}
.inbox-werkbalk {margin-block-end:.65rem;}
.inbox-lijst {list-style:none; margin:0; padding:0; border-block-start:1px solid var(--lijn);}
.inbox-lijst:empty {display:none;}
.inbox-item + .inbox-item {border-block-start:1px solid var(--lijn);}
.inbox-rij {
  display:grid; grid-template-columns:1.55rem minmax(0,1fr) max-content; column-gap:.65rem;
  align-items:start; min-block-size:44px; padding:.7rem .75rem; line-height:1.35;
  color:var(--tekst); text-decoration:none; text-align:start; overflow-wrap:anywhere;
}
.inbox-rij:focus-visible {outline-offset:-3px; background:var(--rij-hover);}
@media(hover:hover) { .inbox-rij:hover {background:var(--rij-hover);} }
.inbox-rij:active {background:var(--rij-ingedrukt);}
.inbox-icoon {
  display:grid; place-items:center; min-block-size:1.55rem; border-radius:.3rem;
  background:#edf0f9; color:var(--accent); font-weight:700; font-size:.875rem;
}
.inbox-titel {display:block; font-weight:600;}
.inbox-reactie-icoon {
  position:relative; inline-size:.78rem; block-size:.58rem; border:1.5px solid currentColor;
  border-radius:.17rem;
}
.inbox-reactie-icoon::after {
  content:""; position:absolute; inset-inline-start:.08rem; inset-block-end:-.17rem;
  inline-size:.25rem; block-size:.25rem; border-inline-start:1.5px solid currentColor;
  transform:skewY(-35deg); background:#edf0f9;
}
.inbox-rij[data-open-melding]:not([data-open-melding=""]) .inbox-titel {font-weight:750;}
.inbox-context {
  display:flex; flex-wrap:wrap; gap:.05rem .45rem; margin-block-start:.15rem;
  color:var(--zacht); font-size:.875rem;
}
.inbox-persoon {color:var(--accent); font-weight:600;}
.inbox-fragment {display:block; color:var(--zacht); font-size:.875rem; margin-block-start:.25rem;}
.inbox-project {display:block; color:var(--zacht); font-size:.78rem; margin-block-start:.25rem;}
.inbox-status {
  display:grid; grid-template-columns:auto .45rem .35rem; align-items:center; justify-items:end; gap:.35rem;
  color:var(--zacht); font-size:.8rem; font-variant-numeric:tabular-nums; white-space:nowrap;
}
.inbox-status::after {
  content:""; grid-column:3; grid-row:1; inline-size:.32rem; block-size:.32rem;
  border:solid currentColor; border-width:1.5px 1.5px 0 0; transform:rotate(45deg);
}
.inbox-stip {inline-size:.45rem; block-size:.45rem; border-radius:50%; background:var(--accent);}
.inbox-stand {color:var(--zacht); margin:.6rem .75rem;}
.inbox-zonder-js {padding:0 .35rem; margin:0;}
.inbox-zonder-js button {
  min-inline-size:44px; min-block-size:44px; max-inline-size:100%; padding:.2rem .4rem; border:0;
  background:none; color:var(--accent); font:inherit; font-size:.875rem; text-decoration:underline;
  text-align:start; cursor:pointer;
}
@media(max-width:24rem) {
  .inbox-status time {max-inline-size:4rem; white-space:normal; overflow-wrap:normal; text-align:end;}
}
@media(max-width:15rem) {
  .inbox-rij {grid-template-columns:minmax(0,1fr) max-content; column-gap:.3rem; padding-inline:.35rem;}
  .inbox-icoon {display:none;}
}
@media(max-width:12rem) {
  .inbox-rij {grid-template-columns:minmax(0,1fr); row-gap:.15rem;}
  .inbox-status {grid-row:1; justify-self:end;}
  .inbox-status time {max-inline-size:none;}
}
.inbox-filters [aria-current=page] {text-decoration:underline}
.inbox-nav .knop:active,.inbox-acties .knop:active,.inbox-filters .knop:active {transform:translateY(1px)}
.wie { color: var(--zacht); min-inline-size: 0; max-inline-size: 100%; }
.persoon-met-avatar {
  display: inline-flex; gap: .45rem; align-items: center; max-inline-size: 100%;
  vertical-align: middle; overflow-wrap: anywhere;
}
.avatar {
  flex: none; inline-size: 2rem; block-size: 2rem; border-radius: 50%;
  position: relative; display: grid; place-items: center;
  overflow: hidden; background: var(--vlak); color: var(--accent); font-size: .75rem; font-weight: 700;
}
.avatar[data-foto]::after { content: ""; position: absolute; inset: 0; background-size: cover; background-position: center; }
.profiel-links { display: grid; justify-items: start; }
.profiel-links a { display: inline-block; min-block-size: 44px; min-inline-size: 44px; padding-block: .625rem; }
main { inline-size: 100%; max-width: 44rem; margin: 0 auto; padding: 1rem 1rem 4rem; overflow-wrap: anywhere; }
main:has(> .dreamkit-login) { max-width: none; padding: 0; }
.dreamkit-login { min-block-size: calc(100dvh - var(--kop-hoogte)); }
/* Hyphenation also splits words that fit on a line of their own (SAM-166). */
.dreamkit-login .dreamkit-title { margin: 0; hyphens: manual; }
main .dreamkit-title { margin: 0.5rem 0 1rem; overflow-wrap: anywhere; hyphens: auto; }
/* A page to read has a larger title than a screen to work in; its headings stay below it. */
main .leestitel { font-size: clamp(1.75rem, 3.2vw, 2.5rem); line-height: 1.1; letter-spacing: -.03em; }
:is(.md, [data-pagina-editor]) h1 { font-size: clamp(1.6rem, 2.7vw, 2.1rem); line-height: 1.12; letter-spacing: -.03em; margin: 0.5rem 0 1rem; overflow-wrap: anywhere; hyphens: auto; }
/* On a wide screen the title runs past the 44rem text column, up to 20rem further and
   never closer than 2rem to the right page edge, so an ordinary title fits on one line. */
@media (min-width: 50rem) {
  main:not(:has(.kolommen, .document-met-inhoud)) > h1 { margin-inline-end: calc(-1 * min(20rem, (100vw - var(--kolom, 0rem) - 46rem) / 2)); }
}
h2 { font-size: clamp(1.25rem, 2vw, 1.5rem); line-height: 1.25; margin: 2rem 0 0.75rem; }
:is(.md, [data-pagina-editor]) h2 { font-size: clamp(1.4rem, 2.3vw, 1.75rem); line-height: 1.2; }
a { color: var(--accent); }
a:hover { color: var(--accent-donker); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
#reacties:target:focus { outline: none; }
.meta { color: var(--zacht); margin: 0.25rem 0; }
.laat { color: var(--fout); }
.lijst { list-style: none; padding: 0; margin: 0; }
.lijst li { padding: 0.75rem 0; border-bottom: 1px solid var(--lijn); }
.lijst a { font-weight: 600; overflow-wrap: anywhere; }
main:has(.kolommen) { max-width:60rem; }
.kolommen {
  display:grid; grid-template-columns:repeat(2,minmax(0,1fr));
  gap:clamp(1.25rem,4vw,2.5rem); margin-top:1.75rem; align-items:start;
}
.startkolommen { grid-template-columns:minmax(0,1.4fr) minmax(0,1fr); }
.kolommen > section { border-block-start:2px solid var(--accent); padding-block-start:.85rem; }
.kolommen h2 { font-size:clamp(1.25rem,2vw,1.6rem); margin:0 0 .75rem; }
.projectkolommen h3 { margin-block:1.25rem .25rem; }
.projectkolommen .meta { font-size:.875rem; margin-block:0 .45rem; }
@media(max-width:46rem) { .kolommen { grid-template-columns:minmax(0,1fr); } }
.verzoekformulier :is(textarea, input, select) { min-inline-size: 0; }
.verzoekformulier textarea { field-sizing: content; min-block-size: 5rem; max-block-size: 24rem; }
.verzoekacties .knop:active, .verzoekgegevens .knop:active, .pagina-vervolg .knop:active { transform: translateY(1px); }
.pagina-keuze { margin-block: 2rem .5rem; }
h2 + .pagina-keuze { margin-block-start: .5rem; }
.pagina-vervolg { margin-block-end: 1rem; }
.verzoekgegevens { margin-block: 1.5rem; }
.verzoekgegevens .gegevens > div { grid-column: 1 / -1; }
.verzoekgegevens dd, .verzoeksamenvatting { white-space: pre-wrap; overflow-wrap: anywhere; }

.overzicht-kop { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:1rem 2rem; }
.overzicht-kop h1 { margin:0; }
.projectfilter { inline-size:fit-content; width:fit-content; display:flex; align-items:center; flex-wrap:wrap; gap:.5rem; min-width:0; max-width:100%; margin:0; }
.projectfilter.verzoekfilter { margin-block-end: 1rem; }
.projectfilter label { font-weight:600; flex-basis:100%; min-inline-size:0; overflow-wrap:anywhere; }
.projectfilter select { inline-size:auto; width:auto; font:inherit; min-width:0; max-width:100%; min-height:44px; padding:.45rem; border:1px solid var(--lijn); border-radius:.3rem; background:white; color:var(--tekst); }
.projectfilter button:active, .projectkolommen .knop:active, .uitstel-inhoud .knop:active { transform:translateY(1px); }
.overzichtsrijen, .activiteiten { list-style:none; margin:0; padding:0; }
.overzichtsrijen, .activiteiten li { border:1px solid var(--lijn); border-radius:.5rem; background:#fff; }
.overzichtsrijen li + li { border-block-start:1px solid var(--lijn); }
.overzichtslink {
  display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center;
  gap:.75rem; min-block-size:44px; min-inline-size:44px;
  padding:.55rem .85rem; border-radius:.35rem; line-height:1.35;
  color:var(--tekst); text-decoration:none;
}
.overzichtslink::after {
  content:""; inline-size:.45em; block-size:.45em; margin-inline-end:.15em;
  border:solid currentColor; border-width:1.5px 1.5px 0 0; transform:rotate(45deg);
  color:var(--zacht);
}
.overzichtstitel { display:block; font-weight:650; }
.overzicht-meta { display:block; margin:.2rem 0 0; font-size:.875rem; color:var(--zacht); }
@media(hover:hover) {
  .overzichtslink:hover { background:var(--rij-hover); color:var(--accent); }
}
.overzichtslink:focus-visible {
  outline-offset:-3px; background:var(--rij-hover); color:var(--accent);
}
.overzichtslink:active { background:var(--rij-ingedrukt); color:var(--accent); }
.activiteiten { position:relative; padding-inline-start:1.25rem; }
.activiteiten::before {
  content:""; position:absolute; inset-block:1.1rem 0; inset-inline-start:.25rem;
  border-inline-start:1px solid var(--lijn);
}
.activiteiten li { position:relative; }
.activiteiten li + li { margin-block-start:.65rem; }
.activiteiten li::before {
  content:""; position:absolute; inset-block-start:1rem; inset-inline-start:-1.25rem;
  inline-size:.5rem; block-size:.5rem; border-radius:50%;
  background:var(--accent); box-shadow:0 0 0 3px white;
}
.activiteit-rij { padding-block:.75rem; }
.activiteit-rij .overzichtstitel { font-size:1.1rem; }
.activiteit-meta {
  display:flex; flex-wrap:wrap; justify-content:space-between; gap:.15rem .75rem;
  margin:0 0 .35rem; font-size:.875rem; color:var(--zacht);
}
.activiteit-meta > span { font-weight:650; color:var(--accent); }
.activiteit-meta > * { min-inline-size:0; }
.activiteit-rij:has(blockquote) .overzicht-meta { color:var(--accent); font-weight:600; }
.activiteiten blockquote {
  margin:.55rem 0 0; padding:.1rem 0 .1rem .65rem;
  border-inline-start:2px solid var(--lijn); color:var(--zacht);
}
.laatste-reactie {
  border-block-start:1px solid var(--lijn); border-start-start-radius:0; border-start-end-radius:0;
  color:var(--accent); font-size:.875rem; font-weight:600;
}
.werkbalk { display:grid; gap:1.25rem; }
.werkbalk section { background:var(--vlak); padding:1rem; border-radius:.45rem; margin:0; }
.werkbalk p:last-child { margin-bottom:0; }
.werkbalk .wacht { border-inline-start:3px solid var(--accent); }
.werkbalk .overzichtsrijen + h2 { margin-block-start:1rem; }
.werkbalk .overzichtsrijen + h3 { margin-block-start:1rem; }
.werkbalk #bij-jou { border-inline-start:3px solid var(--accent); }
.werkfilter { margin:0; }
.uitstel-inhoud { padding:0 .85rem .75rem; }
.uitstel-inhoud p { margin:.25rem 0 .5rem; }
.gegevens { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(10rem, 100%), 1fr)); gap: 0.75rem 1.5rem; margin: 0 0 1.5rem; }
.gegevens dt { font-size: 0.875rem; color: var(--zacht); }
.gegevens dd { margin: 0; font-weight: 600; }
.md { max-width:65ch; line-height:1.65; overflow-wrap: anywhere; }
.academy-link { font-weight: 650; }
.md pre { background: var(--vlak); padding: 0.75rem; overflow-x: auto; }
.md code { background: var(--vlak); padding: 0 0.2em; }
.md-tabel { max-inline-size: 100%; margin-block: 1rem; overflow-x: auto; container-type: inline-size; }
.md-tabel table { inline-size: max-content; min-inline-size: 100%; border-collapse: collapse; }
.md-tabel th, .md-tabel td {
  max-inline-size: min(24ch, 100cqi - 1px); padding: 0.4rem 0.6rem; border: 1px solid var(--lijn);
  text-align: start; vertical-align: top; overflow-wrap: anywhere; hyphens: auto;
}
.md-tabel th { background: var(--vlak); }
.md-tabel .uitlijning-center { text-align: center; }
.md-tabel .uitlijning-right { text-align: right; }
.md-tabel .uitlijning-left { text-align: left; }
.document-grafiek, .document-kanttekening, .document-details, .document-inhoud {
  margin: 1rem 0; padding: 0.75rem 1rem; border: 1px solid var(--lijn); border-radius: 4px;
}
.document-grafiek figcaption p, .document-kanttekening > p:first-child { margin: 0; }
.document-grafiek ul { list-style: none; padding: 0; margin: 0.75rem 0 0; }
.document-grafiek li + li { margin-block-start: 0.55rem; }
.grafiek-waarde { display: flex; flex-wrap: wrap; justify-content: space-between; column-gap: 1rem; }
.document-grafiek meter { display: block; inline-size: 100%; block-size: 1rem; appearance: none; }
.document-grafiek meter::-webkit-meter-bar { background: var(--vlak); border: 0; }
.document-grafiek meter::-webkit-meter-optimum-value { background: var(--accent); }
.document-grafiek meter::-moz-meter-bar { background: var(--accent); }
.document-inhoud p { margin: 0; }
.document-inhoud ul { list-style: none; margin: 0.25rem 0 0; padding: 0; }
.document-inhoud .h3 { padding-inline-start: 1.25rem; }
.document-met-inhoud .document-tekst { min-inline-size: 0; max-inline-size: 65ch; }
.document-zijtaken { display: none; }
/* From here on a width is that of the window, with the left column (16rem) in it. The contents
   list stands beside the text from 72rem; with conversations beside it as well from 96rem. */
@media (min-width: 72rem) {
  main:has(.document-met-inhoud) { max-width: 66rem; }
  .md:has(> .document-met-inhoud) { max-width: none; }
  .document-met-inhoud {
    display: grid; grid-template-columns: minmax(0, 15rem) minmax(60%, 1fr);
    gap: 2rem; align-items: start;
  }
  .document-met-inhoud > .document-zijkolom {
    position: sticky; inset-block-start: calc(var(--kop-hoogte) + 1rem);
    max-block-size: calc(100dvh - var(--kop-hoogte) - 2rem); overflow: auto;
  }
  .document-zijkolom > .document-inhoud { margin-block-start: 0; }
  .document-zijtaken {
    display: block; margin: 1rem 0; padding: 0.75rem 1rem;
    border: 1px solid var(--lijn); border-radius: 4px;
  }
  .document-zijtaken p { margin: 0; }
  .document-zijtaken ul { list-style: none; margin: 0.25rem 0 0; padding: 0; }
  .document-zijtaken li { line-height: 1.35; }
  .document-zijtaken li + li { margin-block-start: 0.5rem; }
  .document-zijtaken .meta { display: block; margin: 0.125rem 0 0; font-size: 0.875rem; }
}
@media (min-width: 72rem) and (max-width: 95.99rem) {
  .met-passagegesprekken:has([data-passage-links]) .document-met-inhoud { display: block; }
  .met-passagegesprekken:has([data-passage-links]) .document-zijkolom {
    position: static; max-block-size: none; overflow: visible;
  }
  .met-passagegesprekken:has([data-passage-links]) .document-zijtaken { display: none; }
}
.document-kanttekening { background: var(--vlak); border-inline-start: 4px solid var(--accent); }
.document-details summary {
  min-block-size: 44px; margin-block: -0.75rem; padding-block: 0.75rem;
  cursor: pointer; color: var(--accent); font-weight: 600;
}
.document-details[open] summary { margin-block-end: 0; }
.document-status { font-weight: 650; color: var(--zacht); }
.status-positive { color: #17613c; }
.status-negative { color: var(--fout); }
.status-icoon { display: inline-block; user-select: none; margin-inline-end: .25em; }
.status-positive > .status-icoon::before { content: '✓' / ''; }
.status-negative > .status-icoon::before { content: '×' / ''; }
.status-unknown > .status-icoon::before { content: '?' / ''; }
.document-kolommen { container: document-kolommen / inline-size; margin-block: 1rem; }
.document-kolommen-rij { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
.document-kolommen-rij > div { min-inline-size: 0; padding-block-start: .5rem; border-block-start: 1px solid var(--lijn); }
.document-kolommen-rij > div > :first-child { margin-block-start: 0; }
.document-kolommen-rij > div > :last-child { margin-block-end: 0; }
@media (min-width: 46rem) {
  @container document-kolommen (min-width: 22rem) {
    .document-kolommen-rij.kolommen-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @container document-kolommen (min-width: 29rem) {
    .document-kolommen-rij.kolommen-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }
  @container document-kolommen (min-width: 32rem) {
    .document-kolommen-rij.kolommen-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
}
.markdown-voorbeelden { inline-size: 100%; }
.markdown-voorbeelden summary { min-block-size: 44px; padding-block: .625rem; cursor: pointer; color: var(--accent); font-weight: 600; }
.markdown-voorbeelden summary:hover { text-decoration: underline; }
.markdown-voorbeelden summary:active { color: var(--accent-donker); background: var(--vlak); }
.markdown-voorbeelden pre { padding: .75rem; background: var(--vlak); white-space: pre-wrap; overflow-wrap: anywhere; }
.md blockquote, .pagina-editor-kaart[data-kind='quote'] blockquote { margin: 0; padding-inline-start: 1rem; border-inline-start: 3px solid var(--lijn); color: var(--zacht); }
.beurt { margin-block: 1.25rem; padding: 1rem; background: var(--vlak); border-inline-start: 4px solid var(--accent); border-radius: .3rem; }
.beurt h2 { margin: 0 0 .5rem; font-size: clamp(1.2rem, 2vw, 1.5rem); line-height: 1.25; overflow-wrap: anywhere; }
.beurt > :last-child { margin-block-end: 0; }
.beurt .stand { padding: 0; border: 0; }
.stand { background: var(--vlak); padding: 0.75rem 1rem; border-left: 4px solid var(--accent); }
.reacties { list-style: none; padding: 0; margin: 0 0 1.5rem; }
.reacties li { padding: 0.75rem 0; border-bottom: 1px solid var(--lijn); }
.reacties > li:is(:target, [data-reactie-doel]) {
  background: var(--vlak); outline: 2px solid var(--accent); outline-offset: -2px;
  border-radius: 4px; padding-inline: .5rem; scroll-margin-block: .5rem;
}
.reactie-kop {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 0 .5rem;
}
.reactie-kop .meta { min-inline-size: 0; overflow-wrap: anywhere; }
.reactie-link {
  display: inline-flex; align-items: center; min-block-size: 44px; min-inline-size: 44px;
  max-inline-size: 100%; padding-inline: .25rem; font-size: .875rem; border-radius: 4px;
}
.reactie-link:hover { background: var(--rij-hover); }
.reactie-link:active { background: var(--rij-ingedrukt); }
.reactie-link:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
@media (hover: hover) and (pointer: fine) and (not (any-pointer: coarse)) {
  .reacties > li:not(:hover, :focus-within) > .reactie-kop .reactie-link:not([data-copied]) { opacity: 0; }
}
.formulier { display: flex; flex-direction: column; align-items: flex-start; gap: 0.5rem; margin-top: 1rem; }
.formulier label { font-weight: 600; }
.paginabijlagen h2 { font-size:clamp(1.25rem, 2vw, 1.6rem); margin-block:1.5rem .5rem; }
.paginabijlagen h2 span { color:var(--zacht); font-size:.8em; font-weight:400; }
.bijlagenlijst {
  display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 12rem), 1fr));
  gap:.375rem; list-style:none; margin:0 0 .375rem; padding:0;
}
.bijlagenlijst li { min-inline-size:0; }
.bijlage-link {
  display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; gap:.5rem;
  inline-size:fit-content; max-inline-size:100%; min-block-size:44px; padding:.375rem;
  border:1px solid var(--lijn); border-radius:.4rem; overflow-wrap:anywhere; text-decoration:none;
}
.bijlagenlijst .bijlage-link { inline-size:100%; block-size:100%; }
.bijlage-link:hover { background:var(--rij-hover); border-color:var(--accent); }
.bijlage-link:active { background:var(--rij-ingedrukt); }
.bijlage-link :is(img,.bijlage-type) {
  display:grid; place-items:center; inline-size:clamp(2.5rem, 10vw, 4.5rem); block-size:3rem;
  object-fit:contain; border-radius:.25rem; background:var(--vlak); color:var(--zacht); font-size:.75rem; font-weight:600;
}
.bijlage-naam { font-size:.9rem; line-height:1.3; }
.bijlage-teken { font-size:1.25rem; line-height:1; color:var(--accent); }
.bijlagen-toevoegen > summary {
  cursor:pointer; padding-block:.625rem; min-block-size:44px; min-inline-size:44px;
  color:var(--accent); font-weight:600;
}
.bijlagen-toevoegen > summary:hover { background:var(--rij-hover); }
.bijlagen-toevoegen > summary:active { background:var(--rij-ingedrukt); }
@media (max-width:12rem) {
  .bijlage-link { grid-template-columns:minmax(0, 1fr) auto; }
  .bijlage-link :is(img,.bijlage-type) { grid-column:1 / -1; }
}

${mediaCss}
.formulier input[type='file'] { max-inline-size: 100%; }
.formulier input[type='file']::file-selector-button { min-block-size: 44px; }

.afbeelding-upload {
  display:flex; flex-direction:column; align-items:flex-start; gap:.4rem;
  inline-size:min(100%, 40rem); min-inline-size:0; border:1px dashed var(--zacht);
  border-radius:.5rem; padding:clamp(.25rem, 2vw, 1rem); background:var(--vlak);
}
.afbeelding-upload input { inline-size:100%; min-inline-size:0; font:inherit; }
.afbeelding-upload input:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.afbeelding-upload input::file-selector-button { cursor:pointer; }
.afbeelding-status { margin:0; overflow-wrap:anywhere; }
.afbeelding-status:empty { margin:0; block-size:0; }
.afbeelding-upload [hidden], .afbeelding-drop-overlay[hidden] { display:none; }
.afbeelding-verwijder:active { transform:translateY(1px); }
@media (hover:none) { .afbeelding-sleephint { display:none; } }
.afbeelding-drop-overlay {
  position:fixed; z-index:20; inset:0; display:flex; flex-direction:column;
  gap:clamp(.5rem, 2vw, 1.5rem); padding:clamp(.5rem, 3vw, 2rem);
  background:#f1f3faf5; color:var(--accent); text-align:center;
}
.afbeelding-drop-overlay > p { font-family:var(--dreamkit-font-title); font-size:clamp(1.25rem, 3vw, 2rem); font-weight:700; margin:0; }
.afbeelding-drop-doelen { display:flex; flex:1; gap:clamp(.5rem, 2vw, 1.5rem); min-block-size:0; }
.afbeelding-drop-doel {
  display:grid; place-items:center; flex:1; min-inline-size:0; padding:1rem;
  border:3px dashed var(--accent); border-radius:1rem; background:#fff;
  font-size:clamp(1rem, 2.5vw, 1.75rem); font-weight:700; overflow-wrap:break-word;
}
.afbeelding-drop-doel.actief { border-style:solid; background:var(--rij-ingedrukt); }
@media (max-width:40rem) { .afbeelding-drop-doelen { flex-direction:column; } }

.dash-code { display: block; inline-size: min(100%, 48ch); margin-block: .4rem; }
.dash-machtigingen li + li { margin-block-start: 1.25rem; }
.hint { color: var(--zacht); font-weight: 400; font-size: 0.875rem; margin: 0; }
.keuze { min-inline-size: 0; max-inline-size: 100%; border: 0; padding: 0; margin: 0 0 0.5rem; display: flex; flex-direction: column; gap: 0.25rem; }
.keuze legend { font-weight: 600; padding: 0; margin-bottom: 0.25rem; }
.keuze label { display: flex; align-items: center; gap: 0.5rem; min-height: 44px; }
.formulier .vinkje { display: flex; align-items: center; gap: 0.5rem; min-height: 44px; font-weight: 400; }
.vinkje input { flex: 0 0 auto; width: 1.25rem; height: 1.25rem; margin: 0; }
.keuze input { flex: 0 0 auto; width: 1.25rem; height: 1.25rem; margin: 0; }
.deelkeuze label { cursor: pointer; }
.deelkeuze label:focus-within { outline: 2px solid var(--accent); outline-offset: -2px; }
.publiek-formulier .knop:active { transform: translateY(1px); }
.publiek-formulier .deelkeuze label:active { background: var(--rij-ingedrukt); }
.publiek-formulier h2, .deel-titel { line-height: 1.2; overflow-wrap: anywhere; }
.deel-persoon { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem; min-inline-size: 0; }
@media (max-width: 16rem) {
  .deel-persoon .persoon-met-avatar { flex-direction: column; align-items: flex-start; }
}
.mailkeuze { inline-size: min(100%, 34rem); gap: 0.375rem; }
.mailkeuze legend { color: var(--zacht); font-size: 0.875rem; font-weight: 500; margin-block-end: 0.625rem; }
.mailkeuze label {
  align-items: flex-start; gap: 0.625rem; line-height: 1.35;
  border: 1px solid var(--lijn); border-radius: 6px; padding: 0.75rem;
  cursor: pointer; overflow-wrap: normal;
}
.mailkeuze input { margin-block-start: 0.09em; accent-color: var(--accent); }
.mailkeuze label:has(input:checked) { border-color: var(--accent); background: var(--vlak); }
.mailkeuze label:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (hover: hover) {
  .mailkeuze label:hover { border-color: var(--accent); }
}
.mailkeuze label:active { background: var(--vlak); }
.mailkeuze .hint { display: block; margin-block-start: 0.125rem; line-height: 1.35; }
/* A text field is as wide as a comfortable line of prose; the page editor keeps the full width. */
textarea {
  width: 100%; max-inline-size: 65ch; font: inherit; padding: 0.5rem; border: 1px solid var(--zacht); border-radius: 4px;
}
#pagina-tekst, #pagina-klaar-als { max-inline-size: none; }
.pagina-formulier { margin-block-start: 0; gap: .375rem; }
.pagina-context { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .75rem; color: var(--zacht); font-size: .9rem; }
.pagina-context #pagina-soort { width: auto; min-width: min(100%, 8rem); max-width: 100%; }
[data-bewaar-geblokkeerd] #pagina-soort { appearance: none; color: var(--zacht); border-color: var(--lijn); }
.pagina-context .pagina-publiek { flex-basis: 100%; }
.pagina-titel { margin: .25rem 0 0; }
.pagina-titel #pagina-titel { font: inherit; letter-spacing: inherit; line-height: inherit; color: inherit; display: block; width: 100%; max-inline-size: none; min-height: 44px; margin: 0; padding: 0; border: 0; background: transparent; resize: none; overflow: hidden; overflow-wrap: anywhere; }
.pagina-titel #pagina-titel:focus-visible, .pagina-schrijftekst:focus-visible { outline: none; box-shadow: -2px 0 var(--accent); }
.pagina-titel #pagina-titel[aria-invalid="true"] { box-shadow: -2px 0 var(--fout); }
.pagina-formulier .hint { margin-block: .25rem; }
.pagina-formulier [data-bewaar-opnieuw][hidden], .pagina-formulier [data-bewaar-bijlagen][hidden], .pagina-formulier [data-herstelwaarschuwing][hidden] { display:none; }
.pagina-formulier .knop:active:not(:disabled) { transform: translateY(1px); }
.pagina-editor-meer > summary { width: fit-content; gap: .5rem; }
.pagina-editor-meer > summary::-webkit-details-marker { display: none; }
.pagina-editor-meer[open] > summary span { transform: rotate(180deg); }
.pagina-editor-meer .markdown-voorbeelden { margin-block-start: .5rem; }
[data-klaar-als] label { display: block; }
[data-pagina-editor], [data-editor-fields], .pagina-editor-regel, .pagina-editor-kaart { min-inline-size: 0; max-inline-size: 100%; }
[data-editor-fields]:not([hidden]) { display: block; max-width: 65ch; line-height: 1.65; }
.pagina-editor-regel { position: relative; display: flow-root; }
.pagina-editor-regel + :is(.pagina-editor-structuur,.pagina-editor-kaart), :is(.pagina-editor-structuur,.pagina-editor-kaart) + .pagina-editor-regel { margin-block-start: .65rem; }
.pagina-editor-regel:not(:last-child):has(.lege-regel):not(:focus-within):not(:has([data-editor-insert])) { margin-block-start: 0; }
.pagina-editor-regel:not(:last-child):not(:focus-within):not(:has([data-editor-insert])) > .lege-regel { block-size: .35rem; min-block-size: .35rem; overflow: hidden; }
.pagina-schrijftekst { white-space: pre-wrap; overflow-wrap: anywhere; min-inline-size: 0; min-block-size: 1lh; width: 100%; font: inherit; letter-spacing: inherit; caret-color: var(--accent); }
.pagina-schrijftekst[data-field='text'].lege-regel::before { content: attr(aria-placeholder); color: var(--zacht); pointer-events: none; position: absolute; inset-inline: 0; overflow-wrap: anywhere; }
.pagina-schrijftekst[data-field='text'].lege-regel:not(:focus)::before { content: none; }
.pagina-schrijftekst [data-opmaak='link'] { color: var(--accent); text-decoration: underline; }
::highlight(pagina-selectie) { background: #d7e5fa; color: inherit; }
.pagina-editor-kaart textarea { display: block; max-inline-size: none; min-block-size: 44px; resize: none; overflow: hidden; overflow-wrap: break-word; }
.pagina-editor-regel:only-child .pagina-schrijftekst { min-block-size: 3lh; }
.pagina-editor-invoegen { margin-block: .25rem; gap: .4rem; }
.pagina-editor-regel:has(.pagina-schrijftekst:not(.lege-regel)) .pagina-editor-invoegen { position: sticky; bottom: calc(var(--editor-obscured-bottom, 0px) + .25rem); z-index: 1; }
.pagina-opmaak:not([hidden]) { position: fixed; z-index: 7; overflow: auto; overscroll-behavior: contain; padding: .25rem; border: 1px solid var(--lijn); border-radius: .4rem; background: white; box-shadow: 0 .2rem .8rem #0002; }
.pagina-opmaak .knoppen { display: flex; flex-wrap: wrap; margin: 0; gap: .25rem; }
.pagina-opmaak .knop { flex: 0 1 auto; }
.pagina-opmaak [aria-pressed='true'] { background: var(--vlak); outline: 2px solid currentColor; outline-offset: -2px; }
.pagina-opmaak input { width: 100%; min-width: 0; min-height: 44px; }
.pagina-editor-acties { margin: .5rem 0; }
.pagina-editor-kaart { margin: 0; padding: .5rem clamp(.25rem, 2vw, .75rem) .75rem; border: 0; border-inline-start: 4px solid var(--accent); border-radius: 4px; }
.pagina-editor-kaart legend { font-weight: 600; }
.pagina-editor-kaart label { display: block; margin-block-end: .5rem; }
.pagina-editor-kaart :is([data-field='title'],[data-field='body']) { border-color: transparent; background: transparent; }
.pagina-editor-kaart input[data-field='title'] { font-weight: 650; }
.pagina-editor-kaart textarea { font-weight: 400; }
.pagina-editor-structuur { margin: 0; min-inline-size: 0; }
.pagina-editor-structuur:not(h1, h2), .pagina-editor-kaart[data-kind='quote'] blockquote { line-height: 1.65; }
.pagina-editor-structuur .pagina-schrijftekst { min-block-size: 44px; }
.pagina-editor-structuur:is(h1,h2,h3,h4,h5,h6) .pagina-schrijftekst { padding-block-end: .12em; }
.pagina-editor-structuur:is(ul,ol) { padding-inline-start: min(2.5rem, 15%); }
.pagina-editor-structuur li .pagina-schrijftekst { display: block; }
.pagina-editor-kaart[data-kind='quote'] { padding: 0; border: 0; }
.pagina-editor-kaart[data-kind='quote'] blockquote .pagina-schrijftekst { color: inherit; font-weight: normal; }

.pagina-editor-kaart[data-kind='details'] { border: 1px solid var(--lijn); background: var(--vlak); }
[data-editor-menu]:not([hidden]) { max-inline-size: 24rem; padding: .25rem; border: 1px solid var(--lijn); border-radius: .4rem; background: white; box-shadow: 0 .2rem .8rem #0002; }
[data-editor-menu] button { justify-content: space-between; gap: .5rem; inline-size: 100%; }
[data-editor-menu] button + button { margin-block-start: .25rem; }
[data-editor-menu] p { margin: .25rem; }
.pagina-referenties { min-inline-size: 0; max-inline-size: 100%; background: white; border: 1px solid var(--lijn); border-radius: .4rem; padding: .25rem; box-shadow: 0 .2rem .8rem #0002; }
.pagina-referenties label, .pagina-referenties input { display: block; inline-size: 100%; min-inline-size: 0; }
.pagina-referenties input { min-block-size: 44px; }
.pagina-referenties [role='listbox'] { display: grid; gap: .25rem; }
[data-editor-menu]:not([hidden]), .pagina-referenties:not([hidden]) { position: fixed; z-index: 6; overflow: auto; overscroll-behavior: contain; }
.pagina-referenties .knop { display: block; min-block-size: 44px; inline-size: 100%; text-align: start; white-space: normal; overflow-wrap: anywhere; }
.pagina-referenties .pagina-beeldkeuze, .pagina-beeldvoorbeeld {
  display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; text-align: start;
}
.pagina-beeldkeuze img, .pagina-beeldvoorbeeld img {
  inline-size: clamp(2.5rem, 10vw, 4.5rem); block-size: 3rem;
  object-fit: contain; border-radius: .25rem; background: var(--vlak);
}
.pagina-beeldkeuze span, .pagina-beeldvoorbeeld span { flex: 1 1 10ch; min-inline-size: 0; overflow-wrap: anywhere; font-size: .9rem; line-height: 1.3; }
.pagina-beeldvoorbeeld { margin-block-end: .75rem; overflow-wrap: anywhere; }
@media (max-width: 12rem) {
  .pagina-beeldkeuze, .pagina-beeldvoorbeeld { flex-direction: column; align-items: flex-start; }
  .pagina-beeldkeuze span, .pagina-beeldvoorbeeld span { flex-basis: auto; max-inline-size: 100%; }
}
.pagina-referenties small { display: block; font-weight: normal; }
.pagina-referenties [aria-selected='true'] { outline: 2px solid currentColor; outline-offset: -2px; background: var(--vlak); }
.pagina-referenties p { margin: .25rem; }
.pagina-referenties p:empty { display: none; }
[data-pagina-editor] [hidden], #pagina-tekst[hidden], label[for="pagina-tekst"][hidden] { display: none; }
[data-pagina-editor] .knop { padding-inline: clamp(.25rem, 2vw, 1rem); }
[data-pagina-editor] .knop:active:not(:disabled) { transform: translateY(1px); }
.pagina-formulier .knop:disabled { opacity: 1; color: var(--zacht); border-color: var(--lijn); background: white; cursor: default; transform: none; }
textarea[aria-invalid='true'] { border-color: var(--fout); }
.fout { color: var(--fout); font-weight: 600; margin: 0; }
/* Every .knop is a .dreamkit-button; in a row it moves whole, and alone on its line a long label
   wraps between words. */
.knop { min-inline-size: 44px; max-inline-size: 100%; white-space: normal; overflow-wrap: normal; }
.knop:hover:not(:disabled) { color: var(--dreamkit-ink); }
.knop.dreamkit-button--primary:hover:not(:disabled) { color: var(--dreamkit-action-text); }
.acties form { margin: 0; max-inline-size: 100%; }
.geschiedenis { margin-top: 2rem; }
.geschiedenis summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; font-weight: 600; }
.geschiedenis ol { color: var(--zacht); padding-left: 1.25rem; }
h3 { font-size: 1.1rem; margin: 1.5rem 0 0.25rem; }
.blok { margin: 1rem 0; padding: 0.5rem 1rem; border: 1px solid var(--lijn); border-left: 4px solid var(--accent); border-radius: 4px; }
.blok p { margin: 0.25rem 0; }
.blok .lijst li:last-child { border-bottom: 0; }
.blok-titel a { font-weight: 600; }
.blok-onbekend { border-left-color: var(--zacht); }
.formulier-breed { align-items: stretch; }
.formulier-breed .keuze label { font-weight: 400; }
input[type='text'], input[type='date'], input[type='url'], select {
  width: 100%; min-height: 44px; font: inherit; padding: 0.5rem; border: 1px solid var(--zacht); border-radius: 4px;
}
/* WebKit’s native select ignores min-height on touch devices. */
#pagina-soort { height: max(44px, 2.75em); }
#aanleverlink { max-inline-size: 40ch; }
input[aria-invalid='true'] { border-color: var(--fout); }
.taakformulier input[type='text'] { max-inline-size: 40ch; }
.taakformulier input[type='date'] { max-inline-size: min(100%, 15ch); min-inline-size: 0; }
.taakformulier select { max-inline-size: min(100%, 36ch); }
.taakformulier pre, .geschiedenis li { white-space: pre-wrap; }
.knoppen { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
.volgen { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; margin: 1.5rem 0 0; }
.volgen p { margin: 0; flex: 0 1 auto; }
.volgen .fout { flex-basis: 100%; }
.concepten { margin: 1rem 0 1.5rem; padding: 0.5rem clamp(0.5rem, 3vw, 1rem); border: 2px dashed var(--accent); border-radius: 4px; background: var(--vlak); }
.concepten h3 { margin-top: 0.5rem; }
.concept-label { color: var(--accent); text-transform: uppercase; letter-spacing: 0.04em; }
.voorbeeld { margin: 1rem 0; padding: 0 1rem 1rem; border: 2px dashed var(--lijn); border-radius: 4px; }
.huidige { margin: 1rem 0; padding: 0.5rem 1rem; background: var(--vlak); }
.huidige summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; font-weight: 600; }
.huidige pre, pre.huidige { white-space: pre-wrap; overflow-wrap: anywhere; }
.passage { border-block-start: 1px solid var(--lijn); margin-block: 1.5rem; }
.passage blockquote, .passage-citaat { margin-inline: 0; padding-inline-start: .75rem; border-inline-start: 3px solid var(--lijn); }
.passage .passage-citaat-weergave {
  margin: 0; padding-inline-start: .625rem; border-inline-start-width: 2px;
  color: var(--zacht); font-size: .9rem; line-height: 1.4; overflow-wrap: anywhere;
}
.passage-mention { display: flex; align-items: center; gap: .5rem; min-block-size: 44px; }
[data-mention-suggestions] {
  position: fixed; inset: auto; margin: 0; z-index: 8; box-sizing: border-box;
  background: white; color: var(--tekst); border: 1px solid var(--lijn); border-radius: .55rem;
  padding: .25rem; box-shadow: 0 .4rem 1rem #0002; overflow: auto; overscroll-behavior: contain;
}
.mention-group + .mention-group { border-block-start: 1px solid var(--lijn); margin-block-start: .25rem; }
.mention-group-label { padding: .35rem .5rem; font-weight: 600; }
[data-mention-suggestions] .knop {
  display: block; width: 100%; text-align: start; padding: .35rem .5rem;
  border-color: transparent; overflow-wrap: anywhere;
}
[data-mention-suggestions] small { display: block; font-weight: normal; }
[data-mention-suggestions] [aria-selected="true"] { outline: 2px solid currentColor; outline-offset: -2px; background: var(--vlak); }
[data-mention-suggestions] .knop:active { transform: translateY(1px); }
.mention-surface { position: relative; inline-size: 100%; min-width: 0; }
.mention-surface textarea { display: block; }
.mention-mirror { position: absolute; overflow: hidden; pointer-events: none; color: transparent; }
.mention-mirror mark { color: transparent; background: #394ea51c; text-decoration: underline var(--accent); }
.comment-mentions { display: flex; flex-wrap: wrap; gap: .35rem; }
.comment-mentions strong { padding: .05rem .4rem; border-radius: .25rem; background: var(--vlak); color: var(--accent); }
.passage .knop:active, #passage-selectie:active { transform: translateY(1px); }
.passage :is(h3, textarea, .knop):focus-visible, .passage-verwijzing:focus-visible { outline: 3px solid var(--accent); }
.passage [hidden], .passage-plek [hidden] { display: none; }
.passage-plek { position: relative; min-inline-size: 0; }
.passage-markers { position: absolute; }
#pagina-tekst-lezen:has(.passage-markers) { padding-inline-end: 48px; }
#pagina-titel-lezen:has(+ .passage-plek .passage-markers) { padding-inline-end: 60px; }
::highlight(passage-citaat) { background-color: #fff0bc; }
::highlight(passage-actief) { background-color: #ffe487; }
@media (forced-colors: active) {
  ::highlight(passage-citaat) { background-color: Mark; color: MarkText; }
  ::highlight(passage-actief) { background-color: Highlight; color: HighlightText; }
}
.passage-verwijzing {
  --marker-achtergrond: #fff;
  position: relative; display: inline-grid; place-items: center; vertical-align: middle;
  inline-size: 44px; block-size: 44px; border-radius: .375rem; background: var(--marker-achtergrond);
  -webkit-user-select: none; user-select: none;
}
.passage-verwijzing:hover, .passage-verwijzing[aria-current] { --marker-achtergrond: var(--vlak); }
.passage-verwijzing:active { transform: translateY(1px); }
.passage-markerlabel {
  position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%);
}
.passage-verwijzing::before, .passage-verwijzing::after { content: ''; border: 1.5px solid currentColor; }
.passage-verwijzing::before {
  inline-size: .95rem; block-size: .67rem; border-radius: .24rem; transform: translateY(-.1rem);
}
.passage-verwijzing::after {
  position: absolute; top: calc(50% + .155rem); left: calc(50% - .29rem);
  inline-size: .24rem; block-size: .23rem; border-top: 0; border-right: 0;
  background: var(--marker-achtergrond); transform: skewY(-32deg);
}
.passage-teller {
  border: 0; color: var(--accent); cursor: pointer; font: inherit; font-size: .875rem;
  grid-template-columns: auto auto; gap: .2rem; padding-inline: .25rem;
  inline-size: 56px;
}
.passage-teller::after { left: .55rem; }
.passage-conceptverwijzing::before {
  background: linear-gradient(currentColor, currentColor) center / .38rem 1px no-repeat,
              linear-gradient(currentColor, currentColor) center / 1px .38rem no-repeat;
}
.passage-tijdelijk[aria-current] { display: none; }
.passage-voorbeeld { display: block; font-size: .875rem; color: var(--zacht); }
#passage-keuze .lijst li { padding: 0; }
#passage-keuze .lijst a {
  position: relative; display: block; min-block-size: 44px;
  padding: .65rem 1.25rem .65rem .25rem; text-decoration: none;
}
#passage-keuze .lijst a:is(:hover, :focus-visible) { background: var(--vlak); }
#passage-keuze .lijst a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
#passage-keuze .lijst a::after {
  content: ''; position: absolute; inset-block-start: 50%; inset-inline-end: .5rem;
  inline-size: .35rem; block-size: .35rem; border: solid var(--zacht); border-width: 0 1px 1px 0;
  transform: translateY(-50%) rotate(-45deg);
}
#passage-keuze .lijst a .meta { margin: .25rem 0 0; font-weight: normal; }
@media (min-width: 78rem) {
  #pagina-tekst-lezen:has(.passage-markers):not(:has(.document-met-inhoud)) {
    padding-inline-end: 0;
  }
}
.passage-kop {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: .25rem .75rem;
}
.passage-kop h3 { margin: 0; }
.passage-zwevend {
  --passage-padding: .75rem;
  position: fixed; z-index: 5; width: 22rem; margin: 0;
  padding: 0 var(--passage-padding) var(--passage-padding);
  overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
  scroll-padding-block-end: var(--passage-padding);
  background: #fff; border: 1px solid var(--lijn); border-inline-start: 3px solid var(--accent);
  border-radius: .5rem; box-shadow: 0 .45rem 1.25rem #0a0e1a26; line-height: 1.5;
}
.passage-zwevend[data-passage-placement='overlay'] { border-inline-start: 1px solid var(--lijn); }
.passage-zwevend .passage-kop {
  position: sticky; inset-block-start: 0; z-index: 1;
  margin-inline: calc(-1 * var(--passage-padding)); padding: .5rem var(--passage-padding);
  background: #fff; border-block-end: 1px solid var(--lijn);
}
.passage-zwevend[data-passage-scrollkop] .passage-kop { position: static; }
.passage-zwevend .passage-sluiten { padding-inline: .5rem; border-color: transparent; font-size: .9rem; }
.passage-zwevend .passage-sluiten:hover { color: var(--accent); background: var(--rij-hover); }
.passage-zwevend .passage-sluiten:active { background: var(--rij-ingedrukt); }
.passage-zwevend > blockquote {
  margin-block: .75rem .375rem; padding-block: .25rem;
  color: var(--zacht); background: var(--vlak);
}
.passage-zwevend > .meta, .passage-reactie-meta time { font-size: .8125rem; }
.passage-reactie-meta { line-height: 1.35; }
.passage-reactie-meta strong { color: var(--tekst); }
.passage-reactie-meta time { display: block; margin-block-start: .125rem; }
.passage-reactie-meta .avatar { inline-size: 1.75rem; block-size: 1.75rem; }
@media (min-width: 22rem) {
  .passage-reactie-meta:has(.avatar) time { padding-inline-start: 2.2rem; }
}
.passage-zwevend .reacties .md > :first-child { margin-block-start: .375rem; }
.passage-zwevend .reacties .md > :last-child { margin-block-end: 0; }
#passage-aanmaken[data-passage-placement='overlay'] .passage-kop { padding-block: .25rem; }
#passage-aanmaken[data-passage-placement='overlay'] form[data-mention-editor],
#passage-aanmaken[data-passage-placement='overlay'] [data-passage-message] {
  inline-size: 100%; gap: .375rem; margin-block-start: .625rem;
}
#passage-aanmaken[data-passage-placement='overlay'] [data-passage-message] textarea {
  block-size: calc(2lh + .75rem + 2px); padding: .375rem .5rem; resize: vertical;
}
#passage-aanmaken[data-passage-placement='overlay'] [data-mention-hint] { line-height: 1.35; }
.passage-zwevend [data-passage-message] textarea:focus {
  border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: -2px;
}
/* Keep the reading column in place whether the conversation is open or closed. */
@media (min-width: 78rem) {
  main.met-passagegesprekken:not(:has(.document-met-inhoud)) {
    max-width: 44rem; margin-inline-start: max(0px, calc((100% - 68rem) / 2));
  }
  main.met-passagegesprekken:not(:has(.kolommen, .document-met-inhoud)) > h1 {
    margin-inline-end: calc(-1 * min(20rem, (100vw - var(--kolom, 0rem) - 68rem) / 2));
  }
}
@media (min-width: 94rem) {
  main.met-passagegesprekken:has(.document-met-inhoud) {
    margin-inline-start: max(0px, calc((100% - 88rem) / 2));
  }
}
.passage-snel a { display: inline-block; padding-block: .625rem; min-block-size: 44px; }
[data-passage-links] li { padding: 0; white-space: normal; }
[data-passage-links] a {
  display: block; position: relative; padding: .875rem 1.65rem .875rem .75rem;
  text-decoration: none; line-height: 1.4; min-block-size: 44px;
}
[data-passage-links] a::after {
  content: ''; position: absolute; inset-block-start: 50%; inset-inline-end: .75rem;
  inline-size: .45rem; block-size: .45rem; border: solid var(--accent); border-width: 1.5px 1.5px 0 0;
  transform: translateY(-50%) rotate(45deg);
}
[data-passage-links] a:is(:hover, :focus-visible) { background: var(--rij-hover); }
[data-passage-links] a:active { background: var(--rij-ingedrukt); }
[data-passage-links] a:focus-visible { outline-offset: -3px; }
[data-passage-links] a > span:not([hidden]), #passage-keuze a > span:not([hidden]) { display: block; }
[data-passage-heading] { font-weight: 650; margin: .5rem 0 0; }
[data-passage-heading]:empty { display: none !important; }
.passage-fragment, [data-passage-links] .meta, [data-concept-preview] {
  margin-block: .25rem; font-size: .875rem; color: var(--zacht); font-weight: 400;
}
.passage-vraag { color: var(--tekst); }
[data-concept-preview] { padding: .4rem .5rem; border-radius: .25rem; background: var(--vlak); color: var(--accent); }
[data-concept-preview].gewijzigd { border-inline-start: 3px solid currentColor; }
[data-passage-warning]:not([hidden]) { display: block; font-weight: 600; margin-block: .375rem; }
.passage .concepten {
  margin-block: .75rem; border: 0; border-radius: .4rem; padding: .625rem;
}
.passage .concepten .reacties { margin: 0; }
.passage .concepten .concept { padding-block: .4rem; }
.passage .concepten .concept:last-child { border: 0; }
.passage .concepten .formulier { margin: 0; }
.passage .concepten .knoppen { inline-size: 100%; gap: .375rem; margin-block-start: .25rem; }
.passage .concepten .knop { padding-inline: .5rem; font-size: .9375rem; }
.passage .concepten .knop:disabled { opacity: 1; background: var(--vlak); border-color: var(--lijn); color: var(--zacht); cursor: wait; transform: none; }
.passage .concepten + [data-mention-editor]:not(:has(.fout)) { display: none; }
.passage-feedback { margin-block: .375rem; font-weight: 600; color: var(--accent); }
.passage-zwevend > .reacties { margin-block-end: 0; }
.passage-zwevend > .reacties > li:last-child { border: 0; }
@media (max-width: 12rem) {
  .passage .concepten { padding: .25rem 0; }
  .passage .concepten .knop { padding-inline: .125rem; }
}
.passage-bron summary { cursor: pointer; min-block-size: 44px; padding-block: .625rem; color: var(--accent); font-weight: 600; }
.passage-bron p { font-size: .9rem; }
.passage-bron mark { background-color: #fff0bc; }
/* Leave room for both the marker rail and the list, even when a card is open. */
@media (min-width: 78rem) {
  main.met-passagegesprekken:has([data-passage-links]) {
    max-width: 70rem; margin-inline: auto;
  }
  main.met-passagegesprekken:has([data-passage-links]) > h1 { margin-inline-end: 0; }
  main.met-passagegesprekken:has([data-passage-links]):has(.document-met-inhoud) { max-width: 84rem; }
  .met-passagegesprekken .pagina-lezer:has([data-passage-links]) {
    display: flex; flex-wrap: wrap; gap: 4rem; align-items: start;
  }
  /* With large text the conversations move below the text before the text gets too narrow. */
  .met-passagegesprekken #pagina-tekst-lezen:has(~ #passages [data-passage-links]) { flex: 1 1 26rem; min-inline-size: 0; }
  .met-passagegesprekken #pagina-tekst-lezen ~ #passages:has([data-passage-links]) { flex: 0 1 22rem; min-inline-size: 0; }
  .met-passagegesprekken .pagina-lezer:has(.document-met-inhoud) { gap: 1rem; }
  .met-passagegesprekken .passage-snel { display: none; }
  .met-passagegesprekken #passages:has([data-passage-links]) {
    position: sticky; inset-block-start: calc(var(--kop-hoogte) + 1rem);
    max-block-size: calc(100dvh - var(--kop-hoogte) - 2rem);
    overflow: auto; scrollbar-width: thin; border-block-start: 2px solid var(--accent);
  }
  .met-passagegesprekken #passages h2 {
    position: sticky; inset-block-start: 0; background: white; z-index: 1;
    font-size: 1.15rem; margin: 0; padding: .65rem .75rem; border-block-end: 1px solid var(--lijn);
  }
  .met-passagegesprekken #passages { scroll-padding-block-start: 4rem; }
  .met-passagegesprekken:has(.passage-zwevend:not([hidden])) #passages { border-color: transparent; scrollbar-width: none; }
  .met-passagegesprekken:has(.passage-zwevend:not([hidden])) #passages > :is(h2, ul, details) { visibility: hidden; }
}
@media (min-width: 96rem) {
  .met-passagegesprekken #pagina-tekst-lezen ~ #passages:has([data-passage-links]) { flex-basis: 26rem; }
  .met-passagegesprekken:has([data-passage-links]) .passage-zwevend { width: 26rem; }
}
@media (max-width: 12rem) { .passage-zwevend { --passage-padding: .375rem; } }
[data-mention-editor] noscript, [data-mention-suggestions] { max-inline-size: 100%; }
[data-mention-editor] select { max-inline-size: min(100%, 36ch); }
[data-mention-selected]:empty { display: none; }
#passage-selectie-houder { position: fixed; z-index: 6; background: white; border-radius: 4px; box-shadow: 0 .25rem .75rem #0003; }
#passage-archief > summary { min-block-size: 44px; cursor: pointer; }
/* Very narrow (320 px at 200% zoom): a label runs on at a word boundary inside its own button. */
@media (max-width: 22rem) { .knoppen { flex-direction:column; align-self:stretch; } }
@media (max-width: 16rem) {
  .mailkeuze label { flex-direction: column; gap: .25rem; padding-inline: .375rem; }
}
@media (max-width: 12rem) {
  main { padding-inline: .5rem; }
  [data-bewaarconflict] { padding-inline: .25rem; }
  #pagina-tekst-lezen:has(.passage-markers) { padding-inline-end: 56px; }
  .werkbalk section, .overzichtslink, .uitstel-inhoud { padding-inline: .375rem; }
  .beurt { padding-inline: .375rem 0; border-inline-start-width: 2px; }
  .overzichtslink { gap:.375rem; }
  .activiteiten { padding-inline-start:.875rem; }
  .activiteiten li::before { inset-inline-start:-.875rem; }
  .mailkeuze label { padding-inline: .125rem; }
  .knop { padding-inline: .25rem; overflow-wrap: normal; }
}
`;

/** The stylesheet's content hash, for its URL. */
let versie = '';
export const stijlVersie = () =>
  (versie ||= createHash('sha256').update(CSS).digest('hex').slice(0, 10));
