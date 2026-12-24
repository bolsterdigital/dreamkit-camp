import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { TOKEN, PUBLIC_URL } from '../../src/testing.ts';
import { raw, saveButton, saved, source } from './pagina-bewaarproef.mjs';

export async function verifieerWerkvideo({ t, context, open, base, name, output }) {
  const b = t.asBeheerderA;
  const created = await b('POST', '/v1/paginas', {
    project: 'a',
    soort: 'plan',
    titel: 'Videoproef',
    tekst: 'Een video',
    status: 'gepubliceerd',
  });
  assert.equal(created.status, 201);
  const id = created.body.id;
  const api = `/v1/paginas/${id}`;
  const path = `/b/${id}`;
  const clip = await readFile(new URL('../fixtures/proef-video.mp4', import.meta.url));
  const omslag = await readFile(new URL('../fixtures/proef-poster.jpg', import.meta.url));
  async function upload(soort, naam, bytes) {
    const form = new FormData();
    form.set('bestand', new File([bytes], naam));
    const res = await t.app.request(`${api}/bijlagen?soort=${soort}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: form,
    });
    assert.equal(res.status, 200);
    return (await res.json()).id;
  }
  const video = await upload('video', 'proef-video.mp4', clip);
  const poster = await upload('poster', 'proef-poster.jpg', omslag);
  const block = (nr) =>
    `\`\`\`samen:video\nbijlage: ${video}\nposter: ${nr}\nbeschrijving: Bewegend proefbeeld\n\`\`\``;
  const tekst = block(poster);
  assert.equal((await b('PATCH', api, { tekst, klaar_als: tekst })).status, 200);
  const before = (await b('GET', api)).body;
  const ctx = await context('beheerderA');
  const member = await context('deelnemerA');
  try {
    const page = await open(ctx, `${path}/bewerken`);
    await page.locator('#pagina-titel').fill('Video met privéposter');
    await saveButton(page).click();
    await saved(page);
    await page.reload();
    const work = await page.locator('[name=werk]').inputValue();
    const workApi = `/v1/werkversies/${work}`;
    const read = async () => (await b('GET', workApi)).body;
    await page.locator('.bijlagen-toevoegen summary').click();
    await page
      .locator('#bijlage-screenshot')
      .setInputFiles('scripts/fixtures/proef-screenshot.png');
    await Promise.all([
      page.waitForNavigation(),
      page.locator('button[formaction$="/bijlagen"]').click(),
    ]);
    const privateId = (await read()).bijlagen.find(
      (file) => file.naam === 'proef-screenshot.png',
    ).id;
    assert.notEqual(privateId, poster);
    const privateUrl = `/w/${work}/bijlagen/${privateId}`;
    const videoUrl = `/w/${work}/bijlagen/${video}`;
    const img = await page.request.get(base + privateUrl);
    assert.equal(img.status(), 200);
    const privateBytes = await img.body();
    for (const url of [privateUrl, videoUrl]) {
      const response = await member.request.get(base + url, { headers: { Range: 'bytes=0-1' } });
      assert.equal(response.status(), 404);
      assert.equal(response.headers()['content-range'], undefined);
    }
    await source(page);
    await raw(page).fill(block(privateId));
    await page.locator('#pagina-klaar-als').fill(block(privateId));
    await Promise.all([page.waitForNavigation(), page.locator('button[value=voorbeeld]').click()]);
    const players = page.locator('.voorbeeld figure.blok-video video');
    assert.equal(await players.count(), 2);
    for (const player of await players.all()) {
      assert.equal(await player.getAttribute('poster'), privateUrl);
      assert.equal(await player.getAttribute('src'), videoUrl);
    }
    const ranges = [
      [{ Range: 'bytes=0-1' }, 206, `bytes 0-1/${clip.length}`, clip.subarray(0, 2)],
      [{ Range: 'bytes=999999999-' }, 416, `bytes */${clip.length}`, Buffer.alloc(0)],
      [{ Range: 'bytes=0-1', 'If-Range': '"oud"' }, 200, undefined, clip],
    ];
    for (const [headers, expected, contentRange, bytes] of ranges) {
      const response = await page.request.get(base + videoUrl, { headers });
      assert.equal(response.status(), expected);
      assert.equal(response.headers()['accept-ranges'], 'bytes');
      assert.equal(response.headers()['content-range'], contentRange);
      assert.equal(response.headers()['content-length'], String(bytes.length));
      assert.deepEqual(await response.body(), bytes);
    }
    const player = players.first();
    const seek = await player.evaluate(
      (el) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Video seek timed out')), 10000);
          el.addEventListener('error', () => reject(new Error('Video error ' + el.error?.code)), {
            once: true,
          });
          el.addEventListener(
            'seeked',
            () => {
              clearTimeout(timer);
              resolve({ width: el.videoWidth, time: el.currentTime, ready: el.readyState });
            },
            { once: true },
          );
          const seek = () => {
            el.currentTime = 1.2;
          };
          if (el.readyState >= 1) seek();
          else el.addEventListener('loadedmetadata', seek, { once: true });
        }),
    );
    assert.equal(seek.width, 160);
    assert.ok(Math.abs(seek.time - 1.2) < 0.1);
    assert.ok(seek.ready >= 2);
    assert.deepEqual((await b('GET', api)).body, before);
    await page.screenshot({ path: `${output}/${name}-werkvideo.png`, fullPage: true });
    await page.locator('button[value=publiceren]').click();
    await page.locator('button[name=delen][value=zonder]').waitFor();
    await page.locator('button[name=delen][value=zonder]').click();
    await page.waitForURL(base + path);
    const shared = (await t.asDeelnemerA('GET', api)).body;
    const newId = shared.bijlagen.find((file) => file.naam === 'proef-screenshot.png').id;
    assert.notEqual(newId, privateId);
    assert.equal(shared.tekst, block(newId));
    assert.equal(shared.klaar_als, block(newId));
    assert.deepEqual(
      shared.bijlagen.filter((file) => file.id !== newId),
      before.bijlagen,
    );
    const sharedImage = await member.request.get(base + `${path}/bijlagen/${newId}`);
    assert.equal(sharedImage.status(), 200);
    assert.deepEqual(await sharedImage.body(), privateBytes);
    const sharedVideo = await member.request.get(base + `${path}/bijlagen/${video}`);
    assert.deepEqual(await sharedVideo.body(), clip);
    const receipt = await read();
    const confirm = { revisie: receipt.revisie, status: 'gepubliceerd' };
    assert.equal((await b('POST', workApi + '/delen', confirm)).body.id, id);
    assert.deepEqual((await t.asDeelnemerA('GET', api)).body, shared);

    // Recover the old Markdown from the closed private copy on this exact source.
    const repair = {
      id: crypto.randomUUID(),
      project: 'a',
      bron: id,
      basis: shared.gewijzigd,
      revisie: 0,
      verzoek: crypto.randomUUID(),
      soort: 'plan',
      titel: 'Herstelde videoposter',
      tekst: block(privateId),
      klaar_als: block(privateId),
      nieuwe_basis: shared.gewijzigd,
      herstel_van: work,
    };
    assert.equal((await t.asDeelnemerA('POST', '/v1/werkversies', repair)).status, 404);
    const recovered = await b('POST', '/v1/werkversies', repair);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.body.tekst, block(newId));
    assert.equal(recovered.body.klaar_als, block(newId));
    assert.deepEqual((await b('POST', '/v1/werkversies', repair)).body, recovered.body);
    assert.deepEqual((await b('GET', api)).body, shared);
    const next = await b('POST', `/v1/werkversies/${repair.id}/delen`, {
      revisie: recovered.body.revisie,
      status: 'gepubliceerd',
    });
    assert.equal(next.body.id, id);
    const final = (await b('GET', api)).body;
    assert.equal(final.tekst, block(newId));
    assert.equal(final.klaar_als, block(newId));
    assert.deepEqual(final.bijlagen, shared.bijlagen);
    assert.equal((await b('POST', workApi + '/delen', confirm)).body.id, id);
    assert.deepEqual((await b('GET', api)).body, final);
    const other = await t.app.request(videoUrl, {
      headers: { cookie: t.cookies.deelnemerB, origin: PUBLIC_URL, Range: 'bytes=0-1' },
    });
    assert.equal(other.status, 404);
  } finally {
    await member.close();
    await ctx.close();
  }
}
