# dreamkit-camp

Camp is de samenwerkomgeving van Bureau Bolster op Dreamkit ID (`camp.dreamkit.eu`): taken en pagina's (briefings, notities, plannen, ideeën) voor mensen buiten het bureau, met deadlines en herinneringsmail die de ontvanger zelf kan snoozen of uitzetten. Ontwerp: [`docs/reference/architectuur.md`](docs/reference/architectuur.md); werkafspraken: [`CLAUDE.md`](CLAUDE.md).

## Draaien

```sh
npm ci
cp .env.example .env    # SAMEN_TOKEN zetten; OIDC_* alleen als je de login lokaal test;
                        # MAIL_TRANSPORT=log + MAIL_LINK_SECRET om de mail in de log te zien
npm run dev             # http://127.0.0.1:8793/health
npm run verify          # prettier + tsc + node --test
```

## CLI `samen`

Dunne client over `/v1`. Het eigenaarstoken geeft toegang tot de gewone beheer-API; een projecttoken blijft beperkt tot dat ene project (zie architectuur § Inlog en rechten). Instellingen uit de omgeving of `~/.config/samen/env`.

**Voor een lokale agent** (SAM-95): `scripts/agent.sh cli|mcp` leest het eigenaarstoken met `op-agent` uit de kluis die `SAMEN_TOKEN_REF` aanwijst (een `op://`-pad, uit de omgeving of `~/.config/samen/env`), kiest `https://camp.dreamkit.eu` en logt als `agent:claude`. Een gezette `SAMEN_TOKEN`, `SAMEN_URL` of `SAMEN_AGENT` wint.

Zelf instellen kan ook, uit de omgeving of `~/.config/samen/env`:

```sh
SAMEN_URL=http://127.0.0.1:8793
SAMEN_TOKEN=...            # eigenaarstoken (zoals op de server) of een projecttoken, min. 32 tekens
SAMEN_AGENT=claude         # optioneel: het log zegt dan agent:claude in plaats van eigenaar
```

```sh
node src/api/cli.ts project nieuw proefproject --naam "Proefproject"
node src/api/cli.ts persoon nieuw --naam "Vormgever" --email vorm@example.org
node src/api/cli.ts lid toevoegen proefproject vorm@example.org
node src/api/cli.ts taak nieuw proefproject --titel "Schetsen" --voor vorm@example.org --deadline 2026-12-10
node src/api/cli.ts pagina nieuw proefproject --soort notitie --titel "Koers" --bestand koers.md
node src/api/cli.ts pagina wijzig <id> --status gepubliceerd   # pas dan zien deelnemers hem
node src/api/cli.ts briefing nieuw proefproject --titel "Ronde 1"  # = pagina nieuw --soort briefing
node src/api/cli.ts pagina versies <id>                  # eerdere versies van de tekst
node src/api/cli.ts pagina terugzetten <id> <versie>     # zet die versie terug; de huidige blijft bewaard
node src/api/cli.ts taak nieuw proefproject --titel "Beeld" --pagina <id>
node src/api/cli.ts taak klaar <id>      # klaar melden; afronden, heropenen --tekst, vervallen
node src/api/cli.ts log --taak <id>
node src/api/cli.ts escalaties --na <id>                    # wat Jaap moet oppakken (timer naar Taken)
node src/api/cli.ts persoon wijzig <p> --mail aan --pauze-tot geen   # mail weer aan na afmelden of pauze
node src/api/cli.ts projecttoken tafel-agent proefproject   # token voor een agent + regel voor SAMEN_PROJECT_TOKENS
```

`node src/api/cli.ts` zonder argumenten toont alle commando's; `--json` geeft het antwoord van de API ongewijzigd. Een weigering is de ene regel van de server op stderr met exit 1, verkeerd gebruik exit 2.

### Instellingen

Via **Instellingen → Mailinstellingen** kies je welke mail je krijgt. Je kunt daar na afmelden je mail weer aanzetten of een lopende pauze stoppen. Via **Instellingen → Dash-toegang** beheert de eigenaar de Camp-koppeling met Dash. Wie een bestaande machtiging heeft, kan die daar intrekken.

### Blokken in een pagina

In de Markdown van een pagina (tekst en "klaar als") kan een blok staan: een omheind codeblok met een `samen:`-naam. Een blok is data; Camp maakt er bij het tonen HTML van, per lezer.

````markdown
```samen:taak
abc1234
```

