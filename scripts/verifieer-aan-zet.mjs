import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// Browser proof for SAM-141, with JavaScript disabled: an answer takes a task from "Dit ligt bij
// jou" to "Beantwoord", and one with the tick "Ik kom hier nog op terug" leaves it. In four
// languages at 320 CSS px and at 160 px (320 px at 200% zoom), and once on a desktop. Along the
// way: the rows, the answer field, the tick and the button are whole, inside the screen, at least
// 44 px high and visibly focused, and the work stands above the activity. Every click waits for
// the page it opens (SAM-137). At the end, with the script: leaving an unsent answer warns.
// Screenshots go to the folder given as argument. Runs in CI.
// Run with Node 22 and Chrome: node scripts/verifieer-aan-zet.mjs [map]
const out = process.argv[2] ?? '.scratch/aan-zet';
await mkdir(out, { recursive: true });

const state = await twoProjects();
const later = () => state.at(new Date(+state.now() + 60_000).toISOString());
await state.owner('POST', `/v1/taken/${state.ids.taakA}/vervallen`, { tekst: 'Niet nodig' });
const VRAAG = 'Welke van de drie ontwerpen voor de uitnodiging heeft jouw voorkeur, en waarom?';

// The in-memory app behind a loopback server, so forms post and redirect as they do live.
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

/** A control or row: focusable with a visible ring, whole, and a tap target of 44 px. */
async function past(locator, label) {
  await locator.focus();
  const metrics = await locator.evaluate((el) => {
    // The tick is a small box; its label is the tap target.
    const doel = el.type === 'checkbox' ? el.closest('label') : el;
    const box = doel.getBoundingClientRect();
    const tekst = document.createRange();
    tekst.selectNodeContents(doel);
    return {
      focus: document.activeElement === el && getComputedStyle(el).outlineStyle !== 'none',
      doel: box.width >= 44 && box.height >= 43.99,
      binnen: box.left >= 0 && box.right <= innerWidth && doel.scrollWidth <= doel.clientWidth + 1,
      heel: [...tekst.getClientRects()].every((r) => r.right <= box.right + 1),
      scroll: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  assert.deepEqual(
    metrics,
    { focus: true, doel: true, binnen: true, heel: true, scroll: true },
    label,
  );
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const locale of ['nl', 'en-GB', 'de-CH', 'it'])
    for (const width of locale === 'nl' ? [1280, 320, 160] : [320, 160]) {
      const label = `${locale} ${width}px`;
      later();
      const { session } = await state.login({
        sub: 'sub-deel-a',
        email: 'deel-a@example.org',
        email_verified: true,
        locale,
      });
      assert.ok(session, label);
      browserSession = session;
      const made = await state.owner(
        'POST',
        '/v1/taken',
        {
          project: 'a',
          titel: 'Uitnodiging',
          vraag: VRAAG,
          deadline: '2026-12-10',
          toegewezen_aan: state.people.deelnemerA.id,
        },
        { 'x-samen-agent': 'claude' },
      );
      assert.equal(made.status, 201, label);
      const { id } = made.body;

      const page = await browser.newPage({
        viewport: { width, height: 900 },
        javaScriptEnabled: false,
      });
      const foto = (naam) =>
        ['nl', 'de-CH'].includes(locale) &&
        page.screenshot({ path: `${out}/${locale}-${width}-${naam}.png`, fullPage: true });
      const klik = (locator) => Promise.all([page.waitForNavigation(), locator.click()]);
      const bijJou = page.locator(`#bij-jou a[href="/t/${id}"]`);
      const beantwoord = page.locator(`#beantwoord a[href="/t/${id}"]`);
      const thuis = async () => {
        await page.goto(local + '/');
        await page.evaluate(() => document.fonts.ready);
      };
      const antwoord = async (tekst, terugkomen) => {
        const form = page.locator('#beurt form');
        await past(form.locator('#reactie-tekst'), label + ' antwoordveld');
        await form.locator('#reactie-tekst').fill(tekst);
        const vinkje = form.locator('input[name="meldt"]');
        await past(vinkje, label + ' vinkje');
        await vinkje.setChecked(terugkomen);
        const knop = form.locator('button[type="submit"]');
        await past(knop, label + ' knop');
        later();
        await klik(knop);
      };

      await thuis();
      assert.equal(await page.locator('html').getAttribute('lang'), locale.split('-')[0], label);
      await past(bijJou, label + ' rij bij jou');
      assert.match(await bijJou.innerText(), /Welke van de drie/, label);
      assert.equal(
        await bijJou.evaluate((el) => getComputedStyle(el).textDecorationLine),
        'none',
        label,
      );
      assert.equal(await beantwoord.count(), 0, label);
      const [werk, activiteit] = await Promise.all(
        ['#bij-jou', '.activiteit'].map((s) => page.locator(s).boundingBox()),
      );
      if (width <= 320) assert.ok(werk.y + werk.height <= activiteit.y, label + ' werk eerst');
      else assert.ok(werk.x < activiteit.x, label + ' werk links');
      await foto('start');

      await klik(bijJou);
      assert.equal(new URL(page.url()).pathname, `/t/${id}`, label);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('#beurt h2').innerText(), VRAAG, label);
      const [vraag, veld, gegevens] = await Promise.all(
        ['#beurt h2', '#beurt textarea', '.gegevens'].map((s) => page.locator(s).boundingBox()),
      );
      assert.ok(vraag.y < veld.y && veld.y < gegevens.y, label + ' antwoord onder de vraag');
      await foto('taak');
      await antwoord('Ik kijk er vanmiddag naar.', true);
      await thuis();
      assert.equal(await bijJou.count(), 1, label + ' met vinkje blijft hij liggen');
      assert.equal(await beantwoord.count(), 0, label);

      await klik(bijJou);
      await antwoord('De tweede, die leest het rustigst.', false);
      assert.equal(new URL(page.url()).hash, '#beurt', label);
      assert.match(await page.locator('#beurt [role="status"]').innerText(), /Jaap/, label);
      assert.equal(await page.locator('#beurt form').count(), 0, label);
      await foto('beantwoord');
      await thuis();
      assert.equal(await bijJou.count(), 0, label + ' na het antwoord weg bij jou');
      await past(beantwoord, label + ' rij beantwoord');
      await foto('start-na');
      await page.close();
      console.log(label, 'van bij jou naar beantwoord');
    }
  // With the script: an answer typed on top of the page is guarded like one under the comments.
  later();
  const { session } = await state.login({
    sub: 'sub-deel-a',
    email: 'deel-a@example.org',
    email_verified: true,
    locale: 'nl',
  });
  browserSession = session;
  const { id } = (
    await state.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Uitnodiging',
      toegewezen_aan: state.people.deelnemerA.id,
    })
  ).body;
  const page = await browser.newPage({ viewport: { width: 375, height: 900 } });
  const dialogen = [];
  page.on('dialog', async (dialog) => {
    dialogen.push(dialog.message());
    await dialog.dismiss();
  });
  await page.goto(`${local}/t/${id}`);
  await page.locator('#beurt textarea').fill('Nog niet verstuurd');
  await page.locator('main a[href="/"]').click();
  assert.deepEqual(dialogen, ['Je reactie is nog niet geplaatst. Wil je de taak verlaten?']);
  assert.equal(new URL(page.url()).pathname, `/t/${id}`, 'blijft op de taak');
  assert.equal(await page.locator('#beurt textarea').inputValue(), 'Nog niet verstuurd');
  await page.close();
  console.log('met script: waarschuwing bij een ongestuurd antwoord');
} finally {
  await browser.close();
  server.close();
}
