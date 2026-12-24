# Besloten bijlagen in Camp

## PDF toevoegen en openen

1. Open in Camp de bestaande pagina met het eigenaarsaccount.
2. Open bij **Bijlagen** de optie **Bijlage toevoegen** en kies een PDF van maximaal 10 MiB en klik op **PDF toevoegen**. Herhaal dit per PDF. Gebruik verschillende bestandsnamen om bestanden naast elkaar te bewaren. Eenzelfde bestandsnaam vervangt het eerdere bestand op dezelfde downloadlink.
3. Een ingelogd projectlid opent dezelfde pagina en klikt onder **Bijlagen** op de bestandsnaam. Camp downloadt de PDF. De link naar de pagina volstaat om de PDF met projectleden te delen.

## HTTP-API voor PDF’s

- `POST /v1/paginas/:id/bijlagen` met het eigenaarstoken of de Camp-eigenaarssessie. Stuur per verzoek één bestand in het multipart-veld `pdf`. Het antwoord geeft `id`, `naam`, `bytes` en `type` terug.
- `GET /v1/paginas/:id` geeft bij de eigenaar en ingelogde leden met toegang tot de pagina de lijst `bijlagen` met dezelfde metadata.
- `GET /v1/paginas/:id/bijlagen/:bijlage` geeft de PDF als download aan de eigenaar en ingelogde leden die de pagina mogen zien. De webvariant is `/b/:id/bijlagen/:bijlage`. Beide controleren de paginatoegang bij iedere download. Het antwoord is `no-store`.

De PDF’s staan met hun paginaverwijzing in SQLite en gaan mee in de bestaande Camp-backup. Uploads verschijnen in het gebeurtenislog.

## Afbeelding bij een taak, pagina of reactie

Open een taak of pagina en kies onder **Bijlagen** via **Bijlage toevoegen** een PNG, JPEG of WebP. Iedere deelnemer die het onderdeel ziet kan beelden toevoegen. Bij een verzoek is deze sectie voor de indiener en eigenaar. Alle deelnemers die kunnen reageren kunnen hun beeld samen met een tekst plaatsen via **Reacties**, ook bij een verzoek van een ander. De limiet is 4 MiB per bestand voor deelnemers en 10 MiB voor de eigenaar. Per taak of pagina passen maximaal vijf directe afbeeldingen met verschillende bestandsnamen. Aan een reactie kan één afbeelding worden toegevoegd.

Op desktop verschijnt bij het slepen van een bestand over een taak of pagina een groot dropgebied. Laat de afbeelding los bij **Als bijlage** of **Bij je reactie**, afhankelijk van waar ze hoort. Als alleen reageren is toegestaan verschijnt alleen die bestemming. Camp selecteert het bestand, toont de bestandsnaam en keert terug naar het betreffende formulier. Klik op **Afbeelding toevoegen** of plaats je reactie om de afbeelding te delen. Je kunt de selectie vóór het plaatsen verwijderen of vervangen. Op een touchscreen, met het toetsenbord en zonder JavaScript werkt de gewone bestandskiezer.

Iedereen die het onderdeel ziet krijgt een compact bijlagenoverzicht met kleine previews, bestandsnamen en een chevron. Open een afbeelding op volledige grootte door de hele rij aan te klikken. Het uploadformulier is in rust ingeklapt en opent automatisch als je een afbeelding naar een bijlage sleept. Een beeld in een ingetrokken reactie is niet meer bereikbaar. Een directe paginabijlage kan bovendien door de paginabewerker met een `samen:afbeelding`-blok in de tekst worden opgenomen.

De kleine variant komt bij iedere aanvraag via dezelfde downloadroute met `?preview=1` en dezelfde toegangscontrole. Camp maakt maximaal 144 × 96 pixels WebP uit één beeld, zonder metadata of opschaling. De server verwerkt hooguit twee beelden tegelijk, met hooguit acht wachtende aanvragen, een bovengrens van 10 MiB en 20 miljoen invoerpixels en een verwerkingstimeout van drie seconden. Als verwerking niet lukt, blijft de originele bestandslink bruikbaar. De variant is geen extra opgeslagen bijlage.

