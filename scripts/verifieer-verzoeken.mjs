import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const out = process.argv[2] ?? '.scratch/sam97';
await mkdir(out, { recursive: true });

const state = await twoProjects();
let session = state.cookies.deelnemerA;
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
const overzicht = '/p/a/verzoeken';
const formulier = overzicht + '/nieuw';
const titel = 'Waar kan ik bij een gast de organisatie zien en hoe kan ik die later aanpassen?';

async function open(page, path, status = 200) {
  assert.equal((await page.goto(local + path)).status(), status, path);
  await page.evaluate(() => document.fonts.ready);
}

async function volg(page, control, route) {
  await Promise.all([page.waitForURL(local + route), control.click()]);
}

async function focusMetTab(page, selector) {
  for (let i = 0; i < 35; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate((sel) => document.activeElement.matches(sel), selector)) {
      const ring = await page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const { outlineStyle, outlineWidth } = getComputedStyle(el);
          return (
            el.matches(':focus-visible') &&
            outlineStyle === 'solid' &&
            parseFloat(outlineWidth) >= 2
          );
        });
      assert.ok(ring, 'zichtbare focus op ' + selector);
      return;
    }
  }
  assert.fail('Tab bereikt ' + selector + ' niet');
}

async function past(page, selector, label) {
  const { failures, overflow, count } = await page.evaluate((selector) => {
    const failures = [];
    const elements = [...document.querySelectorAll(selector)];
    for (const element of elements) {
      const box = element.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth + 0.1)
        failures.push({ label: element.innerText, box: box.toJSON() });
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement.closest('.sr-only')) continue;
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const rects = [...range.getClientRects()];
          if (
            rects.length !== 1 ||
            rects.some(
              (r) =>
                r.left < box.left - 0.1 ||
                r.right > box.right + 0.1 ||
                r.top < box.top - 0.1 ||
                r.bottom > box.bottom + 0.1,
            )
          )
            failures.push({ label: element.innerText, word: word[0] });
        }
      }
    }
    return {
      failures,
      overflow: document.documentElement.scrollWidth - innerWidth,
      count: elements.length,
    };
  }, selector);
  assert.ok(count > 0, label + ': controls found');
  assert.deepEqual(failures, [], label);
  assert.equal(overflow, 0, label);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch((error) => {
  server.close();
  throw error;
});

