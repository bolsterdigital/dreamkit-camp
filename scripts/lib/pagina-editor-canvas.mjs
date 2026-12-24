import assert from 'node:assert/strict';
import { select, sourceValue } from './pagina-editor-cursor.mjs';

const raw = (page) => page.locator('#pagina-tekst');
const text = (page) => page.locator('[data-field="text"]');
const toolbar = (page) => page.locator('.pagina-opmaak');
const action = (page, kind) => toolbar(page).locator(`[data-format="${kind}"]`);
const selection = (page) => page.evaluate(() => getSelection().toString().replaceAll('\u200b', ''));

export async function formattingGate(page, checkLayout, width, locale, name, out) {
  const field = text(page);
  await select(field, 0, 'Eerste'.length);
  await toolbar(page).waitFor();
  await page.keyboard.press('Tab');
  assert.ok(
    await action(page, 'bold').evaluate(
      (el) =>
        el === document.activeElement &&
        el.matches(':focus-visible') &&
        getComputedStyle(el).outlineStyle !== 'none',
    ),
  );
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowRight');
  await select(field, 0, 'Eerste'.length);
  await toolbar(page).waitFor();
  await checkLayout(page, width, locale, `${name} text formatting`);
  await page.screenshot({ path: `${out}/${name}-${locale}-${width}-opmaak.png`, caret: 'initial' });
  await action(page, 'link').tap();
  await toolbar(page).locator('input').fill('/p/a');
  await checkLayout(page, width, locale, `${name} link address`);
  await action(page, 'apply-link').tap();
  assert.equal(await selection(page), 'Eerste');
  assert.equal(
    await field
      .locator('[data-opmaak="link"]')
      .evaluate((el) => getComputedStyle(el).textDecorationLine),
    'underline',
  );
  await action(page, 'link').tap();
  await checkLayout(page, width, locale, `${name} remove link`);
  await page.screenshot({ path: `${out}/${name}-${locale}-${width}-link.png`, caret: 'initial' });
  await action(page, 'remove-link').tap();
  await page.keyboard.press('Escape');
  assert.equal(await raw(page).inputValue(), 'Eerste tekst.\n\nLaatste tekst.');
  await field.fill('a(b');
  await select(field, 1, 2);
  await page.keyboard.press('Control+b');
  const status = toolbar(page).getByRole('status');
  assert.equal(await status.isVisible(), true);
  assert.equal(
    await status.textContent(),
    await page
      .locator('[data-pagina-editor]')
      .evaluate((el) => JSON.parse(el.dataset.paginaEditor).formatUnavailable),
  );
  assert.equal(await raw(page).inputValue(), 'a(b');
  assert.equal(await selection(page), '(');
  await checkLayout(page, width, locale, name + ' formatting unavailable');
  assert.ok(await status.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.screenshot({
    path: out + '/' + name + '-' + locale + '-' + width + '-opmaak-onmogelijk.png',
  });
  await page.keyboard.press('Escape');
  await field.fill('Eerste tekst.\n\nLaatste tekst.');
}

// Compare visible text and the two emphasis styles character by character.
// Spaces may lie between adjacent Markdown runs; link coverage is significant.
async function formattedText(field) {
  return field.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const characters = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (const char of node.data.replaceAll('\u200b', '')) {
        characters.push({
          char,
          bold: Boolean(char.trim() && node.parentElement.closest('strong')),
          italic: Boolean(char.trim() && node.parentElement.closest('em')),
          link: Boolean(node.parentElement.closest('a, [data-opmaak="link"]')),
        });
      }
    }
    return characters;
  });
}

