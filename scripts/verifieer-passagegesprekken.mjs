import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { serve } from '@hono/node-server';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const state = await twoProjects();
const api = '/v1/paginas/' + state.ids.gepubliceerdA;
const path = '/b/' + state.ids.gepubliceerdA;
const quote = 'Samen lezen';
const projectText = 'projectoverzicht';
const source = [
  '**Samen** lezen we de proefversie.',
  'Tekst die twee keer voorkomt.',
  'Tekst die twee keer voorkomt.',
  'Een passage met twee gesprekken.',
  '| Eerste kolom | Tweede kolom |\n| --- | --- |\n| Unieke tabelcel | Proefinhoud |',
  `Lees ook het [${projectText}](/p/a) voor deze proef.`,
  'De laatste alinea op deze pagina.',
].join('\n\n');
const mentionName = 'Proef *Naam* [team]';
const projectPerson = (
  await state.owner('POST', '/v1/personen', { naam: mentionName, email: 'proef@example.org' })
).body;
await state.owner('PUT', '/v1/projecten/a/leden/' + projectPerson.id, {});
const sameName = (
  await state.owner('POST', '/v1/personen', { naam: mentionName, email: 'proef-twee@example.org' })
).body;
await state.owner('PUT', '/v1/projecten/a/leden/' + sameName.id, {});
const { session: mentioned } = await state.login({
  sub: 'proef',
  email: 'proef@example.org',
  email_verified: true,
});
const { session: unmentioned } = await state.login({
  sub: 'proef-twee',
  email: 'proef-twee@example.org',
  email_verified: true,
});
await state.owner('PATCH', '/v1/personen/' + projectPerson.id, { afgemeld: true });
const recipient = state.as({ cookie: mentioned });
assert.equal((await recipient('GET', '/v1/mijn-mailinstellingen')).body.afgemeld, true);
await state.owner('PATCH', api, { tekst: source });
const webKitOnly = process.argv.includes('--webkit');
const browser = webKitOnly
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome', args: ['--enable-caret-browsing'] });
const scratch = '.scratch/sam76';
await mkdir(scratch, { recursive: true });

// All browser scenarios run serially against this in-memory fixture. Supply its
// authenticated session on the loopback origin, including redirect requests.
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

async function openPage(session, width, options = {}, target = path) {
  browserSession = session;
  const page = await browser.newPage({ viewport: { width, height: 900 }, ...options });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.goto(local + target);
  return page;
}

async function checkButtons(buttons, context, minimum) {
  assert.ok((await buttons.count()) >= minimum, context);
  for (const button of await buttons.all()) {
    if (!(await button.isVisible())) continue;
    const label = await button.innerText();
    const fits = await button.evaluate((button) => {
      const box = button.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth) return false;
      const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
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

async function focusIs(locator) {
  await locator
    .page()
    .waitForFunction(
      (element) => element === document.activeElement,
      await locator.elementHandle(),
      { timeout: 2000 },
    )
    .catch(async () => {
      assert.fail(
        await locator.evaluate(
          (el) =>
            `Focus expected on ${el.id || el.tagName}, found ${document.activeElement?.id || document.activeElement?.tagName}`,
        ),
      );
    });
}

async function selectWithMouse(page, paragraph, length) {
  const { start, end } = await paragraph.evaluate((paragraph, length) => {
    const tree = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    let node = tree.nextNode();
    const range = document.createRange();
    range.setStart(node, 0);
    while (length > node.length) {
      length -= node.length;
      node = tree.nextNode();
    }
    range.setEnd(node, length);
    const rectangles = [...range.getClientRects()];
    const a = rectangles[0];
    const b = rectangles.at(-1);
    return {
      start: [a.left, a.top + a.height / 2],
      end: [b.right, b.top + b.height / 2],
    };
  }, length);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 12 });
  await page.mouse.up();
}

async function selectRange(locator, length) {
  // Exercise the touch viewport and tap path with a DOM range. Browser chrome,
  // such as OS-provided selection handles, is outside headless Chromium.
  await locator.evaluate((element, length) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode();
    let last = first;
    while (length > last.length) {
      length -= last.length;
      last = walker.nextNode();
    }
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, length);
}

const selectionButton = (page) => page.locator('#passage-selectie');
const opener = (page) => page.locator('#passage-opener');
const composer = (page) => page.locator('#passage-aanmaken');
const text = (form) => form.locator('[name=tekst]');
const submit = (form) => form.locator('[data-passage-message] button:not([role=option])').click();
const options = (form) => form.getByRole('option');
const mentionFields = (form) =>
  form.evaluate((el) => {
    const form = el.matches('form') ? el : el.querySelector('form');
    return new FormData(form).getAll('vermeldingen');
  });

const threadPanel = (page, id) => page.locator('#passage-' + id);
const threadMarker = (page, id) => page.locator(`.passage-verwijzing[href="#passage-${id}"]`);
const closeButton = (panel) => panel.getByRole('button', { name: 'Gesprek sluiten' });
const choicePanel = (page) => page.locator('section[aria-labelledby=passage-keuze-kop]');
const counterName = '2 · Gesprekken bij passages';

async function readingLayout(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    return {
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      blocks: [...document.querySelectorAll('#pagina-tekst-lezen :is(h2, p, td, .document-tekst)')]
        .filter((block) => !block.closest('.passage, .document-inhoud, [data-passage-skip]'))
        .map((block) => {
          const { x, y, width, height } = block.getBoundingClientRect();
          return [x + scrollX, y + scrollY, width, height];
        }),
    };
  });
}

async function citationMarks(page, name = 'passage-citaat') {
  return page.evaluate(
    (name) => [...(CSS.highlights.get(name) ?? [])].map((range) => range.toString()),
    name,
  );
}

async function clickCitation(page, citation) {
  const point = await page.evaluate((citation) => {
    getSelection().removeAllRanges();
    const segments = [...CSS.highlights.get('passage-citaat')];
    const range = segments.find((segment) => citation.startsWith(segment.toString()));
    if (!range) throw new Error('Geen markering voor ' + citation);
    range.startContainer.parentElement.scrollIntoView({ block: 'center' });
    const rect = [...range.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0);
    return [rect.left + rect.width / 2, rect.top + rect.height / 2];
  }, citation);
  await page.mouse.click(...point);
}

async function afterCitationPoint(paragraph) {
  return paragraph.evaluate((paragraph) => {
    const range = document.createRange();
    const end = paragraph.lastChild;
    range.setStart(end, end.textContent.length - 4);
    range.setEndAfter(end);
    const rect = [...range.getClientRects()].at(-1);
    return [rect.left + rect.width / 2, rect.top + rect.height / 2];
  });
}

