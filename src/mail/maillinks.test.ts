// The signed links: a link is good for one person, one purpose and LINK_DAYS days, signed
// with MAIL_LINK_SECRET; anything else is null, without saying why.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { LINK_DAYS, signLink, verifyLink } from './maillinks.ts';
import { AUTH_SECRET, LINK_SECRET } from '../testing.ts';

const now = new Date('2026-12-03T09:00:00Z');
const later = (days: number) => new Date(now.getTime() + days * 86_400_000);

test('a link is good for its person and purpose', () => {
  const t = signLink(LINK_SECRET, 'afmelden', 7, now);
  assert.equal(verifyLink(LINK_SECRET, 'afmelden', t, now), 7);
  assert.equal(verifyLink(LINK_SECRET, 'afmelden', t, later(LINK_DAYS - 1)), 7);
});

test('a link for something else, expired or signed with another key does nothing', () => {
  const t = signLink(LINK_SECRET, 'pauzeren', 7, now);
  assert.equal(verifyLink(LINK_SECRET, 'afmelden', t, now), null);
  assert.equal(verifyLink(LINK_SECRET, 'pauzeren', t, later(LINK_DAYS + 1)), null);
  assert.equal(verifyLink(AUTH_SECRET, 'pauzeren', t, now), null);
  assert.equal(verifyLink('', 'pauzeren', t, now), null);
});

test('a forged or altered link does nothing', () => {
  const t = signLink(LINK_SECRET, 'afmelden', 7, now);
  const [payload, sig] = t.split('.') as [string, string];
  // Someone else's id with the old signature.
  const other = Buffer.from(
    JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), p: 8 }),
  ).toString('base64url');
  assert.equal(verifyLink(LINK_SECRET, 'afmelden', `${other}.${sig}`, now), null);
  // A signature without the domain label, as a plain HMAC of the payload would be.
  const plain = createHmac('sha256', LINK_SECRET).update(payload).digest('base64url');
  assert.equal(verifyLink(LINK_SECRET, 'afmelden', `${payload}.${plain}`, now), null);
  for (const bad of [undefined, '', 'x', `${payload}.`, `.${sig}`, `${payload}.${sig}.x`, `${t}x`])
    assert.equal(verifyLink(LINK_SECRET, 'afmelden', bad, now), null, String(bad));
});
