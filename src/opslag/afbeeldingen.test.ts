import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import sharp from 'sharp';
import { makePreview } from './previews.ts';
import { PROJECT_TOKEN, PUBLIC_URL, TOKEN, settle, twoProjects } from '../testing.ts';

const png = readFileSync(new URL('../../scripts/fixtures/proef-screenshot.png', import.meta.url));
const file = (naam = 'bewijs.png', bytes: Buffer = png) => new File([Uint8Array.from(bytes)], naam);
function upload(naam?: string, bytes?: Buffer) {
  const form = new FormData();
  form.set('bestand', file(naam, bytes));
  return form;
}
function reactieUpload(tekst: string, naam?: string, bytes?: Buffer, vermeldingen?: number[]) {
  const form = upload(naam, bytes);
  form.set('reactie', JSON.stringify({ tekst, ...(vermeldingen && { vermeldingen }) }));
  return form;
}

const eigenaar = { authorization: `Bearer ${TOKEN}` };
const agent = { authorization: `Bearer ${PROJECT_TOKEN}` };

test('direct images respect the task or page, its current visibility, and reserved routes', async () => {
  const t = await twoProjects();
  const lid = { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL };
  const beheerder = { cookie: t.cookies.beheerderA, origin: PUBLIC_URL };
  const buiten = { cookie: t.cookies.deelnemerB, origin: PUBLIC_URL };
  const post = (path: string, headers: HeadersInit, body = upload()) =>
    t.app.request(path, { method: 'POST', headers, body });
  const taak = `/v1/taken/${t.ids.taakA}`;
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  const concept = `/v1/paginas/${t.ids.conceptA}`;
  assert.equal((await post(`${concept}/screenshots`, lid)).status, 404);
  assert.equal((await post(`${concept}/screenshots`, beheerder)).status, 200);
  assert.equal((await post(`${taak}/bijlagen`, buiten)).status, 404);
  assert.equal((await post(`${pagina}/screenshots`, buiten)).status, 404);
  assert.equal((await post(`${taak}/bijlagen`, agent)).status, 404);
  assert.equal(
    (await post(`${taak}/bijlagen`, { ...lid, origin: 'https://example.org' })).status,
    403,
  );
  assert.equal((await post(`${taak}/bijlagen`, {})).status, 401);
  assert.equal((await post(`${taak}/bijlagen`, lid, upload('nep.svg'))).status, 422);
  assert.equal(
    (await post(`${taak}/bijlagen`, lid, upload('nep.png', Buffer.from('geen beeld')))).status,
    422,
  );
  for (const [path, uploadPath] of [
    [taak, `${taak}/bijlagen`],
    [pagina, `${pagina}/screenshots`],
  ] as const) {
    const made = await post(uploadPath, lid);
    assert.equal(made.status, 200);
    const meta = await made.json();
    assert.equal(meta.type, 'image/png');
    assert.equal(meta.bytes, png.length);
    assert.equal((await post(uploadPath, lid)).status, 422);
    const detail = await t.app.request(path, { headers: lid });
    assert.deepEqual((await detail.json()).bijlagen, [meta]);
    const url = `${path}/bijlagen/${meta.id}`;
    for (const headers of [lid, beheerder, eigenaar]) {
      const res = await t.app.request(url, { headers });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/png');
      assert.equal(res.headers.get('content-security-policy'), 'sandbox');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
    }
    assert.equal((await t.app.request(url, { headers: buiten })).status, 404);
    assert.equal((await t.app.request(url, { headers: agent })).status, 404);
    assert.equal((await t.app.request(url)).status, 401);
    const preview = `${url}?preview=1`;
    for (const headers of [lid, beheerder, eigenaar]) {
      const res = await t.app.request(preview, { headers });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/webp');
      assert.equal(res.headers.get('content-security-policy'), 'sandbox');
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    }
    for (const headers of [buiten, agent])
      assert.equal((await t.app.request(preview, { headers })).status, 404);
    assert.equal((await t.app.request(preview)).status, 401);
    const other = path === taak ? `/v1/taken/${t.ids.taakBeheerA}` : `/v1/paginas/${t.ids.paginaB}`;
    assert.equal(
      (await t.app.request(`${other}/bijlagen/${meta.id}`, { headers: lid })).status,
      404,
    );
    assert.equal(
      (await t.app.request(`${other}/bijlagen/${meta.id}?preview=1`, { headers: lid })).status,
      404,
    );
    for (let i = 2; i <= 5; i++)
      assert.equal((await post(uploadPath, lid, upload(`beeld-${i}.png`))).status, 200);
    assert.equal((await post(uploadPath, lid, upload('zes.png'))).status, 422);
  }
  assert.equal(
    (await t.owner('PATCH', taak, { pagina: t.ids.conceptA, toegewezen_aan: null })).status,
    200,
  );
  assert.equal((await t.app.request(`${taak}/bijlagen/1`, { headers: lid })).status, 404);
  assert.equal((await post(`${taak}/bijlagen`, lid)).status, 404);
  assert.equal((await t.app.request(`${taak}/bijlagen/1?preview=1`, { headers: lid })).status, 404);
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
    204,
  );
  const pageMeta = (await t.owner('GET', pagina)).body.bijlagen[0];
  assert.equal(
    (await t.app.request(`${pagina}/bijlagen/${pageMeta.id}`, { headers: lid })).status,
    404,
  );
  assert.equal(
    (await t.app.request(`${pagina}/bijlagen/${pageMeta.id}?preview=1`, { headers: lid })).status,
    404,
  );
});

