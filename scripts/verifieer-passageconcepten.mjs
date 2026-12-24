import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';

// SAM-81. Run with Node 22 and Chrome, or add --webkit. All form submissions go
// to the same in-memory fixture, including the final publication of one reply.
const state = await twoProjects();
const api = '/v1/paginas/' + state.ids.gepubliceerdA;
const path = '/b/' + state.ids.gepubliceerdA;
const profile = { sub: 'eigenaar', email: 'redactie@example.org', email_verified: true };
const owner = (
  await state.owner('POST', '/v1/personen', { naam: 'Redactie', email: profile.email })
).body;
const { session } = await state.login(profile);
assert.ok(session);
assert.equal(
  (await state.owner('PATCH', '/v1/personen/' + owner.id, { eigenaar: true })).status,
  200,
);

const places = [
  'Kade',
  'Markt',
  'Singel',
  'Park',
  'Dijk',
  'Laan',
  'Haven',
  'Tuin',
  'Plein',
  'Brug',
  'Sluis',
  'Steeg',
  'Poort',
  'Bos',
  'Pad',
  'Veld',
];
const repeat = 'dezelfde controle';
const duplicate = 'Tijdelijke omleiding';
const removed = 'Het hek staat op een kier';
const quote = (place) => 'meting bij ' + place;
const question = (place) => 'Wanneer is de meting bij ' + place + ' uitgevoerd?';
const draft = (place) => 'Privéantwoord voor ' + place + ' over de controle op dinsdag.';
const source = [
  'Bekijk [de weekplanning](/p/a) voor je team.',
  ...places.flatMap((place, index) => [
    ...(index % 4 === 0 ? ['## Route ' + (index / 4 + 1)] : []),
    '### ' + place,
    'De meting bij ' +
      place +
      ' staat in het verslag van de ochtendploeg. De resultaten staan in de bijlage voor deze locatie.',
    '#### Werkafspraken',
    'Het team van ' +
      place +
      ' doet ' +
      repeat +
      ' op vrijdag. Controleer de route voor vertrek en neem alle meetgegevens mee.',
  ]),
  '## Bijzonderheden',
  duplicate + ' bij het postkantoor.',
  duplicate + ' naast het station.',
  removed + ' naast de waterput.',
].join('\n\n');
const update = async (tekst) => {
  state.at(new Date(+state.now() + 60_000).toISOString());
  const result = await state.owner('PATCH', api, { tekst });
  assert.equal(result.status, 200);
  return result.body.gewijzigd;
};
const versie = await update(source);
const addDraft = async (id, tekst) => {
  const result = await state.owner(
    'POST',
    api + '/passages/' + id + '/reacties',
    { tekst, concept: true },
    { 'x-samen-agent': 'proef' },
  );
  assert.equal(result.status, 201);
  return result.body.id;
};
const addThread = async (citaat, tekst, answer) => {
  const result = await state.asDeelnemerA('POST', api + '/passages', { citaat, tekst, versie });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const id = result.body.id;
  return { id, concept: await addDraft(id, answer) };
};
const threads = [];
for (const place of places)
  threads.push(await addThread(quote(place), question(place), draft(place)));
const [oldDouble, oldGone] = [
  await addThread(duplicate, 'Welke omleiding?', 'Privéantwoord over de omleiding.'),
  await addThread(removed, 'Welk hek?', 'Privéantwoord over het hek.'),
];
const first = threads[8];
const next = threads[11];
const followup = 'Kun je ook de begintijd vermelden?';
assert.equal(
  (
    await state.asBeheerderA('POST', api + '/passages/' + next.id + '/reacties', {
      tekst: followup,
    })
  ).status,
  201,
);
const extra = await addDraft(next.id, 'Privéantwoord met begintijd.');
const revised =
  'Bijgewerkt op donderdag.\n\n' +
  source
    .replace(duplicate + ' naast het station.', '')
    .replace(removed + ' naast de waterput.', '');
await update(revised);

const engine = process.argv.includes('--webkit') ? 'webkit' : 'chrome';
const out = '.scratch/sam81/' + engine;
await mkdir(out, { recursive: true });
const browser =
  engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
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
const url = local + path;
const panel = (page, thread = first) => page.locator('#passage-' + thread.id);
const row = (page, thread = first) =>
  page.locator(`[data-passage-links] a[href$="#passage-${thread.id}"]`);
const marker = (page, thread = first) =>
  page.locator(`.passage-verwijzing[href="#passage-${thread.id}"]`);
