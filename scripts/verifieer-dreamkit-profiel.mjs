import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { ISSUER, PUBLIC_URL, twoProjects } from '../src/testing.ts';

const destination = process.argv[2] ?? '.scratch/sam73';
const useWebKit = process.argv[3] === 'webkit';
await mkdir(destination, { recursive: true });
const t = await twoProjects();
const taak = '/t/' + t.ids.taakA;
const briefing = '/b/' + t.ids.gepubliceerdA;

const alex = {
  sub: 'sub-deel-a',
  email: t.people.deelnemerA.email,
  email_verified: true,
  name: 'Alex Voorbeeld',
  locale: 'nl',
};
const robin = {
  sub: 'sub-beheer-a',
  email: t.people.beheerderA.email,
  email_verified: true,
  name: 'Robin Proef',
  locale: 'de',
};
const noor = {
  sub: 'sub-deel-b',
  email: t.people.deelnemerB.email,
  email_verified: true,
  name: 'Noor Buitenproject',
  locale: 'nl',
};
const foto = (account, versie) =>
  `${ISSUER}/assets/v1/proef/users/${account.sub}/avatar?v=${versie}`;

const rood = [210, 45, 54];
const blauw = [20, 99, 202];
const leeg = [241, 243, 250];
// Initials in the bar stand on the shared tint.
const leegInBalk = [228, 232, 245];
const fotoKleur = new Map([
  [foto(alex, 1), rood],
  [foto(alex, 2), blauw],
  [foto(noor, 1), blauw],
]);

