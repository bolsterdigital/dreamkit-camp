# CI-contract: Dreamkit Camp

Eén workflow, [verify.yml](../../.github/workflows/verify.yml), met één vereiste check: `verify`. Die beslist per wijziging hoeveel er draait, en slaagt alleen als precies dat ook geslaagd is.

## Instellingen van de repository

| Instelling                    | Waarde                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| Branch protection op `main`   | `verify` uit GitHub Actions vereist, `strict: true`: de branch moet actueel zijn               |
| Rechten van `GITHUB_TOKEN`    | standaard alleen lezen; Actions mag geen PR's goedkeuren                                       |
| Workflows van buitenstaanders | elke run vraagt goedkeuring van een beheerder, niet alleen de eerste                           |
| Secrets                       | geen. De workflow gebruikt alleen het eigen leestoken, met `contents: read` en `actions: read` |
| Externe actions               | vastgezet op een commit                                                                        |
| Secret scanning               | aan, met push protection: GitHub weigert een push met een herkende sleutel                     |

## Uitvoergrens en bijdragen van buiten

- De workflow draait op `pull_request`, nooit op `pull_request_target`. Code uit een fork krijgt dus geen secrets en geen schrijfrechten. Checkout bewaart geen credentials.
- Alle uitvoer en screenshots zijn synthetische testdata. Een ander artifact dan het bewijsbestand wordt nergens gelezen; het bewijsbestand is JSON en wordt nooit uitgevoerd.
- **Hergebruik van bewijs geldt alleen voor de eigen repo.** `validProof` in [scope.mjs](../../scripts/ci/scope.mjs) eist dat `head_repository` deze repo is. Dat veld komt uit de API van GitHub en niet uit het artifact. Na de merge van een PR uit een fork draait op `main` daarom altijd de hele suite.
- Een PR kan zijn eigen workflow, `scripts/ci/` en tests wijzigen en zo een groene check tonen die niets bewijst. Lees bij een bijdrage van buiten daarom eerst de wijzigingen in `.github/`, `scripts/`, `package.json` en `package-lock.json`, en keur pas daarna de run goed.

## Wat er draait

| Laag          | Commando                                                                                            | Bewaakt                                                                                                                                                                                  |
| ------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Snel          | `npm ci`, `npm run verify` (Node 22.18+)                                                            | Prettier, TypeScript, unit- en routetests, toegangsgrenzen, migraties en de scoperegels hieronder                                                                                        |
| Werkgrens     | `node scripts/verifieer-werkgrens.mjs`, `verifieer-bewaarstatus.mjs`, `verifieer-gericht-delen.mjs` | Chrome en WebKit: privé werkversies, revisies, verloren antwoorden, rolwisseling, delen met gekozen lezers, met en zonder JavaScript                                                     |
| Overige proef | de andere stappen in [verify.yml](../../.github/workflows/verify.yml)                               | Bediening, leesroutes, wie er aan zet is (`verifieer-aan-zet.mjs`, zonder JavaScript), inbox, profielen, passagegesprekken, concepten, verwijzingen, afbeeldingen, video en actiegroepen |

De browserproeven draaien allemaal bij elke productwijziging. De runtime, gedeelde CSS en revisielogica zijn te verweven om op bestandsnaam te kiezen. De proeven gebruiken Playwright; installeer lokaal WebKit met `npx playwright install webkit`.

| Gebeurtenis                     | Alleen documenten | Productwijziging                                                                |
| ------------------------------- | ----------------- | ------------------------------------------------------------------------------- |
| PR, draft                       | scopecheck        | snelle laag, en een bewust rode `verify`                                        |
| PR, klaar voor review           | scopecheck        | alles                                                                           |
| Push naar `main`                | scopecheck        | niets extra als een PR-run exact dezelfde tree al volledig bewees, anders alles |
| Handmatig (`workflow_dispatch`) | alles             | alles                                                                           |

**Eerst reviewen, dan de volledige suite** (SAM-127). Een PR blijft draft tijdens bouw, herstel en review. De bouwer draait de geraakte browserproeven lokaal en noemt ze in de PR. De reviewer zet de PR bij akkoord op ready, wacht de volledige groene run op diezelfde SHA af en merget die SHA.

