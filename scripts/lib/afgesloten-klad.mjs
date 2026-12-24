import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { raw, saveButton, saved, source } from './pagina-bewaarproef.mjs';

export async function verifieerAfgeslotenKlad({ t, context, open, publish, count, base }) {
  for (const [role, action] of [
    ['beheerderA', 'publiceren'],
    ['beheerderA', 'concept'],
    ['deelnemerA', 'delen'],
  ]) {
    const personal = role === 'deelnemerA';
    const read = personal ? t.asDeelnemerA : t.asBeheerderA;
    const root = `/v1/${personal ? 'persoonlijke-concepten' : 'werkversies'}`;
    for (const variant of [
      'herladen',
      'handmatig',
      'autosave',
      'voorbeeld',
      'html',
      'verloren-herstel',
    ]) {
      const js = variant !== 'html';
      const ctx = await context(role, { javaScriptEnabled: js });
      const first = await open(ctx, '/p/a/nieuw');
      await first.locator('#pagina-titel').fill('Afgesloten klad ' + variant);
      if (js) await source(first);
      await raw(first).fill('Versie A');
      if (!js) await saveButton(first).click();
      await saved(first);
      const path = first.url().slice(base.length);
      const old = await first.locator('[name=werk]').inputValue();
      const second = await open(ctx, path);
      if (js) await source(second);
      second.on('dialog', (dialog) => dialog.accept());
      const receipt = await publish(first, action);
      const sharedApi = '/v1/paginas/' + receipt;
      const before = count();
      const closed = (await read('GET', `${root}/${old}`)).body;
      assert.equal(closed.gedeeld_id, receipt);
      const local = 'Afwijkende invoer B';
      await raw(second).fill(local);
      if (variant === 'herladen') await second.reload();
      if (variant === 'handmatig' || variant === 'html') await saveButton(second).click();
      if (variant === 'voorbeeld')
        await second.getByRole('button', { name: 'Voorbeeld', exact: true }).click();
      const recovery = second.locator('button[name=herstel]');
      await recovery.waitFor();
      assert.equal(await raw(second).inputValue(), local);
      assert.match((await second.locator('.huidige').allInnerTexts()).join(' '), /Versie A/);
      assert.equal((await t.asBeheerderA('GET', sharedApi)).body.tekst, 'Versie A');
      assert.deepEqual(count(), before);
      let committed;
      if (variant === 'verloren-herstel') {
        const target = new URL(
          await second.locator('form[data-bewaar]').getAttribute('action'),
          base,
        ).href;
        let settle;
        const lost = new Promise((resolve) => {
          settle = resolve;
        });
        await second.route(target, async (route) => {
          if (route.request().method() !== 'POST') return route.continue();
          const response = await route.fetch({ maxRedirects: 0 });
          assert.equal(response.status(), 303);
          committed = response.headers().location;
          await route.abort();
          settle();
        });
        await recovery.click();
        await lost;
        await second.unroute(target);
        await second.goto(base + path);
        assert.equal(await raw(second).inputValue(), local);
      }
      await Promise.all([second.waitForNavigation(), recovery.click()]);
      await saved(second);
      if (committed) assert.equal(second.url(), new URL(committed, base).href);
      const id = await second.locator('[name=werk]').inputValue();
      assert.notEqual(id, old);
      const copyApi = `${root}/${id}`;
      const copy = (await read('GET', copyApi)).body;
      assert.equal(copy.tekst, local);
      assert.equal(copy.revisie, 1);
      assert.equal(copy.gedeeld_id, null);
      assert.deepEqual((await read('GET', `${root}/${old}`)).body, closed);
      assert.deepEqual(count(), before);
      if (js)
        assert.equal(
          await second.evaluate(() =>
            JSON.stringify(sessionStorage).includes('Afwijkende invoer B'),
          ),
          false,
        );
      await second.reload();
      assert.equal(await raw(second).inputValue(), local);
      const project = await open(ctx, '/p/a');
      const href = personal ? `/c/${id}` : `/p/a/nieuw?werk=${id}`;
      const link = project.locator(`a.overzichtslink[href^="${href}"]`);
      if (!personal)
        assert.ok(new URL(await link.getAttribute('href'), base).searchParams.get('werkbewijs'));
      await link.click();
      assert.equal(await raw(project).inputValue(), local);
      const repeat = await read('POST', `${root}/${old}/delen`, {
        revisie: closed.revisie,
        ...(personal
          ? { bericht_aan: [] }
          : { status: action === 'concept' ? 'concept' : 'gepubliceerd' }),
      });
      assert.equal(repeat.body.id, receipt);
      assert.deepEqual(count(), before);
      const newReceipt = await publish(second, action);
      assert.notEqual(newReceipt, receipt);
      assert.equal((await t.asBeheerderA('GET', '/v1/paginas/' + newReceipt)).body.tekst, local);
      assert.equal((await t.asBeheerderA('GET', sharedApi)).body.tekst, 'Versie A');
      await ctx.close();
    }
  }
}

