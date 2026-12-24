import assert from 'node:assert/strict';
import { checkMenuPosition, select, sourceValue } from './pagina-editor-cursor.mjs';
import { formattingGate } from './pagina-editor-canvas.mjs';

const text = (page) => page.locator('[data-field="text"]');
const block = (page, kind) => page.locator(`.pagina-editor-kaart[data-kind="${kind}"]`);
const titles = (page) => block(page, 'kanttekening').locator('[data-field="title"]');
const bodies = (page) => block(page, 'kanttekening').locator('[data-field="body"]');
const menu = (page) => page.locator('[data-editor-menu]');
const cards = (page) => block(page, 'kanttekening');
const choiceFor = (page, kind) => menu(page).locator(`[data-kind="${kind}"]`);
const insert = (page) => page.locator('[data-editor-insert]');

async function checkLayout(page, width, locale, name) {
  const metrics = await page.evaluate(() => {
    const failures = [];
    for (const button of document.querySelectorAll(
      '.pagina-formulier button, .pagina-formulier .knop, [data-editor-more] > summary',
    )) {
      if (button.hidden || !button.getClientRects().length) continue;
      const box = button.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < -0.5 || box.right > innerWidth + 0.5)
        failures.push('tap: ' + button.textContent);
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const rects = [...range.getClientRects()];
          if (
            rects.length !== 1 ||
            rects.some(
              (r) =>
                r.left < box.left - 0.5 ||
                r.right > box.right + 0.5 ||
                r.top < box.top - 0.5 ||
                r.bottom > box.bottom + 0.5,
            )
          )
            failures.push('label: ' + word[0]);
        }
      }
    }
    return {
      width: document.documentElement.scrollWidth,
      viewport: innerWidth,
      failures,
      lang: document.documentElement.lang,
    };
  });
  assert.deepEqual(
    metrics,
    { width, viewport: width, failures: [], lang: locale.split('-')[0] },
    name + ' ' + locale + ' ' + width,
  );
}

