// Project tokens (architectuur § Inlog en rechten): a token
// for an agent, bound to exactly one project. Whatever the agent is talked into, it reaches
// that one project and nothing else.
//
// The service never holds such a token, only its sha256, one entry per token in the env var
// SAMEN_PROJECT_TOKENS (Coolify env, from 1Password). Entries are separated by a newline or
// a semicolon; each is three words:
//
//   naam        sha256 van het token (64 hex)                                     project-slug
//   tafel-agent 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08  proefproject
//
// The boundary is the secret: the project comes from the entry the token's hash is on, never
// from anything the client sends. Revoking is deleting the entry and restarting. An entry
// that does not parse stops the service at start (fail closed). `samen projecttoken` makes a
// token and its entry.

import { createHash, timingSafeEqual } from 'node:crypto';

export type ProjectToken = {
  /** Who: `tafel-agent`; the log names it `agent:tafel-agent`. */
  naam: string;
  /** The project's slug; the token reaches this project and nothing else. */
  project: string;
  hash: Buffer;
};

/** A token shorter than this never matches, so a weak one cannot be issued by mistake. */
export const MIN_TOKEN_LENGTH = 32;

const NAAM = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/**
 * The entries of SAMEN_PROJECT_TOKENS. `others` are the owner token(s): a project token equal
 * to one of them would make the boundary depend on which check runs first.
 */
export function parseProjectTokens(text: string, others: string[] = []): ProjectToken[] {
  const owner = new Set(others.filter(Boolean).map((t) => sha256(t).toString('hex')));
  const names = new Set<string>();
  const hashes = new Set<string>();
  const tokens: ProjectToken[] = [];
  text.split(/[\n;]/).forEach((raw, i) => {
    const entry = raw.trim();
    if (!entry || entry.startsWith('#')) return;
    const where = `SAMEN_PROJECT_TOKENS regel ${i + 1}`;
    const words = entry.split(/\s+/);
    if (words.length !== 3) throw new Error(`${where}: verwacht "naam sha256 project"`);
    const [naam, hex, project] = words as [string, string, string];
    if (!NAAM.test(naam)) throw new Error(`${where}: naam ${naam} is geen slug (a-z, 0-9, -)`);
    if (!SHA256.test(hex)) throw new Error(`${where}: geen sha256 (64 kleine hex-tekens)`);
    if (!SLUG.test(project)) throw new Error(`${where}: project ${project} is geen slug`);
    if (names.has(naam)) throw new Error(`${where}: naam ${naam} staat er al`);
    if (hashes.has(hex)) throw new Error(`${where}: dit token staat er al`);
    if (owner.has(hex)) throw new Error(`${where}: token is gelijk aan SAMEN_TOKEN`);
    names.add(naam);
    hashes.add(hex);
    tokens.push({ naam, project, hash: Buffer.from(hex, 'hex') });
  });
  return tokens;
}

/** The entry this bearer token belongs to, or null. Every entry is compared, in constant time. */
export function matchProjectToken(tokens: ProjectToken[], given: string): ProjectToken | null {
  if (given.length < MIN_TOKEN_LENGTH) return null;
  const hash = sha256(given);
  let found: ProjectToken | null = null;
  for (const t of tokens) if (timingSafeEqual(hash, t.hash) && !found) found = t;
  return found;
}
