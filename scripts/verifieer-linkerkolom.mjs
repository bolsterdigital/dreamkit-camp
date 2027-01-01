// The shared bar and left column (SAM-163) in Chrome and WebKit: what the column shows, the drawer
// behind Menu with keyboard and touch, the reading page beside the column, 200% text, the four
// languages and no JavaScript.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { kopijVoor } from '../src/taal/kopij.ts';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';
import { inlogkaartVoor, weigerkaart } from '../src/web/kopbalk.ts';

const scratch = '.scratch/linkerkolom';
await mkdir(scratch, { recursive: true });

const alinea =
  'Een fictieve alinea om de leesbreedte te tonen. De groep komt twee keer bij elkaar en legt na afloop vast wat er is besproken, wie iets uitzoekt en wanneer dat terugkomt.';

/** One app per engine: the language is a setting of the person. */
async function start() {
  const t = await twoProjects();
  const ok = async (antwoord) => {
    const { status, body } = await antwoord;
    assert.ok(status < 300, JSON.stringify(body));
    return body;
  };
  const { beheerderA } = t.people;
  await ok(
    t.owner('PATCH', `/v1/personen/${beheerderA.id}`, { eigenaar: true, naam: 'Sam de Vries' }),
  );
  await ok(t.owner('PATCH', '/v1/projecten/a', { naam: 'Werkplaats' }));
  for (let i = 1; i <= 40; i++)
    await ok(t.owner('POST', '/v1/projecten', { slug: 'p' + i, naam: `Project ${i}` }));
  await ok(
    t.owner('POST', '/v1/projecten', {
      slug: 'lang',
      naam: 'Datenschutzgrundverordnungsbeauftragtenverzeichnis',
    }),
  );
  const pagina = t.ids.gepubliceerdA;
  const { gewijzigd } = await ok(
    t.owner('PATCH', `/v1/paginas/${pagina}`, {
      titel: 'Opzet voor de werksessie',
      tekst: ['Aanleiding', 'Open vragen', 'Planning', 'Wie doet wat']
        .map((kop) => `## ${kop}\n\n${alinea} Over ${kop.toLowerCase()}.\n\n${alinea}`)
        .join('\n\n'),
    }),
  );
  await ok(
    t.asDeelnemerA('POST', `/v1/paginas/${pagina}/passages`, {
      citaat: 'Over planning.',
      tekst: 'Wie plant dit in?',
      versie: gewijzigd,
    }),
  );
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const { pathname, search, searchParams } = new URL(req.url);
      const headers = searchParams.has('publiek') ? {} : { cookie: t.cookies.beheerderA };
      return t.app.request(PUBLIC_URL + pathname + search, { headers });
    },
  });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const taal = (code) =>
    t.db
      .prepare('UPDATE personen SET profieltaal=?,profieltaal_subject=subject WHERE id=?')
      .run(code, beheerderA.id);
  return {
    base: 'http://127.0.0.1:' + server.address().port,
    pagina,
    taak: t.ids.taakA,
    server,
    taal,
  };
}

const box = (locator) =>
  locator.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  });
const past = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
/** No word is cut off and no row is wider than the column. */
const heel = (page) =>
  page
    .locator('#kolom')
    .evaluate((el) =>
      [el, ...el.querySelectorAll('.dreamkit-column__row')].every(
        (node) => node.scrollWidth <= node.clientWidth,
      ),
    );

/** Words in the card that run over more than one line, the measurement of the portal (DKP-151). */
const gebrokenWoorden = (kaart) =>
  kaart.evaluate((el) => {
    const gebroken = [];
    const teksten = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (teksten.nextNode()) {
      const node = teksten.currentNode;
      for (const { 0: woord, index } of node.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + woord.length);
        const regels = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)));
        if (regels.size > 1) gebroken.push(woord);
      }
    }
    return gebroken;
  });

/** In the title at 200% wider (269px) than the room in the card at 320px (248px). */
const breder = ['angemeldet'];

