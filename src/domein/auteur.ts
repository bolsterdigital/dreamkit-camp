// Who wrote or did something, as a name to show: the one rule for the pages, the inbox and the
// mail (SAM-71, SAM-88). On shared content the owner token, every agent and the person with the
// flag eigenaar are Jaap: he answers for what agents write on his behalf. Where only Jaap reads,
// on a concept and in his own channel, an agent keeps its name, so he sees which agent drafted
// it. Before SAM-88 web.ts and meldingen.ts each wrote this rule, and in PR planning#60 the copy in
// web.ts showed a private concept with the shared name. scripts/gates/import-rules.test.mjs
// keeps web/ and meldingen/ on this file.

import type { kopijVoor } from '../taal/kopij.ts';

type Tekst = ReturnType<typeof kopijVoor>['tekst'];

/** The owner, as people outside Bolster know him. */
export const EIGENAAR = 'Jaap';

/** Whether an actor of the log is Jaap on shared content. `eigenaar`: the person with the flag. */
export const isJaap = (actor: string, eigenaar: number | null): boolean =>
  actor === 'eigenaar' ||
  actor.startsWith('agent:') ||
  (eigenaar !== null && actor === `persoon:${eigenaar}`);

/**
 * An actor of the log (eigenaar, agent:<naam>, persoon:<id>) as a name on shared content: Jaap,
 * the member's name from `lid`, or the reader's word for a former member. Undefined for an actor
 * that is none of these, such as Camp itself; the caller says what it shows then.
 */
export function gedeeldeNaam(
  actor: string,
  eigenaar: number | null,
  lid: (persoon: number) => string | undefined,
  tekst: Tekst,
): string | undefined {
  if (isJaap(actor, eigenaar)) return EIGENAAR;
  if (actor.startsWith('persoon:')) return lid(Number(actor.slice(8))) ?? tekst('formerMember');
  return undefined;
}

/**
 * The same actor where only Jaap reads (a concept, his own channel): an agent keeps its name,
 * as in ‘Jaap (agent proef)’; anyone else is `gedeeld`, the name on shared content.
 */
export const naamVoorJaap = (actor: string, gedeeld: string, tekst: Tekst): string =>
  actor.startsWith('agent:') ? tekst('agentName', EIGENAAR, actor.slice(6)) : gedeeld;
