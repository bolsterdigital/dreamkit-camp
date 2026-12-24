import { submitWritingForm as submit } from './lib/pagina-bewaarproef.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { serve } from '@hono/node-server';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';
import { leesBlok } from '../src/blocks/index.ts';
import { samenBlokken } from '../src/blocks/markdown.ts';
import {
  checkMenuPosition,
  longWritingProof,
  select,
  sourceValue,
} from './lib/pagina-editor-cursor.mjs';
import { cursorRaceProof, structureFlow } from './lib/pagina-editor-structuur.mjs';

import { canvasFlow } from './lib/pagina-editor-canvas.mjs';
import { layoutGate } from './lib/pagina-editor-gate.mjs';

const out = '.scratch/sam118';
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
const newPath = '/p/a/nieuw';
const raw = (page) => page.locator('#pagina-tekst');
const text = (page) => page.locator('[data-field="text"]');
const block = (page, kind) => page.locator(`.pagina-editor-kaart[data-kind="${kind}"]`);
const titles = (page) => block(page, 'kanttekening').locator('[data-field="title"]');
const bodies = (page) => block(page, 'kanttekening').locator('[data-field="body"]');
const menu = (page) => page.locator('[data-editor-menu]');
const cards = (page) => block(page, 'kanttekening');
const choiceFor = (page, kind) => menu(page).locator(`[data-kind="${kind}"]`);
async function moreAction(page, action) {
  const more = page.locator('[data-editor-more]');
  if (!(await more.evaluate((el) => el.open))) await more.locator(':scope > summary').click();
  await more.locator(`[data-editor-${action}]`).click();
}
const insert = (page) => page.locator('[data-editor-insert]');
const note = (title, body, fence = '```') =>
  `${fence}samen:kanttekening\ntitel: ${title}\n\n${body}\n${fence}`;
const first = 'Vrijdag gaat de poster naar de drukker.';
const last = 'De rest van het plan blijft staan.';
const before = first + '\n\n';
const after = '\n\n' + last;
const body = 'Kun je vóór woensdag reageren?';
const body2 = body.replace('woensdag', 'donderdag');
const expected = before + note('Je akkoord', body) + after;

async function open(browser, path = newPath, width = 1280, options = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, ...options });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (err) => {
    throw err;
  });
  assert.equal((await page.goto(local + path)).status(), 200);
  if (options.javaScriptEnabled !== false && path.match(/nieuw|bewerken/))
    await page.locator('[data-editor-fields]').waitFor();
  return page;
}

async function checkForm(page, expectedSource) {
  assert.equal(await raw(page).inputValue(), expectedSource);
  await moreAction(page, 'mode');
  assert.equal(await raw(page).isVisible(), true);
  assert.equal(await raw(page).inputValue(), expectedSource);
  await moreAction(page, 'mode');
  assert.equal(await raw(page).inputValue(), expectedSource);
}

async function publishNew(page) {
  await submit(page, 'Delen met project', 303);
  await page.locator('button[name=delen][value=zonder]').waitFor();
  await submit(page, 'Delen zonder bericht', 303);
  await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
}

