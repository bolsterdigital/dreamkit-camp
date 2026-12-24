import assert from 'node:assert/strict';

const navPost = (page) =>
  page.waitForResponse((r) => r.request().method() === 'POST' && r.request().isNavigationRequest());
export async function bevestigPublicatie(page, button, status = 303) {
  const first = navPost(page);
  await button.click();
  const antwoord = await first;
  if (status === 409) {
    assert.equal(antwoord.status(), 409);
    await page.locator('.huidige').first().waitFor();
    return;
  }
  assert.equal(antwoord.status(), 200);
  const final = navPost(page);
  await page.locator('button[name=delen][value=zonder]').click();
  assert.equal((await final).status(), status);
  if (status === 303) await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
  else await page.locator('.pagina-formulier').waitFor();
}

// The older editor proofs exercised the shared save route. A published page
// now requires the explicit confirmation; manager drafts keep their save route.
export async function submitWritingForm(page, name, status = 200) {
  if (name === 'Opslaan') {
    const concept = page.locator('button[name=werkactie][value=concept]');
    const publiceren = page.locator('button[name=werkactie][value=publiceren]');
    const save = page.locator('button[name=werkactie][value=bewaren]');
    if (await concept.count()) return bevestigPublicatie(page, concept, status);
    if (status === 409 || status === 422 || (await save.textContent()) === 'Privé bewaren')
      return bevestigPublicatie(page, publiceren, status);
    const source = new URL(page.url()).pathname.match(/^\/b\/([a-f0-9]{7})/);
    await save.click();
    await page.waitForFunction(
      () => document.querySelector('[data-bewaarstatus]')?.textContent.trim() === 'Bewaard',
    );
    if (source) await page.goto(new URL('/b/' + source[1], page.url()).href);
    return;
  }
  if (name === 'Privé bewaren') {
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-bewaarstatus]')?.textContent.trim() === 'Bewaard',
    );
    return;
  }
  const response = navPost(page);
  await page.getByRole('button', { name, exact: true }).click();
  const res = await response;
  if (name === 'Delen met project') assert.ok([200, 303].includes(res.status()));
  else assert.equal(res.status(), status);
  if (name === 'Voorbeeld') await page.locator('.voorbeeld').waitFor();
  else if (name === 'Delen met project')
    await page.locator('button[name=delen][value=zonder]').waitFor();
  else if (name === 'Delen zonder bericht') await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
  else await page.waitForLoadState();
}

export const saveButton = (page) => page.locator('.pagina-formulier button[value=bewaren]');
export const raw = (page) => page.locator('#pagina-tekst');
export const status = (page) => page.locator('[data-bewaarstatus]');
export async function saved(page) {
  await page.waitForFunction(
    () => document.querySelector('[data-bewaarstatus]')?.textContent.trim() === 'Bewaard',
  );
}
// With the script, the status leaves "Bewaard" on every edit and returns only
// after the server confirmed that very text. Without it, the previous page can
// still say "Bewaard", so wait for the page that answers this save.
export async function handmatig(p, js) {
  if (js) await saveButton(p).click();
  else await Promise.all([p.waitForNavigation(), saveButton(p).click()]);
  await saved(p);
}
export async function source(page) {
  const more = page.locator('[data-editor-more]');
  if (!(await more.evaluate((e) => e.open))) await more.locator(':scope > summary').click();
  await page.locator('[data-editor-mode]').click();
  await raw(page).waitFor({ state: 'visible' });
}
export async function uploadRefusal(page, read, api) {
  const before = (await read('GET', api)).body;
  await page.locator('.bijlagen-toevoegen summary').click();
  await page.locator('#bijlage-screenshot').setInputFiles('scripts/fixtures/proef-screenshot.png');
  if (!(await raw(page).isVisible())) await source(page);
  const upload = page.locator('button[formaction$="/bijlagen"]');
  const action = await upload.getAttribute('formaction');
  // The receiving server cannot read the form body, so it can only send
  // back the authorized saved version. The tab still knows the newer input.
  await page.route('**' + action, (route) =>
    route.continue({ postData: 'onleesbaar multipart-formulier' }),
  );
  await raw(page).fill('Nieuwe tekst bij geweigerde upload');
  const [response] = await Promise.all([page.waitForNavigation(), upload.click()]);
  assert.equal(response.status(), 422);
  assert.equal(await raw(page).inputValue(), 'Nieuwe tekst bij geweigerde upload');
  assert.equal(await page.locator('[name=werk]').inputValue(), before.id);
  assert.equal(await page.locator('[name=revisie]').inputValue(), String(before.revisie));
  assert.equal((await read('GET', api)).body.tekst, before.tekst);
  await page.unroute('**' + action);
  await saveButton(page).click();
  await saved(page);
  const after = (await read('GET', api)).body;
  assert.equal(after.tekst, 'Nieuwe tekst bij geweigerde upload');
  assert.equal(after.revisie, before.revisie + 1);
  assert.equal(after.bijlagen.length, before.bijlagen.length);
}

export async function publish(page, value = 'publiceren') {
  await page.locator(`.pagina-formulier button[value=${value}]`).click();
  await page.locator('button[name=delen][value=zonder]').waitFor();
  // The confirmation names the exact revision and destination.
  assert.match(await page.locator('main').innerText(), /Versie \d+/);
  await page.locator('button[name=delen][value=zonder]').click();
  await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
  return new URL(page.url()).pathname.slice(3);
}
