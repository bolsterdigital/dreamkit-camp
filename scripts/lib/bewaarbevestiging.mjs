import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { saveButton, raw, saved, source, status } from './pagina-bewaarproef.mjs';

const prive = 'Voorlopig alleen voor jou bewaard';
const wacht = 'Wijzigingen nog niet bewaard';
const waitStatus = (page, value) =>
  page.waitForFunction(
    (text) => document.querySelector('[data-bewaarstatus]').textContent.trim() === text,
    value,
  );

async function manual(page, script, expected) {
  const response = page.waitForResponse((r) => r.request().method() === 'POST');
  if (script) await saveButton(page).click();
  else await Promise.all([page.waitForNavigation(), saveButton(page).click()]);
  assert.equal((await response).status(), script ? 200 : 303);
  await waitStatus(page, expected);
}

export async function verifieerUploadBewaren({ t, context, open, publish }) {
  const b = t.asBeheerderA;
  const member = t.asDeelnemerA;
  const other = t.asDeelnemerB;
  const lid = `/v1/projecten/a/leden/${t.people.deelnemerB.id}`;
  const previousMembership = await other('GET', '/v1/projecten/a');
  assert.equal((await t.owner('PUT', lid, { rol: 'beheerder' })).status, 200);
  try {
    for (const script of [true, false]) {
      for (const variant of [
        'direct',
        'herladen',
        'hervatten',
        'ongeldig',
        'beeld',
        'basis',
        'revisie',
        'status',
      ]) {
        const created = await b('POST', '/v1/paginas', {
          project: 'a',
          soort: 'plan',
          titel: 'Schrijfproef',
          tekst: 'Vooraf',
          status: 'concept',
        });
        assert.equal(created.status, 201);
        const api = `/v1/paginas/${created.body.id}`;
        const edit = `/b/${created.body.id}/bewerken`;
        const ctx = await context('beheerderA', { javaScriptEnabled: script });
        let p = await open(ctx, edit);
        if (script) await source(p);
        await raw(p).fill('Versie A');
        await manual(p, script, 'Bewaard');
        const workId = await p.locator('[name=werk]').inputValue();
        const workApi = `/v1/werkversies/${workId}`;
        const before = (await b('GET', workApi)).body;
        if (script) await p.reload();
        await p.locator('.bijlagen-toevoegen summary').click();
        await p
          .locator('#bijlage-screenshot')
          .setInputFiles('scripts/fixtures/proef-screenshot.png');
        if (script) await source(p);
        if (variant === 'ongeldig') await p.locator('#pagina-titel').fill('');
        await raw(p).fill('Versie B');
        await Promise.all([
          p.waitForNavigation(),
          p.locator('button[formaction$="/bijlagen"]').click(),
        ]);
        await waitStatus(p, prive);
        const uploaded = (await b('GET', workApi)).body;
        assert.equal(uploaded.tekst, 'Versie B');
        assert.equal(uploaded.revisie, before.revisie + 1);
        assert.equal(uploaded.bijlagen.length, 1);
        const attachment = uploaded.bijlagen[0].id;
        const assertPrivateAttachment = async () => {
          for (const [role, code] of [
            ['beheerderA', 200],
            ['deelnemerB', 404],
            ['deelnemerA', 404],
          ]) {
            const res = await t.app.request(`${workApi}/bijlagen/${attachment}`, {
              headers: { cookie: t.cookies[role] },
            });
            assert.equal(res.status, code);
          }
          assert.equal((await other('GET', workApi)).status, 404);
          assert.equal((await member('GET', workApi)).status, 404);
          assert.equal((await other('GET', api)).body.bijlagen.length, 0);
        };
        await assertPrivateAttachment();
        assert.equal((await other('GET', api)).body.tekst, 'Versie A');
        assert.equal((await member('GET', api)).status, 404);
        if (variant === 'herladen') await p.reload();
        if (variant === 'hervatten') {
          await p.close();
          p = await open(ctx, '/p/a');
          await Promise.all([
            p.waitForNavigation(),
            p.locator(`a.overzichtslink[href*="?werk=${workId}"]`).click(),
          ]);
          await waitStatus(p, prive);
        }
        if (variant === 'beeld') {
          if (script) await source(p);
          await raw(p).fill(
            `Versie B\n\n\`\`\`samen:afbeelding\nbijlage: ${attachment}\nbeschrijving: proef\n\`\`\``,
          );
          await manual(p, script, prive);
          await p.reload();
        }
        const privateBefore = (await b('GET', workApi)).body;
        if (variant === 'revisie') {
          assert.equal(
            (
              await b('POST', '/v1/werkversies', {
                id: workId,
                project: 'a',
                bron: created.body.id,
                basis: uploaded.basis,
                revisie: uploaded.revisie,
                verzoek: randomUUID(),
                soort: uploaded.soort,
                titel: '',
                tekst: 'Andere privéversie',
                klaar_als: uploaded.klaar_als,
              })
            ).status,
            200,
          );
          await saveButton(p).click();
          await p.locator('button[name=herstel]').waitFor();
          assert.equal((await b('GET', workApi)).body.tekst, 'Andere privéversie');
          assert.equal((await other('GET', api)).body.tekst, 'Versie A');
          await assertPrivateAttachment();
          await Promise.all([p.waitForNavigation(), p.locator('button[name=herstel]').click()]);
          await saved(p);
          assert.equal((await other('GET', api)).body.tekst, 'Versie B');
          await assertPrivateAttachment();
        } else if (variant === 'basis' || variant === 'status') {
          const change =
            variant === 'basis' ? { tekst: 'Andere basis' } : { status: 'gepubliceerd' };
          assert.equal((await t.owner('PATCH', api, change)).status, 200);
          await saveButton(p).click();
          await p.locator('button[name=herstel]').waitFor();
          assert.equal(
            await saveButton(p).innerText(),
            variant === 'status' ? 'Privé bewaren' : 'Opslaan voor beheerders',
          );
          assert.equal(
            (await other('GET', api)).body.tekst,
            variant === 'basis' ? 'Andere basis' : 'Versie A',
          );
          assert.equal((await b('GET', workApi)).body.tekst, 'Versie B');
          await assertPrivateAttachment();
          await Promise.all([p.waitForNavigation(), p.locator('button[name=herstel]').click()]);
          await saved(p);
          assert.equal(
            (await other('GET', api)).body.tekst,
            variant === 'basis' ? 'Versie B' : 'Versie A',
          );
          assert.equal((await member('GET', api)).status, variant === 'basis' ? 404 : 200);
        } else {
          assert.equal(await status(p).innerText(), prive);
          assert.equal(await saveButton(p).innerText(), 'Opslaan voor beheerders');
          const shared = !['ongeldig', 'beeld'].includes(variant);
          await manual(p, script, shared ? 'Bewaard' : prive);
          const after = (await b('GET', workApi)).body;
          assert.equal(after.tekst, privateBefore.tekst);
          assert.equal(after.revisie, privateBefore.revisie + Number(shared));
          assert.equal((await other('GET', api)).body.tekst, shared ? 'Versie B' : 'Versie A');
          assert.equal((await member('GET', api)).status, 404);
          await assertPrivateAttachment();
          await p.reload();
          assert.equal(await status(p).innerText(), shared ? 'Bewaard' : prive);
          if (shared) {
            assert.equal(await publish(p), created.body.id);
            assert.equal((await member('GET', api)).body.tekst, 'Versie B');
            assert.equal((await member('GET', api)).body.bijlagen.length, 1);
          }
        }
        await ctx.close();
      }
    }
  } finally {
    if (previousMembership.status === 200) {
      assert.equal((await t.owner('PUT', lid, { rol: previousMembership.body.rol })).status, 200);
    } else assert.equal((await t.owner('DELETE', lid)).status, 204);
  }
}

