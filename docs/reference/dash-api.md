# Camp-API voor Dash (SAM-28)

## Koppelen en intrekken

1. De eigenaar logt in bij Camp met Dreamkit ID en maakt onder **Mailinstellingen → Dash-toegang beheren** een koppelcode. Camp toont de code bij het aanmaken. De code is tien minuten geldig.
2. De Dash-server stuurt `POST /v1/dash/koppelen` met JSON `{"code":"camp_…"}`. Het antwoord is `{"token":"dash_…","machtiging":4}`. De code werkt één keer. Bij antwoordverlies maakt de gebruiker een nieuwe code aan en kan die de eerdere machtiging intrekken.
3. Bewaar het token bij de eigen Dash-gebruiker op de server. Stuur het naar Camp als `Authorization: Bearer dash_…`. Camp bepaalt de actor uit de machtiging en de actuele projectrechten. `GET /v1/dash/mij` geeft bijvoorbeeld `{"id":7,"naam":"Projectbeheerder"}`.
4. De eigenaar kan een machtiging of ongebruikte code afzonderlijk intrekken in Camp. Bij een 401 wist Dash de verbinding en de daarbij horende lokale Camp-gegevens en vraagt om opnieuw te koppelen.

Gebruik dezelfde Camp-basis-URL voor de code en volgende verzoeken. Het credential blijft in de Dash-server en hoort niet in clients, URL's of logs. Camp bewaart alleen hashes. De machtiging geldt voor de Dash-routelijst. Verwijderde lidmaatschappen en wijzigingen van rol gelden voor het volgende verzoek. Alleen de actuele eigenaar kan de projectregistratie wijzigen en escalaties lezen.

## Projecten en taken ophalen

- `GET /v1/projecten?alle=1` levert ook gearchiveerde projecten. Gebruik Camp-`slug` voor de koppeling met `project` op de taak. Gebruik `register_ref` om het Dash-registerproject te vinden, bijvoorbeeld `"project:onderzoeksweek"`, waarbij `onderzoeksweek` de slug in het Dash-register is.
- `POST /v1/projecten` neemt `slug`, `naam` en optioneel `register_ref`. `PATCH /v1/projecten/:slug` neemt `naam`, `status` en/of `register_ref`. Laat het veld weg om de relatie te houden of stuur `null` om te ontkoppelen. Hernoemen, archiveren en meerdere Camp-projecten per registerproject worden ondersteund.
- `GET /v1/projecten/:slug/leden` levert `id`, `naam` en `rol`. Wijs taken toe met de numerieke persoons-ID.
- `GET /v1/taken?alle=1` levert de actuele taken onder alle zichtbare projecten. Iedere taak heeft onder meer `id`, `ref` (`samen:task:abc1234`), `project`, `status`, `deadline`, `toegewezen_aan` (`{"id":8,"naam":"Vormgever"}` of `null`), `uitstel` (`{"id":63,"deadline":"2026-12-09","tekst":"Meer tijd nodig"}` of `null`) en `revisie`. `GET /v1/taken/:id` voegt `reacties`, `log` en de Camp-link toe. In het log staat bijvoorbeeld `"actor":"persoon:7","oorsprong":"dash"`.
- `GET /v1/dash/escalaties?na=42&limit=100` leest oplopende events vanaf de exclusieve cursor. Een event heeft zijn eigen `ref` zoals `samen:escalatie:43`. `taken` kan leeg zijn of meerdere elementen met elk een eigen `ref` bevatten, bijvoorbeeld `[{"id":"abc1234","ref":"samen:task:abc1234","titel":"Concept beoordelen","deadline":"2026-12-09","status":"open","url":"https://camp.dreamkit.eu/t/abc1234"}]`. Bewaar een event zonder taak en houd een event met meerdere taken als één opvolgactie. Haal de actuele taakstatus op via de taaklijst.

Ververs projectrelaties en taken op het zichtbare scherm elke tien seconden en bij openen, terugkeer en geslaagde wijzigingen. Herstel na verbindingsverlies met een nieuwe volledige lijst voor de zichtbare selectie, inclusief archiefstatus en projectrelaties. De escalatiecursor kan vanaf het laatste verwerkte event doorlopen.

## Taakopdrachten

Stuur JSON en bij een bestaande taak ook `If-Match: "12"` met de laatst gelezen `revisie`. Camp vergelijkt die in de schrijftransactie. Bij 409 haalt Dash het actuele detail op en behoudt het concept totdat de gebruiker opnieuw beslist.

| Opdracht              | Route onder `/v1`                        | Voorbeeldbody                                                                                                   |
| --------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Aanmaken              | `POST /taken`                            | `{"project":"onderzoek","titel":"Concept beoordelen","deadline":"2026-12-07","toegewezen_aan":8}`               |
| Wijzigen of toewijzen | `PATCH /taken/abc1234`                   | `{"titel":"Concept nakijken","beschrijving":"Lees de samenvatting","deadline":"2026-12-08","toegewezen_aan":7}` |
| Reageren              | `POST /taken/abc1234/reacties`           | `{"tekst":"Gezien"}`                                                                                            |
| Afronden              | `POST /taken/abc1234/afronden`           | `{}`                                                                                                            |
| Heropenen             | `POST /taken/abc1234/heropenen`          | `{"tekst":"Er komt een aanvulling"}`                                                                            |
| Vervallen             | `POST /taken/abc1234/vervallen`          | `{"tekst":"Dit onderdeel vervalt"}`                                                                             |
| Uitstel overnemen     | `POST /taken/abc1234/uitstel-behandelen` | `{"verzoek":63}`                                                                                                |
| Deadline behouden     | `POST /taken/abc1234/uitstel-behandelen` | `{"verzoek":63,"antwoord":"De huidige datum blijft staan"}`                                                     |

Bij aanmaken en reageren is ook een `Idempotency-Key` verplicht, bijvoorbeeld een UUID die Dash vóór de eerste poging maakt. Bewaar dezelfde sleutel, body en machtiging bij een retry na antwoordverlies. Bij een eerder geslaagde opdracht geeft Camp het huidige detail terug zonder de opdracht opnieuw uit te voeren. Een gewijzigde opdracht met dezelfde sleutel geeft 409. Een reactie mag met de oorspronkelijke revisie worden herhaald als Camp die reactie al eerder opsloeg. Aangemaakte taken en reacties geven 201, andere geslaagde taakopdrachten 200.

## Integratieproef

Laat met twee synthetische accounts een deelnemer in Camp uitstel vragen en neem het over vanuit Dash. Vergelijk deadline, status, actor en herkomst. Probeer vanuit een oud detail een wijziging te doen en controleer 409 met conceptbehoud. Herhaal aanmaak en reactie met dezelfde opdracht-ID. Verbreek de verbinding, wijs de taak opnieuw toe en koppel het Camp-project om. Controleer na herstel de oude projectlijst, de nieuwe projectlijst en Planning op dezelfde stabiele taakref. Trek de machtiging in terwijl Dash openstaat en controleer het volgende lees- en schrijfverzoek. Meet de afgesproken vijftien seconden op Mac en iPhone zodra de integratie draait.
