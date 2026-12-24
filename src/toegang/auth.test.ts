import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp, MAX_BODY_BYTES } from '../app.ts';
import { open } from '../opslag/db.ts';
import { PUBLIC_URL, setup, TOKEN, twoProjects } from '../testing.ts';

test('/v1 without a token, or with a wrong one, is 401', async () => {
  const { app } = setup();
  for (const authorization of [undefined, 'Bearer ', `Bearer ${TOKEN}x`, TOKEN, `Basic ${TOKEN}`]) {
    const res = await app.request('/v1/projecten', {
      headers: authorization === undefined ? {} : { authorization },
    });
    assert.equal(res.status, 401, String(authorization));
    assert.deepEqual(await res.json(), { error: 'geen geldig token' });
  }
});

test('an app without a configured token keeps /v1 closed, even for an empty bearer', async () => {
  const app = createApp({ version: 'test', db: open(':memory:'), token: '' });
  const res = await app.request('/v1/projecten', { headers: { authorization: 'Bearer ' } });
  assert.equal(res.status, 401);
});

test('the owner token opens /v1 and the answer is not cached', async () => {
  const { app } = setup();
  const res = await app.request('/v1/projecten', { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('X-Samen-Agent names the actor; a malformed one is refused', async () => {
  const { call } = setup();
  const ok = await call('POST', '/v1/organisaties', { naam: 'A' }, { 'x-samen-agent': 'claude' });
  assert.equal(ok.status, 201);
  const bad = await call(
    'POST',
    '/v1/organisaties',
    { naam: 'B' },
    { 'x-samen-agent': 'Claude Code' },
  );
  assert.equal(bad.status, 422);
  const log = await call('GET', '/v1/gebeurtenissen');
  assert.deepEqual(
    log.body.map((e: any) => [e.actor, e.soort]),
    [['agent:claude', 'organisatie.aangemaakt']],
  );
});

test('an unknown /v1 route is 404 behind the token, not before it', async () => {
  const { app, call } = setup();
  assert.equal((await app.request('/v1/nergens')).status, 401);
  assert.equal((await call('GET', '/v1/nergens')).status, 404);
});

test('a body over 1 MB is refused before anything reads it, announced or streamed', async () => {
  const t = await twoProjects();
  const path = `/v1/taken/${t.ids.taakA}/reacties`;
  // Valid JSON with a small comment in it: only the size is wrong.
  const json = (bytes: number) => {
    const head = JSON.stringify({ tekst: 'past niet' });
    return head + ' '.repeat(bytes - head.length);
  };
  const who: Record<string, string>[] = [
    { authorization: `Bearer ${TOKEN}` },
    { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL },
    {},
  ];
  for (const headers of who) {
    const text = json(MAX_BODY_BYTES + 1);
    const announced = await t.app.request(path, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        'content-length': `${text.length}`,
      },
      body: text,
    });
    // Without Content-Length: in pieces, so the limit has to count them itself.
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: new Blob([text]).stream(),
      duplex: 'half',
    };
    const streamed = await t.app.fetch(new Request(`${PUBLIC_URL}${path}`, init));
    for (const res of [announced, streamed]) {
      assert.equal(res.status, 422);
      assert.deepEqual(await res.json(), { error: 'de body is te groot: hooguit 1 MB' });
    }
  }
  assert.deepEqual((await t.owner('GET', `/v1/taken/${t.ids.taakA}`)).body.reacties, []);

  // Exactly the limit still goes through.
  const fits = await t.app.request(path, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: json(MAX_BODY_BYTES),
  });
  assert.equal(fits.status, 201);
});
