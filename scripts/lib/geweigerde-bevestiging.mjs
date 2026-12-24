import assert from 'node:assert/strict';
import { PUBLIC_URL } from '../../src/testing.ts';
import { raw, saveButton, saved, source, status } from './pagina-bewaarproef.mjs';

const pending = 'Wijzigingen nog niet bewaard';
const conflict = 'Er is een andere versie. Vergelijk je tekst en kies bewust.';
const titel = (page) => page.locator('#pagina-titel');
const klaar = (page) => page.locator('#pagina-klaar-als');
const workId = (page) => page.locator('[name=werk]').inputValue();
const revision = async (page) => Number(await page.locator('[name=revisie]').inputValue());
const cache = (page) =>
  page.evaluate(() =>
    Object.keys(sessionStorage)
      .filter((key) => key.startsWith('camp-werk:'))
      .map((key) => JSON.parse(sessionStorage.getItem(key))),
  );
const cfg = (page) => page.locator('[data-bewaar]').evaluate((el) => JSON.parse(el.dataset.bewaar));

async function submit(page, button, code) {
  const response = page.waitForResponse(
    (r) => r.request().isNavigationRequest() && r.request().method() === 'POST',
  );
  // A 303 is only the first answer: the previous page may still say "Bewaard".
  await Promise.all([page.waitForNavigation(), button.click()]);
  assert.equal((await response).status(), code);
}

async function edit(page, data, js, personal) {
  if (js && !(await raw(page).isVisible())) await source(page);
  await titel(page).fill(data.titel);
  await raw(page).fill(data.tekst);
  if (!personal) await klaar(page).fill(data.klaar_als);
}

async function assertEditor(page, id, data, personal) {
  assert.equal(await workId(page), id);
  assert.equal(await titel(page).inputValue(), data.titel);
  assert.equal(await raw(page).inputValue(), data.tekst);
  if (!personal) assert.equal(await klaar(page).inputValue(), data.klaar_als);
}

function assertFields(data, expected, personal) {
  assert.equal(data.titel, expected.titel);
  assert.equal(data.tekst, expected.tekst);
  if (!personal) {
    assert.equal(data.klaar_als, expected.klaar_als);
    assert.equal(data.soort, 'plan');
  }
}