async function mixedFormattingFlow(browser, name, width, { open, submit, state, local, out }) {
  const page = await open(browser, '/p/a/nieuw', width, {
    hasTouch: width === 320,
    isMobile: width === 320,
  });
  const field = text(page);
  await page.locator('#pagina-titel').fill('Opmaak over selectieranden');
  const cases = [
    ['**Vet** normaal', 'Vet normaal', 'bold', false],
    ['Een **vette tekst** en gewoon', 'tte tekst en g', 'bold', true],
    ['Een **vette tekst** en gewoon', 'tte tekst en g', 'italic', false],
    ['Een *cursieve tekst* en gewoon', 'sieve tekst en g', 'italic', true],
    ['Een *cursieve tekst* en gewoon', 'sieve tekst en g', 'bold', false],
    ['Een gewoon en **vette tekst**', 'woon en vet', 'italic', true],
    ['Een gewoon en _cursieve tekst_', 'woon en cur', 'bold', false],
    ['Een ***vette tekst*** en gewoon', 'tte tekst en g', 'bold', true],
    ['Een ***vette tekst*** en gewoon', 'tte tekst en g', 'italic', false],
    ['Een **vet _cursief_ tekst** en gewoon', 't cursief te', 'bold', true],
    ['Een ***vette tekst*** en gewoon', 'tte te', 'italic', false],
    ['Een **vet** **gedrukt** woord', 'vet gedrukt', 'bold', true],
    ['Een [link](https://example.org) en gewoon', 'ink en', 'bold', false],
    ['Een [a\\[b\\]c](https://example.org/a) en gewoon', 'b]c en', 'italic', true],
    ['Een gewoon en [link](https://example.org/b) klaar', 'woon en li', 'bold', false],
    ['Een **vette tekst** en gewoon', 'tte tekst en g', 'link', true],
    ['Een **vet**gedrukt woord', 'gedrukt', 'bold', false],
    ['Een **vet**gedrukt woord', 'vet', 'bold', true],
    ['a**bc**de', 'cd', 'italic', false],
    ['a*bc*de', 'cd', 'bold', true],
    ['Een **vet**__gedrukt__ woord', 'vet', 'bold', false],
    ['a*bc**de**fg*hi', 'b', 'bold', true],
    ['a*bc**de**fg*hi', 'cd', 'italic', false],
    ['a*bc**de**fg*hi', 'ef', 'italic', true],
  ];
  const prefix = 'Voor __vast__  ';
  const suffix = '  _staart_ na.';
  const paragraphs = [];
  const expected = [];
  for (const [body, chosen, kind, backwards] of cases) {
    // Keep an unrelated mark and literal double spaces on either side.
    const source = prefix + body + suffix;
    await field.fill(source);
    const before = await formattedText(field);
    const visible = before.map(({ char }) => char).join('');
    const start = visible.indexOf(chosen);
    assert.ok(start >= 0, body);
    await field.evaluate(
      (el, [start, length, backwards]) => {
        // Select by DOM text offset to exercise both native selection directions,
        // including the one visible character of an escaped source pair.
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const points = [start, start + length].map((offset) => {
          walker.currentNode = el;
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (offset <= node.length) return [node, offset];
            offset -= node.length;
          }
          throw new Error('Selection outside the canvas');
        });
        el.focus();
        getSelection().setBaseAndExtent(...points[backwards ? 1 : 0], ...points[backwards ? 0 : 1]);
      },
      [start, chosen.length, backwards],
    );
    assert.equal(await selection(page), chosen, body);
    await toolbar(page).waitFor();
    const selected = before.slice(start, start + chosen.length);
    const remove =
      kind !== 'link' && selected.filter(({ char }) => char.trim()).every((char) => char[kind]);
    if (kind !== 'link')
      assert.equal(await action(page, kind).getAttribute('aria-pressed'), String(remove), body);
    const after = before.map((char, index) =>
      index >= start && index < start + chosen.length && (char.char.trim() || kind === 'link')
        ? { ...char, [kind]: !remove }
        : char,
    );
    if (kind === 'link') {
      await page.keyboard.press('Control+k');
      await toolbar(page).locator('input').fill('/p/a');
      await action(page, 'apply-link').click();
    } else await page.keyboard.press(kind === 'bold' ? 'Control+b' : 'Control+i');
    assert.equal(await selection(page), chosen, body);
    assert.deepEqual(await formattedText(field), after, body);
    const changed = await raw(page).inputValue();
    assert.ok(changed.startsWith(prefix) && changed.endsWith(suffix), changed);
    assert.notEqual(changed, source, body);
    await page.keyboard.press('Control+z');
    assert.equal(await raw(page).inputValue(), source, body);
    assert.deepEqual(await formattedText(field), before, body);
    assert.equal(await selection(page), chosen, body);
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await raw(page).inputValue(), changed, body);
    assert.deepEqual(await formattedText(field), after, body);
    assert.equal(await selection(page), chosen, body);
    if (kind === 'link') {
      // Removing the mixed link must also rejoin the emphasis on either side
      // of its former delimiters. The label's formatting and selection survive.
      await action(page, 'link').click();
      await action(page, 'remove-link').click();
      assert.equal(await selection(page), chosen, body);
      assert.deepEqual(await formattedText(field), before, body);
      const unlinked = await raw(page).inputValue();
      assert.ok(unlinked.startsWith(prefix) && unlinked.endsWith(suffix), unlinked);
      await page.keyboard.press('Control+z');
      assert.equal(await raw(page).inputValue(), changed, body);
      await page.keyboard.press('Control+Shift+z');
      assert.equal(await raw(page).inputValue(), unlinked, body);
      await page.keyboard.press('Control+z');
      assert.equal(await raw(page).inputValue(), changed, body);
      assert.deepEqual(await formattedText(field), after, body);
      const partial = changed.indexOf('tekst');
      await select(field, partial, partial + 3);
      await action(page, 'link').click();
      await action(page, 'remove-link').click();
      assert.equal(await selection(page), 'tek', body);
      assert.deepEqual(await formattedText(field), before, body);
      await page.keyboard.press('Control+z');
      assert.equal(await raw(page).inputValue(), changed, body);
      assert.equal(await selection(page), 'tek', body);
    }
    paragraphs.push(changed);
    expected.push(after);
  }
  await field.fill(paragraphs.join('\n\n'));
  await page.screenshot({
    path: out + '/' + name + '-' + width + '-canvas-gemengde-opmaak.png',
    fullPage: true,
    caret: 'initial',
  });
  await submit(page, 'Delen met project', 303);
  await page.locator('button[name=delen][value=zonder]').waitFor();
  await submit(page, 'Delen zonder bericht', 303);
  await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
  const path = new URL(page.url()).pathname;
  const read = page.locator('.md p');
  assert.equal(await read.count(), cases.length);
  for (let i = 0; i < cases.length; i++) {
    assert.deepEqual(await formattedText(read.nth(i)), expected[i], cases[i][0]);
  }
  assert.deepEqual(
    await page.locator('.md a').evaluateAll((links) => links.map((a) => a.getAttribute('href'))),
    ['https://example.org', 'https://example.org/a', 'https://example.org/b', '/p/a'],
  );
  assert.equal(
    (await state.asDeelnemerA('GET', '/v1/paginas/' + path.split('/').at(-1))).body.tekst,
    paragraphs.join('\n\n'),
  );
  await page.goto(local + path + '/bewerken');
  assert.equal(await raw(page).inputValue(), paragraphs.join('\n\n'));
  assert.deepEqual(
    await formattedText(text(page)),
    expected.flatMap((chars, i) => [
      ...(i
        ? [
            { char: '\n', bold: false, italic: false, link: false },
            { char: '\n', bold: false, italic: false, link: false },
          ]
        : []),
      ...chars,
    ]),
  );
  await page.close();
}

