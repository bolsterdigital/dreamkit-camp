import assert from 'node:assert/strict';
import { source, saved, saveButton } from './pagina-bewaarproef.mjs';

export async function deelherstel(t, base, ctx, script, prive, stap) {
  const { beheerderA, deelnemerA, deelnemerB } = t.people;
  const ask = prive ? t.asDeelnemerA : t.asBeheerderA;
  const lezer = prive ? beheerderA.id : deelnemerA.id;
  const verwacht = {
    titel: 'Eerste titel',
    tekst: 'Mijn eerste tekst',
    soort: prive ? 'idee' : 'plan',
    ...(!prive && { klaar_als: 'Eerste doel' }),
  };
  const oud = { modus: 'personen', lezers: [lezer, deelnemerB.id].sort((a, b) => a - b) };
  const made = await ask('POST', prive ? '/v1/persoonlijke-concepten' : '/v1/paginas', {
    project: 'a',
    ...verwacht,
    ...(!prive && {
      titel: 'Gedeelde titel',
      tekst: 'Gedeelde tekst',
      status: 'gepubliceerd',
      publiek: oud,
    }),
  });
  assert.equal(made.status, 201);
  const id = made.body.id;
  const edit = base + (prive ? '/c/' + id : '/b/' + id + '/bewerken');
  const one = await ctx.newPage();
  one.setDefaultTimeout(7500);
  one.on('dialog', (d) => d.accept());
  const start = async () => {
    await one.click(
      prive ? 'button[name=prive][value=delen]' : 'button[name=werkactie][value=publiceren]',
    );
    await one.check('[name=deelmodus][value=personen]');
    await one.check('[name=lezers][value="' + lezer + '"]');
    await one.uncheck('[name=lezers][value="' + deelnemerB.id + '"]');
  };
  await one.goto(edit);
  if (!prive) {
    if (script) await source(one);
    await one.fill('#pagina-titel', verwacht.titel);
    await one.fill('#pagina-tekst', verwacht.tekst);
  }
  await start();
  const api = prive
    ? '/v1/persoonlijke-concepten/' + id
    : '/v1/werkversies/' + (await one.inputValue('[name=werk]'));
  const read = async () => (await ask('GET', api)).body;
  const next = () => one.click('button[value=lezers]');
  const notify = () => one.check('[name=bericht_aan][value="' + lezer + '"]');
  if (stap === 'bevestigd') {
    await next();
    if (prive) await notify();
  }
  const inbox = () => t.db.prepare('select count(*) as n from inboxitems').get().n;
  const voor = inbox();
  const controle = async () => {
    assert.equal(inbox(), voor);
    if (prive) assert.equal((await read()).gedeeld_id, null);
    else {
      const b = (await t.asDeelnemerB('GET', '/v1/paginas/' + id)).body;
      assert.deepEqual(b.publiek, oud);
      assert.equal(b.titel, 'Gedeelde titel');
    }
  };
  const two = await ctx.newPage();
  await two.goto(edit);
  if (script) await source(two);
  await two.fill('#pagina-titel', 'Andere titel');
  await two.fill('#pagina-tekst', 'Andere tekst');
  if (!prive) await two.fill('#pagina-klaar-als', 'Ander doel');
  else await two.selectOption('#pagina-soort', 'notitie');
  await saveButton(two).click();
  if (script) await saved(two);
  await two.close();
  const tweede = await read();
  assert.equal(tweede.tekst, 'Andere tekst');
  const [response] = await Promise.all([
    one.waitForResponse((r) => r.request().method() === 'POST'),
    one.click('button[value=' + stap + ']'),
  ]);
  assert.equal(response.status(), 409);
  await one.waitForSelector('button[name=herstel]');
  assert.equal(await one.inputValue('#pagina-titel'), verwacht.titel);
  assert.equal(await one.inputValue('#pagina-tekst'), verwacht.tekst);
  assert.match((await one.locator('.huidige').allTextContents()).join(' '), /Andere tekst/);
  await controle();
  await one.click('button[name=herstel]');
  await assertEventually(async () => (await read()).revisie > tweede.revisie);
  const restored = await read();
  for (const [key, value] of Object.entries(verwacht)) assert.equal(restored[key], value, key);
  await controle();
  await one.goto(edit);
  await start();
  await next();
  if (prive) await notify();
  await controle();
  await one.click('button[value=bevestigd]');
  await one.waitForURL(/\/b\/[a-f0-9]{7}$/);
  const path = '/v1/paginas/' + new URL(one.url()).pathname.slice(3);
  assert.deepEqual((await ask('GET', path)).body.publiek, { modus: 'personen', lezers: [lezer] });
  assert.equal((await t.asDeelnemerB('GET', path)).status, 404);
  if (prive) assert.ok(inbox() > voor);
  await one.close();
  console.log('deelherstel', script, prive, stap);
}
async function assertEventually(check) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 75));
  }
  assert.fail('Herstel niet bewaard');
}