try {
  const page = await browser.newPage({
    viewport: { width: 320, height: 900 },
    javaScriptEnabled: false,
  });
  page.setDefaultTimeout(7000);
  await open(page, formulier);
  const supportLink = page.locator('main p a[href="https://support.dreamkit.eu"]');
  assert.equal(
    await supportLink.evaluate((a) => getComputedStyle(a).textDecorationLine),
    'underline',
  );
  await focusMetTab(page, 'main p a[href="https://support.dreamkit.eu"]');
  const externeLink = page
    .context()
    .route('https://support.dreamkit.eu/', (route) => route.fulfill({ body: 'Dreamkit Support' }));
  await Promise.all([
    page.waitForURL('https://support.dreamkit.eu/'),
    page.keyboard.press('Enter'),
  ]);
  await open(page, formulier);
  await page.locator('label').filter({ hasText: 'Iets werkt niet' }).click();
  await volg(page, page.locator('main button'), formulier + '?type=storing');
  assert.equal(await page.locator('main form').count(), 0);
  assert.equal(
    (await state.asDeelnemerA('GET', '/v1/paginas?project=a&soort=verzoek')).body.length,
    0,
  );

  await open(page, formulier);
  await focusMetTab(page, 'main input[value="storing"]');
  await page.keyboard.press('ArrowDown');
  assert.equal(
    await page
      .locator('input[value="anders"]')
      .evaluate((el) => el.checked && el.matches(':focus-visible')),
    true,
  );
  assert.equal(
    await page.locator('input[value="storing"]').evaluate((el) => el.matches(':focus-visible')),
    false,
  );
  await volg(page, page.locator('main button'), formulier + '?type=anders');
  assert.equal(await page.locator('#verzoek-plek').getAttribute('required'), '');
  assert.equal(await page.locator('#verzoek-doel').getAttribute('required'), '');
  assert.ok(await page.locator('#verzoek-nu').getAttribute('placeholder'));
  await page.locator('#verzoek-titel').fill(titel);
  await page.locator('#verzoek-doel').fill('Ik wil de organisatie van een gast vinden.');
  await page.locator('#verzoek-nu').fill('Ik zoek het nu op in een aparte lijst.');
  await page.locator('#verzoek-plek').fill('https://voorbeeld.nl/gasten');
  await page.locator('#verzoek-frequentie').selectOption('wekelijks');
  await page.locator('#verzoek-wie').fill('Redacteuren');
  await page.locator('#verzoek-klaar_als').fill('De organisatie staat naast de naam.');
  await page.locator('#verzoek-tekst').fill('Een **korte toelichting**.');
  await page.locator('#verzoek-datum').fill('2027-01-21');
  const submit = page.locator('.verzoekacties button');
  const afgewezen = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url() === local + formulier,
  );
  await submit.click();
  assert.equal((await afgewezen).status(), 422);
  assert.equal(
    await page.locator('#verzoek-doel').inputValue(),
    'Ik wil de organisatie van een gast vinden.',
  );
  assert.equal(await page.locator('#verzoek-reden').getAttribute('aria-invalid'), 'true');
  await page.locator('#verzoek-reden').fill('We publiceren die dag.');
  await Promise.all([page.waitForURL(/\/b\/[a-f0-9]{7}$/), submit.click()]);
  const detail = new URL(page.url()).pathname;
  const id = detail.slice(3);
  assert.equal(await page.locator('main h1').innerText(), titel);
  assert.equal(
    await page.locator('.verzoekgegevens a[href="https://voorbeeld.nl/gasten"]').count(),
    1,
  );
  assert.match(await page.locator('.verzoekgegevens dl').innerText(), /We publiceren die dag/);
  assert.equal(await page.locator('#pagina-tekst-lezen strong').innerText(), 'korte toelichting');
  assert.equal(await page.locator('#steun button').count(), 0);

  const screenshot = page.locator('#bijlage-screenshot');
  const uploadknop = page.locator('.paginabijlagen button[type="submit"]');
  await focusMetTab(page, '.bijlagen-toevoegen summary');
  await page.keyboard.press('Enter');
  await focusMetTab(page, '#bijlage-screenshot');
  await screenshot.setInputFiles(
    fileURLToPath(new URL('./fixtures/proef-screenshot.png', import.meta.url)),
  );
  await page.keyboard.press('Tab');
  assert.ok(await uploadknop.evaluate((el) => el.matches(':focus-visible')));
  const upload = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('?soort=screenshot'),
  );
  await Promise.all([page.waitForURL(local + detail + '#bijlagen'), page.keyboard.press('Enter')]);
  assert.equal((await upload).status(), 303);
  const bijlagelink = page.getByRole('link', { name: 'proef-screenshot.png' });
  assert.equal(await bijlagelink.evaluate((a) => getComputedStyle(a).textDecorationLine), 'none');
  assert.ok(await bijlagelink.locator('.bijlage-teken').isVisible());
  const bestandspad = await bijlagelink.getAttribute('href');
  await open(page, detail);
  await focusMetTab(page, '.paginabijlagen a');
  const geopend = page.waitForResponse(local + bestandspad);
  await Promise.all([page.waitForURL(local + bestandspad), page.keyboard.press('Enter')]);
  assert.equal((await geopend).headers()['content-type'], 'image/png');

  await open(page, formulier + '?type=vraag');
  assert.equal(await page.locator('#verzoek-doel, #verzoek-datum').count(), 0);
  assert.equal(await page.locator('#verzoek-plek').getAttribute('required'), null);
  await page.locator('#verzoek-titel').fill('Hoe wijzig ik de volgorde?');
  await Promise.all([
    page.waitForURL(/\/b\/[a-f0-9]{7}$/),
    page.locator('.verzoekacties button').click(),
  ]);
  const gesloten = new URL(page.url()).pathname;
  assert.equal(
    (
      await state.asBeheerderA('POST', '/v1/paginas' + gesloten.slice(2) + '/verzoek-status', {
        status: 'beantwoord',
      })
    ).status,
    200,
  );

  assert.equal(
    (
      await state.asBeheerderA('POST', '/v1/paginas' + gesloten.slice(2) + '/steun', {
        steun: true,
      })
    ).status,
    200,
  );

  await open(page, formulier + '?type=nieuw');
  assert.equal(await page.locator('#verzoek-plek').getAttribute('required'), null);
  assert.equal(await page.locator('#verzoek-doel').getAttribute('required'), '');

  const collega = (
    await state.owner('POST', '/v1/personen', { naam: 'Collega A', email: 'collega@example.org' })
  ).body;
  await state.owner('PUT', '/v1/projecten/a/leden/' + collega.id, { rol: 'deelnemer' });
  const aangemeld = await state.login({
    sub: 'sub-collega',
    email: 'collega@example.org',
    email_verified: true,
  });
  assert.ok(aangemeld.session);
  session = aangemeld.session;
  await open(page, detail);
  assert.equal(await page.locator('#bijlage-screenshot').count(), 0);
  assert.equal(await page.locator('.paginabijlagen a').count(), 1);
  await volg(page, page.locator('#steun button'), detail + '#steun');
  assert.match(await page.locator('#steun ul').innerText(), /Collega A/);
  await Promise.all([page.waitForEvent('framenavigated'), page.locator('#steun button').click()]);
  assert.equal(await page.locator('#steun ul').count(), 0);
  await Promise.all([page.waitForEvent('framenavigated'), page.locator('#steun button').click()]);
  session = state.cookies.beheerderA;
  await open(page, detail);
  await page.locator('#samenvatting summary').click();
  await page.locator('#verzoek-samenvatting').fill('De organisatie staat bij elke gast.');
  await volg(page, page.locator('#samenvatting form button'), detail + '#samenvatting');

  session = state.cookies.deelnemerA;
  await open(page, detail);
  assert.equal(await page.locator('#verzoek-samenvatting').count(), 0);
  assert.match(await page.locator('.verzoeksamenvatting').innerText(), /elke gast/);
  state.at('2026-12-03T09:05:00.000Z');
  assert.equal(
    (
      await state.asBeheerderA('POST', '/v1/paginas/' + id + '/samenvatting', {
        tekst: 'De organisatie staat naast de naam op de gastenlijst.',
      })
    ).status,
    200,
  );
  const stale = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url() === local + detail + '/bevestigen',
  );
  await page.locator('#samenvatting form button').click();
  assert.equal((await stale).status(), 409);
  assert.match(await page.locator('#verzoekterugmelding').innerText(), /Lees de nieuwe versie/);
  assert.match(await page.locator('.verzoeksamenvatting').innerText(), /gastenlijst/);
  assert.equal((await state.asDeelnemerA('GET', '/v1/paginas/' + id)).body.bevestigd_op, null);
  await volg(page, page.locator('#samenvatting form button'), detail + '#samenvatting');
  assert.equal(
    (await state.asDeelnemerA('GET', '/v1/paginas/' + id)).body.bevestigd_op,
    '2026-12-03T09:05:00.000Z',
  );

  const openNieuw = (
    await state.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'verzoek',
      titel: 'Kan de lijst ook op naam?',
      status: 'gepubliceerd',
      verzoek: { type: 'vraag' },
    })
  ).body.id;
  await open(page, overzicht);
  const rijen = page.locator('main .overzichtslink');
  assert.deepEqual(await rijen.evaluateAll((rows) => rows.map((r) => r.getAttribute('href'))), [
    detail,
    '/b/' + openNieuw,
    gesloten,
  ]);
  const eerste = rijen.first();
  assert.match(await eerste.innerText(), /1 steunbetuiging/);
  assert.equal(await eerste.locator('time').getAttribute('datetime'), '2026-12-03T09:05:00.000Z');
  const stijl = await eerste.evaluate((row) => ({
    title: getComputedStyle(row.querySelector('.overzichtstitel')).textDecorationLine,
    row: getComputedStyle(row).textDecorationLine,
    chevron: getComputedStyle(row, '::after').borderTopStyle,
    border: getComputedStyle(row.closest('ul')).borderTopStyle,
  }));
  assert.deepEqual(stijl, { title: 'none', row: 'none', chevron: 'solid', border: 'solid' });
  await focusMetTab(page, `main a.overzichtslink[href="${detail}"]`);
  await Promise.all([page.waitForURL(local + detail), page.keyboard.press('Enter')]);
  await open(page, overzicht);
  await page.locator('#verzoek-status').selectOption('beantwoord');
  await volg(page, page.locator('.verzoekfilter button'), overzicht + '?status=beantwoord');
  assert.deepEqual(await rijen.evaluateAll((rows) => rows.map((r) => r.getAttribute('href'))), [
    gesloten,
  ]);

  session = state.cookies.deelnemerB;
  await open(page, overzicht, 404);
  await open(page, detail, 404);

  assert.equal(
    (await state.asDeelnemerA('POST', '/v1/paginas/' + openNieuw + '/steun', { steun: true }))
      .status,
    200,
  );
  assert.equal(
    (
      await state.asBeheerderA('POST', '/v1/paginas/' + id + '/samenvatting', {
        tekst: 'De gastenlijst toont bij elke naam ook de organisatie.',
      })
    ).status,
    200,
  );

  // The equivalent effective layout viewport for 320 CSS px at 200% full-page zoom is 160 px.
  // Check all four translations in both widths, with the same long title and native controls.
  const koppen = { nl: 'Verzoeken', 'en-GB': 'Requests', 'de-DE': 'Anfragen', it: 'Richieste' };
  const adviezen = {
    nl: 'Er staat een taak voor de indiener open. Overweeg de status ‘Vragen open’.',
    'en-GB': 'The requester has an open task. Consider the status ‘Questions open’.',
    'de-DE': 'Für die anfragende Person ist eine Aufgabe offen. Erwäge den Status „Offene Fragen“.',
    it: 'Chi ha inviato la richiesta ha un’attività aperta. Valuta lo stato «Domande aperte».',
  };
  const verduidelijking = await state.owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Op welke plek wil je de organisatie zien?',
    toegewezen_aan: state.people.deelnemerA.id,
    pagina: id,
  });
  assert.equal(verduidelijking.status, 201);
  const advies = page.locator('#verzoek-statusadvies');
  for (const [locale, kop] of Object.entries(koppen)) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session: localized } = await state.login({
      sub: 'sub-deel-a',
      email: 'deel-a@example.org',
      email_verified: true,
      locale,
    });
    assert.ok(localized);
    session = localized;
    await open(page, overzicht);
    assert.equal(await page.locator('main h1').innerText(), kop, locale);
    for (const width of locale === 'nl' ? [1280, 320, 160] : [320, 160]) {
      await page.setViewportSize({ width, height: 900 });
      const naam = `${locale}-${width}`;
      const proef = async (pad, selector, scherm) => {
        await open(page, pad);
        if (scherm === 'screenshot') await page.locator('.bijlagen-toevoegen summary').click();
        await past(page, selector, naam + ' ' + scherm);
        await page.screenshot({ path: `${out}/${naam}-${scherm}.png`, fullPage: true });
      };
      // Beside the text the left column carries these links.
      const projectlinks = width === 1280 ? '#kolom a' : 'main nav.acties .knop';
      await proef('/p/a', projectlinks, 'project');
      await proef(formulier, 'main .keuze label, main .formulier button', 'type');
      await proef(formulier + '?type=anders', '.verzoekacties .knop', 'formulier');
      await proef(
        overzicht,
        'main .overzichtslink, .verzoekfilter button, main p .knop',
        'overzicht',
      );
      await proef('/b/' + openNieuw, '#steun button', 'steun');
      await proef(detail, '#samenvatting button', 'samenvatting');
      assert.equal(await advies.count(), 0, 'geen advies voor indiener ' + naam);
      await proef(
        detail,
        '#bijlage-screenshot, .paginabijlagen button[type="submit"]',
        'screenshot',
      );
    }
    const { session: beheerder } = await state.login({
      sub: 'sub-beheer-a',
      email: 'beheer-a@example.org',
      email_verified: true,
      locale,
    });
    assert.ok(beheerder);
    session = beheerder;
    for (const width of [320, 160]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, detail);
      assert.equal(await advies.innerText(), adviezen[locale]);
      assert.ok(
        await advies.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return (
            document.documentElement.scrollWidth === innerWidth &&
            [...range.getClientRects()].every((rect) => rect.left >= 0 && rect.right <= innerWidth)
          );
        }),
        `volledig statusadvies ${locale}-${width}`,
      );
      await page.screenshot({ path: `${out}/${locale}-${width}-statusadvies.png`, fullPage: true });
    }
  }
  assert.equal(
    (await state.owner('PATCH', `/v1/personen/${state.people.beheerderA.id}`, { eigenaar: true }))
      .status,
    200,
  );
  session = state.cookies.beheerderA;
  for (const width of [320, 160]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, detail);
    assert.equal(await advies.innerText(), adviezen.it);
    await page.locator('.bijlagen-toevoegen summary').click();
    await past(
      page,
      '.paginabijlagen input, .paginabijlagen button[type="submit"]',
      `eigenaar ${width}`,
    );
    assert.match(await page.locator('#screenshot-upload-hint').innerText(), /10 MiB/);
    await page.screenshot({ path: `${out}/eigenaar-${width}-screenshot.png`, fullPage: true });
  }
  console.log('Verzoeken: volledige webproef zonder JavaScript, 320 px en 200% in vier talen.');
} finally {
  await browser.close();
  server.close();
}
