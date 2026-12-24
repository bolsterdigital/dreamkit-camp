import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { raw, saveButton, saved, source, status } from './pagina-bewaarproef.mjs';

const werk = (page) => page.locator('[name=werk]').inputValue();
const titel = (page) => page.locator('#pagina-titel');
const klaar = (page) => page.locator('#pagina-klaar-als');

export async function verifieerGedeeldeWerklink({ t, context, open, name }) {
  const project = 'werklinkproef';
  assert.equal(
    (await t.owner('POST', '/v1/projecten', { slug: project, naam: 'Werklinkproef' })).status,
    201,
  );
  for (const [person, role] of [
    [t.people.beheerderA, 'beheerder'],
    [t.people.deelnemerA, 'deelnemer'],
    [t.people.deelnemerB, 'beheerder'],
  ])
    assert.equal(
      (await t.owner('PUT', `/v1/projecten/${project}/leden/${person.id}`, { rol: role })).status,
      200,
    );
  const read = {
    deelnemerA: t.asDeelnemerA,
    beheerderA: t.asBeheerderA,
    deelnemerB: t.asDeelnemerB,
  };

  async function vul(page, schrijver, js) {
    await titel(page).fill(`Titel ${schrijver}`);
    if (js && !(await raw(page).isVisible())) await source(page);
    await raw(page).fill(`Privétekst ${schrijver}`);
    if (await klaar(page).isVisible()) await klaar(page).fill(`Klaar als ${schrijver}`);
  }
  async function bewaar(page, mode) {
    if (mode === 'HTML') {
      const nav = page.waitForNavigation();
      await saveButton(page).click();
      await nav;
    } else if (mode === 'handmatig') {
      await saveButton(page).click();
    }
    await saved(page);
  }
  async function eigenVersie(role, id, schrijver) {
    const result = await read[role]('GET', `/v1/werkversies/${id}`);
    assert.equal(result.status, 200);
    assert.equal(result.body.titel, `Titel ${schrijver}`);
    assert.equal(result.body.tekst, `Privétekst ${schrijver}`);
    return result.body;
  }
  async function voorbeeld(page, path, hervatKlok = false) {
    const previewPath = path.replace(/\/(nieuw|bewerken)$/, '/voorbeeld');
    const response = page.waitForResponse(
      (r) =>
        r.request().isNavigationRequest() &&
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === previewPath,
    );
    await page.locator('button[value=voorbeeld]').click({ noWaitAfter: true });
    if (hervatKlok) await page.clock.resume();
    assert.equal((await response).status(), 200);
    await page.waitForURL((url) => url.pathname === previewPath);
    await page.locator('.voorbeeld').waitFor();
  }

  for (const [firstRole, secondRole, kind] of [
    ['deelnemerA', 'beheerderA', 'bron'],
    ['beheerderA', 'deelnemerB', 'bron'],
    ['beheerderA', 'deelnemerB', 'nieuw'],
  ]) {
    for (const mode of ['handmatig', 'auto', 'HTML']) {
      for (const timing of ['bewaard', 'voor-eerste-save']) {
        console.log(`${name}: ${firstRole}/${secondRole} ${kind} ${mode} ${timing}`);
        const firstContext = await context(firstRole);
        const secondContext = await context(secondRole, { javaScriptEnabled: mode !== 'HTML' });
        try {
          const bron =
            kind === 'bron'
              ? await read[firstRole]('POST', '/v1/paginas', {
                  project,
                  soort: 'notitie',
                  titel: 'Gedeelde titel',
                  tekst: 'Gedeelde bron',
                  status: 'gepubliceerd',
                })
              : undefined;
          if (bron) assert.equal(bron.status, 201);
          const gedeeld = bron
            ? await read[secondRole]('GET', `/v1/paginas/${bron.body.id}`)
            : undefined;
          const path = bron ? `/b/${bron.body.id}/bewerken` : `/p/${project}/nieuw`;
          const first = await open(firstContext, path + '?proef=behouden');
          const firstId = await werk(first);
          if (timing === 'bewaard') {
            if (!bron) await first.locator('#pagina-soort').selectOption('plan');
            await vul(first, 'A', true);
            await bewaar(first, 'handmatig');
          }
          const copied = new URL(first.url());
          assert.equal(copied.searchParams.get('werk'), firstId);
          if (timing === 'voor-eerste-save') {
            assert.equal(copied.searchParams.get('proef'), 'behouden');
            assert.equal((await read[firstRole]('GET', `/v1/werkversies/${firstId}`)).status, 404);
            assert.ok(copied.searchParams.get('werkbewijs'));
          }
          const second = await open(secondContext, copied.pathname + copied.search);
          second.on('dialog', (dialog) => dialog.accept());
          const secondId = await werk(second);
          assert.notEqual(secondId, firstId, `${kind} ${mode} ${timing}`);
          assert.equal(await raw(second).inputValue(), bron ? 'Gedeelde bron' : '');
          assert.equal(await second.locator('[name=revisie]').inputValue(), '0');
          if (mode !== 'HTML') {
            assert.equal(new URL(second.url()).searchParams.get('werk'), secondId);
            if (timing === 'voor-eerste-save')
              assert.equal(new URL(second.url()).searchParams.get('proef'), 'behouden');
            // Reload the freshly authorized provisional URL before any save.
            await second.reload();
            assert.equal(await werk(second), secondId);
          }
          if (timing === 'voor-eerste-save') {
            // A copied native form cannot claim another writer's provisional
            // ID even before the original writer has committed its first save.
            const forged = await t.app.request(copied.pathname + copied.search, {
              method: 'POST',
              headers: {
                cookie: t.cookies[secondRole],
                origin: 'https://camp.dreamkit.eu',
                'content-type': 'application/x-www-form-urlencoded',
              },
              body: new URLSearchParams({
                werk: firstId,
                revisie: '0',
                verzoek: randomUUID(),
                titel: 'Vreemd formulier',
                tekst: 'Vreemde tekst',
                soort: 'notitie',
                gewijzigd: (await first.locator('[name=gewijzigd]').count())
                  ? await first.locator('[name=gewijzigd]').inputValue()
                  : '',
              }),
            });
            assert.equal(forged.status, 404);
            assert.equal((await read[secondRole]('GET', `/v1/werkversies/${firstId}`)).status, 404);
          }
          // An ordinary unknown ID yields the same initial editor and a fresh
          // ID. Neither hint can open another writer's work.
          const unknownId = randomUUID();
          const unknown = await open(secondContext, path + '?werk=' + unknownId);
          assert.notEqual(await werk(unknown), unknownId);
          assert.equal(await raw(unknown).inputValue(), await raw(second).inputValue());
          assert.equal(await status(unknown).innerText(), await status(second).innerText());
          await unknown.close();
          // Preview the unconfirmed text through the real native form. Pause
          // the debounce clock so even slow CI cannot save before preview.
          if (mode !== 'HTML') {
            await second.clock.install();
            await second.clock.pauseAt((await second.evaluate(() => Date.now())) + 5000);
          }
          if (!bron) await second.locator('#pagina-soort').selectOption('plan');
          await vul(second, 'B', mode !== 'HTML');
          await voorbeeld(second, path, mode !== 'HTML');
          assert.equal(await werk(second), secondId);
          assert.equal(await raw(second).inputValue(), 'Privétekst B');
          assert.equal(await second.locator('[name=revisie]').inputValue(), '0');
          assert.equal((await read[secondRole]('GET', `/v1/werkversies/${secondId}`)).status, 404);
          // Preview has supplied unconfirmed input on a fresh page. For
          // autosave trigger a real edit, for the other modes click Bewaren.
          if (mode === 'auto') {
            if (!(await raw(second).isVisible())) await source(second);
            await raw(second).fill('Privétekst B (tussenversie)');
            await raw(second).fill('Privétekst B');
          }
          await bewaar(second, mode);
          assert.equal(await werk(second), secondId);
          assert.equal(new URL(second.url()).searchParams.get('werk'), secondId);
          const b = await eigenVersie(secondRole, secondId, 'B');
          if (!bron) assert.equal(b.klaar_als, 'Klaar als B');

          if (timing === 'voor-eerste-save') {
            // The second writer has saved first. The original editor was
            // already open with its own provisional ID and can still save.
            if (!bron) await first.locator('#pagina-soort').selectOption('plan');
            await vul(first, 'A', true);
            await bewaar(first, 'handmatig');
          }
          const a = await eigenVersie(firstRole, firstId, 'A');
          for (const [role, foreignId] of [
            [firstRole, secondId],
            [secondRole, firstId],
          ]) {
            const foreign = await read[role]('GET', `/v1/werkversies/${foreignId}`);
            const missing = await read[role]('GET', `/v1/werkversies/${unknownId}`);
            assert.equal(foreign.status, 404);
            assert.equal(missing.status, 404);
            assert.equal(foreign.body.error.replace(foreignId, unknownId), missing.body.error);
          }
          await second.reload();
          await saved(second);
          assert.equal(await raw(second).inputValue(), 'Privétekst B');
          assert.equal(await werk(second), secondId);
          assert.equal(await second.locator('[name=revisie]').inputValue(), String(b.revisie));
          // Use a freshly opened confirmed editor for the native preview.
          // WebKit can replay a previous POST during reload and then navigate
          // again when Camp restores the canonical GET.
          const previewPage = await open(secondContext, path + '?werk=' + secondId);
          await voorbeeld(previewPage, path);
          assert.equal(await status(previewPage).innerText(), 'Bewaard');
          assert.equal(await raw(previewPage).inputValue(), 'Privétekst B');
          await previewPage.close();
          assert.deepEqual((await read[secondRole]('GET', `/v1/werkversies/${secondId}`)).body, b);
          assert.deepEqual((await read[firstRole]('GET', `/v1/werkversies/${firstId}`)).body, a);

          if (bron) {
            for (const route of [path, copied.pathname + copied.search]) {
              const resumed = await open(secondContext, route);
              assert.equal(await werk(resumed), secondId);
              assert.equal(await raw(resumed).inputValue(), 'Privétekst B');
              await resumed.close();
            }
            assert.deepEqual(
              (await read[secondRole]('GET', `/v1/paginas/${bron.body.id}`)).body,
              gedeeld.body,
            );
          } else {
            const fresh = await open(secondContext, path);
            assert.notEqual(await werk(fresh), secondId);
            assert.equal(await raw(fresh).inputValue(), '');
            await fresh.close();
            const resumed = await open(secondContext, path + '?werk=' + secondId);
            assert.equal(await raw(resumed).inputValue(), 'Privétekst B');
            await resumed.close();
          }
        } finally {
          await firstContext.close();
          await secondContext.close();
        }
      }
    }
  }

  // The same authorized writer can share a provisional URL with another tab.
  // Concurrent first saves still require comparing the accepted revision.
  const ctx = await context('beheerderA');
  try {
    const first = await open(ctx, `/p/${project}/nieuw`);
    const url = new URL(first.url());
    const id = await werk(first);
    const second = await open(ctx, url.pathname + url.search);
    assert.equal(await werk(second), id);
    await vul(first, 'A', true);
    await bewaar(first, 'handmatig');
    await vul(second, 'B', true);
    await saveButton(second).click();
    await second.locator('button[name=herstel]').waitFor();
    assert.equal(await raw(second).inputValue(), 'Privétekst B');
    assert.match(await second.locator('.huidige').innerText(), /Privétekst A/);
    await eigenVersie('beheerderA', id, 'A');
    await second.locator('button[name=herstel]').click();
    await saved(second);
    await eigenVersie('beheerderA', id, 'B');
  } finally {
    await ctx.close();
  }
  console.log(
    `${name}: copied editor URLs, own IDs before and after the first save, preview, reload, HTML and concurrent same-writer tabs checked`,
  );
}
