import { lezersconflict } from './lib/lezersconflict.mjs';
import { deelVerzoek } from './lib/verzoek-delen.mjs';
import { deelherstel } from './lib/deelherstel.mjs';
import { verborgenVerwijzing } from './lib/verborgen-verwijzing.mjs';
import { kopijVoor } from '../src/taal/kopij.ts';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { AUTH_SECRET, PUBLIC_URL, TOKEN, twoProjects } from '../src/testing.ts';
import { createApp } from '../src/app.ts';

const output = '.scratch/sam119';
await mkdir(output, { recursive: true });

async function gate(page, key) {
  await page.evaluate(() => document.fonts.ready);
  const metrics = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
    titles: [...document.querySelectorAll('h1, .deel-titel, .publiek-formulier h2')].map((el) => {
      const style = getComputedStyle(el);
      return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize);
    }),
    failures: [
      ...document.querySelectorAll(
        '.publiek-formulier label, .publiek-formulier button, [data-bewaarconflict] button',
      ),
    ]
      .filter((el) => el.getClientRects().length)
      .flatMap((el) => {
        const box = el.getBoundingClientRect();
        const errors = [];
        if (box.width < 44 || box.height < 44 || box.left < -0.5 || box.right > innerWidth + 0.5)
          errors.push({ label: el.textContent.trim(), box: box.toJSON() });
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(node);
          if (
            [...range.getClientRects()].some(
              (r) =>
                r.left < box.left - 0.5 ||
                r.right > box.right + 0.5 ||
                r.top < box.top - 0.5 ||
                r.bottom > box.bottom + 0.5,
            )
          )
            errors.push({ label: el.textContent.trim(), text: node.textContent });
        }
        return errors;
      }),
  }));
  assert.equal(metrics.width, metrics.viewport, key);
  assert.ok(
    metrics.titles.every((line) => line <= 1.3),
    key + ' title line height',
  );
  assert.deepEqual(metrics.failures, [], key);
  await page.screenshot({ path: `${output}/sam121-${key}.png`, fullPage: true });
}

async function tabTo(page, control, name) {
  const key = name === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  for (let i = 0; i < 100; i++) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  assert.fail('control not reachable by keyboard');
}

async function verzoekProef(page, t, base, key) {
  const { beheerderA, deelnemerB } = t.people;
  const fields = {
    titel: 'Een lange titel voor een nieuw verzoek',
    doel: 'Een doel voor de proef',
    nu: 'De huidige situatie',
    plek: 'https://example.test/een/lange/verzoekpagina',
    wie: 'Meerdere betrokkenen',
    klaar_als: 'Alle antwoorden zijn bewaard',
    datum: '2027-01-15',
    reden: 'De gewenste datum',
    tekst: 'De toelichting met\neen tweede regel',
  };
  await page.goto(`${base}/p/a/verzoeken/nieuw?type=anders`);
  for (const [veld, value] of Object.entries(fields))
    await page.locator(`#verzoek-${veld}`).fill(value);
  await page.locator('#verzoek-frequentie').selectOption('wekelijks');
  const submit = () => page.locator('.verzoekformulier button[type=submit]').click();
  const choose = async (id) => {
    await page.locator('input[name=deelmodus][value=personen]').check();
    await page.locator(`input[name=lezers][value="${id}"]`).check();
    await page.locator('button[value=lezers]').click();
    await page.locator('button[value=bevestigd]').waitFor();
  };
  const inspect = async () => {
    const text = await page.locator('.verzoekgegevens').innerText();
    for (const value of Object.values(fields)) assert.ok(text.includes(value), value);
    assert.ok((await page.locator('main').innerText()).includes('Project A'));
  };
  const list = async () =>
    (await t.asDeelnemerA('GET', '/v1/paginas?project=a&soort=verzoek')).body;
  const before = (await list()).length;
  await submit();
  await choose(deelnemerB.id);
  await inspect();
  await gate(page, key + '-verzoekbevestiging');
  await Promise.all([page.waitForNavigation(), page.locator('button[value=annuleren]').click()]);
  for (const [veld, value] of Object.entries(fields))
    assert.equal(await page.locator(`#verzoek-${veld}`).inputValue(), value);
  assert.equal(await page.locator('#verzoek-frequentie').inputValue(), 'wekelijks');
  assert.equal((await list()).length, before);
  await submit();
  await choose(deelnemerB.id);
  assert.equal((await t.owner('DELETE', `/v1/projecten/a/leden/${deelnemerB.id}`)).status, 204);
  try {
    await page.locator('button[value=bevestigd]').click();
    await page.locator('.publiek-formulier [role=alert]').waitFor();
    await inspect();
    assert.equal((await list()).length, before);
    await choose(beheerderA.id);
    await inspect();
    const confirm = page.locator('button[value=bevestigd]');
    await page.locator(`input[name=bericht_aan][value="${beheerderA.id}"]`).check();
    const post = await page.locator('.publiek-formulier').evaluate((form) => ({
      action: form.action,
      fields: [...new FormData(form, form.querySelector('button[value=bevestigd]'))],
    }));
    await confirm.click();
    await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
    const id = new URL(page.url()).pathname.slice(3);
    const published = await t.asDeelnemerA('GET', `/v1/paginas/${id}`);
    assert.equal(published.status, 200);
    assert.equal(published.body.titel, fields.titel);
    assert.equal(published.body.tekst, fields.tekst);
    assert.equal(published.body.klaar_als, fields.klaar_als);
    assert.deepEqual(published.body.verzoek, {
      type: 'anders',
      doel: fields.doel,
      nu: fields.nu,
      plek: fields.plek,
      hoe_vaak: { frequentie: 'wekelijks', wie: fields.wie },
      voor: { datum: fields.datum, reden: fields.reden },
    });
    const retry = await page.request.post(post.action, {
      data: new URLSearchParams(post.fields).toString(),
      headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' },
      maxRedirects: 0,
    });
    assert.equal(retry.status(), 303);
    assert.equal(retry.headers().location, `/b/${id}`);
    assert.equal((await list()).length, before + 1);
    await page.goto(`${base}/p/a/verzoeken`);
    const row = page.locator(`.overzichtsrijen a[href="/b/${id}"]`);
    assert.deepEqual(
      await row.evaluate((el) => ({
        row: getComputedStyle(el).textDecorationLine,
        title: getComputedStyle(el.querySelector('.overzichtstitel')).textDecorationLine,
        chevron: getComputedStyle(el, '::after').borderTopStyle,
      })),
      { row: 'none', title: 'none', chevron: 'solid' },
    );
    await tabTo(page, row, key.startsWith('webkit') ? 'webkit' : 'chrome');
    assert.notEqual(await row.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
    await page.keyboard.press('Enter');
    await page.waitForURL(`${base}/b/${id}`);
  } finally {
    assert.equal(
      (await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'deelnemer' })).status,
      200,
    );
  }
}

