import { mkdir } from 'node:fs/promises';
import { EventEmitter, once } from 'node:events';
import { serve } from '@hono/node-server';
import { chromium, webkit } from 'playwright';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';
import { MAX_FORM_BYTES } from '../src/web/formuliergrens.ts';
import { verifieerBewaargrens } from './lib/bewaargrens.mjs';
import { verifieerHervatNaVoorbeeld } from './lib/voorbeeld-hervatten.mjs';
import { verifieerWerkvideo } from './lib/werkvideo.mjs';
import { verifieerGedeeldeWerklink } from './lib/gedeelde-werklink.mjs';
import { verifieerGeweigerdeBevestiging } from './lib/geweigerde-bevestiging.mjs';

const output = '.scratch/sam119';
await mkdir(output, { recursive: true });
for (const [name, type, launch] of [
  ['chrome', chromium, { channel: 'chrome' }],
  ['webkit', webkit, {}],
]) {
  // Use fresh sessions and fixtures for the real body-limit and media tests.
  const t = await twoProjects();
  const refusals = new EventEmitter();
  const nextOversized = async () => {
    const [response] = await once(refusals, 'oversized', { signal: AbortSignal.timeout(15000) });
    return response;
  };
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      if (headers.get('origin') === url.origin) headers.set('origin', PUBLIC_URL);
      if (headers.has('x-proef-session')) headers.set('cookie', headers.get('x-proef-session'));
      headers.delete('x-proef-session');
      const response = await t.app.fetch(
        new Request(PUBLIC_URL + url.pathname + url.search, {
          method: req.method,
          headers,
          body: req.body,
          duplex: 'half',
        }),
      );
      // WebKit can report an interrupted upload even after the HTTP response
      // has been generated. Record the real server refusal independently of
      // Playwright's browser response event.
      const bytes = Number(req.headers.get('Content-Length'));
      if (req.method === 'POST' && bytes > MAX_FORM_BYTES) {
        console.log(`${name}: ${url.pathname} ${bytes} bytes → ${response.status}`);
        refusals.emit('oversized', {
          bytes,
          status: response.status,
          type: response.headers.get('Content-Type'),
          path: url.pathname,
        });
      }
      return response;
    },
  });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await type.launch(launch);
  async function context(role, options = {}) {
    return browser.newContext({
      ...options,
      extraHTTPHeaders: { 'x-proef-session': t.cookies[role] },
    });
  }
  async function open(ctx, path) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(base + path);
    return page;
  }
  try {
    await verifieerGeweigerdeBevestiging({ t, context, open, name });
    await verifieerBewaargrens({ t, context, open, name, output, nextOversized });
    console.log(
      `${name}: real HTML 422, correction, refresh, native form, recovery and revocation checked`,
    );
    await verifieerHervatNaVoorbeeld({ t, context, open, nextOversized });
    console.log(`${name}: native preview, save and share refusals resume the same confirmed plan`);
    await verifieerWerkvideo({ t, context, open, base, name, output });
    console.log(
      `${name}: private video poster, ranges, actual seek, publication and recovery checked`,
    );
    await verifieerGedeeldeWerklink({ t, context, open, name });
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
