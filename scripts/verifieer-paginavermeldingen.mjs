import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { serve } from '@hono/node-server';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const output = '.scratch/sam110';
await mkdir(output, { recursive: true });
const state = await twoProjects();
const { owner, people, ids } = state;
const extra = (
  await owner('POST', '/v1/personen', { naam: 'Deelnemer A', email: 'zelfde@example.org' })
).body;
assert.equal((await owner('PUT', `/v1/projecten/a/leden/${extra.id}`, {})).status, 200);
const marker = (p) => `[@${p.naam}](#persoon-${p.id})`;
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
const newPath = '/p/a/nieuw';
const raw = (page) => page.locator('#pagina-tekst');
const text = (page) => page.locator('[data-field="text"]').first();
const picker = (page) => page.locator('.pagina-referenties');
const results = (page) => picker(page).getByRole('option');
const confirm = (page) => page.locator('button[name="delen"]');
const recipients = (page) => page.locator('input[name="bericht_aan"]');
const events = () =>
  state.db
    .prepare(
      "SELECT persoon_id,pagina_id FROM gebeurtenissen WHERE soort='pagina.vermelding' ORDER BY id",
    )
    .all()
    .map((row) => ({ ...row }));

async function open(browser, path = newPath, width = 1280, opts = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, ...opts });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (err) => {
    throw err;
  });
  assert.equal((await page.goto(local + path)).status(), 200);
  return page;
}
async function query(page, name) {
  await text(page).focus();
  await text(page).press('End');
  await page.keyboard.type('@' + name);
  await results(page).nth(1).waitFor();
  assert.equal(await results(page).count(), 3);
}
async function chooseKeyboard(page, person) {
  await query(page, 'Deelnemer');
  await page.keyboard.press('ArrowDown');
  const first = results(page).first();
  assert.equal(await first.getAttribute('aria-selected'), 'true');
  assert.equal(await first.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
  assert.match(await picker(page).getByRole('status').textContent(), /Deelnemer A · /);
  if (person === extra) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await picker(page).waitFor({ state: 'hidden' });
  assert.ok((await raw(page).inputValue()).endsWith(marker(person)));
}
async function shareAsManager(page) {
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().includes('/p/a/nieuw'),
  );
  await page.locator('button[name=werkactie][value=publiceren]').click();
  assert.equal((await response).status(), 200);
  await confirm(page).first().waitFor();
}

async function shareAsParticipant(page, path = newPath) {
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === path,
  );
  await page.getByRole('button', { name: 'Delen met project', exact: true }).click();
  assert.equal((await response).status(), path === newPath ? 303 : 200);
  if (path === newPath) await page.waitForURL(/\/c\/[a-f0-9]{7}\?delen=1$/);
  await confirm(page).first().waitFor();
}