async function flow(browser, name) {
  session = state.cookies.deelnemerA;
  const page = await open(browser);
  assert.equal(await page.locator('html').getAttribute('lang'), 'nl', name + ' initial locale');
  await page.locator('#pagina-titel').fill('De proefdruk');
  await text(page).fill(before + after);
  await select(text(page), before.length);
  await page.keyboard.type('/ka');
  assert.equal(await menu(page).isVisible(), true);
  const choice = choiceFor(page, 'kanttekening');
  await page.keyboard.press('ArrowDown');
  assert.equal(
    await choice.evaluate(
      (el) =>
        el === document.activeElement &&
        el.matches(':focus-visible') &&
        getComputedStyle(el).outlineStyle === 'solid',
    ),
    true,
  );
  await checkMenuPosition(page, menu(page), text(page));
  await page.screenshot({ path: `${out}/${name}-wide-menu.png`, fullPage: true });
  assert.match(await choiceFor(page, 'kanttekening').innerText(), /^Kanttekening\s+\+$/);
  await page.keyboard.press('Escape');
  assert.equal(await menu(page).isVisible(), false);
  assert.equal(await sourceValue(text(page)), before + '/ka' + after);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('a');
  await page.keyboard.press('Enter');
  assert.equal(await titles(page).count(), 1);
  assert.equal(await titles(page).evaluate((el) => el === document.activeElement), true);
  // Undo the insertion (the slash command is restored), then redo it.
  await moreAction(page, 'undo');
  assert.equal(await cards(page).count(), 0);
  assert.equal(await raw(page).inputValue(), before + '/ka' + after);
  await moreAction(page, 'redo');
  await titles(page).fill('Je akkoord');
  await bodies(page).fill(body);
  await checkForm(page, expected);
  // Change body and undo with the keyboard.
  await bodies(page).fill(body2);
  await page.keyboard.press('Control+z');
  assert.equal(await bodies(page).inputValue(), body);
  assert.equal(await raw(page).inputValue(), expected);
  await submit(page, 'Voorbeeld');
  assert.equal(await page.locator('.voorbeeld .document-kanttekening').count(), 1);
  assert.equal(
    await page.locator('.voorbeeld .document-kanttekening').innerText(),
    'Je akkoord\n\n' + body,
  );
  await publishNew(page);
  const path = new URL(page.url()).pathname;
  const api = '/v1/paginas/' + path.split('/').at(-1);
  const stored = await state.asDeelnemerA('GET', api);
  assert.equal(stored.body.tekst, expected);
  assert.equal(stored.body.status, 'gepubliceerd');
  assert.equal(await page.locator('.document-kanttekening').count(), 1);

  // Existing passage conversation must still be reachable after editing the card.
  const thread = await state.asBeheerderA('POST', api + '/passages', {
    citaat: first,
    tekst: 'Een gesprek bij de bestaande alinea.',
    versie: stored.body.gewijzigd,
  });
  assert.equal(thread.status, 201);
  const edit = path + '/bewerken';
  await page.goto(local + edit);
  assert.equal(await titles(page).inputValue(), 'Je akkoord');
  await bodies(page).fill(body2);
  const revised = expected.replace(body, body2);
  await checkForm(page, revised);
  const other = await open(browser, edit);
  state.at(new Date(+state.now() + 60_000).toISOString());
  await submit(page, 'Opslaan', 303);
  assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, revised);
  assert.equal(
    await page.getByText('Een gesprek bij de bestaande alinea.', { exact: true }).count(),
    1,
  );
  await bodies(other).fill('Mijn eigen versie');
  const conflict = expected.replace(body, 'Mijn eigen versie');
  await submit(other, 'Opslaan', 409);
  await checkForm(other, conflict);
  assert.equal(await other.locator('.huidige').first().isVisible(), true);
  await bodies(other).fill('x'.repeat(100_001));
  // The unresolved comparison keeps local edits and prevents another publication.
  assert.equal(await bodies(other).inputValue(), 'x'.repeat(100_001));
  await moreAction(other, 'mode');
  assert.ok((await raw(other).inputValue()).includes('x'.repeat(100_001)));
  await raw(other).fill(revised);
  await other.locator('button[name=herstel]').click();
  await other.waitForFunction(
    () => document.querySelector('[data-bewaarstatus]')?.textContent.trim() === 'Bewaard',
  );
  await submit(other, 'Opslaan', 303);
  await other.close();

  // The plain form and shared renderer remain usable without scripting.
  const plain = await open(browser, edit, 320, { javaScriptEnabled: false });
  assert.equal(await raw(plain).isVisible(), true);
  assert.equal(await raw(plain).inputValue(), revised);
  assert.equal(await plain.locator('[data-pagina-editor]').isVisible(), false);
  await submit(plain, 'Voorbeeld');
  assert.equal(await plain.locator('.voorbeeld .document-kanttekening').count(), 1);
  await raw(plain).fill(revised.replace('donderdag', 'vrijdag'));
  await submit(plain, 'Opslaan', 303);
  assert.equal(
    (await state.asDeelnemerA('GET', api)).body.tekst,
    revised.replace('donderdag', 'vrijdag'),
  );
  await plain.goto(local + path);
  assert.equal(await plain.locator('.document-kanttekening').count(), 1);
  await plain.close();
  await page.close();
  console.log(
    name + ': slash, undo/redo, preview, save, reopen, conflict, length, passage and plain form OK',
  );
}

