import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

const state = await twoProjects();
const scratch = '.scratch/sam79';
await mkdir(scratch, { recursive: true });
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    return state.app.request(PUBLIC_URL + url.pathname + url.search, {
      headers: url.searchParams.has('publiek') ? {} : { cookie: state.cookies.deelnemerA },
    });
  },
});
if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
const local = 'http://127.0.0.1:' + server.address().port;

async function hasFocus(locator) {
  return locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return (
      el === document.activeElement && el.matches(':focus-visible') && style.outlineStyle !== 'none'
    );
  });
}

async function checkMenuRow(link) {
  await link.scrollIntoViewIfNeeded();
  const { decoration, chevron, currentMark, fullRow } = await link.evaluate((el) => {
    const style = getComputedStyle(el);
    const arrow = getComputedStyle(el, '::after');
    const { left, right, top, height } = el.getBoundingClientRect();
    return {
      decoration: style.textDecorationLine,
      chevron:
        arrow.content === '""' &&
        arrow.borderRightStyle === 'solid' &&
        arrow.borderTopStyle === 'solid' &&
        arrow.transform !== 'none',
      currentMark: getComputedStyle(el.querySelector('.dreamkit-menu__current') ?? el).fontWeight,
      fullRow: [left + 3, right - 3].every(
        (x) => document.elementFromPoint(x, top + height / 2)?.closest('a') === el,
      ),
    };
  });
  assert.equal(decoration, 'none');
  assert.ok(chevron);
  assert.ok(fullRow);
  if (await link.getAttribute('aria-current')) assert.equal(currentMark, '650');
}

async function checkHeader(page) {
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    page.viewportSize().width,
  );
  for (const action of await page.locator('header.kop :is(a, summary, button):visible').all()) {
    if (!(await action.evaluate((el) => el.checkVisibility()))) continue;
    const label = await action.innerText();
    assert.ok(
      await action.evaluate((el) => {
        const box = el.getBoundingClientRect();
        if (box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth)
          return false;
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = text.nextNode(); node; node = text.nextNode()) {
          if (node.parentElement.closest('.inbox-badge')) continue;
          for (const word of node.textContent.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const rects = [...range.getClientRects()];
            if (rects.length !== 1) return false;
            const [r] = rects;
            if (
              r.left < box.left ||
              r.right > box.right ||
              r.top < box.top ||
              r.bottom > box.bottom
            )
              return false;
          }
        }
        return true;
      }),
      label,
    );
  }
}

const academy = 'https://docs.dreamkit.eu/academy/petitiestrategie/';
const privateUrl = 'https://docs.dreamkit.eu/handleidingen/nl/proef/';
const task = `${local}/t/${state.ids.taakA}`;
const origins = [
  'https://portal.dreamkit.eu/',
  'https://docs.dreamkit.eu/',
  'https://support.dreamkit.eu/',
  '/',
];

const menus = (page) => {
  const dreamkit = page.locator('.dreamkit-menu > summary');
  return {
    dreamkit,
    panel: page.getByRole('navigation', { name: 'Dreamkit' }),
    menuRows: page.locator('.dreamkit-menu__service'),
    camp: page.locator('.camp-menu > summary'),
    campPanel: page.locator('.camp-menu-inhoud'),
    inbox: page.locator('#meldingen-link'),
    inboxPanel: page.locator('#meldingen-paneel'),
  };
};

function tabKey(engine) {
  return engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
}

