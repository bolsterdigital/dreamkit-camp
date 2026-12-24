import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PUBLIC_URL } from '../../src/testing.ts';
import { saveButton, raw, saved, source, status } from './pagina-bewaarproef.mjs';

const root = '/v1/werkversies';
const image = (id) => `\`\`\`samen:afbeelding\nbijlage: ${id}\nbeschrijving: proef\n\`\`\``;

export async function verifieerBeheerconceptEnBeeldherstel({ t, context, open, manager, publish }) {
  const b = t.asBeheerderA;
  const lid = `/v1/projecten/a/leden/${t.people.deelnemerB.id}`;
  assert.equal((await t.owner('PUT', lid, { rol: 'beheerder' })).status, 200);
  const prep = async (status, read = b) => {
    const res = await read('POST', '/v1/paginas', {
      project: 'a',
      soort: 'plan',
      titel: 'Schrijfproef',
      tekst: 'Vooraf',
      status,
    });
    assert.equal(res.status, 201);
    return res.body;
  };
  try {
    for (const mode of ['handmatig', 'zonder-script', 'automatisch']) {
      const javaScriptEnabled = mode !== 'zonder-script';
      const bron = await prep('concept');
      const api = `/v1/paginas/${bron.id}`;
      const edit = `/b/${bron.id}/bewerken`;
      const ctx = await context('beheerderA', { javaScriptEnabled });
      const p = await open(ctx, edit);
      async function publiek() {
        assert.equal(await p.locator('.pagina-publiek').innerText(), 'Alleen beheerders');
        assert.match(
          await p.locator('[data-bewaarpubliek]').innerText(),
          /Geldige wijzigingen worden bewaard voor alle beheerders/,
        );
        assert.ok(await p.locator('[data-bewaarpubliek]').isVisible());
        assert.equal(await saveButton(p).innerText(), 'Opslaan voor beheerders');
      }
      await publiek();
      if (javaScriptEnabled) await source(p);
      await p.locator('#pagina-titel').fill('');
      await raw(p).fill('Onvolledige invoer');
      if (mode !== 'automatisch') await saveButton(p).click();
      await p.getByText('Voorlopig alleen voor jou bewaard', { exact: true }).waitFor();
      await publiek();
      await p.reload();
      await publiek();
      assert.equal(await status(p).innerText(), 'Voorlopig alleen voor jou bewaard');
      const werkId = await p.locator('[name=werk]').inputValue();
      await p.goto(new URL(`${edit}?werk=${werkId}`, p.url()).href);
      await publiek();
      assert.equal(await raw(p).inputValue(), 'Onvolledige invoer');
      assert.equal((await t.asDeelnemerB('GET', api)).body.tekst, 'Vooraf');
      assert.equal((await t.asDeelnemerB('GET', `${root}/${werkId}`)).status, 404);
      assert.equal((await t.asDeelnemerA('GET', api)).status, 404);
      await p.locator('#pagina-titel').fill('  Geldige titel  ');
      await publiek();
      if (mode !== 'automatisch') await saveButton(p).click();
      await saved(p);
      await publiek();
      const gedeeld = (await t.asDeelnemerB('GET', api)).body;
      assert.equal(gedeeld.tekst, 'Onvolledige invoer');
      assert.equal(gedeeld.titel, 'Geldige titel');
      assert.equal((await t.asDeelnemerA('GET', api)).status, 404);
      await ctx.close();
    }

    // A source can also become a manager draft while the editor is open.
    // The conflict response must advertise the new audience before recovery.
    const changed = await prep('gepubliceerd');
    const changedApi = `/v1/paginas/${changed.id}`;
    const p = await open(manager, `/b/${changed.id}/bewerken`);
    await source(p);
    await raw(p).fill('Eerst persoonlijk');
    await saved(p);
    assert.equal(await saveButton(p).innerText(), 'Privé bewaren');
    assert.equal((await t.owner('PATCH', changedApi, { status: 'concept' })).status, 200);
    await raw(p).fill('Nieuwe geldige tekst');
    await saveButton(p).click();
    await p.locator('button[name=herstel]').waitFor();
    assert.equal(await p.locator('.pagina-publiek').innerText(), 'Alleen beheerders');
    assert.equal(await p.innerText('[data-bronlezers]'), 'Alleen beheerders');
    assert.equal(await p.innerText('[data-bewaarconflict] p'), 'Alleen beheerders');
    assert.equal(await saveButton(p).innerText(), 'Opslaan voor beheerders');
    assert.ok(await p.locator('[data-bewaarpubliek]').isVisible());
    assert.equal((await t.asDeelnemerB('GET', changedApi)).body.tekst, 'Vooraf');
    await Promise.all([p.waitForNavigation(), p.locator('button[name=herstel]').click()]);
    await saved(p);
    assert.equal(await p.innerText('[data-bronlezers]'), 'Alleen beheerders');
    assert.equal((await t.asDeelnemerB('GET', changedApi)).body.tekst, 'Nieuwe geldige tekst');
    assert.equal((await t.asDeelnemerA('GET', changedApi)).status, 404);
    await p.close();

    for (const variant of ['herladen', 'zonder-script', 'actief', 'ingetrokken']) {
      const script = variant !== 'zonder-script';
      const revoked = variant === 'ingetrokken';
      const read = revoked ? t.asDeelnemerB : b;
      const role = revoked ? 'deelnemerB' : 'beheerderA';
      const ctx = await context(role, { javaScriptEnabled: script });
      const bron = await prep('gepubliceerd', read);
      const edit = `/b/${bron.id}/bewerken`;
      const api = `/v1/paginas/${bron.id}`;
      const w = {
        id: randomUUID(),
        project: 'a',
        bron: bron.id,
        basis: bron.gewijzigd,
        soort: 'plan',
        titel: 'Schrijfproef',
        tekst: 'Eerste versie',
        klaar_als: '',
        revisie: 0,
        verzoek: randomUUID(),
      };
      const oldApi = `${root}/${w.id}`;
      assert.equal((await read('POST', root, w)).status, 200);
      const form = new FormData();
      form.set(
        'bestand',
        new File([await readFile('scripts/fixtures/proef-screenshot.png')], 'beeld.png', {
          type: 'image/png',
        }),
      );
      for (const key of ['titel', 'tekst', 'soort', 'klaar_als']) form.set(key, w[key]);
      form.set('revisie', '1');
      const upload = await t.app.request(`${oldApi}/bijlagen`, {
        method: 'POST',
        headers: { cookie: t.cookies[role], origin: PUBLIC_URL },
        body: form,
      });
      assert.equal(upload.status, 201);
      const file = (await upload.json()).bijlagen[0];
      assert.equal(
        (
          await read('POST', root, {
            ...w,
            tekst: image(file.id),
            klaar_als: image(file.id),
            revisie: 2,
            verzoek: randomUUID(),
          })
        ).status,
        200,
      );
      const first = await open(revoked ? ctx : manager, edit);
      const second = await open(ctx, `${edit}?werk=${w.id}`);
      second.on('dialog', (d) => d.accept());
      if (script) await source(second);
      assert.equal(await publish(first), bron.id);
      const shared = (await read('GET', api)).body;
      const receipt = (await read('GET', oldApi)).body;
      assert.equal(receipt.gedeeld_id, bron.id);
      assert.equal(shared.bijlagen.length, 1);
      const newImage = image(shared.bijlagen[0].id);
      assert.equal(shared.tekst, newImage);
      assert.equal(shared.klaar_als, newImage);
      await raw(second).fill(image(file.id) + '\n\nExtra zin');
      await second.locator('#pagina-klaar-als').fill(image(file.id) + '\n\nExtra criterium');
      if (script) await second.reload();
      else await saveButton(second).click();
      const repair = second.locator('button[name=herstel]');
      await repair.waitFor();
      if (revoked) {
        assert.equal((await t.owner('DELETE', lid)).status, 204);
        const [response] = await Promise.all([second.waitForNavigation(), repair.click()]);
        assert.equal(response.status(), 404);
        assert.equal((await read('GET', oldApi)).status, 404);
        assert.equal(
          (
            await read('POST', `${oldApi}/delen`, {
              revisie: receipt.revisie,
              status: 'gepubliceerd',
            })
          ).status,
          404,
        );
        assert.deepEqual((await b('GET', api)).body, shared);
        assert.equal(
          await second.evaluate(
            () => Object.keys(sessionStorage).filter((key) => key.startsWith('camp-werk:')).length,
          ),
          0,
        );
        await ctx.close();
        continue;
      }
      let active;
      if (variant === 'actief') {
        const res = await read('POST', root, {
          ...w,
          id: randomUUID(),
          basis: shared.gewijzigd,
          verzoek: randomUUID(),
          tekst: 'Actieve werkversie',
        });
        assert.equal(res.status, 200);
        active = res.body;
        assert.equal(
          (await t.owner('PATCH', api, { tekst: shared.tekst + '\n\nGewijzigde basis' })).status,
          200,
        );
        const [stale] = await Promise.all([second.waitForNavigation(), repair.click()]);
        assert.equal(stale.status(), 409);
        assert.match(
          (await second.locator('.huidige').allInnerTexts()).join(' '),
          /Actieve werkversie/,
        );
        assert.match(
          (await second.locator('.huidige').allInnerTexts()).join(' '),
          /Gewijzigde basis/,
        );
        assert.equal((await read('GET', `${root}/${active.id}`)).body.tekst, active.tekst);
      }
      const [recoveredResponse] = await Promise.all([second.waitForNavigation(), repair.click()]);
      assert.equal(recoveredResponse.status(), 200);
      await saved(second);
      const next = await second.locator('[name=werk]').inputValue();
      assert.notEqual(next, w.id);
      if (active) assert.equal(next, active.id);
      const recovered = (await read('GET', `${root}/${next}`)).body;
      const expectedText = newImage + '\n\nExtra zin';
      const expectedDone = newImage + '\n\nExtra criterium';
      assert.equal(recovered.tekst, expectedText);
      assert.equal(recovered.klaar_als, expectedDone);
      assert.deepEqual(recovered.bijlagen, shared.bijlagen);
      assert.equal(await raw(second).inputValue(), expectedText);
      assert.equal(await second.locator('#pagina-klaar-als').inputValue(), expectedDone);
      await second.reload();
      assert.equal(await raw(second).inputValue(), expectedText);
      assert.equal(await second.locator('#pagina-klaar-als').inputValue(), expectedDone);
      await Promise.all([
        second.waitForNavigation(),
        second.locator('button[value=voorbeeld]').click(),
      ]);
      const images = second.locator('.voorbeeld .blok-afbeelding img');
      assert.equal(await images.count(), 2);
      for (const img of await images.all()) {
        assert.equal(await img.getAttribute('alt'), 'proef');
        assert.match(
          await img.getAttribute('src'),
          new RegExp(`/bijlagen/${shared.bijlagen[0].id}(?:\\?|$)`),
        );
        await img.evaluate((el) => el.decode());
      }
      assert.equal(await raw(second).inputValue(), expectedText);
      assert.equal(await publish(second), bron.id);
      const final = (await read('GET', api)).body;
      assert.equal(final.tekst, expectedText);
      assert.equal(final.klaar_als, expectedDone);
      assert.deepEqual(final.bijlagen, shared.bijlagen);
      assert.equal(
        (
          await read('POST', `${oldApi}/delen`, {
            revisie: receipt.revisie,
            status: 'gepubliceerd',
          })
        ).body.id,
        bron.id,
      );
      assert.deepEqual((await read('GET', api)).body, final);
      assert.equal((await read('GET', oldApi)).body.tekst, receipt.tekst);
      assert.equal((await read('GET', oldApi)).body.revisie, receipt.revisie);
      await first.close();
      await ctx.close();
    }
  } finally {
    // The revoked case removes the temporary project membership itself.
    if ((await t.asDeelnemerB('GET', '/v1/projecten/a')).status === 200)
      await t.owner('DELETE', lid);
  }
}