async function sourceProof(browser, name) {
  const page = await open(browser);
  await moreAction(page, 'mode');
  const firstCard = '  ~~~~samen:kanttekening\n  titel:  Eerste  \n  \n  Tekst  \n  ~~~~  ';
  const secondCard = note('Tweede', 'Voorbeeld met `code` en\n```js\nconst a = 1;\n```', '````');
  const mixed = [
    '\nTekst met twee spaties  \n\n| Kolom | Waarde |\n| --- | --- |\n| A | B |',
    firstCard,
    '```samen:taak\n' + state.ids.taakA + '\n```',
    '```samen:afbeelding\nid: 123\nalt: Voorbeeld\n```',
    '> ```samen:kanttekening\n> titel: Genest\n>\n> Niet bewerken\n> ```',
    '```js\nconst route = "/ka";\n```',
    secondCard,
    '```samen:onbekend\nwaarde: tekst\n```',
    '```samen:kanttekening\ntitel: Onvolledig\n\nOpen',
  ].join('\n\n');
  await raw(page).fill(mixed);
  await moreAction(page, 'mode');
  assert.equal(await cards(page).count(), 2);
  await checkForm(page, mixed);
  // Change ordinary text sharing a source region with a table. Unchanged
  // source, including the table and every other block, must remain identical.
  const prose = text(page).first();
  const start = mixed.indexOf('Tekst met twee spaties');
  await select(prose, start, start + 'Tekst'.length);
  await page.keyboard.type('Bron');
  assert.equal(
    await raw(page).inputValue(),
    mixed.replace('Tekst met twee spaties', 'Bron met twee spaties'),
  );
  await page.keyboard.press('Control+z');
  // Every typed letter is an undo step, as in the other writing proofs.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  assert.equal(await raw(page).inputValue(), mixed);
  // The supported source is validated by the actual server block schema.
  assert.ok(
    samenBlokken(mixed)
      .filter((b) => b.naam === 'kanttekening')
      .every((b) => leesBlok(b.naam, b.inhoud).ok),
  );
  await bodies(page).last().fill('Nieuwe tekst met <b>HTML</b>\n```\nletterlijk\n```');
  const changed = mixed.replace(
    secondCard,
    note('Tweede', 'Nieuwe tekst met <b>HTML</b>\n```\nletterlijk\n```', '````'),
  );
  await checkForm(page, changed);
  const parsed = samenBlokken(changed).filter((b) => b.naam === 'kanttekening')[2];
  assert.ok(leesBlok(parsed.naam, parsed.inhoud).ok);
  await cards(page).last().getByRole('button', { name: 'Naar gewone tekst' }).click();
  assert.equal(await cards(page).count(), 1);
  assert.equal(
    await raw(page).inputValue(),
    changed.replace(
      note('Tweede', 'Nieuwe tekst met <b>HTML</b>\n```\nletterlijk\n```', '````'),
      'Tweede\n\nNieuwe tekst met <b>HTML</b>\n```\nletterlijk\n```',
    ),
  );
  await moreAction(page, 'undo');
  assert.equal(await raw(page).inputValue(), changed);
  await cards(page).last().getByRole('button', { name: 'Verwijderen' }).click();
  assert.equal(
    await raw(page).inputValue(),
    changed.replace(
      note('Tweede', 'Nieuwe tekst met <b>HTML</b>\n```\nletterlijk\n```', '````'),
      '',
    ),
  );
  await moreAction(page, 'undo');
  assert.equal(await raw(page).inputValue(), changed);

  const validSource = [
    'Een tabel.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
    firstCard,
    '```samen:taak\n' + state.ids.taakA + '\n```',
    secondCard,
    'Slot.  ',
  ].join('\n\n');
  const saved = await state.asDeelnemerA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Twee kaders',
    tekst: validSource,
  });
  assert.equal(saved.status, 201);
  const api = '/v1/paginas/' + saved.body.id;
  await page.goto(local + '/b/' + saved.body.id + '/bewerken');
  assert.equal(await cards(page).count(), 2);
  await bodies(page).last().fill('Een aangepaste tweede tekst.');
  const revised = validSource.replace(secondCard, note('Tweede', 'Een aangepaste tweede tekst.'));
  await checkForm(page, revised);
  await submit(page, 'Opslaan', 303);
  assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, revised);

  // Plus respects the saved caret even when focus moves to the menu. A pasted
  // closing fence stays within the card, and HTML remains ordinary text.
  await page.goto(local + newPath);
  await text(page).fill(first + last);
  await select(text(page), first.length);
  await insert(page).click();
  await choiceFor(page, 'kanttekening').click();
  await page.keyboard.press('Escape');
  assert.equal(await cards(page).count(), 0);
  assert.equal(await raw(page).inputValue(), first + last);
  await insert(page).click();
  await choiceFor(page, 'kanttekening').click();
  await titles(page).fill('');
  await bodies(page).focus();
  await page.keyboard.insertText('<b>HTML</b>\n```\ninhoud\n```');
  await page.locator('#pagina-titel').fill('Proef met geplakte tekst');
  await page.getByRole('button', { name: 'Delen met project', exact: true }).click();
  assert.equal(await titles(page).evaluate((el) => el.validity.valid), false);
  assert.equal(await new URL(page.url()).pathname, newPath);
  await titles(page).fill('x'.repeat(161));
  await page.getByRole('button', { name: 'Delen met project', exact: true }).click();
  assert.equal(await titles(page).evaluate((el) => el.validity.valid), false);
  await titles(page).fill('Geplakte tekst');
  const pasted =
    first + '\n' + note('Geplakte tekst', '<b>HTML</b>\n```\ninhoud\n```', '````') + '\n' + last;
  assert.equal(await raw(page).inputValue(), pasted);
  await submit(page, 'Voorbeeld');
  assert.equal(await page.locator('.voorbeeld .document-kanttekening b').count(), 0);
  assert.equal(
    await page.locator('.voorbeeld .document-kanttekening code').innerText(),
    'inhoud\n',
  );
  assert.equal(await cards(page).count(), 1);
  // Invalid closed fences remain editable as ordinary source too.
  const invalid = [note('', 'Tekst'), note('x'.repeat(161), 'Tekst'), note('Titel', '')].join(
    '\n\n',
  );
  await moreAction(page, 'mode');
  await raw(page).fill(invalid);
  await moreAction(page, 'mode');
  assert.equal(await cards(page).count(), 0);
  await checkForm(page, invalid);
  // Slash in a URL or ordinary sentence, and on an empty line of a fenced example.
  await page.goto(local + newPath);
  for (const prefix of ['https://camp.dreamkit.eu', 'Zie dit ', '```js\n']) {
    await text(page).fill(prefix);
    await text(page).press('End');
    await page.keyboard.type('/ka');
    assert.equal(await menu(page).isVisible(), false);
    assert.equal(await raw(page).inputValue(), prefix + '/ka');
  }
  await page.close();
  console.log(
    name +
      ': exact source, second-card-only edit, unknown/nested/unclosed, convert/remove/undo, paste and plus OK',
  );
}

