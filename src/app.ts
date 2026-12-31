// The HTTP app. One API is the source of truth (docs/reference/architectuur.md § CLI en
// MCP): the CLI, the MCP server and the web pages are all thin layers over these routes.
// Every refusal is one line: { "error": "<Nederlandse regel>" }.
//
// Who is asking decides which app answers /v1 (architectuur § Inlog en rechten):
//   - Authorization: Bearer <SAMEN_TOKEN>  → the owner, all of v1.ts; without X-Samen-Agent
//     the log names the person with the flag eigenaar (SAM-18), so what Jaap does with the
//     CLI and what he does in the app is one actor; with it, agent:<naam>;
//   - Authorization: Bearer <SAMEN_BACKUP_TOKEN> → only GET /v1/backup;
//   - Authorization: Bearer <projecttoken> → access.ts, role projecttoken, its one project;
//   - no Authorization, a session cookie   → access.ts, as that person;
//   - anything else                        → 401.
// A bearer header that does not match is a 401 even when a session cookie is present too:
// what the client said it is, it must be. A cookie-authenticated write must come from this
// site itself (Origin), so another site cannot make a logged-in browser act.
// JSON bodies under /v1 are at most MAX_BODY_BYTES. PDF uploads have their own limit.
// Too big is a 422 like any other body that does not fit, not a 413: a refusal has one of the
// statuses of CLAUDE.md frozen decision 2.

import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { backupTokenError } from './config.ts';
import { snapshot } from './opslag/backup.ts';
import { bodyLimit } from 'hono/body-limit';
import { accessApp } from './toegang/access.ts';
import { body } from './api/bodies.ts';
import { DashCode, exchangeDashCode, matchDashToken } from './api/dash.ts';
import { get, type Db } from './opslag/db.ts';
import { Refusal, respondToError } from './errors.ts';
import { mcpHttp } from './api/mcp-http.ts';
import { authApp, type OidcOptions } from './toegang/oidc.ts';
import type { Env, Principal } from './toegang/principal.ts';
import { owner as ownerPerson } from './domein/people.ts';
import { matchProjectToken, type ProjectToken } from './toegang/project-tokens.ts';
import { readSession } from './toegang/session.ts';
import { v1App } from './api/v1.ts';
import { webApp } from './web/web.ts';
import { refusalPage } from './web/weigerpagina.ts';

export type AppOptions = {
  version: string;
  gerichtDelen?: boolean;
  /** Without a database the app only answers /health. */
  db?: Db;
  /** The owner token (SAMEN_TOKEN); empty means nobody is the owner. */
  token?: string;
  /** Only the full recovery copy; empty disables the backup route. */
  backupToken?: string;
  /** Agents' tokens, one project each (SAMEN_PROJECT_TOKENS). */
  projectTokens?: ProjectToken[];
  /** Login with Dreamkit ID; without it nobody logs in. */
  oidc?: OidcOptions | null;
  /** Signs the session cookie (AUTH_SECRET); empty means no sessions. */
  authSecret?: string;
  /** Secure (and __Host-) cookies; off only for a local http setup. */
  secureCookies?: boolean;
  publicUrl?: string;
  /** Time zone of the dates and times on the web pages (SAMEN_TZ). */
  timeZone?: string;
  /** Checks the pause and unsubscribe links in a mail (MAIL_LINK_SECRET). */
  linkSecret?: string;
  /** The clock; tests pin it. */
  now?: () => Date;
};

/** Hash both sides first, so the comparison is constant-time whatever the lengths. */
function sameToken(given: string, want: string): boolean {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(given), digest(want));
}

/** An agent names itself in X-Samen-Agent; the log then says agent:<naam>. */
const AGENT = /^[a-z0-9][a-z0-9-]{0,39}$/;

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Ample for what the API takes: its two largest text fields are 100,000 characters each. */
export const MAX_BODY_BYTES = 1024 * 1024;

