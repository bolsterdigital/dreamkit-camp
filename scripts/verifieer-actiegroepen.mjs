import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { kopijVoor } from '../src/taal/kopij.ts';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// UI-gate for the action groups (SAM-31): the groups of buttons on the start, task, page,
// version, project and form pages and the choices on Mailinstellingen, without JavaScript, at
// 320 CSS px and at 160 px (320 px at 200% zoom), in all four languages. Under a page, the choice
// between a task and a request (SAM-165) also in WebKit, with 200% text and the keyboard.
// Screenshots go to the folder given as argument. Runs in CI (SAM-94).
// Run with Node 22 and Chrome: node scripts/verifieer-actiegroepen.mjs [map]
const out = process.argv[2] ?? '.scratch/sam31/ui';
const state = await twoProjects();
const app = state.app;
const { taakA, gepubliceerdA, conceptA } = state.ids;
const task = '/v1/taken/' + taakA;
const pageApi = '/v1/paginas/' + gepubliceerdA;
const manager = state.people.beheerderA;
await state.owner('PATCH', '/v1/personen/' + manager.id, { eigenaar: true });
await state.owner('PATCH', pageApi, { tekst: 'Eerste versie' });
await state.owner('PATCH', pageApi, { tekst: 'Tweede versie' });
const versions = await state.owner('GET', pageApi + '/versies');
assert.equal(
  (await state.asBeheerderA('POST', task + '/reacties', { tekst: 'Proefreactie' })).status,
  201,
);
const deadline = await state.owner('PATCH', task, { deadline: '2026-12-04' });
assert.equal(deadline.status, 200);
const pending = await state.asDeelnemerA('POST', task + '/uitstel', {
  deadline: '2026-12-10',
  tekst: 'Meer tijd nodig',
});
assert.equal(pending.status, 200);
const otherTask = await state.owner('POST', '/v1/taken', {
  project: 'a',
  titel: 'Proeftaak klaar',
  toegewezen_aan: state.people.deelnemerA.id,
});
assert.equal(
  (await state.asDeelnemerA('POST', '/v1/taken/' + otherTask.body.id + '/klaar-melden', {})).status,
  200,
);
assert.equal(
  (await state.owner('PATCH', '/v1/projecten/b', { status: 'gearchiveerd' })).status,
  200,
);
const kopSelector = '.kop :is(.dreamkit-bar__button, .camp-menu > summary)';

const proef = [
  ['start', '/', '.projectfilter, .wacht .acties', 3],
  ['taak', '/t/' + taakA, '.knoppen', 4],
  ['afronden', '/t/' + otherTask.body.id, '.knoppen', 3],
  ['pagina', '/b/' + gepubliceerdA, '.pagina-acties, .pagina-vervolg', 4],
  ['concept-bewerken', '/b/' + conceptA + '/bewerken', '.knoppen', 4],
  ['versie', '/b/' + gepubliceerdA + '/versies/' + versions.body[0].id, '.pagina-acties', 2],
  ['project-actief', '/p/a', 'nav.acties, .geschiedenis', 4],
  ['project-gearchiveerd', '/p/b', 'nav.acties, .geschiedenis', 4],
  ['nieuwe-pagina', '/p/a/nieuw', '.knoppen', 5],
  ['nieuwe-taak', '/p/a/taak', '.knoppen', 2],
];
/** Runs in the page: the actions per group, and every label or word that does not fit whole. */
function meet(groups) {
  const failures = [];
  const actions = { kop: 0, pagina: 0 };
  for (const [group, selector] of Object.entries(groups)) {
    for (const action of document.querySelectorAll(selector)) {
      const bounds = action.getBoundingClientRect();
      if (!action.checkVisibility() || !bounds.width || !bounds.height) continue;
      actions[group]++;
      if (bounds.width < 44 || bounds.height < 44 || bounds.left < 0 || bounds.right > innerWidth)
        failures.push({ label: action.textContent.trim(), bounds: bounds.toJSON() });
      const text = document.createTreeWalker(action, NodeFilter.SHOW_TEXT);
      for (let node = text.nextNode(); node; node = text.nextNode()) {
        if (
          !node.parentElement.checkVisibility() ||
          node.parentElement.closest('.sr-only, .sr-inbox')
        )
          continue;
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
            failures.push({
              label: action.textContent.trim(),
              word: word[0],
              fragments: rects.length,
            });
        }
      }
    }
  }
  return {
    lang: document.documentElement.lang,
    scroll: document.documentElement.scrollWidth,
    actions,
    failures,
  };
}

