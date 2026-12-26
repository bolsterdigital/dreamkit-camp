# dreamkit-camp - instructies voor agents

Samenwerkomgeving op Dreamkit ID: briefings en taken die Jaap (Bureau Bolster) aan mensen buiten het bureau toewijst, met deadlines en herinneringsmail die de ontvanger zelf kan snoozen of uitzetten. Draait op `camp.dreamkit.eu`. Bouwkaart: [`docs/reference/architectuur.md`](docs/reference/architectuur.md). De CLI `samen`, `SAMEN_*` en `X-Samen-Agent` houden de naam van vóór de hernoeming.

**Onderhouder of agent van de beheerder?** Staat er een map `docs/plans/`, lees dan eerst `docs/plans/werkafspraken.md`: planning, handoff, deploy en afspraken met andere repo's. Die map is de privéplanning en hoort niet in deze repo.

**Deze repo is openbaar.** Geen namen of gegevens van klanten, klantcontacten of klantprojecten in code, docs, tests, commits, PR's, screenshots of CI-uitvoer: rollen volstaan ("het onderzoeksteam", "de vormgever"). Ook geen hostnamen, adressen of kluispaden van de productie-inrichting. Testdata is synthetisch.

## Frozen design decisions

1. **Eigen kleine dienst, geen pakket.** Vikunja, Zammad uitbreiden en Taken uitbreiden zijn afgewogen en afgewezen. Geen projectmanagementtool: geen borden, sprints of tijdregistratie.
2. **Eén HTTP-API is de waarheid.** De CLI `samen`, de MCP-server en de webpagina's zijn dunne lagen erover. Een weigering is één regel: `{ "error": "<Nederlandse regel>" }` met 401/403/404/409/422.
3. **Dreamkit ID zegt wie je bent, de dienst zegt wat je ziet.** Eén OIDC-client, één ZITADEL-rol "mag inloggen"; lidmaatschap per project staat in de database. Geen projectrollen in ZITADEL.
4. **Eén toegangslaag met een vaste routelijst per rol.** Een nieuwe route is dicht voor deelnemers en projecttokens tot hij expliciet is toegevoegd. Onbekend en verborgen geven hetzelfde antwoord. Een wijziging hieraan vraagt een onafhankelijke review.
5. **Hono + SQLite, geen buildstap.** `node:sqlite` in WAL, migraties `migrations/NNN-*.sql` bij start (`PRAGMA user_version`); een gelande migratie pas je niet meer aan. Node draait `.ts` direct (type stripping, Node ≥ 22.18); `tsc` alleen als typecheck. Geen Kysely en Postgres: één instance, kleine data, backup is één bestand. Postgres pas als er een tweede instance of echte gelijktijdigheid komt.
6. **Webkant server-side gerenderd** (Hono JSX of templates), toegankelijk zonder JavaScript, Nederlands. Geen SvelteKit zolang de pagina's lijsten en formulieren zijn.
7. **Mail**: eigen verzendsubdomein bij Scaleway TEM. Hooguit één bericht per persoon per werkdag, om acht uur, met alles wat er bij diegene ligt (SAM-143, december 2026). Het gaat alleen als er sinds de vorige mail iets nieuws gevraagd is, als er een stap van de herinneringsreeks valt, of op de eerste werkdag van de week zolang er iets ligt; nieuws alleen is geen reden. Een taak die uiterlijk de volgende werkdag nodig is gaat meteen, na vijf minuten stilte en hooguit drie keer per kalenderdag. In Mailinstellingen kiest de ontvanger Alles, Alleen het dagelijkse bericht of Alleen herinneringen aan mijn eigen taken, en kan die mail weer aanzetten. De opening van het dagelijkse bericht mag Claude schrijven, hooguit twee zinnen en alleen voor organisaties waarvoor dat aan staat; code kiest de punten en links, en zonder goede tekst staat er een vaste zin (SAM-144). Snoozen en afmelden kan via een ondertekende link die een pagina met knop opent (GET verandert niets), met `List-Unsubscribe-Post`. Afmelden geeft Jaap een taak in Taken.
8. **Geen Plausible en geen og-images**: besloten app, `noindex`, geen publieke pagina's.
9. **In een pagina staat nooit uitvoerbare code.** Gedeelde pagina's (SAM-7) zijn Markdown met een vaste lijst blokken; een blok is data die een server-side component van de dienst rendert. Geen MDX, geen ruwe HTML, geen inline script. Een nieuw bloktype is een PR; een wijziging aan de renderer of het blokregister vraagt een onafhankelijke review. Besloten 3 december 2026.

## UI-ontwerp van overzichten

In een alinea markeert de onderstreping precies welke woorden een link vormen. Gebruik voor een reeks taken, pagina’s of gebeurtenissen een herkenbare navigatierij. Maak bij één bestemming de hele rij een gewone link. Geef de titel visueel voorrang op datum en status. Een subtiele chevron aan het uiteinde maakt de bestemming ook vóór hover zichtbaar. Gebruik een pijl rechtsboven uitsluitend als het verlaten van de app relevant is. Een tweede bestemming, zoals een eerdere reactie, krijgt een eigen link en tabstop buiten de eerste link.

Kies op desktop de kolombreedte met representatieve titels en reacties in beeld. Houd titel, toelichting en navigatieteken dicht genoeg bij elkaar om ze als één item te lezen. Zet verwante lijsten naast elkaar als beide hun inhoud goed kunnen tonen. Controleer met lange titels op 320 CSS-pixels en bij 200% zoom of de kolommen stapelen, de rijen meegroeien en het volledige tikvlak en de toetsenbordfocus bruikbaar blijven.

## Mapstructuur

```
src/            server (index.ts, app.ts), config, errors; tests naast de code (*.test.ts)
  toegang/      toegangslaag (access.ts), inloggen, sessie, projecttokens
  opslag/       database, backup, bijlagen
  domein/       taken, pagina's, reacties, passages, concepten, log
  meldingen/    wie wat hoort, volgen, inbox
  mail/         mailer, ritme, mailteksten, links, escalaties, transport
  taal/         kopij in vier talen, profieltaal, vertaling
  api/          /v1, Dash-koppeling, MCP, CLI (cli.ts)
  web/          webpagina's, Dreamkit-menu, fonts, browserscripts
  blocks/       Markdown-renderer en samen:-blokken
                betekenis per map: docs/reference/architectuur.md § Mappen in src/
migrations/     NNN-*.sql, bij start toegepast
docs/reference/ architectuur.md (bouwkaart), ci.md, API- en opmaakdocs
Dockerfile      productie-image, SQLite op een volume op /data
```

## Verify

`npm run verify` (Prettier + `tsc --noEmit` + `node --test`) vóór elke PR; dezelfde stap draait in de GitHub Action `verify`, met daarna de browserproeven. Wanneer welke proef draait staat in het [CI-contract](docs/reference/ci.md). Houd een PR draft tot de review klaar is.
