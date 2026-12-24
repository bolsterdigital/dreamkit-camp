import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// Webproef for SAM-58 and SAM-66: mentioning someone in a comment under a task and under a page,
// in Chrome. For both, with the script
// at 375 px (phone), 1280 px (desktop), 320 px and 160 px (320 px at 200% zoom), in all four
// languages: `@` opens the suggestions, every name is a whole button of at least 44 × 44 px
// inside the screen with no word broken, no horizontal overflow, and the arrow keys move both
// the selection and the visible focus ring. Enter puts the name in the text; since SAM-68 the
// comment is stored with the name in bold, the posted comment shows it inline in bold without a
// second Vermeldingen line, and the API has the mention. Without the script the list of names
// does the same, and the posted comment shows the name on a line of its own (SAM-93). Under a
// page in concept (SAM-59) the form has no names and one line says mentioning waits for
// publishing, inside the screen in all four languages at 375 and 160 px. Under a page the
// comment form sits below the passage conversations, which have mention editors of their own:
// the checks name the comment form by its action. Screenshots go to the folder given as
// argument, those of the page with the prefix `pagina-`. Runs in CI (SAM-89).
// Run with Node 22 and Chrome: node scripts/verifieer-reactievermeldingen.mjs [map]
const out = process.argv[2] ?? '.scratch/vermeldingen';
await mkdir(out, { recursive: true });

const state = await twoProjects();
const { taakA, gepubliceerdA } = state.ids;
// A long name: the suggestion has to wrap on word boundaries at 160 px.
const langeNaam = 'Collega met een lange achternaam Vandersteen-Oudshoorn';
const collega = (
  await state.owner('POST', '/v1/personen', { naam: langeNaam, email: 'collega@example.org' })
).body;
await state.owner('PUT', '/v1/projecten/a/leden/' + collega.id, { rol: 'deelnemer' });
const beheerder = state.people.beheerderA;
// The two places with a comment field that mentions: a task (SAM-58) and a page (SAM-66).
const doelen = [
  { naam: 'taak', prefix: '', path: '/t/' + taakA, api: '/v1/taken/' + taakA },
  {
    naam: 'pagina',
    prefix: 'pagina-',
    path: '/b/' + gepubliceerdA,
    api: '/v1/paginas/' + gepubliceerdA,
  },
];
const laatste = async (doel) => (await state.owner('GET', doel.api)).body.reacties.at(-1);
// The comment form, by its action: a page also has passage editors with data-mention-editor.
// An answer under the question of a task lands on who has the task now (SAM-141).
const naPlaatsen = (doel) => (url) =>
  url.pathname === doel.path && ['#reacties', '#beurt'].includes(url.hash);
const COMMENT_FORM = 'form[data-mention-editor][action$="/reacties"]';

const browser = await chromium.launch({ channel: 'chrome', headless: true });

// The in-memory app behind a loopback server, with this run's session and the public origin,
// so forms post, redirect and fetch as they do on camp.dreamkit.eu.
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

async function open(session, width, javaScriptEnabled, at) {
  browserSession = session;
  const page = await browser.newPage({ viewport: { width, height: 900 }, javaScriptEnabled });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  const response = await page.goto(local + at);
  assert.equal(response.status(), 200);
  await page.evaluate(() => document.fonts.ready);
  return { page, errors };
}

/** Every visible button whole and in the screen, at least 44 × 44, no word broken inside. */
const fits = (page, selector) =>
  page.evaluate((selector) => {
    const failures = [];
    let count = 0;
    for (const button of document.querySelectorAll(selector)) {
      const box = button.getBoundingClientRect();
      if (!box.width) continue;
      count++;
      if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth)
        failures.push({ label: button.textContent.trim(), box: box.toJSON() });
      const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node = text.nextNode(); node; node = text.nextNode())
        // A double name may break after its hyphen; a break inside a part is a failure.
        for (const word of node.textContent.matchAll(/[^\s-]+-?/g)) {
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
            failures.push({ label: button.textContent.trim(), word: word[0] });
        }
    }
    return { count, failures, scroll: document.documentElement.scrollWidth };
  }, selector);

const ring = (option) =>
  option.evaluate((el) => {
    const style = getComputedStyle(el);
    return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
  });

