// Stateless Streamable HTTP. Only the registered Claude callback may receive a code.
import { randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isSessionOwner } from '../toegang/access.ts';
import { get, run, tx, type Db } from '../opslag/db.ts';
import { handle, PROTOCOL_VERSIONS, tools } from './mcp.ts';
import type { Env, Principal } from '../toegang/principal.ts';
import { matchProjectToken, sha256, type ProjectToken } from '../toegang/project-tokens.ts';

const CLIENT = 'camp-claude';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const LIFETIME = 8 * 60 * 60;
const random = () => randomBytes(32).toString('base64url');

export function mcpHttp(opts: {
  db: Db;
  publicUrl: string;
  clock: () => Date;
  sessionPerson: (c: Context) => Promise<Principal | null>;
  loginEnabled: boolean;
  access: Hono<Env>;
  projects: ProjectToken[];
  maxBody: number;
}) {
  const app = new Hono();
  const { db, publicUrl } = opts;
  const resource = publicUrl + '/mcp';
  const metadata = publicUrl + '/.well-known/oauth-protected-resource/mcp';
  const now = () => Math.floor(opts.clock().getTime() / 1000);

  app.get('/.well-known/oauth-protected-resource/mcp', (c) =>
    c.json({ resource, authorization_servers: [publicUrl], scopes_supported: ['camp'] }),
  );
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: publicUrl,
      authorization_endpoint: publicUrl + '/oauth/authorize',
      token_endpoint: publicUrl + '/oauth/token',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['camp'],
    }),
  );

  app.use('/oauth/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    await next();
  });
  app.post('/oauth/authorize', bodyLimit({ maxSize: 1024 }));
  app.on(['GET', 'POST'], '/oauth/authorize', async (c) => {
    if (!opts.loginEnabled) return c.json({ error: 'inloggen is niet ingericht' }, 404);
    const q = c.req.query();
    if (
      q.client_id !== CLIENT ||
      q.redirect_uri !== CALLBACK ||
      q.resource !== resource ||
      q.response_type !== 'code' ||
      (q.scope !== undefined && q.scope !== 'camp') ||
      q.code_challenge_method !== 'S256' ||
      !/^[\w-]{43}$/.test(q.code_challenge ?? '') ||
      c.req.url.length > 1900
    )
      return c.json({ error: 'invalid_request' }, 400);
    const person = await opts.sessionPerson(c);
    if (c.req.method === 'GET') {
      if (!person)
        return c.redirect(
          '/auth/login?terug=' + encodeURIComponent('/oauth/authorize' + new URL(c.req.url).search),
        );
      c.header('Referrer-Policy', 'same-origin');
      return c.html(
        '<!doctype html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Claude verbinden met Camp</title><main><h1>Claude verbinden met Camp</h1><p>Claude krijgt acht uur toegang tot je projecten en kan namens jou taken en pagina’s lezen en wijzigen, binnen jouw projectrechten. Als Camp-eigenaar geef je Claude ook toestemming om projecten aan te maken.</p><form method="post"><input type="hidden" name="projecten_aanmaken" value="1"><button>Geef Claude toegang</button></form></main></html>',
      );
    }
    if (
      !person ||
      person.soort !== 'persoon' ||
      c.req.header('Origin') !== new URL(publicUrl).origin
    )
      return c.json({ error: 'access_denied' }, 403);
    const form = new URLSearchParams(await c.req.text());
    const code = random();
    tx(db, () => {
      run(db, 'DELETE FROM mcp_grants WHERE expires <= ?', now());
      run(
        db,
        'INSERT INTO mcp_grants (digest,persoon,subject,resource,challenge,expires,projecten_aanmaken) VALUES (?,?,?,?,?,?,?)',
        sha256(code),
        person.persoon,
        person.subject,
        resource,
        q.code_challenge!,
        now() + 300,
        Number(form.get('projecten_aanmaken') === '1' && isSessionOwner(db, person)),
      );
    });
    const target = new URL(CALLBACK);
    target.searchParams.set('code', code);
    if (q.state) target.searchParams.set('state', q.state);
    target.searchParams.set('iss', publicUrl);
    return c.redirect(target.href, 303);
  });

  app.use('/oauth/token', bodyLimit({ maxSize: 8192 }));
  app.post('/oauth/token', async (c) => {
    if (
      !opts.loginEnabled ||
      c.req.header('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded'
    )
      return c.json({ error: 'invalid_request' }, 400);
    const f = new URLSearchParams(await c.req.text());
    if (
      f.get('grant_type') !== 'authorization_code' ||
      f.get('client_id') !== CLIENT ||
      f.get('redirect_uri') !== CALLBACK ||
      f.get('resource') !== resource
    )
      return c.json({ error: 'invalid_request' }, 400);
    const verifier = f.get('code_verifier') ?? '';
    if (!/^[\w.~-]{43,128}$/.test(verifier)) return c.json({ error: 'invalid_grant' }, 400);
    const token = tx(db, () => {
      const digest = sha256(f.get('code') ?? '');
      const grant = get(
        db,
        'SELECT g.persoon FROM mcp_grants g JOIN personen p ON p.id=g.persoon AND p.subject=g.subject WHERE g.digest=? AND resource=? AND challenge=? AND expires>?',
        digest,
        resource,
        sha256(verifier).toString('base64url'),
        now(),
      );
      if (!grant) return null;
      const bearer = random();
      run(
        db,
        'UPDATE mcp_grants SET digest=?, challenge=NULL, expires=? WHERE digest=?',
        sha256(bearer),
        now() + LIFETIME,
        digest,
      );
      return bearer;
    });
    return token
      ? c.json({ access_token: token, token_type: 'Bearer', expires_in: LIFETIME, scope: 'camp' })
      : c.json({ error: 'invalid_grant' }, 400);
  });

  app.use('/mcp', bodyLimit({ maxSize: opts.maxBody }));
  app.all('/mcp', async (c) => {
    c.header('Cache-Control', 'no-store');
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(publicUrl).origin)
      return c.json({ error: 'onbekende herkomst' }, 403);
    const token = /^Bearer ([^\s]+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? '';
    const project = matchProjectToken(opts.projects, token);
    let who: Principal;
    let mcpProjectCreate = false;
    if (project)
      who = {
        soort: 'projecttoken',
        project: project.project,
        naam: project.naam,
        actor: 'agent:' + project.naam,
      };
    else {
      const row =
        opts.loginEnabled &&
        token &&
        get(
          db,
          'SELECT g.persoon,g.subject,g.projecten_aanmaken FROM mcp_grants g JOIN personen p ON p.id=g.persoon AND p.subject=g.subject WHERE g.digest=? AND resource=? AND challenge IS NULL AND expires>?',
          sha256(token),
          resource,
          now(),
        );
      if (!row) {
        c.header('WWW-Authenticate', `Bearer resource_metadata="${metadata}"`);
        return c.json({ error: 'geen geldig token' }, 401);
      }
      who = {
        soort: 'persoon',
        persoon: Number(row.persoon),
        subject: String(row.subject),
        actor: 'persoon:' + row.persoon,
      };
      mcpProjectCreate = row.projecten_aanmaken === 1;
    }
    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST');
      return c.body(null, 405);
    }
    const version = c.req.header('MCP-Protocol-Version');
    if (version && !PROTOCOL_VERSIONS.slice(0, -1).includes(version))
      return c.json({ error: 'onbekende protocolversie' }, 400);
    if (c.req.header('content-type')?.split(';')[0] !== 'application/json')
      return c.json({ error: 'verwacht JSON' }, 415);
    const msg = await c.req.json().catch(() => null);
    if (
      !msg ||
      msg.jsonrpc !== '2.0' ||
      typeof msg.method !== 'string' ||
      (msg.id !== undefined && !['string', 'number'].includes(typeof msg.id))
    )
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'ongeldig bericht' } },
        400,
      );
    if (msg.method === 'initialize' && msg.params?.protocolVersion === '2024-11-05')
      msg.params.protocolVersion = PROTOCOL_VERSIONS[0];
    const reply = await handle(
      { baseUrl: publicUrl, token: '', agent: undefined },
      msg,
      async (url, init) =>
        opts.access.fetch(new Request(url, init), { principal: who, mcpProjectCreate }),
      () => tools(mcpProjectCreate && isSessionOwner(db, who) ? 'remote-owner' : 'remote'),
      'remote',
    );
    return reply ? c.json(reply) : c.body(null, 202);
  });
  return app;
}