const field = (page) => page.locator('#concept-tekst-' + first.concept);
const deeplink = '#passage-' + first.id;
const active = (page) =>
  page.evaluate(() =>
    [...CSS.highlights.get('passage-actief')].map((range) => range.toString()).join(''),
  );

async function open(hash = deeplink, cookie = session, width = 1536, javaScriptEnabled = true) {
  browserSession = cookie;
  const page = await browser.newPage({ viewport: { width, height: 1000 }, javaScriptEnabled });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === local ? route.continue() : route.abort(),
  );
  assert.equal((await page.goto(url + hash)).status(), 200);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function focused(locator) {
  await locator
    .page()
    .waitForFunction((el) => el === document.activeElement, await locator.elementHandle());
}

async function keyboardLink(locator) {
  const page = locator.page();
  await locator.focus();
  await page.keyboard.press(engine === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab');
  await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
  await focused(locator);
  assert.ok(
    await locator.evaluate(
      (el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none',
    ),
  );
  await page.keyboard.press('Enter');
}

async function checkThread(page, thread = first) {
  const box = panel(page, thread);
  await box.waitFor();
  assert.equal(await page.locator('[data-passage-panel]:visible').count(), 1);
  const place = places[threads.indexOf(thread)];
  assert.equal(await active(page), quote(place));
  assert.ok((await box.locator('[data-passage-heading]').first().innerText()).includes(place));
  assert.ok((await box.innerText()).includes(question(place)));
  assert.equal(await box.locator('[data-passage-warning]:visible').count(), 0);
  assert.ok(
    await page.evaluate(() => {
      const rect = [...CSS.highlights.get('passage-actief')][0].getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }),
    'Het citaat moet in beeld zijn.',
  );
  if (page.viewportSize().width === 1536) {
    const bounds = await box.boundingBox();
    const text = await page.locator('#pagina-tekst-lezen .document-tekst').boundingBox();
    assert.ok(bounds.x > text.x + text.width, 'Het gesprek staat rechts van de tekst.');
  }
}

async function navigation() {
  const page = await open();
  await checkThread(page);
  await focused(panel(page).locator('h3').first());
  assert.equal(await field(page).inputValue(), draft('Plein'));
  assert.equal(await panel(page).locator('textarea:visible').count(), 1);
  assert.equal(await page.locator('textarea[id^=concept-tekst-]').count(), 19);
  assert.equal(await page.locator('[data-concept-preview]').count(), 19);
  await page.screenshot({ path: out + '/gesprek.png' });

  const save = panel(page).locator('button[formaction$="/opslaan"]');
  const normal = await save.evaluate((el) => getComputedStyle(el).backgroundColor);
  await save.hover();
  assert.notEqual(await save.evaluate((el) => getComputedStyle(el).backgroundColor), normal);
  await page.mouse.down();
  assert.notEqual(await save.evaluate((el) => getComputedStyle(el).transform), 'none');
  await page.mouse.move(0, 0);
  await page.mouse.up();
  const edit = 'Nog niet opgeslagen, wel bewerkt.';
  await field(page).fill(edit);
  await page.keyboard.press('Escape');
  await focused(marker(page));
  assert.equal(await active(page), '');
  await page.keyboard.press('Enter');
  await checkThread(page);
  assert.equal(await field(page).inputValue(), edit);

  await marker(page, next).click();
  await checkThread(page, next);
  assert.ok((await panel(page, next).innerText()).includes(followup));
  assert.equal(await panel(page, next).locator('[id^=concept-tekst-]').count(), 2);
  assert.equal(
    await panel(page, next)
      .locator('#concept-tekst-' + extra)
      .inputValue(),
    'Privéantwoord met begintijd.',
  );
  await page.goBack();
  await checkThread(page);
  assert.equal(await field(page).inputValue(), edit);
  await page.goForward();
  await checkThread(page, next);
  await page.keyboard.press('Escape');

  const link = row(page);
  const text = await link.innerText();
  for (const part of [quote('Plein'), question('Plein'), 'Deelnemer A', edit])
    assert.ok(text.includes(part), text);
  assert.ok(
    await link.evaluate((el) => {
      const arrow = getComputedStyle(el, '::after');
      return (
        getComputedStyle(el).textDecorationLine === 'none' &&
        arrow.content === '""' &&
        arrow.borderRightStyle === 'solid' &&
        arrow.borderTopStyle === 'solid' &&
        arrow.transform !== 'none'
      );
    }),
  );
  await link.scrollIntoViewIfNeeded();
  await page.screenshot({ path: out + '/overzicht.png' });
  await keyboardLink(link);
  await checkThread(page);
  assert.equal(await field(page).inputValue(), edit);
  await field(page).fill(draft('Plein'));
  await page.keyboard.press('Escape');
  await focused(link);

  for (const thread of [oldDouble, oldGone]) {
    const entry = row(page, thread);
    await entry.locator('[data-passage-warning]').waitFor();
    await entry.click();
    await panel(page, thread).locator('[data-passage-warning]').waitFor();
    assert.equal(await active(page), '');
    assert.equal(await marker(page, thread).count(), 0);
    const details = panel(page, thread).locator('.passage-bron');
    await details.locator('summary').click();
    assert.equal(await details.locator('mark').count(), thread === oldGone ? 1 : 2);
    assert.ok(
      (await details.innerText()).includes(
        thread === oldGone ? 'naast de waterput' : 'naast het station',
      ),
    );
    if (thread === oldGone) await page.screenshot({ path: out + '/verdwenen.png' });
    await page.keyboard.press('Escape');
    await focused(entry);
  }

  const inline = page.getByRole('link', { name: 'de weekplanning', exact: true });
  assert.equal(await inline.evaluate((el) => getComputedStyle(el).textDecorationLine), 'underline');
  await keyboardLink(inline);
  await page.waitForURL(local + '/p/a');
  await page.close();

  const direct = await open('#concept-' + extra);
  await checkThread(direct, next);
  await focused(direct.locator('#concept-' + extra));
  const original = panel(direct, next).locator('a[href*="/versies/"]');
  await original.click();
  await direct.waitForURL(/\/versies\/\d+$/);
  assert.ok((await direct.locator('main').innerText()).includes(removed + ' naast de waterput.'));
  await direct.close();

  const plain = await open(deeplink, session, 320, false);
  assert.ok(await field(plain).isVisible());
  assert.ok((await panel(plain).innerText()).includes(question('Plein')));
  await plain.close();
  console.log(
    'Gesprekslink, conceptlink, overzicht, tekstlink, toetsenbord, geschiedenis en onzekere citaten akkoord.',
  );
}

const unsaved = 'Dit antwoord is nog in bewerking.';
const otherField = (page) => page.locator('#concept-tekst-' + extra);

async function editAnotherThread(page) {
  await marker(page, next).click();
  await otherField(page).fill(unsaved);
  await page.keyboard.press('Escape');
  await row(page).click();
  await checkThread(page);
}

async function saveAndPublish() {
  const page = await open();
  await checkThread(page);
  const edited = 'In de vroege dienst, om kwart over zeven.';
  const trace = () =>
    ['gebeurtenissen', 'inboxitems', 'mails', 'passagereacties'].map(
      (table) => state.db.prepare('SELECT count(*) AS n FROM ' + table).get().n,
    );
  const before = trace();
  const status = panel(page).locator('.passage-feedback[role=status]');
  await editAnotherThread(page);
  await field(page).fill(edited);
  // Pause only the browser's local POST to inspect the pending state.
  const gate = Promise.withResolvers();
  await page.route(url + '/concepten/' + first.concept + '/opslaan', async (route) => {
    await gate.promise;
    await route.continue();
  });
  const save = panel(page).getByRole('button', { name: 'Opslaan als concept', exact: true });
  try {
    await save.click();
    assert.equal(await panel(page).locator('.concept button:disabled').count(), 3);
    const style = () =>
      save.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).transform]);
    const busy = await style();
    await page.mouse.move(0, 0);
    assert.deepEqual(await style(), busy);
    await save.hover();
    await page.mouse.down();
    assert.deepEqual(await style(), busy);
    await page.mouse.up();
  } finally {
    gate.resolve();
  }
  await status.filter({ hasText: /opgeslagen/i }).waitFor();
  await checkThread(page);
  assert.equal(await field(page).inputValue(), edited);
  assert.equal(await otherField(page).inputValue(), unsaved);
  assert.deepEqual(trace(), before);
  assert.ok(
    (await state.owner('GET', '/v1/concepten')).body.some(
      (item) => item.id === first.concept && item.tekst === edited,
    ),
  );
  await page.screenshot({ path: out + '/opgeslagen.png' });
  await page.close();

  const other = await open(deeplink, state.cookies.deelnemerA);
  await panel(other).waitFor();
  assert.equal(await other.locator('[data-concept-preview], .concept').count(), 0);
  assert.ok(!(await other.content()).includes(edited));
  assert.ok(!(await other.content()).includes('Privéantwoord'));
  assert.equal(await other.locator('a[href*="/versies/"]').count(), 0);
  assert.ok(!(await other.content()).includes('naast de waterput'));
  await other.close();

  const review = await open('');
  await editAnotherThread(review);
  assert.equal(await field(review).inputValue(), edited);
  await review
    .locator('#concept-' + first.concept)
    .getByRole('button', { name: 'Plaatsen', exact: true })
    .click();
  await panel(review)
    .locator('.passage-feedback[role=status]')
    .filter({ hasText: /geplaatst/i })
    .waitFor();
  await checkThread(review);
  assert.equal(await field(review).count(), 0);
  assert.equal(await otherField(review).inputValue(), unsaved);
  assert.equal(
    await panel(review).locator('.reacties .md').getByText(edited, { exact: true }).count(),
    1,
  );
  assert.equal(trace().at(-1), before.at(-1) + 1);
  await review.screenshot({ path: out + '/geplaatst.png' });
  await review.close();
  console.log(
    'Opslaan zonder melding, privacy met tweede account en één geplaatste reactie op de juiste plek akkoord.',
  );
}