export async function layoutGate(browser, name, { state, open, newPath, out, setSession }) {
  for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
    state.at(new Date(+state.now() + 60_000).toISOString());
    const login = await state.login({
      sub: 'sub-deel-a',
      email: state.people.deelnemerA.email,
      email_verified: true,
      locale,
    });
    setSession(login.session);
    for (const width of [1280, 320, 160]) {
      const page = await open(browser, newPath, width, { hasTouch: true, isMobile: true });
      await page.evaluate(() => document.fonts.ready);
      const kind = page.locator('#pagina-soort');
      const box = await kind.boundingBox();
      const context = `${name} ${locale} ${width} #pagina-soort`;
      assert.ok(box.width >= 44 && box.height >= 44, `${context}: ${box.width} × ${box.height}`);
      assert.ok(box.x >= 0 && box.x + box.width <= width, context);
      assert.equal(await kind.inputValue(), 'notitie', context);
      await kind.focus();
      for (const value of await kind
        .locator('option')
        .evaluateAll((options) => options.map((o) => o.value))) {
        await kind.selectOption(value);
        assert.equal(await kind.inputValue(), value, context);
        assert.ok(
          await kind.evaluate((el) => {
            const style = getComputedStyle(el);
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            ctx.font = style.font;
            const labelWidth = ctx.measureText(el.selectedOptions[0].textContent.trim()).width;
            // Leave space for the native arrow and both edges of the control.
            return labelWidth + parseFloat(style.paddingLeft) + 32 <= el.clientWidth;
          }),
          `${context}: ${value} label`,
        );
      }
      assert.ok(
        await kind.evaluate(
          (el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none',
        ),
        context,
      );
      await kind.selectOption('notitie');
      await kind.screenshot({ path: `${out}/${name}-${locale}-${width}-soort.png` });
      console.log(`${context}: ${box.width} × ${box.height} CSS px, labels and focus OK`);
      await text(page).fill('Eerste tekst.\n\nLaatste tekst.');
      await formattingGate(page, checkLayout, width, locale, name, out);
      await select(text(page), 14);
      await insert(page).tap();
      await page.evaluate(() => document.fonts.ready);
      await checkLayout(page, width, locale, name + ' menu');
      await checkMenuPosition(page, menu(page), text(page));
      await page.screenshot({ path: `${out}/${name}-${locale}-${width}-menu.png` });
      await page.keyboard.press('ArrowDown');
      assert.equal(
        await choiceFor(page, 'quote').evaluate(
          (el) => el === document.activeElement && el.matches(':focus-visible'),
        ),
        true,
      );
      await page.keyboard.press('ArrowDown');
      assert.equal(
        await choiceFor(page, 'details').evaluate(
          (el) => el === document.activeElement && el.matches(':focus-visible'),
        ),
        true,
      );
      // All of the new choices can be reached even if the popup is scrollable.
      for (const kind of ['h1', 'h2', 'h3', 'ul', 'ol', 'taak', 'afbeelding']) {
        await page.keyboard.press('ArrowDown');
        const choice = choiceFor(page, kind);
        assert.equal(
          await choice.evaluate(
            (el) => el === document.activeElement && el.matches(':focus-visible'),
          ),
          true,
        );
        await checkMenuPosition(page, menu(page), text(page), choice);
      }
      await page.screenshot({ path: `${out}/${name}-${locale}-${width}-menu-einde.png` });
      await choiceFor(page, 'kanttekening').tap();
      await titles(page).fill('Een lange titel van een kanttekening');
      await bodies(page).fill('Een tekst.');
      await page.evaluate(() => document.fonts.ready);
      await checkLayout(page, width, locale, name);
      // WebKit on macOS uses Option-Tab for buttons with default keyboard-access settings.
      await page.keyboard.press(
        name === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab',
      );
      assert.equal(
        await cards(page)
          .last()
          .getByRole('button')
          .first()
          .evaluate((el) => el === document.activeElement && el.matches(':focus-visible')),
        true,
      );
      const lastText = text(page).last();
      const tail = await sourceValue(lastText);
      await select(lastText, tail.indexOf('Laatste tekst.'), tail.length);
      await insert(page).tap();
      await choiceFor(page, 'quote').tap();
      assert.equal(
        await sourceValue(block(page, 'quote').locator('[data-field="body"]')),
        'Laatste tekst.',
      );
      await block(page, 'quote').locator('[data-field="body"]').fill('Citaat met een lange tekst.');
      await select(text(page).last(), 0);
      await insert(page).tap();
      await choiceFor(page, 'details').tap();
      await block(page, 'details')
        .locator('[data-field="title"]')
        .fill('Een uitklapbare toelichting');
      await block(page, 'details').locator('[data-field="body"]').fill('Meer uitleg.');
      for (const kind of ['h1', 'h2', 'h3', 'ul', 'ol']) {
        await select(text(page).last(), 0);
        await insert(page).tap();
        await choiceFor(page, kind).tap();
        const field = page
          .locator(`.pagina-editor-structuur[data-kind="${kind}"] .pagina-schrijftekst`)
          .first();
        await field.fill('Een lange tekst voor deze smalle kolom met veel woorden');
        const sizes = await field.evaluate((el) => ({
          box: el.getBoundingClientRect().toJSON(),
          viewport: innerWidth,
          height: el.clientHeight,
          width: el.clientWidth,
          scrollHeight: el.scrollHeight,
          scrollWidth: el.scrollWidth,
          focus: el.matches(':focus-visible'),
        }));
        assert.ok(
          sizes.box.width >= 44 &&
            sizes.box.height >= 44 &&
            sizes.box.left >= 0 &&
            sizes.box.right <= sizes.viewport &&
            sizes.scrollHeight <= sizes.height + 1 &&
            sizes.scrollWidth <= sizes.width + 1 &&
            sizes.focus,
          `${name} ${locale} ${width}: ${kind} text and focus ${JSON.stringify(sizes)}`,
        );
        await field.press('Enter');
        if (kind === 'ul' || kind === 'ol') await page.keyboard.press('Enter');
      }
      await page.locator('[data-editor-more] > summary').click();
      await checkLayout(page, width, locale, name + ' all three types and More');
      await page
        .locator('[data-pagina-editor]')
        .screenshot({ path: `${out}/${name}-${locale}-${width}.png` });
      await page.close();
    }
  }
  console.log(
    name + ': all four languages, touch, 320 and 160 CSS px, complete labels and tap targets OK',
  );
}
