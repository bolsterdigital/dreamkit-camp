import assert from 'node:assert/strict';
import {
  verifieerHerstelNaRolwisseling,
  verifieerGeweigerdHerstelLayout,
} from './rolwisseling-herstel.mjs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PUBLIC_URL } from '../../src/testing.ts';
import { handmatig, raw, saved, saveButton, source, status } from './pagina-bewaarproef.mjs';

import {
  werk,
  revisie,
  klaar,
  titel,
  soortveld,
  inhoud,
  snapshot,
  vul,
  check,
  cache,
  pauzeer,
  rolwisselingProef,
} from './rolwisseling-proef.mjs';
import { uitgekleurd } from './knopstijl.mjs';
import { logUit } from './uitloggen.mjs';

export async function verifieerRolwisseling({ t, context, open, name }) {
  const { b, lid, rol, api, klad, read, gedeeld, bevestig } = rolwisselingProef(t);
  for (const soort of ['notitie', 'idee']) {
    for (const [timing, mode] of [
      ['eerste', 'handmatig'],
      ['eerste', 'auto'],
      ['eerste', 'herladen'],
      ['eerste', 'HTML'],
      ['bewaard', 'handmatig'],
      ['bewaard', 'auto'],
      ['bewaard', 'herladen'],
      ['bewaard', 'HTML'],
      ['bewaard', 'voorbeeld'],
      ['bewaard', 'conflict'],
      ['bewaard', 'bevestig'],
      ['bewaard', 'zelfde rol'],
    ]) {
      await rol('beheerder');
      const js = mode !== 'HTML';
      const ctx = await context('beheerderA', { javaScriptEnabled: js });
      try {
        const p = await open(ctx, '/p/a/nieuw');
        p.on('dialog', (d) => d.accept());
        const id = await werk(p);
        const eerste = inhoud(soort, 'A');
        const tweede = inhoud(soort, 'B');
        if (js) await pauzeer(p);
        await vul(p, eerste, js);
        let revision = 0;
        let bijlagen = [];
        if (timing === 'bewaard') {
          await handmatig(p, js);
          revision = 1;
          assert.deepEqual(snapshot(await read(id)), eerste);
          if (mode === 'handmatig') {
            const form = new FormData();
            form.set(
              'bestand',
              new File([await readFile('scripts/fixtures/proef-screenshot.png')], 'proef.png', {
                type: 'image/png',
              }),
            );
            for (const [key, value] of Object.entries({
              ...eerste,
              revisie: String(revision),
              verzoek: randomUUID(),
            }))
              form.set(key, value);
            const upload = await t.app.request(`${api(id)}/bijlagen`, {
              method: 'POST',
              headers: { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
              body: form,
            });
            assert.equal(upload.status, 201);
            const uploaded = await read(id);
            bijlagen = uploaded.bijlagen;
            assert.equal(bijlagen.length, 1);
            revision++;
            await p.reload();
          }
        }
        if (mode === 'bevestig') {
          await p.clock.resume();
          await p.locator('button[value=publiceren]').click();
          await p.locator('button[name=delen][value=zonder]').waitFor();
          await rol('deelnemer');
          await bevestig(p, id, eerste, bijlagen, gedeeld());
          console.log(name, soort, timing, mode);
          continue;
        }
        if (mode !== 'zelfde rol') await rol('deelnemer');
        const before = gedeeld();
        // The stale manager form still has the optional field and old role.
        if (js && !(await raw(p).isVisible())) await source(p);
        await titel(p).fill(tweede.titel);
        await raw(p).fill(tweede.tekst);
        await klaar(p).fill(tweede.klaar_als);
        if (mode === 'conflict') {
          const q = await open(ctx, `/p/a/nieuw?werk=${id}`);
          await source(q);
          await raw(q).fill('Nieuwere versie in tweede tab');
          await handmatig(q, true);
          const current = await read(id);
          assert.equal(current.revisie, revision + 1);
          await q.close();
          const post = p.waitForResponse((response) => response.request().method() === 'POST');
          await saveButton(p).click();
          assert.equal((await post).status(), 409);
          await p.locator('button[name=herstel]').waitFor();
          assert.deepEqual(await read(id), current);
          for (let i = 0; i < 2; i++) {
            await p.reload();
            await p.locator('button[name=herstel]').waitFor();
            await check(p, id, revision, tweede);
            assert.match(await p.locator('.huidige').first().innerText(), /Nieuwere versie/);
            assert.deepEqual(snapshot((await cache(p, id)).data), tweede);
          }
          await p.clock.resume();
          await p.locator('button[name=herstel]').click();
          await saved(p);
          revision++;
        } else if (mode === 'herladen' || mode === 'voorbeeld') {
          if (mode === 'voorbeeld') {
            await p.clock.resume();
            await p.locator('button[value=voorbeeld]').click();
            await p.locator('.voorbeeld').waitFor();
            await check(p, id, revision, tweede);
            await p.clock.pauseAt((await p.evaluate(() => Date.now())) + 3000);
          }
          for (let i = 0; i < 2; i++) {
            await p.reload();
            await check(p, id, revision, tweede);
            assert.notEqual(await status(p).innerText(), 'Bewaard');
            assert.deepEqual(snapshot((await cache(p, id)).data), tweede);
            if (revision) assert.deepEqual(snapshot(await read(id)), eerste);
            else assert.equal((await b('GET', api(id))).status, 404);
          }
          await handmatig(p, js);
        } else if (mode === 'auto') {
          await p.clock.resume();
          await saved(p);
        } else await handmatig(p, js);
        revision++;
        for (let i = 0; i < 2; i++) {
          await p.reload();
          await saved(p);
          await check(p, id, revision, tweede);
          const current = await read(id);
          assert.equal(current.revisie, revision);
          assert.deepEqual(snapshot(current), tweede);
          assert.deepEqual(current.bijlagen, bijlagen);
          assert.equal((await b('GET', klad(id))).status, 404);
          assert.equal(await cache(p, id), undefined);
          assert.deepEqual(gedeeld(), before);
        }
        if (bijlagen.length) {
          const path = `${api(id)}/bijlagen/${bijlagen[0].id}`;
          for (const [role, code] of [
            ['beheerderA', 200],
            ['deelnemerA', 404],
          ]) {
            const res = await t.app.request(path, { headers: { cookie: t.cookies[role] } });
            assert.equal(res.status, code);
          }
        }
        if (js && !['auto', 'conflict', 'voorbeeld'].includes(mode)) await p.clock.resume();
        if (mode === 'voorbeeld') await p.clock.resume();
        await p.locator('button[value=publiceren]').click();
        await p.locator('button[name=delen][value=zonder]').waitFor();
        await bevestig(p, id, tweede, bijlagen, before);
        console.log(name, soort, timing, mode);
      } finally {
        await ctx.close();
        await rol('beheerder');
      }
    }
  }

  // A participant's personal draft keeps the SAM-112 route after promotion,
  // including when it has not yet been saved even once.
  for (const firstSave of [false, true]) {
    await rol('deelnemer');
    const ctx = await context('beheerderA');
    try {
      const p = await open(ctx, '/p/a/nieuw');
      const key = await werk(p);
      await pauzeer(p);
      await vul(p, inhoud('idee', 'persoonlijk'), true);
      if (firstSave) await handmatig(p, true);
      await rol('beheerder');
      const before = gedeeld();
      if (!firstSave) await p.reload();
      await p.clock.resume();
      if (!(await raw(p).isVisible())) await source(p);
      await raw(p).fill('Eigen concept na rolwijziging');
      await handmatig(p, true);
      const id = await werk(p);
      assert.match(new URL(p.url()).pathname, /^\/c\/[a-f0-9]{7}$/);
      assert.equal((await b('GET', klad(key))).body.id, id);
      assert.equal(
        (await b('GET', `/v1/persoonlijke-concepten/${id}`)).body.tekst,
        'Eigen concept na rolwijziging',
      );
      assert.equal((await b('GET', api(key))).status, 404);
      assert.deepEqual(gedeeld(), before);
    } finally {
      await ctx.close();
      await rol('beheerder');
    }
  }

  // A revoked kind or membership cannot fall through to a personal klad or
  // show the hidden work, even from a signed editor address or stale POST.
  for (const revoked of ['soort', 'lidmaatschap', 'beheerdersconcept']) {
    const ctx = await context('beheerderA');
    try {
      const p = await open(ctx, '/p/a/nieuw');
      p.on('dialog', (d) => d.accept());
      const data = inhoud(revoked === 'soort' ? 'plan' : 'idee', 'afgeschermd');
      await vul(p, data, true);
      await handmatig(p, true);
      const id = await werk(p);
      if (revoked === 'beheerdersconcept') {
        await p.locator('button[value=concept]').click();
        await p.locator('button[name=delen][value=zonder]').waitFor();
        await rol('deelnemer');
        const before = gedeeld();
        const response = p.waitForResponse(
          (r) => r.request().isNavigationRequest() && r.request().method() === 'POST',
        );
        await p.locator('button[name=delen][value=zonder]').click();
        assert.equal((await response).status(), 403);
        await p.locator('.pagina-formulier').waitFor();
        assert.deepEqual(snapshot(await read(id)), data);
        assert.equal(await klaar(p).inputValue(), data.klaar_als);
        assert.equal((await b('GET', klad(id))).status, 404);
        assert.deepEqual(gedeeld(), before);
        continue;
      }
      const current = await read(id);
      const q = await open(ctx, new URL(p.url()).pathname + new URL(p.url()).search);
      const lijst = await open(ctx, '/p/a');
      const hervat = lijst.locator(`a.overzichtslink[href*="?werk=${id}"]`);
      assert.ok(
        new URL(await hervat.getAttribute('href'), lijst.url()).searchParams.get('werkbewijs'),
      );
      await pauzeer(p);
      if (!(await raw(p).isVisible())) await source(p);
      await raw(p).fill('Lokale onbevestigde tekst');
      if (revoked === 'soort') await rol('deelnemer');
      else {
        assert.equal(
          (await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, { toegewezen_aan: null }))
            .status,
          200,
        );
        assert.equal((await t.owner('DELETE', lid)).status, 204);
      }
      const before = gedeeld();
      await hervat.click();
      assert.equal(await raw(lijst).count(), 0);
      await p.reload();
      assert.equal(await raw(p).count(), 0);
      assert.equal(await cache(p, id), undefined);
      await source(q);
      await raw(q).fill('Poging na intrekking');
      const post = q.waitForResponse((r) => r.request().method() === 'POST');
      await saveButton(q).click();
      assert.equal((await post).status(), 404);
      assert.equal((await b('GET', api(id))).status, 404);
      assert.equal((await b('GET', klad(id))).status, 404);
      assert.equal(
        (
          await b('POST', '/v1/werkversies', {
            ...inhoud('notitie', 'poging'),
            id,
            project: 'a',
            revisie: current.revisie,
            verzoek: randomUUID(),
          })
        ).status,
        404,
      );
      assert.deepEqual(gedeeld(), before);
      await rol('beheerder');
      assert.deepEqual(await read(id), current);
    } finally {
      await ctx.close();
      await rol('beheerder');
      if (revoked === 'lidmaatschap')
        assert.equal(
          (
            await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, {
              toegewezen_aan: t.people.beheerderA.id,
            })
          ).status,
          200,
        );
    }
  }
  // At revision zero a cached plan is the writer's only copy. If the role
  // no longer permits that kind, prevent a blank native save and retain the
  // original local copy until the writer can resume it with proper rights.
  const onbevoegd = await context('beheerderA');
  try {
    const p = await open(onbevoegd, '/p/a/nieuw');
    p.on('dialog', (d) => d.accept());
    const id = await werk(p);
    const data = inhoud('plan', 'onbewaard');
    await pauzeer(p);
    await vul(p, data, true);
    await rol('deelnemer');
    const before = gedeeld();
    await p.reload();
    assert.match(await status(p).innerText(), /met je huidige rechten niet worden hersteld/);
    assert.equal(await saveButton(p).isDisabled(), true);
    assert.equal(await p.locator('button[value=publiceren]').isDisabled(), true);
    const uiterlijk = () =>
      saveButton(p).evaluate((button) => {
        const stijl = getComputedStyle(button);
        return {
          kleur: stijl.color,
          achtergrond: stijl.backgroundColor,
          rand: stijl.borderColor,
          cursor: stijl.cursor,
          transform: stijl.transform,
        };
      });
    await uitgekleurd(saveButton(p));
    const disabled = await uiterlijk();
    assert.equal(disabled.cursor, 'default');
    assert.equal(disabled.transform, 'none');
    await saveButton(p).hover();
    await uitgekleurd(saveButton(p));
    assert.deepEqual(await uiterlijk(), disabled);
    assert.deepEqual(snapshot((await cache(p, id)).data), data);
    let posts = 0;
    p.on('request', (request) => {
      if (request.method() === 'POST') posts++;
    });
    await p.locator('form[data-bewaar]').evaluate((form) => form.requestSubmit());
    await p.waitForTimeout(100);
    assert.equal(posts, 0);
    assert.equal((await b('GET', api(id))).status, 404);
    assert.equal((await b('GET', klad(id))).status, 404);
    assert.deepEqual(gedeeld(), before);
    await rol('beheerder');
    await p.reload();
    await check(p, id, 0, data);
    await handmatig(p, true);
    assert.deepEqual(snapshot(await read(id)), data);
    assert.equal(await revisie(p), 1);
    assert.equal(await cache(p, id), undefined);
  } finally {
    await onbevoegd.close();
    await rol('beheerder');
  }
  // The writer's only copy can be a kind the current project role refuses.
  // Exercise the refusal before and after navigation, with or without a
  // confirmed work revision. No other write route may accept that snapshot.
  for (const bestaand of [false, true]) {
    for (const mode of [
      'herladen',
      'handmatig',
      'auto',
      'voorbeeld',
      'publiceren',
      'concept',
      'HTML',
      'HTML-voorbeeld',
      'conflict',
      'intrekking',
      'uitloggen',
      ...(bestaand ? ['bijlage'] : []),
    ]) {
      const js = !mode.startsWith('HTML');
      const ctx = await context('beheerderA', { javaScriptEnabled: js });
      try {
        const p = await open(ctx, '/p/a/nieuw');
        p.on('dialog', (d) => d.accept());
        if (js) await pauzeer(p);
        const id = await werk(p);
        const eerste = inhoud('notitie', 'bewaard');
        if (bestaand) {
          await vul(p, eerste, js);
          await handmatig(p, js);
          if (mode === 'bijlage' || mode === 'handmatig') await p.reload();
        }
        let revision = bestaand ? 1 : 0;
        let current = bestaand ? await read(id) : undefined;
        let plan = inhoud('plan', 'geweigerd');
        await vul(p, plan, js);
        if (mode === 'auto') {
          await p.locator('[data-editor-mode]').click();
          await p.locator('[data-field=text]').first().fill('Canvas tekst tijdens rolwisseling');
          plan.tekst = await raw(p).inputValue();
          assert.match(plan.tekst, /Canvas tekst tijdens rolwisseling/);
        }
        if (mode === 'bijlage') {
          await p.locator('.bijlagen-toevoegen summary').click();
          await p
            .locator('#bijlage-screenshot')
            .setInputFiles('scripts/fixtures/proef-screenshot.png');
        }
        const adres = await p.locator('form[data-bewaar]').evaluate((f) => f.action);
        await rol('deelnemer');
        let before = gedeeld();
        if (mode === 'herladen' || mode === 'intrekking' || mode === 'uitloggen') {
          await p.reload();
        } else {
          const response = p.waitForResponse((r) => r.request().method() === 'POST');
          if (mode === 'auto') await p.clock.resume();
          else if (['voorbeeld', 'publiceren', 'concept', 'HTML-voorbeeld'].includes(mode)) {
            if (js) await p.clock.resume();
            await p.locator(`button[value=${mode.replace('HTML-', '')}]`).click();
          } else if (mode === 'bijlage') {
            await p.clock.resume();
            await p.locator('button[formaction$="/bijlagen"]').click();
          } else await saveButton(p).click();
          assert.equal((await response).status(), 422);
          if (js && ['voorbeeld', 'publiceren', 'concept', 'bijlage'].includes(mode))
            await p.waitForFunction(
              () =>
                document.querySelector('form[data-bewaar-geblokkeerd]') &&
                !JSON.parse(document.querySelector('form[data-bewaar]').dataset.bewaar)
                  .teruggestuurd,
            );
        }
        await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
        assert.match(await status(p).innerText(), /met je huidige rechten niet worden hersteld/);
        await check(p, id, revision, plan);
        assert.equal(await titel(p).evaluate((el) => el.readOnly), true);
        assert.equal(await raw(p).evaluate((el) => el.readOnly), true);
        assert.equal(await klaar(p).evaluate((el) => el.readOnly), true);
        assert.equal(await soortveld(p).evaluate((el) => el.inert), true);
        assert.equal(await p.locator('[data-pagina-editor]').isVisible(), false);
        assert.equal(await p.locator('button[value=voorbeeld]').isDisabled(), true);
        assert.equal(await p.locator('button[value=publiceren]').isDisabled(), true);
        const apiOngewijzigd = async () => {
          if (current) assert.deepEqual(await read(id), current);
          else assert.equal((await b('GET', api(id))).status, 404);
          assert.equal((await b('GET', klad(id))).status, 404);
          assert.deepEqual(gedeeld(), before);
        };
        await apiOngewijzigd();
        if (js) {
          assert.equal(await saveButton(p).isDisabled(), true);
          if (bestaand && (await p.locator('#bijlage-screenshot').count())) {
            assert.equal(await p.locator('#bijlage-screenshot').isDisabled(), true);
            const dt = await p.evaluateHandle(() => {
              const dt = new DataTransfer();
              dt.items.add(new File(['x'], 'proef.png', { type: 'image/png' }));
              return dt;
            });
            await p.locator('body').dispatchEvent('dragenter', { dataTransfer: dt });
            assert.equal(await p.locator('.afbeelding-drop-overlay').isVisible(), false);
            await dt.dispose();
          }
          const copy = await cache(p, id);
          assert.equal(copy.id, id);
          assert.equal(copy.revisie, revision);
          assert.deepEqual(snapshot(copy.data), plan);
          assert.equal(copy.pending, undefined);
          let posts = 0;
          p.on('request', (r) => {
            if (r.method() === 'POST') posts++;
          });
          // Real typing cannot change any displayed value, even in a stale
          // canvas or source mode. A native submit is refused as well.
          await titel(p).focus();
          await p.keyboard.type('Onmogelijke correctie');
          await p.keyboard.press(
            name === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab',
          );
          assert.equal(await raw(p).evaluate((el) => el === document.activeElement), true);
          await raw(p).focus();
          await p.keyboard.type('Nog een correctie');
          await p.locator('form[data-bewaar]').evaluate((form) => form.requestSubmit());
          await check(p, id, revision, plan);
          for (let i = 0; i < 2; i++) {
            await p.reload();
            await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
            await check(p, id, revision, plan);
            assert.deepEqual(snapshot((await cache(p, id)).data), plan);
          }
          assert.equal(posts, 0);
          await apiOngewijzigd();
        } else {
          // The native retry POST submits that same kind, even with no JS.
          const response = p.waitForResponse((r) => r.request().method() === 'POST');
          await saveButton(p).click();
          assert.equal((await response).status(), 422);
          await check(p, id, revision, plan);
          await apiOngewijzigd();
        }
        if (mode === 'intrekking' || mode === 'uitloggen') {
          if (mode === 'intrekking') {
            await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, { toegewezen_aan: null });
            assert.equal((await t.owner('DELETE', lid)).status, 204);
            const response = await p.reload();
            assert.equal(response.status(), 404);
            assert.equal(await raw(p).count(), 0);
          } else {
            await logUit(p);
          }
          assert.equal(await cache(p, id), undefined);
          await rol('beheerder');
          await p.goto(adres);
          assert.equal(await titel(p).inputValue(), current?.titel ?? '');
          assert.equal(await raw(p).inputValue(), current?.tekst ?? '');
          if (current) assert.deepEqual(await read(id), current);
          else assert.equal((await b('GET', api(id))).status, 404);
          assert.equal((await b('GET', klad(id))).status, 404);
          console.log(name, 'geweigerde soort', bestaand, mode);
          continue;
        }
        if (mode === 'conflict') {
          const q = await open(ctx, new URL(adres).pathname + new URL(adres).search);
          await pauzeer(q);
          await source(q);
          await soortveld(q).selectOption('idee');
          await titel(q).fill('Titel tweede tab');
          await raw(q).fill('Tekst tweede tab');
          await handmatig(q, true);
          current = await read(id);
          assert.equal(current.revisie, revision + 1);
          await q.close();
          await p.reload();
          await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
          await check(p, id, revision, plan);
          assert.deepEqual(snapshot((await cache(p, id)).data), plan);
          await apiOngewijzigd();
        }
        await apiOngewijzigd();
        await rol('beheerder');
        const naRol = gedeeld();
        assert.equal(naRol[2].at(-1).soort, 'lid.rol_gewijzigd');
        assert.deepEqual(
          naRol.map((rows, i) => (i === 2 ? rows.slice(0, -1) : rows)),
          before,
        );
        before = naRol;
        if (js) {
          // The visible retry uses a freshly authorized GET; ordinary reload
          // is also exercised by the 'herladen' case.
          if (mode === 'herladen') await p.reload();
          else await p.locator('[data-bewaar-opnieuw]').click();
          await p.locator('form[data-bewaar]:not([data-bewaar-geblokkeerd])').waitFor();
          await check(p, id, revision, plan);
          assert.equal(await titel(p).evaluate((el) => el.readOnly), false);
          if (mode === 'conflict') {
            await p.locator('button[name=herstel]').waitFor();
            assert.match(await p.locator('.huidige').first().innerText(), /tweede tab/);
            await p.clock.resume();
            await p.locator('button[name=herstel]').click();
            revision++;
          } else {
            if (bestaand && mode === 'handmatig') {
              plan = inhoud('idee', 'correctie na rolherstel');
              await vul(p, plan, true);
            }
            await handmatig(p, true);
          }
        } else await handmatig(p, false);
        revision++;
        await saved(p);
        for (let i = 0; i < 2; i++) {
          await p.reload();
          await saved(p);
          await check(p, id, revision, plan);
          assert.deepEqual(snapshot(await read(id)), plan);
          assert.equal(await cache(p, id), undefined);
          assert.equal((await b('GET', klad(id))).status, 404);
          assert.deepEqual(gedeeld(), before);
        }
        if (js) await p.clock.resume();
        await p.locator('button[value=publiceren]').click();
        await p.locator('button[name=delen][value=zonder]').waitFor();
        await bevestig(p, id, plan, current?.bijlagen ?? [], before);
        console.log(name, 'geweigerde soort', bestaand, mode);
      } finally {
        await ctx.close();
        await rol('beheerder');
        if (mode === 'intrekking')
          await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, {
            toegewezen_aan: t.people.beheerderA.id,
          });
      }
    }
  }

  // A lost save response leaves the provisional proof in the tab. Once
  // that plan exists and the role can no longer read it, the old proof must
  // not grant a recovery route, even for revision zero.
  const verloren = await context('beheerderA');
  try {
    const p = await open(verloren, '/p/a/nieuw');
    p.on('dialog', (d) => d.accept());
    await pauzeer(p);
    const id = await werk(p);
    const data = inhoud('plan', 'verloren antwoord');
    await vul(p, data, true);
    const action = await p.locator('form[data-bewaar]').evaluate((form) => form.action);
    await p.route(
      action,
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort();
      },
      { times: 1 },
    );
    await saveButton(p).click();
    await p.locator('[data-bewaar-opnieuw]').waitFor();
    const current = await read(id);
    assert.deepEqual(snapshot(current), data);
    assert.equal((await cache(p, id)).revisie, 0);
    await rol('deelnemer');
    const before = gedeeld();
    const refused = p.waitForResponse((r) => r.request().method() === 'POST');
    await p.locator('[data-bewaar-opnieuw]').click();
    assert.equal((await refused).status(), 404);
    await p.waitForFunction(
      () => !Object.keys(sessionStorage).some((key) => key.startsWith('camp-werk:')),
    );
    const loaded = await p.reload();
    assert.equal(loaded.status(), 404);
    assert.equal(await raw(p).count(), 0);
    assert.equal(await cache(p, id), undefined);
    const hidden = await b('GET', api(id));
    const unknownId = randomUUID();
    assert.equal(hidden.status, 404);
    assert.equal((await b('GET', api(unknownId))).status, 404);
    assert.equal(
      hidden.body.error.replace(id, unknownId),
      (await b('GET', api(unknownId))).body.error,
    );
    assert.equal((await b('GET', klad(id))).status, 404);
    // Another participant cannot use this writer's original proof or submit
    // a different work ID with it to obtain a recoverable editor response.
    for (const [cookie, workId] of [
      [t.cookies.deelnemerA, id],
      [t.cookies.beheerderA, unknownId],
    ]) {
      for (const pathname of ['/p/a/nieuw', '/p/a/voorbeeld']) {
        const url = new URL(action);
        url.pathname = pathname;
        const refused = await t.app.request(url.pathname + url.search, {
          method: 'POST',
          headers: {
            cookie,
            origin: PUBLIC_URL,
            'content-type': 'application/x-www-form-urlencoded',
            accept: 'application/json',
          },
          body: new URLSearchParams({ ...data, werk: workId, revisie: '0', verzoek: randomUUID() }),
        });
        assert.equal(refused.status, 404);
        assert.doesNotMatch(await refused.text(), /soortGeweigerd|verloren antwoord/);
      }
    }
    assert.deepEqual(gedeeld(), before);
    await rol('beheerder');
    assert.deepEqual(await read(id), current);
  } finally {
    await verloren.close();
    await rol('beheerder');
  }

  // A 200 acknowledging a different snapshot must leave the original
  // request and newest text recoverable until that exact save is confirmed.
  const ctx = await context('beheerderA');
  try {
    const p = await open(ctx, '/p/a/nieuw');
    const id = await werk(p);
    const data = inhoud('idee', 'bewaarantwoord');
    await pauzeer(p);
    await vul(p, data, true);
    const action = await p.locator('form[data-bewaar]').evaluate((form) => form.action);
    await p.route(
      action,
      async (route) => {
        const response = await route.fetch();
        const result = await response.json();
        await route.fulfill({
          response,
          json: { ...result, data: { ...result.data, klaar_als: '' } },
        });
      },
      { times: 1 },
    );
    const before = gedeeld();
    await saveButton(p).click();
    await p.locator('[data-bewaar-opnieuw]').waitFor();
    assert.notEqual(await status(p).innerText(), 'Bewaard');
    assert.equal(await revisie(p), 0);
    const copy = await cache(p, id);
    assert.deepEqual(snapshot(copy.data), data);
    assert.deepEqual(snapshot(copy.pending.data), data);
    const current = await read(id);
    assert.equal(current.bevestigdVerzoek, copy.pending.verzoek);
    assert.deepEqual(snapshot(current), data);
    await p.locator('[data-bewaar-opnieuw]').click();
    await saved(p);
    await check(p, id, 1, data);
    assert.deepEqual(await read(id), current);
    assert.equal(await cache(p, id), undefined);
    assert.deepEqual(gedeeld(), before);
  } finally {
    await ctx.close();
  }
  console.log(
    `${name}: rolwijziging, privéwerk en auteursroute, intrekking en deelbevestiging gecontroleerd`,
  );
  await verifieerHerstelNaRolwisseling({ t, context, open, name });
}