async function draftProof(browser) {
  session = state.cookies.beheerderA;
  const page = await open(browser);
  const kind = page.getByLabel('Soort', { exact: true });
  assert.deepEqual(
    await kind.locator('option').evaluateAll((options) => options.map((o) => o.value)),
    ['briefing', 'notitie', 'plan', 'idee'],
  );
  assert.equal(await kind.inputValue(), 'notitie');
  await kind.focus();
  await kind.selectOption('plan');
  assert.equal(await kind.inputValue(), 'plan');
  assert.equal(await kind.evaluate((el) => el.matches(':focus-visible')), true);
  await page.locator('#pagina-titel').fill('Concept met een kanttekening');
  await text(page).fill('Een concept.');
  await select(text(page), 'Een concept.'.length);
  await insert(page).click();
  await choiceFor(page, 'kanttekening').click();
  await titles(page).fill('Een vraag');
  await bodies(page).fill('Kun je dit lezen?');
  assert.ok(await page.locator('button[name=werkactie][value=concept]').isVisible());
  await submit(page, 'Opslaan', 303);
  const api = '/v1/paginas/' + new URL(page.url()).pathname.split('/').at(-1);
  assert.equal((await state.asBeheerderA('GET', api)).body.status, 'concept');
  assert.equal((await state.asBeheerderA('GET', api)).body.soort, 'plan');
  assert.equal((await state.asDeelnemerA('GET', api)).status, 404);
  await page.close();
}

