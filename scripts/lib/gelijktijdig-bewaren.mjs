import {
  verifieerAfgeslotenKlad,
  verifieerVergelijkingsvelden,
  verifieerKladRechten,
} from './afgesloten-klad.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { handmatig, saveButton, raw, saved, source } from './pagina-bewaarproef.mjs';

export async function verifieerGelijktijdigBewaren({
  t,
  context,
  open,
  manager,
  publish,
  count,
  base,
}) {
  // A changed private revision and changed shared basis must both be
  // compared, including after reload and a rejected stale recovery.
  for (const javaScriptEnabled of [true, false]) {
    const ctx = await context('beheerderA', { javaScriptEnabled });
    const seed = await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Drie teksten',
      tekst: 'Start',
      status: 'gepubliceerd',
    });
    assert.equal(seed.status, 201);
    const api = `/v1/paginas/${seed.body.id}`;
    const edit = `/b/${seed.body.id}/bewerken`;
    const first = await open(manager, edit);
    await source(first);
    await raw(first).fill('Versie A');
    await saved(first);
    const id = await first.locator('[name=werk]').inputValue();
    const workApi = `/v1/werkversies/${id}`;
    const second = await open(ctx, edit);
    second.on('dialog', (dialog) => dialog.accept());
    if (javaScriptEnabled) await source(second);
    await raw(first).fill('Nieuwere privéversie B');
    await saved(first);
    assert.equal((await t.owner('PATCH', api, { tekst: 'Gedeelde wijziging D' })).status, 200);
    await raw(second).fill('Lokale invoer C');
    if (javaScriptEnabled) await second.reload();
    else await Promise.all([second.waitForNavigation(), saveButton(second).click()]);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal(await raw(second).inputValue(), 'Lokale invoer C');
      const comparison = await second.locator('.huidige').allInnerTexts();
      assert.ok(comparison.join(' ').includes('Nieuwere privéversie B'));
      assert.ok(comparison.join(' ').includes('Gedeelde wijziging D'));
      assert.equal((await t.asBeheerderA('GET', workApi)).body.tekst, 'Nieuwere privéversie B');
      if (javaScriptEnabled) await second.reload();
    }
    // A fresh revision and a fresh basis invalidate the displayed choice.
    const w = (await t.asBeheerderA('GET', workApi)).body;
    assert.equal(
      (
        await t.asBeheerderA('POST', '/v1/werkversies', {
          id,
          project: 'a',
          bron: seed.body.id,
          basis: w.basis,
          revisie: w.revisie,
          verzoek: randomUUID(),
          soort: 'notitie',
          titel: w.titel,
          tekst: 'Volgende privéversie B2',
          klaar_als: '',
        })
      ).status,
      200,
    );
    assert.equal(
      (await t.owner('PATCH', api, { tekst: 'Volgende gedeelde wijziging D2' })).status,
      200,
    );
    await Promise.all([second.waitForNavigation(), second.locator('button[name=herstel]').click()]);
    assert.equal(await raw(second).inputValue(), 'Lokale invoer C');
    const latest = (await second.locator('.huidige').allInnerTexts()).join(' ');
    assert.match(latest, /Volgende privéversie B2/);
    assert.match(latest, /Volgende gedeelde wijziging D2/);
    assert.equal((await t.asBeheerderA('GET', workApi)).body.tekst, 'Volgende privéversie B2');
    await Promise.all([second.waitForNavigation(), second.locator('button[name=herstel]').click()]);
    await saved(second);
    assert.equal((await t.asBeheerderA('GET', workApi)).body.tekst, 'Lokale invoer C');
    assert.equal((await t.asBeheerderA('GET', api)).body.tekst, 'Volgende gedeelde wijziging D2');
    await second.reload();
    assert.equal(await raw(second).inputValue(), 'Lokale invoer C');
    await first.close();
    await ctx.close();
  }

  // A publication by the same writer closes the work ID. The other tab's
  // local edits stay recoverable via either edit URL and a new work version.
  for (const variant of ['kaal', 'werk-id', 'autosave', 'zonder-script']) {
    const ctx = await context('beheerderA', { javaScriptEnabled: variant !== 'zonder-script' });
    const seed = await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Afgesloten werk',
      tekst: 'Start',
      status: 'gepubliceerd',
    });
    assert.equal(seed.status, 201);
    const api = `/v1/paginas/${seed.body.id}`;
    const edit = `/b/${seed.body.id}/bewerken`;
    const first = await open(manager, edit);
    await source(first);
    await raw(first).fill('Gepubliceerde tekst');
    await saved(first);
    const oldId = await first.locator('[name=werk]').inputValue();
    const oldApi = `/v1/werkversies/${oldId}`;
    const second = await open(ctx, edit + (variant === 'kaal' ? '' : `?werk=${oldId}`));
    second.on('dialog', (dialog) => dialog.accept());
    if (variant !== 'zonder-script') await source(second);
    await publish(first);
    const receipt = (await t.asBeheerderA('GET', oldApi)).body;
    assert.equal(receipt.gedeeld_id, seed.body.id);
    const afterPublication = count();
    await raw(second).fill('Nog eigen invoer na publicatie');
    if (variant === 'zonder-script' || variant === 'autosave') await saveButton(second).click();
    else await second.reload();
    await second.locator('button[name=herstel]').waitFor();
    assert.equal(await raw(second).inputValue(), 'Nog eigen invoer na publicatie');
    assert.match(
      (await second.locator('.huidige').allInnerTexts()).join(' '),
      /Gepubliceerde tekst/,
    );
    if (variant !== 'zonder-script') {
      await second.reload();
      await second.locator('button[name=herstel]').waitFor();
      assert.equal(await raw(second).inputValue(), 'Nog eigen invoer na publicatie');
    }
    assert.deepEqual(
      (await t.asBeheerderA('GET', `/v1/werkversies?bron=${seed.body.id}`)).body,
      [],
    );
    if (variant === 'werk-id') {
      const created = await t.asBeheerderA('POST', '/v1/werkversies', {
        id: randomUUID(),
        project: 'a',
        bron: seed.body.id,
        basis: receipt.huidig.gewijzigd,
        revisie: 0,
        verzoek: randomUUID(),
        soort: 'notitie',
        titel: receipt.titel,
        tekst: 'Nieuwe actieve versie',
        klaar_als: '',
      });
      assert.equal(created.status, 200);
      await Promise.all([
        second.waitForNavigation(),
        second.locator('button[name=herstel]').click(),
      ]);
      assert.equal(await raw(second).inputValue(), 'Nog eigen invoer na publicatie');
      assert.match(
        (await second.locator('.huidige').allInnerTexts()).join(' '),
        /Nieuwe actieve versie/,
      );
      assert.equal(
        (await t.asBeheerderA('GET', `/v1/werkversies/${created.body.id}`)).body.tekst,
        'Nieuwe actieve versie',
      );
    }
    await Promise.all([second.waitForNavigation(), second.locator('button[name=herstel]').click()]);
    await saved(second);
    const newId = await second.locator('[name=werk]').inputValue();
    assert.notEqual(newId, oldId);
    const newApi = `/v1/werkversies/${newId}`;
    assert.equal(
      (await t.asBeheerderA('GET', newApi)).body.tekst,
      'Nog eigen invoer na publicatie',
    );
    assert.deepEqual((await t.asBeheerderA('GET', oldApi)).body, receipt);
    assert.deepEqual(count(), afterPublication);
    assert.equal((await t.asBeheerderA('GET', api)).body.tekst, 'Gepubliceerde tekst');
    if (variant !== 'zonder-script') await source(second);
    await raw(second).fill('Hersteld en verder geschreven');
    await handmatig(second, variant !== 'zonder-script');
    assert.equal((await t.asBeheerderA('GET', newApi)).body.tekst, 'Hersteld en verder geschreven');
    await second.reload();
    assert.equal(await raw(second).inputValue(), 'Hersteld en verder geschreven');
    await second.goto(base + edit);
    assert.equal(await raw(second).inputValue(), 'Hersteld en verder geschreven');
    assert.deepEqual(count(), afterPublication);
    await first.close();
    await ctx.close();
  }

  // A closed work ID is still subject to current source access. The browser
  // must clear its source-keyed cache on revocation and on logout.
  const ctx = await context('deelnemerA');
  const seed = await t.asDeelnemerA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Intrekken na publicatie',
    tekst: 'Start',
    status: 'gepubliceerd',
  });
  assert.equal(seed.status, 201);
  const edit = `/b/${seed.body.id}/bewerken`;
  const first = await open(ctx, edit);
  await source(first);
  await raw(first).fill('Gepubliceerd door deelnemer');
  await saved(first);
  const id = await first.locator('[name=werk]').inputValue();
  const tabs = await Promise.all([
    open(ctx, edit),
    open(ctx, `${edit}?werk=${id}`),
    open(ctx, edit),
  ]);
  for (const tab of tabs) {
    tab.on('dialog', (dialog) => dialog.accept());
    await source(tab);
  }
  await publish(first);
  for (const tab of tabs) {
    await raw(tab).fill('Lokale invoer na publicatie');
    await tab.reload();
    await tab.locator('button[name=herstel]').waitFor();
    assert.equal(await raw(tab).inputValue(), 'Lokale invoer na publicatie');
  }
  const storageSize = (tab) =>
    tab.evaluate(
      () => Object.keys(sessionStorage).filter((key) => key.startsWith('camp-werk:')).length,
    );
  assert.equal(await storageSize(tabs[0]), 1);
  assert.equal(await storageSize(tabs[1]), 1);
  assert.equal(
    (await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { toegewezen_aan: null })).status,
    200,
  );
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
    204,
  );
  // Denial clears the source cache via recovery, a bare edit URL and preview.
  await Promise.all([tabs[0].waitForNavigation(), tabs[0].locator('button[name=herstel]').click()]);
  await tabs[1].goto(base + edit);
  await Promise.all([
    tabs[2].waitForNavigation(),
    tabs[2].locator('button[value=voorbeeld]').click(),
  ]);
  for (const tab of tabs) {
    assert.equal(await raw(tab).count(), 0);
    assert.equal(await storageSize(tab), 0);
  }
  assert.equal((await t.asDeelnemerA('GET', `/v1/werkversies/${id}`)).status, 404);
  assert.equal(
    (await t.owner('PUT', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`, { rol: 'deelnemer' }))
      .status,
    200,
  );
  await ctx.close();

  const logoutCtx = await context('beheerderA');
  const logout = await open(logoutCtx, edit);
  await source(logout);
  await raw(logout).fill('Bewaard vóór publicatie');
  await saved(logout);
  const logoutWork = await logout.locator('[name=werk]').inputValue();
  const logoutRevision = Number(await logout.locator('[name=revisie]').inputValue());
  assert.equal(
    (
      await t.asBeheerderA('POST', `/v1/werkversies/${logoutWork}/delen`, {
        revisie: logoutRevision,
        status: 'gepubliceerd',
      })
    ).status,
    200,
  );
  await raw(logout).fill('Onbevestigde invoer voor uitloggen');
  logout.on('dialog', (dialog) => dialog.accept());
  await logout.reload();
  await logout.locator('button[name=herstel]').waitFor();
  assert.equal(await storageSize(logout), 1);
  await logout.locator('form[action="/auth/uitloggen"] button:visible').first().click();
  await logout.waitForURL(base + '/');
  assert.equal(await storageSize(logout), 0);
  await logoutCtx.close();
  await verifieerAfgeslotenKlad({ t, context, open, publish, count, base });
  await verifieerVergelijkingsvelden({ t, context, open });
  await verifieerKladRechten({ t, context, open, base });
}

export async function verifieerHerstelLayout({
  t,
  page,
  recovery,
  dynamicId,
  gate,
  name,
  locale,
  width,
}) {
  await Promise.all([page.waitForNavigation(), recovery.click()]);
  const dynamicWorkId = await page.locator('[name=werk]').inputValue();
  const dynamicWorkApi = `/v1/werkversies/${dynamicWorkId}`;
  const dynamicWork = (await t.asBeheerderA('GET', dynamicWorkApi)).body;
  const changed = await t.asBeheerderA('POST', '/v1/werkversies', {
    id: dynamicWorkId,
    project: 'a',
    bron: dynamicId,
    basis: dynamicWork.basis,
    revisie: dynamicWork.revisie,
    verzoek: randomUUID(),
    soort: 'notitie',
    titel: dynamicWork.titel,
    tekst: 'Private B',
    klaar_als: '',
  });
  assert.equal(changed.status, 200);
  assert.equal(
    (await t.owner('PATCH', `/v1/paginas/${dynamicId}`, { tekst: 'Shared D' })).status,
    200,
  );
  await raw(page).evaluate((el) => {
    el.value = 'Local C';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  assert.equal(await raw(page).inputValue(), 'Local C');
  const three = (await page.locator('.huidige').allInnerTexts()).join(' ');
  assert.match(three, /Private B/);
  assert.match(three, /Shared D/);
  const recoverThree = page.locator('button[name=herstel]');
  await gate(page, `${name}-${locale}-${width}-drie-versies`, recoverThree);
  await Promise.all([page.waitForNavigation(), recoverThree.click()]);
  const recovered = (await t.asBeheerderA('GET', dynamicWorkApi)).body;
  assert.equal(recovered.tekst, 'Local C');
  assert.equal(
    (
      await t.asBeheerderA('POST', `${dynamicWorkApi}/delen`, {
        revisie: recovered.revisie,
        status: 'gepubliceerd',
      })
    ).status,
    200,
  );
  await raw(page).evaluate((el) => {
    el.value = 'Local after publication';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  assert.equal(await raw(page).inputValue(), 'Local after publication');
  const recoverClosed = page.locator('button[name=herstel]');
  await gate(page, `${name}-${locale}-${width}-afgesloten-werk`, recoverClosed);
  const base = new URL(page.url()).origin;
  const geslotenId = randomUUID();
  const gesloten = await t.asBeheerderA('POST', '/v1/werkversies', {
    id: geslotenId,
    project: 'a',
    soort: 'plan',
    titel: 'Gesloten plan',
    tekst: 'Versie A',
    klaar_als: 'Doel A',
    revisie: 0,
    verzoek: randomUUID(),
  });
  assert.equal(gesloten.status, 200);
  await page.goto(base + `/p/a/nieuw?werk=${geslotenId}`);
  assert.equal(
    (
      await t.asBeheerderA('POST', `/v1/werkversies/${geslotenId}/delen`, {
        revisie: 1,
        status: 'concept',
      })
    ).status,
    200,
  );
  await page.locator('#pagina-titel').fill('Mijn privétekst');
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  assert.equal(await page.locator('#pagina-titel').inputValue(), 'Mijn privétekst');
  await gate(
    page,
    `${name}-${locale}-${width}-afgesloten-nieuw`,
    page.locator('button[name=herstel]'),
  );
}

export async function verifieerKladLayout({ t, privatePage, gate, name, locale, width }) {
  const sleutel = await privatePage.locator('[name=werk]').inputValue();
  const savedKlad = await t.asDeelnemerA('POST', '/v1/persoonlijke-concepten/klad', {
    project: 'a',
    sleutel,
    soort: 'notitie',
    titel: 'Eerste klad',
    tekst: 'Eerste tekst',
  });
  assert.equal(savedKlad.status, 201);
  await privatePage.locator('#pagina-titel').fill('Tweede klad');
  await privatePage.locator('[data-field=text]').first().fill('Tweede tekst');
  await saveButton(privatePage).click();
  const privateRecovery = privatePage.locator('[data-bewaarconflict] button[name=herstel]');
  await privateRecovery.waitFor();
  assert.match(
    await privatePage.locator('[data-field=text]').first().innerText(),
    /^Tweede tekst\u200b?$/,
  );
  assert.equal(await raw(privatePage).inputValue(), 'Tweede tekst');
  await gate(privatePage, `${name}-${locale}-${width}-kladconflict-lokaal`, privateRecovery);
  const updatedKlad = await t.asDeelnemerA(
    'POST',
    `/v1/persoonlijke-concepten/${savedKlad.body.id}/bewaren`,
    {
      revisie: 1,
      verzoek: randomUUID(),
      soort: 'notitie',
      titel: 'Actuele klad',
      tekst: 'Actuele tekst',
    },
  );
  assert.equal(updatedKlad.status, 200);
  await privateRecovery.click();
  const serverRecovery = privatePage.locator('.knoppen button[name=herstel]');
  await serverRecovery.waitFor();
  assert.match(
    await privatePage.locator('[data-field=text]').first().innerText(),
    /^Tweede tekst\u200b?$/,
  );
  assert.equal(await raw(privatePage).inputValue(), 'Tweede tekst');
  await gate(privatePage, `${name}-${locale}-${width}-kladconflict`, serverRecovery);
  await Promise.all([privatePage.waitForNavigation(), serverRecovery.click()]);
  const id = await privatePage.locator('[name=werk]').inputValue();
  const privateApi = `/v1/persoonlijke-concepten/${id}`;
  const confirmed = (await t.asDeelnemerA('GET', privateApi)).body;
  assert.equal(
    (
      await t.asDeelnemerA('POST', `${privateApi}/delen`, {
        revisie: confirmed.revisie,
        bericht_aan: [],
      })
    ).status,
    200,
  );
  await privatePage.locator('#pagina-titel').fill('Mijn privétekst');
  privatePage.once('dialog', (dialog) => dialog.accept());
  await privatePage.reload();
  assert.equal(await privatePage.locator('#pagina-titel').inputValue(), 'Mijn privétekst');
  await gate(
    privatePage,
    `${name}-${locale}-${width}-afgesloten-klad`,
    privatePage.locator('button[name=herstel]'),
  );
}
