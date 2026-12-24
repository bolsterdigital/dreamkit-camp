import assert from 'node:assert/strict';
import { handmatig, raw, saveButton, saved, source, status } from './pagina-bewaarproef.mjs';

const werk = (page) => page.locator('[name=werk]').inputValue();
const klaar = (page) => page.locator('#pagina-klaar-als');
const titel = (page) => page.locator('#pagina-titel');
const preview = (page) => page.locator('button[value=voorbeeld]');
const pending = 'Wijzigingen nog niet bewaard';

async function plan(t, status, project = 'a') {
  const result = await t.asBeheerderA('POST', '/v1/paginas', {
    project,
    soort: 'plan',
    titel: 'Gedeelde basis',
    tekst: 'De gedeelde tekst',
    klaar_als: 'Gedeelde voorwaarde',
    status,
  });
  assert.equal(result.status, 201);
  return `/b/${result.body.id}/bewerken`;
}

async function verifieerEersteHerlaad({ t, context, base, project }) {
  const edit = await plan(t, 'gepubliceerd', project);
  for (const [role, path] of [
    ['beheerderA', `/p/${project}/nieuw`],
    ['beheerderA', `/p/${project}/nieuw?bijlagen=1&proef=2`],
    ['beheerderA', `${edit}?bijlagen=1`],
    ['deelnemerA', `/p/${project}/nieuw?bijlagen=1`],
  ]) {
    const ctx = await context(role);
    try {
      const page = await ctx.newPage();
      await page.clock.install();
      await page.goto(base + path);
      await source(page);
      // Freeze the debounce clock so that the first visit really has no save
      // request, even if the CI runner is slow between browser operations.
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5000);
      const id = await werk(page);
      const url = new URL(page.url());
      assert.equal(url.searchParams.get('werk'), id);
      for (const [name, value] of new URL(path, base).searchParams)
        assert.equal(url.searchParams.get(name), value);
      const read = role === 'beheerderA' ? t.asBeheerderA : t.asDeelnemerA;
      const api =
        role === 'beheerderA'
          ? `/v1/werkversies/${id}`
          : `/v1/persoonlijke-concepten/klad?project=${project}&sleutel=${id}`;
      let writes = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST') writes++;
      });
      const tekst = 'Nog niet bewaard\nTweede regel';
      const klaarAls = 'Eerste eis\nTweede eis';
      await page.evaluate(
        ({ tekst, klaarAls }) => {
          const form = document.querySelector('.pagina-formulier');
          for (const [name, value] of Object.entries({
            titel: 'Onbevestigde titel',
            tekst,
            klaar_als: klaarAls,
            soort: form.elements.klaar_als ? 'plan' : 'idee',
          })) {
            const field = form.elements.namedItem(name);
            if (!field) continue;
            field.value = value;
            field.dispatchEvent(new Event('input', { bubbles: true }));
          }
        },
        { tekst, klaarAls },
      );
      const cached = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((key) => key.startsWith('camp-werk:'));
        return JSON.parse(sessionStorage.getItem(key));
      });
      assert.equal(cached.id, id);
      assert.equal(cached.revisie, 0);
      assert.equal(cached.data.titel, 'Onbevestigde titel');
      assert.equal(cached.data.tekst, tekst);
      assert.equal(writes, 0);
      assert.equal((await read('GET', api)).status, 404);
      page.on('dialog', (dialog) => dialog.accept());
      await page.reload();
      assert.equal(await werk(page), id);
      assert.equal(page.url(), url.href);
      assert.equal(await titel(page).inputValue(), 'Onbevestigde titel');
      assert.equal(await raw(page).inputValue(), tekst);
      if (role === 'beheerderA') {
        assert.equal(cached.data.klaar_als, klaarAls);
        assert.equal(await klaar(page).inputValue(), klaarAls);
      }
      assert.equal(await page.locator('[name=revisie]').inputValue(), '0');
      assert.equal(writes, 0);
      await page.clock.resume();
      await saved(page);
      const result = await read('GET', api);
      assert.equal(result.status, 200);
      assert.equal(result.body.titel, 'Onbevestigde titel');
      assert.equal(result.body.tekst, tekst);
      assert.equal(result.body.revisie, 1);
      if (role === 'beheerderA') assert.equal(result.body.klaar_als, klaarAls);
      else assert.equal(await werk(page), result.body.id);
    } finally {
      await ctx.close();
    }
  }
}

