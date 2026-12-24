import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROJECT_TOKEN, PUBLIC_URL, TOKEN, twoProjects } from '../testing.ts';

const PROEF_PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0, 0x80, 0xff])]);
const eigenaar = { authorization: `Bearer ${TOKEN}` };

function upload(naam: string, pdf: Uint8Array<ArrayBuffer> = Uint8Array.from(PROEF_PDF)) {
  const form = new FormData();
  form.set('pdf', new File([pdf], naam, { type: 'application/pdf' }));
  return form;
}

test('de eigenaar voegt meerdere PDF’s toe en kan een naam op dezelfde link vervangen', async () => {
  const { app, owner, ids, cookies, people } = await twoProjects();
  const pagina = `/b/${ids.gepubliceerdA}`;
  const api = `/v1/paginas/${ids.gepubliceerdA}/bijlagen`;
  const post = (body: FormData) => app.request(api, { method: 'POST', headers: eigenaar, body });

  const groot = new Uint8Array(2 * 1024 * 1024);
  groot.set(PROEF_PDF);
  const eerste = await post(upload('één & twee.pdf', groot));
  assert.equal(eerste.status, 200);
  const bijlage = await eerste.json();
  assert.equal(bijlage.bytes, groot.length);

  const download = (id: number) =>
    app.request(`${pagina}/bijlagen/${id}`, { headers: { cookie: cookies.deelnemerA } });
  const ontvangen = await download(bijlage.id);
  assert.equal(ontvangen.status, 200);
  assert.equal(ontvangen.headers.get('content-type'), 'application/pdf');
  assert.match(
    ontvangen.headers.get('content-disposition') ?? '',
    /^attachment; .*%C3%A9%C3%A9n%20%26%20twee\.pdf$/,
  );
  assert.match(ontvangen.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(ontvangen.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await ontvangen.arrayBuffer()), groot);
  assert.equal(
    (await app.request(`${api}/${bijlage.id}?preview=1`, { headers: eigenaar })).status,
    404,
  );

  assert.equal(
    (await owner('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true })).status,
    200,
  );
  const eigenaarWeb = { cookie: cookies.beheerderA, origin: PUBLIC_URL };
  const tweede = await app.request(`${pagina}/bijlagen`, {
    method: 'POST',
    headers: eigenaarWeb,
    body: upload('tweede.pdf'),
  });
  assert.equal(tweede.status, 303);
  assert.equal(tweede.headers.get('location'), `${pagina}#bijlagen`);

  const lidPagina = await app.request(pagina, { headers: { cookie: cookies.deelnemerA } });
  const html = await lidPagina.text();
  assert.match(html, /één &amp; twee\.pdf/);
  assert.match(html, /tweede\.pdf/);
  assert.doesNotMatch(html, /id="bijlage-pdf"/);
  assert.match(html, /id="bijlage-screenshot"/);
  const eigenaarPagina = await app.request(pagina, { headers: eigenaarWeb });
  assert.match(await eigenaarPagina.text(), /id="bijlage-pdf"/);

  const vervangen = await post(upload('één & twee.pdf'));
  assert.equal(vervangen.status, 200);
  assert.equal((await vervangen.json()).id, bijlage.id);
  assert.deepEqual(Buffer.from(await (await download(bijlage.id)).arrayBuffer()), PROEF_PDF);
  const detail = await owner('GET', api.replace('/bijlagen', ''));
  assert.deepEqual(
    detail.body.bijlagen.map((b: { naam: string }) => b.naam),
    ['één & twee.pdf', 'tweede.pdf'],
  );
});

test('directe PDF-links hergebruiken paginatoegang en de upload is uitsluitend van de eigenaar', async () => {
  const { app, owner, ids, cookies, people, asDeelnemerB } = await twoProjects();
  const api = (page: string) => `/v1/paginas/${page}/bijlagen`;
  const web = (page: string) => `/b/${page}/bijlagen`;
  const add = (path: string, headers: HeadersInit, body = upload('proef.pdf')) =>
    app.request(path, { method: 'POST', headers, body });
  const lid = { cookie: cookies.deelnemerA, origin: PUBLIC_URL };
  const buitenstaander = { cookie: cookies.deelnemerB };
  const projecttoken = { authorization: `Bearer ${PROJECT_TOKEN}` };
  const geplaatst = await add(api(ids.gepubliceerdA), eigenaar);
  assert.equal(geplaatst.status, 200);
  const { id } = await geplaatst.json();
  const concept = await add(api(ids.conceptA), eigenaar);
  const conceptId = (await concept.json()).id;

  for (const [path, headers, status] of [
    [`${api(ids.gepubliceerdA)}/${id}`, {}, 401],
    [`${web(ids.gepubliceerdA)}/${id}`, {}, 303],
    [`${api(ids.gepubliceerdA)}/${id}`, lid, 200],
    [`${api(ids.gepubliceerdA)}/${id}`, buitenstaander, 404],
    [`${web(ids.gepubliceerdA)}/${id}`, buitenstaander, 404],
    [`${api(ids.gepubliceerdA)}/${id}`, projecttoken, 404],
    [`${api(ids.conceptA)}/${conceptId}`, lid, 404],
    [`${api(ids.gepubliceerdA)}/${conceptId}`, lid, 404],
  ] as const) {
    const response = await app.request(path, { headers });
    assert.equal(response.status, status, path);
    if (status !== 200) {
      assert.doesNotMatch(response.headers.get('content-type') ?? '', /application\/pdf/);
      assert.equal(response.headers.get('content-disposition'), null);
    }
  }

  const verborgen = await asDeelnemerB('GET', `${api(ids.gepubliceerdA)}/${id}`);
  const onbekend = await asDeelnemerB('GET', `${api('fffffff')}/${id}`);
  assert.equal(verborgen.body.error.replace(ids.gepubliceerdA, 'fffffff'), onbekend.body.error);

  const beheerder = { cookie: cookies.beheerderA, origin: PUBLIC_URL };
  for (const headers of [lid, beheerder, projecttoken])
    assert.equal((await add(api(ids.gepubliceerdA), headers)).status, 404);
  assert.equal((await add(web(ids.gepubliceerdA), beheerder)).status, 404);
  await owner('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true });
  assert.equal(
    (await add(web(ids.gepubliceerdA), { ...beheerder, origin: 'https://example.org' })).status,
    403,
  );
  assert.equal((await owner('POST', `/v1/taken/${ids.taakA}/vervallen`, {})).status, 200);
  assert.equal(
    (await owner('DELETE', `/v1/projecten/a/leden/${people.deelnemerA.id}`)).status,
    204,
  );
  assert.equal(
    (await app.request(`${web(ids.gepubliceerdA)}/${id}`, { headers: lid })).status,
    404,
  );
});

test('een geweigerde upload raakt een bestaande PDF niet', async () => {
  const { app, ids } = await twoProjects();
  const api = `/v1/paginas/${ids.gepubliceerdA}/bijlagen`;
  const post = (body: FormData) => app.request(api, { method: 'POST', headers: eigenaar, body });
  const geplaatst = await post(upload('proef.pdf'));
  const { id } = await geplaatst.json();
  for (const body of [
    new FormData(),
    upload('proef.pdf', new TextEncoder().encode('<p>geen PDF</p>')),
    upload('proef.html'),
    upload('proef.pdf', new Uint8Array(10 * 1024 * 1024 + 1)),
  ]) {
    assert.equal((await post(body)).status, 422);
  }
  const download = await app.request(`${api}/${id}`, { headers: eigenaar });
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), PROEF_PDF);
});

function doos(type: string, ...inhoud: Buffer[]) {
  const kop = Buffer.alloc(8);
  kop.writeUInt32BE(kop.length + inhoud.reduce((som, bytes) => som + bytes.length, 0));
  kop.write(type, 4, 'ascii');
  return Buffer.concat([kop, ...inhoud]);
}

// A synthetic container for upload and byte-range tests. Playback is checked with encoded media.
const MP4 = Buffer.concat([
  doos('ftyp', Buffer.from('isom\0\0\0\0isom')),
  doos('mdat', Buffer.from('synthetische videodata')),
  doos(
    'moov',
    doos(
      'trak',
      doos(
        'mdia',
        doos(
          'minf',
          doos(
            'stbl',
            doos(
              'stsd',
              Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]),
              doos('avc1', Buffer.alloc(78), doos('avcC', Buffer.from([1, 0, 0, 0, 0, 0, 0]))),
            ),
          ),
        ),
      ),
    ),
  ),
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0xff, 0xd9]);

