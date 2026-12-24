import assert from 'node:assert/strict';

const raw = (page) => page.locator('#pagina-tekst');
const text = (page) => page.locator('[data-field="text"]');
const block = (page, kind) => page.locator(`.pagina-editor-kaart[data-kind="${kind}"]`);
const menu = (page) => page.locator('[data-editor-menu]');
const choiceFor = (page, kind) => menu(page).locator(`[data-kind="${kind}"]`);
const insert = (page) => page.locator('[data-editor-insert]');

export function sourceValue(field) {
  return field.evaluate((el) => el.value);
}

export async function select(field, start, end = start) {
  await field.focus();
  await field.evaluate(
    (el, range) => {
      el.setSelectionRange(...range);
      el.dispatchEvent(new Event('select'));
    },
    [start, end],
  );
}

async function caretPosition(field) {
  return field.evaluate((el) => {
    const { caret } = measureEditorField(el, el.selectionEnd);
    return { top: caret.top, bottom: caret.bottom, scrollY };
  });
}

export async function checkMenuPosition(page, popup, field, choice) {
  const bounds = await popup.boundingBox();
  const caret = await caretPosition(field);
  const viewport = await field.evaluate((el) =>
    editorViewport(measureEditorField(el, el.selectionEnd).origin),
  );
  assert.ok(
    bounds.y >= viewport.top && bounds.y + bounds.height <= viewport.bottom + 1,
    JSON.stringify({ bounds, caret, viewport }),
  );
  assert.ok(
    caret.top >= viewport.top - 1 && caret.bottom <= viewport.bottom + 1,
    JSON.stringify({ caret, viewport }),
  );
  assert.ok(
    Math.abs(bounds.y - caret.bottom) <= 8 || Math.abs(bounds.y + bounds.height - caret.top) <= 8,
    JSON.stringify({ bounds, caret }),
  );
  if (choice) {
    const row = await choice.boundingBox();
    assert.ok(
      row.y >= bounds.y && row.y + row.height <= bounds.y + bounds.height + 1,
      JSON.stringify({ row, bounds }),
    );
  }
}

