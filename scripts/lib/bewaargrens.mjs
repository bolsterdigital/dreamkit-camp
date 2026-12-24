import assert from 'node:assert/strict';
import { raw, saveButton, saved, source, status } from './pagina-bewaarproef.mjs';

const limit = 1024 * 1024;
const large = 'é'.repeat(90000);
const refusal = 'De invoer is te groot om te versturen. Kort de tekst in en probeer opnieuw.';
const done = (page) => page.locator('#pagina-klaar-als');
const preview = (page) => page.locator('button[value=voorbeeld]');
async function input(page, text, klaar = text) {
  await page.evaluate(
    ({ text, klaar }) => {
      for (const [id, value] of [
        ['pagina-tekst', text],
        ['pagina-klaar-als', klaar],
      ]) {
        const field = document.getElementById(id);
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    },
    { text, klaar },
  );
}
const cache = (page) =>
  page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((key) => key.startsWith('camp-werk:'));
    return key ? JSON.parse(sessionStorage.getItem(key)) : null;
  });
const post = (page) => page.waitForResponse((response) => response.request().method() === 'POST');

export async function verifieerBewaargrens({ t, context, open, name, output, nextOversized }) {
  const ctx = await context('beheerderA');
  const b = t.asBeheerderA;
  try {
    const page = await open(ctx, '/p/a/nieuw');
    page.on('dialog', (dialog) => dialog.accept());
    await source(page);
    await page.locator('#pagina-soort').selectOption('plan');
    await page.locator('#pagina-titel').fill('Bewaargrens');
    await input(page, 'Versie A', 'Klaar A');
    await saveButton(page).click();
    await saved(page);
    const pad = page.url();
    const id = await page.locator('[name=werk]').inputValue();
    const api = `/v1/werkversies/${id}`;
    const read = async () => (await b('GET', api)).body;
    const initial = await read();
    const assertRefusal = async (response) => {
      assert.equal(response.status, 422);
      assert.match(response.type, /^text\/html/);
      assert.ok(response.bytes > limit);
      assert.deepEqual(await read(), initial);
    };
    await input(page, large);
    const response = nextOversized();
    await saveButton(page).click();
    await assertRefusal(await response);
    await page.locator('[data-bewaar-opnieuw]').waitFor();
    assert.equal(await status(page).innerText(), refusal);
    assert.equal((await cache(page)).data.tekst, large);
    assert.equal((await cache(page)).pending, undefined);
    // Reload with the rejected snapshot still present; correcting it may send a
    // new request ID, even if the autosave after reload also gets a 422.
    const reloadRefusal = nextOversized();
    await page.reload();
    assert.equal(await raw(page).inputValue(), large);
    assert.equal(await done(page).inputValue(), large);
    await source(page);
    await assertRefusal(await reloadRefusal);
    await page.locator('[data-bewaar-opnieuw]').waitFor();
    if (!(await raw(page).isVisible())) await source(page);
    const retry = post(page);
    await input(page, 'Versie B', 'Klaar B');
    await saveButton(page).click();
    assert.equal((await retry).status(), 200);
    await saved(page);
    assert.equal((await read()).tekst, 'Versie B');
    assert.equal((await read()).klaar_als, 'Klaar B');
    assert.equal(await cache(page), null);

    await input(page, large);
    const refusedAgain = nextOversized();
    await saveButton(page).click();
    assert.equal((await refusedAgain).status, 422);
    await page.locator('[data-bewaar-opnieuw]').waitFor();
    await input(page, 'Versie B2', 'Klaar B2');
    await page.locator('[data-bewaar-opnieuw]').click();
    await saved(page);
    assert.equal((await read()).tekst, 'Versie B2');

    // A lost response to an exactly oversized body cannot hide a commit: the
    // published limit proves that request was refused. The existing
    // lost-acknowledgement tests cover bodies within the limit.
    await page.route('**/p/a/nieuw*', (route) => route.abort());
    await input(page, large);
    await saveButton(page).click();
    await page.locator('[data-bewaar-opnieuw]').waitFor();
    assert.equal(await status(page).innerText(), refusal);
    assert.equal((await cache(page)).pending, undefined);
    assert.equal((await read()).tekst, 'Versie B2');
    await page.unroute('**/p/a/nieuw*');
    await input(page, 'Versie B3', 'Klaar B3');
    await saved(page);
    assert.equal((await read()).tekst, 'Versie B3');

    // The same number of ASCII characters fits the actual form limit.
    if (!(await raw(page).isVisible())) await source(page);
    await input(page, 'a'.repeat(90000));
    const fits = post(page);
    await preview(page).click();
    assert.equal((await fits).status(), 200);
    assert.ok((await fits).request().postDataBuffer().length <= limit);
    await page.locator('.voorbeeld').waitFor();
    await source(page);
    // Direct native actions with an oversized body must stay in the editor.
    await input(page, large);
    const requests = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.isNavigationRequest()) requests.push(request);
    });
    const url = page.url();
    for (const action of [preview(page), page.locator('button[value=publiceren]')]) {
      await action.click();
      await page.waitForFunction(
        (message) => document.querySelector('[data-bewaarstatus]')?.textContent === message,
        refusal,
      );
      assert.equal(page.url(), url);
      assert.equal(await raw(page).inputValue(), large);
      assert.equal(await done(page).inputValue(), large);
      assert.equal((await cache(page)).data.tekst, large);
      assert.equal(requests.length, 0);
    }
    await page.screenshot({ path: `${output}/${name}-bewaargrens.png`, fullPage: false });

    // Reloading a previously submitted preview must restore the latest local
    // input, even though the oversized action never left this editor.
    const previewReloadRefusal = nextOversized();
    await page.reload();
    assert.equal(await raw(page).inputValue(), large);
    assert.equal(await done(page).inputValue(), large);

    // Let the autosave of the restored input finish before exercising a
    // separate native submission. Otherwise two large bodies can overlap.
    assert.equal((await previewReloadRefusal).status, 422);
    await page.locator('[data-bewaar-opnieuw]').waitFor();
    assert.equal((await cache(page)).pending, undefined);

    // An ordinary native POST can still be refused by the server (for example
    // with an older client). Use an actual clicked form, outside the editor's
    // submit handler, with the same successful controls and cached input.
    await page.evaluate(() => {
      const editor = document.querySelector('form[data-bewaar]');
      const form = document.createElement('form');
      form.method = 'post';
      form.action = editor.querySelector('button[value=voorbeeld]').formAction;
      for (const [name, value] of new FormData(editor)) {
        if (typeof value !== 'string') continue;
        const field = document.createElement('input');
        field.type = 'hidden';
        field.name = name;
        field.value = value;
        form.append(field);
      }
      const button = document.createElement('button');
      button.id = 'proef-native-formulier';
      button.textContent = 'Gewoon formulier versturen';
      form.append(button);
      document.querySelector('main').append(form);
    });
    const native = nextOversized();
    await page.locator('#proef-native-formulier').click();
    const nativeResponse = await native;
    assert.equal(nativeResponse.status, 422);
    assert.match(nativeResponse.type, /^text\/html/);
    assert.equal(nativeResponse.path, '/p/a/voorbeeld');
    assert.ok(nativeResponse.bytes > limit);
    await page.getByRole('heading', { name: 'Te groot' }).waitFor();
    assert.equal((await cache(page)).data.tekst, large);
    const back = page.getByRole('link', { name: 'Editor opnieuw openen' });
    assert.equal(new URL(await back.getAttribute('href'), page.url()).href, pad);
    await back.click();
    await page.waitForURL(pad);
    assert.equal(await raw(page).inputValue(), large);
    assert.equal(await done(page).inputValue(), large);
    // Autosave after correction, no explicit save action.
    await input(page, 'Versie C', 'Klaar C');
    await saved(page);
    assert.equal((await read()).tekst, 'Versie C');
    assert.equal((await read()).klaar_als, 'Klaar C');
    if (!(await raw(page).isVisible())) await source(page);
    await input(page, 'Versie D', 'Klaar D');
    await preview(page).click();
    await page.locator('.voorbeeld').waitFor();
    await page.locator('button[value=publiceren]').click();
    await page.locator('button[name=delen][value=zonder]').click();
    await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
    const shared = (
      await t.asDeelnemerA('GET', '/v1/paginas/' + new URL(page.url()).pathname.slice(3))
    ).body;
    assert.equal(shared.tekst, 'Versie D');
    assert.equal(shared.klaar_als, 'Klaar D');
    assert.equal(await cache(page), null);

    // Real HTML form without JavaScript and a fresh authorized GET.
    const plain = await context('beheerderA', { javaScriptEnabled: false });
    try {
      const p = await open(plain, '/p/a/nieuw');
      await p.locator('#pagina-soort').selectOption('plan');
      await p.locator('#pagina-titel').fill('Gewone formuliergrens');
      await raw(p).fill('Gewoon A');
      await saveButton(p).click();
      await p.waitForURL(/\?werk=/);
      const plainPad = p.url();
      await raw(p).fill(large);
      await done(p).fill(large);
      const nav = nextOversized();
      await preview(p).click();
      assert.equal((await nav).status, 422);
      const recoveryLink = p.getByRole('link', { name: 'Editor opnieuw openen' });
      assert.equal(new URL(await recoveryLink.getAttribute('href'), plainPad).href, plainPad);
      assert.equal((await p.request.get(plainPad)).status(), 200);
      assert.match(await p.locator('main').innerText(), /terugknop van je browser/);
      await p.goBack();
      await p.waitForURL(plainPad);
      assert.equal(await raw(p).inputValue(), large);
      assert.equal(await done(p).inputValue(), large);
      await raw(p).fill('Gewoon B');
      await done(p).fill('Klaar');
      await saveButton(p).click();
      await p.waitForLoadState();
      await p.goto(plainPad);
      assert.equal(await raw(p).inputValue(), 'Gewoon B');
    } finally {
      await plain.close();
    }

    // A cached refusal is still tied to current project access. Reopening
    // after revocation clears the saved local text instead of displaying it.
    const project = 'grensproef';
    assert.equal(
      (await t.owner('POST', '/v1/projecten', { slug: project, naam: 'Grensproef' })).status,
      201,
    );
    const member = `/v1/projecten/${project}/leden/${t.people.beheerderA.id}`;
    assert.equal((await t.owner('PUT', member, { rol: 'beheerder' })).status, 200);
    const revoked = await open(ctx, `/p/${project}/nieuw`);
    await source(revoked);
    await revoked.locator('#pagina-soort').selectOption('plan');
    await revoked.locator('#pagina-titel').fill('Ingetrokken werk');
    await input(revoked, 'Bewaar mij', 'Klaar');
    await saveButton(revoked).click();
    await saved(revoked);
    await input(revoked, large);
    const refused = nextOversized();
    await saveButton(revoked).click();
    assert.equal((await refused).status, 422);
    await revoked.locator('[data-bewaar-opnieuw]').waitFor();
    assert.equal((await cache(revoked)).data.tekst, large);
    assert.equal((await t.owner('DELETE', member)).status, 204);
    revoked.once('dialog', (d) => d.accept());
    assert.equal((await revoked.reload()).status(), 404);
    await revoked.waitForFunction(
      () => !Object.keys(sessionStorage).some((key) => key.startsWith('camp-werk:')),
    );
    assert.equal(await raw(revoked).count(), 0);
  } finally {
    await ctx.close();
  }
}