export async function verifieerRolLayout({
  t,
  page,
  resumeKey,
  longTitle,
  gate,
  base,
  label,
  publiceerLabel,
}) {
  const link = page.locator(`a.overzichtslink[href*="?werk=${resumeKey}"]`);
  assert.equal(await link.locator('.overzichtstitel').innerText(), longTitle);
  assert.match(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), /none/);
  // The full list is measured above the screenshot; capture its focused row
  // and surrounding viewport even when the accumulated fixture is very tall.
  await gate(page, `${label}-hervatten`, link, false);
  assert.match(
    await link.evaluate(
      (el) => getComputedStyle(el.querySelector('.overzichtstitel')).textDecorationLine,
    ),
    /none/,
  );
  assert.equal(
    await link.evaluate((el) => getComputedStyle(el, '::after').borderTopStyle),
    'solid',
  );
  assert.ok((await link.boundingBox()).height >= 44);
  assert.notEqual(await link.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
  const target = await link.getAttribute('href');
  await page.keyboard.press('Enter');
  assert.ok(new URL(target, base).searchParams.get('werkbewijs'));
  await page.waitForURL(base + target);

  assert.equal(await werk(page), resumeKey);
  const lid = `/v1/projecten/a/leden/${t.people.beheerderA.id}`;
  assert.equal((await t.owner('PUT', lid, { rol: 'deelnemer' })).status, 200);
  try {
    await page.reload();
    assert.equal(await werk(page), resumeKey);
    assert.equal(await page.locator('button[value=concept]').count(), 0);
    assert.equal(await page.locator('button[value=publiceren]').innerText(), publiceerLabel);
    await gate(page, `${label}-rolwisseling`, saveButton(page));
  } finally {
    assert.equal((await t.owner('PUT', lid, { rol: 'beheerder' })).status, 200);
  }
}

