import { bevestigPublicatie } from './lib/pagina-bewaarproef.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { serve } from '@hono/node-server';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const out = '.scratch/sam109';
await mkdir(out, { recursive: true });
const state = await twoProjects();
const { owner, ids, people } = state;
const taskTitle = 'Druk de eerste proef af';
const pageTitle = 'Druk [proef] (plan)';
for (const id of [ids.taakA, ids.taakB])
  assert.equal((await owner('PATCH', `/v1/taken/${id}`, { titel: taskTitle })).status, 200);
for (const id of [ids.gepubliceerdA, ids.paginaB])
  assert.equal((await owner('PATCH', `/v1/paginas/${id}`, { titel: pageTitle })).status, 200);
assert.equal(
  (await owner('PATCH', `/v1/paginas/${ids.conceptA}`, { titel: 'Druk concept' })).status,
  200,
);
assert.equal(
  (
    await owner('POST', '/v1/taken', {
      project: 'a',
      pagina: ids.conceptA,
      titel: 'Druk concepttaak',
    })
  ).status,
  201,
);
assert.equal(
  (await owner('PUT', `/v1/projecten/b/leden/${people.beheerderA.id}`, { rol: 'beheerder' }))
    .status,
  200,
);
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
const text = (page) => page.locator('[data-field="text"]').first();
const raw = (page) => page.locator('#pagina-tekst');
const picker = (page) => page.locator('.pagina-referenties');
const results = (page) => picker(page).getByRole('option');
const source = 'Lees [@Druk \\[proef\\] \\(plan\\)](/b/' + ids.gepubliceerdA + ')\n\n';
const taskBlock = '```samen:taak\n' + ids.taakA + '\n```';
const events = () => state.db.prepare('SELECT count(*) AS n FROM gebeurtenissen').get().n;

async function open(browser, path = newPath, width = 1280, options = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, ...options });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (err) => {
    throw err;
  });
  assert.equal((await page.goto(local + path)).status(), 200);
  if (options.javaScriptEnabled !== false) await page.locator('[data-editor-fields]').waitFor();
  return page;
}

async function typeAtEnd(page, value) {
  await text(page).focus();
  await text(page).press('Control+End');
  await page.keyboard.type(value);
}

async function waitForRows(page, count) {
  await results(page)
    .nth(count - 1)
    .waitFor();
  assert.equal(await results(page).count(), count);
}

async function taskSearch(page) {
  await page.keyboard.type('/taak');
  await page.keyboard.press('Enter');
  const field = picker(page).getByRole('searchbox');
  await field.fill('Druk');
  await waitForRows(page, 1);
  return field;
}

