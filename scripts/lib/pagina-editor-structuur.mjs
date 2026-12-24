import assert from 'node:assert/strict';
import { select, sourceValue } from './pagina-editor-cursor.mjs';

const raw = (page) => page.locator('#pagina-tekst');
const text = (page) => page.locator('[data-field="text"]');
const block = (page, kind) => page.locator(`.pagina-editor-kaart[data-kind="${kind}"]`);
const choiceFor = (page, kind) => page.locator(`[data-editor-menu] [data-kind="${kind}"]`);
const insert = (page) => page.locator('[data-editor-insert]');

// Native select notifications can arrive after focus has moved or even after
// the editor has replaced the field. Force that ordering without timing sleeps.
export async function cursorRaceProof(browser, name, open) {
  for (const situation of ['detached', 'blurred', 'menu', 'pending']) {
    const page = await open(browser);
    const head = 'Vooraf.\n\n';
    const tail = '\n\nVerder na h2.\n\n';
    await text(page).fill(head);
    const old = await text(page).elementHandle();
    await select(text(page), head.length);
    await insert(page).click();
    await choiceFor(page, 'h2').click();
    const heading = page.locator('.pagina-editor-structuur[data-kind="h2"] .pagina-schrijftekst');
    await heading.fill('Bestaande kop');
    await heading.press('Enter');
    const trailing = text(page).last();
    await trailing.fill(tail);
    await select(trailing, tail.length);
    if (situation === 'menu') await insert(page).click();
    if (situation === 'detached') {
      await old.evaluate((field) => {
        if (field.isConnected) throw new Error('Expected replaced field');
        field.dispatchEvent(new Event('select'));
      });
    } else if (situation === 'pending') {
      await trailing.evaluate((field) => {
        field.setSelectionRange(0, 0);
        field.dispatchEvent(new Event('select'));
        field.setSelectionRange(field.value.length, field.value.length);
        // Activate Insert before the browser delivers the new select event.
        document.querySelector('[data-editor-insert]').click();
      });
    } else {
      await text(page)
        .first()
        .evaluate((field) => {
          field.setSelectionRange(0, 0);
          field.dispatchEvent(new Event('select'));
        });
    }
    if (situation !== 'menu' && situation !== 'pending') await insert(page).click();
    assert.equal(await choiceFor(page, 'h3').isVisible(), true, situation);
    await choiceFor(page, 'h3').click();
    const newHeading = page.locator(
      '.pagina-editor-structuur[data-kind="h3"] .pagina-schrijftekst',
    );
    await newHeading.fill('Nieuwe kop');
    await newHeading.press('Enter');
    assert.equal(
      await raw(page).inputValue(),
      head + '## Bestaande kop' + tail + '### Nieuwe kop',
      situation,
    );
    await old.dispose();
    await page.close();
  }
  console.log(name + ': delayed select after render, blur, menu focus and pending caret OK');
}