// Ordinary typing must preserve existing markup even when a native caret is
// sitting just inside an opening or closing delimiter.
async function nativeEditingFlow(browser, name, width, { open, submit, state, local, out }) {
  const page = await open(browser, '/p/a/nieuw', width, {
    hasTouch: width === 320,
    isMobile: width === 320,
  });
  const field = text(page);
  await page.locator('#pagina-titel').fill('Schrijven binnen bestaande opmaak');
  const prefix = 'Voor __vast__  ';
  const suffix = '  _staart_ na.';
  const link = 'https://example.org/a';
  const cases = [
    ['**Vetgedrukt**', 'Vet', 'bold', '\n\n', '**Vet**\n\n**gedrukt**'],
    ['**b c**', 'b', 'bold', '\n\n', '**b**\n\n **c**', '**b** **c**'],
    ['**b c**', 'b ', 'bold', '\n\n', '**b** \n\n**c**', '**b** **c**'],
    ['_Cursieftekst_', 'Cursief', 'italic', '\n\n', '_Cursief_\n\n_tekst_'],
    ['***Vetgedrukt***', 'Vet', 'bold', '\n\n', '***Vet***\n\n***gedrukt***'],
    ['**vet _cursief_ tekst**', 'cur', 'italic', '\n\n', '**vet _cur_**\n\n**_sief_ tekst**'],
    [`[linkwoord](${link})`, 'link', 'link', '\n\n', `[link](${link})\n\n[woord](${link})`],
    [
      `[**linkwoord**](${link})`,
      'link',
      'bold',
      '\n\n',
      `[**link**](${link})\n\n[**woord**](${link})`,
    ],
    ['**vette tekst**', '', 'bold', ' ', ' **vette tekst**'],
    ['**Vetgedrukt**', 'Vetgedrukt', 'bold', ' ', '**Vetgedrukt** '],
    ['**Vetgedrukt**', 'Vet', 'bold', 'meer\n\nnieuw', '**Vetmeer**\n\n**nieuwgedrukt**'],
    [`[a\\[b\\]c](${link})`, 'a[', 'link', '\n\n', `[a\\[](${link})\n\n[b\\]c](${link})`],
    ['**vet _cursief_ tekst**', 'cur', 'italic', 'X', '**vet _curXsief_ tekst**'],
    ['**Vetgedrukt**', 'Vet', 'bold', '日本', '**Vet日本gedrukt**'],
  ];
  const plain = (char) => ({ char, bold: false, italic: false, link: false });
  const caret = () =>
    field.evaluate((el) => {
      const current = getSelection();
      if (!current.isCollapsed || !el.contains(current.focusNode))
        throw new Error('Expected a collapsed caret within the canvas');
      const range = document.createRange();
      range.setStart(el, 0);
      range.setEnd(current.focusNode, current.focusOffset);
      return range.toString().replaceAll('\u200b', '').length;
    });
  const paragraphs = [];
  const expected = [];
  const targets = [];
  for (const [body, left, kind, inserted, changedBody, joinedBody = body] of cases) {
    const source = prefix + body + suffix;
    await field.fill(source);
    const before = await formattedText(field);
    // Locate the actual marked text node, including at the boundary of a mark.
    await field.evaluate(
      (el, [kind, left]) => {
        const nodes = [...el.querySelectorAll(`[data-opmaak="${kind}"]`)];
        const mark = nodes.find(
          (node) =>
            node.textContent.startsWith(left) && !['vast', 'staart'].includes(node.textContent),
        );
        if (!mark) throw new Error('Expected mark for ' + left);
        const walker = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT);
        let offset = left.length;
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (offset <= node.length) {
            el.focus();
            getSelection().setBaseAndExtent(node, offset, node, offset);
            return;
          }
          offset -= node.length;
        }
        throw new Error('Caret outside the mark');
      },
      [kind, left],
    );
    const position = await caret();
    const inherited = { ...before[position === before.length ? position - 1 : position] };
    if (inserted === '\n\n') await page.keyboard.press('Enter');
    else if (inserted === ' ') await page.keyboard.press('Space');
    else if (inserted === '日本') {
      if (name === 'chrome') {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.imeSetComposition', {
          text: inserted,
          selectionStart: inserted.length,
          selectionEnd: inserted.length,
        });
        await cdp.send('Input.insertText', { text: inserted });
        await cdp.detach();
      } else {
        await field.evaluate((el, data) => {
          el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
          el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data }));
        }, inserted);
      }
    } else if (inserted.includes('\n')) {
      await field.evaluate((el, inserted) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', inserted);
        el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
        );
      }, inserted);
    } else await page.keyboard.type(inserted);
    const changed = prefix + changedBody + suffix;
    assert.equal(await raw(page).inputValue(), changed, body);
    const after = [
      ...before.slice(0, position),
      ...Array.from(inserted, (char) => (char.trim() ? { ...inherited, char } : plain(char))),
      ...before.slice(position),
    ];
    assert.deepEqual(await formattedText(field), after, body);
    assert.equal(await caret(), position + inserted.length, body);
    await page.keyboard.press('Control+z');
    assert.equal(await raw(page).inputValue(), source, body);
    assert.deepEqual(await formattedText(field), before, body);
    assert.equal(await caret(), position, body);
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await raw(page).inputValue(), changed, body);
    assert.deepEqual(await formattedText(field), after, body);
    assert.equal(await caret(), position + inserted.length, body);
    if (inserted === '\n\n') {
      // Continue writing at the start of the second paragraph, with the
      // existing formatting and (where applicable) link still surrounding it.
      await page.keyboard.type('X');
      assert.deepEqual(await formattedText(field), [
        ...after.slice(0, position + 2),
        { ...before[position], char: 'X' },
        ...after.slice(position + 2),
      ]);
      assert.equal(await caret(), position + 3, body);
      await page.keyboard.press('Control+z');
      assert.equal(await raw(page).inputValue(), changed, body);
      await page.keyboard.press('Backspace');
      assert.equal(await raw(page).inputValue(), prefix + joinedBody + suffix, body);
      assert.deepEqual(await formattedText(field), before, body);
      assert.equal(await caret(), position, body);
      await page.keyboard.press('Control+z');
      assert.equal(await raw(page).inputValue(), changed, body);
      await page.keyboard.press('Control+Shift+z');
      assert.equal(await raw(page).inputValue(), prefix + joinedBody + suffix, body);
      await page.keyboard.press('Control+z');
      assert.equal(await caret(), position + inserted.length, body);
    }
    paragraphs.push(changed);
    const parts = [[]];
    for (const char of after) {
      if (char.char === '\n') {
        if (parts.at(-1).length) parts.push([]);
      } else parts.at(-1).push(char);
    }
    expected.push(...parts);
    if (body.includes(link)) targets.push(link, link);
  }

  // Replacement across a delimiter and insertion before punctuation may
  // require relocating a marker even when there is no paragraph break.
  for (const [body, startText, selectedText, changedBody, changedVisible] of [
    [
      'Een **vette tekst** en gewoon',
      'tte tekst',
      'tte tekst en g',
      'Een **ve**Xewoon',
      'Een veXewoon',
    ],
    ['a **(b)** c', '**(b)', '', 'a X(**b)** c', 'a X(b) c'],
  ]) {
    const source = prefix + body + suffix;
    await field.fill(source);
    const offset = source.indexOf(startText);
    const end = selectedText ? source.indexOf(' en g', offset) + ' en g'.length : offset;
    await select(field, offset, end);
    assert.equal(await selection(page), selectedText);
    await page.keyboard.type('X');
    const changed = prefix + changedBody + suffix;
    assert.equal(await raw(page).inputValue(), changed, body);
    const chars = await formattedText(field);
    assert.equal(
      chars.map(({ char }) => char).join(''),
      'Voor vast  ' + changedVisible + '  staart na.',
    );
    assert.equal(await field.locator('strong').last().textContent(), selectedText ? 've' : 'b)');
    await page.keyboard.press('Control+z');
    assert.equal(await raw(page).inputValue(), source, body);
    assert.equal(await selection(page), selectedText);
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await raw(page).inputValue(), changed, body);
    paragraphs.push(changed);
    expected.push(chars);
  }
  await field.fill(paragraphs.join('\n\n'));
  await page.screenshot({
    path: `${out}/${name}-${width}-canvas-tekstinvoer-opmaak.png`,
    fullPage: true,
    caret: 'initial',
  });
  await submit(page, 'Delen met project', 303);
  await page.locator('button[name=delen][value=zonder]').waitFor();
  await submit(page, 'Delen zonder bericht', 303);
  await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
  const path = new URL(page.url()).pathname;
  const read = page.locator('.md p');
  assert.equal(await read.count(), expected.length);
  for (let i = 0; i < expected.length; i++) {
    // Markdown-it trims spaces at paragraph edges. The source and editor
    // retain those spaces for subsequent edits.
    const chars = expected[i];
    const first = chars.findIndex(({ char }) => char.trim());
    const last = chars.findLastIndex(({ char }) => char.trim());
    assert.deepEqual(
      await formattedText(read.nth(i)),
      chars.slice(first, last + 1),
      'Read paragraph ' + i,
    );
  }
  assert.deepEqual(
    await page.locator('.md a').evaluateAll((links) => links.map((a) => a.getAttribute('href'))),
    targets,
  );
  assert.equal(
    (await state.asDeelnemerA('GET', '/v1/paginas/' + path.split('/').at(-1))).body.tekst,
    paragraphs.join('\n\n'),
  );
  await page.goto(local + path + '/bewerken');
  assert.equal(await raw(page).inputValue(), paragraphs.join('\n\n'));
  assert.deepEqual(
    await formattedText(text(page)),
    expected.flatMap((chars, i) => [...(i ? [plain('\n'), plain('\n')] : []), ...chars]),
  );
  await page.close();
}

