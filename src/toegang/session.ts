// The session cookie of a person logged in with Dreamkit ID (architectuur § Inlog en rechten),
// and the short-lived cookie that carries one login attempt from /auth/login to the callback.
// Both are signed with AUTH_SECRET (HMAC-SHA256, hono/cookie), HttpOnly, SameSite=Lax, and
// Secure unless SECURE_COOKIES is off. With Secure they carry the __Host- prefix, so no other
// (sub)domain can set or overwrite them.
//
// No server-side session store: the cookie says which person, which Dreamkit ID subject and
// until when. Each request checks that the person still exists and still has that subject,
// so unlinking a person ends their sessions, for good: that subject never links again
// (unlinkPerson in people.ts).

import type { Context } from 'hono';
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';
import type { CookieOptions } from 'hono/utils/cookie';

export const SESSION_DAYS = 14;
export const LOGIN_MINUTES = 10;

export type CookieSettings = { secret: string; secure: boolean };

export type Session = { persoon: number; subject: string; exp: number };
export type PendingLogin = {
  state: string;
  nonce: string;
  verifier: string;
  terug: string;
  exp: number;
};

const SESSION = 'samen';
const LOGIN = 'samen-login';

/** The name the browser sees: with Secure, hono adds the __Host- prefix. */
export const sessionCookieName = (secure: boolean) => (secure ? `__Host-${SESSION}` : SESSION);
export const loginCookieName = (secure: boolean) => (secure ? `__Host-${LOGIN}` : LOGIN);

const prefix = (secure: boolean) => (secure ? ('host' as const) : undefined);

const options = (secure: boolean, maxAge: number): CookieOptions => ({
  path: '/',
  httpOnly: true,
  secure,
  sameSite: 'Lax',
  maxAge,
  prefix: prefix(secure),
});

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decode(raw: string | false | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

async function read(c: Context, settings: CookieSettings, name: string) {
  if (!settings.secret) return null;
  return decode(await getSignedCookie(c, settings.secret, name, prefix(settings.secure)));
}

// ------------------------------------------------------------------------- session

export async function setSession(
  c: Context,
  settings: CookieSettings,
  session: { persoon: number; subject: string },
  now: Date,
) {
  const maxAge = SESSION_DAYS * 24 * 3600;
  const value: Session = { ...session, exp: Math.floor(now.getTime() / 1000) + maxAge };
  await setSignedCookie(
    c,
    SESSION,
    encode(value),
    settings.secret,
    options(settings.secure, maxAge),
  );
}

/** The session this request carries, if its signature holds and it has not expired. */
export async function readSession(
  c: Context,
  settings: CookieSettings,
  now: Date,
): Promise<Session | null> {
  const v = await read(c, settings, SESSION);
  if (!v) return null;
  const { persoon, subject, exp } = v;
  if (typeof persoon !== 'number' || !Number.isInteger(persoon)) return null;
  if (typeof subject !== 'string' || !subject) return null;
  if (typeof exp !== 'number' || exp * 1000 <= now.getTime()) return null;
  return { persoon, subject, exp };
}

export function clearSession(c: Context, settings: CookieSettings) {
  deleteCookie(c, SESSION, options(settings.secure, 0));
}

// ------------------------------------------------------------------- login attempt

export async function setPendingLogin(
  c: Context,
  settings: CookieSettings,
  pending: Omit<PendingLogin, 'exp'>,
  now: Date,
) {
  const maxAge = LOGIN_MINUTES * 60;
  const value: PendingLogin = { ...pending, exp: Math.floor(now.getTime() / 1000) + maxAge };
  await setSignedCookie(c, LOGIN, encode(value), settings.secret, options(settings.secure, maxAge));
}

export async function readPendingLogin(
  c: Context,
  settings: CookieSettings,
  now: Date,
): Promise<PendingLogin | null> {
  const v = await read(c, settings, LOGIN);
  if (!v) return null;
  const strings = ['state', 'nonce', 'verifier', 'terug'] as const;
  if (strings.some((k) => typeof v[k] !== 'string' || !v[k])) return null;
  if (typeof v.exp !== 'number' || v.exp * 1000 <= now.getTime()) return null;
  return v as PendingLogin;
}

export function clearPendingLogin(c: Context, settings: CookieSettings) {
  deleteCookie(c, LOGIN, options(settings.secure, 0));
}
