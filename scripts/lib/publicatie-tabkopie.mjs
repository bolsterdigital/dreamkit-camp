import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { raw, saveButton, saved, source, status } from './pagina-bewaarproef.mjs';

const project = 'publicatieproef';
const nieuwPad = `/p/${project}/nieuw`;
const workId = (page) => page.locator('[name=werk]').inputValue();
const done = (page) => page.locator('#pagina-klaar-als');
const cacheKey = (page, suffix) =>
  page.evaluate(
    ({ project, suffix }) => `camp-werk:${document.body.dataset.campPersoon}:${project}:${suffix}`,
    { project, suffix },
  );
const cache = (page, key) => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), key);
const recovery = (page) => page.locator('button[name=herstel]');
const imageBlock = (id) => `\`\`\`samen:afbeelding\nbijlage: ${id}\nbeschrijving: proef\n\`\`\``;

async function confirmation(page, value = 'publiceren') {
  await Promise.all([
    page.waitForNavigation(),
    page.locator(`.pagina-formulier button[value=${value}]`).click(),
  ]);
  await page.locator('button[name=delen][value=zonder]').waitFor();
}

export async function verifieerPublicatieTabkopie({ t, context, open, base, name, output }) {
  const b = t.asBeheerderA;
  // Keep the other browser proof's project overview and tab order intact.
  assert.equal(
    (await t.owner('POST', '/v1/projecten', { slug: project, naam: 'Publicatieproef' })).status,
    201,
  );
  for (const [person, role] of [
    [t.people.beheerderA, 'beheerder'],
    [t.people.deelnemerA, 'deelnemer'],
    [t.people.deelnemerB, 'beheerder'],
  ])
    assert.equal(
      (await t.owner('PUT', `/v1/projecten/${project}/leden/${person.id}`, { rol: role })).status,
      200,
    );
  const prep = async (status = 'gepubliceerd') => {
    const res = await b('POST', '/v1/paginas', {
      project,
      soort: 'plan',
      titel: 'Schrijfproef',
      tekst: 'Vooraf',
      status,
    });
    assert.equal(res.status, 201);
    return res.body;
  };
  const lid = `/v1/projecten/${project}/leden/${t.people.deelnemerB.id}`;
  try {
    for (const variant of [
      'direct',
      'na-revisie',
      'na-bewaren',
      'beheerdersconcept',
      'annuleren',
    ]) {
      const bron = await prep(variant === 'beheerdersconcept' ? 'concept' : 'gepubliceerd');
      const edit = `/b/${bron.id}/bewerken`;
      const api = `/v1/paginas/${bron.id}`;
      const ctx = await context('beheerderA');
      const page = await open(ctx, edit);
      const key = await cacheKey(page, `bron:${edit}`);
      await source(page);
      if (variant === 'na-revisie') {
        await raw(page).fill('Versie A');
        await saveButton(page).click();
        await saved(page);
      }
      await raw(page).fill('Versie B');
      await done(page).fill('Criterium B');
      if (variant === 'na-bewaren') {
        await saveButton(page).click();
        await saved(page);
        assert.equal(await cache(page, key), null);
      } else {
        const local = await cache(page, key);
        assert.equal(local.revisie, variant === 'na-revisie' ? 1 : 0);
        assert.deepEqual(local.data, {
          titel: 'Schrijfproef',
          tekst: 'Versie B',
          klaar_als: 'Criterium B',
        });
      }
      await confirmation(page);
      assert.equal(await cache(page, key), null, variant);
      const cancel = variant === 'annuleren';
      await page.locator(`button[name=delen][value=${cancel ? 'annuleren' : 'zonder'}]`).click();
      if (cancel) {
        await page.locator('form[data-bewaar]').waitFor();
        assert.equal(await raw(page).inputValue(), 'Versie B');
        assert.equal(await done(page).inputValue(), 'Criterium B');
        assert.equal(await status(page).innerText(), 'Bewaard');
        assert.equal(await recovery(page).count(), 0);
        assert.equal((await b('GET', api)).body.tekst, 'Vooraf');
        const priv = (await b('GET', `/v1/werkversies/${await workId(page)}`)).body;
        assert.equal(priv.tekst, 'Versie B');
        assert.equal(priv.klaar_als, 'Criterium B');
      } else {
        await page.waitForURL(new URL(`/b/${bron.id}`, base).href);
        const shared = (await t.asDeelnemerA('GET', api)).body;
        assert.equal(shared.tekst, 'Versie B');
        assert.equal(shared.klaar_als, 'Criterium B');
        assert.equal(shared.status, 'gepubliceerd');
        assert.equal(await cache(page, key), null);
        assert.equal(
          (
            await t.asDeelnemerB('PATCH', api, {
              tekst: 'Nieuwere versie C',
              klaar_als: 'Criterium C',
            })
          ).status,
          200,
        );
        await page.goto(base + edit);
        assert.equal(await raw(page).inputValue(), 'Nieuwere versie C');
        assert.equal(await done(page).inputValue(), 'Criterium C');
        assert.equal(await recovery(page).count(), 0);
        assert.equal(await status(page).innerText(), 'Nog niet opgeslagen');
        assert.equal(await cache(page, key), null);
      }
      await page.screenshot({
        path: `${output}/${name}-publicatie-${variant}.png`,
        fullPage: true,
      });
      await ctx.close();
    }
  } finally {
    await t.owner('DELETE', lid);
  }

  // Publishing renumbers private attachments in both Markdown fields. Opening
  // the source again must use the shared IDs and render the actual images.
  const bron = await prep();
  const edit = `/b/${bron.id}/bewerken`;
  const api = `/v1/paginas/${bron.id}`;
  const ctx = await context('beheerderA');
  const page = await open(ctx, edit);
  const key = await cacheKey(page, `bron:${edit}`);
  await source(page);
  await raw(page).fill('Versie A');
  await saveButton(page).click();
  await saved(page);
  await page.reload();
  await page.locator('.bijlagen-toevoegen summary').click();
  await page.locator('#bijlage-screenshot').setInputFiles('scripts/fixtures/proef-screenshot.png');
  await Promise.all([
    page.waitForNavigation(),
    page.locator('button[formaction$="/bijlagen"]').click(),
  ]);
  const old = (await b('GET', `/v1/werkversies/${await workId(page)}`)).body.bijlagen[0];
  await source(page);
  await raw(page).fill('Versie B\n\n' + imageBlock(old.id));
  await done(page).fill(imageBlock(old.id));
  assert.equal((await cache(page, key)).data.klaar_als, imageBlock(old.id));
  await confirmation(page);
  assert.equal(await cache(page, key), null);
  await page.locator('button[name=delen][value=zonder]').click();
  await page.waitForURL(new URL(`/b/${bron.id}`, base).href);
  const shared = (await t.asDeelnemerA('GET', api)).body;
  assert.equal(shared.bijlagen.length, 1);
  const id = shared.bijlagen[0].id;
  assert.notEqual(id, old.id);
  assert.equal(shared.tekst, 'Versie B\n\n' + imageBlock(id));
  assert.equal(shared.klaar_als, imageBlock(id));
  assert.equal(await cache(page, key), null);
  await page.goto(base + edit);
  assert.equal(await raw(page).inputValue(), shared.tekst);
  assert.equal(await done(page).inputValue(), shared.klaar_als);
  assert.equal(await recovery(page).count(), 0);
  const canvasImage = page.locator('.pagina-editor-kaart[data-kind="afbeelding"] img');
  await canvasImage.waitFor();
  assert.match(await canvasImage.getAttribute('src'), new RegExp(`/${id}\\?preview=1$`));
  await canvasImage.evaluate((el) => el.decode());
  await page.screenshot({ path: `${output}/${name}-publicatie-beeld.png`, fullPage: true });
  await page.getByRole('button', { name: 'Voorbeeld', exact: true }).click();
  const images = page.locator('.voorbeeld .blok-afbeelding img');
  await images.first().waitFor();
  assert.equal(await images.count(), 2);
  for (const img of await images.all()) await img.evaluate((el) => el.decode());
  await ctx.close();

  // Confirming in tab one cannot acknowledge a different local edit in tab two.
  const other = await prep();
  const otherEdit = `/b/${other.id}/bewerken`;
  const tabs = await context('beheerderA');
  const first = await open(tabs, otherEdit);
  await source(first);
  await raw(first).fill('Versie A');
  await saveButton(first).click();
  await saved(first);
  const second = await open(tabs, `${otherEdit}?werk=${await workId(first)}`);
  second.on('dialog', (dialog) => dialog.accept());
  const tabKey = await cacheKey(second, `bron:${otherEdit}`);
  await source(second);
  await raw(first).fill('Versie B');
  await confirmation(first);
  assert.equal(await cache(first, tabKey), null);
  await second.route(`**${otherEdit}*`, (route) => route.abort());
  await raw(second).fill('Afwijkende invoer in tweede tab');
  await first.locator('button[name=delen][value=zonder]').click();
  await first.waitForURL(new URL(`/b/${other.id}`, base).href);
  assert.equal((await cache(second, tabKey)).data.tekst, 'Afwijkende invoer in tweede tab');
  await second.unroute(`**${otherEdit}*`);
  await second.reload();
  await recovery(second).waitFor();
  assert.equal(await raw(second).inputValue(), 'Afwijkende invoer in tweede tab');
  assert.equal((await b('GET', `/v1/paginas/${other.id}`)).body.tekst, 'Versie B');
  await tabs.close();

  // The other writing routes have an editable kind and their own work keys.
  for (const [role, variant] of [
    ['beheerderA', 'nieuw'],
    ['deelnemerA', 'nieuw'],
    ['deelnemerA', 'bestaand'],
  ]) {
    const ctx = await context(role);
    const form = await open(ctx, nieuwPad);
    await form.locator('#pagina-titel').fill('Nieuw document');
    if (variant === 'bestaand') {
      await saveButton(form).click();
      await saved(form);
    }
    await form.locator('#pagina-soort').selectOption(role === 'beheerderA' ? 'plan' : 'idee');
    await source(form);
    await raw(form).fill('Direct delen');
    const key = await cacheKey(form, await workId(form));
    assert.equal((await cache(form, key)).data.tekst, 'Direct delen');
    await confirmation(form, role === 'beheerderA' ? 'publiceren' : 'delen');
    assert.equal(await cache(form, key), null);
    await form.locator('button[name=delen][value=zonder]').click();
    await form.waitForURL(/\/b\/[a-f0-9]{7}$/);
    const api = '/v1/paginas/' + new URL(form.url()).pathname.slice(3);
    const shared = (await b('GET', api)).body;
    assert.equal(shared.tekst, 'Direct delen');
    assert.equal(shared.soort, role === 'beheerderA' ? 'plan' : 'idee');
    assert.equal(await cache(form, key), null);
    await ctx.close();
  }

  // Replay a stale confirmation against a more recent or differently scoped
  // tab snapshot. Replace only the stored copy before the response's script runs.
  for (const field of ['titel', 'tekst', 'klaar_als', 'revisie', 'id', 'pad', 'soort']) {
    const ctx = await context('beheerderA');
    const newPage = field === 'soort';
    const path = newPage ? nieuwPad : `/b/${(await prep()).id}/bewerken`;
    const form = await open(ctx, path);
    await form.locator('#pagina-titel').fill('Schrijfproef');
    if (newPage) await form.locator('#pagina-soort').selectOption('plan');
    await source(form);
    await raw(form).fill('Versie B');
    const key = await cacheKey(form, newPage ? await workId(form) : `bron:${path}`);
    const newer = await cache(form, key);
    if (field === 'revisie') newer.revisie += 2;
    else if (field === 'id') newer.id = randomUUID();
    else if (field === 'pad') newer.pad = '/b/0000000/bewerken';
    else newer.data[field] = field === 'soort' ? 'briefing' : 'Afwijkende invoer';
    await form.addInitScript(
      ({ key, newer }) => sessionStorage.setItem(key, JSON.stringify(newer)),
      { key, newer },
    );
    await confirmation(form);
    assert.deepEqual(await cache(form, key), newer, field);
    await ctx.close();
  }
  for (const person of [t.people.beheerderA, t.people.deelnemerA])
    assert.equal(
      (await t.owner('DELETE', `/v1/projecten/${project}/leden/${person.id}`)).status,
      204,
    );
}