function mediaUpload(naam: string, inhoud: Uint8Array) {
  const form = new FormData();
  form.set('bestand', new File([Uint8Array.from(inhoud)], naam));
  return form;
}

test('een MP4 en poster gaan via de paginatoegang, ook bij HEAD en byte ranges', async () => {
  const { app, ids, cookies } = await twoProjects();
  const pagina = '/b/' + ids.gepubliceerdA;
  const api = '/v1/paginas/' + ids.gepubliceerdA + '/bijlagen';
  const post = (soort: string, body: FormData, headers: HeadersInit = eigenaar) =>
    app.request(api + '?soort=' + soort, { method: 'POST', headers, body });
  const lid = { cookie: cookies.deelnemerA, origin: PUBLIC_URL };
  const buitenstaander = { cookie: cookies.deelnemerB };
  const token = { authorization: `Bearer ${PROJECT_TOKEN}` };

  const geplaatst = await post('video', mediaUpload('proef.mp4', MP4));
  assert.equal(geplaatst.status, 200);
  const video = await geplaatst.json();
  assert.equal(video.type, 'video/mp4');
  const poster = await post('poster', mediaUpload('proef.jpeg', JPEG));
  assert.equal(poster.status, 200);
  const omslag = await poster.json();

  assert.equal((await post('video', mediaUpload('proef.mp4', MP4), lid)).status, 404);
  assert.equal((await post('video', mediaUpload('proef.mp4', MP4), token)).status, 404);
  const verkeerdCodec = Buffer.from(MP4);
  verkeerdCodec.write('av01', verkeerdCodec.indexOf('avc1'));
  for (const [soort, naam, bytes] of [
    ['video', 'proef.mp4', MP4.subarray(0, 20)],
    ['video', 'proef.mp4', verkeerdCodec],
    ['video', 'proef.mp4', new Uint8Array(50 * 1024 * 1024 + 1)],
    ['poster', 'proef.svg', new TextEncoder().encode('<svg/>')],
    ['poster', 'proef.jpeg', MP4],
    ['poster', 'proef.jpeg', new Uint8Array(512 * 1024 + 1)],
  ] as const)
    assert.equal((await post(soort, mediaUpload(naam, bytes))).status, 422);

  // SAM-62: a link to the MP4 downloads it; the player on the page ignores this header.
  const videoDownload = `attachment; filename="bijlage.mp4"; filename*=UTF-8''proef.mp4`;
  const webVideo = `${pagina}/bijlagen/${video.id}`;
  const apiVideo = `${api}/${video.id}`;
  for (const [pad, headers] of [
    [webVideo, lid],
    [apiVideo, eigenaar],
  ] as const) {
    for (const [range, start, end] of [
      ['bytes=0-1', 0, 1],
      ['bytes=1-', 1, MP4.length - 1],
      ['bytes=-4', MP4.length - 4, MP4.length - 1],
      ['bytes=1-99999', 1, MP4.length - 1],
    ] as const) {
      const deel = await app.request(pad, { headers: { ...headers, range } });
      assert.equal(deel.status, 206);
      assert.equal(deel.headers.get('accept-ranges'), 'bytes');
      assert.equal(deel.headers.get('content-range'), `bytes ${start}-${end}/${MP4.length}`);
      assert.equal(deel.headers.get('content-length'), String(end - start + 1));
      assert.match(deel.headers.get('cache-control') ?? '', /no-store/);
      assert.equal(deel.headers.get('content-disposition'), videoDownload);
      assert.equal(deel.headers.get('content-security-policy'), 'sandbox');
      assert.deepEqual(Buffer.from(await deel.arrayBuffer()), MP4.subarray(start, end + 1));
    }
    const kop = await app.request(pad, {
      method: 'HEAD',
      headers: { ...headers, range: 'bytes=0-1' },
    });
    assert.equal(kop.status, 200);
    assert.equal(kop.headers.get('content-length'), String(MP4.length));
    assert.equal(kop.headers.get('content-disposition'), videoDownload);
    assert.equal((await kop.arrayBuffer()).byteLength, 0);
    for (const range of ['bytes=999-', 'bytes=-0', 'bytes=4-2', 'bytes=0-1,4-5']) {
      const fout = await app.request(pad, { headers: { ...headers, range } });
      assert.equal(fout.status, 416);
      assert.equal(fout.headers.get('content-range'), `bytes */${MP4.length}`);
      assert.equal((await fout.arrayBuffer()).byteLength, 0);
    }
    const geheel = await app.request(pad, {
      headers: { ...headers, range: 'bytes=0-1', 'If-Range': '"oud"' },
    });
    assert.equal(geheel.status, 200);
    assert.equal(geheel.headers.get('content-disposition'), videoDownload);
    assert.deepEqual(Buffer.from(await geheel.arrayBuffer()), MP4);
  }
  const afbeelding = await app.request(`${pagina}/bijlagen/${omslag.id}`, { headers: lid });
  assert.equal(afbeelding.headers.get('content-type'), 'image/jpeg');
  assert.equal(afbeelding.headers.get('content-disposition'), null);
  assert.equal(afbeelding.headers.get('content-security-policy'), 'sandbox');
  assert.deepEqual(Buffer.from(await afbeelding.arrayBuffer()), JPEG);

  for (const pad of [
    webVideo,
    apiVideo,
    `${pagina}/bijlagen/${omslag.id}`,
    `${api}/${omslag.id}`,
  ]) {
    const web = pad.startsWith('/b/');
    for (const [headers, status] of [
      [{}, web ? 303 : 401],
      [buitenstaander, 404],
      [token, web ? 303 : 404],
    ] as const) {
      for (const range of [undefined, 'bytes=0-1', 'bytes=999-']) {
        const response = await app.request(pad, {
          headers: { ...headers, ...(range && { range }) },
        });
        assert.equal(response.status, status);
        assert.doesNotMatch(response.headers.get('content-type') ?? '', /video\/|image\//);
        assert.equal(response.headers.get('content-disposition'), null);
        assert.equal(response.headers.get('content-range'), null);
        assert.equal(response.headers.get('accept-ranges'), null);
      }
    }
  }

  const concept = '/v1/paginas/' + ids.conceptA + '/bijlagen';
  const verborgen = await app.request(concept + '?soort=video', {
    method: 'POST',
    headers: eigenaar,
    body: mediaUpload('proef.mp4', MP4),
  });
  assert.equal(verborgen.status, 200);
  const geheim = (await verborgen.json()).id;
  assert.equal(
    (await app.request(`${concept}/${geheim}`, { headers: { ...lid, range: 'bytes=0-1' } })).status,
    404,
  );
});

test('videoblokken gebruiken bijlagen van dezelfde pagina, ook in Voorbeeld en eerdere versies', async () => {
  const { app, owner, db, ids, cookies, people } = await twoProjects();
  const api = '/v1/paginas/' + ids.gepubliceerdA;
  const pagina = '/b/' + ids.gepubliceerdA;
  const uploadVideo = (path: string) =>
    app.request(path + '/bijlagen?soort=video', {
      method: 'POST',
      headers: eigenaar,
      body: mediaUpload('proef.mp4', MP4),
    });
  const clip = (await (await uploadVideo(api)).json()).id;
  const elders = (await (await uploadVideo('/v1/paginas/' + ids.conceptA)).json()).id;
  const poster = (
    await (
      await app.request(api + '/bijlagen?soort=poster', {
        method: 'POST',
        headers: eigenaar,
        body: mediaUpload('proef.jpeg', JPEG),
      })
    ).json()
  ).id;

  const blok = (...regels: string[]) => ['```samen:video', ...regels, '```'].join('\n');
  const beschrijving = 'beschrijving: Een proef met <kaart> en tekst.';
  const geldig = blok(`bijlage: ${clip}`, `poster: ${poster}`, beschrijving);
  for (const invoer of [
    blok(`bijlage: ${elders}`, beschrijving),
    blok('bijlage: 51110', beschrijving),
    blok(`bijlage: ${poster}`, beschrijving),
    blok(`bijlage: ${clip}`, `poster: ${clip}`, beschrijving),
    blok(`bijlage: ${clip}`),
  ]) {
    const res = await owner('PATCH', api, { tekst: invoer });
    assert.equal(res.status, 422);
    assert.match(res.body.error, /samen:video/);
  }
  assert.equal((await owner('PATCH', api, { tekst: geldig })).status, 200);
  const weergave = await app.request(pagina, { headers: { cookie: cookies.deelnemerA } });
  assert.match(weergave.headers.get('content-security-policy') ?? '', /media-src 'self'/);
  const html = await weergave.text();
  assert.match(html, /<video\s+controls\s+playsinline\s+preload="metadata"/);
  assert.doesNotMatch(html, /<video[^>]*\bautoplay/);
  assert.ok(html.includes(`src="${pagina}/bijlagen/${clip}"`));
  assert.ok(html.includes(`poster="${pagina}/bijlagen/${poster}"`));
  assert.match(html, /<figcaption>\s+Een proef met &lt;kaart&gt; en tekst\./);
  assert.equal(
    (await app.request(pagina, { headers: { cookie: cookies.deelnemerB } })).status,
    404,
  );
  assert.equal(
    (await owner('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true })).status,
    200,
  );
  const preview = (tekst: string) =>
    app.request(pagina + '/voorbeeld', {
      method: 'POST',
      headers: { cookie: cookies.beheerderA, origin: PUBLIC_URL },
      body: new URLSearchParams({ titel: 'Proef', tekst, soort: 'briefing' }),
    });
  assert.match(await (await preview(geldig)).text(), /<video/);
  const onbekend = await (await preview(blok(`bijlage: ${elders}`, beschrijving))).text();
  assert.match(onbekend, /Blok samen:video niet herkend/);
  assert.doesNotMatch(onbekend, /<video/);

  assert.equal((await owner('PATCH', api, { tekst: 'Volgende versie' })).status, 200);
  const versies = await owner('GET', api + '/versies');
  const versie = pagina + '/versies/' + versies.body[0].id;
  const leesVersie = () => app.request(versie, { headers: { cookie: cookies.beheerderA } });
  assert.match(await (await leesVersie()).text(), /<video/);
  db.prepare('DELETE FROM pagina_bijlagen WHERE id = ?').run(clip);
  const oudeTekst = await (await leesVersie()).text();
  assert.match(oudeTekst, /Blok samen:video niet herkend/);
  assert.doesNotMatch(oudeTekst, /<video/);
});

const WEBP = (() => {
  const bytes = Buffer.alloc(24);
  bytes.write('RIFF', 0, 'latin1');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WEBPVP8 ', 8, 'latin1');
  return bytes;
})();

test('afbeeldingblokken tonen een WebP of JPEG van dezelfde pagina met beschrijving', async () => {
  const { app, owner, ids, cookies } = await twoProjects();
  const api = '/v1/paginas/' + ids.gepubliceerdA;
  const pagina = '/b/' + ids.gepubliceerdA;
  const poster = async (path: string, naam: string, inhoud: Uint8Array) =>
    (
      await (
        await app.request(path + '/bijlagen?soort=poster', {
          method: 'POST',
          headers: eigenaar,
          body: mediaUpload(naam, inhoud),
        })
      ).json()
    ).id;
  const grafiek = await poster(api, 'grafiek.webp', WEBP);
  const foto = await poster(api, 'foto.jpg', JPEG);
  const elders = await poster('/v1/paginas/' + ids.conceptA, 'elders.webp', WEBP);
  const pdf = (
    await (
      await app.request(api + '/bijlagen', {
        method: 'POST',
        headers: eigenaar,
        body: upload('a.pdf'),
      })
    ).json()
  ).id;

  const blok = (...regels: string[]) => ['```samen:afbeelding', ...regels, '```'].join('\n');
  const beschrijving = 'beschrijving: Raster van <duizend> uitzendingen per partij.';
  for (const [invoer, reden] of [
    [blok(`bijlage: ${elders}`, beschrijving), /WebP- of JPEG-afbeelding van deze pagina/],
    [blok(`bijlage: ${pdf}`, beschrijving), /WebP- of JPEG-afbeelding van deze pagina/],
    [blok('bijlage: 51110', beschrijving), /WebP- of JPEG-afbeelding van deze pagina/],
    [blok(`bijlage: ${grafiek}`), /beschrijving/],
    [blok(`bijlage: ${grafiek}`, 'beschrijving:  '), /beschrijving/],
    [blok(`bijlage: ${grafiek}`, beschrijving, 'breedte: 50'), /breedte/],
  ] as const) {
    const res = await owner('PATCH', api, { tekst: invoer });
    assert.equal(res.status, 422, invoer);
    assert.match(res.body.error, /^tekst: samen:afbeelding: /);
    assert.match(res.body.error, reden);
  }
  const tekst = [
    blok(`bijlage: ${grafiek}`, beschrijving, 'bijschrift: Bron: fictief meetlog.'),
    blok(`bijlage: ${foto}`, 'beschrijving: Een foto.'),
  ].join('\n\n');
  assert.equal((await owner('PATCH', api, { tekst })).status, 200);

  const html = await (
    await app.request(pagina, { headers: { cookie: cookies.deelnemerA } })
  ).text();
  const src = `${pagina}/bijlagen/${grafiek}`;
  assert.ok(html.includes(`<a class="afbeelding-link" href="${src}">`));
  assert.ok(
    html.includes(`<img src="${src}" alt="Raster van &lt;duizend&gt; uitzendingen per partij."`),
  );
  assert.match(html, /<span class="afbeelding-groot">Groot openen<\/span>/);
  assert.match(html, /<figcaption>Bron: fictief meetlog\.<\/figcaption>/);
  assert.ok(html.includes(`<img src="${pagina}/bijlagen/${foto}" alt="Een foto."`));
  assert.equal((html.match(/<figcaption>/g) ?? []).length, 1);

  const groot = await app.request(src, { headers: { cookie: cookies.deelnemerA } });
  assert.equal(groot.status, 200);
  assert.equal(groot.headers.get('content-type'), 'image/webp');
  assert.equal(groot.headers.get('content-disposition'), null);
  assert.equal(
    (await app.request(pagina, { headers: { cookie: cookies.deelnemerB } })).status,
    404,
  );
});
