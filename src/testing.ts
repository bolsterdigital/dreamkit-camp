// Test helpers: an app on an in-memory database with a pinned clock, and a request
// function that carries the owner token; for SAM-2 a fake Dreamkit ID and two projects.
// Not a *.test.ts file, so node --test skips it.

import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { Hono } from 'hono';
import type { CustomFetch } from 'openid-client';
import { createApp } from './app.ts';
import { open, type Db } from './opslag/db.ts';
import { parseProjectTokens, sha256 } from './toegang/project-tokens.ts';

export const TOKEN = 'test-eigenaarstoken-van-minstens-32-tekens';
/** Signs the pause and unsubscribe links in the tests' mails. */
export const LINK_SECRET = 'test-maillink-sleutel-van-minstens-32-tekens';

export function setup(start = '2026-12-03T09:00:00.000Z') {
  const db: Db = open(':memory:');
  let now = new Date(start);
  const app = createApp({
    version: 'test',
    db,
    token: TOKEN,
    linkSecret: LINK_SECRET,
    now: () => now,
  });
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${TOKEN}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return {
    db,
    app,
    call,
    /** Move the clock forward by whole minutes. */
    tick: (minutes = 1) => (now = new Date(now.getTime() + minutes * 60_000)),
    /** Set the clock to this moment (forward or back). */
    at: (iso: string) => (now = new Date(iso)),
    /** The clock as the app sees it. */
    now: () => now,
  };
}

/** A project with a manager and a participant, both members. */
export async function seeded() {
  const t = setup();
  await t.call('POST', '/v1/organisaties', { naam: 'Proefklant' });
  await t.call('POST', '/v1/projecten', {
    slug: 'proef',
    naam: 'Proefproject',
    organisatie: 'Proefklant',
  });
  const beheerder = (
    await t.call('POST', '/v1/personen', { naam: 'Beheerder', email: 'beheer@example.org' })
  ).body;
  const deelnemer = (
    await t.call('POST', '/v1/personen', { naam: 'Deelnemer', email: 'deel@example.org' })
  ).body;
  await t.call('PUT', `/v1/projecten/proef/leden/${beheerder.id}`, { rol: 'beheerder' });
  await t.call('PUT', `/v1/projecten/proef/leden/${deelnemer.id}`, {});
  return { ...t, beheerder, deelnemer };
}

// ------------------------------------------------------------------ SAM-2: inlog en rechten

export const ISSUER = 'https://id.example.test';
export const CLIENT_ID = 'samen-test';
export const CLIENT_SECRET = 'geheim-van-de-test-client';
export const AUTH_SECRET = 'test-auth-secret-van-minstens-32-tekens';
export const PUBLIC_URL = 'https://camp.dreamkit.eu';
/** The project token of agent `a-agent`, for project `a`. */
export const PROJECT_TOKEN = 'test-projecttoken-a-van-minstens-32-tekens';

/** An ordinary organisation on Dreamkit ID, the one a test account is in unless it says. */
export const ORG = '300000000000000001';
const RESOURCE_OWNER = 'urn:zitadel:iam:user:resourceowner';
export const ORG_CLAIM = `${RESOURCE_OWNER}:id`;

export type IdClaims = {
  sub: string;
  email?: string;
  email_verified?: boolean;
  locale?: unknown;
  name?: unknown;
  picture?: unknown;
  /** The account's organisation: `ORG` when left out, `null` for an issuer that omits it. */
  org?: string | null;
};
/** What the issuer says of a user, under ZITADEL's claim names. */
type Issued = Omit<IdClaims, 'org'> & { [ORG_CLAIM]?: string };
type IssuerOptions = {
  emailInIdToken?: boolean;
  localeInIdToken?: boolean;
  profielInIdToken?: boolean;
  /** ZITADEL's idTokenUserinfoAssertion puts the organisation in the ID token too (Camp's app). */
  orgInIdToken?: boolean;
  userInfo?: (claims: Issued) => Response | Promise<Response>;
};