```samen:takenlijst
status: open
persoon: 12
```
````

`samen:taak` toont één taak uit hetzelfde project met zijn stand van dat moment; `samen:takenlijst` de taken onder de pagina, optioneel op status of persoon (numeriek id). Een onbekend blok, inhoud die niet klopt of een taak uit een ander project weigert de API bij opslaan. Wat een lezer niet mag zien, toont het blok als "Onbekende taak". Register en uitleg: `src/blocks/`, architectuur § Pagina's.

### Grafieken, kanttekeningen en details

Gebruik **Voorbeeld** in Camp om de opmaak te controleren voordat je opslaat. De [fictieve proefnotitie](docs/reference/sam-35-proefnotitie.md) bevat alle blokken en een brede Markdown-tabel. Een brede tabel schuift binnen het document. Met Tab zet je de focus op de tabel en met de pijltjestoetsen schuif je door de kolommen.

````markdown
```samen:staven
titel: Spreektijd per onderwerp
eenheid: minuten
bijschrift: Totaal over drie proefuitzendingen. Bron: fictief meetlog.
waarden: [["Wonen", 26.5], ["Onderwijs", 17.25]]
```

```samen:kanttekening
titel: Twee maten voor aandacht

De grafiek telt **spreektijd**. De tabel telt ook gesprekken.
```

```samen:details
titel: Bekijk de meetmethode

Hier kan gewone Markdown staan, met bijvoorbeeld een tabel.
```

```samen:inhoudsopgave

```

```samen:afbeelding
bijlage: 21
beschrijving: Raster van duizend uitzendingen; elk vakje is één uitzending, gekleurd per partij.
bijschrift: Bron: fictief meetlog.
```
````

- **Staven.** Geef een titel, eenheid en bijschrift op. Zet de bron zo nodig in het bijschrift. Schrijf op één regel een JSON-lijst met één tot twintig paren van een label en een getal. Gebruik een decimale punt in de invoer. Getallen lopen van 0 tot 1 biljoen, met maximaal drie decimalen. De langste staaf staat voor de hoogste waarde binnen de grafiek. Camp schrijft elke waarde met eenheid uit en gebruikt daarbij de taal van de lezer.
- **Kanttekening en details.** Zet na `titel:` en de titel een lege regel, gevolgd door Markdown. Zet een gewone tabel in het Markdown-deel van `samen:details` om die op verzoek te tonen.
- **Afbeelding.** Voor een grafiek die niet in `samen:staven` past. Upload eerst een WebP of JPEG tot 512 KiB als bijlage van dezelfde pagina (`POST /v1/paginas/:id/bijlagen?soort=poster`, veld `bestand`) en zet het teruggegeven id achter `bijlage:`. De beschrijving is verplicht: dat is het tekstalternatief voor wie het beeld niet ziet. Een bijschrift onder het beeld is optioneel. Het beeld vult de tekstkolom; een klik opent het groot. Een id van een andere pagina, een PDF of video, of een blok zonder beschrijving weigert Camp bij opslaan. Een afbeelding in gewone Markdown (`![alt](url)`) blijft een link.
- **Inhoudsopgave.** Bij vier of meer koppen toont Camp de inhoudsopgave bovenaan de documenttekst. Op brede schermen blijft ze naast de tekst in beeld. Wil je zelf de plaats kiezen, zet daar dan een leeg `samen:inhoudsopgave`-blok. Camp neemt koppen `##` en `###` op het hoogste Markdown-niveau uit hetzelfde tekstveld op. De inhoudsopgave volgt de volgorde van de koppen. Camp genereert de ankers opnieuw als de volgorde wijzigt.

### Statuslabels en tekstkolommen

Schrijf `{:status positive Vrij}` in een zin of een tabelcel. Met `samen:kolommen` zet je twee tot vier korte teksten naast elkaar. Op smalle schermen leest elke kolom onder de vorige. [Bekijk de schrijfvorm en kopieerbare voorbeelden](docs/reference/rijke-opmaak.md).

### Gesprek bij een passage

Selecteer tekst op de pagina en gebruik de knop bij de selectie om een gesprek te beginnen. Je kunt het citaat ook zelf in het formulier plakken. Klik op een gemarkeerd citaat of open de gesprekslink bij de tekst om de reacties te lezen. Op een breed scherm staat het gesprek rechts naast het document. Op een smal scherm verschijnt een kaart bij de passage. Er is één gesprek tegelijk open. Met Escape of **Gesprek sluiten** ga je terug naar de tekst. Camp bewaart het citaat en de paginaversie. Na een bewerking vind je de vraag en antwoorden terug onder **Gesprekken bij passages**. De schrijver van het gesprek en de projectbeheerder kunnen het oplossen, heropenen of archiveren. Je vindt ze terug onder **Gearchiveerde gesprekken** op dezelfde pagina.

