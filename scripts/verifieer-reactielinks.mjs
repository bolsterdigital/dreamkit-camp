import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { ISSUER, PUBLIC_URL, twoProjects } from '../src/testing.ts';

const state = await twoProjects({ secureCookies: false });
const engine = process.argv.includes('--webkit') ? 'webkit' : 'chrome';
const scratch = '.scratch/sam83/' + engine;
const pagina = '/b/' + state.ids.gepubliceerdA;
const taak = '/t/' + state.ids.taakA;
const api = '/v1/paginas/' + state.ids.gepubliceerdA;
const taakApi = '/v1/taken/' + state.ids.taakA;
const write = state.asBeheerderA;
const lezer = state.cookies.deelnemerA;
const schrijver = state.cookies.beheerderA;
const citaat = 'Deze unieke passage staat verderop in het document.';
const slot = 'De bedoelde reactie onderaan het gesprek.';
const alinea = (i) => 'Voorbereiding ' + i + '. Een alinea als aanloop voor de proef.';
const inleiding = Array.from({ length: 42 }, (_, i) => alinea(i + 1)).join('\n\n');
const bron = inleiding + '\n\n' + citaat + '\n\n' + inleiding;
const leesVerder = 'de projectpagina';

async function schrijf(method, pad, invoer, status) {
  const uitkomst = await write(method, pad, invoer);
  assert.equal(uitkomst.status, status, JSON.stringify(uitkomst.body));
  return uitkomst.body;
}

await state.owner('PATCH', api, { tekst: bron });
const versie = (await write('GET', api)).body.gewijzigd;
const ander = await schrijf(
  'POST',
  api + '/passages',
  {
    citaat: 'Voorbereiding 1.',
    tekst: 'Een ander gesprek',
    versie,
  },
  201,
);
const gesprek = await schrijf(
  'POST',
  api + '/passages',
  {
    citaat,
    tekst: 'Begin van het lange gesprek',
    versie,
    vermeldingen: [state.people.deelnemerA.id],
  },
  201,
);
const antwoorden = api + '/passages/' + gesprek.id + '/reacties';
for (let i = 1; i <= 18; i++) {
  await schrijf('POST', antwoorden, { tekst: 'Eerder antwoord ' + i + '. ' + citaat }, 201);
}
const passageReactie = (await schrijf('POST', antwoorden, { tekst: slot }, 201)).reacties.at(-1);
await schrijf(
  'POST',
  api + '/reacties',
  {
    tekst: 'Gewone paginareactie. Bekijk [' + leesVerder + '](/p/a).',
  },
  201,
);
const paginaReactie = (await write('GET', api)).body.reacties[0];
const taakReactie = (
  await schrijf('POST', taakApi + '/reacties', { tekst: 'Gewone taakreactie.' }, 201)
).reacties.at(-1);
const ingetrokken = (
  await schrijf('POST', taakApi + '/reacties', { tekst: 'Straks ingetrokken.' }, 201)
).reacties.at(-1);
await schrijf('POST', taakApi + '/reacties/' + ingetrokken.id + '/intrekken', undefined, 200);
await state.owner('PATCH', '/v1/personen/' + state.people.beheerderA.id, { eigenaar: true });
const maakConcept = await state.owner(
  'POST',
  antwoorden,
  { tekst: 'Privéconcept zonder kopieerlink.', concept: true },
  { 'x-samen-agent': 'proef' },
);

const browser =
  engine === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await webkit.launch();
await mkdir(scratch, { recursive: true });
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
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

async function context(cookie, width = 1360, opties = {}) {
  const sessie = await browser.newContext({ viewport: { width, height: 900 }, ...opties });
  sessie.setDefaultTimeout(5000);
  if (cookie) {
    const i = cookie.indexOf('=');
    await sessie.addCookies([{ name: cookie.slice(0, i), value: cookie.slice(i + 1), url: local }]);
  }
  return sessie;
}

const passageAnker = 'passagereactie-' + passageReactie.id;
const gesprekAnker = 'passage-' + gesprek.id;
const kopieerlink = (reactie) => reactie.getByRole('link', { name: 'Link kopiëren', exact: true });
const anker = (id) => '#reactie-' + id;
const href = (pagina, hash) => local + pagina + '?reactie=' + hash.slice(1) + hash;
const tekstOnderstreept = (link) =>
  link.evaluate((el) => getComputedStyle(el).textDecorationLine.includes('underline'));

