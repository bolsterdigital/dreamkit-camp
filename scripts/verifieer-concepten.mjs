import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// UI-gate for SAM-53: the concept actions (Plaatsen, Opslaan als concept, Verwijderen) on a
// task and a page, as the eigenaar sees them, at 320 CSS px and at 160 px (320 px at 200%
// zoom), in all four languages. Every button whole, no word broken or clipped, no horizontal
// overflow, tap targets of 44 × 44 px. Screenshots go to the folder given as argument. Runs in
// CI (SAM-94).
// Run with Node 22 and Chrome: node scripts/verifieer-concepten.mjs [map]
const out = process.argv[2] ?? '.scratch/sam53/ui';
const state = await twoProjects();
const { taakA, gepubliceerdA } = state.ids;
const jaap = (
  await state.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' })
).body;
// The flag goes to a person who has logged in with Dreamkit ID once.
await state.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true });
assert.equal(
  (await state.owner('PATCH', '/v1/personen/' + jaap.id, { eigenaar: true })).status,
  200,
);
const agent = { 'x-samen-agent': 'claude' };
const lang =
  'Dank voor de vraag. We komen hier vrijdag op terug, met de bronnen erbij en een voorstel voor de volgende stap.';
for (const path of [
  '/v1/taken/' + taakA + '/reacties',
  '/v1/paginas/' + gepubliceerdA + '/reacties',
])
  assert.equal(
    (await state.owner('POST', path, { tekst: lang, concept: true }, agent)).status,
    201,
  );
const proef = [
  ['taak', '/t/' + taakA],
  ['pagina', '/b/' + gepubliceerdA],
];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
await mkdir(out, { recursive: true });
try {
  for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session } = await state.login({
      sub: 'sub-jaap',
      email: 'jaap@example.org',
      email_verified: true,
      locale,
    });
    assert.ok(session);
    for (const width of [320, 160]) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        javaScriptEnabled: false,
      });
      await page.route('**/*', async (route) => {
        if (new URL(route.request().url()).origin !== PUBLIC_URL) return route.abort();
        const response = await state.app.request(route.request().url(), {
          headers: { cookie: session },
        });
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
      for (const [name, path] of proef) {
        const response = await page.goto(PUBLIC_URL + path);
        assert.equal(response.status(), 200, path);
        await page.evaluate(() => document.fonts.ready);
        const metrics = await page.evaluate(() => {
          const failures = [];
          let actions = 0;
          for (const action of document.querySelectorAll('.concepten .knop')) {
            const bounds = action.getBoundingClientRect();
            actions++;
            if (
              bounds.width < 44 ||
              bounds.height < 44 ||
              bounds.left < 0 ||
              bounds.right > innerWidth
            )
              failures.push({ label: action.textContent.trim(), bounds: bounds.toJSON() });
            const text = document.createTreeWalker(action, NodeFilter.SHOW_TEXT);
            for (let node = text.nextNode(); node; node = text.nextNode()) {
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
          }
          return {
            lang: document.documentElement.lang,
            scroll: document.documentElement.scrollWidth,
            actions,
            failures,
          };
        });
        const label = `${locale} ${width}px ${name}`;
        assert.equal(metrics.lang, locale.split('-')[0], label);
        assert.equal(metrics.actions, 3, label);
        assert.deepEqual(metrics.failures, [], label);
        assert.equal(metrics.scroll, width, label);
        console.log(label, metrics.actions, 'acties passen');
        if (name === 'taak' && ['nl', 'de-CH'].includes(locale))
          await page
            .locator('.concepten')
            .screenshot({ path: `${out}/${locale}-${width}-${name}.png` });
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
}
