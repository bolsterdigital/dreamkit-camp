import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// Browser gate with native GET navigation and JavaScript disabled. 160 effective CSS px
// corresponds to a 320 px viewport at 200% zoom. Pass a directory to keep screenshots.
const destination = process.argv[2] ?? '.scratch/startpagina';
await mkdir(destination, { recursive: true });
const t = await twoProjects();
const manager = t.people.beheerderA;
await t.owner('PATCH', '/v1/personen/' + manager.id, { eigenaar: true });
await t.owner('PATCH', '/v1/projecten/a', { naam: 'Werkplaats' });
await t.owner('PATCH', '/v1/projecten/b', { naam: 'Onderzoeksagenda' });
await t.owner('PATCH', '/v1/paginas/' + t.ids.gepubliceerdA, { titel: 'Opzet voor de werksessie' });
await t.owner('PATCH', '/v1/paginas/' + t.ids.paginaB, {
  titel: 'Verslag van de eerste bijeenkomst',
});
t.at('2026-12-03T09:05:00Z');
const comment = await t.asDeelnemerA('POST', '/v1/paginas/' + t.ids.gepubliceerdA + '/reacties', {
  tekst: 'Kun je de laatste versie bekijken?',
});
assert.equal(comment.status, 201);
// A real sentence wraps at narrow widths and keeps the full task name accessible.
await t.owner('PATCH', '/v1/taken/' + t.ids.taakA, {
  titel: 'Bespreek de open vragen voor de volgende werksessie',
});

async function checkRow(link, label) {
  await link.scrollIntoViewIfNeeded();
  await link.focus();
  const metrics = await link.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const item = el.closest('li').getBoundingClientRect();
    const nearEdge = document.elementFromPoint(box.right - 5, box.top + box.height / 2);
    return {
      reachable: document.activeElement === el,
      visibleFocus: style.outlineStyle !== 'none',
      fits: box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1,
      tapArea:
        box.width >= Math.max(44, item.width * 0.9) && box.height >= 44 && el.contains(nearEdge),
      decoration: style.textDecorationLine,
    };
  });
  assert.deepEqual(
    metrics,
    {
      reachable: true,
      visibleFocus: true,
      fits: true,
      tapArea: true,
      decoration: 'none',
    },
    label,
  );
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const locale of ['nl', 'de-CH', 'en-GB', 'it']) {
    t.at(new Date(+t.now() + 60_000).toISOString());
    const { session } = await t.login({
      sub: 'sub-beheer-a',
      email: manager.email,
      email_verified: true,
      locale,
    });
    assert.ok(session);
    for (const width of [1280, 320, 160]) {
      const label = locale + ' ' + width + 'px';
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        javaScriptEnabled: false,
      });
      await page.route('**/*', async (route) => {
        if (new URL(route.request().url()).origin !== PUBLIC_URL) return route.abort();
        const response = await t.app.request(route.request().url(), {
          headers: { cookie: session },
        });
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        });
      });
      await page.goto(PUBLIC_URL + '/');
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('lang'), locale.split('-')[0]);
      await checkRow(page.locator('.activiteiten li a').first(), label + ' activiteit');
      const form = page.locator('.projectfilter');
      const select = form.locator('select[name="project"]');
      const button = form.getByRole('button');
      const fits = await form.evaluate((el) => {
        const failures = [];
        for (const control of el.querySelectorAll('button, select')) {
          const box = control.getBoundingClientRect();
          if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth)
            failures.push(control.tagName);
          if (control.tagName === 'BUTTON') {
            const range = document.createRange();
            range.selectNodeContents(control);
            if (
              [...range.getClientRects()].some(
                (r) =>
                  r.left < box.left ||
                  r.right > box.right ||
                  r.top < box.top ||
                  r.bottom > box.bottom,
              )
            )
              failures.push(control.textContent);
          }
        }
        return { failures, width: document.documentElement.scrollWidth };
      });
      assert.deepEqual(fits, { failures: [], width }, label);
      if (locale === 'nl' && width === 1280)
        await page.screenshot({ path: destination + '/overzicht.png', fullPage: true });
      if (width <= 320) {
        // The work comes first, so a phone needs no jump past the activity (SAM-141).
        const [werk, activiteit] = await Promise.all(
          ['#mijn-werk', '.activiteit'].map((s) => page.locator(s).boundingBox()),
        );
        assert.ok(werk.y + werk.height <= activiteit.y, label + ' werk boven activiteit');
      }
      await select.focus();
      await select.press('ArrowDown');
      assert.ok(
        await select.evaluate(
          (el) => document.activeElement === el && getComputedStyle(el).outlineStyle !== 'none',
        ),
        label,
      );
      await select.selectOption('b');
      await Promise.all([page.waitForNavigation(), button.click()]);
      assert.equal(new URL(page.url()).searchParams.get('project'), 'b', label);
      assert.equal(await select.inputValue(), 'b', label);
      const projectLabel = form.locator('label[for="projectfilter"]');
      assert.match(await projectLabel.innerText(), /Onderzoeksagenda/);
      const labelFits = await projectLabel.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(el);
        const fragments = [...text.getClientRects()];
        return (
          fragments.length > 0 &&
          fragments.every(
            (rect) =>
              rect.width > 0 &&
              rect.height > 0 &&
              rect.left >= Math.max(0, bounds.left) &&
              rect.right <= Math.min(innerWidth, bounds.right) &&
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom,
          ) &&
          document.documentElement.scrollWidth === innerWidth
        );
      });
      assert.ok(labelFits, label + ' volledige actieve projectnaam past in het label');
      if (locale === 'de-CH' && width !== 1280)
        await form.screenshot({ path: destination + '/filter-' + width + '.png' });
      assert.equal(
        await page.locator('a[href^="/b/' + t.ids.gepubliceerdA + '"]').count(),
        0,
        label,
      );
      await page.locator('select[name="project"]').selectOption('a');
      await Promise.all([page.waitForNavigation(), page.locator('.projectfilter button').click()]);
      const link = page.locator('a[href^="/b/' + t.ids.gepubliceerdA + '#reactie-"]').first();
      await Promise.all([page.waitForNavigation(), link.click()]);
      assert.ok(await page.locator(new URL(page.url()).hash).isVisible(), label);
      await page.goto(PUBLIC_URL + '/p/a');
      await page.evaluate(() => document.fonts.ready);
      for (const href of ['/t/' + t.ids.taakA, '/b/' + t.ids.gepubliceerdA]) {
        const row = page.locator('a[href="' + href + '"]');
        await checkRow(row, label + ' ' + href);
        await Promise.all([page.waitForNavigation(), row.press('Enter')]);
        assert.equal(new URL(page.url()).pathname, href);
        await page.goBack();
      }
      if (locale === 'nl') {
        await page.screenshot({ path: destination + '/project-' + width + '.png', fullPage: true });
      }
      await page.close();
      console.log(label + ' projectfilter en gesprek bereikbaar');
    }
  }
} finally {
  await browser.close();
}