async function flow(browser, name) {
  session = state.cookies.beheerderA;
  const manager = await open(browser);
  await typeAtEnd(manager, '@Druk');
  await waitForRows(manager, 2);
  assert.deepEqual(await results(manager).allTextContents(), [
    taskTitle + 'Taak',
    pageTitle + 'Pagina',
  ]);
  await manager.keyboard.press('Escape');
  assert.equal(await picker(manager).isVisible(), false);
  assert.equal(await raw(manager).inputValue(), '@Druk');
  await text(manager).fill('Een geselecteerde tekst.');
  await text(manager).evaluate((el) => {
    el.focus();
    el.setSelectionRange(4, 17);
    el.dispatchEvent(new Event('select'));
  });
  await manager.locator('[data-editor-insert]').click();
  await manager.locator('[data-editor-menu] [data-kind=taak]').click();
  await picker(manager).getByRole('searchbox').waitFor();
  await manager.keyboard.press('Escape');
  assert.deepEqual(
    await text(manager).evaluate((el) => [el.selectionStart, el.selectionEnd]),
    [4, 17],
  );
  assert.equal(await raw(manager).inputValue(), 'Een geselecteerde tekst.');
  await manager.close();

  session = state.cookies.deelnemerA;
  const page = await open(browser);
  await page.locator('#pagina-titel').fill('Verwijzingen in de tekst');
  await text(page).fill('Mail proef@example.org');
  assert.equal(await picker(page).isVisible(), false);
  await text(page).fill('Lees ');
  const start = events();
  await typeAtEnd(page, '@Druk');
  await waitForRows(page, 2);
  await page.keyboard.press('ArrowUp');
  assert.equal(await results(page).nth(1).getAttribute('aria-selected'), 'true');
  assert.equal(
    await results(page)
      .nth(1)
      .evaluate((el) => getComputedStyle(el).outlineStyle),
    'solid',
  );
  assert.equal(await text(page).evaluate((el) => el === document.activeElement), true);
  await page.screenshot({ path: `${out}/${name}-link-keyboard.png` });
  await page.keyboard.press('Enter');
  await picker(page).waitFor({ state: 'hidden' });
  assert.equal(await raw(page).inputValue(), source.trimEnd());
  assert.equal(await text(page).locator('[data-opmaak="link"]').innerText(), '@' + pageTitle);
  await page.keyboard.press('Enter');
  await taskSearch(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await picker(page).waitFor({ state: 'hidden' });
  assert.equal(await raw(page).inputValue(), source + taskBlock);
  assert.equal(events(), start, 'search and selection cause no events');
  if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
    await page.locator('[data-editor-more] > summary').click();
  await page.locator('[data-editor-undo]').click();
  assert.equal(await raw(page).inputValue(), source + '/taak');
  if (!(await page.locator('[data-editor-more]').evaluate((el) => el.open)))
    await page.locator('[data-editor-more] > summary').click();
  await page.locator('[data-editor-redo]').click();
  assert.equal(await raw(page).inputValue(), source + taskBlock);
  await page.getByRole('button', { name: 'Voorbeeld', exact: true }).click();
  await page.locator('.voorbeeld .blok-taak').waitFor();
  assert.equal(await page.locator('.voorbeeld a[href="/t/' + ids.taakA + '"]').count(), 1);
  const link = page.locator('.voorbeeld a[href="/b/' + ids.gepubliceerdA + '"]');
  assert.equal(await link.textContent(), '@' + pageTitle);
  assert.match(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), /underline/);
  assert.equal(events(), start, 'preview causes no events');
  await page.getByRole('button', { name: 'Delen met project', exact: true }).click();
  await page.locator('button[name=delen][value=zonder]').waitFor();
  await page.getByRole('button', { name: 'Delen zonder bericht', exact: true }).click();
  await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
  const path = new URL(page.url()).pathname;
  const api = '/v1/paginas/' + path.split('/').at(-1);
  assert.equal((await owner('GET', api)).body.tekst, source + taskBlock);
  assert.equal(
    (await owner('GET', `/v1/taken/${ids.taakA}`)).body.toegewezen_aan.id,
    people.deelnemerA.id,
  );
  await page.close();
  const reopened = await open(browser, path + '/bewerken');
  assert.equal(await raw(reopened).inputValue(), source + taskBlock);
  await typeAtEnd(reopened, '');
  await reopened.keyboard.press('Enter');
  await reopened.keyboard.type('Zie @Druk');
  await waitForRows(reopened, 2);
  await results(reopened).first().click();
  await picker(reopened).waitFor({ state: 'hidden' });
  assert.equal(
    await raw(reopened).inputValue(),
    source + taskBlock + '\n\nZie [@' + taskTitle + '](/t/' + ids.taakA + ')',
  );
  const updated = await raw(reopened).inputValue();
  await bevestigPublicatie(reopened, reopened.locator('button[name=werkactie][value=publiceren]'));
  await reopened.waitForURL(/\/b\/[a-f0-9]{7}$/);
  assert.equal((await owner('GET', api)).body.tekst, updated);
  assert.equal((await owner('POST', `/v1/taken/${ids.taakA}/afronden`, {})).status, 200);
  await reopened.reload();
  assert.match(await reopened.locator('.blok-taak').innerText(), /Afgerond/i);
  assert.equal((await owner('GET', api)).body.tekst, updated);
  assert.equal(
    (await owner('POST', `/v1/taken/${ids.taakA}/heropenen`, { tekst: 'Volgende proef' })).status,
    200,
  );
  await reopened.close();

  // A target already shown disappears when the session loses access to this project.
  const guest = (
    await owner('POST', '/v1/personen', {
      naam: 'Proefschrijver',
      email: `schrijver-${name}@example.org`,
    })
  ).body;
  assert.equal((await owner('PUT', `/v1/projecten/a/leden/${guest.id}`, {})).status, 200);
  session = (
    await state.login({
      sub: 'sub-schrijver-' + name,
      email: guest.email,
      email_verified: true,
      locale: 'nl',
    })
  ).session;
  const stale = await open(browser);
  await typeAtEnd(stale, '@Druk');
  await waitForRows(stale, 2);
  assert.equal((await owner('DELETE', `/v1/projecten/a/leden/${guest.id}`)).status, 204);
  await results(stale).first().click();
  await picker(stale).getByRole('status').filter({ hasText: 'Zoeken lukt nu niet.' }).waitFor();
  assert.equal(await raw(stale).inputValue(), '@Druk');
  await stale.close();
  session = state.cookies.deelnemerA;

  const plain = await open(browser, newPath, 320, { javaScriptEnabled: false });
  assert.equal(await raw(plain).isVisible(), true);
  await plain.locator('#pagina-titel').fill('Zonder script');
  await raw(plain).fill(source + taskBlock);
  await plain.getByRole('button', { name: 'Voorbeeld', exact: true }).click();
  await plain.locator('.voorbeeld .blok-taak').waitFor();
  await plain.close();
  console.log(
    `${name}: project scope, drafts, email, keyboard and pointer, source, stale results, preview and reopen OK`,
  );
}

