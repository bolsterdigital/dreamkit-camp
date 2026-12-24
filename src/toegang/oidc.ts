// Login with Dreamkit ID (architectuur § Inlog en rechten): OIDC Authorization Code with PKCE
// S256 against OIDC_ISSUER, scope `openid email profile urn:zitadel:iam:user:resourceowner`
// (the account's organisation, SAM-90), callback <publicUrl>/auth/callback.
// `openid-client` (MIT) over our own code: state, nonce,
// issuer, audience and expiry checks are exactly where hand-written OIDC goes wrong.
//
//   GET  /auth/login?terug=/pad   remember state, nonce and verifier in a signed cookie of ten
//                                 minutes, send the browser to Dreamkit ID
//   GET  /auth/callback           check state and PKCE, exchange the code, check the ID token,
//                                 find or link the person, set the session cookie, go back
//   POST /auth/uitloggen          drop the session cookie (same-origin only)
//
// Who a person is comes from here; what they see is access.ts. The ZITADEL role "mag inloggen"
// is enforced by ZITADEL itself (SAM-5); this service only lets in people it has a row for.

import { Hono, type Context } from 'hono';
import * as client from 'openid-client';
import type { OidcConfig } from '../config.ts';
import { tx, type Db } from '../opslag/db.ts';
import { bewaarDreamkitProfiel } from './dreamkit-profiel.ts';
import { notFound, Refusal, respondToError, unauthorized } from '../errors.ts';
import { personForLogin, type LoginClaims } from '../domein/people.ts';
import { bewaarProfieltaal } from '../taal/profieltaal.ts';
import {
  clearPendingLogin,
  clearSession,
  readPendingLogin,
  setPendingLogin,
  setSession,
  type CookieSettings,
} from './session.ts';

export type OidcOptions = OidcConfig & {
  /** Tests answer as the issuer; production uses the global fetch. */
  fetch?: client.CustomFetch;
};

export type AuthOptions = {
  db: Db;
  oidc: OidcOptions | null;
  cookies: CookieSettings;
  publicUrl: string;
  clock: () => Date;
  /** Refuses a cookie-authenticated write from another origin (app.ts). */
  sameOrigin: (c: Context) => boolean;
};

/** ZITADEL's scope for the account's organisation, answered as `<scope>:id` and more. */
const RESOURCE_OWNER = 'urn:zitadel:iam:user:resourceowner';
const ORG_CLAIM = `${RESOURCE_OWNER}:id`;
const SCOPE = `openid email profile ${RESOURCE_OWNER}`;
const FAILED = 'inloggen mislukt; probeer het opnieuw';

/**
 * Where to go after login: a path on this site only. Anything else (another host, `//host`,
 * a backslash a browser would read as a slash) becomes `/`, so the login is no open redirect.
 */
export function safeReturn(terug: string | undefined): string {
  if (!terug || !terug.startsWith('/') || terug.startsWith('//')) return '/';
  if (/[\\\s\u0000-\u001f\u007f]/u.test(terug)) return '/';
  return terug.slice(0, 2000);
}

