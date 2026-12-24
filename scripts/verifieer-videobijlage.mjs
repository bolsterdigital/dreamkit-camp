// SAM-62: navigate to a video attachment in a real browser. The in-page player
// must still play and seek, and the link in the attachment list must not end in
// an empty player. Run with engines as arguments: `chrome` (default) and `webkit`
// (`npx playwright install webkit` first).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { serve } from '@hono/node-server';
import { PUBLIC_URL, TOKEN, twoProjects } from '../src/testing.ts';

const engines = process.argv.slice(2).length ? process.argv.slice(2) : ['chrome'];
const launchers = {
  chrome: () => chromium.launch({ channel: 'chrome' }),
  webkit: () => webkit.launch(),
};
for (const engine of engines) assert.ok(launchers[engine], 'onbekende browser: ' + engine);

const state = await twoProjects();
const id = state.ids.gepubliceerdA;
const path = '/b/' + id;
const fixture = (naam) => readFile(new URL('fixtures/' + naam, import.meta.url));
const clip = await fixture('proef-video.mp4');
const omslag = await fixture('proef-poster.jpg');

async function upload(soort, naam, bytes) {
  const form = new FormData();
  form.set('bestand', new File([bytes], naam));
  const res = await state.app.request(`/v1/paginas/${id}/bijlagen?soort=${soort}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
    body: form,
  });
  assert.equal(res.status, 200, soort);
  return (await res.json()).id;
}
const video = await upload('video', 'proef-video.mp4', clip);
const poster = await upload('poster', 'proef-poster.jpg', omslag);
const tekst = [
  'Een proefpagina met een reel.',
  '```samen:video',
  `bijlage: ${video}`,
  `poster: ${poster}`,
  'beschrijving: Een bewegend testbeeld met een toon.',
  '```',
].join('\n');
assert.equal((await state.owner('PATCH', '/v1/paginas/' + id, { tekst })).status, 200);

// Serve the in-memory fixture on a loopback origin with the session of the
// current scenario, and keep the status of every request for an attachment.
let browserSession;
const statuses = [];
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    headers.set('cookie', browserSession);
    const res = await state.app.fetch(
      new Request(PUBLIC_URL + url.pathname + url.search, { method: req.method, headers }),
    );
    if (url.pathname.includes('/bijlagen/')) statuses.push([url.pathname, res.status]);
    return res;
  },
});
if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
const local = 'http://127.0.0.1:' + server.address().port;
const videoUrl = `${local}${path}/bijlagen/${video}`;

async function downloadOf(page, action) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 5000 }),
    action().catch((error) => {
      // A navigation that turns into a download aborts the navigation itself.
      if (!/download|ERR_ABORTED|cancelled|interrupted/i.test(error.message)) throw error;
    }),
  ]);
  return download;
}

async function sameBytes(download, expected, naam) {
  assert.equal(download.suggestedFilename(), naam);
  assert.deepEqual(await readFile(await download.path()), expected);
}

for (const engine of engines) {
  const browser = await launchers[engine]();
  const open = async (session) => {
    browserSession = session;
    const page = await browser.newPage({ acceptDownloads: true });
    page.setDefaultTimeout(5000);
    return page;
  };
  try {
    // The player on the page loads the metadata, seeks with byte ranges and decodes a frame.
    const page = await open(state.cookies.deelnemerA);
    statuses.length = 0;
    await page.goto(local + path);
    const speler = page.locator('figure.blok-video video');
    await speler.evaluate(
      (el) =>
        new Promise((resolve, reject) => {
          el.addEventListener('error', () => reject(new Error('media error ' + el.error?.code)));
          const seek = () => {
            el.addEventListener('seeked', resolve, { once: true });
            el.currentTime = 1.2;
          };
          if (el.readyState >= 1) seek();
          else el.addEventListener('loadedmetadata', seek, { once: true });
        }),
    );
    const speelt = await speler.evaluate((el) => ({
      readyState: el.readyState,
      width: el.videoWidth,
      paused: el.paused,
    }));
    assert.ok(speelt.readyState >= 2, `${engine}: speler zonder beeld ${speelt.readyState}`);
    assert.equal(speelt.width, 160, `${engine}: videobreedte`);
    assert.equal(speelt.paused, true, `${engine}: speelt niet vanzelf`);
    const videoPad = `${path}/bijlagen/${video}`;
    const videoStatussen = statuses.filter(([pad]) => pad === videoPad).map(([, s]) => s);
    assert.ok(videoStatussen.includes(206), `${engine}: geen 206 voor de speler`);
    assert.ok(
      videoStatussen.every((s) => s === 200 || s === 206),
      `${engine}: ${videoStatussen}`,
    );

    // The link in the attachment list downloads the file and keeps the reader on the page.
    const lijst = page.locator('section.paginabijlagen');
    const link = lijst.getByRole('link', { name: 'proef-video.mp4' });
    await sameBytes(await downloadOf(page, () => link.click()), clip, 'proef-video.mp4');
    assert.equal(new URL(page.url()).pathname, path, `${engine}: weg van de pagina`);
    await page.close();

    // Opening the link directly (new tab, pasted URL) is the same download.
    const direct = await open(state.cookies.deelnemerA);
    await sameBytes(await downloadOf(direct, () => direct.goto(videoUrl)), clip, 'proef-video.mp4');
    await direct.close();

    // The poster link in the list still opens the image itself, never an empty document.
    const lezer = await open(state.cookies.deelnemerA);
    await lezer.goto(local + path);
    const lijstPoster = lezer
      .locator('section.paginabijlagen')
      .getByRole('link', { name: 'proef-poster.jpg' });
    await Promise.all([lezer.waitForURL(`**${path}/bijlagen/${poster}`), lijstPoster.click()]);
    const beeld = await lezer.waitForFunction(() => document.images[0]?.naturalWidth);
    assert.equal(await beeld.jsonValue(), 160, `${engine}: poster zonder beeld`);
    await lezer.close();

    // A member of another project gets the not-found page and no download.
    const buiten = await open(state.cookies.deelnemerB);
    let gedownload = false;
    buiten.on('download', () => (gedownload = true));
    const res = await buiten.goto(videoUrl);
    assert.equal(res.status(), 404, `${engine}: ander project`);
    assert.match(res.headers()['content-type'] ?? '', /^text\/html/);
    assert.equal(gedownload, false, `${engine}: download voor een ander project`);
    await buiten.close();
    console.log(`${engine}: speler speelt en spoelt (206), videolink is een download`);
  } finally {
    await browser.close();
  }
}
server.close();