async function checkRoutesWithoutScript(browser, engine) {
  for (const [lang, portaal, docs] of [
    ['nl', 'Portaal', 'Handleidingen en Academy'],
    ['en', 'Portal', 'Guides and Academy'],
    ['de', 'Portal', 'Anleitungen und Academy'],
    ['it', 'Portale', 'Guide e Academy'],
  ]) {
    state.db
      .prepare('UPDATE personen SET profieltaal=?,profieltaal_subject=subject WHERE id=?')
      .run(lang, state.people.deelnemerA.id);
    for (const width of [1280, 320, 160]) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        javaScriptEnabled: false,
      });
      await page.goto(task);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('lang'), lang);
      assert.equal(await page.locator('.merk').getAttribute('href'), '/');
      const badge = page.locator(
        width === 160 ? '.menu-stip .inbox-badge' : '#meldingen-link .inbox-badge',
      );
      assert.ok(await badge.isVisible());
      const { dreamkit, panel, menuRows, camp, campPanel, inbox } = menus(page);
      assert.ok(await panel.isHidden());
      await checkHeader(page);
      const proseLink = page.getByRole('link', { name: 'de weekplanning' });
      assert.equal(await proseLink.getAttribute('href'), '/p/a');
      assert.equal(
        await proseLink.evaluate((el) => getComputedStyle(el).textDecorationLine),
        'underline',
      );

      await page.keyboard.press(tabKey(engine)); // Skip link
      await page.keyboard.press(tabKey(engine)); // Camp home
      await page.keyboard.press(tabKey(engine)); // Dreamkit
      assert.ok(await hasFocus(dreamkit));
      await page.keyboard.press('Enter');
      assert.ok(await panel.isVisible());
      await checkHeader(page);
      assert.deepEqual(
        await menuRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('href'))),
        origins,
      );
      assert.deepEqual(
        await menuRows.locator('.dreamkit-menu__service-copy > :first-child').allTextContents(),
        [portaal, 'Docs', 'Support', 'Camp'],
      );
      assert.equal(
        await menuRows.nth(1).locator('.dreamkit-menu__description').textContent(),
        docs,
      );
      assert.equal(await panel.locator('[aria-current=true]').count(), 1);
      assert.equal(await menuRows.last().getAttribute('aria-current'), 'true');
      for (const link of await menuRows.all()) {
        await checkMenuRow(link);
        await page.keyboard.press(tabKey(engine));
        assert.ok(await hasFocus(link), await link.innerText());
      }
      if (lang === 'de')
        await page.screenshot({ path: `${scratch}/${engine}-dreamkit-${width}.png` });
      await dreamkit.focus();
      await page.keyboard.press('Space');
      assert.ok(await panel.isHidden());
      if (width !== 1280) {
        if (width !== 160) {
          await page.keyboard.press(tabKey(engine));
          assert.ok(await hasFocus(inbox));
        }
        await page.keyboard.press(tabKey(engine));
        assert.ok(await hasFocus(camp));
        await page.keyboard.press('Enter');
        assert.equal(await campPanel.locator('bdi').textContent(), 'Robin Voorbeeld');
        if (width === 160) {
          await page.keyboard.press(tabKey(engine));
          assert.ok(await hasFocus(campPanel.locator('.menu-inbox')));
        }
        await checkHeader(page);
        if (lang === 'de')
          await page.screenshot({ path: `${scratch}/${engine}-camp-${width}.png` });
      }

      if (lang === 'nl' && width === 320) {
        for (const [index, href] of origins.entries()) {
          const url = new URL(href, local).href;
          if (href !== '/') await page.route(url, (route) => route.fulfill({ body: 'Proef' }));
          await page.goto(task);
          await dreamkit.focus();
          await page.keyboard.press('Enter');
          for (let tab = 0; tab <= index; tab++) await page.keyboard.press(tabKey(engine));
          assert.ok(await hasFocus(menuRows.nth(index)));
          await Promise.all([page.waitForURL(url), page.keyboard.press('Enter')]);
        }
      }
      await page.close();
    }
  }
}

async function checkMenuInteraction(browser, engine) {
  for (const [width, height] of [
    [1280, 900],
    [320, 900],
    [160, 450],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(task);
    const { dreamkit, panel, menuRows, camp, campPanel, inbox, inboxPanel } = menus(page);
    for (const index of [0, 3]) {
      await dreamkit.focus();
      await page.keyboard.press('Enter');
      for (let tab = 0; tab <= index; tab++) await page.keyboard.press(tabKey(engine));
      assert.ok(await hasFocus(menuRows.nth(index)));
      await page.keyboard.press('Escape');
      assert.ok(await panel.isHidden());
      assert.ok(await hasFocus(dreamkit));
    }
    await dreamkit.click();
    await page.mouse.click(1, 1);
    assert.ok(await panel.isHidden());

    await dreamkit.click();
    if (width === 1280) {
      await inbox.click();
      assert.ok(await panel.isHidden());
      assert.ok(await inboxPanel.isVisible());
      await dreamkit.click();
      assert.ok(await inboxPanel.isHidden());
      assert.ok(await panel.isVisible());
      await inbox.click();
      await inboxPanel.getByRole('button').first().press('Escape');
      assert.ok(await inboxPanel.isHidden());
      assert.equal(await inbox.evaluate((el) => el === document.activeElement), true);
    } else {
      await camp.click();
      assert.ok(await panel.isHidden());
      assert.ok(await campPanel.isVisible());
      await dreamkit.click();
      assert.ok(await campPanel.isHidden());
      assert.ok(await panel.isVisible());
      await camp.click();
      const settings = campPanel.locator('a[href="/instellingen"]');
      await settings.focus();
      await page.keyboard.press('Escape');
      assert.ok(await campPanel.isHidden());
      assert.ok(await hasFocus(camp));
    }
    await page.close();
  }
}

async function checkPublicHeader(browser, engine) {
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, hasTouch: true });
  await page.goto(local + '/?publiek');
  const { dreamkit, panel, menuRows, camp } = menus(page);
  assert.ok(await camp.isHidden());
  await dreamkit.tap();
  assert.ok(await panel.isVisible());
  await checkHeader(page);
  await page.screenshot({ path: `${scratch}/${engine}-publiek-320.png` });
  await page.touchscreen.tap(1, 1);
  assert.ok(await panel.isHidden());
  await dreamkit.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press(tabKey(engine));
  assert.ok(await hasFocus(menuRows.first()));
  await page.keyboard.press('Escape');
  assert.ok(await panel.isHidden());
  assert.ok(await hasFocus(dreamkit));
  await page.close();
}