async function checkLayout(page, width, locale, name) {
  await page.evaluate(() => document.fonts.ready);
  const metrics = await page.evaluate(() => {
    const failures = [];
    for (const button of document.querySelectorAll('.pagina-referenties button')) {
      const box = button.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth + 0.5)
        failures.push('tap: ' + button.textContent);
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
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
  for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const login = await state.login({
      sub: 'sub-deel-a',
      email: people.deelnemerA.email,
      email_verified: true,
      locale,
    });
    session = login.session;
    for (const width of [320, 160]) {
      const page = await open(browser, newPath, width, { hasTouch: true, isMobile: true });
      await typeAtEnd(page, '@Druk');
      await waitForRows(page, 2);
      await checkLayout(page, width, locale, name);
      await picker(page).screenshot({ path: `${out}/${name}-${locale}-${width}-links.png` });
      await results(page).first().tap();
      await picker(page).waitFor({ state: 'hidden' });
      assert.match(await raw(page).inputValue(), new RegExp('/t/' + ids.taakA));
      await text(page).fill('');
      const search = await taskSearch(page);
      await checkLayout(page, width, locale, name);
      assert.ok((await search.boundingBox()).height >= 44);
      await picker(page).screenshot({ path: `${out}/${name}-${locale}-${width}-task.png` });
      await results(page).first().tap();
      await picker(page).waitFor({ state: 'hidden' });
      assert.equal(await raw(page).inputValue(), taskBlock);
      await page.close();
    }
  }
  console.log(`${name}: touch and full labels in all four languages at 320 and 160 CSS px OK`);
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
      for (const [person, sub] of [
        [people.beheerderA, 'sub-beheer-a'],
        [people.deelnemerA, 'sub-deel-a'],
      ]) {
        state.at(new Date(+state.now() + 60_000).toISOString());
        await state.login({ sub, email: person.email, email_verified: true, locale: 'nl' });
      }
      await flow(browser, name);
      await gate(browser, name);
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
