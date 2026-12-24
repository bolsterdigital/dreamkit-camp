import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  accessApp,
  CONCEPT_ROUTES,
  INBOX_ROUTES,
  PERSOON_TAAK_ROUTES,
  PROJECT_STATUS_ROUTE,
  ROUTES,
  ZELF_MAIL_ROUTES,
} from './access.ts';
import { BIJLAGEN_UPLOAD } from '../opslag/bijlagen.ts';
import { WERKVERSIE_ROUTES } from './werkversie-routes.ts';
import { PERSOONLIJKE_ROUTES } from './persoonlijke-concept-routes.ts';
import { DASH_ROUTES } from '../api/dash.ts';
import { open } from '../opslag/db.ts';
import { twoProjects } from '../testing.ts';
import { v1App } from '../api/v1.ts';

test('a new route is closed by default: every owner route against the lists', async () => {
  const t = await twoProjects();
  const routeKeys = (routes: { method: string; path: string }[], base: string) =>
    routes
      .filter((r) => r.method !== 'ALL')
      .map((r) => `${r.method} ${r.path.slice(base.length) || '/'}`);
  const ownerRoutes = routeKeys(
    v1App({ db: open(':memory:'), clock: () => new Date(), publicUrl: 'x' }).routes,
    '',
  );
  const accessRoutes = routeKeys(
    accessApp({ db: open(':memory:'), clock: () => new Date(), publicUrl: 'x' }).routes,
    '/v1',
  );

  // Listed routes are shared with the owner except for explicitly session-only routes.
  // Everything in access.ts is listed.
  const listed = new Set(Object.values(ROUTES).flat());
  for (const key of listed) {
    assert.ok(
      [
        ...ownerRoutes,
        ...INBOX_ROUTES,
        ...ZELF_MAIL_ROUTES,
        ...PERSOON_TAAK_ROUTES,
        ...PERSOONLIJKE_ROUTES,
        ...WERKVERSIE_ROUTES,
      ].includes(key),
      `${key} bestaat niet in v1.ts`,
    );
    assert.ok(accessRoutes.includes(key), `${key} staat in ROUTES maar access.ts kent hem niet`);
  }
  assert.deepEqual(
    new Set(accessRoutes),
    new Set([...listed, ...DASH_ROUTES, ...CONCEPT_ROUTES, PROJECT_STATUS_ROUTE, BIJLAGEN_UPLOAD]),
  );
  assert.ok(
    ownerRoutes.some((key) => !listed.has(key)),
    'er zijn routes die alleen de eigenaar heeft',
  );

  // Every owner route, called by each kind of non-owner: closed unless its list names it.
  const fill = (path: string) =>
    path
      .replace(':slug', 'a')
      .replace(':persoon', String(t.people.deelnemerA.id))
      .replace(':id', path.startsWith('/paginas') ? t.ids.gepubliceerdA : t.ids.taakA);
  const callers = [
    { name: 'deelnemer', call: t.asDeelnemerA, open: [...ROUTES.deelnemer, ...ROUTES.beheerder] },
    { name: 'beheerder', call: t.asBeheerderA, open: [...ROUTES.deelnemer, ...ROUTES.beheerder] },
    { name: 'projecttoken', call: t.asAgentA, open: ROUTES.projecttoken },
  ];
  for (const key of ownerRoutes) {
    const [method, path] = key.split(' ') as [string, string];
    for (const { name, call, open: reachable } of callers) {
      const res = await call(method, `/v1${fill(path)}`, method === 'GET' ? undefined : {});
      const closed = res.status === 404 && /^onbekende route /.test(res.body?.error ?? '');
      assert.equal(closed, !reachable.includes(key), `${name}: ${key} → ${res.status}`);
    }
  }
});