async function verifieerMeerregeligVoorbeeld({ t, context, open, project }) {
  for (const javaScriptEnabled of [true, false]) {
    for (const [role, path] of [
      ['beheerderA', `/p/${project}/nieuw`],
      ['beheerderA', await plan(t, 'concept', project)],
      ['beheerderA', await plan(t, 'gepubliceerd', project)],
      ['deelnemerA', `/p/${project}/nieuw`],
    ]) {
      const ctx = await context(role, { javaScriptEnabled });
      try {
        const page = await open(ctx, path);
        const manager = role === 'beheerderA';
        if (manager && path.startsWith('/p/'))
          await page.locator('#pagina-soort').selectOption('plan');
        await titel(page).fill('Meerregelig voorbeeld');
        if (javaScriptEnabled) await source(page);
        const tekst = 'Eerste regel\nTweede regel\n\nDerde regel';
        const klaarAls = 'Eerste eis\nTweede eis';
        await raw(page).fill(tekst);
        if (manager) await klaar(page).fill(klaarAls);
        await handmatig(page, javaScriptEnabled);
        const id = await werk(page);
        const read = manager ? t.asBeheerderA : t.asDeelnemerA;
        const api = `${manager ? '/v1/werkversies' : '/v1/persoonlijke-concepten'}/${id}`;
        const before = await read('GET', api);
        assert.equal(before.status, 200);
        assert.equal(before.body.tekst, tekst);
        if (manager) assert.equal(before.body.klaar_als, klaarAls);

        async function showPreview(expected, body, doneWhen) {
          const [response] = await Promise.all([page.waitForNavigation(), preview(page).click()]);
          assert.equal(response.status(), 200);
          await page.locator('.voorbeeld').waitFor();
          assert.equal(await status(page).innerText(), expected);
          assert.equal(await werk(page), id);
          assert.equal(await raw(page).inputValue(), body);
          if (manager) assert.equal(await klaar(page).inputValue(), doneWhen);
          assert.equal(
            await page.locator('[name=revisie]').inputValue(),
            String(before.body.revisie),
          );
          assert.deepEqual(await read('GET', api), before);
        }
        await showPreview('Bewaard', tekst, klaarAls);
        if (javaScriptEnabled && !(await raw(page).isVisible())) await source(page);
        // A genuine change to either multiline Markdown field stays pending.
        await raw(page).fill(tekst + '\nGewijzigde tekst');
        await showPreview(pending, tekst + '\nGewijzigde tekst', klaarAls);
        if (manager) {
          if (javaScriptEnabled && !(await raw(page).isVisible())) await source(page);
          await raw(page).fill(tekst);
          await klaar(page).fill(klaarAls + '\nExtra eis');
          await showPreview(pending, tekst, klaarAls + '\nExtra eis');
        }
      } finally {
        await ctx.close();
      }
    }
  }
}

