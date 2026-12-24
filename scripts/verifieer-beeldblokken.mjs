import { submitWritingForm as submit } from './lib/pagina-bewaarproef.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { serve } from '@hono/node-server';
import { PUBLIC_URL, TOKEN, twoProjects } from '../src/testing.ts';

const out = '.scratch/sam111';
await mkdir(out, { recursive: true });
const state = await twoProjects();
const { owner, ids, people } = state;
const path = `/b/${ids.conceptA}`;
const api = `/v1/paginas/${ids.conceptA}`;
const edit = path + '/bewerken';
const fixture = await readFile(new URL('./fixtures/proef-poster.jpg', import.meta.url));
const firstName = 'Proefbeeld van de eerste grafiek.jpg';
const secondName = 'Tweede grafiek met lange bestandsnaam.jpg';
async function upload(page, name, pdf = false) {
  const form = new FormData();
  form.set(pdf ? 'pdf' : 'bestand', new File([pdf ? '%PDF-1.4\n' : fixture], name));
  const res = await state.app.request(`/v1/paginas/${page}/bijlagen${pdf ? '' : '?soort=poster'}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
    body: form,
  });
  assert.equal(res.status, 200);
  return (await res.json()).id;
}
const first = await upload(ids.conceptA, firstName);
const second = await upload(ids.conceptA, secondName);
const foreign = await upload(ids.gepubliceerdA, 'Elders.jpg');
await upload(ids.conceptA, 'Document.pdf', true);

let session = state.cookies.beheerderA;
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
    headers.set('cookie', session);
    return state.app.fetch(
      new Request(PUBLIC_URL + url.pathname + url.search, {
        method: req.method,
        headers,
        body: req.body,
        duplex: 'half',
      }),
    );
  },
});
if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
const local = 'http://127.0.0.1:' + server.address().port;
const raw = (page) => page.locator('#pagina-tekst');
const text = (page) => page.locator('[data-field="text"]').first();
const cards = (page) => page.locator('.pagina-editor-kaart[data-kind="afbeelding"]');
const description = (card) => card.locator('[data-field="beschrijving"]');
const caption = (card) => card.locator('[data-field="bijschrift"]');
const picker = (page) => page.locator('.pagina-referenties');
const choices = (page) => picker(page).getByRole('option');
const insert = (page) => page.locator('[data-editor-insert]');
const chooseImage = (page) => page.locator('[data-editor-menu] [data-kind="afbeelding"]');
const events = () => state.db.prepare('SELECT count(*) AS n FROM gebeurtenissen').get().n;
const block = (id, desc, cap = '') =>
  `\`\`\`samen:afbeelding\nbijlage: ${id}\nbeschrijving: ${desc}${cap ? '\nbijschrift: ' + cap : ''}\n\`\`\``;
const before = 'Inleiding.  \n\n';
const after = '\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n';
const oldBlock = `~~~samen:afbeelding\nbijschrift:  Bestaand bijschrift\n\nbijlage: ${first}\nbeschrijving:  Bestaand beeld\n~~~`;
const tail = after + oldBlock + '\n\nSlot.';
const initial = before + tail;
const desc = 'Een grafiek met <drie> staven.';
const cap = 'Bron: fictieve proef.';

async function login(locale) {
  state.at(new Date(+state.now() + 60_000).toISOString());
  session = (
    await state.login({
      sub: 'sub-beheer-a',
      email: people.beheerderA.email,
      email_verified: true,
      locale,
    })
  ).session;
}
async function open(browser, pagePath = edit, width = 1280, options = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, ...options });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (err) => {
    throw err;
  });
  assert.equal((await page.goto(local + pagePath)).status(), 200);
  if (options.javaScriptEnabled !== false && /bewerken|nieuw/.test(pagePath))
    await page.locator('[data-editor-fields]').waitFor();
  return page;
}
async function select(field, offset) {
  await field.focus();
  await field.evaluate((el, offset) => {
    el.setSelectionRange(offset, offset);
    el.dispatchEvent(new Event('select'));
  }, offset);
}
async function options(page, count) {
  await choices(page)
    .nth(count - 1)
    .waitFor();
  assert.equal(await choices(page).count(), count);
}