test('image reactions are atomic, scoped to their parent and withdrawn with their reaction', async () => {
  const t = await twoProjects();
  const lid = { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL };
  const buiten = { cookie: t.cookies.deelnemerB, origin: PUBLIC_URL };
  for (const [doel, id, ander] of [
    ['taken', t.ids.taakA, t.ids.taakBeheerA],
    ['paginas', t.ids.gepubliceerdA, t.ids.conceptA],
  ] as const) {
    const base = `/v1/${doel}/${id}`;
    const post = (body: FormData, headers: HeadersInit = lid) =>
      t.app.request(`${base}/reacties`, { method: 'POST', headers, body });
    assert.equal(
      (await post(reactieUpload('Onjuist', 'nep.png', Buffer.from('geen beeld')))).status,
      422,
    );
    assert.equal(
      (await post(reactieUpload('Onjuist', 'beeld.png', png, [t.people.deelnemerB.id]))).status,
      422,
    );
    assert.equal((await post(reactieUpload('Buiten project'), buiten)).status, 404);
    assert.equal((await post(reactieUpload('Projecttoken'), agent)).status, 422);
    assert.equal((await t.owner('GET', base)).body.reacties.length, 0);
    const res = await post(
      reactieUpload('Hier is het bewijs.', 'bewijs.png', png, [t.people.beheerderA.id]),
    );
    assert.equal(res.status, 201);
    const { reacties } = (await t.owner('GET', base)).body;
    const [reactie] = reacties;
    assert.equal(reactie.tekst, 'Hier is het bewijs.');
    assert.equal(reactie.afbeelding.naam, 'bewijs.png');
    assert.equal(reactie.vermeldingen[0].id, t.people.beheerderA.id);
    const beeld = `${base}/reacties/${reactie.id}/afbeelding`;
    const preview = `${beeld}?preview=1`;
    const klein = await t.app.request(preview, { headers: lid });
    assert.equal(klein.status, 200);
    assert.equal(klein.headers.get('content-type'), 'image/webp');
    for (const headers of [buiten, agent])
      assert.equal((await t.app.request(preview, { headers })).status, 404);
    assert.equal((await t.app.request(preview)).status, 401);
    const gelezen = await t.app.request(beeld, { headers: lid });
    assert.equal(gelezen.status, 200);
    assert.deepEqual(Buffer.from(await gelezen.arrayBuffer()), png);
    for (const headers of [buiten, agent])
      assert.equal((await t.app.request(beeld, { headers })).status, 404);
    assert.equal(
      (
        await t.app.request(`/v1/${doel}/${ander}/reacties/${reactie.id}/afbeelding`, {
          headers: eigenaar,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await t.asDeelnemerA('POST', `${base}/reacties/${reactie.id}/bewerken`, {
          tekst: 'Bijgewerkt',
        })
      ).status,
      200,
    );
    assert.equal((await t.app.request(beeld, { headers: lid })).status, 200);
    assert.equal(
      (await t.asDeelnemerA('POST', `${base}/reacties/${reactie.id}/intrekken`, {})).status,
      200,
    );
    assert.equal((await t.app.request(beeld, { headers: lid })).status, 404);
    assert.equal((await t.app.request(beeld, { headers: eigenaar })).status, 404);
    for (const headers of [lid, eigenaar])
      assert.equal((await t.app.request(preview, { headers })).status, 404);
    assert.equal((await t.owner('GET', base)).body.reacties[0].afbeelding, undefined);
  }
});

test('normal web forms upload attached images, preserve text reactions and show accessible previews', async () => {
  const t = await twoProjects();
  const headers = { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL };
  for (const [base, uploadPath, api] of [
    [`/t/${t.ids.taakA}`, `/t/${t.ids.taakA}/bijlagen`, `/v1/taken/${t.ids.taakA}`],
    [
      `/b/${t.ids.gepubliceerdA}`,
      `/b/${t.ids.gepubliceerdA}/bijlagen?soort=screenshot`,
      `/v1/paginas/${t.ids.gepubliceerdA}`,
    ],
  ] as const) {
    const post = (path: string, body: FormData) =>
      t.app.request(path, { method: 'POST', headers, body });
    const uploadResult = await post(uploadPath, upload());
    assert.equal(uploadResult.status, 303);
    assert.equal(uploadResult.headers.get('location'), `${base}#bijlagen`);
    const comment = upload('suggestie.png');
    comment.set('tekst', 'Hier kan dit beter.');
    const result = await post(`${base}/reacties`, comment);
    assert.equal(result.status, 303);
    assert.equal(result.headers.get('location'), `${base}#reacties`);
    const empty = new FormData();
    empty.set('tekst', 'Ook zonder afbeelding.');
    empty.set('bestand', new File([], ''));
    assert.equal((await post(`${base}/reacties`, empty)).status, 303);
    const response = await t.app.request(base, { headers });
    const page = await response.text();
    assert.match(page, /id="bijlage-screenshot"/);
    assert.match(page, /id="reactie-afbeelding"/);
    const { bijlagen, reacties } = (await t.owner('GET', api)).body;
    assert.equal(reacties.length, 2);
    const reactie = reacties[0];
    assert.equal(reactie.afbeelding.naam, 'suggestie.png');
    assert.equal(reacties[1].afbeelding, undefined);
    for (const path of [
      `${base}/bijlagen/${bijlagen[0].id}`,
      `${base}/reacties/${reactie.id}/afbeelding`,
    ]) {
      assert.ok(page.includes(`src="${path}?preview=1" alt=""`));
      assert.ok(page.includes(`href="${path}"`));
      const variant = await t.app.request(`${path}?preview=1`, { headers });
      assert.equal(variant.status, 200);
      assert.equal(variant.headers.get('content-type'), 'image/webp');
      const info = await sharp(Buffer.from(await variant.arrayBuffer())).metadata();
      assert.ok(info.width <= 144 && info.height <= 96);
      assert.equal((await t.app.request(`${path}?preview=1`)).status, 303);
      assert.equal(
        (await t.app.request(`${path}?preview=1`, { headers: { cookie: t.cookies.deelnemerB } }))
          .status,
        404,
      );
      const loaded = await t.app.request(path, { headers });
      assert.equal(loaded.status, 200);
      assert.deepEqual(Buffer.from(await loaded.arrayBuffer()), png);
    }
    const verkeerd = upload('nep.png', Buffer.from('geen beeld'));
    verkeerd.set('tekst', 'Deze tekst moet behouden blijven.');
    const refused = await post(`${base}/reacties`, verkeerd);
    assert.equal(refused.status, 422);
    assert.match(await refused.text(), /Deze tekst moet behouden blijven\./);
    assert.equal((await t.owner('GET', api)).body.reacties.length, 2);
  }
});

test('removing a member while a multipart upload is in progress refuses both attachments and reactions', async () => {
  const t = await twoProjects();
  const taak = `/v1/taken/${t.ids.taakA}`;
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  const requests = [
    [`${taak}/bijlagen`, upload()],
    [`${pagina}/screenshots`, upload()],
    [`${taak}/reacties`, reactieUpload('Een toelichting')],
    [`${pagina}/reacties`, reactieUpload('Een toelichting')],
  ] as const;
  const waiting = await Promise.all(
    requests.map(async ([path, form]) => {
      const request = new Request(PUBLIC_URL + path, { method: 'POST', body: form });
      const payload = new Uint8Array(await request.arrayBuffer());
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await gate;
          controller.enqueue(payload);
          controller.close();
        },
      });
      const headers = new Headers(request.headers);
      headers.set('cookie', t.cookies.deelnemerA);
      headers.set('origin', PUBLIC_URL);
      headers.set('content-length', String(payload.length));
      const init: RequestInit & { duplex: 'half' } = {
        method: 'POST',
        headers,
        body: stream,
        duplex: 'half',
      };
      return {
        release,
        result: Promise.resolve(t.app.fetch(new Request(PUBLIC_URL + path, init))),
      };
    }),
  );
  await settle();
  assert.equal((await t.owner('PATCH', taak, { toegewezen_aan: null })).status, 200);
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
    204,
  );
  for (const { release, result } of waiting) {
    release();
    assert.equal((await result).status, 404);
  }
  for (const base of [taak, pagina]) {
    const { body } = await t.owner('GET', base);
    assert.deepEqual(body.bijlagen, []);
    assert.deepEqual(body.reacties, []);
  }
});