async function checkFloating(panel, placement) {
  assert.equal(await panel.getAttribute('data-passage-placement'), placement);
  const bounds = await panel.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      fits: left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight,
      noOverflow: document.documentElement.scrollWidth === innerWidth,
    };
  });
  assert.deepEqual(bounds, { position: 'fixed', fits: true, noOverflow: true });
}

async function lookup(page, citation) {
  const input = page.locator('#passage-citaat');
  await opener(page).focus();
  await page.keyboard.press('Enter');
  await focusIs(input);
  await input.fill(citation);
  await input.press('Enter');
}

async function checkMobileComposer() {
  const engine = webKitOnly ? 'webkit' : 'chrome';
  const captures = '.scratch/sam77';
  await mkdir(captures, { recursive: true });
  const citation =
    'We bespreken eerst de gevolgen voor het onderzoeksteam. Daarna leggen we de besluiten per onderwerp vast, zodat ook iemand die later aansluit de afspraken kan terugvinden.';
  const message = 'Reactie met geopend toetsenbord.';

  // 160 effective CSS px also covers a 320 px screen at 200% zoom.
  for (const [width, height] of [
    [320, 390],
    [160, 410],
  ]) {
    const fixture = await state.owner('POST', '/v1/paginas', {
      project: 'a',
      status: 'gepubliceerd',
      titel: 'Werkafspraken op een mobiele kaart',
      tekst: `${citation}\n\n${'Ruimte voor het vervolg van de bespreking.\n\n'.repeat(12)}`,
    });
    assert.equal(fixture.status, 201);
    const target = '/b/' + fixture.body.id;
    const page = await openPage(
      state.cookies.deelnemerA,
      width,
      { hasTouch: true, isMobile: true },
      target,
    );
    const card = composer(page);
    const field = text(card);
    const paragraph = page.locator('#pagina-tekst-lezen p').first();
    assert.equal(await paragraph.innerText(), citation);
    await paragraph.scrollIntoViewIfNeeded();
    const layoutHeight = await page.evaluate(() => innerHeight);
    const offsetTop = 22;
    await field.evaluate(
      (field, { height, offsetTop }) => {
        // A software keyboard changes the visual viewport without resizing the
        // layout viewport. Let the real focus event drive that change in Playwright.
        field.addEventListener(
          'focus',
          () => {
            requestAnimationFrame(() => {
              const viewport = window.visualViewport;
              Object.defineProperties(viewport, {
                height: { value: height },
                offsetTop: { value: offsetTop },
              });
              viewport.dispatchEvent(new Event('resize'));
            });
          },
          { once: true },
        );
      },
      { height, offsetTop },
    );
    await selectRange(paragraph, citation.length);
    await selectionButton(page).tap();
    await focusIs(field);
    await page.waitForFunction((height) => visualViewport.height === height, height);
    assert.equal(await page.evaluate(() => innerHeight), layoutHeight);
    await page.keyboard.insertText(message);
    assert.equal(await field.inputValue(), message);
    const screenshot = (moment) =>
      page.screenshot({
        path: `${captures}/${engine}-${width}-${moment}.png`,
        clip: { x: 0, y: offsetTop, width, height },
      });
    await screenshot('typen');

    const geometry = await field.evaluate((field) => {
      const card = field.closest('[data-passage-panel]');
      const header = card.querySelector('.passage-kop');
      const panelBox = card.getBoundingClientRect();
      const headBox = header.getBoundingClientRect();
      const fieldBox = field.getBoundingClientRect();
      const style = getComputedStyle(field);
      const outlineWidth = parseFloat(style.outlineWidth);
      const outlineOffset = parseFloat(style.outlineOffset);
      const ring = Math.max(0, outlineWidth + outlineOffset);
      const viewport = window.visualViewport;
      return {
        cardFits:
          panelBox.left >= 0 &&
          panelBox.right <= viewport.width &&
          panelBox.top >= viewport.offsetTop &&
          panelBox.bottom <= viewport.offsetTop + viewport.height &&
          document.documentElement.scrollWidth === innerWidth,
        fieldGaps: [
          fieldBox.top - ring - headBox.bottom,
          panelBox.bottom - fieldBox.bottom - ring,
          fieldBox.left - ring - panelBox.left,
          panelBox.right - fieldBox.right - ring,
        ],
        outlined: style.outlineStyle === 'solid' && outlineWidth >= 2,
        singleStroke:
          style.boxShadow === 'none' &&
          style.outlineColor !== 'rgba(0, 0, 0, 0)' &&
          outlineWidth + outlineOffset === 0 &&
          style.borderColor === style.outlineColor,
        compact: fieldBox.height < 4 * parseFloat(style.lineHeight),
      };
    });
    assert.ok(geometry.cardFits, `${engine} ${width}: kaart past in het visuele venster`);
    assert.ok(
      geometry.outlined &&
        geometry.singleStroke &&
        geometry.compact &&
        geometry.fieldGaps.every((gap) => gap >= 4),
      `${engine} ${width}: compact veld met zichtbare focus en ruimte om de rand ${JSON.stringify(geometry)}`,
    );

    const excerpt = card.locator('blockquote');
    assert.equal(await excerpt.textContent(), citation);
    assert.equal(await card.locator('textarea:visible').count(), 1);
    assert.equal(await card.locator('#passage-citaat').inputValue(), citation);

    const originalScroll = await page.evaluate(() => scrollY);
    await excerpt.evaluate((excerpt) => {
      excerpt.closest('[data-passage-panel]').scrollTop = 0;
    });
    assert.ok(
      await excerpt.evaluate((excerpt) => {
        const range = document.createRange();
        range.selectNodeContents(excerpt);
        const header = excerpt.closest('[data-passage-panel]').querySelector('.passage-kop');
        return (
          range.getClientRects().length > 2 &&
          excerpt.scrollHeight <= excerpt.clientHeight + 1 &&
          excerpt.getBoundingClientRect().top - header.getBoundingClientRect().bottom >= 4
        );
      }),
      `${engine} ${width}: het meerregelige citaat heeft ruimte onder de kop en is volledig uitgeschreven`,
    );
    const [panelBox, headerBox, quoteBox] = await Promise.all([
      card.boundingBox(),
      card.locator('.passage-kop').boundingBox(),
      excerpt.boundingBox(),
    ]);
    // Playwright's mobile WebKit context has taps but no wheel or swipe API.
    const scrollCard = (delta) => card.evaluate((card, delta) => card.scrollBy(0, delta), delta);
    await scrollCard(quoteBox.y - headerBox.y - headerBox.height + 8);
    await page.waitForFunction(
      (excerpt) => {
        const header = excerpt.closest('[data-passage-panel]').querySelector('.passage-kop');
        const head = header.getBoundingClientRect();
        const quote = excerpt.getBoundingClientRect();
        return (
          quote.top < head.bottom &&
          quote.bottom > head.bottom &&
          [quote.left + 1, quote.right - 1].every((x) =>
            header.contains(document.elementFromPoint(x, head.bottom - 3)),
          )
        );
      },
      await excerpt.elementHandle(),
    );
    await screenshot('citaat');
    assert.equal(await page.evaluate(() => scrollY), originalScroll);
    await focusIs(field);

    const send = card.getByRole('button', { name: 'Start gesprek', exact: true });
    const sendBox = await send.boundingBox();
    const pastBottom = sendBox.y + sendBox.height - panelBox.y - panelBox.height + 8;
    if (pastBottom > 0) await scrollCard(pastBottom);
    await page.waitForFunction(
      (button) => {
        const card = button.closest('[data-passage-panel]');
        const header = card.querySelector('.passage-kop').getBoundingClientRect();
        const { top, bottom } = button.getBoundingClientRect();
        return top >= header.bottom && bottom <= card.getBoundingClientRect().bottom;
      },
      await send.elementHandle(),
    );
    assert.equal(await page.evaluate(() => scrollY), originalScroll);
    await checkButtons(
      card.getByRole('button'),
      `${engine} ${width} reactiekaart bij toetsenbord`,
      2,
    );
    await screenshot('plaatsen');
    const posted = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url() === local + target + '/passages',
    );
    await send.tap();
    assert.equal((await posted).status(), 303);
    await page.waitForURL(/#passage-\d+$/);
    const discussion = threadPanel(page, page.url().split('#passage-')[1]);
    await discussion.getByText(message, { exact: true }).waitFor();
    await closeButton(discussion).tap();
    await discussion.waitFor({ state: 'hidden' });
    await page.close();
    console.log(
      `${engine} ${width} × ${height}: reactiekaart bij gesimuleerde toetsenbordviewport akkoord.`,
    );
  }
}

