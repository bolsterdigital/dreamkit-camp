# Taakvertaling in Camp

De taakpagina vraagt op de bestaande detailroute om een weergave in de profieltaal. Een lezer kan na het eerste bezoek de pagina verversen om de vertaling te zien. Nederlands, Engels, Duits en Italiaans zijn als bron- en doeltaal beschikbaar. De SQLite-wachtrij bewaart een resultaat per taak, bronrevisie en leestaal. Bij een gewijzigde titel of beschrijving vervalt het resultaat. De werkprocessor herkent de brontaal lokaal met TinyLD en stuurt uitsluitend titel en beschrijving naar het eigen Ollama-eindpunt.

Het model krijgt van een verwijzing de titel niet (SAM-124) en de id evenmin (SAM-129): van een id met nullen vooraan maakte het soms een ander adres. Een link naar een pagina gaat mee als `[@REF1](/b/REF1)`, een link naar een taak als `[@REF1](/t/REF1)`. Zo staat hij ook in `taakvertalingen`; de dienst vult hem bij het lezen in met het echte adres, zoals deze lezer hem mag zien. Een los adres in de tekst, zonder label, is geen verwijzing en gaat mee zoals het er staat. Het label `@REF<nummer>` is gekozen omdat het model het in alle talen laat staan; `@niet beschikbaar` vertaalde het mee. Komt een verwijzing niet precies één keer met hetzelfde adres terug, dan telt de poging als mislukt. Een beschrijving waarvan de dienst een verwijzing niet uit de bron kan halen, gaat niet naar het model en toont het origineel. Een bewaarde vertaling met verwijzingen van vóór een van deze regels vervalt bij de eerstvolgende lezing en wordt opnieuw gemaakt; daar is geen migratie voor nodig. Zie [architectuur.md](architectuur.md), "Verwijzingen naar wat een lezer niet mag openen".

## Lokaal starten

Start Ollama op de vertaalhost en haal het model eenmalig op. Als de lokale Ollama-dienst al draait, volstaat het tweede commando.

```sh
ollama serve
```

```sh
ollama pull qwen2.5:7b
```

Camp start de werkprocessor bij `npm start`. Standaard gebruikt die `http://127.0.0.1:11434` en `qwen2.5:7b`. Zet voor een aparte container `SAMEN_OLLAMA_URL` op het adres van Ollama op het interne netwerk en laat Ollama daar luisteren. Houd de modelopslag op een volume. Het vertaalmodel is instelbaar met `SAMEN_VERTAALMODEL`.

## Vertaalhost op een ander netwerk

Draait Ollama op een andere machine, zet er dan een proxy voor die alleen `POST /api/chat` doorlaat, over HTTPS, en geef die URL mee als `SAMEN_OLLAMA_URL`. Kent de containerhost de naam niet, dan helpt de Docker-optie `--add-host`; de HTTPS-naam houdt de certificaatcontrole actief. Na een wijziging van de containerinstellingen is een nieuwe deploy nodig.

## Leesproef

Draai dit vanaf de Camp-repo met toegang tot hetzelfde eindpunt. Het script opent synthetische taken als Italiaanse deelnemer in een tijdelijke database. Het toont de echte vertaling voor beide brontalen en hun revisies en controleert ook Italiaanse broninhoud, een lege beschrijving en een Markdown-link. Controleer bij de Nederlandse bron op twee opmerkingen en vrijdag en bij de Engelse bron op drie correcties en maandag. Na wijziging moet de Nederlandse taak dinsdag noemen en de Engelse de bijlage.

```sh
node scripts/verifieer-taakvertaling.mjs
```

Bij storingen bevat de serverlog de taakreferentie en de foutsoort. Een mislukte opdracht krijgt na één en vijf minuten een nieuwe poging. Na drie mislukkingen kan een lezer na een dag een nieuwe reeks starten door de taak te openen. Na een onderbroken verwerking komt het werk na twee minuten weer vrij. Een onzekere brontaal toont het origineel. Herhaal na uitrol beide leesproeven op Camp met een synthetische Italiaanse deelnemer.
