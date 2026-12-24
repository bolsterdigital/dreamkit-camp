import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { administrative, decideScope, latestRun, validProof } from './scope.mjs';
import { browser, gate } from './gate.mjs';

const pr = { pull_request: { base: { sha: 'base' }, head: { sha: 'head' }, draft: false } };
const parents = ['base', 'head'];
const plan = [
  'docs/plans/HANDOFF.md',
  'docs/plans/TODO.md',
  'docs/plans/_reconcile/drift-log.md',
  'docs/plans/briefs/sam-120-ci-minuten.md',
  'docs/plans/done/2026-12.md',
  'docs/reports/sam-120-ci-minuten.md',
  'docs/plans/werkafspraken.md',
  'docs/plans/draaiboeken/live.md',
  'docs/reference/architectuur.md',
  '.dash-docs/dreamkit-camp-sam-120-ci-minuten.json',
];
const workflow = readFileSync(
  new URL('../../.github/workflows/verify.yml', import.meta.url),
  'utf8',
);

test('PR scope of planning, source, product docs, fixtures, CI and unknown paths', () => {
  assert.equal(decideScope('pull_request', pr, 'merge', parents, plan), 'admin');
  for (const path of [
    'src/app.ts',
    'docs/reference/ci.md',
    'docs/reference/sam-35-proefnotitie.md',
    'src/blocks/fixtures/fallback.md',
    'migrations/035.sql',
    '.github/workflows/verify.yml',
    'scripts/ci/scope.mjs',
    ' package.json',
    ' docs/plans/TODO.md',
    'package-lock.json',
    'unknown.md',
  ]) {
    assert.equal(decideScope('pull_request', pr, 'merge', parents, [...plan, path]), 'full', path);
  }
  assert.equal(administrative([]), false);
  assert.equal(decideScope('pull_request', pr, 'merge', ['wrong', 'head'], plan), 'full');
  assert.equal(decideScope('pull_request', pr, 'merge', parents, []), 'full');
  // --no-renames yields both old and new names, including a moved/deleted fixture.
  assert.equal(
    decideScope('pull_request', pr, 'merge', parents, [
      'docs/reference/sam-35-proefnotitie.md',
      'docs/plans/fixture.md',
    ]),
    'full',
  );
  assert.equal(
    decideScope(
      'pull_request',
      { pull_request: { ...pr.pull_request, draft: true } },
      'merge',
      parents,
      ['src/app.ts'],
    ),
    'draft',
  );
});

test('every reference document that code or a test reads counts as a product change', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const files = ['src', 'scripts'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true })
      .map((name) => join(dir, name))
      .filter((name) => /\.(ts|mjs)$/.test(name) && !name.startsWith(join('scripts', 'ci'))),
  );
  // A path in a URL is read; a mention in a comment is not.
  const read = files.flatMap((name) =>
    [
      ...readFileSync(join(root, name), 'utf8').matchAll(/['"`][./]*(docs\/reference\/[^'"`]+)/g),
    ].map(([, path]) => path),
  );
  for (const path of ['docs/reference/ci.md', 'docs/reference/sam-35-proefnotitie.md'])
    assert.ok(read.includes(path), path);
  for (const path of read) assert.equal(administrative([path]), false, path);
});

test('push and manual scope: planning is cheap, any direct product push requires all tests', () => {
  const push = { before: 'old', after: 'new' };
  assert.equal(decideScope('push', push, 'new', ['old'], plan), 'admin');
  assert.equal(decideScope('push', push, 'new', ['old'], ['src/app.ts']), 'full');
  assert.equal(decideScope('push', { ...push, forced: true }, 'new', ['old'], plan), 'full');
  assert.equal(decideScope('push', push, 'wrong', ['old'], plan), 'full');
  assert.equal(decideScope('workflow_dispatch', {}, 'new', ['old'], plan), 'full');
});

test('prior proof requires a successful full PR attempt, exact head/tree and trusted repository', () => {
  const run = {
    id: 1,
    run_attempt: 2,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    head_sha: 'head',
    path: '.github/workflows/verify.yml',
    head_repository: { full_name: 'owner/repo' },
  };
  const proof = { schema: 1, scope: 'full', head: 'head', tree: 'tree', run: '1', attempt: '2' };
  const good = (p, r) => validProof(p, r, 'head', 'tree', 'owner/repo');
  assert.equal(good(proof, run), true);
  for (const p of [
    { tree: 'other' },
    { head: 'other' },
    { scope: 'draft' },
    { attempt: '1' },
    { run: '0' },
  ])
    assert.equal(good({ ...proof, ...p }, run), false);
  for (const r of [
    { conclusion: 'failure' },
    { conclusion: 'cancelled' },
    { event: 'push' },
    { path: '.github/workflows/other.yml' },
    { head_repository: { full_name: 'fork/repo' } },
  ])
    assert.equal(good(proof, { ...run, ...r }), false);
});

