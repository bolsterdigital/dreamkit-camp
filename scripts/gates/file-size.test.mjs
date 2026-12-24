// No tracked code file holds more than 1,000 lines, and the files that already do may only
// shrink: each against its ceiling in file-size.baseline.json. A copy catalogue may be exempt
// there, with its reason. A ceiling goes down in the change that shrinks the file (the gate
// says so) and goes up only by making the case in review. Runs in `npm test`, so in
// `npm run verify` (SAM-85).
// Rejected: a limit in bytes (a long line of CSS and of TypeScript do not cost a reader the
// same) and a test per file (a new large file would slip through).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const BASELINE = 'scripts/gates/file-size.baseline.json';
export const FILE_LIMIT = 1000;

/** What a reader navigates as code, or as data next to it. */
const CODE = /\.(?:[cm]?[jt]s|css|sql|sh|ya?ml|json)$/;

/**
 * Not counted. Migrations are forward-only and cannot be split once applied; fixtures are
 * inputs, not modules; the lockfile is generated.
 */
const NOT_COUNTED = /^migrations\/|(^|\/)fixtures\/|^package-lock\.json$/;

/** The lines of `text`; a final newline does not start another one. */
export const countLines = (text) =>
  text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);

/** The paths this gate reads. */
export const counted = (paths) => paths.filter((p) => CODE.test(p) && !NOT_COUNTED.test(p));

/** The tracked regular files; files deleted in the working tree are left out. */
function gitFiles() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((path) => {
      if (!path) return false;
      try {
        return lstatSync(join(ROOT, path)).isFile();
      } catch {
        return false;
      }
    });
}

/**
 * A count that may only go down. `grew`: past its ceiling, or past `limit` without one.
 * `shrank`: below its ceiling, so the baseline follows. `stale`: a ceiling or exemption for a
 * file that is within `limit` or gone, so the allowance leaves with its reason.
 */
export function ratchet(counts, { ceilings = {}, exempt = {} }, limit) {
  const grew = [];
  const shrank = [];
  const stale = [];
  for (const [path, n] of Object.entries(counts)) {
    if (path in exempt) continue;
    const ceiling = ceilings[path] ?? limit;
    if (n > ceiling) grew.push(`${path}: ${n} (ceiling ${ceiling})`);
  }
  for (const [path, ceiling] of Object.entries(ceilings)) {
    const n = counts[path] ?? 0;
    if (n <= limit) stale.push(`${path}: ${n}, within ${limit}; remove the ceiling`);
    else if (n < ceiling) shrank.push(`${path}: ${n} (ceiling ${ceiling})`);
  }
  for (const path of Object.keys(exempt)) {
    if (!(path in counts)) stale.push(`${path}: gone; remove the exemption`);
    else if (counts[path] <= limit)
      stale.push(`${path}: ${counts[path]}, within ${limit}; remove the exemption`);
  }
  return { grew, shrank, stale };
}

test('no code file grows past 1,000 lines or past its ceiling', () => {
  const paths = counted(gitFiles());
  assert.ok(paths.length > 100, 'found the tracked code');
  const counts = Object.fromEntries(
    paths.map((p) => [p, countLines(readFileSync(join(ROOT, p), 'utf8'))]),
  );
  const baseline = JSON.parse(readFileSync(join(ROOT, BASELINE), 'utf8'));
  const { grew, shrank, stale } = ratchet(counts, baseline, FILE_LIMIT);
  assert.deepEqual(grew, [], 'move a subject into a file of its own instead');
  assert.deepEqual(shrank, [], `fewer lines: lower these ceilings in ${BASELINE}`);
  assert.deepEqual(stale, [], `update ${BASELINE}`);
  for (const [path, reason] of Object.entries(baseline.exempt ?? {}))
    assert.ok(reason.length > 10, `${path}: an exemption names its reason`);
});

test('migrations, fixtures and the lockfile do not count; tests, scripts and styles do', () => {
  assert.deepEqual(
    counted([
      'migrations/001-init.sql',
      'scripts/fixtures/pagina.json',
      'src/blocks/fixtures/doc.md',
      'package-lock.json',
      'src/fonts/Inter.woff2',
      'README.md',
      'package.json',
      'src/web.ts',
      'src/web.test.ts',
      'src/passages.js',
      'src/static/camp.css',
      'scripts/verifieer-inbox.mjs',
    ]),
    [
      'package.json',
      'src/web.ts',
      'src/web.test.ts',
      'src/passages.js',
      'src/static/camp.css',
      'scripts/verifieer-inbox.mjs',
    ],
  );
});

test('a line count matches what an editor shows, with or without a final newline', () => {
  assert.equal(countLines(''), 0);
  assert.equal(countLines('a'), 1);
  assert.equal(countLines('a\n'), 1);
  assert.equal(countLines('a\nb'), 2);
  assert.equal(countLines('a\n\n'), 2);
});

test('a new large file or a grown one is red; a smaller one and a needless allowance are reported', () => {
  const counts = {
    'new-past-limit.ts': 1001,
    'at-limit.ts': 1000,
    'grew-past-ceiling.ts': 1201,
    'at-ceiling.ts': 1200,
    'shrank.ts': 1100,
    'back-under.ts': 900,
    'catalogue.ts': 5000,
    'small-catalogue.ts': 10,
  };
  const baseline = {
    ceilings: {
      'grew-past-ceiling.ts': 1200,
      'at-ceiling.ts': 1200,
      'shrank.ts': 1200,
      'back-under.ts': 1200,
      'deleted.ts': 1200,
    },
    exempt: {
      'catalogue.ts': 'copy, one entry per string',
      'small-catalogue.ts': 'copy, one entry per string',
      'deleted-catalogue.ts': 'copy, one entry per string',
    },
  };
  assert.deepEqual(ratchet(counts, baseline, FILE_LIMIT), {
    grew: ['new-past-limit.ts: 1001 (ceiling 1000)', 'grew-past-ceiling.ts: 1201 (ceiling 1200)'],
    shrank: ['shrank.ts: 1100 (ceiling 1200)'],
    stale: [
      'back-under.ts: 900, within 1000; remove the ceiling',
      'deleted.ts: 0, within 1000; remove the ceiling',
      'small-catalogue.ts: 10, within 1000; remove the exemption',
      'deleted-catalogue.ts: gone; remove the exemption',
    ],
  });
});