async function checkTaskRoundTrip(browser, engine) {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } });
  const external = [];
  await context.route('https://**/*', (route) => {
    const request = route.request();
    external.push({
      url: request.url(),
      method: request.method(),
      headers: request.headers(),
      body: request.postData(),
    });
    return route.fulfill({
      contentType: 'text/html',
      body: '<title>Proefuitleg</title><h1>Academy</h1>',
    });
  });
  const page = await context.newPage();
  await page.goto(task);
  const draft = page.locator('#reactie-tekst');
  const academyLink = page.getByRole('link', { name: /Lees hoe je een petitie voorbereidt/ });
  const privateLink = page.getByRole('link', { name: 'Werkafspraak' });
  assert.equal(await privateLink.innerText(), 'Werkafspraak');
  assert.equal(await privateLink.getAttribute('href'), privateUrl);
  assert.equal(await privateLink.getAttribute('target'), null);
  assert.equal(await privateLink.getAttribute('rel'), 'noopener noreferrer nofollow');
  assert.match(
    await academyLink.innerText(),
    /Docs · Academy.*Lees hoe je een petitie voorbereidt/s,
  );
  assert.equal(await academyLink.getAttribute('href'), academy);
  for (const link of [academyLink, privateLink]) {
    assert.equal(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), 'underline');
  }
  assert.deepEqual(external, []);
  await page.screenshot({ path: `${scratch}/${engine}-taak-320.png` });

  const text = 'Deze reactie is nog niet af.';
  await draft.pressSequentially(text);
  await academyLink.focus();
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
  await popup.waitForURL(academy);
  assert.equal(await popup.evaluate(() => window.opener), null);
  assert.equal(external.length, 1);
  assert.equal(external[0].url, academy);
  assert.equal(external[0].method, 'GET');
  assert.equal(external[0].headers.referer, undefined);
  assert.equal(external[0].body, null);
  await popup.close();
  assert.equal(page.url(), task);
  assert.equal(await draft.inputValue(), text);

  const dialog = page.waitForEvent('dialog', { timeout: 5000 }).then(async (prompt) => {
    assert.equal(prompt.type(), 'confirm');
    await prompt.dismiss();
  });
  await Promise.all([dialog, privateLink.click()]);
  assert.equal(page.url(), task);
  assert.equal(await draft.inputValue(), text);
  assert.equal(external.length, 1);
  await draft.fill('');
  await Promise.all([page.waitForURL(privateUrl), privateLink.click()]);
  assert.equal(external.length, 2);
  assert.equal(external[1].url, privateUrl);
  assert.equal(external[1].headers.referer, undefined);
  assert.equal(external[1].body, null);
  await context.close();
}

try {
  assert.equal(
    (
      await state.owner('PATCH', `/v1/taken/${state.ids.taakA}`, {
        beschrijving: `Lees [de weekplanning](/p/a).\n\n[Lees hoe je een petitie voorbereidt](${academy}) of open [Werkafspraak](${privateUrl}).`,
      })
    ).status,
    200,
  );
  state.db
    .prepare('UPDATE personen SET naam=?, profielnaam=? WHERE id=?')
    .run('Robin Voorbeeld', 'Robin Voorbeeld', state.people.deelnemerA.id);
  for (const [engine, launch] of [
    ...(process.env.CAMP_TEST_WEBKIT === 'only'
      ? []
      : [['chrome', () => chromium.launch({ channel: 'chrome' })]]),
    ...(process.env.CAMP_TEST_WEBKIT ? [['webkit', () => webkit.launch()]] : []),
  ]) {
    const browser = await launch();
    try {
      await checkRoutesWithoutScript(browser, engine);
      await checkMenuInteraction(browser, engine);
      await checkPublicHeader(browser, engine);
      await checkTaskRoundTrip(browser, engine);
      console.log(
        `${engine}: menu zonder JavaScript, 4 talen, 320/160/1280 CSS px, bediening en taakroute geslaagd.`,
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