async function repeatedSelection() {
  const page = await open('', state.cookies.deelnemerA);
  const paragraph = page
    .locator('#pagina-tekst-lezen p')
    .filter({ hasText: 'Het team van Brug doet' });
  await paragraph.evaluate((p, text) => {
    p.scrollIntoView({ block: 'center' });
    const range = document.createRange();
    const start = p.firstChild.data.indexOf(text);
    range.setStart(p.firstChild, start);
    range.setEnd(p.firstChild, start + text.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, repeat);
  await page.locator('#passage-selectie').click();
  const composer = page.locator('#passage-aanmaken');
  await composer.locator('[name=tekst]').fill('Bij welk team hoort dit?');
  await composer.locator('[data-passage-message] button:not([role=option])').click();
  await page.waitForURL(/#passage-\d+$/);
  for (const changed of [false, true]) {
    if (changed) {
      await update('Tweede aanvulling.\n\n' + revised);
      await page.reload();
    }
    await page.locator('[id^=passage-][data-passage-panel]:visible').waitFor();
    assert.equal(await active(page), repeat);
    assert.ok(
      await paragraph.evaluate((p) =>
        p.contains([...CSS.highlights.get('passage-actief')][0].startContainer),
      ),
    );
  }
  await page.close();
  console.log(
    'Een nieuw gesprek over herhaalde tekst blijft bij de gekozen woorden na herladen en een wijziging elders.',
  );
}

async function layout() {
  for (const lang of ['nl', 'en', 'de', 'it']) {
    state.db
      .prepare('UPDATE personen SET profieltaal=?,profieltaal_subject=subject WHERE id=?')
      .run(lang, owner.id);
    // 160 CSS px is the effective width of a 320 px viewport at 200% zoom.
    for (const width of [320, 160]) {
      const page = await open(deeplink, session, width);
      await checkThread(page);
      assert.equal(await page.locator('html').getAttribute('lang'), lang);
      const group = page.locator('#concept-' + first.concept + ' .knoppen');
      await group.scrollIntoViewIfNeeded();
      const actions = group.locator('button');
      assert.equal(await actions.count(), 3);
      for (const button of await actions.all()) {
        const fits = await button.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          if (
            rect.width < 44 ||
            rect.height < 44 ||
            rect.left < 0 ||
            rect.right > innerWidth ||
            el.scrollWidth > el.clientWidth ||
            el.scrollHeight > el.clientHeight
          )
            return false;
          const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
            for (const word of node.data.matchAll(/\S+/g)) {
              const range = document.createRange();
              range.setStart(node, word.index);
              range.setEnd(node, word.index + word[0].length);
              const [box, more] = range.getClientRects();
              if (
                !box ||
                more ||
                box.left < rect.left ||
                box.right > rect.right ||
                box.top < rect.top ||
                box.bottom > rect.bottom
              )
                return false;
            }
          }
          return (
            document.documentElement.scrollWidth === innerWidth &&
            el.closest('.passage').scrollWidth <= el.closest('.passage').clientWidth
          );
        });
        assert.ok(fits, lang + ' ' + width + 'px ' + (await button.innerText()));
      }
      await page.screenshot({ path: out + '/' + lang + '-' + width + '.png' });
      await panel(page).locator('.passage-sluiten').click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.close();
    }
    console.log(lang, '320 en 160 CSS px, hele woorden en tikvlakken van 44 CSS px akkoord.');
  }
  state.db.prepare('UPDATE personen SET profieltaal=? WHERE id=?').run('nl', owner.id);
}

try {
  await navigation();
  await layout();
  await saveAndPublish();
  await repeatedSelection();
} finally {
  server.close();
  await browser.close();
}