async function mixedFlow(browser, name) {
  session = state.cookies.deelnemerA;
  const page = await open(browser);
  const originalNote = '  ~~~samen:kanttekening\n  titel:  Bestaand  \n  \n  Tekst  \n  ~~~  ';
  const prefix = 'Vooraf.  \n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n' + originalNote + '\n\n';
  const paragraph = 'Een **belangrijk** citaat.\nDe tweede regel.';
  const suffix = 'Slot.  \n\n```samen:taak\n' + state.ids.taakA + '\n```';
  const initial = prefix + paragraph + '\n\n\n\n' + suffix;
  const quote = (body) =>
    body
      .split('\n')
      .map((line) => '> ' + line)
      .join('\n');
  const details = (title, body, fence = '```') =>
    `${fence}samen:details\ntitel: ${title}\n\n${body}\n${fence}`;
  const quoteBody = () => block(page, 'quote').locator('[data-field="body"]');
  const detailsTitle = () => block(page, 'details').locator('[data-field="title"]');
  const detailsBody = () => block(page, 'details').locator('[data-field="body"]');
  assert.equal(await page.getByLabel('Soort', { exact: true }).inputValue(), 'notitie');
  await page.getByLabel('Soort', { exact: true }).selectOption('idee');
  await page.locator('#pagina-titel').fill('Drie soorten blokken');
  await moreAction(page, 'mode');
  await raw(page).fill(initial);
  await moreAction(page, 'mode');
  await checkForm(page, initial);

  // Select an entire paragraph, open the common menu and cancel without losing the selection.
  const field = text(page).last();
  await select(field, 2, 2 + paragraph.length);
  assert.equal(
    await field.evaluate((el) => !!el.parentElement.querySelector('[data-editor-insert]')),
    true,
  );
  await insert(page).click();
  await page.keyboard.press('Escape');
  assert.deepEqual(await field.evaluate((el) => [el.selectionStart, el.selectionEnd]), [
    2,
    2 + paragraph.length,
  ]);
  await insert(page).click();
  await page.screenshot({ path: `${out}/${name}-wide-all-choices.png`, fullPage: true });
  await page.keyboard.press('ArrowDown');
  assert.equal(
    await choiceFor(page, 'quote').evaluate(
      (el) => el === document.activeElement && el.matches(':focus-visible'),
    ),
    true,
  );
  assert.equal(
    await choiceFor(page, 'kanttekening').evaluate((el) => el.matches(':focus-visible')),
    false,
  );
  await page.keyboard.press('Tab');
  assert.equal(
    await choiceFor(page, 'details').evaluate((el) => el === document.activeElement),
    true,
  );
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  assert.equal(await sourceValue(quoteBody()), paragraph);
  assert.equal(await quoteBody().evaluate((el) => el === document.activeElement), true);
  const quoted = initial.replace(paragraph, quote(paragraph));
  assert.equal(await raw(page).inputValue(), quoted);
  await moreAction(page, 'undo');
  assert.equal(await raw(page).inputValue(), initial);
  await moreAction(page, 'redo');
  assert.equal(await raw(page).inputValue(), quoted);

  await select(text(page).last(), 2);
  await page.keyboard.type('/uit');
  assert.equal(await menu(page).getByRole('button').count(), 1);
  await page.keyboard.press('Enter');
  assert.equal(await detailsTitle().evaluate((el) => el === document.activeElement), true);
  await moreAction(page, 'undo');
  assert.ok((await raw(page).inputValue()).includes('/uit'));
  await moreAction(page, 'redo');
  const keep = block(page, 'details').getByRole('button', { name: 'Verder schrijven' });
  await keep.click();
  assert.equal(await detailsTitle().evaluate((el) => el.validity.customError), true);
  await detailsTitle().fill('Toelichting');
  await detailsBody().fill('De tekst met **opmaak**.');
  await keep.click();
  assert.equal(
    await text(page)
      .last()
      .evaluate((el) => el === document.activeElement),
    true,
  );
  const expected =
    prefix +
    quote(paragraph) +
    '\n\n' +
    details('Toelichting', 'De tekst met **opmaak**.') +
    '\n\n' +
    suffix;
  await checkForm(page, expected);
  await page.locator('[data-pagina-editor]').screenshot({ path: `${out}/${name}-mixed.png` });
  await submit(page, 'Voorbeeld');
  assert.equal(await page.getByLabel('Soort', { exact: true }).inputValue(), 'idee');
  assert.equal(
    await page.locator('.voorbeeld blockquote').innerText(),
    'Een belangrijk citaat.\nDe tweede regel.',
  );
  assert.equal(
    await page.locator('.voorbeeld details.document-details summary').innerText(),
    'Toelichting',
  );
  await page.locator('.voorbeeld details.document-details summary').click();
  assert.equal(
    await page.locator('.voorbeeld details.document-details strong').innerText(),
    'opmaak',
  );
  await publishNew(page);
  const path = new URL(page.url()).pathname;
  const api = '/v1/paginas/' + path.split('/').at(-1);
  assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, expected);
  const edit = path + '/bewerken';
  await page.goto(local + edit);
  assert.equal(await page.locator('.pagina-editor-kaart').count(), 3);
  await checkForm(page, expected);

  const revisedQuote = 'Nieuw citaat.\n\nMet tweede alinea.';
  const revisedDetails = 'Plak <b>HTML</b> en\n```\ncode\n```';
  await quoteBody().fill(revisedQuote);
  await page.keyboard.press('Control+z');
  assert.equal(await sourceValue(quoteBody()), paragraph);
  await moreAction(page, 'redo');
  await detailsTitle().fill('Nieuwe toelichting');
  await detailsBody().fill(revisedDetails);
  await moreAction(page, 'undo');
  assert.equal(await detailsBody().inputValue(), 'De tekst met **opmaak**.');
  await moreAction(page, 'redo');
  const revised = expected
    .replace(quote(paragraph), quote(revisedQuote))
    .replace(
      details('Toelichting', 'De tekst met **opmaak**.'),
      details('Nieuwe toelichting', revisedDetails, '````'),
    );
  await checkForm(page, revised);
  state.at(new Date(+state.now() + 60_000).toISOString());
  await submit(page, 'Opslaan', 303);
  assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, revised);
  await page.goto(local + edit);
  assert.equal(await sourceValue(quoteBody()), revisedQuote);
  assert.equal(await detailsTitle().inputValue(), 'Nieuwe toelichting');
  assert.equal(await detailsBody().inputValue(), revisedDetails);
  await checkForm(page, revised);
  const convert = (kind) =>
    block(page, kind).getByRole('button', { name: 'Naar gewone tekst' }).click();
  await convert('quote');
  const unquoted = revised.replace(quote(revisedQuote), revisedQuote);
  assert.equal(await raw(page).inputValue(), unquoted);
  await moreAction(page, 'undo');
  assert.equal(await raw(page).inputValue(), revised);
  await moreAction(page, 'redo');
  await convert('details');
  const converted = unquoted.replace(
    details('Nieuwe toelichting', revisedDetails, '````'),
    'Nieuwe toelichting\n\n' + revisedDetails,
  );
  await checkForm(page, converted);
  await moreAction(page, 'undo');
  assert.equal(await raw(page).inputValue(), unquoted);
  await moreAction(page, 'redo');
  state.at(new Date(+state.now() + 60_000).toISOString());
  await submit(page, 'Opslaan', 303);
  assert.equal((await state.asDeelnemerA('GET', api)).body.tekst, converted);
  await page.goto(local + edit);
  assert.equal(await page.locator('.pagina-editor-kaart').count(), 1);
  await checkForm(page, converted);

  // The other entrance for each type, including boundaries inside ordinary text.
  await page.goto(local + newPath);
  await text(page).fill('Eerste tekst.\n\nLaatste tekst.');
  await select(text(page), 14);
  await page.keyboard.type('/ci');
  await page.keyboard.press('Enter');
  await quoteBody().fill('Een citaat');
  assert.equal(await raw(page).inputValue(), 'Eerste tekst.\n\n> Een citaat\n\nLaatste tekst.');
  await select(text(page).last(), 0);
  await insert(page).click();
  await choiceFor(page, 'details').click();
  await page.keyboard.press('Escape');
  assert.equal(await block(page, 'details').count(), 0);
  await insert(page).click();
  await choiceFor(page, 'details').click();
  await detailsTitle().fill('Meer');
  await detailsBody().fill('Meer tekst');
  assert.ok((await raw(page).inputValue()).includes(details('Meer', 'Meer tekst')));

  // A pre-existing quote can have a lazy continuation and an adjacent heading.
  // Changing the text after it must never silently absorb it into the quote.
  await moreAction(page, 'mode');
  const adjacent = '> Eerste regel.\nLuie voortzetting.\n# Kop\n\nAndere tekst.';
  await raw(page).fill(adjacent);
  await moreAction(page, 'mode');
  assert.equal(await sourceValue(quoteBody()), 'Eerste regel.\nLuie voortzetting.');
  await checkForm(page, adjacent);
  await quoteBody().fill('Een aangepaste regel.');
  assert.equal(await raw(page).inputValue(), '> Een aangepaste regel.\n# Kop\n\nAndere tekst.');
  await text(page).last().fill('\nGewone tekst.');
  assert.equal(await raw(page).inputValue(), '> Een aangepaste regel.\n# Kop\nGewone tekst.');
  await moreAction(page, 'mode');
  await raw(page).fill('> Een aangepaste regel.\n\nGewone tekst.');
  await moreAction(page, 'mode');
  await text(page).last().fill('\nAndere tekst.');
  assert.equal(await raw(page).inputValue(), '> Een aangepaste regel.\n\nAndere tekst.');
  const separate = '> Eerste\n\n> Tweede';
  await moreAction(page, 'mode');
  await raw(page).fill(separate);
  await moreAction(page, 'mode');
  await text(page).nth(1).fill('\n');
  assert.equal(await raw(page).inputValue(), separate);
  await page.close();
  console.log(
    name +
      ': all three block kinds, selection, both entrances, source, save, reopen, edit, convert and undo/redo OK',
  );
}