async function flow(browser, name) {
  await login('nl');
  state.db
    .prepare('UPDATE werkversies SET gedeeld_id = bron WHERE bron = ? AND gedeeld_id IS NULL')
    .run(ids.conceptA);
  assert.equal((await owner('PATCH', api, { tekst: initial })).status, 200);
  let page = await open(browser);
  const start = events();
  assert.equal(await raw(page).inputValue(), initial);
  assert.equal(await description(cards(page).first()).inputValue(), 'Bestaand beeld');
  await select(text(page), before.length);
  await page.keyboard.type('/afbeelding');
  await page.keyboard.press('Enter');
  await options(page, 2);
  assert.deepEqual(await choices(page).allTextContents(), [firstName, secondName]);
  for (const img of await picker(page).locator('img').all()) {
    assert.match(await img.getAttribute('src'), /\?preview=1$/);
    await img.evaluate((el) => el.decode());
  }
  await page.keyboard.press('ArrowUp');
  assert.equal(await choices(page).nth(1).getAttribute('aria-selected'), 'true');
  assert.equal(
    await choices(page)
      .nth(1)
      .evaluate((el) => getComputedStyle(el).outlineStyle),
    'solid',
  );
  await page.screenshot({ path: `${out}/${name}-keyboard.png` });
  await page.keyboard.press('Enter');
  await picker(page).waitFor({ state: 'hidden' });
  await description(cards(page).nth(1)).waitFor();
  assert.equal(await cards(page).count(), 2);
  assert.equal(
    await description(cards(page).first()).evaluate((el) => el === document.activeElement),
    true,
  );
  if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
    await page.locator('[data-editor-more] > summary').click();
  await page.locator('[data-editor-undo]').click();
  assert.equal(await raw(page).inputValue(), before + '/afbeelding' + tail);
  if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
    await page.locator('[data-editor-more] > summary').click();
  await page.locator('[data-editor-redo]').click();
  // An incomplete card blocks submission without changing publication status.
  await page.getByRole('button', { name: 'Publiceren in project', exact: true }).click();
  assert.equal(
    await description(cards(page).first()).evaluate((el) => el.validity.customError),
    true,
  );
  await description(cards(page).first()).fill(desc);
  await caption(cards(page).first()).fill(cap);
  await cards(page).first().getByRole('button', { name: 'Verder schrijven' }).click();
  assert.equal(
    await page
      .locator('[data-field="text"]')
      .nth(1)
      .evaluate((el) => el === document.activeElement),
    true,
  );
  const expected = before + block(second, desc, cap) + tail;
  assert.equal(await raw(page).inputValue(), expected);
  assert.equal(events(), start);
  assert.equal((await owner('GET', api)).body.status, 'concept');
  await submit(page, 'Voorbeeld');
  const preview = page.locator('.voorbeeld .blok-afbeelding').first();
  assert.equal(await preview.locator('img').getAttribute('alt'), desc);
  assert.equal(await preview.locator('figcaption').textContent(), cap);
  assert.equal(events(), start);
  await submit(page, 'Opslaan', 303);
  assert.equal((await owner('GET', api)).body.tekst, expected);
  assert.equal((await owner('GET', api)).body.status, 'concept');
  await page.goto(local + edit);
  assert.equal(await raw(page).inputValue(), expected);
  assert.equal(await caption(cards(page).first()).inputValue(), cap);
  assert.match(
    await cards(page).first().locator('img').getAttribute('src'),
    new RegExp('/' + second + '\\?preview=1$'),
  );
  await cards(page).first().getByRole('button', { name: 'Andere afbeelding' }).click();
  await options(page, 2);
  await picker(page).getByRole('searchbox').fill('eerste');
  await options(page, 1);
  await choices(page).first().click();
  await picker(page).waitFor({ state: 'hidden' });
  const changed = before + block(first, desc, cap) + tail;
  assert.equal(await raw(page).inputValue(), changed);
  if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
    await page.locator('[data-editor-more] > summary').click();
  await page.locator('[data-editor-undo]').click();
  assert.equal(await raw(page).inputValue(), expected);
  if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
    await page.locator('[data-editor-more] > summary').click();
  await page.locator('[data-editor-redo]').click();
  assert.equal(await raw(page).inputValue(), changed);
  await description(cards(page).first()).fill('Andere\nbeschrijving');
  assert.equal(await description(cards(page).first()).inputValue(), 'Andere beschrijving');
  await caption(cards(page).first()).fill('');
  await submit(page, 'Opslaan', 303);
  const saved = before + block(first, 'Andere beschrijving') + tail;
  assert.equal((await owner('GET', api)).body.tekst, saved);
  await page.goto(local + edit);
  assert.equal(await raw(page).inputValue(), saved);

  // A file disappears while the picker is open. The selection is read again.
  const disposable = await upload(ids.conceptA, `Verdwijnt-${name}.jpg`);
  await select(text(page), before.length);
  await insert(page).click();
  await chooseImage(page).click();
  await options(page, 3);
  state.db.prepare('DELETE FROM pagina_bijlagen WHERE id = ?').run(disposable);
  await choices(page)
    .filter({ hasText: `Verdwijnt-${name}` })
    .click();
  await picker(page).getByRole('status').filter({ hasText: 'niet beschikbaar' }).waitFor();
  assert.equal(await raw(page).inputValue(), saved);
  await page.keyboard.press('Escape');

  // Simulate older stored source whose image has since disappeared, or belongs to another page.
  for (const id of [disposable, foreign]) {
    const unavailable = block(id, desc);
    if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
      await page.locator('[data-editor-more] > summary').click();
    await page.locator('[data-editor-mode]').click();
    await raw(page).fill(unavailable);
    if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
      await page.locator('[data-editor-more] > summary').click();
    await page.locator('[data-editor-mode]').click();
    assert.equal(await cards(page).locator('img').count(), 0);
    assert.match(await cards(page).innerText(), /niet beschikbaar/);
    assert.equal(await raw(page).inputValue(), unavailable);
    await submit(page, 'Voorbeeld');
    assert.equal(await page.locator('.voorbeeld .blok-afbeelding').count(), 0);
    assert.match(await page.locator('.voorbeeld').innerText(), /bijlage van deze pagina/);
    await submit(page, 'Opslaan', 422);
    assert.equal(await raw(page).inputValue(), unavailable);
  }
  // The invalid source remains private. Use a fresh tab for the independent
  // legacy-data fixture so its editor has no local input from this scenario.
  assert.equal((await owner('GET', api)).body.tekst, saved);
  await page.close();
  state.db
    .prepare('UPDATE werkversies SET gedeeld_id = bron WHERE bron = ? AND gedeeld_id IS NULL')
    .run(ids.conceptA);
  // Reopen from actual stored legacy data (there is no attachment-deletion UI).
  state.db
    .prepare('UPDATE paginas SET tekst = ? WHERE id = ?')
    .run(block(disposable, desc), ids.conceptA);
  page = await open(browser, edit);
  assert.match(await cards(page).innerText(), /niet beschikbaar/);
  assert.equal(await raw(page).inputValue(), block(disposable, desc));
  await cards(page).getByRole('button', { name: 'Verwijderen' }).click();
  assert.equal(await raw(page).inputValue(), '');
  if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
    await page.locator('[data-editor-more] > summary').click();
  await page.locator('[data-editor-undo]').click();
  assert.equal(await raw(page).inputValue(), block(disposable, desc));
  await page.close();

  const fresh = await open(browser, '/p/a/nieuw');
  const freshStart = events();
  await text(fresh).pressSequentially('/afbeelding');
  await fresh.keyboard.press('Enter');
  await picker(fresh).getByRole('status').filter({ hasText: 'Bewaar eerst de pagina' }).waitFor();
  assert.equal(await choices(fresh).count(), 0);
  await fresh.keyboard.press('Escape');
  assert.equal(await raw(fresh).inputValue(), '/afbeelding');
  assert.equal(events(), freshStart);
  await fresh.close();

  state.db
    .prepare('UPDATE werkversies SET gedeeld_id = bron WHERE bron = ? AND gedeeld_id IS NULL')
    .run(ids.conceptA);
  assert.equal((await owner('PATCH', api, { tekst: saved })).status, 200);
  const plain = await open(browser, edit, 320, { javaScriptEnabled: false });
  assert.equal(await raw(plain).isVisible(), true);
  assert.equal(await raw(plain).inputValue(), saved);
  await raw(plain).fill(before + block(second, desc, cap) + tail);
  await submit(plain, 'Voorbeeld');
  assert.equal(
    await plain.locator('.voorbeeld .blok-afbeelding').first().locator('img').getAttribute('alt'),
    desc,
  );
  await submit(plain, 'Opslaan', 303);
  assert.equal((await owner('GET', api)).body.tekst, before + block(second, desc, cap) + tail);
  assert.equal((await owner('GET', api)).body.status, 'concept');
  await plain.close();
  console.log(
    `${name}: image selection, source, validation, undo/redo, change, preview, draft, reopen, missing and foreign images, no-script OK`,
  );
}

