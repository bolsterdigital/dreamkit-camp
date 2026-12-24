// A refusal: the request was understood and the answer is no. It reaches the client as
// `{ "error": "<one Dutch line>" }` with its status (CLAUDE.md, frozen decision 2); the
// CLI turns it into exit 1 plus exactly that line on stderr.

import type { Context } from 'hono';
import { z, ZodError } from 'zod';

// zod's own complaints in Dutch, for every schema: its `nl` locale, plus one plainer
// line for a missing field than "verwacht string, ontving undefined". A message a
// schema sets itself ("datum moet YYYY-MM-DD zijn") still wins over both.
z.config({
  ...z.locales.nl(),
  customError: (issue) =>
    issue.code === 'invalid_type' && issue.input === undefined ? 'ontbreekt' : undefined,
});

export type RefusalStatus = 401 | 403 | 404 | 409 | 422;

export class Refusal extends Error {
  readonly status: RefusalStatus;
  readonly veld?: string;
  constructor(status: RefusalStatus, message: string, veld?: string) {
    super(message.replace(/\s+/g, ' ').trim());
    this.status = status;
    this.veld = veld;
  }
}

export const unauthorized = (message: string) => new Refusal(401, message);
export const forbidden = (message: string) => new Refusal(403, message);
export const notFound = (message: string) => new Refusal(404, message);
export const conflict = (message: string) => new Refusal(409, message);
export const invalid = (message: string, veld?: string) => new Refusal(422, message, veld);

/** zod's first complaint as one line: "deadline: datum moet YYYY-MM-DD zijn". */
function zodLine(err: ZodError): string {
  const issue = err.issues[0];
  if (!issue) return 'ongeldige invoer';
  const where = issue.path.join('.');
  const what =
    issue.code === 'unrecognized_keys' ? `onbekend veld ${issue.keys.join(', ')}` : issue.message;
  return where ? `${where}: ${what}` : what;
}

// Only internal callers of access.fetch can read the field. The HTTP error body stays the same.
const fields = new WeakMap<Response, string>();
export const refusalField = (response: Response) => fields.get(response);

/** One error shape for every route; a stack trace stays in the log. */
export function respondToError(err: Error, c: Context): Response {
  if (err instanceof Refusal || err instanceof ZodError) {
    const response =
      err instanceof Refusal
        ? c.json({ error: err.message }, err.status)
        : c.json({ error: zodLine(err) }, 422);
    const field = err instanceof Refusal ? err.veld : err.issues[0]?.path.join('.');
    if (field) fields.set(response, field);
    return response;
  }
  console.error(err);
  return c.json({ error: 'interne fout; zie de log van dreamkit-camp' }, 500);
}
