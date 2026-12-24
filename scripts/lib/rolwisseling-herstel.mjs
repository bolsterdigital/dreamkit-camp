import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PUBLIC_URL } from '../../src/testing.ts';
import { saved, saveButton, status } from './pagina-bewaarproef.mjs';

import {
  werk,
  inhoud,
  snapshot,
  vul,
  check,
  cache,
  handmatig,
  pauzeer,
  rolwisselingProef,
} from './rolwisseling-proef.mjs';

export async function verifieerHerstelNaRolwisseling({ t, context, open, name }) {
  const { b, lid, rol, api, klad, read, gedeeld, bevestig } = rolwisselingProef(t);
  // The role drops after the comparison was rendered, before the explicit
  // recovery POST. The blocked editor must retain both sides of the conflict.
  for (const [js, variant] of [
    [true, 'actief'],
    [false, 'actief'],
    [true, 'afgesloten'],
    [false, 'afgesloten'],
    [true, 'zelfde rol'],
    [false, 'zelfde rol'],
  ]) {
    const ctx = await context('beheerderA', { javaScriptEnabled: js });
    const tweedeTab = await context('beheerderA');
    try {
      const p = await open(ctx, '/p/a/nieuw');
      p.on('dialog', (d) => d.accept());
      if (js) await pauzeer(p);
      const id = await werk(p);
      const eerste = inhoud('notitie', 'oorspronkelijke notitie');
      let plan = inhoud('plan', 'lokale plantekst na conflict');
      await vul(p, eerste, js);
      await handmatig(p, js);
      const form = new FormData();
      form.set(
        'bestand',
        new File([await readFile('scripts/fixtures/proef-screenshot.png')], 'proef.png', {
          type: 'image/png',
        }),
      );
      for (const [key, value] of Object.entries({ ...eerste, revisie: '1', verzoek: randomUUID() }))
        form.set(key, value);
      assert.equal(
        (
          await t.app.request(`${api(id)}/bijlagen`, {
            method: 'POST',
            headers: { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
            body: form,
          })
        ).status,
        201,
      );
      await p.reload();
      const oorspronkelijk = await read(id);
      const revision = oorspronkelijk.revisie;
      const adres = await p.locator('form[data-bewaar]').evaluate((f) => f.action);
      await vul(p, plan, js);
      const url = new URL(adres);
      const q = await open(tweedeTab, url.pathname + url.search);
      const nieuwere = inhoud('notitie', 'nieuwere notitie in B');
      await pauzeer(q);
      await vul(q, nieuwere, true);
      await handmatig(q, true);
      let current = await read(id);
      assert.equal(current.revisie, revision + 1);
      if (variant === 'afgesloten') {
        assert.equal(
          (
            await b('POST', `${api(id)}/delen`, {
              revisie: current.revisie,
              status: 'gepubliceerd',
            })
          ).status,
          200,
        );
        current = await read(id);
        assert.ok(current.gedeeld_id);
      }
      const post = p.waitForResponse((r) => r.request().method() === 'POST');
      await saveButton(p).click();
      assert.equal((await post).status(), 409);
      const herstel = p.locator('button[name=herstel]');
      await herstel.waitFor();
      await check(p, id, revision, plan);
      assert.match(await p.locator('.huidige').first().innerText(), /nieuwere notitie in B/);
      const keuze = JSON.parse(await herstel.getAttribute('value'));
      if (js) await p.clock.resume();
      if (variant !== 'zelfde rol') {
        const verborgen = randomUUID();
        assert.equal(
          (
            await b('POST', '/v1/werkversies', {
              ...plan,
              id: verborgen,
              project: 'a',
              revisie: 0,
              verzoek: randomUUID(),
            })
          ).status,
          200,
        );
        const vreemd = randomUUID();
        assert.equal(
          (
            await t.asDeelnemerA('POST', '/v1/werkversies', {
              ...eerste,
              id: vreemd,
              project: 'a',
              revisie: 0,
              verzoek: randomUUID(),
            })
          ).status,
          200,
        );
        await rol('deelnemer');
        let before = gedeeld();
        const checkPrive = async () => {
          assert.deepEqual(await read(id), current);
          assert.equal((await b('GET', klad(id))).status, 404);
          assert.equal((await t.asDeelnemerA('GET', api(id))).status, 404);
          const bestand = current.bijlagen[0].id;
          assert.equal(
            (
              await t.app.request(`${api(id)}/bijlagen/${bestand}`, {
                headers: { cookie: t.cookies.beheerderA },
              })
            ).status,
            200,
          );
          assert.equal((await t.asDeelnemerA('GET', `${api(id)}/bijlagen/${bestand}`)).status, 404);
          assert.deepEqual(gedeeld(), before);
        };
        await checkPrive();
        const herstelPost = async (
          choice,
          fields = {},
          path = url.pathname + url.search,
          cookie = t.cookies.beheerderA,
        ) =>
          t.app.request(path, {
            method: 'POST',
            headers: {
              cookie,
              origin: PUBLIC_URL,
              'content-type': 'application/x-www-form-urlencoded',
              accept: 'application/json',
            },
            body: new URLSearchParams({
              ...plan,
              werk: id,
              revisie: String(revision),
              verzoek: randomUUID(),
              herstel: JSON.stringify(choice),
              ...fields,
            }),
          });
        // Valid but disallowed recovery remains a web-only 422. Malformed
        // choices, alien IDs/proofs and impossible bases stay closed.
        const refusal = await herstelPost(keuze);
        assert.equal(refusal.status, 422);
        assert.equal((await refusal.json()).soortGeweigerd, true);
        const unknown = randomUUID();
        for (const [choice, fields, path, cookie] of [
          [null],
          [{ ...keuze, id: unknown }],
          [{ ...keuze, revisie: current.revisie + 1 }],
          [{ ...keuze, revisie: 0 }],
          [{ ...keuze, basis: 'vreemde basis' }],
          [keuze, { revisie: '999' }],
          [keuze, { gewijzigd: 'vreemde basis' }],
          [keuze, { werk: unknown }],
          [keuze, {}, url.pathname + `?werk=${id}&werkbewijs=ongeldig`],
          [keuze, {}, undefined, t.cookies.deelnemerA],
          [{ ...keuze, kopie: id }],
          [{ ...keuze, kopie: vreemd }],
          [{ ...keuze, kopie: verborgen }],
          [
            { id: verborgen, revisie: 1 },
            { werk: verborgen, revisie: '1' },
            `${url.pathname}?werk=${verborgen}`,
          ],
          [
            { id: unknown, revisie: 1 },
            { werk: unknown, revisie: '1' },
            `${url.pathname}?werk=${unknown}`,
          ],
          [
            { id: vreemd, revisie: 1 },
            { werk: vreemd, revisie: '1' },
            `${url.pathname}?werk=${vreemd}`,
          ],
        ]) {
          const denied = await herstelPost(choice, fields, path, cookie);
          assert.equal(denied.status, 404);
          assert.doesNotMatch(await denied.text(), /soortGeweigerd|lokale plantekst na conflict/);
        }
        const deniedApi = await b('POST', '/v1/werkversies', {
          ...plan,
          id,
          project: 'a',
          revisie: keuze.revisie,
          verzoek: randomUUID(),
          ...(keuze.kopie && { kopie: keuze.kopie }),
        });
        assert.equal(deniedApi.status, 404);
        assert.equal((await b('GET', api(verborgen))).status, 404);
        await checkPrive();
        if (variant === 'actief' && js) {
          await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, { toegewezen_aan: null });
          assert.equal((await t.owner('DELETE', lid)).status, 204);
          const denied = await herstelPost(keuze);
          assert.equal(denied.status, 404);
          assert.doesNotMatch(await denied.text(), /soortGeweigerd|lokale plantekst na conflict/);
          assert.equal((await b('GET', api(id))).status, 404);
          await rol('deelnemer');
          await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, {
            toegewezen_aan: t.people.beheerderA.id,
          });
          before = gedeeld();
          await checkPrive();
        }
        const herstelResponse = p.waitForResponse((r) => r.request().method() === 'POST');
        await herstel.click();
        assert.equal((await herstelResponse).status(), 422);
        if (js)
          await p.waitForFunction(() => {
            const f = document.querySelector('form[data-bewaar-geblokkeerd]');
            return f && !JSON.parse(f.dataset.bewaar).teruggestuurd;
          });
        await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
        const checkBlokkade = async () => {
          await check(p, id, revision, plan);
          assert.match(
            await p.locator('.huidige').first().innerText(),
            /nieuwere notitie in B|laatste notitie in B/,
          );
          assert.match(await status(p).innerText(), /met je huidige rechten niet worden hersteld/);
          assert.equal(await herstel.isDisabled(), true);
          if (js) {
            const copy = await cache(p, id);
            assert.equal(copy.revisie, revision);
            assert.deepEqual(snapshot(copy.data), plan);
          }
          await checkPrive();
        };
        await checkBlokkade();
        if (variant === 'actief') {
          const laatste = inhoud('notitie', 'laatste notitie in B');
          assert.equal(
            (
              await b('POST', '/v1/werkversies', {
                ...laatste,
                id,
                project: 'a',
                revisie: current.revisie,
                verzoek: randomUUID(),
              })
            ).status,
            200,
          );
          current = await read(id);
          // Even a valid, stale recovery choice must leave B's newer revision intact.
          assert.equal((await herstelPost(keuze)).status, 422);
        }
        for (let i = 0; i < 2; i++) {
          if (js) await p.reload();
          else {
            const retry = p.waitForResponse((r) => r.request().method() === 'POST');
            await saveButton(p).click();
            assert.equal((await retry).status(), 422);
          }
          await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
          await checkBlokkade();
          if (variant === 'actief')
            assert.match(await p.locator('.huidige').first().innerText(), /laatste notitie in B/);
        }
        if (js) {
          await p.locator('[data-bewaar-opnieuw]').click();
          await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
          await checkBlokkade();
        }
        await rol('beheerder');
        before = gedeeld();
        if (js) {
          await p.locator('[data-bewaar-opnieuw]').click();
          await p.locator('form[data-bewaar]:not([data-bewaar-geblokkeerd])').waitFor();
        } else {
          const retry = p.waitForResponse((r) => r.request().method() === 'POST');
          await saveButton(p).click();
          assert.equal((await retry).status(), 409);
        }
        await herstel.waitFor();
        await check(p, id, revision, plan);
        assert.match(
          await p.locator('.huidige').first().innerText(),
          variant === 'actief' ? /laatste notitie in B/ : /nieuwere notitie in B/,
        );
        await checkPrive();
        if (variant === 'actief' && !js) {
          plan = inhoud('idee', 'bewuste correctie na rolherstel');
          await vul(p, plan, false);
        }
      }
      const before = gedeeld();
      await Promise.all([p.waitForNavigation(), herstel.click()]);
      await saved(p);
      const recoveredId = await werk(p);
      const recovered = await read(recoveredId);
      assert.equal(recoveredId === id, variant !== 'afgesloten');
      assert.equal(recovered.revisie, variant === 'afgesloten' ? 1 : current.revisie + 1);
      assert.deepEqual(snapshot(recovered), plan);
      assert.equal(recovered.bijlagen.length, 1);
      if (variant === 'afgesloten') assert.deepEqual(await read(id), current);
      else assert.deepEqual(recovered.bijlagen, current.bijlagen);
      for (let i = 0; i < 2; i++) {
        await p.reload();
        await saved(p);
        await check(p, recoveredId, recovered.revisie, plan);
        assert.deepEqual(await read(recoveredId), recovered);
        assert.equal((await b('GET', klad(recoveredId))).status, 404);
        assert.deepEqual(gedeeld(), before);
        assert.equal(await cache(p, id), undefined);
      }
      await p.locator('button[value=publiceren]').click();
      await p.locator('button[name=delen][value=zonder]').waitFor();
      await bevestig(p, recoveredId, plan, recovered.bijlagen, before);
      console.log(name, 'herstel na revisieconflict', js ? 'script' : 'HTML', variant);
    } finally {
      await ctx.close();
      await tweedeTab.close();
      await rol('beheerder');
    }
  }
}