const browser = useWebKit ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
try {
  function asAccount(context) {
    return async (claims) => {
      t.at(new Date(+t.now() + 1_000).toISOString());
      const { session, res } = await t.login(claims, '/instellingen');
      assert.equal(res.status, 303);
      assert.ok(session);
      const separator = session.indexOf('=');
      await context.addCookies([
        { url: PUBLIC_URL, name: session.slice(0, separator), value: session.slice(separator + 1) },
      ]);
    };
  }

  async function open(width) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      javaScriptEnabled: false,
    });
    page.setDefaultTimeout(5000);
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ISSUER) {
        const headers = await route.request().allHeaders();
        assert.equal(headers.cookie, undefined);
        assert.equal(headers.referer, undefined);
        const kleur = fotoKleur.get(url.href);
        if (!kleur) return route.fulfill({ status: 404 });
        return route.fulfill({
          contentType: 'image/svg+xml',
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="rgb(${kleur.join(',')})"/></svg>`,
        });
      }
      if (url.origin !== PUBLIC_URL) return route.fulfill({ body: 'Dreamkit ID-instellingen' });
      const cookies = await page.context().cookies(url.href);
      const response = await t.app.request(url.href, {
        headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') },
      });
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    return { page, aanmelden: asAccount(page.context()) };
  }

  async function checkAvatar(page, plek, naam, initialen, kleur) {
    assert.equal(await plek.locator('bdi').textContent(), naam);
    const avatar = plek.locator('.avatar');
    assert.equal(await avatar.locator('.avatar-initialen').textContent(), initialen);
    const pixels = await avatar.screenshot({ animations: 'disabled' });
    const rgb = await page.evaluate(
      async (png) => {
        const image = await createImageBitmap(
          new Blob([new Uint8Array(png)], { type: 'image/png' }),
        );
        const canvas = new OffscreenCanvas(image.width, image.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        return Array.from(ctx.getImageData(image.width / 2, 5, 1, 1).data).slice(0, 3);
      },
      [...pixels],
    );
    assert.deepEqual(rgb, kleur, naam + ' - zichtbare kleur van de avatar');
  }

  const a = await open(320);
  const b = await open(320);
  await a.aanmelden({ ...alex, picture: foto(alex, 1) });
  await b.aanmelden(robin);
  await a.page.goto(PUBLIC_URL + '/instellingen');
  await checkAvatar(a.page, a.page.locator('.camp-menu > summary'), alex.name, 'AV', rood);

  const tekstA = 'De eerste versie staat klaar.';
  const tekstB = 'Ik lees de eerste versie.';
  const tekstPagina = 'Hier staat de achtergrond.';
  const reactieA = await t.asDeelnemerA('POST', '/v1/taken/' + t.ids.taakA + '/reacties', {
    tekst: tekstA,
  });
  const reactieB = await t.asBeheerderA('POST', '/v1/taken/' + t.ids.taakA + '/reacties', {
    tekst: tekstB,
  });
  const paginaReactie = await t.asDeelnemerA(
    'POST',
    '/v1/paginas/' + t.ids.gepubliceerdA + '/reacties',
    {
      tekst: tekstPagina,
    },
  );
  for (const reactie of [reactieA, reactieB, paginaReactie]) assert.equal(reactie.status, 201);
  const reactie = (page, tekst) =>
    page.locator('.reacties li').filter({ hasText: tekst }).locator('.meta strong');
  const toewijzing = (page) => page.locator('.gegevens .persoon-met-avatar');

  await b.page.goto(PUBLIC_URL + taak);
  await checkAvatar(b.page, b.page.locator('.camp-menu > summary'), robin.name, 'RP', leegInBalk);
  await checkAvatar(b.page, toewijzing(b.page), alex.name, 'AV', rood);
  await checkAvatar(b.page, reactie(b.page, tekstA), alex.name, 'AV', rood);
  await checkAvatar(b.page, reactie(b.page, tekstB), robin.name, 'RP', leeg);
  await b.page.screenshot({ path: join(destination, 'taak-320.png'), fullPage: true });

  await a.aanmelden({ ...alex, picture: foto(alex, 2) });
  await a.page.reload();
  await checkAvatar(a.page, a.page.locator('.camp-menu > summary'), alex.name, 'AV', blauw);
  await b.page.reload();
  await checkAvatar(b.page, toewijzing(b.page), alex.name, 'AV', blauw);
  await b.page.goto(PUBLIC_URL + briefing);
  await checkAvatar(b.page, reactie(b.page, tekstPagina), alex.name, 'AV', blauw);

  await a.aanmelden({ ...alex, picture: foto(alex, '404') });
  await a.page.reload();
  assert.equal(
    await a.page
      .locator('.camp-menu > summary .avatar')
      .evaluate((avatar) => getComputedStyle(avatar, '::after').backgroundImage),
    `url("${foto(alex, '404')}")`,
  );
  await checkAvatar(a.page, a.page.locator('.camp-menu > summary'), alex.name, 'AV', leegInBalk);

  await a.aanmelden(alex);
  await a.page.reload();
  assert.equal(await a.page.locator('.camp-menu > summary [data-foto]').count(), 0);
  await checkAvatar(a.page, a.page.locator('.camp-menu > summary'), alex.name, 'AV', leegInBalk);
  await b.page.reload();
  assert.equal(await reactie(b.page, tekstPagina).locator('[data-foto]').count(), 0);

  const buitenproject = await open(320);
  await buitenproject.aanmelden({ ...noor, picture: foto(noor, 1) });
  const response = await buitenproject.page.goto(PUBLIC_URL + taak);
  assert.equal(response.status(), 404);
  assert.ok(!(await response.text()).includes(alex.name));
  await checkAvatar(
    buitenproject.page,
    buitenproject.page.locator('.camp-menu > summary'),
    noor.name,
    'NB',
    blauw,
  );
  await buitenproject.page.context().close();

  // 160 effective CSS pixels represent a 320 px viewport at 200% zoom.
  for (const locale of ['nl', 'en', 'de', 'it']) {
    await b.aanmelden({ ...robin, name: 'Robin met een lange naam Voorbeeld', locale });
    for (const width of [320, 160]) {
      await b.page.setViewportSize({ width, height: 900 });
      await b.page.goto(PUBLIC_URL + '/instellingen');
      await b.page.evaluate(() => document.fonts.ready);
      assert.equal(await b.page.locator('html').getAttribute('lang'), locale);
      const links = b.page.locator('.profiel-links a');
      assert.equal(await links.count(), 2);
      const metrics = await b.page.evaluate(() => {
        const controls = [
          ...document.querySelectorAll(
            '.profiel-links a, .kop .dreamkit-bar__button, .camp-menu > summary',
          ),
        ];
        return {
          scroll: document.documentElement.scrollWidth,
          clipped: controls
            .filter((el) => el.checkVisibility())
            .flatMap((control) => {
              const box = control.getBoundingClientRect();
              const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
              const range = document.createRange();
              let clipsText = false;
              while (walker.nextNode()) {
                const node = walker.currentNode;
                if (
                  !node.textContent.trim() ||
                  !node.parentElement.checkVisibility() ||
                  node.parentElement.closest('.sr-only, .sr-inbox')
                )
                  continue;
                range.selectNodeContents(node);
                clipsText ||= [...range.getClientRects()].some(
                  (r) =>
                    r.left < box.left - 1 ||
                    r.right > box.right + 1 ||
                    r.top < box.top - 1 ||
                    r.bottom > box.bottom + 1,
                );
              }
              return box.width < 44 ||
                box.height < 44 ||
                box.left < 0 ||
                box.right > innerWidth ||
                clipsText
                ? [control.textContent.trim()]
                : [];
            }),
        };
      });
      assert.deepEqual(metrics, { scroll: width, clipped: [] }, locale + ' ' + width);
      const taal = links.nth(0);
      const profiel = links.nth(1);
      await taal.focus();
      await b.page.keyboard.press(useWebKit ? 'Alt+Tab' : 'Tab');
      assert.deepEqual(
        await profiel.evaluate((link) => ({
          focus: document.activeElement === link && getComputedStyle(link).outlineStyle === 'solid',
          tap: (() => {
            const box = link.getBoundingClientRect();
            return link.contains(document.elementFromPoint(box.left + 5, box.bottom - 5));
          })(),
        })),
        { focus: true, tap: true },
      );
      await b.page.screenshot({
        path: join(destination, `instellingen-${locale}-${width}.png`),
        fullPage: true,
      });
      await b.page.keyboard.press('Enter');
      await b.page.waitForURL('https://portal.dreamkit.eu/settings#dreamkit-profile');
    }
  }
  console.log(
    'Dreamkit-profiel: wisselen, herladen, 404, verwijdering, projectgrens en acht instellingenweergaven gecontroleerd.',
  );
} finally {
  await browser.close();
}
