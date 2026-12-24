// The signed links in every mail (architectuur § Mail): pause reminders and unsubscribe,
// without logging in. A link is a capability for one person and one purpose, so it is a
// security boundary: a change asks for an independent review.
//
//   <payload>.<mac>   payload = base64url(JSON { d: doel, p: persoon, exp: unix seconds })
//                     mac     = base64url(HMAC-SHA256(MAIL_LINK_SECRET, LABEL + "." + payload))
//
// MAIL_LINK_SECRET is its own key, not AUTH_SECRET (review PR planning#2): rotating one does not
// invalidate the other, and a session cookie can never pass for a link or the other way
// round. The label puts a domain separation in the MAC on top of that. A link does nothing on
// GET: it opens a page with a button (web.ts), so a mail scanner that follows links changes
// nothing; the button, or a one-click POST from the mail client (RFC 8058), does it.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const DOELEN = ['afmelden', 'pauzeren'] as const;
export type Doel = (typeof DOELEN)[number];

/** Long enough that an old mail still works, short enough that a leaked one runs out. */
export const LINK_DAYS = 60;

const LABEL = 'samen-maillink-v1';

const mac = (secret: string, payload: string) =>
  createHmac('sha256', secret).update(`${LABEL}.${payload}`).digest();

export function signLink(secret: string, doel: Doel, persoon: number, now: Date): string {
  if (!secret) throw new Error('maillinks: geen MAIL_LINK_SECRET');
  const exp = Math.floor(now.getTime() / 1000) + LINK_DAYS * 24 * 3600;
  const payload = Buffer.from(JSON.stringify({ d: doel, p: persoon, exp })).toString('base64url');
  return `${payload}.${mac(secret, payload).toString('base64url')}`;
}

/**
 * The person this link is for, if it is a link for `doel`, signed with this secret and not
 * expired; null for anything else, without saying which part failed.
 */
export function verifyLink(
  secret: string,
  doel: Doel,
  token: string | undefined,
  now: Date,
): number | null {
  if (!secret || !token || token.length > 512) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts as [string, string];
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(sig)) return null;
  const given = Buffer.from(sig, 'base64url');
  const want = mac(secret, payload);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const { d, p, exp } = value as Record<string, unknown>;
  if (d !== doel) return null;
  if (typeof p !== 'number' || !Number.isInteger(p) || p <= 0) return null;
  if (typeof exp !== 'number' || exp * 1000 <= now.getTime()) return null;
  return p;
}