// Use a separate tab so the frozen debounce clock and denied editor cannot
// interfere with the remaining layout cases in the caller.
export async function verifieerGeweigerdeSoortLayout({ t, page, gate, base, label }) {
  const p = await page.context().newPage();
  const lid = `/v1/projecten/a/leden/${t.people.beheerderA.id}`;
  try {
    await p.goto(base + '/p/a/nieuw');
    p.on('dialog', (d) => d.accept());
    await pauzeer(p);
    const data = inhoud('plan', 'lange titel van de eigen versie');
    const id = await werk(p);
    await vul(p, data, true);
    assert.equal((await t.owner('PUT', lid, { rol: 'deelnemer' })).status, 200);
    const post = p.waitForResponse((r) => r.request().method() === 'POST');
    await saveButton(p).click();
    assert.equal((await post).status(), 422);
    await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
    await check(p, id, 0, data);
    assert.equal(await saveButton(p).isDisabled(), true);
    await titel(p).focus();
    const webkit = p.context().browser()?.browserType().name() === 'webkit';
    await p.keyboard.press(webkit && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
    assert.equal(await raw(p).evaluate((el) => el === document.activeElement), true);
    await gate(p, `${label}-soort-geweigerd`, p.locator('[data-bewaar-opnieuw]'));
    await p.reload();
    await p.locator('form[data-bewaar-geblokkeerd]').waitFor();
    await check(p, id, 0, data);
    assert.equal(await raw(p).evaluate((el) => el.readOnly), true);
    assert.equal(await soortveld(p).evaluate((el) => el.inert), true);
    await gate(p, `${label}-soort-herladen`, p.locator('[data-bewaar-opnieuw]'));
  } finally {
    assert.equal((await t.owner('PUT', lid, { rol: 'beheerder' })).status, 200);
    await p.close();
  }
  await verifieerGeweigerdHerstelLayout({ t, page, gate, base, label });
}
