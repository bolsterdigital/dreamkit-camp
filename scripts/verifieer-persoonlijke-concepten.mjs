import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const output = '.scratch/sam112/ui';
await mkdir(output, { recursive: true });
const t = await twoProjects();
const author = t.people.deelnemerA;
const manager = t.people.beheerderA;
const png = await readFile(new URL('./fixtures/proef-screenshot.png', import.meta.url));
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
    if (headers.has('x-proef-session')) headers.set('cookie', headers.get('x-proef-session'));
    headers.delete('x-proef-session');
    return t.app.fetch(
      new Request(PUBLIC_URL + url.pathname + url.search, {
        method: request.method,
        headers,
        body: request.body,
        duplex: 'half',
      }),
    );
  },
});
if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
async function context(browser, cookie, options = {}) {
  return browser.newContext({ ...options, extraHTTPHeaders: { 'x-proef-session': cookie } });
}
const form = (p) => p.locator('form.formulier-breed').first();
const go = (p, value) => form(p).locator(`button[name="prive"][value="${value}"]`);
async function measure(page, name, selector, width) {
  await page.evaluate(() => document.fonts.ready);
  const result = await page.evaluate((selector) => {
    const failures = [];
    const buttons = [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility());
    for (const action of buttons) {
      const bounds = action.getBoundingClientRect();
      if (bounds.width < 44 || bounds.height < 44 || bounds.left < 0 || bounds.right > innerWidth)
        failures.push({ label: action.textContent.trim(), bounds: bounds.toJSON() });
      const walker = document.createTreeWalker(action, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const rects = [...range.getClientRects()];
          if (
            rects.length !== 1 ||
            rects.some(
              (r) =>
                r.left < bounds.left ||
                r.right > bounds.right ||
                r.top < bounds.top ||
                r.bottom > bounds.bottom,
            )
          )
            failures.push({ label: action.textContent.trim(), word: word[0] });
        }
    }
    return { failures, count: buttons.length, scroll: document.documentElement.scrollWidth };
  }, selector);
  assert.ok(result.count >= 2, name);
  assert.deepEqual(result.failures, [], name);
  assert.equal(result.scroll, width, name);
  const first = page.locator(`${selector}:visible`).first();
  await first.focus();
  assert.notEqual(await first.evaluate((el) => getComputedStyle(el).outlineStyle), 'none', name);
  await first.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
  console.log(name, result.count, 'acties passen');
}
try {
  for (const [engine, browserType, opts] of [
    ['chrome', chromium, { channel: 'chrome' }],
    ...(process.argv.includes('--chrome') ? [] : [['webkit', webkit, {}]]),
  ]) {
    const browser = await browserType.launch(opts);
    try {
      const desktop = await context(browser, t.cookies.deelnemerA, {
        viewport: { width: 1100, height: 900 },
      });
      const page = await desktop.newPage();
      await page.goto(base + '/p/a/nieuw');
      await page.locator('#pagina-titel').fill('Mijn kladversie ' + engine);
      await page.locator('[data-field="text"]').first().fill('Eerste tekst');
      await go(page, 'bewaren').click();
      await page.waitForURL(/\/c\/[a-f0-9]{7}$/);
      const path = new URL(page.url()).pathname;
      const files = page.locator('[data-bewaar-bijlagen]');
      if (await files.isVisible()) {
        await files.click();
        await page.locator('details.bijlagen-toevoegen').waitFor();
      }
      const drag = await page.evaluateHandle(
        (bytes) => {
          const data = new DataTransfer();
          data.items.add(new File([new Uint8Array(bytes)], 'sleep.png', { type: 'image/png' }));
          return data;
        },
        [...png],
      );
      await page.locator('h1').dispatchEvent('dragenter', { dataTransfer: drag });
      assert.equal(await page.locator('.afbeelding-drop-overlay').isVisible(), true);
      await page.locator('h1').dispatchEvent('drop', { dataTransfer: drag });
      assert.equal(await page.locator('.afbeelding-drop-overlay').isVisible(), false);
      assert.match(await page.locator('.afbeelding-status').textContent(), /sleep.png/);
      await page.locator('.afbeelding-verwijder').click();
      assert.equal(await page.locator('input[type=file]').evaluate((el) => el.files.length), 0);
      await desktop.close();
      // A fresh device with its own session cookie and different browser context.
      const login = await t.login({
        sub: 'sub-deel-a',
        email: author.email,
        email_verified: true,
        locale: 'nl',
      });
      const device = await context(browser, login.session, {
        viewport: { width: 320, height: 900 },
        hasTouch: true,
        isMobile: true,
      });
      const second = await device.newPage();
      await second.goto(base + '/');
      const link = second.locator(`a.overzichtslink[href="${path}"]`);
      await link.focus();
      assert.notEqual(await link.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
      await link.press('Enter');
      await second.waitForURL(base + path);
      assert.equal(await second.locator('#pagina-tekst').inputValue(), 'Eerste tekst');
      await second.locator('[data-field="text"]').first().fill('Tekst die nog niet was opgeslagen');
      const upload = second.locator('details.bijlagen-toevoegen');
      await upload.locator('summary').tap();
      await upload
        .locator('input[type=file]')
        .setInputFiles({ name: 'proef.png', mimeType: 'image/png', buffer: png });
      await upload.locator('button[type=submit]').tap();
      await second.waitForURL(/#bijlagen$/);
      assert.equal(
        await second.locator('#pagina-tekst').inputValue(),
        'Tekst die nog niet was opgeslagen',
      );
      const attachment = second.locator('.bijlage-link');
      assert.equal(await attachment.count(), 1);
      const thumbnail = attachment.locator('img');
      await thumbnail.scrollIntoViewIfNeeded();
      assert.match(await thumbnail.getAttribute('src'), /\?preview=1$/);
      await thumbnail.evaluate((img) => img.decode());
      assert.ok(await thumbnail.evaluate((img) => img.naturalWidth > 0));
      const api = `${base}/v1/persoonlijke-concepten/${path.split('/').pop()}`;
      const draft = await (await second.request.get(api)).json();
      await second.locator('#pagina-titel').fill('Deelbare versie ' + engine);
      if (!(await second.locator('[data-editor-more]').evaluate((el) => el.open)))
        await second.locator('[data-editor-more] > summary').tap();
      await second.locator('[data-editor-mode]').tap();
      await second
        .locator('#pagina-tekst')
        .fill(
          `[@${manager.naam}](#persoon-${manager.id})\n\n\`\`\`samen:afbeelding\nbijlage: ${draft.bijlagen[0].id}\nbeschrijving: proef\n\`\`\``,
        );
      await go(second, 'voorbeeld').tap();
      const preview = second.locator('.voorbeeld .blok-afbeelding img');
      await preview.scrollIntoViewIfNeeded();
      assert.match(await preview.getAttribute('src'), /^\/c\//);
      await preview.evaluate((img) => img.decode());
      assert.ok(await preview.evaluate((img) => img.naturalWidth > 0));
      await go(second, 'delen').tap();
      const confirm = second.locator('button[name="delen"][value="met"]');
      await confirm.waitFor();
      await second.locator('input[name="bericht_aan"]').check();
      await confirm.tap();
      await second.waitForURL(/\/b\/[a-f0-9]{7}$/);
      assert.equal(await second.locator('.blok-afbeelding img').count(), 1);
      await second.locator('.blok-afbeelding img').scrollIntoViewIfNeeded();
      await second.locator('.blok-afbeelding img').evaluate((img) => img.decode());
      await second.screenshot({ path: `${output}/${engine}-gedeeld.png`, fullPage: true });
      await device.close();
      console.log(engine, 'hervatten, tikbediening, upload en publiceren geslaagd');
    } finally {
      await browser.close();
    }
  }
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
      t.at(new Date(+t.now() + 60_000).toISOString());
      const login = await t.login({
        sub: 'sub-deel-a',
        email: author.email,
        email_verified: true,
        locale,
      });
      const res = await t.asDeelnemerA('POST', '/v1/persoonlijke-concepten', {
        project: 'a',
        soort: 'notitie',
        titel: 'Een lange titel voor een persoonlijk concept',
        tekst: `[@${manager.naam}](#persoon-${manager.id})`,
      });
      const path = `/c/${res.body.id}`;
      for (const width of [320, 160]) {
        const ctx = await context(browser, login.session, {
          viewport: { width, height: 900 },
          javaScriptEnabled: false,
          hasTouch: true,
        });
        const page = await ctx.newPage();
        for (const [name, url] of [
          ['nieuw', '/p/a/nieuw'],
          ['hervat', path],
          ['bevestig', path + '?delen=1'],
        ]) {
          assert.equal((await page.goto(base + url)).status(), 200);
          assert.equal(await page.locator('html').getAttribute('lang'), locale.split('-')[0]);
          await measure(
            page,
            `${locale}-${width}-${name}`,
            'form.formulier-breed .knoppen .knop',
            width,
          );
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
