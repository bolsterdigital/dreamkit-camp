// SAM-124: a page that refers to a page this reader may no longer open. The non-reader sees no
// title and no link, a quote over the reference is withheld and other quotes keep their place;
// the reader sees the reference unchanged.
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import { PUBLIC_URL, twoProjects } from '../../src/testing.ts';

export async function verborgenVerwijzing(browser, name, output) {
  const t = await twoProjects({ gerichtDelen: true });
  const { deelnemerA, deelnemerB } = t.people;
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'beheerder' });
  const maak = async (titel, tekst) => {
    const res = await t.asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      status: 'gepubliceerd',
      titel,
      tekst,
    });
    assert.equal(res.status, 201);
    return res.body;
  };
  const doel = await maak('GEHEIM plan', 'Een synthetische inhoud.');
  const bron = await maak(
    'Verwijzer',
    `Lees eerst [@GEHEIM plan](/b/${doel.id}) en dan verder met deze tekst.`,
  );
  for (const citaat of ['eerst @GEHEIM plan en', 'verder met deze'])
    assert.equal(
      (
        await t.asDeelnemerA('POST', `/v1/paginas/${bron.id}/passages`, {
          citaat,
          versie: bron.gewijzigd,
          tekst: 'Vraag',
        })
      ).status,
      201,
    );
  const smal = await t.asBeheerderA('PATCH', `/v1/paginas/${doel.id}`, {
    gewijzigd: doel.gewijzigd,
    publiek: { modus: 'personen', lezers: [deelnemerA.id] },
  });
  assert.equal(smal.status, 200);

  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      if (headers.has('x-proef-session')) headers.set('cookie', headers.get('x-proef-session'));
      headers.delete('x-proef-session');
      return t.app.fetch(new Request(PUBLIC_URL + url.pathname + url.search, { headers }));
    },
  });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [wie, cookie] of [
      ['niet-lezer', t.cookies.deelnemerB],
      ['lezer', t.cookies.deelnemerA],
    ])
      for (const width of [320, 160]) {
        const key = `${name}-${wie}-${width}`;
        const ctx = await browser.newContext({
          viewport: { width, height: 800 },
          extraHTTPHeaders: { 'x-proef-session': cookie },
        });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`${base}/b/${bron.id}`);
        await page.waitForFunction(() => (CSS.highlights?.size ?? 0) > 0);
        const seen = await page.evaluate((id) => {
          const links = [...document.querySelectorAll(`a[href="/b/${id}"]`)];
          return {
            html: document.documentElement.outerHTML.includes('GEHEIM'),
            links: links.map((a) => getComputedStyle(a).textDecorationLine),
            quotes: [...document.querySelectorAll('[data-passage-panel] > blockquote')].map(
              (el) => el.textContent,
            ),
            marked: [...CSS.highlights.values()]
              .flatMap((h) => [...h].map((range) => range.toString()))
              .join('|'),
            fits: document.documentElement.scrollWidth <= innerWidth,
          };
        }, doel.id);
        const lezer = wie === 'lezer';
        assert.deepEqual(
          seen,
          {
            html: lezer,
            links: lezer ? ['underline'] : [],
            quotes: [
              lezer ? 'eerst @GEHEIM plan en' : '(citaat met een niet-beschikbare verwijzing)',
              'verder met deze',
            ],
            marked: lezer ? 'eerst |@GEHEIM plan| en|verder met deze' : 'verder met deze',
            fits: true,
          },
          key,
        );
        assert.deepEqual(errors, [], key);
        await page.screenshot({ path: `${output}/sam124-${key}.png`, fullPage: true });
        await ctx.close();
        console.log(key + ' hidden reference passed');
      }
  } finally {
    server.close();
    t.db.close();
  }
}