async function flow(browser, name) {
  state.at(new Date(+state.now() + 60_000).toISOString());
  session = (
    await state.login({
      sub: 'sub-beheer-a',
      email: people.beheerderA.email,
      email_verified: true,
      locale: 'nl',
    })
  ).session;
  const originalCount = events().length;
  const page = await open(browser);
  await page.locator('#pagina-titel').fill('Personen in de tekst ' + name);
  await chooseKeyboard(page, people.deelnemerA);
  await page.keyboard.type(' en ');
  await chooseKeyboard(page, extra);
  await page.keyboard.type(' en ');
  await chooseKeyboard(page, people.deelnemerA);
  const source = await raw(page).inputValue();
  await page.getByRole('button', { name: 'Voorbeeld', exact: true }).click();
  await page.locator('.voorbeeld').waitFor();
  assert.equal(
    await page.locator('.voorbeeld strong').filter({ hasText: '@Deelnemer A' }).count(),
    3,
  );
  assert.equal(await raw(page).inputValue(), source);
  assert.equal(events().length, originalCount);
  await shareAsManager(page);
  assert.equal(await recipients(page).count(), 2);
  assert.deepEqual(await recipients(page).evaluateAll((els) => els.map((el) => el.checked)), [
    false,
    false,
  ]);
  const title = await page.locator('main h2').first().textContent();
  await page.locator('button[name=delen][value=annuleren]').click();
  await raw(page).waitFor({ state: 'attached' });
  assert.equal(await raw(page).inputValue(), source);
  assert.equal(await page.locator('#pagina-titel').inputValue(), title);
  assert.equal(events().length, originalCount);
  await page.locator('button[name=werkactie][value=concept]').click();
  await page.locator('button[name=delen][value=zonder]').click();
  await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
  const path = new URL(page.url()).pathname;
  const id = path.slice(3);
  assert.equal((await owner('GET', '/v1/paginas/' + id)).body.status, 'concept');
  assert.equal(events().length, originalCount);
  await page.goto(local + path + '/bewerken');
  assert.equal(await raw(page).inputValue(), source);
  await page.locator('button[name=werkactie][value=publiceren]').click();
  await recipients(page).first().waitFor();
  await recipients(page).first().check();
  assert.equal(await recipients(page).first().inputValue(), String(people.deelnemerA.id));
  const post = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === path + '/bewerken',
  );
  await page.locator('button[name=delen][value=met]').click();
  assert.equal((await post).status(), 303);
  await page.waitForURL(local + path);
  assert.deepEqual(events().slice(originalCount), [
    { persoon_id: people.deelnemerA.id, pagina_id: id },
  ]);
  await page.goto(local + path + '/bewerken');
  await page.locator('button[name=werkactie][value=bewaren]').click();
  await page.waitForFunction(
    () => document.querySelector('[data-bewaarstatus]')?.textContent.trim() === 'Bewaard',
  );
  assert.equal(events().length, originalCount + 1);
  await page.close();

  // Direct publication through the ordinary participant form, with no script required to confirm.
  session = state.cookies.deelnemerA;
  const plain = await open(browser, newPath, 320, { javaScriptEnabled: false });
  await plain.locator('#pagina-titel').fill('Zonder bericht ' + name);
  await raw(plain).fill(marker(people.beheerderA));
  await shareAsParticipant(plain);
  assert.equal(await recipients(plain).count(), 1);
  assert.equal(await recipients(plain).first().inputValue(), String(people.beheerderA.id));
  assert.equal(await recipients(plain).first().isChecked(), false);
  assert.equal(events().length, originalCount + 1);
  await recipients(plain).first().check();
  await plain.locator('button[name=delen][value=zonder]').click();
  await plain.waitForURL(/\/b\/[a-f0-9]{7}$/);
  const plainPage = await owner('GET', '/v1/paginas/' + new URL(plain.url()).pathname.slice(3));
  assert.equal(plainPage.body.tekst, marker(people.beheerderA));
  assert.equal(plainPage.body.status, 'gepubliceerd');
  assert.equal(events().length, originalCount + 1);
  await plain.close();
  const direct = await open(browser, newPath, 320, { javaScriptEnabled: false });
  await direct.locator('#pagina-titel').fill('Direct delen ' + name);
  await raw(direct).fill(marker(people.beheerderA));
  await shareAsParticipant(direct);
  assert.equal(await recipients(direct).count(), 1);
  assert.equal(await recipients(direct).first().inputValue(), String(people.beheerderA.id));
  assert.equal(await recipients(direct).first().isChecked(), false);
  assert.equal(events().length, originalCount + 1);
  await recipients(direct).first().check();
  const confirmationPath = await direct.locator('form.formulier-breed').getAttribute('action');
  assert.match(confirmationPath, /^\/c\/[a-f0-9]{7}\/delen$/);
  const payload = await direct
    .locator('form.formulier-breed')
    .evaluate((form) => Object.fromEntries(new FormData(form)));
  await direct.locator('button[name=delen][value=met]').click();
  await direct.waitForURL(/\/b\/[a-f0-9]{7}$/);
  const directPage = await owner('GET', '/v1/paginas/' + new URL(direct.url()).pathname.slice(3));
  assert.equal(directPage.body.tekst, marker(people.beheerderA));
  assert.equal(directPage.body.status, 'gepubliceerd');
  assert.deepEqual(events().slice(originalCount + 1), [
    { persoon_id: people.beheerderA.id, pagina_id: new URL(direct.url()).pathname.slice(3) },
  ]);
  const repeated = await direct.request.post(local + confirmationPath, {
    headers: { origin: local },
    form: { ...payload, delen: 'met' },
    maxRedirects: 0,
  });
  assert.equal(repeated.status(), 303);
  assert.equal(repeated.headers().location, new URL(direct.url()).pathname);
  assert.equal(events().length, originalCount + 2);
  await direct.close();

  const departed = await open(browser, newPath, 320, { javaScriptEnabled: false });
  await departed.locator('#pagina-titel').fill('Vertrokken lid ' + name);
  await raw(departed).fill(marker(extra));
  await shareAsParticipant(departed);
  const draftPath = new URL(departed.url()).pathname;
  await recipients(departed).first().check();
  assert.equal((await owner('DELETE', `/v1/projecten/a/leden/${extra.id}`)).status, 204);
  const refused = departed.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith(draftPath + '/delen'),
  );
  await departed.locator('button[name=delen][value=met]').click();
  assert.equal((await refused).status(), 422);
  assert.equal(await raw(departed).inputValue(), marker(extra));
  assert.equal(events().length, originalCount + 2);
  await shareAsParticipant(departed, draftPath);
  assert.equal(await recipients(departed).count(), 0);
  await departed.locator('button[name=delen][value=zonder]').click();
  await departed.waitForURL(/\/b\/[a-f0-9]{7}$/);
  assert.equal(events().length, originalCount + 2);
  assert.equal((await owner('PUT', `/v1/projecten/a/leden/${extra.id}`, {})).status, 200);
  await departed.close();
  console.log(
    `${name}: picker, distinct identities, preview, cancel, save draft, publish, no-JS direct sharing, repeated confirmation and departed member OK`,
  );
}

