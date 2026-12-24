// Decide from the actual checked-out tree. Unknown paths or missing history need
// full verification. --no-renames represents a move as a deletion + addition.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const gitRaw = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const git = (...args) => gitRaw(...args).trim();
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', timeout: 30_000 });

// Node discovers tests outside src too. Only skip known document layouts,
// never whole directories, executable extensions or arbitrary JSON configs.
const adminPaths = [
  /^docs\/plans\/(?:HANDOFF|TODO|_reconcile\/drift-log|camp-meldingen-en-dreamkit-menu|sam-46-ontwerp|werkafspraken)\.md$/,
  /^docs\/plans\/(?:briefs|done|draaiboeken)\/[a-z0-9-]+\.md$/,
  /^docs\/reports\/(?:sam-\d+\/)?[a-z0-9-]+\.md$/,
  // Reference documents, except the two that are test input: the CI contract
  // (gates/browser-proofs.test.mjs) and a note (verifieer-documentblokken.mjs).
  /^docs\/reference\/(?!(?:ci|sam-35-proefnotitie)\.md$)[a-z0-9-]+\.md$/,
  /^\.dash-docs\/dreamkit-(?:camp|samen)-[a-z0-9-]+\.json$/,
];

export function administrative(paths) {
  return (
    paths.length > 0 && paths.every((path) => adminPaths.some((pattern) => pattern.test(path)))
  );
}

export function decideScope(eventName, event, head, parents, changedPaths) {
  if (eventName === 'pull_request') {
    const pr = event.pull_request;
    if (!pr || parents.length !== 2 || parents[0] !== pr.base.sha || parents[1] !== pr.head.sha)
      return 'full';
    if (administrative(changedPaths)) return 'admin';
    return pr.draft ? 'draft' : 'full';
  }
  if (
    eventName === 'push' &&
    event.after === head &&
    !event.forced &&
    !event.created &&
    !event.deleted
  ) {
    if (administrative(changedPaths)) return 'admin';
  }
  return 'full';
}

export function validProof(proof, run, head, tree, repository) {
  return (
    run.event === 'pull_request' &&
    run.status === 'completed' &&
    run.conclusion === 'success' &&
    run.head_sha === head &&
    run.path === '.github/workflows/verify.yml' &&
    run.head_repository?.full_name === repository &&
    proof.schema === 1 &&
    proof.scope === 'full' &&
    proof.head === head &&
    proof.tree === tree &&
    proof.run === String(run.id) &&
    proof.attempt === String(run.run_attempt)
  );
}

// A main push can reuse a green, full PR run only when the exact tested tree
// was merged. The small JSON artifact is read as data; no PR artifact is run.
// A direct push, missing/expired proof, rerun, mismatch or API error falls back.
export function latestRun(runs) {
  // The endpoint is ordered newest first. A later cancelled/failed run must
  // never be bypassed by selecting an older success on the same head.
  const run = runs[0];
  return run?.status === 'completed' && run.conclusion === 'success' ? run : null;
}

function priorProof(head, tree) {
  const repository = process.env.GITHUB_REPOSITORY;
  const runs = JSON.parse(
    gh(
      'api',
      `repos/${repository}/actions/workflows/verify.yml/runs?event=pull_request&head_sha=${head}&per_page=1`,
    ),
  ).workflow_runs;
  const run = latestRun(runs);
  if (!run) return null;
  const dir = mkdtempSync(join(tmpdir(), 'camp-verify-'));
  try {
    gh(
      'run',
      'download',
      String(run.id),
      '--repo',
      repository,
      '--name',
      `verify-proof-${run.run_attempt}`,
      '--dir',
      dir,
    );
    const proof = JSON.parse(readFileSync(join(dir, 'proof.json'), 'utf8'));
    return validProof(proof, run, head, tree, repository) ? run.id : null;
  } catch {
    // An unavailable or malformed receipt cannot substitute for a new run.
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function scope() {
  const head = git('rev-parse', 'HEAD');
  if (head !== process.env.GITHUB_SHA) throw new Error('Checkout differs from event SHA');
  let result = 'full';
  try {
    const eventName = process.env.GITHUB_EVENT_NAME;
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const parents = git('show', '-s', '--format=%P', head).split(' ');
    const base = eventName === 'pull_request' ? event.pull_request.base.sha : event.before;
    const paths = base
      ? gitRaw('diff', '--name-only', '--no-renames', '-z', base, head, '--')
          .split('\0')
          .filter(Boolean)
      : [];
    result = decideScope(eventName, event, head, parents, paths);
    const singleMerge =
      eventName === 'push' &&
      event.after === head &&
      parents.length === 2 &&
      parents[0] === event.before &&
      !event.forced &&
      !event.created &&
      !event.deleted;
    if (result === 'full' && singleMerge) {
      const reused = priorProof(parents[1], git('rev-parse', 'HEAD^{tree}'));
      if (reused) {
        console.log(`Reusing full PR verification from run ${reused} (identical Git tree).`);
        result = 'reused';
      }
    }
  } catch (error) {
    console.log(`Full verification required: ${error.message}`);
    result = 'full';
  }
  console.log(`Verification scope: ${result}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `scope=${result}\n`);
}

function receipt() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const proof = {
    schema: 1,
    scope: 'full',
    head: event.pull_request.head.sha,
    tree: git('rev-parse', 'HEAD^{tree}'),
    run: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
  };
  if (
    git('rev-parse', 'HEAD') !== process.env.GITHUB_SHA ||
    git('rev-parse', 'HEAD^2') !== proof.head ||
    git('status', '--porcelain', '--untracked-files=no')
  ) {
    throw new Error('Tracked checkout changed during verification');
  }
  writeFileSync(process.argv[3], JSON.stringify(proof));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'receipt') receipt();
  else scope();
}
