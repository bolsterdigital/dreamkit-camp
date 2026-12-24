import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const out = process.argv[2] ?? '.scratch/sam103';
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
// A task shows the comment form under its question while it is with the reader, and under the
// comments after that (SAM-141).
const VELD = ':is(#beurt, #reacties)';
const geplaatst = (pad) => (url) =>
  url.pathname === pad && ['#reacties', '#beurt'].includes(url.hash);
const bestand = fileURLToPath(new URL('./fixtures/proef-poster.jpg', import.meta.url));
const browser = await (
  process.env.BROWSER === 'webkit'
    ? webkit.launch()
    : chromium.launch({ channel: 'chrome', headless: true })
).catch((error) => {
  server.close();
  throw error;
});
try {
  const page = await browser.newPage({
    viewport: { width: 320, height: 900 },
    javaScriptEnabled: false,
  });
  const paden = [`/t/${state.ids.taakA}`, `/b/${state.ids.gepubliceerdA}`];
  for (const pad of paden) {
    assert.equal((await page.goto(local + pad)).status(), 200);
    assert.equal(await page.locator('.bijlagen-toevoegen').getAttribute('open'), null);
    await page.locator('.bijlagen-toevoegen summary').click();
    await page.locator('#bijlage-screenshot').setInputFiles(bestand);
    await Promise.all([
      page.waitForURL(local + pad + '#bijlagen'),
      page.locator('.paginabijlagen button[type="submit"]').click(),
    ]);
    await page.locator('#reactie-tekst').fill('Hier is het beeld bij mijn suggestie.');
    await page.locator('#reactie-afbeelding').setInputFiles(bestand);
    await Promise.all([
      page.waitForURL(geplaatst(pad)),
      page.locator(`${VELD} form[action$="/reacties"] button[type="submit"]`).click(),
    ]);
    assert.equal(await page.locator('.bijlage-link img').count(), 2);
    for (const img of await page.locator('.bijlage-link img').all()) {
      await img.scrollIntoViewIfNeeded();
      await img.evaluate((el) => el.decode());
      assert.ok(await img.evaluate((el) => el.naturalWidth > 0));
    }
  }
  for (const locale of ['nl', 'en-GB', 'de-DE', 'it']) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session: localized } = await state.login({
      sub: 'sub-deel-a',
      email: 'deel-a@example.org',
      email_verified: true,
      locale,
    });
    assert.ok(localized);
    session = localized;
    for (const width of [320, 160]) {
      await page.setViewportSize({ width, height: 900 });
      for (const pad of paden) {
        assert.equal((await page.goto(local + pad)).status(), 200);
        await page.evaluate(() => document.fonts.ready);
        await page.locator('.bijlagen-toevoegen summary').click();
        const selector = `.paginabijlagen summary, .paginabijlagen button[type="submit"], ${VELD} form[action$="/reacties"] button[type="submit"], input[type="file"], .bijlage-link`;
        const check = await page.evaluate((selector) => {
          const failures = [];
          for (const el of document.querySelectorAll(selector)) {
            const box = el.getBoundingClientRect();
            if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth + 0.1)
              failures.push({ label: el.innerText || el.id, box: box.toJSON() });
            if (el.matches('button'))
              for (const word of el.textContent.matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(el.firstChild, word.index);
                range.setEnd(el.firstChild, word.index + word[0].length);
                const rects = [...range.getClientRects()];
                if (
                  rects.length !== 1 ||
                  rects.some((r) => r.left < box.left - 0.1 || r.right > box.right + 0.1)
                )
                  failures.push({ label: el.innerText, word: word[0] });
              }
          }
          return { failures, overflow: document.documentElement.scrollWidth - innerWidth };
        }, selector);
        const label = `${pad} ${locale} ${width}px`;
        assert.deepEqual(check.failures, [], label);
        assert.equal(check.overflow, 0, label);
        const link = page.locator('.bijlage-link').first();
        assert.equal(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), 'none');
        assert.ok(await link.locator('.bijlage-teken').isVisible());
        await page.keyboard.press('Tab');
        await link.focus();
        assert.ok(
          await link.evaluate(
            (el) =>
              el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2,
          ),
        );
        await page.locator('.bijlagen-toevoegen summary').click();
        await page.locator('#bijlagen').scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${out}/${pad[1]}-${locale}-${width}.png` });
      }
    }
  }
  await page.close();
  state.at(new Date(+state.now() + 60_000).toISOString());
  const { session: dutch } = await state.login({
    sub: 'sub-deel-a',
    email: 'deel-a@example.org',
    email_verified: true,
    locale: 'nl',
  });
  assert.ok(dutch);
  session = dutch;
  const dragPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const overlay = dragPage.locator('.afbeelding-drop-overlay');
  const attachment = dragPage.locator('#bijlage-screenshot');
  const reaction = dragPage.locator('#reactie-afbeelding');
  const bytes = [...(await readFile(bestand))];
  function transfer(files) {
    return dragPage.evaluateHandle((files) => {
      const dt = new DataTransfer();
      for (const { bytes, size, name, type } of files)
        dt.items.add(new File([new Uint8Array(size ?? bytes)], name, { type }));
      return dt;
    }, files);
  }
  const image = { bytes, name: 'gesleept.jpg', type: 'image/jpeg' };
  const drop = async (target, files = [image]) => {
    const dataTransfer = await transfer(files);
    await dragPage.locator('h1').dispatchEvent('dragover', { dataTransfer });
    assert.ok(await overlay.isVisible());
    const destination = overlay.locator('.afbeelding-drop-doel').nth(target);
    await destination.dispatchEvent('dragover', { dataTransfer });
    assert.ok(await destination.evaluate((el) => el.classList.contains('actief')));
    await destination.dispatchEvent('drop', { dataTransfer });
    assert.ok(!(await overlay.isVisible()));
    await dataTransfer.dispose();
  };
  for (const pad of paden) {
    assert.equal((await dragPage.goto(local + pad)).status(), 200);
    assert.equal(await overlay.locator('.afbeelding-drop-doel').count(), 2);
    const dataTransfer = await transfer([image]);
    assert.ok(!(await overlay.isVisible()));
    await dragPage.locator('h1').dispatchEvent('dragover', { dataTransfer });
    assert.ok(await overlay.isVisible());
    await overlay
      .locator('.afbeelding-drop-doel')
      .first()
      .dispatchEvent('dragover', { dataTransfer });
    await dragPage.screenshot({ path: `${out}/${pad[1]}-drop-desktop.png` });
    await overlay.dispatchEvent('dragleave', { dataTransfer, relatedTarget: null });
    assert.ok(!(await overlay.isVisible()));
    await dragPage.locator('h1').dispatchEvent('dragover', { dataTransfer });
    await dragPage.keyboard.press('Escape');
    assert.ok(!(await overlay.isVisible()));
    await dataTransfer.dispose();

    const textDrag = await dragPage.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'Een gewone tekstselectie');
      return dt;
    });
    await dragPage.locator('h1').dispatchEvent('dragover', { dataTransfer: textDrag });
    assert.ok(!(await overlay.isVisible()));
    await textDrag.dispose();
    if (process.env.BROWSER !== 'webkit') {
      // Chromium's native drag input uses a real file path and viewport coordinates.
      const cdp = await dragPage.context().newCDPSession(dragPage);
      const data = { items: [], files: [bestand], dragOperationsMask: 1 };
      await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: 25, y: 25, data });
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: 25, y: 25, data });
      assert.ok(await overlay.isVisible());
      const box = await overlay.locator('.afbeelding-drop-doel').first().boundingBox();
      const position = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...position, data });
      assert.ok(
        await overlay
          .locator('.afbeelding-drop-doel')
          .first()
          .evaluate((el) => el.classList.contains('actief')),
      );
      await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...position, data });
      assert.match(await attachment.inputValue(), /proef-poster.jpg$/);
      assert.ok(!(await overlay.isVisible()));
      await dragPage.locator('.paginabijlagen .afbeelding-verwijder').click();
      await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: 25, y: 25, data });
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: 25, y: 25, data });
      assert.ok(await overlay.isVisible());
      await cdp.send('Input.dispatchDragEvent', { type: 'dragCancel', x: 25, y: 25, data });
      await overlay.waitFor({ state: 'hidden', timeout: 2500 });
      await cdp.detach();
    }

    await drop(0, [image, image]);
    assert.match(await dragPage.locator('#bijlage-screenshot-status').innerText(), /één/);
    assert.equal(await attachment.inputValue(), '');
    await drop(0, [{ bytes: [1, 2], name: 'tekst.txt', type: 'text/plain' }]);
    assert.match(await dragPage.locator('#bijlage-screenshot-status').innerText(), /PNG/);
    await drop(0, [{ size: 4 * 1024 * 1024 + 1, name: 'groot.jpg', type: 'image/jpeg' }]);
    assert.match(await dragPage.locator('#bijlage-screenshot-status').innerText(), /4 MiB/);
    await drop(0);
    assert.match(await attachment.inputValue(), /gesleept.jpg$/);
    assert.equal(await reaction.inputValue(), '');
    assert.match(await dragPage.locator('#bijlage-screenshot-status').innerText(), /gesleept.jpg/);
    await dragPage.locator('.paginabijlagen .afbeelding-verwijder').click();
    assert.equal(await attachment.inputValue(), '');
    assert.ok(await attachment.evaluate((el) => el === document.activeElement));
    const invalid = [{ bytes: [1], name: 'tekst.txt', type: 'text/plain' }];
    const original = [{ ...image, name: 'eerste.jpg' }];
    const text = dragPage.locator('#reactie-tekst');
    await text.fill('Alleen deze tekst.');
    await drop(1, original);
    await drop(0, original);
    await drop(0, invalid);
    assert.equal(await attachment.inputValue(), '');
    assert.match(await reaction.inputValue(), /eerste\.jpg$/);
    assert.match(await dragPage.locator('#bijlage-screenshot-status').innerText(), /PNG/);
    assert.ok(await dragPage.locator('.paginabijlagen .afbeelding-verwijder').isHidden());
    assert.ok(await attachment.evaluate((el) => el.validity.valueMissing));
    await dragPage.locator('.paginabijlagen button[type="submit"]').click();
    assert.equal(dragPage.url(), local + pad);
    await drop(0, original);
    await drop(1, invalid);
    assert.equal(await reaction.inputValue(), '');
    assert.match(await attachment.inputValue(), /eerste\.jpg$/);
    assert.match(await dragPage.locator('#reactie-afbeelding-status').innerText(), /PNG/);
    assert.ok(await dragPage.locator(`${VELD} .afbeelding-verwijder`).isHidden());
    assert.equal(await text.inputValue(), 'Alleen deze tekst.');
    const before = await dragPage.locator('.bijlage-link').count();
    await Promise.all([
      dragPage.waitForURL(geplaatst(pad)),
      dragPage.locator(`${VELD} form[action$="/reacties"] button[type="submit"]`).click(),
    ]);
    await dragPage.reload();
    assert.ok(
      await dragPage
        .locator('#reacties p')
        .filter({ hasText: /^Alleen deze tekst\.$/ })
        .isVisible(),
    );
    assert.equal(await dragPage.locator('.bijlage-link').count(), before);

    await drop(0, original);
    await drop(0);
    await Promise.all([
      dragPage.waitForURL(local + pad + '#bijlagen'),
      dragPage.locator('.paginabijlagen button[type="submit"]').click(),
    ]);
    assert.equal(
      await dragPage.locator('.paginabijlagen a').filter({ hasText: 'gesleept.jpg' }).count(),
      1,
    );
    await dragPage.locator('#reactie-tekst').fill('Mijn onopgeslagen reactie.');
    await drop(1, original);
    await drop(1);
    assert.equal(
      await dragPage.locator('#reactie-tekst').inputValue(),
      'Mijn onopgeslagen reactie.',
    );
    assert.match(await reaction.inputValue(), /gesleept.jpg$/);
    assert.equal(await attachment.inputValue(), '');
    await Promise.all([
      dragPage.waitForURL(geplaatst(pad)),
      dragPage.locator(`${VELD} form[action$="/reacties"] button[type="submit"]`).click(),
    ]);
    assert.equal(
      await dragPage.locator('#reacties a').filter({ hasText: 'gesleept.jpg' }).count(),
      1,
    );
    assert.equal(
      await dragPage.locator('.bijlage-link').filter({ hasText: 'eerste.jpg' }).count(),
      0,
    );
    assert.equal(await dragPage.locator('.bijlage-link').count(), before + 2);
  }
  // Five real attachments stay compact, with the uploader closed on reload.
  await dragPage.goto(local + paden[0]);
  for (const name of [
    'detail-1.jpg',
    'detail-2.jpg',
    'een-lange-bestandsnaam-van-het-derde-detail.jpg',
  ]) {
    await dragPage.locator('.bijlagen-toevoegen summary').click();
    await attachment.setInputFiles({ name, mimeType: 'image/jpeg', buffer: Buffer.from(bytes) });
    await Promise.all([
      dragPage.waitForURL(local + paden[0] + '#bijlagen'),
      dragPage.locator('.paginabijlagen button[type="submit"]').click(),
    ]);
    assert.equal(await dragPage.locator('.bijlagen-toevoegen').getAttribute('open'), null);
  }
  assert.equal(await dragPage.locator('.bijlagenlijst .bijlage-link').count(), 5);
  for (const width of [1280, 320, 160]) {
    await dragPage.setViewportSize({ width, height: 900 });
    await dragPage.goto(local + paden[0]);
    const list = dragPage.locator('.bijlagenlijst');
    const box = await list.boundingBox();
    assert.ok(
      box.height < (width === 1280 ? 180 : width === 320 ? 400 : 800),
      `${width}: compact ${box.height}`,
    );
    assert.ok(
      await dragPage
        .locator('.bijlagenlijst img')
        .first()
        .evaluate((el) => el.getBoundingClientRect().height <= 48),
    );
    assert.ok(!(await attachment.isVisible()));
    const link = list.locator('.bijlage-link').first();
    assert.equal(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), 'none');
    assert.ok(await link.locator('.bijlage-teken').isVisible());
    await dragPage.keyboard.press('Tab');
    await link.focus();
    assert.ok(await link.evaluate((el) => el.matches(':focus-visible')));
    await dragPage.locator('#bijlagen').scrollIntoViewIfNeeded();
    await dragPage
      .locator('.paginabijlagen')
      .screenshot({ path: `${out}/bijlagen-compact-${width}.png` });
  }
  await dragPage.setViewportSize({ width: 1280, height: 900 });
  const request = await state.asBeheerderA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'verzoek',
    titel: 'Proefverzoek',
    status: 'gepubliceerd',
    verzoek: { type: 'vraag' },
  });
  assert.equal(request.status, 201);
  assert.equal((await dragPage.goto(local + '/b/' + request.body.id)).status(), 200);
  assert.equal(await attachment.count(), 0);
  assert.equal(await overlay.locator('.afbeelding-drop-doel').count(), 1);
  await drop(0);
  assert.match(await reaction.inputValue(), /gesleept.jpg$/);
  await dragPage.locator(`${VELD} .afbeelding-verwijder`).click();

  for (const locale of ['nl', 'en-GB', 'de-DE', 'it']) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session: localized } = await state.login({
      sub: 'sub-deel-a',
      email: 'deel-a@example.org',
      email_verified: true,
      locale,
    });
    assert.ok(localized);
    session = localized;
    for (const width of [320, 160]) {
      await dragPage.setViewportSize({ width, height: 900 });
      await dragPage.goto(local + paden[1]);
      await drop(0);
      const controls = dragPage.locator(
        '.paginabijlagen .afbeelding-verwijder, .paginabijlagen button[type="submit"], #bijlage-screenshot',
      );
      for (const control of await controls.all()) {
        const box = await control.boundingBox();
        assert.ok(
          box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 0.1,
          `${locale} ${width}`,
        );
        assert.ok(
          await control.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 || el.matches('input'),
          ),
          `${locale} ${width} label`,
        );
      }
      assert.equal(await dragPage.evaluate(() => document.documentElement.scrollWidth), width);
      await dragPage.screenshot({ path: `${out}/drop-selected-${locale}-${width}.png` });
      const dataTransfer = await transfer([image]);
      await dragPage.locator('h1').dispatchEvent('dragover', { dataTransfer });
      await dragPage.evaluate(() => document.fonts.ready);
      for (const target of await overlay.locator('.afbeelding-drop-doel').all()) {
        const box = await target.boundingBox();
        assert.ok(
          box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 0.1,
        );
        assert.ok(await target.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      }
      await dragPage.screenshot({ path: `${out}/drop-overlay-${locale}-${width}.png` });
      await dragPage.keyboard.press('Escape');
      await dataTransfer.dispose();
    }
  }
  const groot = await sharp(randomBytes(1600 * 1200 * 3), {
    raw: { width: 1600, height: 1200, channels: 3 },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
  assert.ok(groot.length > 1024 * 1024 && groot.length < 4 * 1024 * 1024);
  const taak = await state.owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Vijf grote bijlagen',
    toegewezen_aan: state.people.deelnemerA.id,
  });
  const grootPad = `/t/${taak.body.id}`;
  for (let i = 1; i <= 5; i++) {
    const form = new FormData();
    form.set('bestand', new File([groot], `grote-foto-met-een-lange-bestandsnaam-${i}.jpg`));
    const res = await state.app.request(`/v1/taken/${taak.body.id}/bijlagen`, {
      method: 'POST',
      headers: { cookie: session, origin: PUBLIC_URL },
      body: form,
    });
    assert.equal(res.status, 200);
  }
  await dragPage.setViewportSize({ width: 320, height: 900 });
  const requests = [];
  const responses = new Map();
  dragPage.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith(`${grootPad}/bijlagen/`)) requests.push(req.url());
  });
  dragPage.on('response', (res) => {
    if (new URL(res.url()).pathname.startsWith(`${grootPad}/bijlagen/`))
      responses.set(res.url(), res);
  });
  await dragPage.goto(local + grootPad);
  const previews = await dragPage.locator('.bijlagenlijst img').all();
  assert.equal(previews.length, 5);
  const gewichten = [];
  for (const img of previews) {
    await img.scrollIntoViewIfNeeded();
    await img.evaluate((el) => el.decode());
    const [src, href, width, height] = await img.evaluate((el) => [
      el.currentSrc,
      el.closest('a').href,
      el.naturalWidth,
      el.naturalHeight,
    ]);
    assert.equal(src, href + '?preview=1');
    assert.ok(width <= 144 && height <= 96);
    const res = responses.get(src);
    assert.equal(res.status(), 200);
    assert.equal(res.headers()['content-type'], 'image/webp');
    const size = (await res.body()).length;
    assert.ok(size < 60_000 && size < groot.length / 10);
    gewichten.push(size);
  }
  assert.equal(requests.length, 5);
  assert.ok(requests.every((url) => new URL(url).search === '?preview=1'));
  const naam = dragPage.getByRole('link', { name: 'grote-foto-met-een-lange-bestandsnaam-1.jpg' });
  assert.equal(await naam.evaluate((el) => getComputedStyle(el).textDecorationLine), 'none');
  assert.ok(await naam.locator('.bijlage-teken').isVisible());
  await dragPage.keyboard.press('Tab');
  await naam.focus();
  assert.ok(await naam.evaluate((el) => el.matches(':focus-visible')));
  await dragPage.locator('.paginabijlagen').screenshot({ path: `${out}/vijf-grote-bijlagen.png` });
  const href = await naam.evaluate((el) => el.href);
  const original = dragPage.waitForResponse(href);
  await Promise.all([dragPage.waitForURL(href), dragPage.keyboard.press('Enter')]);
  const response = await original;
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.body(), groot);
  console.log(
    `Vijf grote JPEG's van ${groot.length} B: WebP-previews ${gewichten.join(', ')} B; voor Enter geen origineel, daarna originele bytes gelijk.`,
  );
  await dragPage.close();
  console.log(
    'Slepen: twee expliciete bestemmingen, één bestemming, annuleren, foutmeldingen, selectie verwijderen, upload en reactie, vier talen en 320/160 px akkoord.',
  );
  console.log(
    'Afbeeldingen: taak en pagina, gewone upload en reactie zonder JavaScript, 4 talen op 320 en 160 px, focus en beeldlinks akkoord.',
  );
} finally {
  await browser.close();
  server.close();
}
