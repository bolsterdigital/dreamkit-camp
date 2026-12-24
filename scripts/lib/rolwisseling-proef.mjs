import assert from 'node:assert/strict';
import { PUBLIC_URL } from '../../src/testing.ts';
import { raw, saved, saveButton, source } from './pagina-bewaarproef.mjs';

export const werk = (p) => p.locator('[name=werk]').inputValue();
export const revisie = async (p) => Number(await p.locator('[name=revisie]').inputValue());
export const klaar = (p) => p.locator('#pagina-klaar-als');
export const titel = (p) => p.locator('#pagina-titel');
export const soortveld = (p) => p.locator('#pagina-soort');
export const inhoud = (soort, versie) => ({
  soort,
  titel: `Titel ${versie}`,
  tekst: `Markdown ${versie}  \n**Eigen tekst**`,
  klaar_als: `Doel ${versie}  \nVolgende regel`,
});
export const snapshot = ({ soort, titel, tekst, klaar_als }) => ({
  soort,
  titel,
  tekst,
  klaar_als,
});
export async function vul(p, data, js) {
  if (js && !(await raw(p).isVisible())) await source(p);
  await titel(p).fill(data.titel);
  await raw(p).fill(data.tekst);
  if (await klaar(p).count()) {
    await soortveld(p).selectOption('plan');
    await klaar(p).fill(data.klaar_als);
  }
  await soortveld(p).selectOption(data.soort);
}
export async function check(p, id, revision, data) {
  assert.equal(await werk(p), id);
  assert.equal(await revisie(p), revision);
  assert.equal(await soortveld(p).inputValue(), data.soort);
  assert.equal(await titel(p).inputValue(), data.titel);
  assert.equal(await raw(p).inputValue(), data.tekst);
  assert.equal(await klaar(p).inputValue(), data.klaar_als);
}
export function cache(p, id) {
  return p.evaluate(
    (id) =>
      Object.keys(sessionStorage)
        .filter((key) => key.startsWith('camp-werk:'))
        .map((key) => JSON.parse(sessionStorage.getItem(key)))
        .find((copy) => copy.id === id),
    id,
  );
}
export async function handmatig(p, js) {
  if (js) await saveButton(p).click();
  else await Promise.all([p.waitForNavigation(), saveButton(p).click()]);
  await saved(p);
}
export async function pauzeer(p) {
  await p.clock.install();
  await p.clock.pauseAt((await p.evaluate(() => Date.now())) + 3000);
}

export function rolwisselingProef(t) {
  const b = t.asBeheerderA;
  const lid = `/v1/projecten/a/leden/${t.people.beheerderA.id}`;
  const rol = async (rol) => assert.equal((await t.owner('PUT', lid, { rol })).status, 200);
  const api = (id) => `/v1/werkversies/${id}`;
  const klad = (id) => `/v1/persoonlijke-concepten/klad?project=a&sleutel=${id}`;
  const read = async (id) => {
    const result = await b('GET', api(id));
    assert.equal(result.status, 200);
    return result.body;
  };
  const gedeeld = () =>
    [
      'paginas',
      'pagina_versies',
      'gebeurtenissen',
      'inboxitems',
      'mails',
      'mail_gebeurtenissen',
    ].map((table) => t.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const bevestig = async (p, id, data, bijlagen, before) => {
    const current = await read(id);
    assert.deepEqual(snapshot(current), data);
    assert.deepEqual(current.bijlagen, bijlagen);
    assert.deepEqual(gedeeld(), before);
    const sent = p.waitForRequest((r) => r.isNavigationRequest() && r.method() === 'POST');
    await p.locator('button[name=delen][value=zonder]').click();
    await p.waitForURL(/\/b\/[a-f0-9]{7}$/);
    const sharedId = new URL(p.url()).pathname.slice(3);
    const shared = await b('GET', `/v1/paginas/${sharedId}`);
    assert.equal(shared.status, 200);
    assert.deepEqual(snapshot(shared.body), data);
    assert.equal(shared.body.bijlagen.length, bijlagen.length);
    assert.equal((await read(id)).gedeeld_id, sharedId);
    assert.equal((await b('GET', klad(id))).status, 404);
    const after = gedeeld();
    assert.equal(after[0].length, before[0].length + 1);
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
    assert.equal(replay.headers.get('location'), `/b/${sharedId}`);
    assert.deepEqual(gedeeld(), after);
    assert.equal(
      (
        await p.evaluate(() =>
          Object.keys(sessionStorage).filter((key) => key.startsWith('camp-werk:')),
        )
      ).length,
      0,
    );
  };
  return { b, lid, rol, api, klad, read, gedeeld, bevestig };
}