export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  const publicUrl = options.publicUrl ?? 'https://camp.dreamkit.eu';
  const origin = new URL(publicUrl).origin;
  const clock = options.now ?? (() => new Date());
  const cookies = { secret: options.authSecret ?? '', secure: options.secureCookies ?? true };

  /** A request from a page of this site: the browser says so in Origin. */
  const sameOrigin = (c: Context) => c.req.header('origin') === origin;

  app.onError(respondToError);
  app.notFound((c) => c.json({ error: `onbekende route ${c.req.method} ${c.req.path}` }, 404));

  app.get('/health', (c) => c.json({ ok: true, version: options.version }));

  const db = options.db;
  if (!db) return app;

  const { backupToken } = options;
  const backupError = backupTokenError(
    backupToken,
    [options.token, options.authSecret, options.linkSecret, options.oidc?.clientSecret],
    options.projectTokens ?? [],
  );
  if (backupError) throw new Error(backupError);

  // A refused login is a page, not JSON: it is a browser that lands here.
  const auth = authApp({ db, oidc: options.oidc ?? null, cookies, publicUrl, clock, sameOrigin });
  auth.onError((err, c) =>
    err instanceof Refusal ? refusalPage(c, err.status, err.message) : respondToError(err, c),
  );
  app.route('/auth', auth);

  const owner = new Hono<Env>();
  owner.onError(respondToError);
  owner.notFound((c) => c.json({ error: `onbekende route ${c.req.method} ${c.req.path}` }, 404));
  owner.route(
    '/v1',
    v1App({ db, clock, publicUrl, timeZone: options.timeZone, gerichtDelen: options.gerichtDelen }),
  );
  const others = accessApp({
    db,
    clock,
    publicUrl,
    timeZone: options.timeZone,
    gerichtDelen: options.gerichtDelen,
  });

  /** The person whose session cookie this request carries, if it still holds. */
  const sessionPerson = async (c: Context): Promise<Principal | null> => {
    const session = await readSession(c, cookies, clock());
    // The person must still exist and still be this Dreamkit ID: unlinking ends the session.
    const person =
      session &&
      get(
        db,
        'SELECT id FROM personen WHERE id = ? AND subject = ?',
        session.persoon,
        session.subject,
      );
    if (!person) return null;
    return {
      soort: 'persoon',
      persoon: Number(person.id),
      subject: session!.subject,
      actor: `persoon:${person.id}`,
    };
  };

  app.route(
    '/',
    mcpHttp({
      db,
      publicUrl,
      clock,
      sessionPerson,
      loginEnabled: !!(options.oidc && cookies.secret),
      access: others,
      projects: options.projectTokens ?? [],
      maxBody: MAX_BODY_BYTES,
    }),
  );

  /** Who this request is, or the refusal. */
  const principal = async (c: Context): Promise<Principal | Response> => {
    const header = c.req.header('authorization');
    if (header !== undefined) {
      const given = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (given && options.token && sameToken(given, options.token)) {
        const agent = c.req.header('x-samen-agent');
        if (agent !== undefined && !AGENT.test(agent))
          return c.json(
            { error: 'X-Samen-Agent: kleine letters, cijfers en streepjes, hooguit 40 tekens' },
            422,
          );
        const me = ownerPerson(db);
        if (agent)
          return {
            soort: 'eigenaar',
            actor: `agent:${agent}`,
            persoon: me ? Number(me.id) : undefined,
          };
        // Nobody with the flag yet: the log says eigenaar, as it did before SAM-18.
        return {
          soort: 'eigenaar',
          actor: me ? `persoon:${me.id}` : 'eigenaar',
          persoon: me ? Number(me.id) : undefined,
        };
      }
      // The token's own name is the actor; X-Samen-Agent cannot rename it.
      const dash = matchDashToken(db, given);
      if (dash) return dash;
      const project = matchProjectToken(options.projectTokens ?? [], given);
      if (project)
        return {
          soort: 'projecttoken',
          naam: project.naam,
          project: project.project,
          actor: `agent:${project.naam}`,
        };
      return c.json({ error: 'geen geldig token' }, 401);
    }

    const person = await sessionPerson(c);
    if (!person) return c.json({ error: 'geen geldig token' }, 401);
    if (!SAFE.has(c.req.method) && !sameOrigin(c))
      return c.json({ error: 'een wijziging kan alleen vanaf Camp zelf' }, 403);
    return person;
  };

  const begrensApiBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'de body is te groot: hooguit 1 MB' }, 422),
  });
  app.use('/v1/*', (c, next) =>
    c.req.method === 'POST' &&
    (/^\/v1\/paginas\/[a-f0-9]{7}\/(bijlagen|screenshots)$/.test(c.req.path) ||
      /^\/v1\/werkversies\/[a-f0-9-]{36}\/bijlagen$/.test(c.req.path) ||
      /^\/v1\/(?:taken|persoonlijke-concepten)\/[a-f0-9]{7}\/bijlagen$/.test(c.req.path) ||
      (/^\/v1\/(taken|paginas)\/[a-f0-9]{7}\/reacties$/.test(c.req.path) &&
        /^multipart\/form-data\s*;/i.test(c.req.header('content-type') ?? '')))
      ? next()
      : begrensApiBody(c, next),
  );

  app.post('/v1/dash/koppelen', async (c) => {
    c.header('Cache-Control', 'no-store');
    const { code } = await body(c, DashCode);
    return c.json(exchangeDashCode(db, code, clock().toISOString()));
  });

  // The full recovery copy includes private work. No ordinary principal can reach it.
  // Other callers continue through the usual authentication and unknown-route responses.
  app.get('/v1/backup', async (c, next) => {
    const header = c.req.header('authorization') ?? '';
    if (!backupToken || !sameToken(header, `Bearer ${backupToken}`)) return next();
    c.header('Cache-Control', 'no-store');
    const bytes = await snapshot(db);
    const day = clock().toISOString().slice(0, 10);
    return c.body(bytes, 200, {
      'Content-Type': 'application/vnd.sqlite3',
      'Content-Disposition': `attachment; filename="samen-${day}.db"`,
    });
  });

  app.all('/v1/*', async (c) => {
    const who = await principal(c);
    const res =
      who instanceof Response
        ? who
        : await (who.soort === 'eigenaar' ? owner : others).fetch(c.req.raw, { principal: who });
    res.headers.set('Cache-Control', 'no-store');
    return res;
  });

  // The web pages for the person outside Bolster: a thin layer over `others`, as that person.
  app.route(
    '/',
    webApp({
      db,
      access: others,
      sessionPerson,
      sameOrigin,
      publicUrl,
      clock,
      timeZone: options.timeZone ?? 'Europe/Amsterdam',
      profielIssuer: options.oidc?.issuer,
      loginEnabled: !!(options.oidc && cookies.secret),
      linkSecret: options.linkSecret ?? '',
      authSecret: cookies.secret,
    }),
  );

  return app;
}