- `POST /v1/paginas/:id/screenshots` of `POST /v1/taken/:id/bijlagen` met één bestand in het multipart-veld `bestand`. De metadata zijn `id`, `naam`, `bytes` en `type`. Lees deze terug in `bijlagen` via de detailroute en open met `GET /v1/paginas/:id/bijlagen/:bijlage` of `GET /v1/taken/:id/bijlagen/:bijlage`.
- `POST /v1/paginas/:id/reacties` of `POST /v1/taken/:id/reacties` accepteert naast het bestaande JSON-formaat ook multipart met veld `reactie` (hetzelfde JSON-object met `tekst` en optionele `vermeldingen`) en veld `bestand` (één afbeelding). De reactie en afbeelding worden samen opgeslagen. De detailroute geeft bij de reactie `afbeelding` met dezelfde metadata. Open het beeld via `GET /v1/paginas/:id/reacties/:reactie/afbeelding` of `GET /v1/taken/:id/reacties/:reactie/afbeelding`.
- De binaire routes zijn beschikbaar met de sessie van een ingelogd projectlid met toegang tot het onderdeel, of het eigenaarstoken. De verzoek-upload vereist het auteurschap of eigenaarschap. De beelden staan in SQLite en gaan mee in de backup.

## Video met een poster plaatsen

1. Maak de pagina als concept in het bedoelde Camp-project. Noteer het pagina-id. Exporteer een MP4 met H.264 en eventueel AAC, bij voorkeur met faststart. De grens is 50 MiB.
2. Maak desgewenst een poster uit een beeld van de video. Voor een staande clip volstaat doorgaans een WebP van circa 600 px breed en maximaal 60 kB. Gebruik de geoptimaliseerde export. Camp accepteert WebP en JPEG tot 512 KiB. Met FFmpeg kan dit bijvoorbeeld met `ffmpeg -ss 1 -i clip.mp4 -frames:v 1 -vf scale=600:-2 -c:v libwebp -q:v 72 poster.webp`.
3. Upload met het eigenaarstoken. Gebruik het antwoordveld `id` van elk verzoek. Bestanden met dezelfde naam en hetzelfde type krijgen bij vervanging hetzelfde id.

```sh
camp='https://camp.dreamkit.eu'
pagina='123abcd'
printf 'Authorization: Bearer %s\n' "$SAMEN_TOKEN" | curl --fail-with-body --header @- \
  -F 'bestand=@clip.mp4' "$camp/v1/paginas/$pagina/bijlagen?soort=video"
printf 'Authorization: Bearer %s\n' "$SAMEN_TOKEN" | curl --fail-with-body --header @- \
  -F 'bestand=@poster.webp' "$camp/v1/paginas/$pagina/bijlagen?soort=poster"
```

Stel `SAMEN_TOKEN` in vanuit het bestaande Camp-eigenaarsgeheim. De eigenaar-API verwerkt de binaire uploads. Een projecttoken kan de pagina binnen zijn eigen project bewerken en daarbij de door de eigenaar teruggegeven bijlage-id’s gebruiken.

4. Voeg het [videoblok](architectuur.md#besloten-bijlagen-sam-48-en-sam-50) toe via Camp of `PATCH /v1/paginas/:id` met JSON-veld `tekst`. Beschrijf wat iemand zonder beeld moet weten, zeker waar de clip alleen geschreven tekst bevat. Laat `poster:` weg als je geen poster uploadt.
5. Publiceer de pagina binnen het project zodra de redactie mag meekijken. Projectleden kunnen de clip afspelen en via de bestaande pagina-reacties reageren. Onder **Bijlagen** downloadt een klik op de MP4 het bestand met de oorspronkelijke naam; de poster opent als afbeelding.
