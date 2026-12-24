import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from '../opslag/db.ts';
import { PUBLIC_URL } from '../testing.ts';
import { PAGINAS, webApp } from './web.ts';

test('the page routes are exactly PAGINAS', () => {
  const app = webApp({
    db: open(':memory:'),
    access: { fetch: () => new Response('{}') },
    sessionPerson: async () => null,
    sameOrigin: () => true,
    publicUrl: PUBLIC_URL,
    clock: () => new Date(),
    timeZone: 'Europe/Amsterdam',
    loginEnabled: true,
    linkSecret: '',
    authSecret: '',
  });
  const registered = app.routes
    .filter((r) => r.method !== 'ALL')
    .map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(new Set(registered), new Set(PAGINAS));
});