Typ `@` en kies een naam om iemand te vermelden. Camp zoekt onder mensen met toegang tot dit project en mensen uit je eigen organisatie. Een vermelding verschijnt bij de reactie. De ontvanger krijgt hierdoor geen mail of nieuwe leesrechten.

## MCP-server

Dezelfde handelingen als de API, als tools voor een agent (`src/api/mcp.ts`, stdio). Elke tool is één route onder `/v1` en één verzoek met `SAMEN_TOKEN`; alleen `opruim` leest er een paar achter elkaar. Een tool kan dus nooit meer of minder dan de API: het eigenaarstoken de gewone eigenaar-API, een projecttoken alleen dat ene project. De volledige herstelkopie vereist een afzonderlijk `SAMEN_BACKUP_TOKEN`. Instellingen zoals de CLI; zonder `SAMEN_AGENT` zegt het log `agent:mcp`.

```sh
claude mcp add camp -s user -- node --disable-warning=ExperimentalWarning "$PWD/src/api/mcp.ts"
```

Met een projecttoken voor één agent: `-e SAMEN_TOKEN=<projecttoken> -e SAMEN_AGENT=<naam>` erbij. Een weigering komt terug als tool-fout met de regel van de API.

Node ≥ 22.18 (draait `.ts` direct, geen build). Deploy: het `Dockerfile`, met SQLite op een volume op `/data`.

### Claude op het web en de telefoon (SAM-14)

De remote connector gebruikt Streamable HTTP op `https://camp.dreamkit.eu/mcp`. Kies in Claude bij **Customize → Connectors → Add custom connector** voor aanmelden met een eigen OAuth-client. De publieke client-ID is `camp-claude`; het veld voor het client secret blijft leeg. Elke gebruiker verbindt het eigen account, logt in met Dreamkit ID en geeft Claude acht uur toegang. Na afloop opnieuw verbinden. Een afzonderlijke HTTP-client kan op hetzelfde endpoint een bestaand projecttoken als bearer gebruiken. [Connectorinstellingen van Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

**Autorisatie.** Met Dreamkit ID als directe OAuth-server zou de connector een eigen registratie en controle van de token-audience bij Camp nodig hebben. ZITADEL documenteert dat de resourceparameter bij dynamische registratie de audience niet inperkt. Camp hergebruikt daarom zijn bestaande Dreamkit ID-login en verzorgt zelf de beperkte OAuth-codeflow voor deze ene connector. Camp publiceert de resource- en autorisatieservermetadata, accepteert alleen de geregistreerde Claude-callback en controleert PKCE S256 en de exacte resource-URL bij de uitwisseling. De eenmalige code verloopt na vijf minuten. Camp bewaart alleen hashes en koppelt de machtiging aan het bestaande subject. De gewone toegangslaag bepaalt bij iedere handeling de actuele projectrechten. [ZITADEL over token-audiences](https://zitadel.com/docs/guides/integrate/dynamic-client-registration)

**Project aanmaken.** De Camp-eigenaar kan Claude een leeg project laten aanmaken door een naam en slug op te geven. Verbind Camp opnieuw om Claude hiervoor toestemming te geven. Camp legt de aanmaak vast onder de naam van de eigenaar.

**Acceptatie na deploy.** Verbind eerst het eigenaarsaccount op claude.ai. Open op de telefoon een nieuw gesprek, schakel Camp in en maak met `taak_nieuw` een herkenbare proeftaak in een testproject. Controleer in Camp de titel, het project en de maker. Toets de deelnemersrechten met synthetische accounts via de MCP-integratietest (`node --test src/api/mcp-http.test.ts`) op dezelfde servercode als op productie. Dreamkit ID bepaalt namens welke deelnemer Camp de opdrachten uitvoert.

## Licentie

[AGPL-3.0](LICENSE). De meegeleverde lettertypen Bricolage Grotesque en Funnel Sans vallen onder de [SIL Open Font License](src/web/fonts/). Een kwetsbaarheid meld je volgens [SECURITY.md](SECURITY.md).
