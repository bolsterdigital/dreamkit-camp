import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from './app.ts';

test('health answers without a token', async () => {
  const app = createApp({ version: 'test' });
  const res = await app.request('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: 'test' });
});

test('an unknown route is one Dutch line with 404', async () => {
  const app = createApp({ version: 'test' });
  const res = await app.request('/nergens');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'onbekende route GET /nergens' });
});