export async function verifieerGeweigerdHerstelLayout({ t, page, gate, base, label }) {
  const { b, rol } = rolwisselingProef(t);
  const p = await page.context().newPage();
  const id = randomUUID();
  const eerste = { ...inhoud('notitie', 'oorspronkelijke notitie'), id, project: 'a' };
  try {
    assert.equal(
      (await b('POST', '/v1/werkversies', { ...eerste, revisie: 0, verzoek: randomUUID() })).status,
      200,
    );
    await p.goto(`${base}/p/a/nieuw?werk=${id}`);
    p.on('dialog', (d) => d.accept());
    await pauzeer(p);
    const plan = inhoud('plan', 'lange titel van de eigen versie');
    await vul(p, plan, true);
    assert.equal(
      (
        await b('POST', '/v1/werkversies', {
          ...eerste,
          titel: 'Nieuwere notitie in B',
          revisie: 1,
          verzoek: randomUUID(),
        })
      ).status,
      200,
    );
    const post = p.waitForResponse((r) => r.request().method() === 'POST');
    await saveButton(p).click();
    assert.equal((await post).status(), 409);
    const herstel = p.locator('button[name=herstel]');
    await herstel.waitFor();
    await p.clock.resume();
    await rol('deelnemer');
    const denied = p.waitForResponse((r) => r.request().method() === 'POST');
    await herstel.click();
    assert.equal((await denied).status(), 422);
    await p.waitForFunction(() => {
      const f = document.querySelector('form[data-bewaar-geblokkeerd]');
      return f && !JSON.parse(f.dataset.bewaar).teruggestuurd;
    });
    await check(p, id, 1, plan);
    assert.equal(await herstel.isDisabled(), true);
    assert.match(await p.locator('.huidige').first().innerText(), /Nieuwere notitie in B/);
    await gate(p, `${label}-herstel-geweigerd`, p.locator('[data-bewaar-opnieuw]'));
  } finally {
    await rol('beheerder');
    await p.close();
    // These private fixture rows are scoped to one layout combination.
    t.db.prepare('DELETE FROM werkversie_historie WHERE werk_id=?').run(id);
    t.db.prepare('DELETE FROM werkversies WHERE id=?').run(id);
  }
}