async function writingProof(browser, name) {
  session = state.cookies.beheerderA;
  const page = await open(browser, newPath, 320, { viewport: { width: 320, height: 480 } });
  const title = page.locator('#pagina-titel');
  const firstText = text(page).first();
  const done = page.locator('#pagina-klaar-als');
  await page.evaluate(() => document.fonts.ready);
  await title.fill('Eerste notitie');
  assert.equal(
    await title.evaluate((el) => {
      const enter = new KeyboardEvent('keydown', {
        key: 'Enter',
        isComposing: true,
        cancelable: true,
        bubbles: true,
      });
      return el.dispatchEvent(enter) && el === document.activeElement;
    }),
    true,
  );
  await title.fill('Een titel\nmet geplakte regel');
  assert.equal(await title.inputValue(), 'Een titel met geplakte regel');
  assert.equal(await title.getAttribute('maxlength'), '500');
  await title.fill('Eerste notitie');
  await title.press('Tab');
  assert.equal(await firstText.evaluate((el) => el === document.activeElement), true);
  await firstText.fill('De eerste zin.');
  await firstText.press('Shift+Tab');
  assert.equal(await title.evaluate((el) => el === document.activeElement), true);
  await title.press('Enter');
  assert.equal(await firstText.evaluate((el) => el === document.activeElement), true);
  await page.evaluate(() => scrollTo(0, 0));
  const short = await title.boundingBox();
  assert.ok(short.y >= 0 && short.y + short.height <= 480);
  assert.ok((await firstText.boundingBox()).y + 35 <= 480);
  await page.screenshot({ path: `${out}/${name}-320-eerste-zin.png` });

  await title.fill('Een lange titel die zichtbaar moet blijven op een klein scherm. '.repeat(5));
  const long = await title.boundingBox();
  assert.ok(long.height > short.height * 2);
  assert.ok(await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
  await page.screenshot({ path: `${out}/${name}-320-lange-titel.png`, fullPage: true });
  await title.fill('Een briefing');
  assert.equal(await done.isVisible(), false);
  await page.locator('#pagina-soort').selectOption('briefing');
  assert.equal(await done.isVisible(), true);
  await done.fill('Een afspraak staat vast.');
  await page.locator('#pagina-soort').selectOption('notitie');
  assert.equal(await done.isVisible(), true);
  await page.locator('#pagina-soort').selectOption('briefing');
  await submit(page, 'Voorbeeld');
  assert.equal(await done.inputValue(), 'Een afspraak staat vast.');
  assert.equal(await raw(page).inputValue(), 'De eerste zin.');
  await submit(page, 'Opslaan', 303);
  const api = '/v1/paginas/' + new URL(page.url()).pathname.split('/').at(-1);
  const saved = (await state.asBeheerderA('GET', api)).body;
  assert.equal(saved.klaar_als, 'Een afspraak staat vast.');
  assert.equal(saved.soort, 'briefing');
  assert.equal(saved.status, 'concept');
  const edit = new URL(page.url()).pathname + '/bewerken';
  await page.goto(local + edit);
  assert.equal(await page.locator('.pagina-publiek').innerText(), 'Alleen beheerders');
  assert.equal(await done.inputValue(), saved.klaar_als);

  const firstBlock = await state.asBeheerderA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Blok vooraan',
    tekst: note('Bloktitel', 'Bloktekst'),
    status: 'gepubliceerd',
  });
  assert.equal(firstBlock.status, 201);
  await page.goto(local + '/b/' + firstBlock.body.id + '/bewerken');
  await title.press('Tab');
  assert.equal(await firstText.evaluate((el) => el === document.activeElement), true);
  await firstText.press('Shift+Tab');
  assert.equal(await title.evaluate((el) => el === document.activeElement), true);
  await title.press('Enter');
  assert.equal(await firstText.evaluate((el) => el === document.activeElement), true);
  assert.equal(await raw(page).inputValue(), firstBlock.body.tekst);

  const more = page.locator('[data-editor-more]');
  await more.locator(':scope > summary').click();
  await page.locator('[data-editor-mode]').focus();
  await page.keyboard.press('Escape');
  assert.equal(await more.evaluate((el) => el.open), false);
  assert.equal(
    await more.locator(':scope > summary').evaluate((el) => el === document.activeElement),
    true,
  );
  await checkForm(page, firstBlock.body.tekst);

  const plain = await open(browser, edit, 320, { javaScriptEnabled: false });
  await plain.locator('#pagina-titel').press('Tab');
  assert.equal(await raw(plain).evaluate((el) => el === document.activeElement), true);
  await submit(plain, 'Opslaan', 303);
  assert.equal((await state.asBeheerderA('GET', api)).body.klaar_als, saved.klaar_als);
  await plain.close();
  await page.close();

  session = state.cookies.deelnemerA;
  const privatePage = await open(browser);
  await privatePage.locator('#pagina-titel').fill('Mijn privénotitie');
  await privatePage.locator('#pagina-titel').press('Enter');
  assert.equal(await text(privatePage).evaluate((el) => el === document.activeElement), true);
  await text(privatePage).fill('Alleen mijn tekst.');
  await submit(privatePage, 'Privé bewaren', 303);
  assert.equal(await privatePage.locator('.pagina-publiek').innerText(), 'Alleen jij');
  assert.equal(await raw(privatePage).inputValue(), 'Alleen mijn tekst.');
  await privatePage.close();

  const desktop = await open(browser);
  const projectLink = desktop.locator('.pagina-context a');
  assert.equal(
    await projectLink.evaluate((el) => getComputedStyle(el).textDecorationLine),
    'underline',
  );
  await desktop.locator('#pagina-soort').focus();
  await desktop.keyboard.press(
    name === 'webkit' && process.platform === 'darwin' ? 'Alt+Shift+Tab' : 'Shift+Tab',
  );
  assert.equal(
    await projectLink.evaluate(
      (el) => el === document.activeElement && el.matches(':focus-visible'),
    ),
    true,
  );
  await projectLink.press('Enter');
  await desktop.waitForURL(/\/p\/a$/);
  await desktop.goto(local + newPath);
  const moreToggle = desktop.locator('[data-editor-more] > summary');
  const normal = await moreToggle.evaluate((el) => getComputedStyle(el).backgroundColor);
  await moreToggle.hover();
  assert.notEqual(await moreToggle.evaluate((el) => getComputedStyle(el).backgroundColor), normal);
  await desktop.mouse.down();
  assert.notEqual(await moreToggle.evaluate((el) => getComputedStyle(el).transform), 'none');
  await desktop.mouse.up();
  const disabled = desktop.locator('[data-editor-undo]');
  assert.equal(await disabled.isDisabled(), true);
  const disabledColor = await disabled.evaluate((el) => getComputedStyle(el).backgroundColor);
  await disabled.hover();
  assert.equal(
    await disabled.evaluate((el) => getComputedStyle(el).backgroundColor),
    disabledColor,
  );
  await desktop.close();
  console.log(
    name +
      ': titel, Tab, Enter, Shift+Tab, lange titel, soort, klaar als, zichtbaarheid en privé OK',
  );
}