async function checkPassages() {
  const page = await openPage(state.cookies.deelnemerA, 1280);
  const paragraph = page.locator('#pagina-tekst-lezen p').first();
  const projectLink = page.getByRole('link', { name: 'Project A', exact: true });
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab');
    if (await projectLink.evaluate((el) => el === document.activeElement)) break;
  }
  await focusIs(projectLink);
  const begin = page.getByText('Samen', { exact: true });
  const cursorStart = () =>
    begin.evaluate((el) => {
      const cursor = getSelection();
      return cursor.anchorNode === el.firstChild && cursor.anchorOffset === 0;
    });
  for (let i = 0; i < 300 && !(await cursorStart()); i++) await page.keyboard.press('ArrowRight');
  assert.ok(await cursorStart());
  await page.keyboard.down('Shift');
  for (let i = 0; i < quote.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  assert.equal(await page.evaluate(() => getSelection().toString()), quote);
  await selectionButton(page).waitFor();
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab');
    if (await selectionButton(page).evaluate((el) => el === document.activeElement)) break;
  }
  await focusIs(selectionButton(page));
  const beforeComposition = await readingLayout(page);
  await page.keyboard.press('Enter');
  await focusIs(text(composer(page)));
  assert.equal(await page.locator('#passage-citaat').inputValue(), quote);
  assert.deepEqual(await readingLayout(page), beforeComposition);
  await page.keyboard.press('Escape');
  assert.equal(await composer(page).isVisible(), false);
  const returnLink = page.locator('.passage-plek a[href="#passage-aanmaken"]');
  await focusIs(returnLink);
  for (let repeat = 0; repeat < 2; repeat++) {
    await selectWithMouse(page, paragraph, quote.length);
    await selectionButton(page).click();
    await focusIs(text(composer(page)));
    await page.keyboard.press('Escape');
    assert.equal(await returnLink.count(), 1);
    await focusIs(returnLink);
  }

  await selectWithMouse(page, paragraph, quote.length);
  const button = selectionButton(page);
  await button.waitFor();
  assert.equal(await page.evaluate(() => getSelection().toString()), quote);
  assert.ok(
    await button.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return (
        [...getSelection().getRangeAt(0).getClientRects()].every(
          (r) =>
            box.right <= r.left ||
            box.left >= r.right ||
            box.bottom <= r.top ||
            box.top >= r.bottom,
        ) &&
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight
      );
    }),
  );
  await page.keyboard.press('Escape');
  await button.waitFor({ state: 'hidden' });
  await page.evaluate(() => getSelection().removeAllRanges());
  await selectRange(page.locator('.wacht, .kop .merk').first(), 2);
  assert.equal(await button.isVisible(), false);
  await selectWithMouse(page, paragraph, quote.length);
  await button.waitFor();
  await page.evaluate(() => getSelection().removeAllRanges());
  await button.waitFor({ state: 'hidden' });
  await lookup(page, quote);
  await focusIs(text(composer(page)));

  const field = text(composer(page));
  await field.fill('Links @Proef rechts');
  await field.evaluate((el) => el.setSelectionRange(12, 12));
  await options(composer(page)).first().waitFor();
  assert.equal(await options(composer(page)).count(), 2);
  const overlay = await composer(page).locator('[data-mention-suggestions]').boundingBox();
  const fieldBounds = await field.boundingBox();
  assert.ok(overlay.x > fieldBounds.x);
  assert.ok(overlay.y > fieldBounds.y);
  await field.press('Enter');
  assert.match(await field.inputValue(), /\n/);
  await field.fill('Links @Proef rechts');
  await field.evaluate((el) => el.setSelectionRange(12, 12));
  await options(composer(page)).first().waitFor();
  await field.press('ArrowDown');
  await focusIs(field);
  assert.equal(await options(composer(page)).first().getAttribute('aria-selected'), 'true');
  await field.press('ArrowDown');
  assert.equal(await options(composer(page)).first().getAttribute('aria-selected'), 'false');
  assert.equal(await options(composer(page)).last().getAttribute('aria-selected'), 'true');
  await field.press('ArrowUp');
  await field.press('Enter');
  assert.equal(await field.inputValue(), 'Links @' + mentionName + ' rechts');
  assert.equal(await field.evaluate((el) => el.selectionStart), 7 + mentionName.length);
  assert.deepEqual(await mentionFields(composer(page)), [String(projectPerson.id)]);

  await field.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
  await field.press('Space');
  await field.press('@');
  await field.press('P');
  await options(composer(page)).first().click();
  assert.deepEqual(await mentionFields(composer(page)), [String(projectPerson.id)]);
  // Backspace within the second occurrence leaves the chosen first occurrence linked.
  await field.press('Backspace');
  assert.deepEqual(await mentionFields(composer(page)), [String(projectPerson.id)]);
  // A manually typed copy stays unlinked, even with two people of the same name.
  await field.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.insertText(' Handmatig @' + mentionName);
  assert.deepEqual(await mentionFields(composer(page)), [String(projectPerson.id)]);
  const draft = await field.inputValue();
  await page.keyboard.press('Escape');
  if (await composer(page).isVisible()) await page.keyboard.press('Escape');
  await lookup(page, quote);
  assert.equal(await field.inputValue(), draft);
  assert.deepEqual(await mentionFields(composer(page)), [String(projectPerson.id)]);
  const otherQuote = 'De laatste alinea op deze pagina.';
  await lookup(page, otherQuote);
  assert.equal(await page.locator('#passage-citaat').inputValue(), otherQuote);
  assert.equal(await field.inputValue(), '');
  assert.deepEqual(await mentionFields(composer(page)), []);
  await field.fill('Ander concept @Deelnemer');
  await options(composer(page)).getByText('@Deelnemer A', { exact: true }).click();
  await lookup(page, quote);
  assert.equal(await field.inputValue(), draft);
  assert.deepEqual(await mentionFields(composer(page)), [String(projectPerson.id)]);
  await lookup(page, otherQuote);
  assert.equal(await field.inputValue(), 'Ander concept @Deelnemer A');
  assert.deepEqual(await mentionFields(composer(page)), [String(state.people.deelnemerA.id)]);
  await lookup(page, quote);
  const posted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url() === local + path + '/passages',
  );
  await submit(composer(page));
  const result = await posted;
  assert.equal(result.status(), 303, await page.locator('.fout').allTextContents());
  await page.waitForURL(/#passage-\d+$/, { waitUntil: 'domcontentloaded' }).catch((error) => {
    console.error('Redirect:', result.headers().location, 'browser:', page.url());
    throw error;
  });

  const [thread] = (await state.asDeelnemerA('GET', api + '/passages')).body;
  const panel = threadPanel(page, thread.id);
  await panel.waitFor();
  await focusIs(panel.locator('h3'));
  assert.equal(thread.citaat, quote);
  assert.deepEqual(thread.reacties[0].vermeldingen, [{ id: projectPerson.id, naam: mentionName }]);
  assert.match(
    await panel.locator('.reacties .md').innerText(),
    /Links @Proef \*Naam\* \[team\] rechts/,
  );
  assert.equal(await panel.locator('.reacties .md strong').first().innerText(), '@' + mentionName);
  assert.equal(await panel.locator('.reacties .md em').first().innerText(), 'Naam');
  assert.equal(await panel.locator('.comment-mentions').count(), 0);
  await checkFloating(panel, 'margin');
  const [readerBox, panelBox] = await Promise.all([paragraph.boundingBox(), panel.boundingBox()]);
  assert.ok(panelBox.x > readerBox.x + readerBox.width);
  assert.ok(
    panelBox.y <= readerBox.y + readerBox.height && panelBox.y + panelBox.height > readerBox.y,
  );
  assert.equal((await citationMarks(page)).join(''), quote);
  assert.equal((await citationMarks(page, 'passage-actief')).join(''), quote);
  assert.equal(await paragraph.locator('strong').innerText(), 'Samen');
  await page.screenshot({ path: scratch + '/breed-marge.png' });

  const postedReply = panel.locator('.reacties .md');
  const threadLink = threadMarker(page, thread.id);
  for (const control of [postedReply, threadLink]) {
    await selectRange(paragraph, quote.length);
    await selectionButton(page).waitFor();
    await selectRange(control, 4);
    await selectionButton(page).waitFor({ state: 'hidden' });
  }
  await selectRange(paragraph, quote.length);
  await selectionButton(page).waitFor();
  await postedReply.evaluate((element) => {
    const end = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    getSelection().extend(end, 4);
  });
  await selectionButton(page).waitFor({ state: 'hidden' });

  const message = (await recipient('GET', '/v1/mijn-meldingen')).body.items.find(
    (item) => item.soort === 'passagegesprek.aangemaakt',
  );
  assert.ok(message);
  const permalink = (await recipient('POST', '/v1/mijn-meldingen/' + message.id + '/open', {})).body
    .url;
  assert.equal(permalink, path + '#passage-' + thread.id);
  assert.equal(
    (await state.as({ cookie: unmentioned })('GET', '/v1/mijn-meldingen')).body.items.length,
    0,
  );

  await lookup(page, quote);
  await focusIs(panel.locator('h3'));
  assert.equal(await composer(page).isVisible(), false);
  await text(panel).fill('Concept in het bestaande gesprek.');
  await closeButton(panel).click();
  const layout = await readingLayout(page);
  await paragraph.scrollIntoViewIfNeeded();
  await selectWithMouse(page, paragraph, quote.length);
  await selectionButton(page).waitFor();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => getSelection().toString()), quote);
  await clickCitation(page, quote);
  await focusIs(panel.locator('h3'));
  assert.deepEqual(await readingLayout(page), layout);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await focusIs(threadLink);
  assert.deepEqual(await citationMarks(page, 'passage-actief'), []);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await focusIs(threadLink);
  assert.equal(await threadLink.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
  assert.equal(await threadLink.and(page.getByRole('link', { name: /Samen lezen/ })).count(), 1);
  await page.keyboard.press('Enter');
  await focusIs(panel.locator('h3'));
  assert.equal(await text(panel).inputValue(), 'Concept in het bestaande gesprek.');
  await submit(panel);
  await panel.getByText('Concept in het bestaande gesprek.').waitFor();
  await page.close();

  const tocQuote = 'Passage bij de automatische inhoudsopgave.';
  const tocFixture = await state.owner('POST', '/v1/paginas', {
    project: 'a',
    status: 'gepubliceerd',
    titel: 'Proefpagina met inhoudsopgave',
    tekst: `## Eerste onderdeel\n\n${tocQuote}\n\n## Tweede onderdeel\n\nProeftekst.\n\n## Derde onderdeel\n\nProeftekst.\n\n## Vierde onderdeel\n\nProeftekst.`,
  });
  assert.equal(tocFixture.status, 201);
  const tocPage = await openPage(state.cookies.deelnemerA, 1120, {}, '/b/' + tocFixture.body.id);
  await tocPage.evaluate(() => document.fonts.ready);
  await tocPage.locator('#pagina-tekst-lezen .document-inhoud').waitFor();
  const tocPassage = tocPage.locator('#pagina-tekst-lezen p').filter({ hasText: tocQuote });
  const tocPanel = composer(tocPage);
  const tocLayouts = new Map();
  for (const width of [1536, 1120]) {
    await tocPage.setViewportSize({ width, height: 900 });
    tocLayouts.set(width, await readingLayout(tocPage));
  }
  await lookup(tocPage, tocQuote);
  async function checkTocLayout(width, placement) {
    await tocPage.setViewportSize({ width, height: 900 });
    await tocPanel.and(tocPage.locator(`[data-passage-placement="${placement}"]`)).waitFor();
    await checkFloating(tocPanel, placement);
    const [passageBox, discussionBox] = await Promise.all([
      tocPassage.boundingBox(),
      tocPanel.boundingBox(),
    ]);
    assert.deepEqual(await readingLayout(tocPage), tocLayouts.get(width));
    if (placement === 'margin') {
      assert.ok(discussionBox.x > passageBox.x + passageBox.width);
      const contentsBox = await tocPage
        .locator('#pagina-tekst-lezen .document-inhoud')
        .boundingBox();
      assert.ok(contentsBox.x + contentsBox.width < passageBox.x);
    }
    await tocPage.screenshot({ path: scratch + '/inhoudsopgave-' + width + '.png' });
  }
  await checkTocLayout(1120, 'overlay');
  await checkTocLayout(1536, 'margin');
  await checkTocLayout(1120, 'overlay');
  await closeButton(tocPanel).click();
  assert.deepEqual(await readingLayout(tocPage), tocLayouts.get(1120));
  await tocPage.close();

  const mobile = await openPage(mentioned, 320, { hasTouch: true, isMobile: true }, permalink);
  const mobileThread = threadPanel(mobile, thread.id);
  await mobileThread.waitFor();
  const passage = mobile.locator('#pagina-tekst-lezen p').first();
  await checkFloating(mobileThread, 'overlay');
  await mobile.screenshot({ path: scratch + '/smal-320.png' });
  const mobileLayout = await readingLayout(mobile);
  await closeButton(mobileThread).tap();
  assert.deepEqual(await readingLayout(mobile), mobileLayout);
  await selectRange(passage, quote.length);
  await selectionButton(mobile).tap();
  await focusIs(mobileThread.locator('h3'));
  assert.deepEqual(await readingLayout(mobile), mobileLayout);
  await text(mobileThread).fill('Tik @Deelnemer');
  await options(mobileThread).getByText('@Deelnemer A', { exact: true }).tap();
  assert.equal(await text(mobileThread).inputValue(), 'Tik @Deelnemer A');
  await text(mobileThread).press('Backspace');
  assert.deepEqual(await mentionFields(mobileThread), []);
  const mobileDraft = await text(mobileThread).inputValue();
  const mobileScroll = await mobile.evaluate(() => scrollY);
  const mobileMarker = threadMarker(mobile, thread.id);
  await mobile.touchscreen.tap(...(await afterCitationPoint(passage)));
  await mobileThread.waitFor({ state: 'hidden' });
  assert.equal(await mobile.evaluate(() => scrollY), mobileScroll);
  assert.ok(await mobileMarker.evaluate((el) => el !== document.activeElement));
  await mobileMarker.tap();
  assert.equal(await text(mobileThread).inputValue(), mobileDraft);
  await mobile.close();

  const { body: current } = await state.asDeelnemerA('GET', api);
  async function createThread(citaat, tekst, versie = current.gewijzigd) {
    const result = await state.asBeheerderA('POST', api + '/passages', { citaat, tekst, versie });
    assert.equal(result.status, 201);
    return result.body.id;
  }
  const duplicated = await createThread('Tekst die twee keer voorkomt.', 'Dubbel citaat');
  const first = await createThread('Een passage met twee gesprekken.', 'Eerste gesprek');
  const second = await createThread('Een passage met twee gesprekken.', 'Tweede gesprek');
  const table = await createThread('Unieke tabelcel', 'Gesprek bij een tabel');
  const tableLink = `${path}#passage-${table}`;
  const linkedReply = await state.asBeheerderA('POST', api + '/passages/' + second + '/reacties', {
    tekst: `[Verder bij de tabel](${tableLink})`,
  });
  assert.equal(linkedReply.status, 201);
  await createThread(projectText, 'Gesprek over de gewone link');
  const long = await createThread(otherQuote, 'Een gesprek met veel antwoorden');
  for (let number = 1; number <= 18; number++) {
    const reply = await state.asBeheerderA('POST', api + '/passages/' + long + '/reacties', {
      tekst: `Antwoord ${number}. Controleer of ook dit bericht en het reactieveld leesbaar blijven bij een lang gesprek.`,
    });
    assert.equal(reply.status, 201);
  }
  const context = await openPage(state.cookies.beheerderA, 1024);
  assert.equal(await threadMarker(context, duplicated).count(), 0);
  assert.ok(!(await citationMarks(context)).includes('Tekst die twee keer voorkomt.'));
  const secondOccurrence = context
    .getByText('Tekst die twee keer voorkomt.', { exact: true })
    .nth(1);
  await selectRange(secondOccurrence, (await secondOccurrence.innerText()).length);
  await selectionButton(context).click();
  // A fresh selection cannot establish the location of an older ambiguous thread.
  await checkFloating(composer(context), 'overlay');
  assert.equal(await threadPanel(context, duplicated).isVisible(), false);
  assert.ok(
    await secondOccurrence.evaluate((element) => {
      const ranges = [...CSS.highlights.get('passage-actief')];
      return ranges.length === 1 && element.contains(ranges[0].commonAncestorContainer);
    }),
  );
  await lookup(context, 'Een passage met twee gesprekken.');
  const chooser = choicePanel(context);
  for (const id of [first, second])
    assert.equal(await chooser.locator(`a[href="#passage-${id}"]`).count(), 1);
  await closeButton(chooser).click();

  const sharedSlot = context.locator(
    '#pagina-tekst-lezen p:has-text("Een passage met twee gesprekken.") + .passage-plek',
  );
  const counter = sharedSlot.getByRole('button', { name: counterName, exact: true });
  assert.equal(await sharedSlot.locator('.passage-verwijzing:visible').count(), 1);
  const counterBox = await counter.boundingBox();
  assert.ok(counterBox.width >= 44 && counterBox.height >= 44);
  assert.ok(counterBox.width < 2 * counterBox.height);
  await counter.focus();
  await context.keyboard.press('Enter');
  await focusIs(chooser.locator('h3'));
  await chooser.getByRole('link', { name: /Eerste gesprek/ }).click();
  const firstPanel = threadPanel(context, first);
  await firstPanel.waitFor();
  await context.keyboard.press('Escape');
  await firstPanel.waitFor({ state: 'hidden' });
  await focusIs(counter);
  await context.screenshot({ path: scratch + '/gespreksteller.png' });

  await clickCitation(context, 'Een passage met twee gesprekken.');
  await chooser.waitFor();
  await checkFloating(chooser, 'overlay');
  await context.screenshot({ path: scratch + '/meerdere-gesprekken.png' });
  await chooser.getByRole('link', { name: /Tweede gesprek/ }).click();
  await threadPanel(context, second).waitFor();
  await chooser.waitFor({ state: 'hidden' });
  assert.equal(await threadPanel(context, first).isVisible(), false);
  assert.equal(
    await context.locator(`.md-tabel + .passage-plek a[href="#passage-${table}"]`).count(),
    1,
  );

  const secondPanel = threadPanel(context, second);
  const reply = text(secondPanel);
  let release;
  let received;
  const started = new Promise((resolve) => {
    received = resolve;
  });
  const parked = new Promise((resolve) => {
    release = resolve;
  });
  await context.route('**/vermeldingen?q=Be&links=1', async (route) => {
    received();
    await parked;
    await route
      .fulfill({ json: [{ id: state.people.beheerderA.id, naam: 'Beheerder A' }] })
      .catch(() => {});
  });
  await reply.fill('@Be');
  await started;
  await reply.evaluate((el) => el.setSelectionRange(0, 0));
  await reply.press('X');
  release();
  await reply.press('Enter');
  assert.equal(await reply.inputValue(), 'X\n@Be');
  assert.equal(await options(secondPanel).count(), 0);

  const tablePanel = threadPanel(context, table);
  const tableMarker = threadMarker(context, table);
  await secondPanel.getByRole('link', { name: 'Verder bij de tabel', exact: true }).click();
  await tablePanel.waitFor();
  assert.equal(context.url(), local + tableLink);
  assert.equal(await secondPanel.isVisible(), false);
  assert.ok(
    await tablePanel.evaluate(
      (panel, marker) => panel.parentElement === marker.closest('.passage-plek'),
      await tableMarker.elementHandle(),
    ),
  );
  await context.keyboard.press('Escape');
  await tablePanel.waitFor({ state: 'hidden' });
  await focusIs(tableMarker);
  assert.ok(await tableMarker.isVisible());

  await clickCitation(context, 'Unieke tabelcel');
  await tablePanel.waitFor();
  assert.equal(await secondPanel.isVisible(), false);
  assert.equal(await context.locator('[data-passage-panel]:visible').count(), 1);
  assert.deepEqual(await citationMarks(context, 'passage-actief'), ['Unieke tabelcel']);
  await closeButton(tablePanel).click();
  const contextParagraph = context.locator('#pagina-tekst-lezen p').first();
  await contextParagraph.scrollIntoViewIfNeeded();
  await context.mouse.click(...(await afterCitationPoint(contextParagraph)));
  assert.equal(await context.locator('[data-passage-panel]:visible').count(), 0);
  assert.ok((await citationMarks(context)).includes(projectText));
  await context
    .locator('#pagina-tekst-lezen')
    .getByRole('link', { name: projectText, exact: true })
    .click();
  await context.waitForURL(/\/p\/a$/);
  await context.close();
  console.log('Exacte citaten, actieve markering, keuze tussen gesprekken en focus akkoord.');

  for (const width of [320, 160]) {
    const narrow = await openPage(state.cookies.beheerderA, width, {
      viewport: { width, height: width === 160 ? 450 : 900 },
      hasTouch: true,
      isMobile: true,
    });
    await narrow.getByRole('button', { name: counterName, exact: true }).tap();
    const choices = choicePanel(narrow);
    await checkFloating(choices, 'overlay');
    await checkButtons(choices.getByRole('link'), 'Gesprekskeuze ' + width, 2);
    await narrow.screenshot({ path: `${scratch}/keuzerijen-${width}.png` });
    const row = choices.getByRole('link', { name: /Tweede gesprek/ });
    await row.locator('.meta').tap();
    await threadPanel(narrow, second).waitFor();
    await narrow.close();
  }
  console.log('Keuzerijen inclusief metadata bedienbaar op 320 en 160 CSS-pixels.');

  const longPage = await openPage(state.cookies.beheerderA, 320, {
    viewport: { width: 320, height: 660 },
    hasTouch: true,
    isMobile: true,
  });
  const longPanel = threadPanel(longPage, long);
  const longMarker = threadMarker(longPage, long);
  const markerBox = await longMarker.boundingBox();
  assert.ok(markerBox.width >= 44 && markerBox.height >= 44);
  await longMarker.tap();
  await checkFloating(longPanel, 'overlay');
  const articleScroll = await longPage.evaluate(() => scrollY);
  const openedLayout = await readingLayout(longPage);
  const lastReply = longPanel.getByText(/^Antwoord 18\./);
  await longPage.screenshot({ path: scratch + '/lang-gesprek-320-begin.png' });
  const { x, y, width, height } = await longPanel.boundingBox();
  const distance = await lastReply.evaluate((reply) => {
    const header = reply.closest('[data-passage-panel]').querySelector('.passage-kop');
    return reply.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 12;
  });
  assert.ok(distance > 0);
  await longPage.mouse.move(x + width / 2, y + height / 2);
  await longPage.mouse.wheel(0, distance);
  await longPage.waitForFunction(
    (reply) => {
      const panel = reply.closest('[data-passage-panel]');
      const header = panel.querySelector('.passage-kop').getBoundingClientRect();
      const { top, bottom } = reply.getBoundingClientRect();
      return top >= header.bottom && bottom <= panel.getBoundingClientRect().bottom;
    },
    await lastReply.elementHandle(),
  );
  assert.equal(await longPage.evaluate(() => scrollY), articleScroll);
  await focusIs(longPanel.locator('h3'));
  await longPage.keyboard.press('Tab');
  await focusIs(closeButton(longPanel));
  for (const link of await longPanel
    .getByRole('link', { name: 'Link kopiëren', exact: true })
    .all()) {
    await longPage.keyboard.press('Tab');
    await focusIs(link);
  }
  await longPage.keyboard.press('Tab');
  await focusIs(text(longPanel));
  await text(longPanel).fill('Reactie bereikbaar in lang gesprek');
  await longPage.keyboard.press('Tab');
  const send = longPanel.getByRole('button', { name: 'Reactie plaatsen' });
  await focusIs(send);
  assert.ok(
    await send.evaluate((button) => {
      const panel = button.closest('[data-passage-panel]');
      const header = panel.querySelector('.passage-kop').getBoundingClientRect();
      const { top, bottom } = button.getBoundingClientRect();
      return top >= header.bottom && bottom <= panel.getBoundingClientRect().bottom;
    }),
  );
  await send.tap({ trial: true });
  await checkButtons(
    longPanel.locator('.passage-sluiten, .knoppen button, [data-passage-message] button'),
    'Lang gesprek 320',
    4,
  );
  await longPage.screenshot({ path: scratch + '/lang-gesprek-320-reactie.png' });
  await closeButton(longPanel).tap();
  await longPanel.waitFor({ state: 'hidden' });
  assert.deepEqual(await readingLayout(longPage), openedLayout);
  await focusIs(longMarker);
  await longPage.close();
  console.log('Lang gesprek bereikbaar binnen het paneel op 320 CSS-pixels.');

  for (const width of [1280, 320, 160]) {
    for (const target of [path, '/t/' + state.ids.taakBeheerA]) {
      const screen = await openPage(state.cookies.beheerderA, width, {}, target);
      const field = screen.locator('.mention-surface #reactie-tekst');
      const fits = await field.evaluate((el) => {
        const available = el.closest('form').getBoundingClientRect().width;
        const limit = parseFloat(getComputedStyle(el).maxInlineSize);
        return Math.abs(el.getBoundingClientRect().width - Math.min(available, limit)) < 1;
      });
      assert.ok(fits, `Reactieveld benut beschikbare breedte op ${target} bij ${width} CSS-pixels`);
      await screen.close();
    }
  }

  const comments = await openPage(state.cookies.deelnemerA, 320);
  const form = comments.locator('#reacties form[data-mention-editor]');
  const textarea = text(form);
  await textarea.fill('Kijk op de volgende regel:\n  @Gepub');
  const pages = options(form);
  await pages.getByText('@Gepubliceerd in A', { exact: false }).waitFor();
  assert.deepEqual(await form.locator('.mention-group-label').allTextContents(), [
    'Pagina’s en taken',
  ]);
  const bounds = await textarea.boundingBox();
  const popup = await form.locator('[data-mention-suggestions]').boundingBox();
  assert.ok(popup.y > bounds.y && popup.y < bounds.y + bounds.height);
  assert.ok(popup.x >= 0 && popup.x + popup.width <= 320);
  await form
    .locator('[data-mention-suggestions]')
    .screenshot({ path: scratch + '/vermelding-links-320.png' });
  await pages.getByText('@Gepubliceerd in A', { exact: false }).click();
  assert.equal(await form.locator('.mention-mirror mark').innerText(), '@Gepubliceerd in A');
  await textarea.press('End');
  await comments.keyboard.insertText(' en @Taak');
  await pages.getByText('@Taak voor beheerder A', { exact: false }).click();
  assert.deepEqual(await mentionFields(form), []);
  await form.getByRole('button', { name: 'Reactie plaatsen' }).click();
  await comments.waitForURL(/#reacties$/);
  const last = comments.locator('#reacties .reacties li').last();
  assert.equal(
    await last.getByRole('link', { name: '@Gepubliceerd in A' }).getAttribute('href'),
    path,
  );
  assert.equal(
    await last.getByRole('link', { name: '@Taak voor beheerder A' }).getAttribute('href'),
    '/t/' + state.ids.taakBeheerA,
  );
  assert.equal(
    await comments.locator('#reacties').evaluate((el) => getComputedStyle(el).outlineStyle),
    'none',
  );
  await comments.close();

  for (const [locale, peopleLabel, linksLabel] of [
    ['nl', 'Personen', 'Pagina’s en taken'],
    ['en', 'People', 'Pages and tasks'],
    ['de', 'Personen', 'Seiten und Aufgaben'],
    ['it', 'Persone', 'Pagine e attività'],
  ]) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session } = await state.login({
      sub: 'sub-beheer-a',
      email: state.people.beheerderA.email,
      email_verified: true,
      locale,
    });
    for (const width of [1280, 320, 160]) {
      const screen = await openPage(session, width, {}, permalink);
      const discussion = screen.locator('#passage-' + thread.id);
      await screen.evaluate(() => document.fonts.ready);
      const actions = discussion.locator(
        '.passage-sluiten, .knoppen button, [data-passage-message] button:not([role=option])',
      );
      await checkButtons(actions, locale + ' acties ' + width, 4);
      const close = actions.first();
      const base = await close.evaluate((el) => getComputedStyle(el).backgroundColor);
      await close.hover();
      assert.notEqual(await close.evaluate((el) => getComputedStyle(el).backgroundColor), base);
      const before = await close.evaluate((el) => getComputedStyle(el).transform);
      const box = await close.boundingBox();
      await screen.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await screen.mouse.down();
      assert.notEqual(await close.evaluate((el) => getComputedStyle(el).transform), before);
      await screen.mouse.move(0, 0);
      await screen.mouse.up();
      await text(discussion).fill('@');
      const candidates = options(discussion);
      await candidates.first().waitFor();
      await checkButtons(candidates, locale + ' namen ' + width, 4);
      const suggestions = discussion.getByRole('listbox');
      assert.deepEqual(await suggestions.locator('.mention-group-label').allTextContents(), [
        peopleLabel,
      ]);
      await text(discussion).fill('@Be');
      const links = suggestions.getByRole('group', { name: linksLabel, exact: true });
      await links.waitFor();
      assert.deepEqual(await suggestions.locator('.mention-group-label').allTextContents(), [
        peopleLabel,
        linksLabel,
      ]);
      await checkButtons(candidates, locale + ' gegroepeerde suggesties ' + width, 2);
      const people = suggestions.getByRole('group', { name: peopleLabel, exact: true });
      assert.ok(await suggestions.evaluate((el) => el.scrollWidth <= el.clientWidth));
      if (locale === 'nl' || width === 160) {
        await suggestions.screenshot({ path: `${scratch}/namen-${locale}-${width}.png` });
      }
      await text(discussion).press('ArrowDown');
      assert.equal(await candidates.first().getAttribute('aria-selected'), 'true');
      const peopleCount = await people.getByRole('option').count();
      for (let i = 0; i < peopleCount; i++) await text(discussion).press('ArrowDown');
      const firstLink = links.getByRole('option').first();
      assert.equal(await firstLink.getAttribute('aria-selected'), 'true');
      assert.equal(
        await text(discussion).getAttribute('aria-activedescendant'),
        await firstLink.getAttribute('id'),
      );
      await text(discussion).press('ArrowUp');
      assert.equal(await people.getByRole('option').last().getAttribute('aria-selected'), 'true');
      assert.equal(
        await text(discussion).evaluate((el) => getComputedStyle(el).outlineStyle),
        'solid',
      );
      if (width === 160) {
        await discussion.locator('.knoppen').screenshot({
          path: scratch + '/status-' + locale + '-160.png',
        });
      }
      await text(discussion).press('Escape');
      assert.equal(await discussion.isVisible(), true);
      await text(discussion).blur();
      const snippet = screen.locator('#pagina-tekst-lezen p').first();
      await snippet.scrollIntoViewIfNeeded();
      await selectRange(snippet, quote.length);
      await selectionButton(screen).waitFor();
      await checkButtons(selectionButton(screen), locale + ' selectie ' + width, 1);
      await screen.keyboard.press('Escape');
      if (width === 160)
        await discussion.screenshot({ path: scratch + '/acties-' + locale + '-160.png' });
      await screen.close();
      console.log(locale, width, 'CSS px: labels, positie, drukfeedback en focus akkoord');
    }
  }

  state.at(new Date(+state.now() + 60_000).toISOString());
  await state.owner('PATCH', api, { tekst: 'De nieuwe proefversie.' });
  const { session: plainSession } = await state.login({
    sub: 'sub-beheer-a',
    email: state.people.beheerderA.email,
    email_verified: true,
    locale: 'nl',
  });
  const revised = await openPage(plainSession, 320, {}, permalink);
  const previous = threadPanel(revised, thread.id);
  await previous.waitFor();
  assert.match(await previous.innerText(), /Dit citaat komt uit een eerdere versie/);
  await checkFloating(previous, 'overlay');
  await previous.locator('[data-passage-warning]').waitFor();
  assert.deepEqual(await citationMarks(revised), []);
  await revised.close();

  const plain = await openPage(plainSession, 320, { javaScriptEnabled: false }, permalink);
  const old = plain.locator('#passage-' + thread.id);
  assert.match(await old.innerText(), /Dit citaat komt uit een eerdere versie/);
  assert.equal(await old.locator('.reacties .md strong').first().innerText(), '@' + mentionName);
  await opener(plain).click();
  const search = plain.locator('[name=vermeldzoekterm][type=text]');
  await search.fill('Deelnemer');
  await search.press('Enter');
  await plain.locator('#passage-citaat').fill('De nieuwe proefversie.');
  await composer(plain)
    .locator('select[name=vermeldingen]')
    .selectOption(String(state.people.deelnemerA.id));
  await text(composer(plain)).fill('Zonder JavaScript');
  await submit(composer(plain));
  await plain.waitForURL(/#passage-\d+$/);
  assert.equal(
    await plain.locator('[data-passage-panel] .comment-mentions strong').last().innerText(),
    '@Deelnemer A',
  );
  for (const value of ['opgelost', 'open', 'gearchiveerd']) {
    await old.locator('button[value="' + value + '"]').click();
    await plain.waitForLoadState();
  }
  await plain.waitForURL(/\?archief=1#passage-\d+$/);
  assert.ok(await old.isVisible());
  assert.equal(await old.locator('form[action$="/reacties"]').count(), 0);
  await plain.close();
  console.log(
    'Selectie via muis, tekstcursor en touch-tap, archief, fallback, inbox en vermeldingen akkoord.',
  );
}

async function checkListMarkers() {
  const first =
    'Het eerste bespreekpunt heeft een lang citaat dat bij een smalle leeskolom over meerdere regels loopt.';
  const second = 'Het vierde bespreekpunt heeft een eigen reactie.';
  const list = [
    `- ${first} Lees de [bron](/p/a).`,
    '- Tweede bespreekpunt zonder reactie.',
    '- Derde bespreekpunt zonder reactie.',
    '- ' + second,
    ...Array.from({ length: 12 }, (_, i) => `- Achtergrond bij punt ${i + 1}.`),
  ].join('\n');

  for (const withContents of [false, true]) {
    const fixture = await state.owner('POST', '/v1/paginas', {
      project: 'a',
      status: 'gepubliceerd',
      titel: 'Proefpagina met een lange lijst',
      tekst: withContents
        ? `## Bespreekpunten\n\n${list}\n\n## Achtergrond\n\n## Bronnen\n\n## Vervolg`
        : list,
    });
    assert.equal(fixture.status, 201);
    const fixtureApi = '/v1/paginas/' + fixture.body.id;
    const versie = (await state.owner('GET', fixtureApi)).body.gewijzigd;
    const markers = [];
    for (const [index, citaat] of withContents
      ? [
          [0, first],
          [3, second],
        ]
      : [[0, first]]) {
      const thread = await state.asBeheerderA('POST', fixtureApi + '/passages', {
        citaat,
        tekst: 'Een reactie voor de plaatsingsproef.',
        versie,
      });
      assert.equal(thread.status, 201);
      markers.push([thread.body.id, index]);
    }

    const page = await openPage(
      state.cookies.beheerderA,
      1360,
      { hasTouch: true },
      '/b/' + fixture.body.id,
    );
    await page.evaluate(() => document.fonts.ready);
    const listItems = page.locator('#pagina-tekst-lezen ul:not(.document-inhoud ul) > li');
    const sourceLink = listItems.first().getByRole('link', { name: 'bron' });
    assert.equal(
      await sourceLink.evaluate((link) => getComputedStyle(link).textDecorationLine),
      'underline',
    );

    for (const width of [1360, 650, 320, 160, 1360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      for (const [id, index] of markers) {
        const marker = threadMarker(page, id);
        const item = listItems.nth(index);
        const cite = await item.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const firstLine = [...range.getClientRects()].find((rect) => rect.width && rect.height);
          return {
            line: firstLine.top + firstLine.height / 2,
            right: element.getBoundingClientRect().right,
          };
        });
        const box = await marker.boundingBox();
        const label = `Lijstballon ${id} op ${width} CSS-pixels`;
        assert.ok(box && Math.abs(box.y + box.height / 2 - cite.line) < 2, label);
        assert.ok(
          box.x >= cite.right && box.x + box.width <= width,
          `${label}: knop ${box.x}–${box.x + box.width}, tekst eindigt op ${cite.right}`,
        );
        assert.ok(box.width >= 44 && box.height >= 44, label);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (width === 1360 || width === 320) {
        await listItems.first().scrollIntoViewIfNeeded();
        await page.screenshot({
          path: `${scratch}/lijstballonnen-${webKitOnly ? 'webkit' : 'chrome'}-${withContents ? 'inhoud-' : ''}${width}.png`,
        });
      }
    }
    const [id] = markers.at(-1);
    const marker = threadMarker(page, id);
    await marker.focus();
    await page.keyboard.press('Enter');
    const panel = threadPanel(page, id);
    await focusIs(panel.locator('h3'));
    await page.keyboard.press('Escape');
    await focusIs(marker);
    await sourceLink.click();
    await page.waitForURL(/\/p\/a$/);
    await page.close();
  }
  console.log(
    'Ballonnen volgen hun citaat in een lange lijst, ook met inhoudsopgave en na herschalen.',
  );
}

try {
  if (!webKitOnly) await checkPassages();
  await checkListMarkers();
  await checkMobileComposer();
} finally {
  server.close();
  await browser.close();
}
