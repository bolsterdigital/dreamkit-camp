// Every scripts/verifieer-*.mjs runs in .github/workflows/verify.yml, directly or through an npm
// script, or stands as a local proof in the CI contract (docs/reference/ci.md) with its reason
// and the files it goes with. Without this a new proof can stay out of CI while CI is green
// (SAM-126: the reorg audit found verifieer-taakvertaling.mjs in neither place). Runs in
// `npm test`, so in `npm run verify`.
//
// The contract is test input here, so a change to it counts as a product change in
// scripts/ci/scope.mjs. This file stays out of scripts/ci/: the test that guards that rule does
// not look there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WORKFLOW = '.github/workflows/verify.yml';
const CONTRACT = 'docs/reference/ci.md';
const HEADING = '## Lokale proeven';

/** The shell lines of the workflow's `run:` steps. A name, a path or a comment runs nothing. */
export function runLines(workflow) {
  const lines = [];
  let block = -1; // indent of the `run: |` whose lines we are in
  for (const line of workflow.split('\n')) {
    const indent = line.search(/\S/);
    if (indent === -1) continue;
    if (block >= 0 && indent > block) {
      lines.push(line.trim());
      continue;
    }
    block = -1;
    const run = /^(\s*(?:- )?)run:\s*(.*)$/.exec(line);
    if (!run) continue;
    if (/^[|>]/.test(run[2])) block = run[1].length;
    else lines.push(run[2]);
  }
  return lines.filter((line) => !line.startsWith('#'));
}

/** The proofs that a shell line starts, following `npm run <name>` into package.json. */
function started(line, npmScripts, seen = new Set()) {
  const proofs = [...line.matchAll(/\bnode (?:\S+ )*?scripts\/(verifieer-[\w-]+\.mjs)/g)].map(
    ([, name]) => name,
  );
  for (const [, name] of line.matchAll(/\bnpm run ([\w:-]+)/g)) {
    if (seen.has(name) || !npmScripts[name]) continue;
    seen.add(name);
    proofs.push(...started(npmScripts[name], npmScripts, seen));
  }
  return proofs;
}

/** The rows under "Lokale proeven": the script, why it is not in CI, and when to run it. */
export function localProofs(contract) {
  const [, section = ''] = contract.split(`\n${HEADING}\n`);
  return section
    .split(/\n## /)[0]
    .split('\n')
    .filter((line) => /^\|.*verifieer-/.test(line))
    .map((line) => {
      const [name, reason = '', files = ''] = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      return { name: /verifieer-[\w-]+\.mjs/.exec(name)?.[0] ?? name, reason, files };
    });
}

/** What is wrong between the proofs on disk, the workflow and the contract. */
export function problems({ proofs, workflow, npmScripts, contract }) {
  const inCi = new Set(runLines(workflow).flatMap((line) => started(line, npmScripts)));
  const local = localProofs(contract);
  const names = new Set(local.map(({ name }) => name));
  return [
    ...proofs
      .filter((name) => !inCi.has(name) && !names.has(name))
      .map((name) => `scripts/${name} draait niet in ${WORKFLOW} en staat niet in ${CONTRACT}`),
    ...local.flatMap(({ name, reason, files }) => [
      ...(proofs.includes(name) ? [] : [`${CONTRACT} noemt ${name}, maar dat script bestaat niet`]),
      ...(inCi.has(name) ? [`${CONTRACT} noemt ${name} lokaal, maar hij draait in CI`] : []),
      ...(reason && files ? [] : [`${CONTRACT} noemt ${name} zonder reden of zonder bestanden`]),
    ]),
  ];
}

test('every browser proof runs in CI or stands in the contract as a local proof', () => {
  const read = (path) => readFileSync(join(ROOT, path), 'utf8');
  const proofs = readdirSync(join(ROOT, 'scripts')).filter((name) =>
    /^verifieer-.*\.mjs$/.test(name),
  );
  assert.ok(proofs.length > 0);
  assert.deepEqual(
    problems({
      proofs,
      workflow: read(WORKFLOW),
      npmScripts: JSON.parse(read('package.json')).scripts,
      contract: read(CONTRACT),
    }),
    [],
  );
});

test('a proof counts as run only where a step starts it, and a local proof must be real', () => {
  const contract = (...rows) =>
    `# CI\n\n${HEADING}\n\n| Proef | Reden | Bij |\n| --- | --- | --- |\n${rows.join('\n')}\n\n## Deploy\n\n| verifieer-deploy.mjs | a | b |\n`;
  const good = {
    proofs: ['verifieer-a.mjs', 'verifieer-b.mjs', 'verifieer-c.mjs', 'verifieer-d.mjs'],
    workflow: [
      '      - id: a',
      '        run: node scripts/verifieer-a.mjs --chrome',
      '      - run: npm run test:b',
      '      - id: c',
      '        run: |',
      '          # first the short one',
      '          node scripts/verifieer-c.mjs',
      '      - name: done',
    ].join('\n'),
    npmScripts: { 'test:b': 'npm run b', b: 'node scripts/verifieer-b.mjs' },
    contract: contract('| `verifieer-d.mjs` | vraagt een model | `src/d.ts` |'),
  };
  assert.deepEqual(problems(good), []);

  const only = (change, pattern) => {
    const found = problems({ ...good, ...change });
    assert.equal(found.length, 1, found.join('\n'));
    assert.match(found[0], pattern);
  };
  only({ proofs: [...good.proofs, 'verifieer-proef.mjs'] }, /verifieer-proef\.mjs draait niet/);
  only({ contract: contract() }, /verifieer-d\.mjs draait niet/);
  only({ contract: '# CI\n' }, /verifieer-d\.mjs draait niet/);
  only({ npmScripts: {} }, /verifieer-b\.mjs draait niet/);
  // A mention that starts nothing: a comment, a step's name, an artifact path.
  for (const mention of [
    '      # run: node scripts/verifieer-a.mjs',
    '        name: node scripts/verifieer-a.mjs',
    '          path: scripts/verifieer-a.mjs',
    '        run: |\n          # node scripts/verifieer-a.mjs',
  ]) {
    const workflow = good.workflow.replace(/^.*verifieer-a.*$/m, mention);
    only({ workflow }, /verifieer-a\.mjs draait niet/);
  }
  const row = '| `verifieer-d.mjs` | vraagt een model | `src/d.ts` |';
  only({ contract: contract(row, '| `verifieer-weg.mjs` | r | f |') }, /weg\.mjs, maar dat script/);
  only({ contract: contract(row, '| `verifieer-a.mjs` | r | f |') }, /a\.mjs lokaal, maar hij/);
  only({ contract: contract('| `verifieer-d.mjs` |  | `src/d.ts` |') }, /zonder reden/);
});
