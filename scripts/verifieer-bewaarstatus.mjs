import {
  verifieerRolwisseling,
  verifieerRolLayout,
  verifieerGeweigerdeSoortLayout,
} from './lib/rolwisseling.mjs';
import { verifieerKlaarAls } from './lib/klaar-als-herstel.mjs';
import assert from 'node:assert/strict';
import { verifieerVoorbeeldHervatten } from './lib/voorbeeld-hervatten.mjs';
import { verifieerPublicatieTabkopie } from './lib/publicatie-tabkopie.mjs';
import { verifieerTerugNaarBewaard, verifieerUploadBewaren } from './lib/bewaarbevestiging.mjs';
import { verifieerBeheerconceptEnBeeldherstel } from './lib/herstel-beheerconcept.mjs';
import { kopijVoor } from '../src/taal/kopij.ts';
import {
  verifieerGelijktijdigBewaren,
  verifieerHerstelLayout,
  verifieerKladLayout,
} from './lib/gelijktijdig-bewaren.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';
import {
  publish,
  saveButton,
  raw,
  status,
  saved,
  source,
  uploadRefusal,
} from './lib/pagina-bewaarproef.mjs';

const output = '.scratch/sam119';
await mkdir(output, { recursive: true });
async function tabTo(page, control) {
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  const tab = webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const stops = await page
    .locator('a,button,input,select,textarea,summary,[tabindex],[contenteditable]')
    .count();
  for (let i = 0; i < Math.max(80, stops + 2); i++) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(tab);
  }
  assert.fail('The control must be reachable by keyboard');
}
async function gate(page, label, focus, fullPage = true) {
  await page.evaluate(() => document.fonts.ready);
  const metrics = await page.evaluate(() => {
    const failures = [];
    for (const action of document.querySelectorAll(
      'main .knoppen button, main .knoppen a, main .overzichtslink, [data-bewaarconflict] button',
    )) {
      if (!action.getClientRects().length) continue;
      const box = action.getBoundingClientRect();
      if (box.width < 44 || box.height < 44 || box.left < -0.5 || box.right > innerWidth + 0.5)
        failures.push({ label: action.textContent.trim(), box: box.toJSON() });
      const walker = document.createTreeWalker(action, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        for (const word of node.textContent.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const rects = [...range.getClientRects()];
          if (
            (!action.matches('.overzichtslink') && rects.length !== 1) ||
            rects.some(
              (r) =>
                r.left < box.left - 0.5 ||
                r.right > box.right + 0.5 ||
                r.top < box.top - 0.5 ||
                r.bottom > box.bottom + 0.5,
            )
          )
            failures.push({ label: action.textContent.trim(), word: word[0] });
        }
    }
    return { failures, width: document.documentElement.scrollWidth, viewport: innerWidth };
  });
  assert.deepEqual(metrics.failures, [], label);
  assert.equal(metrics.width, metrics.viewport, label);
  const first =
    focus ?? page.locator('main .knoppen button:visible, main .overzichtslink:visible').first();
  if (await first.count()) {
    if (focus) await tabTo(page, focus);
    else {
      await page.keyboard.press('Tab');
      await first.focus();
    }
    assert.notEqual(await first.evaluate((e) => getComputedStyle(e).outlineStyle), 'none', label);
  }
  await page.screenshot({ path: `${output}/${label}.png`, fullPage });
}

for (const [name, type, launch] of [
  ['chrome', chromium, { channel: 'chrome' }],
  ...(process.argv.includes('--chrome') ? [] : [['webkit', webkit, {}]]),
]) {
  const t = await twoProjects();
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
      if (headers.has('x-proef-session')) headers.set('cookie', headers.get('x-proef-session'));
      headers.delete('x-proef-session');
      return t.app.fetch(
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
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await type.launch(launch);
  async function context(role, options = {}) {
    return browser.newContext({
      ...options,
      extraHTTPHeaders: { 'x-proef-session': t.cookies[role] },
    });
  }
  async function open(ctx, path) {
    const p = await ctx.newPage();
    p.setDefaultTimeout(10000);
    await p.goto(base + path);
    return p;
  }
  const count = () =>
    [
      'paginas',
      'pagina_versies',
      'gebeurtenissen',
      'inboxitems',
      'mails',
      'mail_gebeurtenissen',
    ].map((table) => t.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n);
  try {
    const participant = await context('deelnemerA');
    const manager = await context('beheerderA');
    await verifieerRolwisseling({ t, context, open, name });
    await verifieerKlaarAls({ t, context, open, name, count });
    const initial = count();
    const note = await open(participant, '/p/a/nieuw');
    await note.locator('[data-field=text]').first().fill('  Mijn eerste regel.  ');
    await saved(note);
    const cpath = new URL(note.url()).pathname;
    assert.match(cpath, /^\/c\/[a-f0-9]{7}$/);
    assert.deepEqual(count(), initial);
    const cApi = '/v1/persoonlijke-concepten/' + cpath.slice(3);
    const privateNote = (await t.asDeelnemerA('GET', cApi)).body;
    assert.equal(privateNote.titel, '');
    assert.equal(privateNote.tekst, await raw(note).inputValue());
    assert.equal((await t.asBeheerderA('GET', cApi)).status, 404);
    const secondDevice = await context('deelnemerA');
    const resumed = await open(secondDevice, cpath);
    assert.equal(await raw(resumed).inputValue(), privateNote.tekst);
    await resumed.locator('#pagina-titel').fill('Mijn idee');
    await resumed.locator('#pagina-soort').selectOption('idee');
    await source(resumed);
    const incomplete = '  ```samen:taak\n';
    await raw(resumed).fill(incomplete);
    await saved(resumed);
    assert.equal((await t.asDeelnemerA('GET', cApi)).body.tekst, incomplete);
    assert.deepEqual(count(), initial);
    await raw(resumed).fill('Een gedeelde tekst.');
    await saved(resumed);
    const noteId = await publish(resumed, 'delen');
    assert.equal(
      (await t.asBeheerderA('GET', '/v1/paginas/' + noteId)).body.tekst,
      'Een gedeelde tekst.',
    );
    await note.close();
    await resumed.close();

    const plan = await open(manager, '/p/a/nieuw');
    await plan.locator('#pagina-soort').selectOption('plan');
    await plan.locator('#pagina-titel').fill('Een nieuw plan');
    await plan.locator('#pagina-klaar-als').fill('  Klaar voor overleg.  ');
    await source(plan);
    await raw(plan).fill('Een plan.');
    const beforePlan = count();
    await saved(plan);
    assert.deepEqual(count(), beforePlan);
    const planPath = new URL(plan.url()).pathname + new URL(plan.url()).search;
    const planKey = await plan.locator('input[name=werk]').inputValue();
    const planApi = '/v1/werkversies/' + planKey;
    assert.equal((await t.asBeheerderA('GET', planApi)).body.klaar_als, '  Klaar voor overleg.  ');
    assert.equal((await t.asDeelnemerA('GET', planApi)).status, 404);
    const plan2 = await open(manager, planPath);
    assert.equal(await raw(plan2).inputValue(), 'Een plan.');
    const conceptId = await publish(plan2, 'concept');
    assert.equal((await t.asDeelnemerA('GET', '/v1/paginas/' + conceptId)).status, 404);
    const concept = await open(manager, `/b/${conceptId}/bewerken`);
    await source(concept);
    await raw(concept).fill('Een aangepast concept.');
    await saved(concept);
    assert.equal(
      (await t.asBeheerderA('GET', '/v1/paginas/' + conceptId)).body.tekst,
      'Een aangepast concept.',
    );
    await concept.locator('#pagina-titel').fill('');
    await concept.getByText('Voorlopig alleen voor jou bewaard', { exact: true }).waitFor();
    assert.equal(
      (await t.asBeheerderA('GET', '/v1/paginas/' + conceptId)).body.titel,
      'Een nieuw plan',
    );
    await concept.locator('#pagina-titel').fill('Plan voor het project');
    await saved(concept);
    await publish(concept);
    assert.equal(
      (await t.asDeelnemerA('GET', '/v1/paginas/' + conceptId)).body.status,
      'gepubliceerd',
    );
    await plan.close();
    await plan2.close();
    await concept.close();

    await verifieerVoorbeeldHervatten({ t, context, open, base, name });

    // Preview submits the editor fields without saving them. Both writing routes
    // must keep the submitted text distinct from the last confirmed revision.
    for (const role of ['beheerderA', 'deelnemerA']) {
      for (const javaScriptEnabled of [true, false]) {
        const ctx = await context(role, { javaScriptEnabled });
        const page = await open(ctx, '/p/a/nieuw');
        const read = role === 'beheerderA' ? t.asBeheerderA : t.asDeelnemerA;
        await page.locator('#pagina-titel').fill('Voorbeeldproef');
        if (javaScriptEnabled) await source(page);
        await raw(page).fill('Versie A');
        await saveButton(page).click();
        await saved(page);
        const path = new URL(page.url()).pathname + new URL(page.url()).search;
        const key = await page.locator('[name=werk]').inputValue();
        const api = `${role === 'beheerderA' ? '/v1/werkversies/' : '/v1/persoonlijke-concepten/'}${key}`;
        const original = (await read('GET', api)).body;
        assert.equal(original.tekst, 'Versie A');
        if (javaScriptEnabled && !(await raw(page).isVisible())) await source(page);
        await raw(page).fill('Versie B');
        const [previewResponse] = await Promise.all([
          page.waitForNavigation(),
          page.locator('button[value=voorbeeld]').click(),
        ]);
        assert.equal(previewResponse.status(), 200);
        await page.locator('.voorbeeld').waitFor();
        assert.equal(await raw(page).inputValue(), 'Versie B');
        assert.match(await status(page).innerText(), /nog niet bewaard/);
        assert.equal((await read('GET', api)).body.tekst, 'Versie A');
        let expected = 'Versie B';
        if (javaScriptEnabled) {
          if (!(await raw(page).isVisible())) await source(page);
          await raw(page).fill('Versie C');
          page.on('dialog', (dialog) => dialog.accept());
          await page.reload();
          expected = 'Versie C';
          assert.equal(await raw(page).inputValue(), expected);
          assert.equal(await page.locator('[name=revisie]').inputValue(), String(original.revisie));
          assert.equal((await read('GET', api)).body.tekst, 'Versie A');

          // A new native POST must take precedence over a stale cached edit
          // belonging to the previous preview response.
          if (!(await raw(page).isVisible())) await source(page);
          await raw(page).fill('Oude lokale herstelkopie');
          await raw(page).evaluate((el) => {
            el.value = 'Versie C';
          });
          // Use the native POST with a fresh request ID while leaving the
          // earlier cache physically in place.
          await Promise.all([
            page.waitForNavigation(),
            page.locator('button[value=voorbeeld]').evaluate((button) => {
              const form = button.form;
              if (button.hasAttribute('formaction')) form.action = button.formAction;
              else {
                const action = document.createElement('input');
                action.type = 'hidden';
                action.name = button.name;
                action.value = button.value;
                form.append(action);
              }
              form.submit();
            }),
          ]);
          assert.equal(await raw(page).inputValue(), expected);
        }
        await saveButton(page).click();
        await saved(page);
        const updated = (await read('GET', api)).body;
        assert.equal(updated.tekst, expected);
        assert.equal(updated.revisie, original.revisie + 1);
        const resumed = await open(ctx, path);
        assert.equal(await raw(resumed).inputValue(), expected);
        await resumed.close();

        // The rejected form retains the text and does not acknowledge the old
        // revision as a successful save of the invalid input.
        await page.locator('#pagina-titel').evaluate((el) => {
          el.value = 'x'.repeat(501);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await saveButton(page).click();
        if (javaScriptEnabled) await page.locator('[data-bewaar-opnieuw]').waitFor();
        else await page.locator('#pagina-fout').waitFor();
        assert.notEqual(await status(page).innerText(), 'Bewaard');
        assert.equal((await page.locator('#pagina-titel').inputValue()).length, 501);
        assert.equal((await read('GET', api)).body.revisie, updated.revisie);
        await page.locator('#pagina-titel').fill('Herstelde titel');
        await saveButton(page).click();
        await saved(page);
        assert.equal((await read('GET', api)).body.titel, 'Herstelde titel');
        if (javaScriptEnabled) {
          // Force a native validation response, then type again and reload
          // the POST before the amended input has reached the server.
          const beforeError = (await read('GET', api)).body;
          if (!(await raw(page).isVisible())) await source(page);
          await page.locator('#pagina-titel').evaluate((el) => {
            el.value = 'x'.repeat(501);
            el.dispatchEvent(new Event('input', { bubbles: true }));
          });
          const share = page.locator('button[value=publiceren], button[name=prive][value=delen]');
          await share.evaluate((el) => {
            el.formNoValidate = true;
          });
          await share.click();
          await page.locator('#pagina-fout').waitFor();
          assert.equal((await page.locator('#pagina-titel').inputValue()).length, 501);
          await page.locator('#pagina-titel').fill('Na de fout hersteld');
          if (!(await raw(page).isVisible())) await source(page);
          await raw(page).fill('Nieuwe tekst na foutrespons');
          await page.reload();
          assert.equal(await page.locator('#pagina-titel').inputValue(), 'Na de fout hersteld');
          assert.equal(await raw(page).inputValue(), 'Nieuwe tekst na foutrespons');
          assert.equal(
            await page.locator('[name=revisie]').inputValue(),
            String(beforeError.revisie),
          );
          assert.equal((await read('GET', api)).body.tekst, beforeError.tekst);
          await saveButton(page).click();
          await saved(page);
          const afterError = (await read('GET', api)).body;
          assert.equal(afterError.tekst, 'Nieuwe tekst na foutrespons');
          assert.equal(afterError.titel, 'Na de fout hersteld');
          assert.equal(afterError.revisie, beforeError.revisie + 1);
          const reopened = await open(ctx, path);
          assert.equal(await raw(reopened).inputValue(), afterError.tekst);
          await page.reload();
          await saved(page);
          assert.equal(await raw(page).inputValue(), afterError.tekst);
          await uploadRefusal(reopened, read, api);
          await reopened.close();
        }
        await ctx.close();
      }
    }

    // On an edit of a published page, the returned preview must retain the
    // original shared basis as well as the private revision.
    const previewSource = await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Bronbasis bij voorbeeld',
      tekst: 'Gedeelde tekst',
      status: 'gepubliceerd',
    });
    assert.equal(previewSource.status, 201);
    const editPath = `/b/${previewSource.body.id}/bewerken`;
    const previewEdit = await open(manager, editPath);
    previewEdit.on('dialog', (dialog) => dialog.accept());
    await source(previewEdit);
    await raw(previewEdit).fill('Versie A');
    await saveButton(previewEdit).click();
    await saved(previewEdit);
    const previewApi = `/v1/werkversies/${await previewEdit.locator('[name=werk]').inputValue()}`;
    const previewWork = (await t.asBeheerderA('GET', previewApi)).body;
    await raw(previewEdit).fill('Versie B');
    const [previewResponse] = await Promise.all([
      previewEdit.waitForNavigation(),
      previewEdit.locator('button[value=voorbeeld]').click(),
    ]);
    assert.equal(previewResponse.status(), 200);
    await previewEdit.locator('.voorbeeld').waitFor();
    if (!(await raw(previewEdit).isVisible())) await source(previewEdit);
    await raw(previewEdit).fill('Versie C');
    await previewEdit.reload();
    assert.equal(await raw(previewEdit).inputValue(), 'Versie C');
    assert.equal(await previewEdit.locator('[name=gewijzigd]').inputValue(), previewWork.basis);
    assert.equal(
      await previewEdit.locator('[name=revisie]').inputValue(),
      String(previewWork.revisie),
    );
    assert.equal((await t.asBeheerderA('GET', previewApi)).body.tekst, 'Versie A');
    await saveButton(previewEdit).click();
    await saved(previewEdit);
    assert.equal((await t.asBeheerderA('GET', previewApi)).body.tekst, 'Versie C');
    const previewResumed = await open(manager, editPath);
    assert.equal(await raw(previewResumed).inputValue(), 'Versie C');
    assert.equal(
      (await t.asBeheerderA('GET', `/v1/paginas/${previewSource.body.id}`)).body.tekst,
      'Gedeelde tekst',
    );
    await uploadRefusal(previewResumed, t.asBeheerderA, previewApi);
    await previewEdit.close();
    await previewResumed.close();

    // The same provisional personal draft can be opened in two tabs before
    // its first save. A competing first save must compare the existing draft,
    // preserve local input even through the canonical URL, and check the
    // revision that the writer actually compared.
    for (const mode of ['direct', 'hervatten', 'zonder-script']) {
      const javaScriptEnabled = mode !== 'zonder-script';
      const ctx = await context('deelnemerA', { javaScriptEnabled });
      const sleutel = randomUUID();
      const path = `/p/a/nieuw?werk=${sleutel}`;
      const lookup = `/v1/persoonlijke-concepten/klad?project=a&sleutel=${sleutel}`;
      const first = await open(ctx, path);
      const second = await open(ctx, path);
      first.on('dialog', (dialog) => dialog.accept());
      second.on('dialog', (dialog) => dialog.accept());
      for (const [tab, tekst] of [
        [first, 'Eerste kladtekst'],
        [second, 'Tweede kladtekst'],
      ]) {
        await tab.locator('#pagina-titel').fill('Dezelfde klad');
        if (javaScriptEnabled) await source(tab);
        await raw(tab).fill(tekst);
        await saveButton(tab).click();
        if (tab === first) await saved(tab);
        else await tab.locator('button[name=herstel]').waitFor();
      }
      const cpath = new URL(first.url()).pathname;
      assert.match(cpath, /^\/c\/[a-f0-9]{7}$/);
      const api = '/v1/persoonlijke-concepten/' + cpath.slice(3);
      const start = (await t.asDeelnemerA('GET', lookup)).body;
      assert.equal(start.tekst, 'Eerste kladtekst');
      assert.equal(start.revisie, 1);
      const compare = async (eigen, current) => {
        assert.equal(await raw(second).inputValue(), eigen);
        assert.match(await second.locator('.huidige').first().innerText(), new RegExp(current));
        assert.match(await status(second).innerText(), /andere versie/);
        assert.equal((await t.asDeelnemerA('GET', api)).body.tekst, current);
      };
      await compare('Tweede kladtekst', 'Eerste kladtekst');
      let eigen = 'Tweede kladtekst';
      if (mode === 'hervatten') {
        if (!(await raw(second).isVisible())) await source(second);
        eigen = 'Tweede kladtekst verder bewerkt';
        await raw(second).fill(eigen);
        await second.goto(base + cpath);
        await compare(eigen, 'Eerste kladtekst');
        await second.reload();
        await compare(eigen, 'Eerste kladtekst');
      } else if (!javaScriptEnabled) {
        await second.reload();
        await compare(eigen, 'Eerste kladtekst');
      }
      if (javaScriptEnabled && !(await raw(first).isVisible())) await source(first);
      await raw(first).fill('Eerste kladtekst gewijzigd');
      await saveButton(first).click();
      await saved(first);
      const newer = (await t.asDeelnemerA('GET', api)).body;
      assert.equal(newer.revisie, 2);
      await second.locator('button[name=herstel]').click();
      await second.waitForFunction(() =>
        document.querySelector('.huidige')?.textContent.includes('Eerste kladtekst gewijzigd'),
      );
      await compare(eigen, 'Eerste kladtekst gewijzigd');
      await second.locator('button[name=herstel]').click();
      await saved(second);
      const final = (await t.asDeelnemerA('GET', api)).body;
      assert.equal(final.tekst, eigen);
      assert.equal(final.revisie, 3);
      assert.equal((await t.asDeelnemerA('GET', lookup)).body.id, final.id);
      assert.equal(
        t.db
          .prepare('SELECT count(*) AS n FROM persoonlijke_concepten WHERE kladsleutel=?')
          .get(sleutel).n,
        1,
      );
      const reopened = await open(ctx, path);
      assert.equal(new URL(reopened.url()).pathname, cpath);
      assert.equal(await raw(reopened).inputValue(), eigen);
      await ctx.close();
    }

    // Recover text typed on revision zero before the first save, even when a
    // second writer changes the shared source while this editor is open.
    for (const state of ['concept', 'gepubliceerd']) {
      const created = await t.asBeheerderA('POST', '/v1/paginas', {
        project: 'a',
        soort: 'notitie',
        titel: 'Oorspronkelijke titel',
        tekst: 'Oude gedeelde tekst',
        status: state,
      });
      assert.equal(created.status, 201);
      const id = created.body.id;
      const api = `/v1/paginas/${id}`;
      const page = await open(manager, `/b/${id}/bewerken`);
      await source(page);
      assert.equal(await page.locator('[name=revisie]').inputValue(), '0');
      const basis = await page.locator('[name=gewijzigd]').inputValue();
      assert.equal(
        (await t.owner('PATCH', api, { gewijzigd: basis, tekst: 'Gewijzigde gedeelde tekst' }))
          .status,
        200,
      );
      const current = (await t.asBeheerderA('GET', api)).body;
      assert.notEqual(current.gewijzigd, basis);
      await raw(page).fill('Eigen tekst op oude basis');
      page.on('dialog', (dialog) => dialog.accept());
      // A repeated reload must not silently adopt the newer basis either.
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.reload();
        assert.match(await status(page).innerText(), /andere versie/);
        assert.equal(await raw(page).inputValue(), 'Eigen tekst op oude basis');
        assert.match(
          await page.locator('[data-bewaarconflict]').innerText(),
          /Gewijzigde gedeelde tekst/,
        );
        assert.equal(await page.locator('[name=gewijzigd]').inputValue(), basis);
        await page.waitForTimeout(1200);
        assert.equal((await t.asBeheerderA('GET', api)).body.tekst, current.tekst);
        assert.equal((await t.asBeheerderA('GET', `/v1/werkversies?bron=${id}`)).body.length, 0);
      }
      await page.locator('button[name=herstel]').click();
      await saved(page);
      const work = (
        await t.asBeheerderA(
          'GET',
          `/v1/werkversies/${await page.locator('[name=werk]').inputValue()}`,
        )
      ).body;
      assert.equal(work.tekst, 'Eigen tekst op oude basis');
      assert.equal(
        (await t.asBeheerderA('GET', api)).body.tekst,
        state === 'concept' ? work.tekst : current.tekst,
      );
      await page.close();
    }

    // Two independently opened revision-zero tabs have different provisional
    // IDs. A reload must find the original cache even after another tab saves.
    const seed = await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Twee tabbladen',
      tekst: 'Gedeelde tekst',
      status: 'concept',
    });
    assert.equal(seed.status, 201);
    const firstEdit = `/b/${seed.body.id}/bewerken`;
    const firstTab = await open(manager, firstEdit);
    const secondTab = await open(manager, firstEdit);
    await source(firstTab);
    await source(secondTab);
    assert.notEqual(
      await firstTab.locator('[name=werk]').inputValue(),
      await secondTab.locator('[name=werk]').inputValue(),
    );
    await raw(firstTab).fill('Eerste bewaarde tekst');
    await saved(firstTab);
    const firstApi = `/v1/werkversies/${await firstTab.locator('[name=werk]').inputValue()}`;
    await raw(secondTab).fill('Tweede eigen tekst');
    secondTab.on('dialog', (dialog) => dialog.accept());
    await secondTab.reload();
    assert.match(await status(secondTab).innerText(), /andere versie/);
    assert.equal(await raw(secondTab).inputValue(), 'Tweede eigen tekst');
    assert.match(
      await secondTab.locator('[data-bewaarconflict]').innerText(),
      /Eerste bewaarde tekst/,
    );
    await secondTab.waitForTimeout(1200);
    assert.equal((await t.asBeheerderA('GET', firstApi)).body.tekst, 'Eerste bewaarde tekst');
    await secondTab.locator('button[name=herstel]').click();
    await saved(secondTab);
    assert.equal((await t.asBeheerderA('GET', firstApi)).body.tekst, 'Tweede eigen tekst');
    await firstTab.close();
    await secondTab.close();

    const concurrent = await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Gelijktijdig',
      tekst: 'Gedeelde tekst',
      status: 'gepubliceerd',
    });
    assert.equal(concurrent.status, 201);
    const tabs = await Promise.all(
      [0, 1].map(() => open(manager, `/b/${concurrent.body.id}/bewerken`)),
    );
    await Promise.all(tabs.map(source));
    await Promise.all(tabs.map((page, i) => raw(page).fill(`Werk uit tab ${i}`)));
    await Promise.all(tabs.map((page) => saveButton(page).click()));
    await Promise.all(
      tabs.map((page) =>
        page.waitForFunction(() =>
          /Bewaard|andere versie/.test(document.querySelector('[data-bewaarstatus]').textContent),
        ),
      ),
    );
    const outcomes = await Promise.all(tabs.map((page) => status(page).innerText()));
    assert.equal(outcomes.filter((value) => value === 'Bewaard').length, 1);
    assert.equal(outcomes.filter((value) => value.includes('andere versie')).length, 1);
    const winner = outcomes.indexOf('Bewaard');
    const active = (await t.asBeheerderA('GET', `/v1/werkversies?bron=${concurrent.body.id}`)).body;
    assert.equal(active.length, 1);
    const activeApi = `/v1/werkversies/${active[0].id}`;
    assert.equal((await t.asBeheerderA('GET', activeApi)).body.tekst, `Werk uit tab ${winner}`);
    assert.equal(await raw(tabs[1 - winner]).inputValue(), `Werk uit tab ${1 - winner}`);
    await tabs[1 - winner].locator('button[name=herstel]').click();
    await saved(tabs[1 - winner]);
    assert.equal((await t.asBeheerderA('GET', activeApi)).body.tekst, `Werk uit tab ${1 - winner}`);
    await Promise.all(tabs.map((page) => page.close()));

    await verifieerGelijktijdigBewaren({ t, context, open, manager, publish, count, base });
    await verifieerBeheerconceptEnBeeldherstel({ t, context, open, manager, publish });
    await verifieerUploadBewaren({ t, context, open, publish });
    await verifieerTerugNaarBewaard({ t, context, open });
    await verifieerPublicatieTabkopie({ t, context, open, base, name, output });

    const edit = `/b/${noteId}/bewerken`,
      api = '/v1/paginas/' + noteId;
    const a = await open(participant, edit);
    const b = await open(manager, edit);
    const before = count();
    await source(a);
    await raw(a).fill('Eigen werkversie');
    await saved(a);
    await source(b);
    await raw(b).fill('Andere werkversie');
    await saved(b);
    assert.deepEqual(count(), before);
    assert.equal((await t.asDeelnemerA('GET', api)).body.tekst, 'Een gedeelde tekst.');
    const myKey = await a.locator('input[name=werk]').inputValue();
    const myApi = '/v1/werkversies/' + myKey;
    const tab = await open(participant, edit);
    await source(tab);
    await raw(a).fill('Nieuwere tekst in tab 1');
    await saved(a);
    await raw(tab).fill('Eigen tekst in tab 2');
    await tab.waitForFunction(() =>
      document.querySelector('[data-bewaarstatus]')?.textContent.includes('andere versie'),
    );
    assert.equal((await t.asDeelnemerA('GET', myApi)).body.tekst, 'Nieuwere tekst in tab 1');
    assert.match(await tab.locator('[data-bewaarconflict]').innerText(), /Nieuwere tekst in tab 1/);
    await tab.locator('button[name=herstel]').click();
    await saved(tab);
    assert.equal((await t.asDeelnemerA('GET', myApi)).body.tekst, 'Eigen tekst in tab 2');
    await publish(b);
    await tab.reload();
    assert.match(await status(tab).innerText(), /andere versie/);
    assert.match(await tab.locator('.huidige').first().innerText(), /Andere werkversie/);
    await tab.locator('button[name=herstel]').click();
    await saved(tab);
    await publish(tab);
    assert.equal((await t.asDeelnemerA('GET', api)).body.tekst, 'Eigen tekst in tab 2');
    await a.close();
    await b.close();
    await tab.close();

    const offline = await open(participant, edit);
    await source(offline);
    let mode = 'before';
    await offline.route('**/bewerken*', async (route) => {
      if (route.request().method() !== 'POST' || route.request().isNavigationRequest())
        return route.continue();
      if (mode === 'before') {
        mode = 'online';
        return route.abort();
      }
      if (mode === 'after') {
        mode = 'online';
        await route.fetch();
        return route.abort();
      }
      return route.continue();
    });
    await raw(offline).fill('Lokaal zonder netwerk');
    await offline.locator('[data-bewaar-opnieuw]').waitFor();
    assert.equal(await raw(offline).inputValue(), 'Lokaal zonder netwerk');
    await offline.locator('[data-bewaar-opnieuw]').click();
    await saved(offline);
    const offlineApi =
      '/v1/werkversies/' + (await offline.locator('input[name=werk]').inputValue());
    assert.equal((await t.asDeelnemerA('GET', offlineApi)).body.tekst, 'Lokaal zonder netwerk');
    mode = 'after';
    await raw(offline).fill('Commit zonder antwoord');
    await offline.locator('[data-bewaar-opnieuw]').waitFor();
    const committed = (await t.asDeelnemerA('GET', offlineApi)).body;
    assert.equal(committed.tekst, 'Commit zonder antwoord');
    await raw(offline).fill('Nieuwste invoer');
    offline.once('dialog', (dialog) => dialog.accept());
    await offline.reload();
    assert.equal(await raw(offline).inputValue(), 'Nieuwste invoer');
    await saved(offline);
    const latest = (await t.asDeelnemerA('GET', offlineApi)).body;
    assert.equal(latest.tekst, 'Nieuwste invoer');
    assert.equal(latest.revisie, committed.revisie + 1);
    if (!(await raw(offline).isVisible())) await source(offline);
    // A deliberately delayed confirmation must never acknowledge a newer edit.
    let release, started;
    const waiting = new Promise((resolve) => {
      started = resolve;
    });
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    let delayed = 0;
    await offline.unroute('**/bewerken*');
    await offline.route('**/bewerken*', async (route) => {
      if (route.request().method() !== 'POST' || route.request().isNavigationRequest())
        return route.continue();
      delayed++;
      if (delayed === 1) {
        const response = await route.fetch();
        started();
        await hold;
        return route.fulfill({ response });
      }
      return route.continue();
    });
    await raw(offline).fill('Eerste momentopname');
    await waiting;
    await raw(offline).fill('Tekst tijdens het verzoek');
    await raw(offline).evaluate((el) => el.setSelectionRange(3, 8));
    assert.equal(delayed, 1);
    release();
    await saved(offline);
    assert.equal(delayed, 2);
    assert.equal((await t.asDeelnemerA('GET', offlineApi)).body.tekst, 'Tekst tijdens het verzoek');
    assert.deepEqual(
      await raw(offline).evaluate((el) => [
        el === document.activeElement,
        el.selectionStart,
        el.selectionEnd,
      ]),
      [true, 3, 8],
    );
    await offline.unroute('**/bewerken*');
    // Reload with an unconfirmed edit in the same tab, then allow its save.
    await raw(offline).fill('Nog onbevestigd bij herladen');
    offline.once('dialog', (dialog) => dialog.accept());
    await offline.reload();
    assert.equal(await raw(offline).inputValue(), 'Nog onbevestigd bij herladen');
    await saved(offline);
    assert.equal(
      (await t.asDeelnemerA('GET', offlineApi)).body.tekst,
      'Nog onbevestigd bij herladen',
    );
    await source(offline);
    await raw(offline).evaluate((el) => {
      el.value = 'x'.repeat(100001);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await offline.locator('[data-bewaar-opnieuw]').waitFor();
    assert.equal((await raw(offline).inputValue()).length, 100001);
    assert.equal(
      (await t.asDeelnemerA('GET', offlineApi)).body.tekst,
      'Nog onbevestigd bij herladen',
    );
    await raw(offline).fill('Nog even lokaal');
    await offline.locator('form[action="/auth/uitloggen"] button:visible').first().click();
    await offline.waitForURL(base + '/');
    assert.equal(
      await offline.evaluate(
        () => Object.keys(sessionStorage).filter((k) => k.startsWith('camp-werk:')).length,
      ),
      0,
    );
    const revoked = await open(participant, edit);
    await source(revoked);
    assert.equal(
      (await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { toegewezen_aan: null })).status,
      200,
    );
    assert.equal(
      (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
      204,
    );
    await raw(revoked).fill('Na intrekken');
    await revoked.waitForFunction(() =>
      document.querySelector('[data-bewaarstatus]')?.textContent.includes('mislukt'),
    );
    assert.equal(
      await revoked.evaluate(
        () => Object.keys(sessionStorage).filter((k) => k.startsWith('camp-werk:')).length,
      ),
      0,
    );
    assert.equal((await t.asDeelnemerA('GET', offlineApi)).status, 404);
    await revoked.close();
    await offline.close();
    const plainCtx = await context('beheerderA', { javaScriptEnabled: false });
    const plain = await open(plainCtx, '/p/a/nieuw');
    await plain.locator('#pagina-titel').fill('Zonder script');
    await raw(plain).fill('Handmatig');
    await saveButton(plain).click();
    await plain.waitForURL(/werk=/);
    await plain.reload();
    assert.equal(await raw(plain).inputValue(), 'Handmatig');
    await publish(plain, 'publiceren');
    await plainCtx.close();
    assert.equal(
      (
        await t.owner('PUT', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`, {
          rol: 'deelnemer',
        })
      ).status,
      200,
    );

    for (const locale of ['nl', 'en-GB', 'de-CH', 'it']) {
      t.at(new Date(+t.now() + 60000).toISOString());
      const login = await t.login({
        sub: 'sub-beheer-a',
        email: t.people.beheerderA.email,
        email_verified: true,
        locale,
      });
      const participantLogin = await t.login({
        sub: 'sub-deel-a',
        email: t.people.deelnemerA.email,
        email_verified: true,
        locale,
      });
      for (const width of [1280, 320, 160]) {
        const ctx = await browser.newContext({
          viewport: { width, height: 900 },
          hasTouch: true,
          extraHTTPHeaders: { 'x-proef-session': login.session },
        });
        const page = await open(ctx, '/p/a/nieuw');
        assert.equal(await page.locator('html').getAttribute('lang'), locale.split('-')[0]);
        const projectLink = page.locator('.pagina-context a');
        assert.match(
          await projectLink.evaluate((el) => getComputedStyle(el).textDecorationLine),
          /underline/,
        );
        await tabTo(page, projectLink);
        assert.notEqual(
          await projectLink.evaluate((el) => getComputedStyle(el).outlineStyle),
          'none',
        );
        await page.keyboard.press('Enter');
        await page.waitForURL(base + '/p/a');
        await page.goto(base + '/p/a/nieuw');
        await gate(page, `${name}-${locale}-${width}-nieuwe-pagina`);
        await page.route('**/nieuw*', (route) => route.abort());
        await page.locator('#pagina-titel').fill('Bewaren');
        await saveButton(page).click();
        await page.locator('[data-bewaar-opnieuw]').waitFor();
        await gate(page, `${name}-${locale}-${width}-retry`, page.locator('[data-bewaar-opnieuw]'));
        await page.unroute('**/nieuw*');
        await page.locator('[data-bewaar-opnieuw]').click();
        await page.waitForFunction(() => document.querySelector('[name=revisie]').value === '1');
        const resumeKey = await page.locator('[name=werk]').inputValue();
        const longTitle = 'Een lange titel voor een persoonlijke versie';
        await page.locator('#pagina-titel').fill(longTitle);
        await raw(page).evaluate((el) => {
          el.value = 'Proef';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.locator('button[name=werkactie][value=concept]').click();
        await page.locator('button[name=delen][value=zonder]').waitFor();
        await gate(page, `${name}-${locale}-${width}-bevestigen`);
        await page.locator('button[name=delen][value=annuleren]').click();
        await page.locator('.pagina-formulier').waitFor();
        await page.goto(base + '/p/a');
        await verifieerRolLayout({
          t,
          page,
          resumeKey,
          longTitle,
          gate,
          base,
          label: `${name}-${locale}-${width}`,
          publiceerLabel: kopijVoor(locale.split('-')[0]).tekst('workPublish'),
        });
        await verifieerGeweigerdeSoortLayout({
          t,
          page,
          gate,
          base,
          label: `${name}-${locale}-${width}`,
        });
        const shared = (await t.asBeheerderA('GET', '/v1/paginas/' + conceptId)).body;
        let active = (await t.asBeheerderA('GET', '/v1/werkversies?bron=' + conceptId)).body[0];
        if (!active) {
          const copy = await t.asBeheerderA('POST', '/v1/werkversies', {
            id: randomUUID(),
            project: 'a',
            bron: conceptId,
            basis: shared.gewijzigd,
            revisie: 0,
            verzoek: randomUUID(),
            soort: shared.soort,
            titel: 'Mijn versie',
            tekst: 'Mijn tekst',
            klaar_als: '',
          });
          assert.equal(copy.status, 200);
          active = copy.body;
          assert.equal(
            (await t.owner('PATCH', '/v1/paginas/' + conceptId, { tekst: 'Nieuwe gedeelde basis' }))
              .status,
            200,
          );
        }
        await page.goto(base + `/b/${conceptId}/bewerken?werk=${active.id}`);
        await gate(
          page,
          `${name}-${locale}-${width}-conflict`,
          page.locator('button[name=herstel]'),
        );
        const managerDraft = await t.asBeheerderA('POST', '/v1/paginas', {
          project: 'a',
          soort: 'notitie',
          titel: 'Beheerdersconcept',
          tekst: 'Gedeelde tekst',
          status: 'concept',
        });
        assert.equal(managerDraft.status, 201);
        const partial = await t.asBeheerderA('POST', '/v1/werkversies', {
          id: randomUUID(),
          project: 'a',
          bron: managerDraft.body.id,
          basis: managerDraft.body.gewijzigd,
          revisie: 0,
          verzoek: randomUUID(),
          soort: 'notitie',
          titel: '',
          tekst: 'Onvolledige invoer',
          klaar_als: '',
        });
        assert.equal(partial.status, 200);
        await page.goto(base + `/b/${managerDraft.body.id}/bewerken?werk=${partial.body.id}`);
        const kopij = kopijVoor(locale.split('-')[0]);
        assert.equal(
          await page.locator('.pagina-publiek').innerText(),
          kopij.tekst('editorManagers'),
        );
        assert.equal(
          await page.locator('[data-bewaarpubliek]').innerText(),
          kopij.tekst('workManagerSave'),
        );
        assert.equal(await status(page).innerText(), kopij.tekst('workSavedPrivately'));
        assert.equal(await saveButton(page).innerText(), kopij.tekst('workSaveManagers'));
        await gate(page, `${name}-${locale}-${width}-beheerdersconcept`, saveButton(page));
        const dynamic = await t.asBeheerderA('POST', '/v1/paginas', {
          project: 'a',
          soort: 'notitie',
          titel: 'Lokale herstelproef',
          tekst: 'Gedeelde tekst',
          status: 'gepubliceerd',
        });
        assert.equal(dynamic.status, 201);
        const dynamicId = dynamic.body.id;
        await page.goto(base + `/b/${dynamicId}/bewerken`);
        assert.equal(
          (await t.owner('PATCH', `/v1/paginas/${dynamicId}`, { tekst: 'Andere gedeelde tekst' }))
            .status,
          200,
        );
        await raw(page).evaluate((el) => {
          el.value = 'Mijn lokale tekst';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        page.once('dialog', (dialog) => dialog.accept());
        await page.reload();
        const recovery = page.locator('[data-bewaarconflict] button[name=herstel]');
        await recovery.waitFor();
        await gate(page, `${name}-${locale}-${width}-conflict-lokaal`, recovery);
        await verifieerHerstelLayout({ t, page, recovery, dynamicId, gate, name, locale, width });
        await ctx.close();

        const privateCtx = await browser.newContext({
          viewport: { width, height: 900 },
          hasTouch: true,
          extraHTTPHeaders: { 'x-proef-session': participantLogin.session },
        });
        const privatePage = await open(privateCtx, '/p/a/nieuw');
        assert.equal(await privatePage.locator('html').getAttribute('lang'), locale.split('-')[0]);
        await verifieerKladLayout({ t, privatePage, gate, name, locale, width });
        await privateCtx.close();
      }
    }
    console.log(
      name +
        ': all writing routes, private revisions, two tabs, source conflict, lost responses, HTML and four-language layout checked',
    );
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