for (const [name, type, launch] of [
  ['chrome', chromium, { channel: 'chrome' }],
  ...(process.argv.includes('--chrome') ? [] : [['webkit', webkit, {}]]),
]) {
  const started = Date.now();
  const t = await twoProjects({ gerichtDelen: true });
  const { beheerderA, deelnemerA, deelnemerB } = t.people;
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'deelnemer' });
  await t.owner('PATCH', `/v1/personen/${beheerderA.id}`, {
    naam: 'Een Bijzonder Lange Voornaam met Lange Achternaam',
  });
  await t.owner('PATCH', `/v1/personen/${deelnemerB.id}`, {
    naam: 'Een Andere Lange Voornaam en Achternaam',
  });
  let app = t.app;
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
      if (headers.has('x-proef-session')) headers.set('cookie', headers.get('x-proef-session'));
      headers.delete('x-proef-session');
      return app.fetch(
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
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await type.launch(launch);
  try {
    await verborgenVerwijzing(browser, name, output);
    for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
      t.at(new Date(+t.now() + 60_000).toISOString());
      const taal = locale.slice(0, 2);
      const koppen = {
        nl: ['Delen in', 'Controleer de lezers'],
        en: ['Share in', 'Review the readers'],
        de: ['teilen', 'Lesezugriff prüfen'],
        it: ['Condividi in', 'Verifica i lettori'],
      }[taal];
      const login = await t.login({
        sub: 'sub-deel-a',
        email: deelnemerA.email,
        email_verified: true,
        locale,
      });
      assert.ok(login.session);
      for (const width of [1280, 320, 160]) {
        for (const javaScriptEnabled of [true, false]) {
          const key = `${name}-${locale}-${width}-${javaScriptEnabled ? 'script' : 'html'}`;
          const ctx = await browser.newContext({
            viewport: { width, height: 900 },
            javaScriptEnabled,
            extraHTTPHeaders: { 'x-proef-session': login.session },
          });
          try {
            if (taal === 'nl' && width === 1280) {
              const beheer = await browser.newContext({
                javaScriptEnabled,
                extraHTTPHeaders: { 'x-proef-session': t.cookies.beheerderA },
              });
              try {
                for (const stap of ['lezers', 'bevestigd']) {
                  await deelherstel(t, base, ctx, javaScriptEnabled, true, stap);
                  await deelherstel(t, base, beheer, javaScriptEnabled, false, stap);
                }
                const concept = await beheer.newPage();
                concept.setDefaultTimeout(10000);
                await concept.setViewportSize({ width: 320, height: 900 });
                await deelVerzoek(
                  concept,
                  t,
                  base,
                  gate,
                  key.replace('1280', '320'),
                  taal,
                  javaScriptEnabled,
                  true,
                );
              } finally {
                await beheer.close();
              }
            }
            const page = await ctx.newPage();
            page.setDefaultTimeout(10000);
            if (javaScriptEnabled && width !== 1280) {
              await lezersconflict(page, t, base, gate, key, taal, width === 320 ? 'bron' : 'werk');
              if (taal === 'nl' && width === 320)
                await lezersconflict(page, t, base, gate, key, taal, 'project');
            }
            const made = await t.asDeelnemerA('POST', '/v1/persoonlijke-concepten', {
              project: 'a',
              soort: 'notitie',
              titel: 'Een lange titel voor een zorgvuldig gedeeld document',
              tekst: 'Een synthetische inhoud.',
            });
            assert.equal(made.status, 201);
            await page.goto(`${base}/c/${made.body.id}?delen=1`);
            assert.equal(await page.locator('html').getAttribute('lang'), taal);
            assert.ok((await page.locator('main h1').innerText()).includes(koppen[0]), key);
            const specific = page.locator('input[name=deelmodus][value=personen]');
            await specific.waitFor();
            await tabTo(page, specific, name);
            assert.notEqual(
              await specific.evaluate((el) => getComputedStyle(el.closest('label')).outlineStyle),
              'none',
            );
            await gate(page, key + '-keuze');
            await page.keyboard.press('ArrowDown');
            const project = page.locator('input[name=deelmodus][value=project]');
            assert.ok(await project.isChecked());
            assert.ok(await project.evaluate((el) => el === document.activeElement));
            assert.notEqual(
              await project.evaluate((el) => getComputedStyle(el.closest('label')).outlineStyle),
              'none',
            );
            assert.equal(
              await specific.evaluate((el) => getComputedStyle(el.closest('label')).outlineStyle),
              'none',
            );
            await page.keyboard.press('ArrowUp');
            assert.ok(await specific.evaluate((el) => el === document.activeElement));
            assert.notEqual(
              await specific.evaluate((el) => getComputedStyle(el.closest('label')).outlineStyle),
              'none',
            );
            assert.equal(
              await project.evaluate((el) => getComputedStyle(el.closest('label')).outlineStyle),
              'none',
            );
            await page.keyboard.press('Space');
            assert.ok(await specific.isChecked());
            const a = page.locator(`input[name=lezers][value="${beheerderA.id}"]`);
            await tabTo(page, a, name);
            await page.keyboard.press('Space');
            assert.ok(await a.isChecked());
            const b = page.locator(`input[name=lezers][value="${deelnemerB.id}"]`);
            await b.locator('..').click();
            assert.ok(await b.isChecked());
            const next = page.locator('button[value=lezers]');
            await tabTo(page, next, name);
            assert.notEqual(await next.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
            if (width === 1280) {
              await next.scrollIntoViewIfNeeded();
              const box = await next.boundingBox();
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              await page.mouse.down();
              assert.notEqual(await next.evaluate((el) => getComputedStyle(el).transform), 'none');
              await page.mouse.up();
            } else await page.keyboard.press('Enter');
            const confirm = page.locator('button[value=bevestigd]');
            await confirm.waitFor();
            assert.equal(await page.locator('html').getAttribute('lang'), taal);
            assert.equal(await page.locator('.publiek-formulier h2').innerText(), koppen[1]);
            await gate(page, key + '-bevestiging');
            const references = page.getByText(kopijVoor(taal).tekst('audienceReferences'));
            assert.equal(await references.count(), 0, key);
            await page.locator(`input[name=bericht_aan][value="${beheerderA.id}"]`).check();
            await confirm.click();
            await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
            const id = new URL(page.url()).pathname.slice(3);
            const api = `/v1/paginas/${id}`;
            assert.match(
              await page
                .locator('main p.meta a')
                .first()
                .evaluate((el) => getComputedStyle(el).textDecorationLine),
              /underline/,
            );
            assert.equal((await t.asBeheerderA('GET', api)).status, 200);
            assert.equal((await t.asDeelnemerB('GET', api)).status, 200);
            await page.goto(`${base}/b/${id}/bewerken`);
            await page.locator('button[name=werkactie][value=publiceren]').click();
            await page.locator(`input[name=lezers][value="${deelnemerB.id}"]`).uncheck();
            await page.locator('button[value=lezers]').click();
            await page.locator('button[value=bevestigd]').waitFor();
            assert.equal(await page.locator('html').getAttribute('lang'), taal);
            assert.equal(await page.locator('.publiek-formulier h2').innerText(), koppen[1]);
            await gate(page, key + '-intrekken');
            assert.equal(await references.count(), 1, key);
            if (width === 160) {
              const task = await t.asBeheerderA('POST', '/v1/taken', {
                project: 'a',
                titel: 'Controleer de tekst',
                pagina: id,
                toegewezen_aan: deelnemerB.id,
              });
              assert.equal(task.status, 201);
              const [refusal] = await Promise.all([
                page.waitForResponse((r) => r.request().method() === 'POST'),
                page.click('button[value=bevestigd]'),
              ]);
              assert.equal(refusal.status(), 422);
              const advice = {
                nl: 'Wijs die eerst aan iemand anders toe of sluit de taak',
                en: 'Reassign or close the task first',
                de: 'Weise die Aufgabe zuerst jemand anderem zu oder schließe sie ab',
                it: 'Prima riassegna o chiudi l’attività',
              };
              await page.getByText(advice[taal]).first().waitFor();
              assert.equal((await t.asDeelnemerB('GET', api)).status, 200);
              await gate(page, key + '-taak');
              assert.equal(
                (
                  await t.asBeheerderA('PATCH', '/v1/taken/' + task.body.id, {
                    toegewezen_aan: beheerderA.id,
                  })
                ).status,
                200,
              );
              await page.click('button[name=werkactie][value=publiceren]');
              await page.uncheck('input[name=lezers][value="' + deelnemerB.id + '"]');
              await page.click('button[value=lezers]');
            }
            await page.locator('button[value=bevestigd]').click();
            await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
            assert.deepEqual((await t.asDeelnemerA('GET', api)).body.publiek, {
              modus: 'personen',
              lezers: [beheerderA.id],
            });
            assert.equal((await t.asDeelnemerB('GET', api)).status, 404);
            assert.equal((await t.asBeheerderA('GET', api)).status, 200);
            if (width === 160)
              await deelVerzoek(page, t, base, gate, key, taal, javaScriptEnabled, false);
            if (width === 160 && !javaScriptEnabled) await verzoekProef(page, t, base, key);
          } finally {
            await ctx.close();
          }
          console.log(key + ' passed');
        }
      }
    }
    const manager = await browser.newContext({
      viewport: { width: 320, height: 900 },
      javaScriptEnabled: false,
      extraHTTPHeaders: { 'x-proef-session': t.cookies.beheerderA },
    });
    try {
      const page = await manager.newPage();
      const concept = await t.asBeheerderA('POST', '/v1/paginas', {
        project: 'a',
        titel: 'Beheerdersconcept',
        status: 'concept',
      });
      assert.equal(concept.status, 201);
      await page.goto(`${base}/b/${concept.body.id}/bewerken`);
      await page.locator('button[name=werkactie][value=publiceren]').click();
      await page.locator('.publiek-formulier').waitFor();
      assert.match(await page.locator('main > p').first().innerText(), /Alleen beheerders/);
      assert.doesNotMatch(
        await page.locator('main > p').first().innerText(),
        /Alleen jij|Hele project/,
      );
      await gate(page, `${name}-nl-320-html-beheerdersconcept`);
      await Promise.all([
        page.waitForNavigation(),
        page.locator('button[value=annuleren]').click(),
      ]);
      const restricted = await t.asDeelnemerA('POST', '/v1/paginas', {
        project: 'a',
        soort: 'notitie',
        titel: 'Gedeelde notitie',
        status: 'gepubliceerd',
        publiek: { modus: 'personen', lezers: [beheerderA.id, deelnemerB.id] },
      });
      assert.equal(restricted.status, 201);
      for (const enabled of [true, false]) {
        if (!enabled)
          app = createApp({
            version: 'test',
            db: t.db,
            token: TOKEN,
            publicUrl: PUBLIC_URL,
            authSecret: AUTH_SECRET,
            now: t.now,
          });
        await page.goto(`${base}/b/${restricted.body.id}/bewerken`);
        assert.match(await page.locator('main > p.meta').first().innerText(), /Schrijver en/);
        await page.locator('button[name=werkactie][value=publiceren]').click();
        await page.locator('button[value=zonder]').waitFor();
        const readers = await page.locator('main > p').first().innerText();
        assert.match(readers, /Schrijver en/);
        assert.ok(readers.includes('Een Bijzonder Lange Voornaam met Lange Achternaam'));
        assert.ok(readers.includes('Een Andere Lange Voornaam en Achternaam'));
        assert.equal(await page.locator('input[name=deelmodus]').count(), 0);
        await page.screenshot({
          path: `${output}/sam121-${name}-nl-320-html-medebeheerder-${enabled ? 'aan' : 'uit'}.png`,
          fullPage: true,
        });
        await Promise.all([
          page.waitForNavigation(),
          page.locator('button[value=annuleren]').click(),
        ]);
      }
    } finally {
      app = t.app;
      await manager.close();
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    t.db.close();
  }
  console.log(`${name}: ${Math.round((Date.now() - started) / 1000)} seconds`);
}