try {
  for (const doel of doelen)
    for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
      state.at(new Date(+state.now() + 60_000).toISOString());
      const { session } = await state.login({
        sub: 'sub-deel-a',
        email: 'deel-a@example.org',
        email_verified: true,
        locale,
      });
      assert.ok(session);
      for (const width of [375, 1280, 320, 160]) {
        const label = `${doel.naam} ${locale} ${width}px`;
        const { page, errors } = await open(session, width, true, doel.path);
        const form = page.locator(COMMENT_FORM);
        const text = form.locator('#reactie-tekst');
        assert.equal(await form.locator('[data-mention-hint]').isVisible(), true, label);
        await text.click();
        await text.pressSequentially('Kun jij hier naar kijken, @');
        const suggestions = form.locator('[data-mention-suggestions]');
        await suggestions.waitFor({ state: 'visible' });
        const options = suggestions.locator('[role="option"]');
        assert.deepEqual(await options.allInnerTexts(), [
          '@Beheerder A',
          '@' + langeNaam,
          '@Deelnemer A',
        ]);
        const metrics = await fits(page, `${COMMENT_FORM} .knop`);
        assert.equal(metrics.count, 4, label + ': drie namen en de knop');
        assert.deepEqual(metrics.failures, [], label);
        assert.equal(metrics.scroll, width, label);

        // Arrow keys: the selection and the ring move together, the previous one loses both.
        await text.press('ArrowDown');
        assert.equal(await options.nth(0).getAttribute('aria-selected'), 'true', label);
        assert.equal(await ring(options.nth(0)), true, label);
        await text.press('ArrowDown');
        assert.equal(await options.nth(1).getAttribute('aria-selected'), 'true', label);
        assert.equal(await options.nth(0).getAttribute('aria-selected'), 'false', label);
        assert.equal(await ring(options.nth(1)), true, label);
        assert.equal(await ring(options.nth(0)), false, label);
        assert.equal(
          await text.getAttribute('aria-activedescendant'),
          await options.nth(1).getAttribute('id'),
          label,
        );
        if (locale === 'nl' || (locale === 'de-CH' && width === 160))
          await page.screenshot({
            path: `${out}/${doel.prefix}${locale}-${width}-dropdown.png`,
            fullPage: false,
          });

        await text.press('Enter');
        await suggestions.waitFor({ state: 'hidden' });
        assert.equal(await text.inputValue(), 'Kun jij hier naar kijken, @' + langeNaam, label);
        await text.pressSequentially('?');
        if (locale === 'nl' && (width === 375 || width === 1280)) {
          await Promise.all([
            page.waitForURL(naPlaatsen(doel)),
            form.locator('button[type="submit"]').click(),
          ]);
          const reactie = await laatste(doel);
          // SAM-68: the chosen name is stored in bold, with Markdown punctuation escaped.
          assert.equal(
            reactie.tekst.replaceAll('\\', ''),
            `Kun jij hier naar kijken, **@${langeNaam}**?`,
            label,
          );
          assert.deepEqual(reactie.vermeldingen, [{ id: collega.id, naam: langeNaam }], label);
          const geplaatst = page.locator(`#reactie-${reactie.id}`);
          assert.equal(
            await geplaatst.locator('.md strong').innerText(),
            '@' + langeNaam,
            label + ': naam vet in de tekst',
          );
          assert.equal(
            await geplaatst.locator('.comment-mentions').count(),
            0,
            label + ': geen tweede regel',
          );
          await geplaatst.screenshot({
            path: `${out}/${doel.prefix}${locale}-${width}-geplaatst.png`,
          });
        }
        assert.deepEqual(errors, [], label);
        console.log(label, 'dropdown past, pijltjes en Enter werken');
        await page.close();
      }
    }

  // Without the script: the list of names, then post.
  const { session } = await state.login({
    sub: 'sub-deel-a',
    email: 'deel-a@example.org',
    email_verified: true,
    locale: 'nl',
  });
  for (const doel of doelen) {
    const { page } = await open(session, 375, false, doel.path);
    const select = page.locator('#reactie-vermeldingen');
    assert.equal(await select.isVisible(), true);
    await select.selectOption(String(beheerder.id));
    await page.locator('#reactie-tekst').fill('Zonder script: graag een blik.');
    await page
      .locator(COMMENT_FORM)
      .screenshot({ path: `${out}/${doel.prefix}nl-375-zonder-script.png` });
    await Promise.all([
      page.waitForURL(naPlaatsen(doel)),
      page.locator(`${COMMENT_FORM} button[type="submit"]`).click(),
    ]);
    const reactie = await laatste(doel);
    assert.deepEqual(reactie.vermeldingen, [{ id: beheerder.id, naam: 'Beheerder A' }]);
    // SAM-68, SAM-93: a mention that only comes from the list is not in the text, so the
    // posted comment shows it on a line of its own.
    const geplaatst = page.locator(`#reactie-${reactie.id}`);
    const regel = geplaatst.locator('.comment-mentions');
    assert.equal(await regel.isVisible(), true, doel.naam + ' zonder script: regel zichtbaar');
    assert.equal((await regel.innerText()).trim(), '@Beheerder A', doel.naam + ' zonder script');
    await geplaatst.screenshot({ path: `${out}/${doel.prefix}nl-375-zonder-script-geplaatst.png` });
    console.log(doel.naam, 'nl 375px zonder script: keuze uit de lijst geplaatst en zichtbaar');
    await page.close();
  }

  // SAM-59: a task under a page in concept, as its beheerder. No names, one line instead.
  const onderConcept = (
    await state.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Taak onder een concept',
      pagina: state.ids.conceptA,
    })
  ).body.id;
  const regels = {
    nl: 'Iemand vermelden kan zodra de pagina gepubliceerd is.',
    'en-GB': 'You can mention someone once the page is published.',
    'de-CH': 'Du kannst jemanden erwähnen, sobald die Seite veröffentlicht ist.',
    it: 'Potrai menzionare qualcuno dopo la pubblicazione della pagina.',
  };
  for (const [locale, regel] of Object.entries(regels)) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session: beheer } = await state.login({
      sub: 'sub-beheer-a',
      email: 'beheer-a@example.org',
      email_verified: true,
      locale,
    });
    assert.ok(beheer);
    for (const width of [375, 160]) {
      const label = `${locale} ${width}px concept`;
      const { page, errors } = await open(beheer, width, true, '/t/' + onderConcept);
      const form = page.locator('form[action$="/reacties"]').last();
      assert.equal(await page.locator('form[data-mention-editor]').count(), 0, label);
      const hint = form.getByText(regel, { exact: true });
      assert.equal(await hint.isVisible(), true, label);
      const box = await hint.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width, label);
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.equal(scroll, width, label);
      if (locale === 'nl' || width === 160)
        await form.screenshot({ path: `${out}/${locale}-${width}-concept.png` });
      assert.deepEqual(errors, [], label);
      console.log(label, 'geen namen, uitlegregel past');
      await page.close();
    }
  }
} finally {
  server.close();
  await browser.close();
}