async function zichtbaarDoel(page, hash) {
  const target = page.locator(hash + ':is(:target, [data-reactie-doel])');
  await target.waitFor();
  await page.waitForFunction((selectie) => {
    const element = document.querySelector(selectie);
    const rect = element.getBoundingClientRect();
    const kaart = element.closest('.passage-zwevend');
    const kader = kaart?.getBoundingClientRect();
    const kop =
      kaart && !kaart.hasAttribute('data-passage-scrollkop')
        ? kaart.querySelector('.passage-kop').getBoundingClientRect().bottom
        : kader?.top;
    return (
      getComputedStyle(element).outlineStyle === 'solid' &&
      rect.top >= Math.max(0, kop ?? 0) &&
      rect.top + Math.min(rect.height, 60) <= Math.min(innerHeight, kader?.bottom ?? innerHeight)
    );
  }, hash);
  return target;
}

async function geopendGesprek(page, url, passageVindbaar = true) {
  const response = page.url() === url ? await page.reload() : await page.goto(url);
  assert.equal(response.status(), 200);
  const target = await zichtbaarDoel(page, '#' + passageAnker);
  assert.match(await target.innerText(), /De bedoelde reactie/);
  const kaart = page.locator('#' + gesprekAnker + '.passage-zwevend');
  assert.equal(await kaart.isVisible(), true);
  assert.equal(await page.locator('#passage-' + ander.id).isVisible(), false);
  assert.equal(await kaart.evaluate((el) => el.scrollTop > 400), true);
  assert.equal(await target.evaluate((el) => document.activeElement === el), true);
  if (passageVindbaar) {
    assert.ok(await page.evaluate(() => scrollY > 600));
    assert.ok(
      await page.evaluate((citaat) => {
        const bereiken = [...CSS.highlights.get('passage-actief')];
        const [rect] = bereiken[0]?.getClientRects() ?? [];
        return (
          bereiken.map(String).join('') === citaat && rect.bottom > 0 && rect.top < innerHeight
        );
      }, citaat),
    );
  } else {
    assert.ok(await kaart.locator('[data-passage-warning]:visible').isVisible());
    assert.equal(await page.evaluate(() => CSS.highlights.get('passage-actief').size), 0);
  }
  return target;
}

async function controleerActie(link) {
  assert.ok(
    await link.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const text = el.querySelector('span') ?? el;
      const node = text.firstChild;
      const range = document.createRange();
      const woordenPassen = Array.from(node.textContent.matchAll(/\S+/g)).every((word) => {
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const rects = [...range.getClientRects()];
        return rects.length === 1 && rects[0].left >= box.left && rects[0].right <= box.right;
      });
      return (
        box.width >= 44 &&
        box.height >= 44 &&
        box.left >= 0 &&
        box.right <= innerWidth &&
        woordenPassen &&
        document.documentElement.scrollWidth === innerWidth
      );
    }),
    'Volledig label en tikvlak op ' + (await link.page().evaluate(() => innerWidth)) + 'px',
  );
}

async function volgKopie(page, link, verwacht, bediening) {
  assert.equal(await link.evaluate((el) => el.href), verwacht);
  if (engine === 'chrome')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (url) => {
      await write(url);
      window.gekopieerdeReactielink = url;
    };
  });
  const start = page.url();
  await bediening();
  await link.getByText('Link gekopieerd', { exact: true }).waitFor();
  const gekopieerd = await page.evaluate(() => window.gekopieerdeReactielink);
  assert.equal(gekopieerd, verwacht);
  if (engine === 'chrome')
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), verwacht);
  assert.equal(page.url(), start);
  await link.getByText('Link kopiëren', { exact: true }).waitFor();
  return gekopieerd;
}