test('a later failed, cancelled or pending PR run suppresses older full evidence', () => {
  const success = { status: 'completed', conclusion: 'success', id: 1 };
  const newer = { ...success, id: 2 };
  assert.equal(latestRun([success]), success);
  assert.equal(latestRun([newer, success]), newer);
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    assert.equal(latestRun([{ ...newer, conclusion }, success]), null);
  }
  assert.equal(latestRun([{ ...newer, status: 'in_progress', conclusion: null }, success]), null);
  assert.equal(latestRun([]), null);
});

const outcomes = (scope) =>
  Object.fromEntries(
    ['scope', 'dependencies', 'quick', ...browser].map((id) => [
      id,
      {
        outcome:
          id === 'scope' ||
          scope === 'full' ||
          (scope === 'draft' && ['dependencies', 'quick'].includes(id))
            ? 'success'
            : 'skipped',
      },
    ]),
  );

test('stable gate rejects cancelled, failed, missing and unexpectedly skipped required checks', () => {
  for (const scope of ['admin', 'reused', 'full'])
    assert.doesNotThrow(() => gate(scope, outcomes(scope)));
  assert.throws(() => gate('draft', outcomes('draft')), /ready for review/);
  assert.throws(() => gate('unknown', outcomes('full')));
  for (const outcome of ['failure', 'cancelled', 'skipped', undefined]) {
    const results = outcomes('full');
    results.bewaarstatus = { outcome };
    assert.throws(() => gate('full', results), /bewaarstatus/);
  }
  assert.throws(() => gate('admin', outcomes('full')));
  assert.throws(() => gate('admin', { ...outcomes('admin'), scope: { outcome: 'failure' } }));
});

test('every browser step remains in the required gate', () => {
  const actual = [
    ...workflow.matchAll(/- id: ([\w-]+)\s+if: steps\.scope\.outputs\.scope == 'full'\s+run:/g),
  ].map((match) => match[1]);
  assert.deepEqual(actual, browser);
});

test('only updates of the same PR share a group and cancel in-progress verification', () => {
  // GitHub replaces a pending run in the same group even without cancel-in-progress.
  const group = workflow.match(/^  group: (.+)$/m)[1];
  assert.match(
    workflow,
    /^  cancel-in-progress: \$\{\{ github.event_name == 'pull_request' \}\}$/m,
  );
  const key = (event, run, number) =>
    group
      .replace('${{ github.event_name }}', event)
      .replace('${{ github.event.pull_request.number || github.run_id }}', number ?? run);
  assert.equal(key('pull_request', 1, 106), key('pull_request', 2, 106));
  assert.notEqual(key('pull_request', 1, 106), key('pull_request', 3, 107));
  const groups = [
    key('push', 4), // A running
    key('push', 5), // B waiting for capacity
    key('push', 6), // C planning only
    key('workflow_dispatch', 7),
    key('workflow_dispatch', 8),
  ];
  assert.equal(new Set(groups).size, groups.length);
  assert.equal(
    decideScope('push', { before: 'A', after: 'B' }, 'B', ['A'], ['migrations/035.sql']),
    'full',
  );
  assert.equal(decideScope('push', { before: 'B', after: 'C' }, 'C', ['B'], plan), 'admin');
});

test('only known planning documents and Dash metadata can skip tests on push, draft and ready', () => {
  const draft = { pull_request: { ...pr.pull_request, draft: true } };
  const scopes = (paths) => [
    decideScope('push', { before: 'base', after: 'head' }, 'head', ['base'], paths),
    decideScope('pull_request', draft, 'merge', parents, paths),
    decideScope('pull_request', pr, 'merge', parents, paths),
  ];
  assert.deepEqual(scopes(plan), ['admin', 'admin', 'admin']);
  const product = ['full', 'draft', 'full'];
  for (const dir of ['docs/plans', 'docs/reports', '.dash-docs']) {
    for (const file of [
      'probe.test.mjs',
      'test.js',
      'probe.test.ts',
      'probe.unknown',
      'package.json',
      'nested/probe.md',
    ]) {
      const path = dir + '/' + file;
      // A single name for either add or delete, both names for --no-renames.
      assert.deepEqual(scopes([path]), product, path);
      assert.deepEqual(scopes([path, ...plan]), product, path);
      assert.deepEqual(scopes([...plan, path]), product, path);
    }
  }
  for (const path of [
    'docs/plans/briefs/probe.test.mjs',
    'docs/plans/done/probe.js',
    'docs/reports/sam-26/probe.ts',
    '.dash-docs/dreamkit-camp-probe.test.mjs',
  ]) {
    assert.deepEqual(scopes([path]), product, path);
  }
  assert.throws(() => gate('draft', outcomes('draft')), /ready for review/);
});