async function checkLayout(page, width, locale, name) {
  await page.evaluate(() => document.fonts.ready);
  const metrics = await page.evaluate(() => {
    const failures = [];
    for (const control of document.querySelectorAll(
      '[data-pagina-editor] button, [data-pagina-editor] input, [data-pagina-editor] [data-field="beschrijving"], [data-pagina-editor] [data-field="bijschrift"]',
    )) {
      if (!control.getClientRects().length) continue;
      const box = control.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < -0.5 || box.right > innerWidth + 0.5)
        failures.push('tap: ' + control.textContent);
      const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const bounds = [...range.getClientRects()];
          if (
            (!control.matches('.pagina-beeldkeuze') && bounds.length !== 1) ||
            !bounds.length ||
            bounds.some(
              (r) =>
                r.left < box.left - 0.5 ||
                r.right > box.right + 0.5 ||
                r.top < box.top - 0.5 ||
                r.bottom > box.bottom + 0.5,
            )
          )
            failures.push('label: ' + word[0]);
        }
      }
    }
    return {
      width: document.documentElement.scrollWidth,
      viewport: innerWidth,
      failures,
      lang: document.documentElement.lang,
    };
  });
  assert.deepEqual(
    metrics,
    { width, viewport: width, failures: [], lang: locale.split('-')[0] },
    `${name} ${locale} ${width}`,
  );
}
async function gate(browser, name) {
  assert.equal((await owner('PATCH', api, { tekst: initial })).status, 200);
  for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
    await login(locale);
    for (const width of [320, 160]) {
      state.db
        .prepare('UPDATE werkversies SET gedeeld_id = bron WHERE bron = ? AND gedeeld_id IS NULL')
        .run(ids.conceptA);
      assert.equal((await owner('PATCH', api, { tekst: initial })).status, 200);
      const page = await open(browser, edit, width, { hasTouch: true, isMobile: true });
      await select(text(page), before.length);
      await insert(page).tap();
      await checkLayout(page, width, locale, name + ' menu');
      await page
        .locator('[data-editor-menu]')
        .screenshot({ path: `${out}/${name}-${locale}-${width}-menu.png` });
      await chooseImage(page).tap();
      await options(page, 2);
      await checkLayout(page, width, locale, name + ' picker');
      await picker(page).screenshot({ path: `${out}/${name}-${locale}-${width}-picker.png` });
      await choices(page).nth(1).tap();
      await picker(page).waitFor({ state: 'hidden' });
      await description(cards(page).first()).fill(desc);
      await checkLayout(page, width, locale, name + ' card');
      await cards(page)
        .first()
        .screenshot({ path: `${out}/${name}-${locale}-${width}-card.png` });
      assert.equal(await raw(page).inputValue(), before + block(second, desc) + tail);
      await page.close();
    }
  }
  console.log(`${name}: four languages, touch, full labels and targets at 320 and 160 CSS px OK`);
}
try {
  for (const [name, launch] of [
    ['chrome', () => chromium.launch({ channel: 'chrome' })],
    ['webkit', () => webkit.launch()],
  ]) {
    if (process.argv.includes('--chrome') && name !== 'chrome') continue;
    if (process.argv.includes('--webkit') && name !== 'webkit') continue;
    const browser = await launch();
    try {
      await flow(browser, name);
      await gate(browser, name);
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