export async function longWritingProof(openPage, name, out) {
  const prefix = Array.from(
    { length: 35 },
    (_, i) => `Regel ${i + 1}: deze zin loopt op een smal scherm over meerdere regels.\n`,
  ).join('');
  const quote = (page) => block(page, 'quote').locator('[data-field="body"]');
  for (const touch of [false, true]) {
    const page = await openPage({
      viewport: { width: 320, height: 480 },
      hasTouch: touch,
      isMobile: touch,
    });
    const newUrl = new URL(page.url()).origin + new URL(page.url()).pathname;
    await page.evaluate(() => document.fonts.ready);
    const field = text(page);
    await field.fill(prefix);
    await page.keyboard.type('/');
    assert.equal(await raw(page).inputValue(), prefix + '/');
    const fit = await field.evaluate((el) => ({
      height: el.clientHeight,
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    }));
    assert.ok(fit.height > fit.lineHeight * 70, JSON.stringify(fit));
    assert.ok(fit.scrollHeight <= fit.height + 1 && fit.scrollTop === 0, JSON.stringify(fit));
    await checkMenuPosition(page, menu(page), field);
    await page.screenshot({ path: `${out}/${name}-320-long-${touch ? 'touch' : 'keys'}.png` });
    const initial = await caretPosition(field);
    const fieldBox = await field.boundingBox();
    assert.ok(Math.abs(fieldBox.y + fieldBox.height - initial.bottom) < 20);
    if (touch) {
      // A shortened visual area exercises the limited room of an open keyboard.
      // Playwright touch emulation does not display a native software keyboard.
      await page.setViewportSize({ width: 320, height: 250 });
      await page.waitForFunction(() => {
        const field = document.querySelector('[data-field="text"]');
        const { caret, origin } = measureEditorField(field, field.selectionEnd);
        const menu = document.querySelector('[data-editor-menu]').getBoundingClientRect();
        const { bottom } = editorViewport(origin);
        return caret.bottom <= bottom && menu.bottom <= bottom;
      });
      await checkMenuPosition(page, menu(page), field);
      await page.screenshot({ path: `${out}/${name}-320-short-menu.png` });
      const shortPosition = await caretPosition(field);
      await page.keyboard.press('ArrowUp');
      await checkMenuPosition(page, menu(page), field, choiceFor(page, 'afbeelding'));
      assert.ok(Math.abs((await caretPosition(field)).scrollY - shortPosition.scrollY) <= 1);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await checkMenuPosition(page, menu(page), field, choiceFor(page, 'quote'));
      await choiceFor(page, 'quote').tap();
    } else {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      assert.ok(
        await choiceFor(page, 'quote').evaluate(
          (el) =>
            el === document.activeElement &&
            el.matches(':focus-visible') &&
            getComputedStyle(el).outlineStyle !== 'none',
        ),
      );
      await checkMenuPosition(page, menu(page), field, choiceFor(page, 'quote'));
      await page.keyboard.press('Escape');
      assert.equal(await menu(page).isVisible(), false);
      assert.deepEqual(
        await field.evaluate((el) => [
          el.selectionStart,
          el.selectionEnd,
          el === document.activeElement,
        ]),
        [prefix.length + 1, prefix.length + 1, true],
      );
      assert.ok(Math.abs((await caretPosition(field)).top - initial.top) <= 2);
      await page.keyboard.press('Backspace');
      await page.keyboard.type('/');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.ok(Math.abs((await caretPosition(quote(page))).top - initial.top) < 30);
    }
    assert.equal(await quote(page).evaluate((el) => el === document.activeElement), true);
    await quote(page).fill(prefix);
    const quoteHeight = await quote(page).evaluate((el) => el.clientHeight);
    assert.ok(quoteHeight > fit.lineHeight * 70);
    assert.ok(await quote(page).evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
    await quote(page).fill('Een citaat');
    assert.ok((await quote(page).boundingBox()).height < quoteHeight);
    assert.equal(await raw(page).inputValue(), prefix + '\n> Een citaat');
    assert.ok(await quote(page).evaluate((el) => el.scrollTop === 0));
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto(newUrl);

    const split = prefix.indexOf('Regel 18:');
    const before = prefix.slice(0, split);
    const after = '\n\n' + prefix.slice(split);
    const withSelection = before + 'Geselecteerd citaat.' + after;
    await field.fill(withSelection);
    const start = before.length;
    await select(field, start - 1);
    await field.press('ArrowRight');
    const end = start + 'Geselecteerd citaat.'.length;
    await select(field, start, end);
    const trigger = await insert(page).boundingBox();
    assert.ok(trigger.y >= 0 && trigger.y + trigger.height <= 480, JSON.stringify(trigger));
    if (touch) await insert(page).tap();
    else await insert(page).click();
    await checkMenuPosition(page, menu(page), field);
    await page.keyboard.press('Escape');
    assert.deepEqual(await field.evaluate((el) => [el.selectionStart, el.selectionEnd]), [
      start,
      end,
    ]);
    await insert(page).click();
    await choiceFor(page, 'quote').click();
    assert.equal(await sourceValue(quote(page)), 'Geselecteerd citaat.');
    assert.equal(await raw(page).inputValue(), before + '\n> Geselecteerd citaat.' + after);
    await page.goto(newUrl);
    await field.fill(prefix);
    await page.keyboard.type('@');
    const references = page.locator('.pagina-referenties');
    const option = references.getByRole('option').first();
    await option.waitFor();
    await checkMenuPosition(page, references, field);
    await page.keyboard.press('ArrowDown');
    await checkMenuPosition(page, references, field, option);
    await page.keyboard.press('Escape');
    assert.equal(await references.isVisible(), false);
    assert.equal(await raw(page).inputValue(), prefix + '@');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('@');
    await option.waitFor();
    if (touch) await option.tap();
    else {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
    }
    await references.waitFor({ state: 'hidden' });
    assert.ok((await raw(page).inputValue()).startsWith(prefix + '[@'));
    await page.close();
  }
  console.log(`${name}: 35 wrapped lines, caret, keyboard, touch, plus, @ and short viewport OK`);
}
