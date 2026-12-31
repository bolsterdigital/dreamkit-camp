import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const state = await twoProjects();
const path = '/meldingen';
const browser = await chromium.launch({ channel: 'chrome' });
const scratch = process.argv[2] ?? '.scratch/sam72';
await mkdir(scratch, { recursive: true });

// A private loopback server lets Chrome follow redirects and submit real forms. The
// in-memory fixture expects PUBLIC_URL as its origin and receives the synthetic login.
let cookie;
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
    headers.set('cookie', cookie);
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
async function openPage(session, width, javaScriptEnabled) {
  cookie = session;
  const page = await browser.newPage({ viewport: { width, height: 900 }, javaScriptEnabled });
  await page.goto(local + path);
  return page;
}

async function checkButtons(buttons, context) {
  for (const button of await buttons.all()) {
    const label = await button.innerText();
    const fits = await button.evaluate((button) => {
      const box = button.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth) return false;
      const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node = text.nextNode(); node; node = text.nextNode()) {
        if (node.parentElement.closest('.sr-inbox,.sr-only')) continue;
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const rects = [...range.getClientRects()];
          if (
            rects.length !== 1 ||
            rects.some(
              (r) =>
                r.left < box.left ||
                r.right > box.right ||
                r.top < box.top ||
                r.bottom > box.bottom,
            )
          )
            return false;
        }
      }
      return document.documentElement.scrollWidth === innerWidth;
    });
    assert.ok(fits, context + ' ' + label);
  }
}

const title = 'Voorbereiding van de volgende bijeenkomst met het onderzoeksteam';
const task = '/v1/taken/' + state.ids.taakA;
await state.owner('PATCH', task, { titel: title });
await state.asBeheerderA('POST', task + '/reacties', {
  tekst: '**@Deelnemer A** Kun je het voorstel morgen lezen?',
});
state.at(new Date(+state.now() + 3 * 60 * 60 * 1000).toISOString());

async function checkRows(scope) {
  const row = scope.locator('a.inbox-rij').first();
  assert.equal(await row.locator('.inbox-titel').innerText(), title);
  assert.equal(await row.locator('.inbox-persoon').innerText(), '@Beheerder A');
  assert.equal(
    await row.locator('.inbox-fragment').innerText(),
    '@Deelnemer A Kun je het voorstel morgen lezen?',
  );
  assert.equal((await row.locator('time').getAttribute('datetime')) !== null, true);
  assert.match(
    await row.locator('time [aria-hidden]').innerText(),
    /^(vandaag|today|heute|oggi)\s\d\d:\d\d$/,
  );
  assert.ok(await row.locator('.inbox-stip').isVisible());
  const fits = await row.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const title = el.querySelector('.inbox-titel');
    const time = el.querySelector('time');
    const titleBox = title.getBoundingClientRect();
    const timeBox = time.getBoundingClientRect();
    return (
      box.width >= 44 &&
      box.height >= 44 &&
      box.left >= 0 &&
      box.right <= innerWidth &&
      el.scrollWidth <= el.clientWidth &&
      getComputedStyle(title).textAlign === 'start' &&
      (titleBox.right <= timeBox.left || titleBox.top >= timeBox.bottom)
    );
  });
  assert.ok(fits);
}

