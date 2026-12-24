# Statuslabels en tekstkolommen in Camp

Open onder het Markdown-veld **Voorbeelden van statuslabels en tekstkolommen**. Kopieer een voorbeeld naar het tekstveld, pas het aan en kies **Voorbeeld**.

## Statuslabels

Schrijf `{:status positive Vrij}` midden in een zin of in een cel van een gewone Markdown-tabel. `positive` betekent gunstig of beschikbaar, `negative` ongunstig of bezet en `unknown` onbekend. Schrijf de stand zelf uit, zodat de tekst op zichzelf duidelijk is. Gebruik één regel van 1 tot 200 tekens (UTF-16), zonder besturingstekens. Voor een letterlijke accoladeschrijfwijze in een label gebruik je `&#123;` of `&#125;`. Gebruik `\|` voor een pijp in een tabelcel.

```markdown
| Zaal  | Stand                      |
| ----- | -------------------------- |
| Noord | {:status positive Vrij}    |
| Zuid  | {:status negative Bezet}   |
| West  | {:status unknown Onbekend} |
```

In koppen, links en code blijft de invoer gewone Markdown. Bij een onbekende betekenis of een leeg of te lang label zie je de getypte vorm in **Voorbeeld**. Bij selectie op de leesroute kopieer je de labeltekst. Geef je de Markdown-bron door aan een gewone editor, vervang het label dan door de tekst, bijvoorbeeld `Vrij`.

## Tekstkolommen

Begin een omheind blok met `samen:kolommen`. Schrijf twee tot vier keer `titel:` aan het begin van de regel. Na iedere titel komt de Markdown-tekst van die kolom. Laat voor een nieuwe alinea één witregel open. Een titel is één regel gewone tekst. Voor een gewone Markdown-versie schrijf je iedere titel als vetgedrukte alinea, met de tekst eronder, in dezelfde volgorde.

Vier backticks omsluiten hieronder de kopieerbare voorbeelden. Kopieer vanaf de regel met drie backticks en `samen:kolommen` tot en met de afsluitende drie backticks.

### Twee kolommen

````markdown
```samen:kolommen
titel: Doel

Kies een zaal voor de bijeenkomst.

titel: Peildatum

De stand is die van maandagochtend.
```
````

### Drie kolommen

````markdown
```samen:kolommen
titel: Doel

Kies een zaal voor de bijeenkomst.

titel: Peildatum

De stand is die van maandagochtend.

titel: Volgende stap

Vraag de beheerder om bevestiging.
```
````

## Contract en proeven

Camp volgt `rich-document/1`, het contract dat het met Dash deelt. [De gepinde proeven](../../src/blocks/fixtures/rich-document-1/) bevatten de verwachte tekst en betekenissen. Controleer bij wijzigingen aan beide bouwstenen Camp en Dash tegen dezelfde contractversie en dezelfde proeven. Camp bewaart zijn eigen Markdown en rendert lokaal.