/** Answers every request of this page from the app, as the person of this session. */
async function bedien(page, session) {
  await page.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin !== PUBLIC_URL) return route.abort();
    const response = await app.request(route.request().url(), { headers: { cookie: session } });
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
}

/** Under a page: both choices fit whole and the request button opens the form with the keyboard. */
async function vervolgProef(engine, browser, locale, session) {
  const { tekst } = kopijVoor(locale.split('-')[0]);
  const zin = tekst('requestOrTask', tekst('newRequest'));
  const tab = engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const page = await browser.newPage();
  await bedien(page, session);
  for (const [width, groot] of [
    [1280, false],
    [320, false],
    [320, true],
  ]) {
    const label = `${engine} ${locale} ${width}px${groot ? ' 200% tekst' : ''} taak of verzoek`;
    await page.setViewportSize({ width, height: 900 });
    await page.goto(PUBLIC_URL + '/b/' + gepubliceerdA);
    if (groot) await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await page.evaluate(() => document.fonts.ready);
    const groep = page.locator('.pagina-vervolg');
    const uitleg = page.locator('.pagina-keuze');
    const [taak, verzoek] = [groep.locator('a').nth(0), groep.locator('a').nth(1)];
    assert.deepEqual(
      (await groep.locator('a').allInnerTexts()).map((t) => t.trim()),
      [tekst('newTask'), tekst('newRequest')],
      label,
    );
    assert.equal(await uitleg.innerText(), zin, label);
    const { actions, failures, scroll } = await page.evaluate(meet, {
      kop: '.pagina-keuze',
      pagina: '.pagina-vervolg .knop',
    });
    assert.deepEqual(actions, { kop: 1, pagina: 2 }, label);
    // The explanation is no target: only its words have to fit.
    assert.deepEqual(
      failures.filter((f) => f.word || f.label !== zin),
      [],
      label,
    );
    assert.equal(scroll, width, label);
    await taak.focus();
    await page.keyboard.press(tab);
    assert.ok(
      await verzoek.evaluate(
        (a) => a.matches(':focus-visible') && getComputedStyle(a).outlineStyle === 'solid',
      ),
      label + ': focus',
    );
    await page.locator('main').screenshot({
      path: `${out}/${engine}-${locale}-${width}${groot ? '-200' : ''}-vervolg.png`,
    });
    await page.keyboard.press('Enter');
    await page.waitForURL(PUBLIC_URL + '/p/a/verzoeken/nieuw');
    assert.equal(await page.locator('main input[name=type]').count(), 4, label);
    console.log(label, 'past en opent het formulier met het toetsenbord');
  }
  await page.close();
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const safari = await webkit.launch();
await mkdir(out, { recursive: true });
try {
  for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const { session } = await state.login({
      sub: 'sub-beheer-a',
      email: manager.email,
      email_verified: true,
      locale,
    });
    assert.ok(session);
    for (const width of [320, 160]) {
      const browserPage = await browser.newPage({
        viewport: { width, height: 900 },
        javaScriptEnabled: false,
      });
      await bedien(browserPage, session);
      for (const [name, path, selector, expectedPageActions] of proef) {
        const response = await browserPage.goto(PUBLIC_URL + path);
        assert.equal(response.status(), 200, path);
        for (const details of await browserPage
          .locator('.reacties summary, details:has(form[action$="/status"]) > summary')
          .all())
          await details.click();
        await browserPage.evaluate(() => document.fonts.ready);
        const groups = { kop: kopSelector, pagina: `:is(${selector}) .knop` };
        const metrics = await browserPage.evaluate(meet, groups);
        const label = `${locale} ${width}px ${name}`;
        assert.equal(metrics.lang, locale.split('-')[0], label);
        assert.equal(metrics.actions.kop, 1, `${label} kopacties`);
        assert.equal(metrics.actions.pagina, expectedPageActions, `${label} pagina-acties`);
        assert.deepEqual(metrics.failures, [], label);
        assert.equal(metrics.scroll, width, label);
        console.log(
          label,
          `${metrics.actions.kop} kopacties en ${metrics.actions.pagina} pagina-acties passen`,
        );
        if (name === 'concept-bewerken') {
          const save = browserPage.locator('.knoppen button[type=submit]').first();
          const publish = browserPage.locator(
            '.knoppen button[name=werkactie][value="publiceren"]',
          );
          await save.focus();
          await save.press('Tab');
          assert.ok(
            await publish.evaluate(
              (button) =>
                button.matches(':focus-visible') &&
                getComputedStyle(button).outlineStyle === 'solid',
            ),
          );
          const projectLink = browserPage.locator('.pagina-context a');
          assert.equal(await projectLink.count(), 1, `${label} projectlink`);
          assert.equal(
            await projectLink.evaluate((link) => getComputedStyle(link).textDecorationLine),
            'underline',
            label,
          );
          assert.equal(await projectLink.getAttribute('href'), '/p/a', label);
        }
        if (locale === 'de-CH' && name === 'start') {
          await browserPage.locator('.kop').screenshot({
            path: `${out}/${locale}-${width}-kop.png`,
          });
        }
        if (locale === 'de-CH' && width === 160 && name.startsWith('project-')) {
          await browserPage.locator('.geschiedenis').screenshot({
            path: `${out}/${locale}-${width}-${name}.png`,
          });
        }
        if (
          ['de-CH', 'it'].includes(locale) &&
          [
            'start',
            'taak',
            'afronden',
            'versie',
            'nieuwe-pagina',
            'nieuwe-taak',
            'concept-bewerken',
          ].includes(name)
        ) {
          const actionGroup = browserPage.locator(selector).last();
          await actionGroup.screenshot({
            path: `${out}/${locale}-${width}-${name}.png`,
          });
        }
        if (name === 'concept-bewerken') {
          const cancel = browserPage.locator('.pagina-formulier > .knoppen a:visible');
          assert.equal(await cancel.count(), 1, `${label} annuleeractie`);
          assert.equal(await cancel.getAttribute('href'), '/b/' + conceptA, label);
          await cancel.click();
          await browserPage.waitForURL(PUBLIC_URL + '/b/' + conceptA);
        }
      }
      await browserPage.goto(PUBLIC_URL + '/mailinstellingen');
      await browserPage.evaluate(() => document.fonts.ready);
      const mail = browserPage.locator('.mailkeuze');
      const radios = mail.getByRole('radio');
      const first = radios.nth(0);
      const second = radios.nth(1);
      const mailLabel = locale + ' ' + width + 'px mailkeuzes';
      assert.equal(await radios.count(), 3, mailLabel);
      await first.focus();
      const outline = (radio) =>
        radio.evaluate((input) => getComputedStyle(input.closest('label')).outlineStyle);
      assert.equal(await outline(first), 'solid', mailLabel);
      await first.press('ArrowDown');
      assert.ok(await second.isChecked(), mailLabel);
      assert.equal(await outline(first), 'none', mailLabel);
      assert.equal(await outline(second), 'solid', mailLabel);
      await first.locator('..').locator('small').click();
      assert.ok(await first.isChecked(), mailLabel);
      const mailMetrics = await mail.evaluate((group, stacked) => {
        const labels = [...group.querySelectorAll('label')];
        const wordFailures = [];
        for (const label of labels) {
          const bounds = label.getBoundingClientRect();
          const text = document.createTreeWalker(label.querySelector('span'), NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          for (let node = text.nextNode(); node; node = text.nextNode()) {
            for (const word of node.textContent.matchAll(/\S+/g)) {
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
                wordFailures.push({
                  word: word[0],
                  label: bounds.toJSON(),
                  fragments: rects.map((rect) => rect.toJSON()),
                });
            }
          }
        }
        return {
          noOverflow: document.documentElement.scrollWidth === innerWidth,
          wordFailures,
          allFit: labels.every((label) => {
            const bounds = label.getBoundingClientRect();
            const radio = label.querySelector('input').getBoundingClientRect();
            const content = label.querySelector('span').getBoundingClientRect();
            return (
              bounds.width >= 44 &&
              bounds.height >= 44 &&
              bounds.left >= 0 &&
              bounds.right <= innerWidth &&
              label.scrollWidth === label.clientWidth &&
              (stacked ? radio.bottom <= content.top : Math.abs(radio.top - content.top) < 3)
            );
          }),
        };
      }, width === 160);
      assert.deepEqual(
        mailMetrics,
        { noOverflow: true, wordFailures: [], allFit: true },
        mailLabel,
      );
      if (width === 320) {
        await browserPage.locator('main').screenshot({
          path: out + '/' + locale + '-mailinstellingen.png',
        });
      } else {
        await mail.screenshot({ path: out + '/' + locale + '-160-mailkeuzes.png' });
      }
      console.log(mailLabel, 'passen en werken met het toetsenbord');
      await browserPage.close();
    }
    await Promise.all([
      vervolgProef('chrome', browser, locale, session),
      vervolgProef('webkit', safari, locale, session),
    ]);
  }
} finally {
  await browser.close();
  await safari.close();
}