async function checkLayout(page, width, locale, selector) {
  await page.evaluate(() => document.fonts.ready);
  const metrics = await page.locator(selector).evaluateAll((elements) => {
    const failures = [];
    for (const element of elements) {
      const box = element.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth + 0.5)
        failures.push('tap: ' + element.textContent);
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const boxes = [...range.getClientRects()];
          if (
            boxes.length !== 1 ||
            boxes.some(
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
    return {
      width: document.documentElement.scrollWidth,
      viewport: innerWidth,
      lang: document.documentElement.lang,
      failures,
    };
  });
  assert.deepEqual(
    metrics,
    { width, viewport: width, lang: locale.split('-')[0], failures: [] },
    `${locale} ${width} ${selector}`,
  );
}

async function gate(browser, name) {
  for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    session = (
      await state.login({
        sub: 'sub-beheer-a',
        email: people.beheerderA.email,
        email_verified: true,
        locale,
      })
    ).session;
    for (const width of [320, 160]) {
      const page = await open(browser, newPath, width, { hasTouch: true, isMobile: true });
      await page.locator('#pagina-titel').fill('Proef');
      await query(page, 'Deelnemer');
      await checkLayout(page, width, locale, '.pagina-referenties button');
      await picker(page).screenshot({ path: `${output}/${name}-${locale}-${width}-personen.png` });
      await results(page).first().tap();
      await picker(page).waitFor({ state: 'hidden' });
      await shareAsManager(page);
      await checkLayout(
        page,
        width,
        locale,
        '.formulier-breed .knoppen button, .formulier-breed .keuze label',
      );
      await recipients(page).first().focus();
      assert.equal(
        await recipients(page)
          .first()
          .evaluate((el) => el.matches(':focus-visible')),
        true,
      );
      await page.screenshot({
        path: `${output}/${name}-${locale}-${width}-delen.png`,
        fullPage: true,
      });
      await recipients(page).first().tap();
      assert.equal(await recipients(page).first().isChecked(), true);
      await page.locator('button[name=delen][value=annuleren]').tap();
      await raw(page).waitFor({ state: 'attached' });
      assert.match(await raw(page).inputValue(), /#persoon-/);
      await page.close();
    }
  }
  console.log(
    `${name}: all four languages, touch, focus, complete labels at 320 and 160 CSS px OK`,
  );
}
try {
  for (const [name, launch] of [
    ['chrome', () => chromium.launch({ channel: 'chrome' })],
    ...(process.argv.includes('--chrome') ? [] : [['webkit', () => webkit.launch()]]),
  ]) {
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