/** Every sign-in card of Camp. A refusal after a failed login exists in Dutch only. */
const kaarten = ['nl', 'en', 'de', 'it'].flatMap((code) => {
  const { tekst } = kopijVoor(code);
  const inlogkaart = inlogkaartVoor(tekst, true);
  return [
    ['welkom', inlogkaart('Camp', tekst('welcomeDetail'), '/')],
    ['uitgelogd', inlogkaart(tekst('signedOut'), tekst('signInReturn'), '/')],
    ['gedeeld', inlogkaart('Dreamkit Camp', tekst('sharedLink'), '/')],
    ['dicht', inlogkaartVoor(tekst, false)('Camp', tekst('welcomeDetail'), '/')],
  ].map(([naam, kaart]) => ({ code, naam, html: String(kaart) }));
});
for (const [naam, titel, zin] of [
  ['mislukt', 'Inloggen mislukt', 'Inloggen mislukt; probeer het opnieuw.'],
  [
    'geen-toegang',
    'Geen toegang',
    'Dit Dreamkit ID heeft geen toegang tot Camp; vraag wie je uitnodigde om je toe te voegen.',
  ],
])
  kaarten.push({ code: 'nl', naam, html: String(weigerkaart(titel, zin)) });

async function proef(engine, browser) {
  const { base, pagina, taak, server, taal } = await start();
  const open = async (pad, width, height = 800, opties = {}) => {
    const page = await browser.newPage({ viewport: { width, height }, ...opties });
    page.on('pageerror', (fout) => assert.fail(`${engine} ${pad}: ${fout.message}`));
    await page.goto(base + pad);
    await page.evaluate(() => document.fonts.ready);
    return page;
  };
  const kolom = (page) => page.locator('#kolom');
  const rijen = (page) => kolom(page).locator('.dreamkit-column__row');
  const menu = (page) => page.locator('#kolom-knop');
  const beeld = (page, naam) => page.screenshot({ path: `${scratch}/${engine}-${naam}.png` });

  /** What the column says about where you are: the marked row and the rows under the project. */
  async function plek(page) {
    const nu = kolom(page).locator('[aria-current]');
    assert.equal(await nu.count(), 1, page.url());
    return {
      nu: [(await nu.innerText()).trim(), await nu.getAttribute('aria-current')],
      onder: (await kolom(page).locator('.dreamkit-column__sub a').allInnerTexts()).map((s) =>
        s.trim(),
      ),
    };
  }

  async function inhoud() {
    const titel = 'Opzet voor de werksessie';
    for (const [pad, nu, stand, onder] of [
      ['/', 'Overzicht', 'page', []],
      ['/p/a', 'Werkplaats', 'page', ['Verzoeken']],
      ['/p/a/nieuw', 'Werkplaats', 'location', ['Verzoeken']],
      ['/p/a/verzoeken', 'Verzoeken', 'page', ['Verzoeken']],
      ['/t/' + taak, 'Werkplaats', 'location', ['Verzoeken']],
      ['/b/' + pagina, titel, 'page', [titel, 'Verzoeken']],
      ['/b/' + pagina + '/bewerken', titel, 'location', [titel, 'Verzoeken']],
      ['/instellingen', 'Instellingen', 'page', []],
      ['/mailinstellingen', 'Instellingen', 'location', []],
    ]) {
      const page = await open(pad, 1280);
      assert.deepEqual(await plek(page), { nu: [nu, stand], onder }, pad);
      assert.deepEqual(await box(kolom(page)), { x: 0, y: 56, width: 256, height: 744 }, pad);
      assert.equal((await box(page.locator('.kop'))).height, 56, pad);
      assert.ok(await past(page), pad);
      assert.ok(await menu(page).isHidden(), pad);
      assert.ok(await heel(page), pad);
      // With 41 projects the marked row starts below the fold; the page itself stays put.
      const { y, height } = await box(kolom(page).locator('[aria-current]'));
      assert.ok(y >= 56 && y + height <= 800, `${pad}: actieve rij in beeld`);
      assert.equal(await page.evaluate(() => scrollY), 0, pad);
      for (const weg of ['.projecten', '.projectnav', '.kruimel'])
        for (const el of await page.locator(weg).all()) assert.ok(await el.isHidden(), pad + weg);
      if (pad === '/' || pad === '/p/a') await beeld(page, pad === '/' ? 'overzicht' : 'project');
      await page.close();
    }
    const page = await open('/p/a', 1280);
    for (const rij of await rijen(page).all())
      assert.ok(
        await rij.evaluate(
          (el) =>
            el.getBoundingClientRect().height >= 44 &&
            getComputedStyle(el).textDecorationLine === 'none',
        ),
      );
    await page.close();
  }

  async function lade() {
    for (const width of [390, 320]) {
      const page = await open('/', width, 700, { hasTouch: true });
      const eerste = rijen(page).first();
      const dicht = async (focusOpMenu = true) => {
        assert.ok(await kolom(page).isHidden());
        assert.equal(await menu(page).getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator('main').evaluate((el) => el.inert), false);
        assert.notEqual(await page.evaluate(() => document.body.style.overflow), 'hidden');
        if (focusOpMenu)
          assert.ok(await menu(page).evaluate((el) => el === document.activeElement));
      };
      assert.ok(await page.locator('.projecten').isVisible());
      assert.ok(await page.locator('.merknaam').evaluate((el) => el.offsetWidth === 1));
      assert.equal(
        await page.getByRole('link', { name: 'Camp', exact: true }).count(),
        1,
        'het logo houdt zijn naam',
      );
      await menu(page).press('Enter');
      assert.ok(await eerste.evaluate((el) => el === document.activeElement));
      assert.equal(await menu(page).getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator('main').evaluate((el) => el.inert), true);
      assert.deepEqual(await box(kolom(page)), { x: 0, y: 56, width: 320, height: 644 });
      assert.ok(await heel(page));
      await beeld(page, 'lade-' + width);
      await page.keyboard.press('Escape');
      await dicht();

      await menu(page).tap();
      assert.ok(await kolom(page).isVisible());
      await kolom(page).locator('.dreamkit-column__title').first().tap();
      assert.ok(await kolom(page).isVisible(), 'een tik in de kolom laat haar open');
      await menu(page).tap();
      await dicht();
      if (width === 390) {
        // A tap and not a click: WebKit sends document no click for a tap on the inert page.
        await menu(page).tap();
        await page.touchscreen.tap(370, 500);
        await dicht();
      }
      // Another panel in the bar takes over.
      await menu(page).tap();
      await page.locator('.camp-menu > summary').tap();
      await dicht(false);
      const panel = page.locator('.camp-menu-inhoud');
      assert.ok(await panel.isVisible());
      assert.deepEqual(
        (await panel.locator('.menu-rij').allInnerTexts()).map((s) => s.trim().split('\n')[0]),
        ['Meldingen', 'Instellingen', 'Uitloggen'],
      );
      await page.keyboard.press('Escape');
      // A row opens its page with the drawer closed.
      await menu(page).tap();
      await Promise.all([page.waitForURL('**/p/p1'), rijen(page).nth(2).tap()]);
      await dicht(false);
      await menu(page).tap();
      await page.setViewportSize({ width: 1280, height: 700 });
      await menu(page).waitFor({ state: 'hidden' });
      await page.waitForFunction(() => !document.querySelector('main').inert);
      assert.ok(await kolom(page).isVisible());
      await page.close();
    }
  }

  async function leespagina() {
    for (const [width, naast] of [
      [1280, false],
      [1728, true],
    ]) {
      const page = await open('/b/' + pagina, width);
      const [toc, tekst, gesprekken] = await Promise.all(
        ['.document-zijkolom', '.document-tekst', '#passages'].map((s) => box(page.locator(s))),
      );
      const ruimte = `${width}: ${JSON.stringify({ toc, tekst, gesprekken })}`;
      if (naast) assert.ok(toc.x + toc.width <= tekst.x, ruimte);
      else assert.ok(toc.y + toc.height <= tekst.y && toc.x >= 256, ruimte);
      assert.ok(gesprekken.x >= tekst.x + tekst.width, ruimte);
      assert.ok(tekst.width >= 28 * 16 && tekst.width <= 42 * 16, ruimte);
      assert.ok(await past(page), ruimte);
      // A conversation opens beside the text and below the bar, also far down the page.
      const verwijzing = page.locator('.passage-verwijzing:visible').first();
      await verwijzing.click();
      const kaart = page.locator('.passage-zwevend');
      const plaats = await box(kaart);
      assert.equal(await kaart.getAttribute('data-passage-placement'), 'margin', ruimte);
      assert.ok(plaats.y >= 56 && plaats.x + plaats.width <= width, JSON.stringify(plaats));
      await beeld(page, 'pagina-' + width);
      // A link in the contents list does not end under the bar.
      await page.goto(`${base}/b/${pagina}#document-tekst-kop-3`);
      await page.waitForFunction(() => scrollY > 0);
      const kop = await box(page.locator('#document-tekst-kop-3'));
      assert.ok(kop.y >= 56, `${width}: kop op ${kop.y}`);
      await page.close();
    }
  }

  async function talen() {
    for (const code of ['nl', 'en', 'de', 'it']) {
      taal(code);
      // At 200% text the bar may grow at 320px; everything under it moves along.
      for (const [width, groot] of [
        [1280, false],
        [1024, false],
        [768, false],
        [390, false],
        [320, false],
        [1280, true],
        [320, true],
      ]) {
        const label = `${engine} ${code} ${width}${groot ? ' 200%' : ''}`;
        const page = await open('/b/' + pagina, width);
        if (groot) {
          await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
          await page.waitForFunction(
            () =>
              parseFloat(
                document.documentElement.style.getPropertyValue('--dreamkit-column-top'),
              ) === document.querySelector('.kop').offsetHeight,
          );
        }
        const kop = await box(page.locator('.kop'));
        if (!groot) assert.equal(kop.height, 56, label);
        assert.ok(await past(page), label + ' schuift opzij');
        const tekst = await box(page.locator('.document-tekst'));
        assert.ok(tekst.width >= Math.min(width * 0.6, 448), `${label} tekst ${tekst.width}px`);
        if (await menu(page).isVisible()) await menu(page).click();
        assert.equal((await box(kolom(page))).y, kop.y + kop.height, label);
        assert.ok(await heel(page), label);
        const laatste = rijen(page).last();
        await laatste.scrollIntoViewIfNeeded();
        const { y, height } = await box(laatste);
        assert.ok(y + height <= 800, label + ' laatste rij bereikbaar');
        if (groot && code === 'de') await beeld(page, `de-200-${width}`);
        await page.close();
      }
    }
    taal('nl');
  }

  /** The stylesheet arrives after the script: the marked row still comes into view (SAM-167). */
  async function traagBlad() {
    for (const pad of ['/p/a', '/b/' + pagina]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.route('**/stijl.css*', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        await route.continue();
      });
      await page.goto(base + pad);
      const { y, height } = await box(kolom(page).locator('[aria-current]'));
      assert.ok(y >= 56 && y + height <= 800, `${engine} ${pad}: actieve rij in beeld, traag blad`);
      await page.close();
    }
  }

  async function zonderScript() {
    const page = await open('/', 320, 700, { javaScriptEnabled: false });
    assert.ok(await menu(page).isHidden());
    assert.equal(await page.locator('.projecten a').count(), 43);
    await page.locator('.camp-menu > summary').click();
    assert.ok(await page.locator('.camp-menu a[href="/instellingen"]').isVisible());
    await page.goto(base + '/p/a');
    assert.ok(await page.locator('.projectnav a[href="/p/a/verzoeken"]').isVisible());
    await page.close();
  }

  async function inlogkaart() {
    for (const width of [1280, 320]) {
      const page = await open('/?publiek', width);
      assert.equal((await box(page.locator('.kop'))).height, 56);
      assert.equal(await page.locator('#kolom, #kolom-knop, .camp-menu').count(), 0);
      const kaart = page.locator('.dreamkit-login__card');
      assert.ok((await box(kaart)).width <= 26 * 16);
      assert.equal(await kaart.locator('.dreamkit-button--primary').count(), 1);
      assert.ok(await past(page));
      await beeld(page, 'inlog-' + width);
      await page.close();
    }
    // 200% text on the narrowest phone (SAM-166). A visitor gets Dutch, so the other languages
    // go into the served page.
    const page = await open('/?publiek', 320);
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    for (const { code, naam, html } of kaarten) {
      await page.evaluate(
        ([taal, kaart]) => {
          document.documentElement.lang = taal;
          document.querySelector('main').innerHTML = kaart;
        },
        [code, html],
      );
      const label = `${engine} inlogkaart ${naam} ${code} 200%`;
      const gebroken = await gebrokenWoorden(page.locator('.dreamkit-login__card'));
      assert.deepEqual(
        gebroken.filter((woord) => !breder.includes(woord)),
        [],
        label,
      );
      assert.ok(await past(page), label + ' schuift opzij');
      await beeld(page, `inlog-200-${naam}-${code}`);
    }
    await page.close();
  }

  try {
    await Promise.all([inhoud(), lade(), leespagina(), zonderScript(), traagBlad(), inlogkaart()]);
    // After the rest, since the language belongs to the person and not to the browser.
    await talen();
    console.log(
      `${engine}: kolom, lade, leespagina, 4 talen, 200% tekst, zonder JavaScript, traag stijlblad en inlogkaart geslaagd.`,
    );
  } finally {
    server.close();
  }
}

await Promise.all(
  [
    ['chrome', () => chromium.launch({ channel: 'chrome' })],
    ['webkit', () => webkit.launch()],
  ].map(async ([engine, launch]) => {
    const browser = await launch();
    try {
      await proef(engine, browser);
    } finally {
      await browser.close();
    }
  }),
);