export async function canvasFlow(browser, name, { open, checkForm, submit, state, local, out }) {
  for (const width of [1280, 320]) {
    const page = await open(browser, '/p/a/nieuw', width, {
      hasTouch: width === 320,
      isMobile: width === 320,
    });
    const field = text(page);
    await page.locator('#pagina-titel').fill('Samen de drukproef maken');
    await page.locator('#pagina-titel').press('Enter');
    assert.equal(
      await field.evaluate((el) => el.isContentEditable && el === document.activeElement),
      true,
    );
    await page.keyboard.type('Controleer vrijdag de paginanummers.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Lees de weekplanning samen.');
    const initial = 'Controleer vrijdag de paginanummers.\n\nLees de weekplanning samen.';
    assert.equal(await raw(page).inputValue(), initial);
    await page.screenshot({ path: `${out}/${name}-${width}-canvas-alineas.png`, caret: 'initial' });
    await page.keyboard.press('Backspace');
    await page.keyboard.type('.');
    assert.equal(await raw(page).inputValue(), initial);
    // A clipboard paste is plain source even when the clipboard also includes HTML.
    await field.evaluate((el) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', ' Plak **tekst**.');
      clipboardData.setData('text/html', '<b>andere tekst</b>');
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    assert.equal(await raw(page).inputValue(), initial + ' Plak **tekst**.');
    assert.equal(await field.locator('strong').innerText(), 'tekst');
    await page.keyboard.press('Control+z');
    // Chromium provides actual composition events via its input-method API.
    // WebKit's Playwright build cannot activate a system IME; exercise the
    // composition lifecycle there using browser events.
    if (name === 'chrome') {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', {
        text: '日本',
        selectionStart: 2,
        selectionEnd: 2,
      });
      await cdp.send('Input.insertText', { text: '日本' });
      await cdp.detach();
    } else {
      await field.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }));
      });
    }
    assert.equal(await raw(page).inputValue(), initial + '日本');
    await page.keyboard.press('Control+z');
    assert.equal(await raw(page).inputValue(), initial);
    if (width === 1280) {
      // Drag with the actual mouse from the first line into the next paragraph.
      const points = await field.evaluate(
        (el, [start, end]) =>
          [start, end].map((offset) => {
            const box = el.sourceRange(offset).getBoundingClientRect();
            return { x: box.left, y: box.top + box.height / 2 };
          }),
        [initial.indexOf('paginanummers'), initial.indexOf('Lees') + 4],
      );
      await page.mouse.move(points[0].x, points[0].y);
      await page.mouse.down();
      await page.mouse.move(points[1].x, points[1].y, { steps: 12 });
      await page.mouse.up();
      assert.equal(await selection(page), 'paginanummers.\n\nLees');
      await page.keyboard.press('Escape');
    }
    // Native selection across ordinary paragraphs via the keyboard. No editing
    // field boundary lies between them.
    await page.keyboard.press('Home');
    await select(field, initial.indexOf('paginanummers'));
    for (let i = 0; i < 'paginanummers.\n\nLees'.length; i++)
      await page.keyboard.press('Shift+ArrowRight');
    assert.equal(await selection(page), 'paginanummers.\n\nLees');
    await toolbar(page).waitFor();
    await action(page, 'bold').click();
    assert.equal(await selection(page), 'paginanummers.\n\nLees');
    assert.equal(await field.locator('strong').count(), 2);
    await page.keyboard.press('Control+z');
    assert.equal(await raw(page).inputValue(), initial);
    assert.equal(await selection(page), 'paginanummers.\n\nLees');
    await page.keyboard.press('Control+Shift+z');
    await action(page, 'bold').click();
    assert.equal(await raw(page).inputValue(), initial);
    assert.equal(await selection(page), 'paginanummers.\n\nLees');
    await select(field, 0, 'Controleer vrijdag'.length);
    await page.keyboard.press('Control+b');
    assert.equal(await field.locator('strong').innerText(), 'Controleer vrijdag');
    const inBold = (await raw(page).inputValue()).indexOf('vrijdag');
    await select(field, inBold, inBold + 'vrijdag'.length);
    await page.keyboard.press('Control+b');
    assert.equal(await field.locator('strong').innerText(), 'Controleer');
    assert.equal(await selection(page), 'vrijdag');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    assert.equal(await raw(page).inputValue(), initial);
    const word = 'vrijdag';
    const offset = initial.indexOf(word);
    await select(field, offset, offset + word.length);
    await page.keyboard.press('Control+b');
    assert.equal(await field.locator('strong').textContent(), word);
    assert.equal(await selection(page), word);
    await page.keyboard.press('Control+i');
    assert.equal(await field.locator('em, [data-opmaak="both"]').textContent(), word);
    assert.equal(await selection(page), word);
    await page.keyboard.press('Control+z');
    assert.equal(await field.locator('em, [data-opmaak="both"]').count(), 0);
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await field.locator('em, [data-opmaak="both"]').count(), 1);
    await action(page, 'italic').click();
    assert.equal(await field.locator('em, [data-opmaak="both"]').count(), 0);
    await action(page, 'bold').click();
    assert.equal(await raw(page).inputValue(), initial);
    assert.equal(await selection(page), word);
    await page.keyboard.press('Escape');
    assert.equal(await toolbar(page).isVisible(), false);
    assert.equal(await selection(page), word);
    const linkText = 'weekplanning';
    const start = initial.indexOf(linkText);
    await select(field, start, start + linkText.length);
    await page.keyboard.press('Control+k');
    const url = toolbar(page).locator('input');
    await url.fill('ftp://example.org/planning');
    await url.press('Enter');
    assert.equal(await url.evaluate((el) => el.validity.customError), true);
    assert.equal(await raw(page).inputValue(), initial);
    await page.keyboard.press('Escape');
    assert.equal(await selection(page), linkText);
    assert.equal(await url.isDisabled(), true);
    assert.equal(await raw(page).evaluate((el) => el.form.checkValidity()), true);
    await page.keyboard.press('Control+k');
    await url.fill('/p/a');
    await url.press('Enter');
    assert.equal(await selection(page), linkText);
    assert.equal(await field.locator('[data-opmaak="link"]').textContent(), linkText);
    await action(page, 'link').click();
    assert.equal(await url.inputValue(), '/p/a');
    await url.fill('https://example.org/planning');
    await action(page, 'apply-link').click();
    assert.equal(await selection(page), linkText);
    assert.ok(
      (await raw(page).inputValue()).includes('[weekplanning](https://example.org/planning)'),
    );
    await action(page, 'link').click();
    await action(page, 'remove-link').click();
    assert.equal(await raw(page).inputValue(), initial);
    await page.keyboard.press('Control+z');
    assert.ok(
      (await raw(page).inputValue()).includes('[weekplanning](https://example.org/planning)'),
    );
    await action(page, 'link').click();
    await url.fill('/p/a');
    await action(page, 'apply-link').click();
    const linked = await raw(page).inputValue();
    await select(field, linked.length);
    await page.keyboard.press('Enter');
    await page.keyboard.type('/kop 2');
    await page.keyboard.press('Enter');
    const heading = page.locator('[data-kind="h2"] [data-field="body"]');
    await heading.fill('Wat moet er gebeuren?');
    await heading.press('Enter');
    await page.keyboard.type('/ops');
    await page.keyboard.press('Enter');
    await page.locator('[data-field="item-0"]').fill('Controleer de opmaak.');
    await page.keyboard.press('Enter');
    await page.locator('[data-field="item-1"]').fill('Stuur de drukproef door.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/ci');
    await page.keyboard.press('Enter');
    await page
      .locator('[data-kind="quote"] [data-field="body"]')
      .fill('We hebben nog tijd tot vrijdag.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.locator('[data-editor-insert]').click();
    await page.locator('[data-editor-menu] [data-kind="kanttekening"]').click();
    await page.locator('[data-kind="kanttekening"] [data-field="title"]').fill('Afspraak');
    await page
      .locator('[data-kind="kanttekening"] [data-field="body"]')
      .fill('Laat het weten als iets ontbreekt.');
    await page
      .locator('[data-kind="kanttekening"]')
      .getByRole('button', { name: 'Verder schrijven' })
      .click();
    await page.keyboard.type('Daarna kan de poster naar de drukker.');
    await page.keyboard.press('End');
    let expected = await raw(page).inputValue();
    assert.match(expected, /## Wat moet er gebeuren\?/);
    assert.match(expected, /- Controleer de opmaak\.\n- Stuur de drukproef door\./);
    assert.match(expected, /> We hebben nog tijd tot vrijdag\./);
    assert.match(
      expected,
      /```samen:kanttekening\ntitel: Afspraak\n\nLaat het weten als iets ontbreekt\.\n```/,
    );
    assert.match(expected, /Daarna kan de poster naar de drukker\.$/);
    const last = text(page).last();
    assert.equal(
      await last.evaluate(
        (el) => el === document.activeElement && getComputedStyle(el).borderWidth === '0px',
      ),
      true,
    );
    await page.screenshot({
      path: `${out}/${name}-${width}-canvas-nieuw.png`,
      fullPage: true,
      caret: 'initial',
    });
    await checkForm(page, expected);
    await submit(page, 'Privé bewaren', 303);
    assert.equal(await raw(page).inputValue(), expected);
    const privateTail = text(page).last();
    await select(privateTail, (await sourceValue(privateTail)).length);
    await page.keyboard.type(' Privé verder.');
    assert.equal(await raw(page).inputValue(), expected + ' Privé verder.');
    state.at(new Date(+state.now() + 60_000).toISOString());
    await submit(page, 'Privé bewaren', 303);
    expected += ' Privé verder.';
    assert.equal(await raw(page).inputValue(), expected);
    await select(text(page).last(), (await sourceValue(text(page).last())).length);
    await page.screenshot({
      path: `${out}/${name}-${width}-canvas-prive.png`,
      fullPage: true,
      caret: 'initial',
    });
    await submit(page, 'Delen met project', 200);
    await submit(page, 'Delen zonder bericht', 303);
    await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
    const path = new URL(page.url()).pathname;
    const api = '/v1/paginas/' + path.split('/').at(-1);
    assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, expected);
    const readLink = page.locator('.md a').filter({ hasText: linkText });
    assert.equal(await readLink.getAttribute('href'), '/p/a');
    assert.equal(
      await readLink.evaluate((el) => getComputedStyle(el).textDecorationLine),
      'underline',
    );
    const proseStyle = (el) => {
      const { fontFamily, fontSize, fontWeight, lineHeight } = getComputedStyle(el);
      return { fontFamily, fontSize, fontWeight, lineHeight };
    };
    const readStyle = await page.locator('.md p').first().evaluate(proseStyle);
    await readLink.focus();
    await page.keyboard.press('Shift');
    assert.ok(
      await readLink.evaluate(
        (el) =>
          el === document.activeElement &&
          el.matches(':focus-visible') &&
          getComputedStyle(el).outlineStyle !== 'none',
      ),
    );
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/p\/a$/);
    await page.goto(local + path + '/bewerken');
    assert.deepEqual(await text(page).first().evaluate(proseStyle), readStyle);
    assert.equal(await raw(page).inputValue(), expected);
    assert.equal(await text(page).first().locator('[data-opmaak="link"]').textContent(), linkText);
    assert.equal(
      await page.locator('[data-kind="h2"] [data-field="body"]').textContent(),
      'Wat moet er gebeuren?\u200b',
    );
    await select(text(page).last(), (await sourceValue(text(page).last())).length);
    await page.keyboard.type(' Afgesproken.');
    assert.equal(await raw(page).inputValue(), expected + ' Afgesproken.');
    await page.screenshot({
      path: `${out}/${name}-${width}-canvas-bestaand.png`,
      fullPage: true,
      caret: 'initial',
    });
    state.at(new Date(+state.now() + 60_000).toISOString());
    await submit(page, 'Opslaan', 303);
    assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, expected + ' Afgesproken.');
    await page.goto(local + path + '/bewerken');
    assert.equal(await raw(page).inputValue(), expected + ' Afgesproken.');
    await page.close();
    await mixedFormattingFlow(browser, name, width, { open, submit, state, local, out });
    await nativeEditingFlow(browser, name, width, { open, submit, state, local, out });
  }
  console.log(
    `${name}: native selection across paragraphs, mixed formatting and typing within marks, link edit and remove, undo/redo, canvas, saved page and private draft OK`,
  );
}