test('unreadable and oversized-pixel images retain their originals and have no preview', async () => {
  const t = await twoProjects();
  const lid = { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL };
  const taak = `/v1/taken/${t.ids.taakA}/bijlagen`;
  const corrupt = Buffer.from([255, 216, 255, 255, 217]);
  const oversized = await sharp({
    create: { width: 5001, height: 4000, channels: 3, background: '#444' },
  })
    .png()
    .toBuffer();
  for (const [naam, data] of [
    ['onleesbaar.jpg', corrupt],
    ['te-veel-pixels.png', oversized],
  ] as const) {
    const res = await t.app.request(taak, {
      method: 'POST',
      headers: lid,
      body: upload(naam, data),
    });
    assert.equal(res.status, 200);
    const path = `${taak}/${(await res.json()).id}`;
    const variant = await t.app.request(`${path}?preview=1`, { headers: lid });
    assert.equal(variant.status, 404);
    const original = await t.app.request(path, { headers: lid });
    assert.equal(original.status, 200);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), data);
  }
  const good = await t.app.request(taak, { method: 'POST', headers: lid, body: upload() });
  const path = `${taak}/${(await good.json()).id}?preview=1`;
  const variant = await t.app.request(path, { headers: lid });
  assert.equal(variant.status, 200);
  const head = await t.app.request(path, { method: 'HEAD', headers: lid });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), variant.headers.get('content-length'));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
});

test('preview work is bounded and recovers after the waiting queue is full', async () => {
  const results = await Promise.allSettled(Array.from({ length: 11 }, () => makePreview(png)));
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 10);
  assert.equal(results[10]?.status, 'rejected');
  assert.ok((await makePreview(png)).length > 0);
});