try {
  assert.equal(maakConcept.status, 201);
  const desktop = await context(schrijver);
  const page = await desktop.newPage();
  const gesprekLink = local + pagina + '#' + gesprekAnker;
  await page.goto(gesprekLink);
  const kaart = page.locator('#' + gesprekAnker + '.passage-zwevend');
  const kandidaat = kaart.locator('#' + passageAnker);
  const kopie = kopieerlink(kandidaat);
  assert.equal(await kaart.locator('.concept .reactie-link').count(), 0);
  assert.equal(
    await kaart.locator('.concept textarea').inputValue(),
    'Privéconcept zonder kopieerlink.',
  );
  await page.mouse.move(0, 0);
  await kandidaat.scrollIntoViewIfNeeded();
  assert.equal(await kopie.evaluate((el) => getComputedStyle(el).opacity), '0');
  await kandidaat.hover();
  assert.equal(await kopie.evaluate((el) => getComputedStyle(el).opacity), '1');
  await page.mouse.move(0, 0);
  await kandidaat.focus();
  await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
  assert.ok(
    await kopie.evaluate(
      (el) =>
        el === document.activeElement &&
        getComputedStyle(el).outlineStyle === 'solid' &&
        getComputedStyle(el).opacity === '1',
    ),
  );
  const kopieUrl = await volgKopie(page, kopie, href(pagina, '#' + passageAnker), () =>
    page.keyboard.press('Enter'),
  );
  await desktop.close();

  await schrijf('POST', antwoorden, { tekst: 'Later antwoord na het kopiëren.' }, 201);
  state.at('2026-12-03T09:01:00Z');
  await state.owner('PATCH', api, { tekst: 'Nieuwe inleiding.\n\n' + bron });
  const ontvanger = await context(lezer);
  const tab = await ontvanger.newPage();
  await geopendGesprek(tab, kopieUrl);
  await tab.screenshot({ path: scratch + '/passage-desktop.png' });

  for (const width of [320, 160]) {
    const mobiel = await context(lezer, width, { hasTouch: true, isMobile: true });
    const touch = await mobiel.newPage();
    const doel = await geopendGesprek(touch, kopieUrl);
    const actie = kopieerlink(doel);
    assert.equal(await actie.evaluate((el) => getComputedStyle(el).opacity), '1');
    await controleerActie(actie);
    if (width === 320) await volgKopie(touch, actie, kopieUrl, () => actie.tap());
    await touch.screenshot({ path: scratch + '/passage-' + width + '.png' });
    await mobiel.close();
  }

  for (const [pad, id] of [
    [pagina, paginaReactie.id],
    [taak, taakReactie.id],
  ]) {
    const auteur = await context(schrijver, 320, { hasTouch: true, isMobile: true });
    const bronTab = await auteur.newPage();
    await bronTab.goto(local + pad + anker(id));
    const reactie = bronTab.locator(anker(id));
    const actie = kopieerlink(reactie);
    await controleerActie(actie);
    await controleerActie(reactie.locator('.wijzig summary'));
    if (pad === pagina) {
      const link = reactie.getByRole('link', { name: leesVerder, exact: true });
      assert.equal(await tekstOnderstreept(link), true);
      assert.equal(await link.getAttribute('href'), '/p/a');
    } else {
      assert.equal(await bronTab.locator(anker(ingetrokken.id) + ' .reactie-link').count(), 0);
    }
    const gedeeld = await volgKopie(bronTab, actie, href(pad, anker(id)), () => actie.tap());
    await auteur.close();
    for (const width of [1360, 320, 160]) {
      const sessie = await context(schrijver, width, { hasTouch: true, isMobile: width < 1000 });
      const nieuwTabblad = await sessie.newPage();
      await nieuwTabblad.goto(gedeeld);
      const gekozen = await zichtbaarDoel(nieuwTabblad, anker(id));
      await controleerActie(kopieerlink(gekozen));
      await controleerActie(gekozen.locator('.wijzig summary'));
      await nieuwTabblad.screenshot({
        path: scratch + '/' + (pad === taak ? 'taak' : 'pagina') + '-' + width + '.png',
      });
      await sessie.close();
    }
  }

  state.db
    .prepare('UPDATE personen SET profieltaal=?,profieltaal_subject=subject WHERE id=?')
    .run('de', state.people.beheerderA.id);
  const duits = await context(schrijver, 160, { hasTouch: true, isMobile: true });
  const duitseTaak = await duits.newPage();
  await duitseTaak.goto(href(taak, anker(taakReactie.id)));
  const duitseReactie = await zichtbaarDoel(duitseTaak, anker(taakReactie.id));
  await controleerActie(duitseReactie.getByRole('link', { name: 'Link kopieren', exact: true }));
  await controleerActie(
    duitseReactie.locator('summary').filter({ hasText: 'Kommentar bearbeiten' }),
  );
  await duitseTaak.screenshot({ path: scratch + '/taak-de-160.png' });
  await duits.close();

  const zonderJS = await context(lezer, 320, { javaScriptEnabled: false });
  const gewoon = await zonderJS.newPage();
  for (const [pad, id] of [
    [pagina, paginaReactie.id],
    [taak, taakReactie.id],
  ]) {
    await gewoon.goto(local + pad + anker(id));
    const link = kopieerlink(await zichtbaarDoel(gewoon, anker(id)));
    await Promise.all([gewoon.waitForNavigation(), link.click()]);
    assert.equal(gewoon.url(), href(pad, anker(id)));
    await zichtbaarDoel(gewoon, anker(id));
  }
  await gewoon.goto(local + '/meldingen');
  const inboxLink = gewoon
    .locator('a.inbox-rij[href="' + pagina + '#' + gesprekAnker + '"]')
    .first();
  await Promise.all([gewoon.waitForNavigation(), inboxLink.click()]);
  assert.equal(gewoon.url(), gesprekLink);
  assert.ok(await gewoon.locator('#' + gesprekAnker + ':target').isVisible());
  const gespreksrij = gewoon.locator('[data-passage-links] a[href="#' + gesprekAnker + '"]');
  assert.equal(await tekstOnderstreept(gespreksrij), false);
  assert.ok(
    await gespreksrij.evaluate((el) => {
      const chevron = getComputedStyle(el, '::after');
      return chevron.transform !== 'none' && chevron.borderRightWidth !== '0px';
    }),
  );
  await gespreksrij.click();
  assert.equal(gewoon.url(), gesprekLink);
  await gewoon.goto(kopieUrl);
  await zichtbaarDoel(gewoon, '#' + passageAnker);

  const uitgelogd = await context();
  const bezoeker = await uitgelogd.newPage();
  await bezoeker.goto(kopieUrl);
  assert.equal(await bezoeker.title(), 'Dreamkit Camp');
  const og = bezoeker.locator('meta[property="og:description"]');
  const omschrijving = await og.getAttribute('content');
  assert.ok(omschrijving && !omschrijving.includes(slot));
  assert.equal(await bezoeker.getByText(slot).count(), 0);
  await uitgelogd.route(ISSUER + '/oauth/v2/authorize?**', (route) => {
    const terug = state.idp.authorize(new URL(route.request().url()), {
      sub: 'sub-deel-a',
      email: 'deel-a@example.org',
      email_verified: true,
    });
    return route.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><meta http-equiv="refresh" content="0;url=' +
        local +
        terug.replaceAll('&', '&amp;') +
        '">',
    });
  });
  const login = bezoeker.locator('a[href^="/auth/login?terug="]');
  assert.equal(
    new URL(await login.getAttribute('href'), local).searchParams.get('terug'),
    kopieUrl.slice(local.length),
  );
  await login.click();
  await bezoeker.waitForURL(kopieUrl);
  await zichtbaarDoel(bezoeker, '#' + passageAnker);
  await uitgelogd.close();

  const onbevoegd = await context(state.cookies.deelnemerB);
  const geweigerd = await onbevoegd.newPage();
  assert.equal((await geweigerd.goto(kopieUrl)).status(), 404);
  assert.equal(await geweigerd.getByText(slot).count(), 0);
  assert.equal(await geweigerd.getByText(citaat).count(), 0);
  await onbevoegd.close();

  await schrijf('PATCH', api + '/passages/' + gesprek.id, { status: 'gearchiveerd' }, 200);
  await geopendGesprek(tab, kopieUrl);
  assert.equal(await tab.locator('#passage-archief').evaluate((el) => el.open), true);
  const archieflink = await kopieerlink(tab.locator('#' + passageAnker)).evaluate((el) => el.href);
  assert.equal(archieflink, kopieUrl.replace('?reactie=', '?archief=1&reactie='));
  await gewoon.reload();
  assert.equal(await gewoon.locator('#passage-archief').evaluate((el) => el.open), true);
  await zichtbaarDoel(gewoon, '#' + passageAnker);
  state.at('2026-12-03T09:02:00Z');
  await state.owner('PATCH', api, { tekst: bron.replace(citaat, 'Het citaat is weggehaald.') });
  await geopendGesprek(tab, archieflink, false);
  await tab.screenshot({ path: scratch + '/archief-zonder-citaat.png' });

  const fallback = await context(lezer, 320, { hasTouch: true });
  await fallback.addInitScript(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException('Geweigerd', 'NotAllowedError');
    };
  });
  const alternatief = await fallback.newPage();
  await alternatief.goto(local + taak + anker(taakReactie.id));
  const link = kopieerlink(alternatief.locator(anker(taakReactie.id)));
  await link.tap();
  await alternatief.waitForURL(href(taak, anker(taakReactie.id)));
  await zichtbaarDoel(alternatief, anker(taakReactie.id));

  console.log(
    engine +
      ': kopiëren via Enter en touch, zichtbaar doel, gewone links, archief, inbox en inlogroute akkoord.',
  );
} finally {
  await browser.close();
  server.close();
}
