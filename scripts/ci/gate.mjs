import { fileURLToPath } from 'node:url';

const quick = ['dependencies', 'quick'];
export const browser = [
  'webkit',
  'werkgrens',
  'startpagina',
  'aan-zet',
  'inbox',
  'dreamkit-profiel',
  'dreamkit-menu',
  'linkerkolom',
  'passages',
  'passageconcepten',
  'reactielinks',
  'reactievermeldingen',
  'actiegroepen',
  'concepten',
  'documentblokken',
  'kanttekeningen',
  'paginaverwijzingen',
  'beeldblokken',
  'paginavermeldingen',
  'persoonlijke-concepten',
  'bewaarstatus',
  'volgen',
  'verzoeken',
  'afbeeldingen',
  'videobijlage',
];

export function gate(scope, results) {
  if (results.scope?.outcome !== 'success') throw new Error('Scope determination did not succeed');
  if (!['full', 'draft', 'admin', 'reused'].includes(scope))
    throw new Error('Unknown verification scope');
  const requireQuick = scope === 'full' || scope === 'draft';
  for (const id of [...quick, ...browser]) {
    const expected =
      scope === 'full' || (requireQuick && quick.includes(id)) ? 'success' : 'skipped';
    if (results[id]?.outcome !== expected)
      throw new Error(`${id}: expected ${expected}, got ${results[id]?.outcome}`);
  }
  // A ready transition can occur before a new workflow is queued. A green
  // draft check on the same SHA must never be accepted as full proof.
  if (scope === 'draft')
    throw new Error(
      'Quick checks passed. Mark the PR ready for review to run all required browser checks.',
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  gate(process.env.VERIFY_SCOPE, JSON.parse(process.env.STEP_RESULTS));