## Lokale proeven

Deze proeven draaien niet in CI. Wie een genoemd bestand wijzigt, draait de proef lokaal en noemt de uitkomst in de PR.

| Proef                                 | Waarom niet in CI                                                                         | Draai hem bij een wijziging aan                                                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/verifieer-taakvertaling.mjs` | Vraagt Ollama met een taalmodel van 4,7 GB. [Zo draai je hem](taakvertaling.md#leesproef) | `src/taal/vertaling.ts`, `src/domein/verwijzingen.ts`, `markdownVorm` in `src/blocks/markdown.ts`, het standaardmodel of de versie van `tinyld` |

Elke andere `scripts/verifieer-*.mjs` draait in [verify.yml](../../.github/workflows/verify.yml), rechtstreeks of via een npm-script. [browser-proofs.test.mjs](../../scripts/gates/browser-proofs.test.mjs) leest deze tabel en faalt als een proef op geen van beide plekken staat, of als hier een proef staat die niet bestaat, geen reden of bestanden heeft of toch in CI draait.

## Wat als document telt

De lijst staat in `adminPaths` in [scope.mjs](../../scripts/ci/scope.mjs): Markdown direct in `docs/reference/`, en de planningpaden `docs/plans/`, `docs/reports/` en `.dash-docs/` die alleen in de privérepo van de beheerder bestaan. Twee referentiedocumenten zijn testinvoer en tellen als product: dit contract, dat de bewaking van de [lokale proeven](#lokale-proeven) leest, en `docs/reference/sam-35-proefnotitie.md`. Een test leest welke referentiedocumenten in `src/` en `scripts/` met een pad worden ingelezen en faalt als er een bij komt dat nog als document telt.

De vergelijking gebruikt `git diff --name-only --no-renames -z`, dus verwijderingen en beide namen van een verplaatsing tellen mee. Eén ander pad, een onbekend bestandstype, ontbrekende historie of een ongeldige PR-ouder geeft de volledige controle. Prettier draait niet bij alleen documenten: draai `npm run format:check` vóór de push. Gebruik geen skip-ci-directive.

## De gate

[gate.mjs](../../scripts/ci/gate.mjs) draait met `if: always()` en vergelijkt de uitkomst van elke stap met wat de scope vraagt. Falen, annuleren, een ontbrekende status of een onverwacht overgeslagen stap blokkeert. Een geslaagde volledige PR-run schrijft een bewijsbestand met tree, head, run-id en poging. Een push naar `main` hergebruikt dat alleen als de push één merge is, de tree exact gelijk is en de nieuwste PR-run op die head geslaagd is; een latere mislukte of afgebroken run wordt nooit door een oudere geslaagde vervangen. Ontbreekt of verloopt het bewijs, dan draait de hele suite.

Alleen runs van dezelfde PR delen een groep op basis van het PR-nummer. Een nieuwe update vervangt de vorige, ook bij de overgang van draft naar ready. Elke push en handmatige start krijgt een eigen groep met `github.run_id`. [GitHub vervangt standaard een wachtende run in dezelfde groep](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency#using-concurrency-in-different-scenarios), ook als `cancel-in-progress` uit staat. Met de aparte groepen behoudt een wachtende productpush B zijn volledige controle wanneer A nog draait en planningpush C alleen de diff van B naar C controleert.

De job stopt na 50 minuten. Artifacts blijven zeven dagen staan. `node --test scripts/ci/ci.test.mjs` bevat de tegenproeven voor scope, gate en bewijs.

## Deploy

De productieserver bouwt bij een push naar `main` die een bouwinput raakt: `src/**`, `migrations/**`, `Dockerfile`, `.dockerignore`, `package.json` en `package-lock.json`. `/health` noemt de commit van de laatste deploy, dus niet altijd de kop van `main`. CI promoveert geen image; de vereiste check en de review vóór de merge bewaken de deploy. Komt er een bouwinput bij, werk dan deze lijst en de serverinstelling in dezelfde wijziging bij.