export function authApp(opts: AuthOptions) {
  const { db, oidc, cookies, publicUrl, clock } = opts;
  const app = new Hono();
  app.onError(respondToError);
  const redirectUri = `${publicUrl}/auth/callback`;

  let discovered: Promise<client.Configuration> | undefined;
  /** Discovery once per process; a failed discovery is tried again at the next login. */
  const configuration = (o: OidcOptions): Promise<client.Configuration> => {
    discovered ??= (async () => {
      const auth = o.clientSecret ? client.ClientSecretBasic(o.clientSecret) : client.None();
      const config = await client.discovery(
        new URL(o.issuer),
        o.clientId,
        undefined,
        auth,
        o.fetch ? { [client.customFetch]: o.fetch } : undefined,
      );
      if (o.fetch) config[client.customFetch] = o.fetch;
      return config;
    })().catch((err: unknown) => {
      discovered = undefined;
      throw err;
    });
    return discovered;
  };

  const enabled = (): OidcOptions => {
    if (!oidc || !cookies.secret) throw notFound('inloggen met Dreamkit ID is hier niet ingericht');
    return oidc;
  };

  app.get('/login', async (c) => {
    const o = enabled();
    const config = await configuration(o);
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
      nonce,
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    await setPendingLogin(
      c,
      cookies,
      { state, nonce, verifier, terug: safeReturn(c.req.query('terug')) },
      clock(),
    );
    c.header('Cache-Control', 'no-store');
    return c.redirect(url.href, 302);
  });

  app.get('/callback', async (c) => {
    const o = enabled();
    c.header('Cache-Control', 'no-store');
    const pending = await readPendingLogin(c, cookies, clock());
    clearPendingLogin(c, cookies);
    if (!pending) throw unauthorized(`${FAILED} (de inlogpoging is verlopen of onbekend)`);

    const config = await configuration(o);
    // The URL Dreamkit ID sent the browser to, rebuilt on the registered redirect URI: behind
    // Coolify's proxy the request's own URL may not be what was registered.
    const callbackUrl = new URL(redirectUri);
    callbackUrl.search = new URL(c.req.url).search;
    let claims: Awaited<ReturnType<typeof loginClaims>>;
    // Order overlapping observations by when the provider read started.
    const gezienOp = clock().toISOString();
    try {
      const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
        pkceCodeVerifier: pending.verifier,
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      });
      claims = await loginClaims(config, tokens);
    } catch (err) {
      if (err instanceof Refusal) throw err;
      console.error('dreamkit-camp: login mislukt:', (err as Error).message);
      throw unauthorized(FAILED);
    }

    const now = clock();
    const person = tx(db, () => {
      const person = personForLogin({ db, now: now.toISOString(), actor: '' }, claims);
      if (claims.profiel)
        bewaarProfieltaal(db, Number(person.id), {
          subject: claims.subject,
          locale: claims.profiel.locale,
          gezienOp,
        });
      if (claims.dreamkitProfiel)
        bewaarDreamkitProfiel(
          db,
          Number(person.id),
          claims.subject,
          o.issuer,
          claims.dreamkitProfiel,
          gezienOp,
        );
      return person;
    });
    await setSession(c, cookies, { persoon: Number(person.id), subject: claims.subject }, now);
    return c.redirect(pending.terug, 303);
  });

  app.post('/uitloggen', (c) => {
    if (!opts.sameOrigin(c)) throw new Refusal(403, 'uitloggen kan alleen vanaf Camp zelf');
    clearSession(c, cookies);
    c.header('Clear-Site-Data', '"storage"');
    return c.redirect('/', 303);
  });

  return app;
}

/**
 * Subject, mail address and organisation from the ID token; ZITADEL leaves email and the
 * organisation out of the ID token unless the app is set to include them, so then they come
 * from the userinfo endpoint (checked against the same subject by openid-client). Without
 * userinfo the organisation stays unknown: a linked person still logs in, nobody new links.
 */
async function loginClaims(
  config: client.Configuration,
  tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers,
): Promise<
  LoginClaims & {
    profiel?: { locale: unknown };
    dreamkitProfiel?: { name?: unknown; picture?: unknown };
  }
> {
  const id = tokens.claims();
  if (!id) throw new Error('Dreamkit ID gaf geen ID-token');
  let email = id.email;
  let verified = id.email_verified;
  const needsEmail = typeof email !== 'string' || !email;
  const hasLocale = Object.hasOwn(id, 'locale');
  const hasName = Object.hasOwn(id, 'name');
  const hasPicture = Object.hasOwn(id, 'picture');
  let org = orgOf(id[ORG_CLAIM]);
  const needsOrg = org === null;
  let info: Awaited<ReturnType<typeof client.fetchUserInfo>> | undefined;
  if (needsEmail || needsOrg || !hasLocale || !hasName || !hasPicture) {
    try {
      info = await client.fetchUserInfo(config, tokens.access_token, id.sub);
    } catch (error) {
      // Only a failure to obtain optional data can be ignored; personForLogin refuses a new
      // link without the organisation.
      if (needsEmail) throw error;
    }
  }
  if (needsEmail) {
    email = info?.email;
    verified = info?.email_verified;
  }
  if (needsOrg) org = orgOf(info?.[ORG_CLAIM]);
  if (typeof email !== 'string' || !email) throw new Error('Dreamkit ID gaf geen mailadres');
  const profiel = hasLocale || info ? { locale: hasLocale ? id.locale : info?.locale } : undefined;
  const dreamkitProfiel =
    hasName || hasPicture || info
      ? {
          ...(hasName || info ? { name: hasName ? id.name : info?.name } : {}),
          ...(hasPicture || info ? { picture: hasPicture ? id.picture : info?.picture } : {}),
        }
      : undefined;
  return {
    subject: id.sub,
    email,
    emailVerified: verified === true,
    org,
    profiel,
    dreamkitProfiel,
  };
}

const orgOf = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;