export async function structureFlow(
  browser,
  name,
  { open, moreAction, checkForm, submit, publishNew, state, local, out },
) {
  const structure = (page, kind) => page.locator(`.pagina-editor-structuur[data-kind="${kind}"]`);
  const bodyFor = (page, kind) =>
    (kind === 'quote' ? block(page, kind) : structure(page, kind)).locator('[data-field="body"]');
  const items = (page, kind) => structure(page, kind).locator('li .pagina-schrijftekst');
  const kinds = [
    ['h1', 'kop 1', '#'],
    ['h2', 'kop 2', '##'],
    ['h3', 'kop 3', '###'],
    ['ul', 'ops', '-'],
    ['ol', 'gen', '1.'],
    ['quote', 'ci', '>'],
  ];
  for (const entrance of ['slash', 'plus']) {
    const page = await open(browser);
    await page.locator('#pagina-titel').fill('Schrijfproef met structuur');
    let expected = 'Vooraf.\n\n';
    await text(page).fill(expected);
    for (const [kind, query, marker] of kinds) {
      const field = text(page).last();
      await select(field, (await sourceValue(field)).length);
      if (entrance === 'slash') {
        await page.keyboard.type('/' + query);
        assert.equal(await choiceFor(page, kind).isVisible(), true);
        await page.keyboard.press('Enter');
      } else {
        await insert(page).click();
        await choiceFor(page, kind).click();
      }
      const list = kind === 'ul' || kind === 'ol';
      const first = list ? items(page, kind).first() : bodyFor(page, kind);
      assert.equal(await first.evaluate((el) => el === document.activeElement), true);
      // Undo the insertion and restore it from the very same history.
      await page.keyboard.press('Control+z');
      assert.equal(await first.count(), 0);
      await page.keyboard.press('Control+Shift+z');
      assert.equal(await first.count(), 1);
      const line = `Tekst ${kind} met een lange naam die mag afbreken.`;
      await first.fill(line);
      if (list) {
        await first.press('Enter');
        const second = items(page, kind).nth(1);
        assert.equal(await second.evaluate((el) => el === document.activeElement), true);
        await second.fill('Tweede item');
        const withTwo =
          expected + marker + ' ' + line + '\n' + (kind === 'ul' ? '-' : '2.') + ' Tweede item';
        assert.equal(await raw(page).inputValue(), withTwo);
        await second.press('Enter');
        assert.equal(await items(page, kind).count(), 3);
        await page.keyboard.press('Control+z');
        assert.equal(await items(page, kind).count(), 2);
        await page.keyboard.press('Control+Shift+z');
        assert.equal(await items(page, kind).count(), 3);
        await items(page, kind).last().press('Enter');
        assert.equal(await items(page, kind).count(), 2);
        expected = withTwo;
      } else if (kind === 'quote') {
        await first.fill(line + '\nTweede regel');
        await first.press('Enter');
        await first.press('Enter');
        expected += '> ' + line + '\n> Tweede regel';
      } else {
        await first.fill(line + '\nGeplakt');
        assert.equal(await sourceValue(first), line + ' Geplakt');
        await first.press('Enter');
        expected += marker + ' ' + line + ' Geplakt';
      }
      assert.equal(
        await text(page)
          .last()
          .evaluate((el) => el === document.activeElement),
        true,
      );
      assert.equal(await raw(page).inputValue(), expected);
      const tail = '\n\nVerder na ' + kind + '.\n\n';
      await text(page).last().fill(tail);
      expected += tail;
      assert.equal(await raw(page).inputValue(), expected);
    }
    // The form serializes exactly the Markdown seen by the reader.
    await checkForm(page, expected);
    await submit(page, 'Voorbeeld');
    const preview = page.locator('.voorbeeld > .md').first();
    for (const [kind] of kinds) {
      const tag = kind === 'quote' ? 'blockquote' : kind;
      assert.equal(await preview.locator(tag).count(), 1, kind);
      if (kind === 'ol' || kind === 'ul') {
        assert.equal(await preview.locator(tag + ' > li').count(), 2);
        assert.equal(
          await preview
            .locator(tag + ' > li')
            .last()
            .innerText(),
          'Tweede item',
        );
      }
    }
    // The heading uses the same face and font size as its rendered counterpart.
    for (const kind of ['h1', 'h2', 'h3']) {
      const style = (el) => {
        const { fontFamily, fontSize, fontWeight, lineHeight } = getComputedStyle(el);
        return { fontFamily, fontSize, fontWeight, lineHeight };
      };
      assert.deepEqual(
        await bodyFor(page, kind).evaluate(style),
        await preview.locator(kind).evaluate(style),
      );
    }
    await publishNew(page);
    const path = new URL(page.url()).pathname;
    const api = '/v1/paginas/' + path.split('/').at(-1);
    assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, expected);
    await page.goto(local + path + '/bewerken');
    for (const [kind] of kinds) {
      if (kind === 'ul' || kind === 'ol') {
        assert.equal(await items(page, kind).count(), 2);
        assert.equal(await sourceValue(items(page, kind).last()), 'Tweede item');
      } else assert.match(await sourceValue(bodyFor(page, kind)), new RegExp('^Tekst ' + kind));
    }
    const saved = await raw(page).inputValue();
    await checkForm(page, saved);
    const plain = await open(browser, path + '/bewerken', 320, { javaScriptEnabled: false });
    assert.equal(await raw(plain).inputValue(), saved);
    const plainSource = saved + '### Zonder script\n\n- Nog een item\n';
    await raw(plain).fill(plainSource);
    await submit(plain, 'Voorbeeld');
    assert.equal(await plain.locator('.voorbeeld ol > li').count(), 2);
    assert.equal(await plain.locator('.voorbeeld ul > li').count(), 3);
    await submit(plain, 'Opslaan', 303);
    assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, plainSource);
    await plain.close();
    await page.screenshot({ path: `${out}/${name}-structuur-${entrance}.png`, fullPage: true });
    await page.close();
  }

  const page = await open(browser);
  await moreAction(page, 'mode');
  const mixed = [
    '  ## Bestaande kop ##  ',
    'Setext-kop\n----------',
    '3)   Eerste item  \n     vervolgregel\n\n4) Tweede item',
    '* Los item\n* Nog een item',
    '- Buiten\n  - Genest met code\n\n    ```js\n    const n = 1;\n    ```',
    '> Citaat  \n> Tweede regel',
    '~~~samen:kanttekening\ntitel: Bijzonder\n\nTekst  \n~~~ ',
    '```js\n# geen kop\n- geen lijst\n/ci\n```',
    'Slot.  ',
  ].join('\n\n');
  await raw(page).fill(mixed);
  await moreAction(page, 'mode');
  assert.equal(await structure(page, 'h2').count(), 2);
  assert.equal(await structure(page, 'ol').getAttribute('start'), '3');
  assert.equal(await sourceValue(items(page, 'ol').first()), 'Eerste item  \nvervolgregel');
  assert.equal(await structure(page, 'ul').count(), 1);
  await checkForm(page, mixed);
  const second = items(page, 'ol').last();
  await second.fill('Aangepast item');
  const changed = mixed.replace(
    '3)   Eerste item  \n     vervolgregel\n\n4) Tweede item',
    '3) Eerste item  \n   vervolgregel\n4) Aangepast item',
  );
  assert.equal(await raw(page).inputValue(), changed);
  await page.keyboard.press('Control+z');
  assert.equal(await raw(page).inputValue(), mixed);
  await page.keyboard.press('Control+Shift+z');
  await checkForm(page, changed);
  await page.goto(local + '/p/a/nieuw');
  await page.locator('#pagina-titel').fill('Plakken en splitsen');
  await text(page).fill('Een geselecteerde regel\nEn nog één');
  await select(text(page), 0, (await sourceValue(text(page))).length);
  await insert(page).click();
  await choiceFor(page, 'ul').click();
  assert.equal(await items(page, 'ul').count(), 2);
  assert.equal(await raw(page).inputValue(), '- Een geselecteerde regel\n- En nog één');
  const secondItem = items(page, 'ul').last();
  await select(secondItem, 0);
  await secondItem.press('Backspace');
  assert.equal(await items(page, 'ul').count(), 1);
  assert.equal(await raw(page).inputValue(), '- Een geselecteerde regelEn nog één');
  await page.keyboard.press('Control+z');
  assert.equal(await items(page, 'ul').count(), 2);
  await secondItem.focus();
  await page.keyboard.insertText(' Plak <b>HTML</b>\n`code` en [weekplanning](/p/a)');
  const pasted = await sourceValue(secondItem);
  assert.match(pasted, /<b>HTML<\/b>\n`code` en \[weekplanning\]/);
  await select(secondItem, pasted.length);
  // Soft keyboards may send beforeinput without a separate Enter keydown.
  await secondItem.evaluate((field) => {
    const event = new InputEvent('beforeinput', {
      inputType: 'insertLineBreak',
      bubbles: true,
      cancelable: true,
    });
    field.dispatchEvent(event);
  });
  assert.equal(await items(page, 'ul').count(), 3);
  await items(page, 'ul').last().press('Enter');
  assert.equal(await items(page, 'ul').count(), 2);
  await page.keyboard.press('Control+z');
  assert.equal(await items(page, 'ul').count(), 3);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await items(page, 'ul').count(), 2);
  await submit(page, 'Voorbeeld');
  assert.equal(await page.locator('.voorbeeld ul b').count(), 0);
  assert.equal(await page.locator('.voorbeeld ul code').innerText(), 'code');
  const link = page.locator('.voorbeeld ul a');
  assert.equal(await link.innerText(), 'weekplanning');
  assert.equal(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), 'underline');
  assert.equal(await link.getAttribute('href'), '/p/a');
  await page.goto(local + '/p/a/nieuw');
  await page.locator('#pagina-titel').fill('Een lijst vóór een lijst');
  await moreAction(page, 'mode');
  await raw(page).fill('3. Bestaand\n4. Nog een item');
  await moreAction(page, 'mode');
  await select(text(page).first(), 0);
  await insert(page).click();
  await choiceFor(page, 'ol').click();
  await items(page, 'ol').first().fill('Nieuw');
  await items(page, 'ol').first().press('Enter');
  await page.keyboard.press('Enter');
  assert.equal(await raw(page).inputValue(), '1) Nieuw\n\n3. Bestaand\n4. Nog een item');
  await submit(page, 'Voorbeeld');
  assert.equal(await page.locator('.voorbeeld > .md ol').count(), 2);
  assert.equal(await page.locator('.voorbeeld > .md ol').last().getAttribute('start'), '3');
  await page.goto(local + '/p/a/nieuw');
  await text(page).fill('```js\n/\n```');
  await select(text(page), 7);
  await insert(page).click();
  assert.equal(await page.locator('[data-editor-menu] button:visible').count(), 0);
  await page.close();
  console.log(
    name +
      ': headings, both lists, quote, both entrances, Enter, undo/redo, paste, preview, reopen and exact mixed source OK',
  );
}