const b64url = (v: object | Buffer) =>
  (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString('base64url');

/**
 * A stand-in for Dreamkit ID: discovery, token endpoint, userinfo and keys, signing real
 * RS256 ID tokens. It checks what ZITADEL checks of us: client authentication, redirect URI,
 * single-use codes and PKCE S256. `authorize` plays the user logging in at the issuer.
 */
export function fakeIssuer(options: IssuerOptions = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  type Grant = { claims: Issued; nonce: string; challenge: string; redirectUri: string };
  const codes = new Map<string, Grant>();
  const accessTokens = new Map<string, Issued>();
  const seen = { tokenRequests: 0, userInfoRequests: 0, verifiers: [] as string[] };

  const idToken = (claims: Issued, nonce: string) => {
    const now = Math.floor(Date.now() / 1000);
    const { email, email_verified, locale, name, picture, [ORG_CLAIM]: org, ...rest } = claims;
    const body = {
      iss: ISSUER,
      aud: CLIENT_ID,
      iat: now,
      exp: now + 300,
      nonce,
      ...rest,
      ...(options.emailInIdToken !== false && { email, email_verified }),
      ...(options.localeInIdToken !== false && { locale }),
      ...(options.profielInIdToken !== false && { name, picture }),
      ...(options.orgInIdToken !== false && org !== undefined && { [ORG_CLAIM]: org }),
    };
    const data = `${b64url({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64url(body)}`;
    return `${data}.${b64url(sign('RSA-SHA256', Buffer.from(data), privateKey))}`;
  };

  const idp = new Hono();
  idp.get('/.well-known/openid-configuration', (c) =>
    c.json({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/v2/authorize`,
      token_endpoint: `${ISSUER}/oauth/v2/token`,
      userinfo_endpoint: `${ISSUER}/oidc/v1/userinfo`,
      jwks_uri: `${ISSUER}/oauth/v2/keys`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
    }),
  );
  idp.get('/oauth/v2/keys', (c) => c.json({ keys: [jwk] }));
  idp.post('/oauth/v2/token', async (c) => {
    seen.tokenRequests++;
    // RFC 6749 § 2.3.1: id and secret are form-urlencoded before the base64.
    const basic = (c.req.header('authorization') ?? '').match(/^Basic (.+)$/)?.[1] ?? '';
    const [id, secret] = Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent);
    if (id !== CLIENT_ID || secret !== CLIENT_SECRET)
      return c.json({ error: 'invalid_client' }, 401);
    const form = new URLSearchParams(await c.req.text());
    const grant = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const verifier = form.get('code_verifier') ?? '';
    seen.verifiers.push(verifier);
    const s256 = createHash('sha256').update(verifier).digest('base64url');
    if (
      form.get('grant_type') !== 'authorization_code' ||
      !grant ||
      form.get('redirect_uri') !== grant.redirectUri ||
      s256 !== grant.challenge
    )
      return c.json({ error: 'invalid_grant' }, 400);
    const access = randomBytes(16).toString('hex');
    accessTokens.set(access, grant.claims);
    return c.json({
      access_token: access,
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken(grant.claims, grant.nonce),
    });
  });
  idp.get('/oidc/v1/userinfo', (c) => {
    const claims = accessTokens.get((c.req.header('authorization') ?? '').slice(7));
    seen.userInfoRequests++;
    if (!claims) return c.json({ error: 'invalid_token' }, 401);
    return options.userInfo ? options.userInfo(claims) : c.json(claims);
  });

  return {
    seen,
    fetch: (async (url: string, init: { method?: string; headers?: any; body?: any }) =>
      idp.request(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
      })) as unknown as CustomFetch,
    /** The user logs in at the issuer, which sends the browser back with a code. */
    authorize(authUrl: URL, claims: IdClaims): string {
      const q = authUrl.searchParams;
      assert.equal(authUrl.origin + authUrl.pathname, `${ISSUER}/oauth/v2/authorize`);
      assert.equal(q.get('client_id'), CLIENT_ID);
      assert.equal(q.get('response_type'), 'code');
      assert.equal(q.get('code_challenge_method'), 'S256');
      const code = randomBytes(8).toString('hex');
      // ZITADEL names the organisation only when the scope asks for it.
      const { org = ORG, ...rest } = claims;
      const asked = (q.get('scope') ?? '').split(' ').includes(RESOURCE_OWNER);
      codes.set(code, {
        claims: { ...rest, ...(asked && org !== null && { [ORG_CLAIM]: org }) },
        nonce: q.get('nonce') ?? '',
        challenge: q.get('code_challenge') ?? '',
        redirectUri: q.get('redirect_uri') ?? '',
      });
      const back = new URL(q.get('redirect_uri') ?? '');
      return `${back.pathname}?code=${code}&state=${encodeURIComponent(q.get('state') ?? '')}`;
    },
  };
}

/** `name=value` of each Set-Cookie on a response, for the next request's Cookie header. */
export function cookiesOf(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const i = pair!.indexOf('=');
    out[pair!.slice(0, i)] = pair!.slice(i + 1);
  }
  return out;
}

/** An app with login, a project token and the owner token, on an in-memory database. */
export function setupAuth(
  opts: IssuerOptions & {
    secureCookies?: boolean;
    backupToken?: string;
    gerichtDelen?: boolean;
  } = {},
) {
  const idp = fakeIssuer(opts);
  const db: Db = open(':memory:');
  let now = new Date('2026-12-03T09:00:00.000Z');
  const app = createApp({
    version: 'test',
    db,
    token: TOKEN,
    backupToken: opts.backupToken,
    gerichtDelen: opts.gerichtDelen,
    projectTokens: parseProjectTokens(`a-agent ${sha256(PROJECT_TOKEN).toString('hex')} a`, [
      TOKEN,
    ]),
    oidc: { issuer: ISSUER, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, fetch: idp.fetch },
    authSecret: AUTH_SECRET,
    secureCookies: opts.secureCookies ?? true,
    publicUrl: PUBLIC_URL,
    now: () => now,
    linkSecret: LINK_SECRET,
  });
  const sessionName = opts.secureCookies === false ? 'samen' : '__Host-samen';

  /** The whole login: /auth/login, the issuer, /auth/callback. */
  const login = async (claims: IdClaims, terug = '/t/abcdef0') => {
    const start = await app.request(`/auth/login?terug=${encodeURIComponent(terug)}`);
    const pending = cookiesOf(start);
    const back = idp.authorize(new URL(start.headers.get('location') ?? ''), claims);
    const res = await app.request(back, {
      headers: {
        cookie: Object.entries(pending)
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
      },
    });
    const session = cookiesOf(res)[sessionName];
    return { start, res, session: session ? `${sessionName}=${session}` : undefined };
  };

  type Who = { cookie: string } | { bearer: string };
  const as =
    (who: Who) =>
    async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await app.request(path, {
        method,
        headers: {
          ...('cookie' in who ? { cookie: who.cookie, origin: PUBLIC_URL } : {}),
          ...('bearer' in who ? { authorization: `Bearer ${who.bearer}` } : {}),
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
  return {
    db,
    app,
    idp,
    login,
    as,
    owner: as({ bearer: TOKEN }),
    sessionName,
    at: (iso: string) => (now = new Date(iso)),
    now: () => now,
  };
}

/**
 * Two projects, so every test can ask "does A see B?". Project `a`: a beheerder and a
 * deelnemer, a task for each, a concept and a published page (soort briefing). Project `b`: one
 * deelnemer with one task and one page. Each person has logged in once (session cookie ready).
 */
export async function twoProjects(options?: Parameters<typeof setupAuth>[0]) {
  const t = setupAuth(options);
  const { owner } = t;
  for (const slug of ['a', 'b'])
    await owner('POST', '/v1/projecten', { slug, naam: `Project ${slug.toUpperCase()}` });
  const person = async (naam: string, email: string, project: string, rol: string) => {
    const p = (await owner('POST', '/v1/personen', { naam, email })).body;
    await owner('PUT', `/v1/projecten/${project}/leden/${p.id}`, { rol });
    return p;
  };
  const beheerderA = await person('Beheerder A', 'beheer-a@example.org', 'a', 'beheerder');
  const deelnemerA = await person('Deelnemer A', 'deel-a@example.org', 'a', 'deelnemer');
  const deelnemerB = await person('Deelnemer B', 'deel-b@example.org', 'b', 'deelnemer');
  const task = async (project: string, titel: string, voor: number) =>
    (await owner('POST', '/v1/taken', { project, titel, toegewezen_aan: voor })).body.id as string;
  const pagina = async (project: string, titel: string, status: string) =>
    (await owner('POST', '/v1/paginas', { project, titel, status })).body.id as string;
  const ids = {
    taakA: await task('a', 'Taak voor deelnemer A', deelnemerA.id),
    taakBeheerA: await task('a', 'Taak voor beheerder A', beheerderA.id),
    taakB: await task('b', 'Taak in B', deelnemerB.id),
    conceptA: await pagina('a', 'Concept in A', 'concept'),
    gepubliceerdA: await pagina('a', 'Gepubliceerd in A', 'gepubliceerd'),
    paginaB: await pagina('b', 'Pagina in B', 'gepubliceerd'),
  };
  const session = async (sub: string, email: string) => {
    const { session } = await t.login({ sub, email, email_verified: true });
    assert.ok(session, `login ${email}`);
    return session;
  };
  /** The Cookie header of each person, for a request the test builds itself. */
  const cookies = {
    beheerderA: await session('sub-beheer-a', 'beheer-a@example.org'),
    deelnemerA: await session('sub-deel-a', 'deel-a@example.org'),
    deelnemerB: await session('sub-deel-b', 'deel-b@example.org'),
  };
  return {
    ...t,
    ids,
    people: { beheerderA, deelnemerA, deelnemerB },
    cookies,
    asBeheerderA: t.as({ cookie: cookies.beheerderA }),
    asDeelnemerA: t.as({ cookie: cookies.deelnemerA }),
    asDeelnemerB: t.as({ cookie: cookies.deelnemerB }),
    asAgentA: t.as({ bearer: PROJECT_TOKEN }),
  };
}

export async function webPages(options?: Parameters<typeof twoProjects>[0]) {
  const t = await twoProjects(options);
  /** A browser with this cookie: a page as text, a form posted from this site. */
  const browser = (cookie?: string) => ({
    get: async (path: string) => {
      const res = await t.app.request(path, { headers: cookie ? { cookie } : {} });
      return { status: res.status, headers: res.headers, text: await res.text() };
    },
    post: async (
      path: string,
      form: Record<string, string>,
      origin: string | null = PUBLIC_URL,
    ) => {
      const res = await t.app.request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...(cookie && { cookie }),
          ...(origin && { origin }),
        },
        body: new URLSearchParams(form).toString(),
      });
      return { status: res.status, headers: res.headers, text: await res.text() };
    },
  });
  return {
    ...t,
    anon: browser(),
    deelnemerA: browser(t.cookies.deelnemerA),
    beheerderA: browser(t.cookies.beheerderA),
    deelnemerB: browser(t.cookies.deelnemerB),
  };
}

/** The value of the hidden `gewijzigd` in a form, as the browser would post it back. */
export const hiddenGewijzigd = (page: string) =>
  page.match(/name="gewijzigd" value="([^"]+)"/)?.[1] ??
  assert.fail('geen gewijzigd in het formulier');

type TwoProjects = Awaited<ReturnType<typeof twoProjects>>;

/**
 * Beheerder A as the eigenaar, with a Dash grant got the way Dash gets one: a code from
 * Dash-toegang in the app, exchanged at /v1/dash/koppelen. Returns a caller with that grant.
 * dash.test.ts walks this route itself, with its refusals.
 */
export async function dashAsEigenaar(t: TwoProjects) {
  await t.owner('PATCH', `/v1/personen/${t.people.beheerderA.id}`, { eigenaar: true });
  const res = await t.app.request('/dash-toegang', {
    method: 'POST',
    headers: { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
    body: new URLSearchParams({ actie: 'koppelen' }),
  });
  const code = (await res.text()).match(/value="(camp_[A-Za-z0-9_-]+)"/)?.[1];
  assert.ok(code, 'geen koppelcode');
  const grant = await t.as({ bearer: '' })('POST', '/v1/dash/koppelen', { code });
  assert.equal(grant.status, 200, JSON.stringify(grant.body));
  return t.as({ bearer: grant.body.token });
}

/**
 * A request whose headers are in and whose body only comes after `finish()`: a client that
 * stalls its body. The route is already running by then, so whatever it decided before the
 * body is old. With `contentLength` the body limit lets the request through on the header
 * (as for any ordinary client); without it the request is chunked.
 */
export function parked(
  app: { fetch: (req: Request) => Response | Promise<Response> },
  method: string,
  path: string,
  headers: Record<string, string>,
  json: unknown,
  { contentLength = true } = {},
) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const payload = new TextEncoder().encode(JSON.stringify(json));
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      await gate;
      ctrl.enqueue(payload);
      ctrl.close();
    },
  });
  // `duplex` is what lets a request carry a stream; the DOM types do not know it yet.
  const init: RequestInit & { duplex: 'half' } = {
    method,
    headers: {
      'content-type': 'application/json',
      ...(contentLength && { 'content-length': String(payload.length) }),
      ...headers,
    },
    body,
    duplex: 'half',
  };
  const res = Promise.resolve(app.fetch(new Request(`${PUBLIC_URL}${path}`, init)));
  return {
    /** Let the body through and wait for the answer. */
    async finish() {
      release();
      const r = await res;
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    },
  };
}

/** Give everything that can run without new input its turn (a parked request reaches its body). */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};
