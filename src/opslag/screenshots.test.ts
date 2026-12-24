import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PROJECT_TOKEN, PUBLIC_URL, TOKEN, twoProjects } from '../testing.ts';

const fixture = (naam: string) =>
  readFileSync(new URL(`../../scripts/fixtures/${naam}`, import.meta.url));
const png = fixture('proef-screenshot.png');
const webp = fixture('proef-screenshot.webp');
const jpeg = fixture('proef-poster.jpg');
const eigenaar = { authorization: `Bearer ${TOKEN}` };
const verzoek = { soort: 'verzoek', titel: 'Proefverzoek', verzoek: { type: 'vraag' } };
const pad = (id: string) => `/v1/paginas/${id}/screenshots`;

function upload(naam: string, bestand: Buffer) {
  const form = new FormData();
  // The media type follows the bytes and name, regardless of what the client reports.
  form.set('bestand', new File([Uint8Array.from(bestand)], naam, { type: 'text/plain' }));
  return form;
}

test('screenshots are limited to the visible request of the submitting person, or the owner', async () => {
  const { app, owner, asDeelnemerA, asBeheerderA, cookies, ids, people } = await twoProjects();
  const eigen = (await asDeelnemerA('POST', '/v1/paginas', { ...verzoek, project: 'a' })).body.id;
  const ander = (
    await asBeheerderA('POST', '/v1/paginas', { ...verzoek, project: 'a', status: 'gepubliceerd' })
  ).body.id;
  const lid = { cookie: cookies.deelnemerA, origin: PUBLIC_URL };
  const buitenstaander = { cookie: cookies.deelnemerB, origin: PUBLIC_URL };
  const beheerder = { cookie: cookies.beheerderA, origin: PUBLIC_URL };
  const post = (id: string, headers: HeadersInit, body = upload('scherm.png', png)) =>
    app.request(pad(id), { method: 'POST', headers, body });

  for (const [id, headers] of [
    [ander, lid],
    [eigen, beheerder],
    [eigen, buitenstaander],
    [eigen, { authorization: `Bearer ${PROJECT_TOKEN}` }],
    [ids.conceptA, lid],
  ] as const) {
    assert.equal((await post(id, headers)).status, 404);
  }
  assert.equal(
    (await post(eigen, { cookie: cookies.deelnemerA, origin: 'https://example.org' })).status,
    403,
  );
  assert.equal((await post(eigen, {})).status, 401);

  const geplaatst = await post(eigen, lid);
  assert.equal(geplaatst.status, 200);
  const { id, type, bytes } = await geplaatst.json();
  assert.equal(type, 'image/png');
  assert.equal(bytes, png.length);
  const bestand = `/v1/paginas/${eigen}/bijlagen/${id}`;
  const gelezen = await app.request(bestand, { headers: beheerder });
  assert.equal(gelezen.status, 200);
  assert.equal(gelezen.headers.get('content-type'), 'image/png');
  assert.equal(gelezen.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(gelezen.headers.get('content-security-policy'), 'sandbox');
  assert.equal(gelezen.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await gelezen.arrayBuffer()), png);
  assert.equal((await app.request(bestand, { headers: buitenstaander })).status, 404);
  assert.equal((await app.request(bestand)).status, 401);
  const preview = `${bestand}?preview=1`;
  for (const headers of [lid, beheerder, eigenaar]) {
    const res = await app.request(preview, { headers });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/webp');
  }
  assert.equal((await app.request(preview, { headers: buitenstaander })).status, 404);
  assert.equal(
    (await app.request(preview, { headers: { authorization: `Bearer ${PROJECT_TOKEN}` } })).status,
    404,
  );
  assert.equal((await app.request(preview)).status, 401);
  assert.equal((await post(ander, eigenaar)).status, 200);
  const tekst = [
    '```samen:afbeelding',
    `bijlage: ${id}`,
    'beschrijving: Een proefbeeld.',
    '```',
  ].join('\n');
  assert.equal((await owner('PATCH', `/v1/paginas/${eigen}`, { tekst })).status, 200);
  const pagina = await app.request(`/b/${eigen}`, { headers: lid });
  assert.match(await pagina.text(), /alt="Een proefbeeld\."/);

  await owner('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true });
  const webUpload = await app.request(`/b/${eigen}/bijlagen?soort=screenshot`, {
    method: 'POST',
    headers: beheerder,
    body: upload('mockup.png', png),
  });
  assert.equal(webUpload.status, 303);
  assert.equal(webUpload.headers.get('location'), `/b/${eigen}#bijlagen`);
});

test('screenshots accept PNG, JPEG and WebP, with per-role byte limits and a shared count', async () => {
  const { app, asDeelnemerA, cookies } = await twoProjects();
  const {
    body: { id },
  } = await asDeelnemerA('POST', '/v1/paginas', { ...verzoek, project: 'a' });
  const lid = { cookie: cookies.deelnemerA, origin: PUBLIC_URL };
  const post = (naam: string, bytes: Buffer, headers: HeadersInit = lid) =>
    app.request(pad(id), { method: 'POST', headers, body: upload(naam, bytes) });
  for (const [naam, bytes, type] of [
    ['scherm.png', png, 'image/png'],
    ['scherm.jpg', jpeg, 'image/jpeg'],
    ['scherm.webp', webp, 'image/webp'],
  ] as const) {
    const res = await post(naam, bytes);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).type, type);
  }
  assert.equal((await post('scherm.png', png)).status, 422);
  assert.equal((await post('nep.png', jpeg)).status, 422);

  // Valid JPEG comment segments make a representative large file with the same pixels.
  const comment = Buffer.alloc(65537, 0x20);
  comment.set([0xff, 0xfe, 0xff, 0xff]);
  const groot = Buffer.concat([jpeg.subarray(0, 2), ...Array(64).fill(comment), jpeg.subarray(2)]);
  assert.equal((await post('groot.jpg', groot)).status, 422);
  assert.equal((await post('groot.jpg', groot, eigenaar)).status, 200);
  const teGroot = Buffer.concat([
    jpeg.subarray(0, 2),
    ...Array(160).fill(comment),
    jpeg.subarray(2),
  ]);
  assert.equal((await post('te-groot.jpg', teGroot, eigenaar)).status, 422);

  const pogingen = await Promise.all([post('vier.png', png), post('vijf.png', png, eigenaar)]);
  assert.deepEqual(pogingen.map((res) => res.status).sort(), [200, 422]);
  assert.equal((await post('nog-een.png', png, eigenaar)).status, 422);
  assert.equal((await asDeelnemerA('GET', `/v1/paginas/${id}`)).body.bijlagen.length, 5);
});