export async function verifieerGeweigerdeBevestiging({ t, context, open, name }) {
  const project = 'bevestigproef';
  const manager = t.asBeheerderA;
  assert.equal(
    (await t.owner('POST', '/v1/projecten', { slug: project, naam: 'Bevestigingsproef' })).status,
    201,
  );
  for (const [person, role] of [
    [t.people.beheerderA, 'beheerder'],
    [t.people.deelnemerA, 'deelnemer'],
  ]) {
    assert.equal(
      (await t.owner('PUT', `/v1/projecten/${project}/leden/${person.id}`, { rol: role })).status,
      200,
    );
  }
  const shared = () =>
    [
      'paginas',
      'pagina_versies',
      'gebeurtenissen',
      'inboxitems',
      'mails',
      'mail_gebeurtenissen',
    ].map((table) => t.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const correction = {
    titel: 'Gecorrigeerde titel',
    tekst: 'Nieuwere tekst B',
    klaar_als: 'Doel B',
  };
  const other = {
    titel: 'Titel tweede tab',
    tekst: 'Versie C uit tweede tab',
    klaar_als: 'Doel C',
  };
  async function run(kind, failure, js) {
    const personal = kind === 'persoonlijk';
    const role = personal ? 'deelnemerA' : 'beheerderA';
    const api = personal ? t.asDeelnemerA : manager;
    const root = `/v1/${personal ? 'persoonlijke-concepten' : 'werkversies'}`;
    const action = personal ? 'delen' : kind === 'concept' ? 'concept' : 'publiceren';
    const initial = {
      titel: failure === '422' ? '' : 'Geldige titel',
      tekst: 'Versie A',
      klaar_als: 'Doel A',
    };
    const sourcePage = kind === 'bron';
    const bron = sourcePage
      ? await manager('POST', '/v1/paginas', {
          project,
          soort: 'plan',
          titel: 'Gedeelde bron',
          tekst: 'Uitgangstekst',
          klaar_als: 'Uitgangsdoel',
          status: 'gepubliceerd',
        })
      : undefined;
    if (bron) assert.equal(bron.status, 201);
    const editPath = bron ? `/b/${bron.body.id}/bewerken` : `/p/${project}/nieuw`;
    const ctx = await context(role, { javaScriptEnabled: js });
    try {
      const page = await open(ctx, editPath);
      page.on('dialog', (dialog) => dialog.accept());
      if (!personal && !sourcePage) await page.locator('#pagina-soort').selectOption('plan');
      await edit(page, initial, js, personal);
      if (js) await saveButton(page).click();
      else await submit(page, saveButton(page), 303);
      await saved(page);
      const id = await workId(page);
      const read = async (work = id) => {
        const result = await api('GET', `${root}/${work}`);
        assert.equal(result.status, 200);
        assert.equal(result.body.id, work);
        return result.body;
      };
      assertFields(await read(), initial, personal);
      const confirmedBefore = shared();
      await submit(page, page.locator(`button[value=${action}]`), 200);
      const confirm = page.locator('button[name=delen][value=zonder]');
      await confirm.waitFor();
      const confirmForm = page.locator('form').filter({ has: confirm });
      if (!personal) {
        assert.equal(
          new URL(await confirmForm.getAttribute('action'), page.url()).searchParams.get('werk'),
          id,
        );
      }
      const submittedRevision = Number(
        await confirmForm.locator(personal ? '[name=gewijzigd]' : '[name=revisie]').inputValue(),
      );
      const requestId = await confirmForm.locator('[name=verzoek]').inputValue();
      assert.match(requestId, /^[0-9a-f-]{36}$/);
      const before = await read();
      assert.equal(before.revisie, submittedRevision);
      assert.deepEqual(shared(), confirmedBefore);
      if (failure === '409' || failure === 'gesloten') {
        const second = await open(ctx, personal ? `/c/${id}` : `${editPath}?werk=${id}`);
        await edit(second, other, js, personal);
        if (js) await saveButton(second).click();
        else await submit(second, saveButton(second), 303);
        await saved(second);
        assertFields(await read(), other, personal);
        if (failure === 'gesloten') {
          await submit(second, second.locator('button[value=publiceren]'), 200);
          await submit(second, second.locator('button[name=delen][value=zonder]'), 303);
          await second.waitForURL(/\/b\/[a-f0-9]{7}$/);
          assert.ok((await read()).gedeeld_id);
        }
        await second.close();
      } else if (failure === 'basis') {
        t.at(new Date(+t.now() + 60_000).toISOString());
        assert.equal((await manager('PATCH', `/v1/paginas/${bron.body.id}`, other)).status, 200);
      }
      const current = await read();
      const beforeCorrection = shared();
      const rejectedStatus = failure === '422' ? pending : conflict;
      await submit(page, confirm, failure === '422' ? 422 : 409);
      await page.locator('.pagina-formulier').waitFor();
      assert.equal((await cfg(page)).antwoordVerzoek, requestId);
      assert.equal(await revision(page), submittedRevision);
      await assertEditor(page, id, initial, personal);
      assert.equal(await status(page).innerText(), failure === '422' ? 'Bewaard' : conflict);
      if (failure !== '422')
        assert.match(
          await page
            .locator('.huidige')
            .allTextContents()
            .then((a) => a.join(' ')),
          /Versie C uit tweede tab/,
        );

      // In an actual tab, freeze the debounce before typing. Both reloads
      // must recover the latest text without a background POST or a commit.
      let backgroundPosts = 0;
      if (js) {
        await page.clock.install();
        await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 3000);
        page.on('request', (req) => {
          if (req.method() === 'POST' && !req.isNavigationRequest()) backgroundPosts++;
        });
      }
      await edit(page, correction, js, personal);
      if (js) {
        for (let i = 0; i < 2; i++) {
          assert.equal(await status(page).innerText(), rejectedStatus);
          const copies = await cache(page);
          assert.equal(copies.length, 1);
          assert.equal(copies[0].id, id);
          assert.equal(copies[0].antwoordVerzoek, requestId);
          assert.equal(copies[0].revisie, submittedRevision);
          assertFields(copies[0].data, correction, true);
          if (!personal) assert.equal(copies[0].data.klaar_als, correction.klaar_als);
          await page.reload();
          await assertEditor(page, id, correction, personal);
          assert.deepEqual(await read(), current);
          assert.deepEqual(shared(), beforeCorrection);
          assert.equal(backgroundPosts, 0);
        }
        await page.clock.resume();
      }
      await assertEditor(page, id, correction, personal);
      if (failure === '422') {
        if (js) await saveButton(page).click();
        else await submit(page, saveButton(page), 303);
      } else {
        await submit(page, page.locator('button[name=herstel]'), 303);
      }
      await saved(page);
      const repairedId = await workId(page);
      const repaired = await read(repairedId);
      assertFields(repaired, correction, personal);
      if (failure === 'gesloten') {
        assert.notEqual(repairedId, id);
        assert.equal(repaired.revisie, 1);
        assert.deepEqual(await read(), current);
      } else {
        assert.equal(repairedId, id);
        assert.equal(repaired.revisie, current.revisie + 1);
      }
      assert.deepEqual(shared(), beforeCorrection);
      for (let i = 0; i < 2; i++) {
        await page.reload();
        await saved(page);
        // WebKit can replay the older POST and then navigate to the fresh GET.
        await page.waitForFunction(() => {
          const form = document.querySelector('[data-bewaar]');
          return form && !JSON.parse(form.dataset.bewaar).antwoordVerzoek;
        });
        await assertEditor(page, repairedId, correction, personal);
        assert.equal(await revision(page), repaired.revisie);
        assert.deepEqual(await read(repairedId), repaired);
        assert.deepEqual(shared(), beforeCorrection);
        if (js) assert.deepEqual(await cache(page), []);
      }
      if (kind === 'nieuw' && failure === '422' && js) {
        // A fresh confirmation can itself fail on genuinely different input.
        // Its response must carry its own identity and display those fields.
        const fresh = { titel: '', tekst: 'Nieuwe ongeldige invoer', klaar_als: 'Nieuw doel' };
        await edit(page, fresh, js, personal);
        await submit(page, page.locator(`button[value=${action}]`), 200);
        const freshId = await confirmForm.locator('[name=verzoek]').inputValue();
        assert.notEqual(freshId, requestId);
        await submit(page, confirm, 422);
        assert.equal((await cfg(page)).antwoordVerzoek, freshId);
        assert.equal(await status(page).innerText(), 'Bewaard');
        await assertEditor(page, repairedId, fresh, personal);
        assertFields(await read(repairedId), fresh, personal);
        assert.deepEqual(shared(), beforeCorrection);
        await edit(page, correction, js, personal);
        await saveButton(page).click();
        await saved(page);
        assertFields(await read(repairedId), correction, personal);
        await page.reload();
        await saved(page);
        await assertEditor(page, repairedId, correction, personal);
      }
      // A new native confirmation is a new action even after the history
      // entry for the old failed confirmation has been acknowledged.
      await submit(page, page.locator(`button[value=${action}]`), 200);
      const nextId = await confirmForm.locator('[name=verzoek]').inputValue();
      assert.notEqual(nextId, requestId);
      assert.deepEqual(shared(), beforeCorrection);
      const request = page.waitForRequest((r) => r.isNavigationRequest() && r.method() === 'POST');
      await submit(page, confirm, 303);
      await page.waitForURL(/\/b\/[a-f0-9]{7}$/);
      const publishedId = new URL(page.url()).pathname.slice(3);
      if (bron) assert.equal(publishedId, bron.body.id);
      const published = await manager('GET', `/v1/paginas/${publishedId}`);
      assert.equal(published.status, 200);
      assertFields(published.body, correction, personal);
      assert.equal(published.body.status, kind === 'concept' ? 'concept' : 'gepubliceerd');
      assert.equal((await read(repairedId)).gedeeld_id, publishedId);
      const afterPublication = shared();
      const sent = await request;
      const url = new URL(sent.url());
      const replay = await t.app.request(url.pathname + url.search, {
        method: 'POST',
        headers: {
          cookie: t.cookies[role],
          origin: PUBLIC_URL,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: sent.postData(),
      });
      assert.equal(replay.status, 303);
      assert.equal(replay.headers.get('location'), `/b/${publishedId}`);
      assert.deepEqual(shared(), afterPublication);
      if (js) assert.deepEqual(await cache(page), []);
      console.log(
        `${name}: ${kind} ${failure} ${js ? 'script' : 'HTML'} herstel en expliciet delen`,
      );
    } finally {
      await ctx.close();
    }
  }
  for (const kind of ['nieuw', 'concept', 'bron']) {
    for (const js of [true, false]) {
      for (const failure of ['422', '409']) await run(kind, failure, js);
    }
  }
  for (const failure of ['422', '409']) await run('persoonlijk', failure, true);
  await run('bron', 'basis', true);
  for (const kind of ['nieuw', 'bron']) await run(kind, 'gesloten', true);
}