try {
  const who = state.people.deelnemerA.id;
  const narrow = await openPage(state.cookies.deelnemerA, 320, true);
  await checkRows(narrow);
  assert.equal(await narrow.locator('.inbox-zonder-js button:visible').count(), 0);
  await narrow.screenshot({ path: `${scratch}/smal-nl-320.png`, fullPage: true });
  await narrow.close();
  for (const lang of ['nl', 'en', 'it', 'de']) {
    state.db
      .prepare('UPDATE personen SET profieltaal=?,profieltaal_subject=subject WHERE id=?')
      .run(lang, who);
    for (const width of [320, 160]) {
      const page = await openPage(state.cookies.deelnemerA, width, false);
      await page.evaluate(() => document.fonts.ready);
      await checkButtons(
        page.locator('.knop:visible, .inbox-zonder-js button:visible'),
        lang + ' ' + width,
      );
      await checkRows(page);
      if (lang === 'de')
        await page.screenshot({ path: `${scratch}/smal-de-${width}.png`, fullPage: true });
      await page.close();
    }
  }
  const desktop = await openPage(state.cookies.deelnemerA, 1250, true);
  await desktop.goto(local + '/');
  const opener = desktop.locator('#meldingen-link');
  await opener.focus();
  await desktop.keyboard.press('Enter');
  const panel = desktop.locator('#meldingen-paneel');
  await panel.locator('.inbox-item').first().waitFor();
  await checkRows(panel);
  await checkButtons(panel.locator('.knop:visible'), 'paneel de 1250');
  assert.ok(
    await panel
      .locator('button')
      .first()
      .evaluate((el) => el === document.activeElement && el.matches(':focus-visible')),
  );
  await desktop.keyboard.press('Tab');
  assert.ok(
    await panel
      .locator('a.inbox-rij')
      .first()
      .evaluate((el) => el === document.activeElement && el.matches(':focus-visible')),
  );
  await desktop.screenshot({ path: scratch + '/paneel-de.png' });
  await desktop.keyboard.press('Escape');
  assert.ok(await panel.isHidden());
  assert.ok(await opener.evaluate((el) => el === document.activeElement));
  await desktop.keyboard.press('Enter');
  const row = panel.locator('a.inbox-rij').first();
  await row.focus();
  await desktop.keyboard.press('Enter');
  await desktop.waitForURL(/\/t\/[^/]+#reactie-/);
  assert.equal((await state.asDeelnemerA('GET', '/v1/mijn-meldingen')).body.items[0].gelezen, 1);
  await desktop.goto(local + '/');
  await opener.click();
  const mark = panel.getByRole('button', { name: 'Alle als gelesen markieren' });
  await mark.click();
  await desktop.locator('#meldingen-link .inbox-badge').waitFor({ state: 'hidden' });
  assert.ok(await panel.isVisible());
  await desktop.keyboard.press('Escape');
  await state.asBeheerderA('POST', '/v1/taken/' + state.ids.taakA + '/reacties', {
    tekst: 'Een reactie',
  });
  await desktop.evaluate(() => window.dispatchEvent(new Event('focus')));
  await desktop.locator('#meldingen-link .inbox-badge').waitFor();
  await desktop.route('**/meldingen/paneel', (route) => route.abort());
  await opener.click();
  await panel.getByText('Mitteilungen konnten nicht geladen werden.').waitFor();
  await desktop.close();
  const mobile = await openPage(state.cookies.deelnemerA, 320, false);
  await Promise.all([mobile.waitForNavigation(), mobile.locator('a.inbox-rij').first().click()]);
  assert.ok(mobile.url().includes('/t/' + state.ids.taakA + '#reactie-'));
  assert.equal((await state.asDeelnemerA('GET', '/v1/mijn-meldingen')).body.items[0].gelezen, 0);
  await mobile.goto(local + path);
  await Promise.all([
    mobile.waitForNavigation(),
    mobile.locator('.inbox-item .inbox-zonder-js button').first().click(),
  ]);
  assert.ok(mobile.url().includes('/t/' + state.ids.taakA + '#reactie-'));
  assert.equal((await state.asDeelnemerA('GET', '/v1/mijn-meldingen')).body.items[0].gelezen, 1);
  await state.asBeheerderA('POST', '/v1/taken/' + state.ids.taakA + '/reacties', {
    tekst: 'Nog een reactie',
  });
  await mobile.goto(local + path);
  await mobile.getByRole('button', { name: 'Alle als gelesen markieren' }).click();
  await mobile.getByText('Du hast alle Mitteilungen gelesen.').waitFor();
  const anchor = new URL(mobile.url());
  await state.asDeelnemerA('POST', '/v1/taken/' + state.ids.taakA + '/reacties', {
    tekst: 'Eigen reactie',
  });
  const comments = (await state.asDeelnemerA('GET', '/v1/taken/' + state.ids.taakA)).body.reacties;
  const commentId = comments.at(-1).id;
  anchor.pathname = '/t/' + state.ids.taakA;
  anchor.hash = 'reactie-' + commentId;
  await mobile.goto(anchor.href);
  const target = mobile.locator('li:target');
  assert.equal(await target.getAttribute('id'), 'reactie-' + commentId);
  await target.locator('summary').click();
  const field = target.locator('textarea');
  assert.ok(await field.evaluate((el) => el.labels.length === 1 && el.labels[0].control === el));
  await field.fill('   ');
  await Promise.all([mobile.waitForNavigation(), target.locator('button').first().click()]);
  const invalid = mobile.locator('textarea[aria-invalid="true"]');
  assert.ok(
    await invalid.evaluate(
      (el) =>
        el.labels[0].control === el &&
        document.getElementById(el.getAttribute('aria-describedby'))?.getAttribute('role') ===
          'alert',
    ),
  );
  console.log(
    'Vier talen, 320 en 160 effectieve CSS px, paneel, toetsenbord, focus, laadfout, leesrijen en bulk zonder JavaScript geslaagd.',
  );
} finally {
  await browser.close();
  server.close();
}
