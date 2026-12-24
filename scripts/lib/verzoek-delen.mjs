import assert from 'node:assert/strict';
import { saved, source } from './pagina-bewaarproef.mjs';

// A manager publishes a draft to B, or a participant adds B to an existing request.
export async function deelVerzoek(page, t, base, gate, key, taal, script, concept) {
  const { beheerderA, deelnemerB } = t.people;
  const ask = concept ? t.asBeheerderA : t.asDeelnemerA;
  const beperkt = (id) => ({ modus: 'personen', lezers: [id] });
  const project = { modus: 'project' };
  const status = concept ? 'concept' : 'gepubliceerd';
  const verzoek = {
    type: 'anders',
    doel: 'Een overzicht met <alle> datums',
    nu: 'Ik zoek ze nu op\nin de agenda.',
    plek: 'https://example.test/agenda/overzicht?jaar=2027&maand=1',
    hoe_vaak: { frequentie: 'wekelijks', wie: 'Alle redacteuren' },
    voor: { datum: '2027-01-15', reden: 'Dan verschijnt de kalender.' },
  };
  const werk = {
    titel: 'Een nieuwe titel voor het verzoek over de agenda',
    tekst: 'De gewijzigde toelichting.',
    klaar_als: 'Alle datums staan in beeld.',
  };
  const made = await ask('POST', '/v1/paginas', {
    project: 'a',
    soort: 'verzoek',
    status,
    verzoek,
    titel: 'Eerdere titel',
    tekst: 'Eerdere tekst',
    klaar_als: 'Eerder doel',
    ...(!concept && { publiek: beperkt(beheerderA.id) }),
  });
  assert.equal(made.status, 201);
  const api = '/v1/paginas/' + made.body.id;
  const url = base + '/b/' + made.body.id;
  const inbox = () =>
    t.db.prepare('SELECT count(*) AS n FROM inboxitems WHERE persoon=?').get(deelnemerB.id).n;
  const voor = inbox();
  const controle = async () => {
    const oud = (await ask('GET', api)).body;
    assert.equal(oud.status, status);
    assert.deepEqual(oud.publiek, concept ? project : beperkt(beheerderA.id));
    if (!concept) assert.equal(oud.titel, 'Eerdere titel');
    assert.equal((await t.asDeelnemerB('GET', api)).status, 404);
    assert.equal(inbox(), voor);
  };
  const kies = async () => {
    await page.click('button[value=publiceren]');
    await page.check(
      concept ? '[name=deelmodus][value=personen]' : '[name=deelmodus][value=project]',
    );
    if (concept) await page.check('[name=lezers][value="' + deelnemerB.id + '"]');
  };
  const verder = async () => {
    await page.click('button[value=lezers]');
    await page.check('[name=bericht_aan][value="' + deelnemerB.id + '"]');
    assert.equal(await page.locator('html').getAttribute('lang'), taal);
    assert.match(await page.innerText('main h1'), /Project A/);
    const [soort, frequentie] = {
      nl: ['Wijziging', 'Wekelijks'],
      en: ['Change', 'Weekly'],
      de: ['Änderung', 'Wöchentlich'],
      it: ['Modifica', 'Ogni settimana'],
    }[taal];
    const inhoud = page.locator('.verzoekgegevens');
    assert.equal(await inhoud.locator('h2').innerText(), werk.titel);
    assert.deepEqual(await inhoud.locator('dd:visible').allInnerTexts(), [
      soort,
      verzoek.doel,
      verzoek.nu,
      verzoek.plek,
      frequentie,
      verzoek.hoe_vaak.wie,
      werk.klaar_als,
      verzoek.voor.datum,
      verzoek.voor.reden,
      werk.tekst,
    ]);
    await controle();
  };
  await page.goto(url + '/bewerken');
  if (script) await source(page);
  await page.fill('#pagina-titel', werk.titel);
  await page.fill('#pagina-tekst', werk.tekst);
  await page.fill('#pagina-klaar-als', werk.klaar_als);
  await kies();
  if (taal === 'nl') {
    await verder();
    await page.click('button[value=annuleren]');
    assert.equal(await page.inputValue('#pagina-tekst'), werk.tekst);
    await controle();
    await kies();
    if (!concept) await verder();
    // Change only a fixed answer between the two screens or just before publication.
    verzoek.doel = 'Het herziene doel voor de agenda';
    assert.equal((await ask('PATCH', api, { verzoek })).status, 200);
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().isNavigationRequest() && r.request().method() === 'POST',
      ),
      page.click(concept ? 'button[value=lezers]' : 'button[value=bevestigd]'),
    ]);
    assert.equal(response.status(), 409);
    await page.waitForSelector('button[name=herstel]');
    assert.equal(await page.inputValue('#pagina-titel'), werk.titel);
    assert.equal(await page.inputValue('#pagina-tekst'), werk.tekst);
    assert.equal(await page.inputValue('#pagina-klaar-als'), werk.klaar_als);
    await controle();
    const [herstel] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST'),
      page.click('button[name=herstel]'),
    ]);
    assert.ok([200, 303].includes(herstel.status()));
    if (script) await saved(page);
    await kies();
  }
  await verder();
  await gate(page, key + (concept ? '-verzoekconcept' : '-verzoekuitbreiding'));
  await page.click('button[value=bevestigd]');
  await page.waitForURL(url);
  const lezer = await t.asDeelnemerB('GET', api);
  assert.equal(lezer.status, 200);
  assert.deepEqual(lezer.body.publiek, concept ? beperkt(deelnemerB.id) : project);
  assert.deepEqual(lezer.body.verzoek, verzoek);
  for (const [veld, value] of Object.entries(werk)) assert.equal(lezer.body[veld], value);
  assert.ok(inbox() > voor);
  console.log(key, concept ? 'verzoekconcept' : 'verzoekuitbreiding', 'passed');
}