try {
  for (const [name, launch] of [
    ['chrome', () => chromium.launch({ channel: 'chrome' })],
    ['webkit', () => webkit.launch()],
  ]) {
    if (process.argv.includes('--chrome') && name !== 'chrome') continue;
    if (process.argv.includes('--webkit') && name !== 'webkit') continue;
    const browser = await launch();
    try {
      // The previous browser's locale gate ends in Italian. The profile only
      // accepts newer observations, so advance the fixture clock before login.
      state.at(new Date(+state.now() + 60_000).toISOString());
      const login = await state.login({
        sub: 'sub-deel-a',
        email: state.people.deelnemerA.email,
        email_verified: true,
        locale: 'nl',
      });
      session = login.session;
      // flow uses the fixture session, whose profile now has the Dutch locale.
      if (process.argv.includes('--gate')) {
        await layoutGate(browser, name, {
          state,
          open,
          newPath,
          out,
          setSession: (value) => {
            session = value;
          },
        });
        continue;
      }
      if (process.argv.includes('--canvas')) {
        await canvasFlow(browser, name, {
          open,
          checkForm,
          submit,
          state,
          local,
          out,
        });
        continue;
      }
      if (process.argv.includes('--long')) {
        await longWritingProof((options) => open(browser, newPath, 320, options), name, out);
        continue;
      }
      await cursorRaceProof(browser, name, open);
      if (process.argv.includes('--cursor-race')) continue;
      await flow(browser, name);
      await sourceProof(browser, name);
      await draftProof(browser);
      await writingProof(browser, name);
      await mixedFlow(browser, name);
      session = state.cookies.deelnemerA;
      await structureFlow(browser, name, {
        open,
        moreAction,
        checkForm,
        submit,
        publishNew,
        state,
        local,
        out,
      });
      session = state.cookies.deelnemerA;
      await longWritingProof((options) => open(browser, newPath, 320, options), name, out);
      await canvasFlow(browser, name, {
        open,
        checkForm,
        submit,
        state,
        local,
        out,
      });
      await layoutGate(browser, name, {
        state,
        open,
        newPath,
        out,
        setSession: (value) => {
          session = value;
        },
      });
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
