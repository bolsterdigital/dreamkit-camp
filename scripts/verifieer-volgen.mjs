import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// Webproef for SAM-60: following a task or not, in Chrome. A colleague mentioned under a task
// sees one line and one button on the task page, at 375 px (phone), 1280 px (desktop), 320 px
// and 160 px (320 px at 200% zoom), in all four languages: the button is whole, at least
// 44 × 44 px, inside the screen with no word broken, and the page has no horizontal overflow.
// "Niet meer volgen" posts a plain form (also without JavaScript), comes back at #volgen and
// then offers "Volgen"; the API agrees. The assignee gets no button. Screenshots go to the
// folder given as argument. Runs in CI (SAM-94).
// Run with Node 22 and Chrome: node scripts/verifieer-volgen.mjs [map]
const out = process.argv[2] ?? '.scratch/sam60';
await mkdir(out, { recursive: true });

const state = await twoProjects();
const { taakA } = state.ids;
const path = '/t/' + taakA;
const collega = (
  await state.owner('POST', '/v1/personen', { naam: 'Collega A', email: 'collega@example.org' })
).body;
await state.owner('PUT', '/v1/projecten/a/leden/' + collega.id, { rol: 'deelnemer' });
await state.asDeelnemerA('POST', '/v1/taken/' + taakA + '/reacties', {
  tekst: '@Collega A kijk je mee?',
  vermeldingen: [collega.id],
});

const browser = await chromium.launch({ channel: 'chrome', headless: true });

// The in-memory app behind a loopback server, with this run's session and the public origin,
// so forms post and redirect as they do on camp.dreamkit.eu.
let browserSession;
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
    headers.set('cookie', browserSession);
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

async function open(session, width, javaScriptEnabled = true) {
  browserSession = session;
  const page = await browser.newPage({ viewport: { width, height: 900 }, javaScriptEnabled });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  const response = await page.goto(local + path);
  assert.equal(response.status(), 200);
  await page.evaluate(() => document.fonts.ready);
  return { page, errors };
}

/** The button whole and in the screen, at least 44 × 44, no word broken; the line too. */
const fits = (page) =>
  page.evaluate(() => {
    const form = document.querySelector('form.volgen');
    const button = form.querySelector('.knop');
    const line = form.querySelector('p').getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const failures = [];
    if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth)
      failures.push({ label: button.textContent.trim(), box: box.toJSON() });
    if (line.left < 0 || line.right > innerWidth) failures.push({ line: line.toJSON() });
    const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (let node = text.nextNode(); node; node = text.nextNode())
      for (const word of node.textContent.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const rects = [...range.getClientRects()];
        if (
          rects.length !== 1 ||
          rects.some(
            (r) =>
              r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom,
          )
        )
          failures.push({ label: button.textContent.trim(), word: word[0] });
      }
    return { failures, scroll: document.documentElement.scrollWidth };
  });

const stand = async () => {
  const { session } = await state.login({
    sub: 'sub-collega',
    email: 'collega@example.org',
    email_verified: true,
  });
  return (await state.as({ cookie: session })('GET', '/v1/taken/' + taakA)).body.volgen;
};

// The second time the address already ends in #volgen, so wait for the page itself.
async function volg(page, knop) {
  await Promise.all([page.waitForNavigation(), knop.click()]);
  assert.ok(page.url().endsWith(path + '#volgen'));
}

const knoppen = {
  nl: ['Niet meer volgen', 'Volgen'],
  'en-GB': ['Unfollow', 'Follow'],
  'de-CH': ['Nicht mehr folgen', 'Folgen'],
  it: ['Non seguire più', 'Segui'],
};

try {
  for (const [locale, [uit, aan]] of Object.entries(knoppen)) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session } = await state.login({
      sub: 'sub-collega',
      email: 'collega@example.org',
      email_verified: true,
      locale,
    });
    assert.ok(session);
    for (const width of [375, 1280, 320, 160]) {
      const label = `${locale} ${width}px`;
      // The first round in each language posts without JavaScript: the form needs none.
      const { page, errors } = await open(session, width, width !== 375);
      const knop = page.locator('form.volgen .knop');
      assert.equal((await knop.innerText()).trim(), uit, label);
      let metrics = await fits(page);
      assert.deepEqual(metrics.failures, [], label);
      assert.equal(metrics.scroll, width, label);
      if (locale === 'nl' || width === 160)
        await page
          .locator('form.volgen')
          .screenshot({ path: `${out}/${locale}-${width}-volgt.png` });
      if (locale === 'nl' && width === 375)
        await page.screenshot({ path: `${out}/nl-375-pagina.png`, fullPage: true });

      await volg(page, knop);
      assert.equal((await knop.innerText()).trim(), aan, label);
      assert.equal((await stand()).volgt, false, label);
      metrics = await fits(page);
      assert.deepEqual(metrics.failures, [], label);
      assert.equal(metrics.scroll, width, label);
      if (locale === 'nl' || width === 160)
        await page
          .locator('form.volgen')
          .screenshot({ path: `${out}/${locale}-${width}-volgt-niet.png` });

      await volg(page, knop);
      assert.equal((await knop.innerText()).trim(), uit, label);
      assert.equal((await stand()).volgt, true, label);
      assert.deepEqual(errors, [], label);
      console.log(label, 'knop past, uit en weer aan', width === 375 ? '(zonder script)' : '');
      await page.close();
    }
  }

  // The assignee always follows: no button.
  const { page } = await open(state.cookies.deelnemerA, 375);
  assert.equal(await page.locator('form.volgen').count(), 0);
  await page.screenshot({ path: `${out}/nl-375-toegewezene.png` });
  console.log('nl 375px toegewezene: geen knop');
  await page.close();
} finally {
  server.close();
  await browser.close();
}