export async function verifieerKladRechten({ t, context, open, base }) {
  const ctx = await context('beheerderA');
  const id = randomUUID();
  const work = `/v1/werkversies/${id}`;
  const path = `/p/a/nieuw?werk=${id}`;
  assert.equal(
    (
      await t.asBeheerderA('POST', '/v1/werkversies', {
        id,
        project: 'a',
        soort: 'notitie',
        titel: 'Gesloten klad',
        tekst: 'Versie A',
        klaar_als: '',
        revisie: 0,
        verzoek: randomUUID(),
      })
    ).status,
    200,
  );
  const tabs = await Promise.all(['get', 'herstel', 'voorbeeld'].map(() => open(ctx, path)));
  assert.equal(
    (await t.asBeheerderA('POST', `${work}/delen`, { revisie: 1, status: 'concept' })).status,
    200,
  );
  for (const tab of tabs) {
    await source(tab);
    await raw(tab).fill('Geheime onbevestigde invoer');
    tab.on('dialog', (dialog) => dialog.accept());
    await tab.reload();
    assert.equal(await raw(tab).inputValue(), 'Geheime onbevestigde invoer');
  }
  assert.equal(
    (await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, { toegewezen_aan: null })).status,
    200,
  );
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.beheerderA.id}`)).status,
    204,
  );
  await tabs[0].reload();
  await Promise.all([tabs[1].waitForNavigation(), tabs[1].locator('button[name=herstel]').click()]);
  await Promise.all([
    tabs[2].waitForNavigation(),
    tabs[2].getByRole('button', { name: 'Voorbeeld', exact: true }).click(),
  ]);
  for (const tab of tabs) {
    assert.equal(await raw(tab).count(), 0);
    assert.equal(
      await tab.evaluate(() =>
        JSON.stringify(sessionStorage).includes('Geheime onbevestigde invoer'),
      ),
      false,
    );
  }
  assert.equal((await t.asBeheerderA('GET', work)).status, 404);
  assert.equal(
    (await t.owner('PUT', `/v1/projecten/a/leden/${t.people.beheerderA.id}`, { rol: 'beheerder' }))
      .status,
    200,
  );
  assert.equal(
    (
      await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, {
        toegewezen_aan: t.people.beheerderA.id,
      })
    ).status,
    200,
  );
  await ctx.close();
  const personal = await context('deelnemerA');
  const created = await t.asDeelnemerA('POST', '/v1/persoonlijke-concepten', {
    project: 'a',
    soort: 'idee',
    titel: 'Gesloten idee',
    tekst: 'Versie A',
  });
  const draft = `/v1/persoonlijke-concepten/${created.body.id}`;
  const page = await open(personal, `/c/${created.body.id}`);
  assert.equal(
    (await t.asDeelnemerA('POST', `${draft}/delen`, { revisie: 1, bericht_aan: [] })).status,
    200,
  );
  await source(page);
  await raw(page).fill('Onbevestigde invoer voor uitloggen');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await page.locator('button[name=herstel]').waitFor();
  assert.equal(
    await page.evaluate(() =>
      JSON.stringify(sessionStorage).includes('Onbevestigde invoer voor uitloggen'),
    ),
    true,
  );
  await page.locator('form[action="/auth/uitloggen"] button:visible').first().click();
  await page.waitForURL(base + '/');
  assert.equal(
    await page.evaluate(
      () => Object.keys(sessionStorage).filter((key) => key.startsWith('camp-werk:')).length,
    ),
    0,
  );
  await personal.close();
}

export async function verifieerVergelijkingsvelden({ t, context, open }) {
  for (const js of [true, false]) {
    for (const [role, field] of [
      ['beheerderA', 'klaar_als'],
      ['beheerderA', 'soort'],
      ['deelnemerA', 'soort'],
    ]) {
      const personal = role === 'deelnemerA';
      const read = personal ? t.asDeelnemerA : t.asBeheerderA;
      const ctx = await context(role, { javaScriptEnabled: js });
      const first = await open(ctx, '/p/a/nieuw');
      await first.locator('#pagina-titel').fill('Vergelijkingsvelden');
      if (!personal) {
        await first.locator('#pagina-soort').selectOption('plan');
        await first.locator('#pagina-klaar-als').fill('Oorspronkelijk doel');
      }
      if (js) await source(first);
      await raw(first).fill('Oorspronkelijke tekst');
      if (!js) await saveButton(first).click();
      await saved(first);
      const id = await first.locator('[name=werk]').inputValue();
      const api = `/v1/${personal ? 'persoonlijke-concepten' : 'werkversies'}/${id}`;
      const second = await ctx.newPage();
      await second.goto(first.url());
      if (js) await source(second);
      const before = (await read('GET', api)).body;
      const verander = async (delta) => {
        const current = (await read('GET', api)).body;
        const inhoud = {
          titel: current.titel,
          tekst: current.tekst,
          soort: current.soort,
          revisie: current.revisie,
          verzoek: randomUUID(),
          ...(!personal && { id, project: 'a', klaar_als: current.klaar_als }),
          ...delta,
        };
        const result = await read('POST', personal ? `${api}/bewaren` : '/v1/werkversies', inhoud);
        assert.equal(result.status, 200);
        return result.body;
      };
      const changed = await verander(
        field === 'soort'
          ? { soort: personal ? 'idee' : 'briefing' }
          : { klaar_als: 'Actueel doel' },
      );
      await raw(second).fill('Lokale tekst');
      await saveButton(second).click();
      const recovery = second.locator('button[name=herstel]');
      await recovery.waitFor();
      assert.match(
        (await second.locator('.huidige').allInnerTexts()).join(' '),
        field === 'soort' ? (personal ? /Idee/ : /Briefing/) : /Actueel doel/,
      );
      assert.equal(changed.revisie, before.revisie + 1);
      const latest = await verander({ titel: 'Volgende titel' });
      await Promise.all([second.waitForNavigation(), recovery.click()]);
      assert.match((await second.locator('.huidige').allInnerTexts()).join(' '), /Volgende titel/);
      assert.equal((await read('GET', api)).body.revisie, latest.revisie);
      await Promise.all([second.waitForNavigation(), recovery.click()]);
      await saved(second);
      const recovered = (await read('GET', api)).body;
      assert.equal(recovered.revisie, latest.revisie + 1);
      assert.equal(recovered.tekst, 'Lokale tekst');
      assert.equal(recovered[field], before[field]);
      await ctx.close();
    }
  }
}
