import assert from 'node:assert/strict';
import { saveButton, source } from './pagina-bewaarproef.mjs';

export async function lezersconflict(page, t, base, gate, key, taal, variant) {
  const { beheerderA, deelnemerB } = t.people;
  const [auteur, prive] = {
    nl: ['Schrijver en', 'Alleen jij'],
    en: ['Author and', 'Only you'],
    de: ['Autor und', 'Nur du'],
    it: ['Autore e', 'Solo tu'],
  }[taal];
  const werkconflict = variant === 'werk';
  const project = variant === 'project';
  const beperkt = (id) => ({ modus: 'personen', lezers: [id] });
  const nieuw = project ? { modus: 'project' } : beperkt(deelnemerB.id);
  const lezers = project
    ? 'Hele project, inclusief toekomstige leden'
    : auteur + ' Een Andere Lange Voornaam en Achternaam';
  const ask = t.asDeelnemerA;
  const made = await ask('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Agenda',
    tekst: 'De gedeelde tekst',
    status: 'gepubliceerd',
    publiek: beperkt(beheerderA.id),
  });
  assert.equal(made.status, 201);
  const api = '/v1/paginas/' + made.body.id;
  const url = base + '/b/' + made.body.id;
  await page.goto(url + '/bewerken');
  assert.equal(await page.getAttribute('html', 'lang'), taal);
  assert.equal(
    await page.innerText('[data-bronlezers]'),
    auteur + ' Een Bijzonder Lange Voornaam met Lange Achternaam',
  );
  await source(page);
  await page.fill('#pagina-titel', 'Eerste werktitel');
  await saveButton(page).click();
  await page.waitForFunction(() => document.querySelector('[name=revisie]').value === '1');
  const werk = '/v1/werkversies/' + (await page.inputValue('[name=werk]'));
  if (werkconflict || project) {
    const other = await page.context().newPage();
    await other.goto(url + '/bewerken');
    await other.fill('#pagina-titel', 'Andere werktitel');
    if (project) {
      // Publishing closes the old work ID. The 409 then compares the new source directly.
      await other.click('button[value=publiceren]');
      await other.check('[name=deelmodus][value=project]');
      await other.click('button[value=lezers]');
      await other.click('button[value=bevestigd]');
      await other.waitForURL(url);
    } else {
      await saveButton(other).click();
      await other.waitForFunction(() => document.querySelector('[name=revisie]').value === '2');
    }
    await other.close();
  }
  if (!project) {
    const change = await ask('PATCH', api, { gewijzigd: made.body.gewijzigd, publiek: nieuw });
    assert.equal(change.status, 200);
  }
  const inbox = () =>
    t.db
      .prepare('SELECT persoon FROM inboxitems ORDER BY id')
      .all()
      .map((row) => row.persoon);
  const voor = inbox();
  const controle = async () => {
    const read = await t.asDeelnemerB('GET', api);
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.publiek, nieuw);
    assert.equal(read.body.titel, project ? 'Andere werktitel' : 'Agenda');
    assert.equal(read.body.tekst, 'De gedeelde tekst');
    assert.equal((await t.asBeheerderA('GET', api)).status, project ? 200 : 404);
    assert.deepEqual(inbox(), voor);
  };
  await controle();
  const response = page.waitForResponse((r) => r.request().method() === 'POST');
  await page.fill('#pagina-titel', 'Mijn gewijzigde titel');
  await page.fill('#pagina-tekst', 'Mijn privétekst');
  assert.equal((await response).status(), werkconflict || project ? 409 : 200);
  const conflict = page.locator('[data-bewaarconflict]');
  await conflict.waitFor();
  assert.equal(await page.innerText('[data-bronlezers]'), lezers);
  assert.equal(await page.innerText('.pagina-publiek'), prive);
  assert.deepEqual(
    await conflict.locator('p:visible').allInnerTexts(),
    werkconflict ? [prive, lezers] : [lezers],
  );
  const teksten = await conflict.locator('pre:visible').allInnerTexts();
  if (werkconflict) assert.match(teksten[0], /Andere werktitel/);
  assert.ok(teksten.at(-1).includes('De gedeelde tekst'));
  await gate(page, key + '-conflict-' + variant);
  await controle();
  if (project) {
    // Reload reconstructs the comparison from the authorized GET and the tab copy.
    page.once('dialog', (dialog) => dialog.accept());
    await page.reload();
    await conflict.waitFor();
    assert.equal(await page.innerText('[data-bronlezers]'), lezers);
    assert.deepEqual(await conflict.locator('p:visible').allInnerTexts(), [lezers]);
    await controle();
  }
  const [herstel] = await Promise.all([
    page.waitForNavigation(),
    conflict.locator('button[name=herstel]').click(),
  ]);
  assert.equal(herstel.status(), 200);
  assert.equal(await page.innerText('[data-bronlezers]'), lezers);
  assert.equal(await page.innerText('.pagina-publiek'), prive);
  assert.equal(await page.locator('.huidige').count(), 0);
  assert.equal(await page.inputValue('#pagina-titel'), 'Mijn gewijzigde titel');
  assert.equal(await page.inputValue('#pagina-tekst'), 'Mijn privétekst');
  const hersteld = '/v1/werkversies/' + (await page.inputValue('[name=werk]'));
  assert.equal(hersteld === werk, !project);
  const versie = (await ask('GET', hersteld)).body;
  assert.equal(versie.titel, 'Mijn gewijzigde titel');
  assert.equal(versie.tekst, 'Mijn privétekst');
  assert.deepEqual(versie.huidig.publiek, nieuw);
  await controle();
  await page.click('button[value=publiceren]');
  await page.waitForSelector('button[value=lezers]');
  assert.ok((await page.innerText('main > p')).includes(lezers));
  assert.ok(await page.isChecked('[name=deelmodus][value=' + nieuw.modus + ']'));
  if (!project) {
    assert.ok(await page.isChecked('[name=lezers][value="' + deelnemerB.id + '"]'));
    assert.ok(!(await page.isChecked('[name=lezers][value="' + beheerderA.id + '"]')));
  }
  await page.check('[name=deelmodus][value=personen]');
  await page.check('[name=lezers][value="' + beheerderA.id + '"]');
  await page.uncheck('[name=lezers][value="' + deelnemerB.id + '"]');
  await page.click('button[value=lezers]');
  await page.check('[name=bericht_aan][value="' + beheerderA.id + '"]');
  await controle();
  await page.click('button[value=bevestigd]');
  await page.waitForURL(url);
  const gedeeld = (await t.asBeheerderA('GET', api)).body;
  assert.deepEqual(gedeeld.publiek, beperkt(beheerderA.id));
  assert.equal(gedeeld.titel, versie.titel);
  assert.equal(gedeeld.tekst, versie.tekst);
  assert.equal((await t.asDeelnemerB('GET', api)).status, 404);
  assert.deepEqual(inbox(), [...voor, beheerderA.id]);
  console.log(key, 'lezersconflict', variant, 'passed');
}