export async function verifieerHervatNaVoorbeeld({ t, context, open, nextOversized }) {
  const ctx = await context('beheerderA', { javaScriptEnabled: false });
  try {
    for (const path of ['/p/a/nieuw', await plan(t, 'concept'), await plan(t, 'gepubliceerd')]) {
      const page = await open(ctx, path);
      if (path.startsWith('/p/')) await page.locator('#pagina-soort').selectOption('plan');
      await titel(page).fill('Bewaard plan');
      const tekst = 'Bewaarde tekst\nTweede regel';
      const klaarAls = 'Bewaarde eis\nTweede eis';
      await raw(page).fill(tekst);
      await klaar(page).fill(klaarAls);
      await handmatig(page, false);
      const id = await werk(page);
      const editor = new URL(page.url());
      assert.equal(editor.pathname, path);
      assert.equal(editor.searchParams.get('werk'), id);
      const editorUrl = editor.pathname + editor.search;
      const api = `/v1/werkversies/${id}`;
      const before = await t.asBeheerderA('GET', api);
      assert.equal(before.status, 200);
      assert.equal(before.body.tekst, tekst);
      assert.equal(before.body.klaar_als, klaarAls);
      for (const action of [
        preview(page),
        saveButton(page),
        page.locator('button[value=publiceren]'),
      ]) {
        // Both actual Camp forms (preview and save/share) must retain the work
        // ID even if the body is too large to parse. The first preview itself
        // must not change any field or revision on the server.
        await preview(page).click();
        await page.locator('.voorbeeld').waitFor();
        assert.equal(await status(page).innerText(), 'Bewaard');
        assert.deepEqual(await t.asBeheerderA('GET', api), before);
        const large = 'é'.repeat(90000);
        await raw(page).fill(large);
        await klaar(page).fill(large);
        const refusal = nextOversized();
        await action.click();
        const response = await refusal;
        assert.equal(response.status, 422);
        assert.match(response.type, /^text\/html/);
        assert.ok(response.bytes > 1024 * 1024);
        const link = page.getByRole('link', { name: 'Editor opnieuw openen' });
        await link.waitFor();
        assert.equal(await link.getAttribute('href'), editorUrl);
        await Promise.all([page.waitForNavigation(), link.click()]);
        assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, editorUrl);
        assert.equal(await werk(page), id);
        assert.equal(await titel(page).inputValue(), before.body.titel);
        assert.equal(await raw(page).inputValue(), tekst);
        assert.equal(await klaar(page).inputValue(), klaarAls);
        assert.equal(
          await page.locator('[name=revisie]').inputValue(),
          String(before.body.revisie),
        );
        assert.equal(await status(page).innerText(), 'Bewaard');
        assert.deepEqual(await t.asBeheerderA('GET', api), before);
      }
      await page.close();
    }
    // At revision zero there is no record to look up yet. A refused native
    // form must carry the writer-bound hint through its authorized GET link.
    for (const path of ['/p/a/nieuw', await plan(t, 'gepubliceerd')]) {
      const page = await open(ctx, path);
      const id = await werk(page);
      const action = new URL(
        await page.locator('.pagina-formulier').getAttribute('action'),
        page.url(),
      );
      assert.equal(action.searchParams.get('werk'), id);
      assert.ok(action.searchParams.get('werkbewijs'));
      if (path.startsWith('/p/')) await page.locator('#pagina-soort').selectOption('plan');
      await titel(page).fill('Eerste formulier');
      await raw(page).fill('é'.repeat(90000));
      await klaar(page).fill('é'.repeat(90000));
      const refusal = nextOversized();
      await preview(page).click();
      assert.equal((await refusal).status, 422);
      const link = page.getByRole('link', { name: 'Editor opnieuw openen' });
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), action.pathname + action.search);
      await Promise.all([page.waitForNavigation(), link.click()]);
      assert.equal(await werk(page), id);
      assert.equal(await page.locator('[name=revisie]').inputValue(), '0');
      const api = `/v1/werkversies/${id}`;
      assert.equal((await t.asBeheerderA('GET', api)).status, 404);
      if (path.startsWith('/p/')) await page.locator('#pagina-soort').selectOption('plan');
      await titel(page).fill('Eerste formulier');
      await raw(page).fill('Gecorrigeerde tekst');
      await klaar(page).fill('Gecorrigeerde eis');
      await handmatig(page, false);
      const confirmed = await t.asBeheerderA('GET', api);
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.body.tekst, 'Gecorrigeerde tekst');
      assert.equal(confirmed.body.klaar_als, 'Gecorrigeerde eis');
      await page.close();
    }
  } finally {
    await ctx.close();
  }
}

export async function verifieerVoorbeeldHervatten({ t, context, open, base, name }) {
  // Keep the new work versions out of project a: the later overview proof
  // checks its existing rows and keyboard traversal with a fixed fixture.
  const project = 'voorbeeldproef';
  assert.equal(
    (await t.owner('POST', '/v1/projecten', { slug: project, naam: 'Voorbeeldproef' })).status,
    201,
  );
  for (const [person, role] of [
    [t.people.beheerderA, 'beheerder'],
    [t.people.deelnemerA, 'deelnemer'],
  ])
    assert.equal(
      (await t.owner('PUT', `/v1/projecten/${project}/leden/${person.id}`, { rol: role })).status,
      200,
    );
  await verifieerEersteHerlaad({ t, context, base, project });
  await verifieerMeerregeligVoorbeeld({ t, context, open, project });
  console.log(
    `${name}: initial tab recovery with query parameters and multiline preview status on all editor routes`,
  );
}
