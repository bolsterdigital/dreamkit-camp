import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// Webproef for the document blocks (SAM-35): the sample note from
// docs/reference/sam-35-proefnotitie.md in the preview and as a page, without JavaScript, at
// 320 CSS px and at 160 px (320 px at 200% zoom). Screenshots go to the folder given as
// argument. Runs in CI (SAM-94).
// Run with Node 22 and Chrome: node scripts/verifieer-documentblokken.mjs [map]
const out = process.argv[2] ?? '.scratch/sam35/ui';
const state = await twoProjects();
const tekst = await readFile(
  new URL('../docs/reference/sam-35-proefnotitie.md', import.meta.url),
  'utf8',
);
const form = {
  soort: 'notitie',
  titel: 'Welke onderwerpen krijgen de meeste spreektijd?',
  tekst,
};
const saved = await state.asDeelnemerA('POST', '/v1/paginas', { ...form, project: 'a' });
assert.equal(saved.status, 201);
const path = '/b/' + saved.body.id;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
await mkdir(out, { recursive: true });

try {
  // At 200% page zoom a 640 CSS px browser viewport at 100% reflows to 320 CSS px.
  // Also exercise 160 effective CSS px (the equivalent of doubling zoom from 320 px).
  for (const width of [320, 160]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      javaScriptEnabled: false,
    });
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== PUBLIC_URL) return route.abort();
      const response = await state.app.request(request.url(), {
        method: request.method(),
        headers: { ...request.headers(), cookie: state.cookies.deelnemerA },
        body: request.postData() ?? undefined,
      });
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });

    assert.equal((await page.goto(PUBLIC_URL + '/p/a/nieuw')).status(), 200);
    await page.locator('#pagina-titel').fill(form.titel);
    await page.locator('#pagina-tekst').fill(tekst);
    await Promise.all([
      page.waitForNavigation(),
      page.getByRole('button', { name: 'Voorbeeld' }).click(),
    ]);
    assert.equal(new URL(page.url()).pathname, '/p/a/voorbeeld');
    assert.equal(await page.locator('.voorbeeld .document-grafiek').count(), 1);
    assert.equal(await page.locator('.voorbeeld .document-details').count(), 1);

    assert.equal((await page.goto(PUBLIC_URL + path)).status(), 200);
    await page.evaluate(() => document.fonts.ready);
    await Promise.all([
      page.waitForNavigation(),
      page
        .getByRole('navigation', { name: 'Inhoudsopgave' })
        .getByText('Meetmethode en maandcijfers')
        .click(),
    ]);
    assert.equal(new URL(page.url()).hash, '#document-tekst-kop-2');
    assert.equal(await page.locator(':target').textContent(), 'Meetmethode en maandcijfers');
    const summary = page.locator('.document-details summary');
    const details = page.locator('.document-details');
    const table = details.locator('.md-tabel');
    assert.equal(await table.isVisible(), false);
    await summary.focus();
    await page.keyboard.press('Enter');
    assert.equal(await table.isVisible(), true);
    await page.keyboard.press('Tab');
    assert.equal(await table.evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press('ArrowRight');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(
      await table.evaluate((el) => el.scrollLeft > 0),
      JSON.stringify(
        await table.evaluate((el) => ({
          left: el.scrollLeft,
          scroll: el.scrollWidth,
          client: el.clientWidth,
        })),
      ),
    );
    await table.evaluate((el) => (el.scrollLeft = 0));
    const metrics = await page.evaluate(() => {
      const table = document.querySelector('.md-tabel');
      const headers = [...table.querySelectorAll('th')];
      const graph = document.querySelector('.document-grafiek');
      const values = [...graph.querySelectorAll('.grafiek-waarde strong')];
      const contained = (container, elements) => {
        const bounds = container.getBoundingClientRect();
        return elements.every((el) => {
          const box = el.getBoundingClientRect();
          return (
            box.left >= bounds.left && box.right <= bounds.right && el.scrollWidth <= el.clientWidth
          );
        });
      };
      return {
        scrollWidth: document.documentElement.scrollWidth,
        scrollable: table.scrollWidth > table.clientWidth,
        headersReadable: headers.every(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.getBoundingClientRect().width <= table.clientWidth,
        ),
        headers: headers.length,
        graphReadable: contained(graph, [...values, graph.querySelector('figcaption')]),
        values: values.map((el) => el.textContent.trim()),
        meters: [...graph.querySelectorAll('meter')].map((el) => [el.value, el.max]),
      };
    });
    assert.equal(metrics.scrollWidth, width);
    assert.ok(
      metrics.scrollable && metrics.headersReadable && metrics.graphReadable,
      JSON.stringify(metrics),
    );
    assert.equal(metrics.headers, 7);
    assert.deepEqual(metrics.values, ['26,5 minuten', '17,25 minuten', '8 minuten', '0 minuten']);
    assert.deepEqual(metrics.meters, [
      [26.5, 26.5],
      [17.25, 26.5],
      [8, 26.5],
      [0, 26.5],
    ]);
    await page
      .locator('.md')
      .first()
      .screenshot({ path: out + '/' + width + '-document.png' });
    await summary.focus();
    await page.keyboard.press('Space');
    assert.equal(await table.isVisible(), false);
    console.log(
      width +
        ' effectieve CSS px: alle waarden en zeven kolomkoppen leesbaar, details en tabel met toetsenbord bereikbaar.',
    );
    await page.close();
  }
} finally {
  await browser.close();
}