export async function verifieerTerugNaarBewaard({ t, context, open }) {
  const b = t.asBeheerderA;
  for (const variant of ['nieuw', 'persoonlijk', 'gepubliceerd', 'concept', 'onvolledig']) {
    const personal = variant === 'persoonlijk';
    const ctx = await context(personal ? 'deelnemerA' : 'beheerderA');
    let path = '/p/a/nieuw';
    if (!['nieuw', 'persoonlijk'].includes(variant)) {
      const created = await b('POST', '/v1/paginas', {
        project: 'a',
        soort: 'plan',
        titel: 'Schrijfproef',
        tekst: 'Vooraf',
        status: variant === 'gepubliceerd' ? variant : 'concept',
      });
      assert.equal(created.status, 201);
      path = `/b/${created.body.id}/bewerken`;
    }
    const p = await open(ctx, path);
    await source(p);
    const expected = variant === 'onvolledig' ? prive : 'Bewaard';
    await p.locator('#pagina-titel').fill(variant === 'onvolledig' ? '' : 'Een titel');
    await raw(p).fill('Versie A');
    await manual(p, true, expected);
    const id = await p.locator('[name=werk]').inputValue();
    const api = `/v1/${personal ? 'persoonlijke-concepten' : 'werkversies'}/${id}`;
    const read = personal ? t.asDeelnemerA : b;
    const before = (await read('GET', api)).body;
    assert.equal(before.revisie, 1);
    let posts = 0;
    p.on('request', (r) => {
      if (r.method() === 'POST') posts++;
    });
    await raw(p).press('End');
    await p.keyboard.type('B');
    await waitStatus(p, wacht);
    await raw(p).press('Backspace');
    assert.equal(await raw(p).inputValue(), 'Versie A');
    await waitStatus(p, expected);
    // Exercise the canvas history as well as native source input.
    await p.locator('[data-editor-mode]').click();
    await p.locator('[data-field=text]').first().fill('Versie AB');
    await waitStatus(p, wacht);
    if (!(await p.locator('[data-editor-more]').evaluate((el) => el.open)))
      await p.locator('[data-editor-more] > summary').click();
    await p.locator('[data-editor-undo]').click();
    await waitStatus(p, expected);
    if (!(await p.locator('[data-editor-more]').evaluate((el) => el.open)))
      await p.locator('[data-editor-more] > summary').click();
    await p.locator('[data-editor-redo]').click();
    await waitStatus(p, wacht);
    if (!(await p.locator('[data-editor-more]').evaluate((el) => el.open)))
      await p.locator('[data-editor-more] > summary').click();
    await p.locator('[data-editor-undo]').click();
    await waitStatus(p, expected);
    await p.waitForTimeout(1250);
    assert.equal(posts, 0);
    if (variant === 'onvolledig') await manual(p, true, expected);
    else await saveButton(p).click();
    await waitStatus(p, expected);
    assert.deepEqual((await read('GET', api)).body, before);
    assert.equal(posts, variant === 'onvolledig' ? 1 : 0);
    await ctx.close();
  }

  const ctx = await context('beheerderA');
  const p = await open(ctx, '/p/a/nieuw');
  await source(p);
  const initial = await raw(p).inputValue();
  await raw(p).fill('Nog niet opgeslagen');
  await waitStatus(p, wacht);
  await raw(p).fill(initial);
  await waitStatus(p, 'Nog niet opgeslagen');
  assert.equal(await p.locator('[name=revisie]').inputValue(), '0');
  await p.locator('#pagina-titel').fill('Netwerkproef');
  await raw(p).fill('Versie A');
  await manual(p, true, 'Bewaard');
  const id = await p.locator('[name=werk]').inputValue();
  const api = `/v1/werkversies/${id}`;
  const read = async () => (await b('GET', api)).body;
  for (const failure of ['vertraagd', 'offline', '503', '422', 'conflict']) {
    const previous = await read();
    let release, started;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    const waiting = new Promise((resolve) => {
      started = resolve;
    });
    let posts = 0;
    await p.route('**/nieuw*', async (route) => {
      if (route.request().method() !== 'POST' || posts++) return route.continue();
      if (failure === 'offline') {
        started();
        return route.abort();
      }
      if (failure === '422') {
        started();
        return route.fulfill({ status: 422, json: { error: 'Te groot' } });
      }
      const response = await route.fetch();
      started();
      if (failure === '503')
        return route.fulfill({ status: 503, json: { error: 'Verbinding verbroken' } });
      if (failure === 'vertraagd') await hold;
      return route.fulfill({ response });
    });
    if (failure === 'conflict') {
      assert.equal(
        (
          await b('POST', '/v1/werkversies', {
            id,
            project: 'a',
            soort: previous.soort,
            titel: previous.titel,
            tekst: 'Andere tab',
            klaar_als: previous.klaar_als,
            revisie: previous.revisie,
            verzoek: randomUUID(),
          })
        ).status,
        200,
      );
    }
    await raw(p).fill('Versie B');
    await saveButton(p).click();
    await waiting;
    if (failure === 'offline' || failure === '503' || failure === '422')
      await p.locator('[data-bewaar-opnieuw]').waitFor();
    if (failure === 'conflict') await p.locator('button[name=herstel]').waitFor();
    await raw(p).fill('Versie A');
    if (failure === '422') {
      await saved(p);
      assert.deepEqual(await read(), previous);
    } else if (failure === 'conflict') {
      assert.match(await status(p).innerText(), /andere versie/);
      await saveButton(p).click();
      assert.equal((await read()).tekst, 'Andere tab');
    } else {
      assert.notEqual(await status(p).innerText(), 'Bewaard');
      release();
      await saved(p);
      const result = await read();
      assert.equal(result.tekst, 'Versie A');
      assert.equal(result.revisie, previous.revisie + 2);
    }
    await p.unroute('**/nieuw*');
  }
  await ctx.close();
}
