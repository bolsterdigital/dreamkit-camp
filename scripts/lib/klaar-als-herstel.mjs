import assert from 'node:assert/strict';
import { PUBLIC_URL } from '../../src/testing.ts';
import { publish, raw, saved, saveButton, source, status } from './pagina-bewaarproef.mjs';

export async function verifieerKlaarAls({ t, context, open, name, count }) {
  const read = async (path) => {
    const response = await t.asBeheerderA('GET', path);
    assert.equal(response.status, 200);
    return response.body;
  };
  for (const soort of ['notitie', 'idee', 'plan']) {
    for (const conflict of [false, true]) {
      for (const wijzigTekst of [false, true]) {
        const ctx = await context('beheerderA');
        try {
          const nieuw = await open(ctx, '/p/a/nieuw');
          await source(nieuw);
          await nieuw.locator('#pagina-soort').selectOption('plan');
          await nieuw.locator('#pagina-titel').fill('Schrijfproef');
          await raw(nieuw).fill('Vooraf');
          await nieuw.locator('#pagina-klaar-als').fill('Doel A');
          await nieuw.locator('#pagina-soort').selectOption(soort);
          await saveButton(nieuw).click();
          await saved(nieuw);
          const pagina = await publish(nieuw);
          await nieuw.close();
          const api = '/v1/paginas/' + pagina;
          const origineel = await read(api);
          assert.equal(origineel.klaar_als, 'Doel A');
          assert.equal(origineel.soort, soort);
          const voor = count();
          const edit = '/b/' + pagina + '/bewerken';
          const p = await open(ctx, edit);
          p.on('dialog', (d) => d.accept());
          const field = p.locator('#pagina-klaar-als');
          const herstel = p.locator('button[name=herstel]');
          const id = () => p.locator('[name=werk]').inputValue();
          const rev = async () => Number(await p.locator('[name=revisie]').inputValue());
          const eigenId = await id();
          const q = conflict ? await open(ctx, edit) : p;
          await q.locator('#pagina-klaar-als').fill('');
          await saveButton(q).click();
          await saved(q);
          const werk = await q.locator('[name=werk]').inputValue();
          if (conflict) await q.close();
          const pad = '/v1/werkversies/' + werk;
          const leeg = await read(pad);
          assert.equal(leeg.klaar_als, '');
          assert.equal(leeg.tekst, 'Vooraf');
          assert.equal(leeg.revisie, 1);
          await p.clock.install();
          await p.clock.pauseAt((await p.evaluate(() => Date.now())) + 3000);
          const klaar = '**Doel B**  \nEigen nieuwe tekst';
          const tekst = wijzigTekst ? 'Andere *tekst*  \nTweede regel' : 'Vooraf';
          if (wijzigTekst) {
            await source(p);
            await raw(p).fill(tekst);
          }
          await field.fill(klaar);
          if (conflict) {
            const response = p.waitForResponse((r) => r.request().method() === 'POST');
            await saveButton(p).click();
            assert.equal((await response).status(), 409);
            await herstel.waitFor();
          }
          for (const bewaard of [false, true]) {
            for (let i = 0; i < 2; i++) {
              await p.reload();
              assert.ok(await field.isVisible());
              assert.equal(await field.inputValue(), klaar);
              assert.equal(await raw(p).inputValue(), tekst);
              assert.equal(await id(), bewaard ? werk : eigenId);
              assert.equal(await rev(), bewaard ? 2 : conflict ? 0 : 1);
              assert.equal(await herstel.isVisible(), conflict && !bewaard);
              if (conflict && !bewaard)
                assert.match(await p.locator('[data-bewaarconflict]').innerText(), /Vooraf/);
              assert.equal((await status(p).innerText()) === 'Bewaard', bewaard);
              const kopie = await p.evaluate(() =>
                Object.keys(sessionStorage)
                  .filter((k) => k.startsWith('camp-werk:'))
                  .map((k) => JSON.parse(sessionStorage.getItem(k))),
              );
              assert.equal(kopie.length, bewaard ? 0 : 1);
              if (!bewaard) {
                assert.equal(kopie[0].data.klaar_als, klaar);
                assert.equal(kopie[0].data.tekst, tekst);
                assert.deepEqual(await read(pad), leeg);
              } else {
                const versie = await read(pad);
                assert.equal(versie.revisie, 2);
                assert.equal(versie.tekst, tekst);
                assert.equal(versie.klaar_als, klaar);
              }
              assert.deepEqual(await read(api), origineel);
              assert.deepEqual(count(), voor);
            }
            if (!bewaard) {
              await (conflict ? herstel : saveButton(p)).click();
              await saved(p);
              await p.clock.resume();
            }
          }
          const sent = p.waitForRequest(
            (r) =>
              r.isNavigationRequest() &&
              r.method() === 'POST' &&
              new URLSearchParams(r.postData()).has('delen'),
          );
          assert.equal(await publish(p), pagina);
          const na = count();
          assert.equal(na[1], voor[1] + 1);
          const gedeeld = await read(api);
          assert.equal(gedeeld.tekst, tekst);
          assert.equal(gedeeld.klaar_als, klaar);
          assert.equal((await read(pad)).gedeeld_id, pagina);
          const request = await sent;
          const url = new URL(request.url());
          const replay = await t.app.request(url.pathname + url.search, {
            method: 'POST',
            headers: {
              cookie: t.cookies.beheerderA,
              origin: PUBLIC_URL,
              'content-type': 'application/x-www-form-urlencoded',
            },
            body: request.postData(),
          });
          assert.equal(replay.status, 303);
          assert.equal(replay.headers.get('location'), '/b/' + pagina);
          assert.deepEqual(await read(api), gedeeld);
          assert.deepEqual(count(), na);
          console.log(
            name,
            soort,
            conflict ? '409' : 'zelfde tab',
            wijzigTekst ? 'beide velden' : 'Klaar als',
          );
        } finally {
          await ctx.close();
        }
      }
    }
  }
}
