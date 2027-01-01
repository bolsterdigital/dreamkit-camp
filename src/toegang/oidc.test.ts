// Login with Dreamkit ID against a fake issuer (testing.ts): PKCE S256, state and nonce, the
// session cookie's flags, linking a person on the first login by a verified mail address,
// and every way a login must fail.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../app.ts';
import { get, open } from '../opslag/db.ts';
import { NO_ACCESS, NO_ORG, PROEF_ORG } from '../domein/people.ts';
import { safeReturn } from './oidc.ts';
import { cookiesOf, ISSUER, ORG, PUBLIC_URL, setupAuth } from '../testing.ts';

async function withPerson(opts: Parameters<typeof setupAuth>[0] = {}) {
  const t = setupAuth(opts);
  await t.owner('POST', '/v1/projecten', { slug: 'a', naam: 'A' });
  const person = (
    await t.owner('POST', '/v1/personen', { naam: 'Iemand', email: 'iemand@example.org' })
  ).body;
  await t.owner('PUT', `/v1/projecten/a/leden/${person.id}`, {});
  return { ...t, person };
}

const account = { sub: 'zitadel-1', email: 'iemand@example.org', email_verified: true };

test('login: PKCE S256 to Dreamkit ID, back with a session cookie, person linked', async () => {
  const t = await withPerson();
  const { start, res, session } = await t.login(
    { sub: 'zitadel-1', email: 'Iemand@Example.org', email_verified: true },
    '/t/abcdef0',
  );

  assert.equal(start.status, 302);
  const auth = new URL(start.headers.get('location')!);
  assert.equal(
    auth.searchParams.get('scope'),
    'openid email profile urn:zitadel:iam:user:resourceowner',
  );
  assert.equal(auth.searchParams.get('redirect_uri'), `${PUBLIC_URL}/auth/callback`);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.match(auth.searchParams.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(auth.searchParams.get('state'));
  assert.ok(auth.searchParams.get('nonce'));
  const pending = start.headers.getSetCookie()[0]!;
  assert.match(pending, /^__Host-samen-login=/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
    assert.ok(pending.includes(flag), `login cookie ${flag}`);
  // The verifier stays with us: not in the URL to the issuer.
  assert.ok(!auth.search.includes('code_verifier'));

  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/t/abcdef0');
  const set = res.headers.getSetCookie().find((c) => c.startsWith('__Host-samen='))!;
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=1209600'])
    assert.ok(set.includes(flag), `session cookie ${flag}`);
  assert.ok(!/Domain=/i.test(set));
  assert.equal(t.idp.seen.tokenRequests, 1);

  const me = (await t.owner('GET', `/v1/personen/${t.person.id}`)).body;
  assert.equal(me.subject, 'zitadel-1');
  const log = (await t.owner('GET', `/v1/gebeurtenissen?persoon=${t.person.id}`)).body;
  assert.deepEqual(log.at(-1).soort, 'persoon.gekoppeld');
  assert.deepEqual(log.at(-1).actor, `persoon:${t.person.id}`);

  const asMe = t.as({ cookie: session! });
  assert.deepEqual(
    (await asMe('GET', '/v1/projecten')).body.map((p: any) => p.slug),
    ['a'],
  );
});

test('login: the next time the subject decides, whatever the mail address says now', async () => {
  const t = await withPerson();
  await t.login({ sub: 'zitadel-1', email: 'iemand@example.org', email_verified: true });
  const again = await t.login({
    sub: 'zitadel-1',
    email: 'nieuw@example.org',
    email_verified: false,
  });
  assert.equal(again.res.status, 303);
  assert.ok(again.session);
  const log = (await t.owner('GET', `/v1/gebeurtenissen?persoon=${t.person.id}`)).body;
  assert.equal(log.filter((e: any) => e.soort === 'persoon.gekoppeld').length, 1);
});

test('login: email from userinfo when the ID token leaves it out (ZITADEL default)', async () => {
  const t = await withPerson({ emailInIdToken: false });
  const { res, session } = await t.login({
    sub: 'zitadel-1',
    email: 'iemand@example.org',
    email_verified: true,
  });
  assert.equal(res.status, 303);
  assert.ok(session);
});

test('login: no link without a verified address, an invitation, or over another ID', async () => {
  const t = await withPerson();
  const refused = async (claims: Parameters<typeof t.login>[0], error: string | RegExp) => {
    const { res, session } = await t.login(claims);
    assert.equal(res.status, 403);
    assert.equal(session, undefined);
    // A page for the browser, with the one line in it.
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
    const text = await res.text();
    assert.ok(text.includes('<title>Geen toegang · Camp</title>'));
    if (typeof error === 'string')
      assert.ok(text.includes(error.charAt(0).toUpperCase() + error.slice(1)));
    else assert.match(text, error);
  };
  await refused(
    { sub: 'z-2', email: 'iemand@example.org', email_verified: false },
    /niet bevestigd/,
  );
  // Unverified and unknown answer alike: the refusal does not say who is known here.
  await refused(
    { sub: 'z-3', email: 'onbekend@example.org', email_verified: false },
    /niet bevestigd/,
  );
  await refused({ sub: 'z-4', email: 'onbekend@example.org', email_verified: true }, NO_ACCESS);
  assert.equal((await t.owner('GET', `/v1/personen/${t.person.id}`)).body.subject, null);

  await t.login({ sub: 'zitadel-1', email: 'iemand@example.org', email_verified: true });
  await refused(
    { sub: 'z-5', email: 'iemand@example.org', email_verified: true },
    /ander Dreamkit ID/,
  );
  assert.equal((await t.owner('GET', `/v1/personen/${t.person.id}`)).body.subject, 'zitadel-1');
});

/** A 403 page for the browser that names the one rule, and no session. */
async function refusedWith(
  t: Awaited<ReturnType<typeof withPerson>>,
  claims: Parameters<typeof t.login>[0],
  error: string,
) {
  const { res, session } = await t.login(claims);
  assert.equal(res.status, 403, claims.email);
  assert.equal(session, undefined);
  assert.ok((await res.text()).includes(error.charAt(0).toUpperCase() + error.slice(1)));
}

/** Both forms the administrator's script gives out (SAM-162). */
const PROEFADRESSEN = [
  'jaapstronks+proef-camp-1@bureaubolster.nl',
  'jaap+proef-camp-1@jaapstronks.nl',
];

test('login: an account from Dreamkit Proef links only a test address (SAM-90)', async () => {
  const t = await withPerson();
  const proef = (sub: string, email: string) => ({
    sub,
    email,
    email_verified: true,
    org: PROEF_ORG,
  });
  // Invited people whose address is almost a test address: refused for the address, not
  // because nobody here has it.
  const bijna = [
    'jaapstronks+proef-camp-1@bureaubolster.nl.example.org',
    'xjaapstronks+proef-camp-1@bureaubolster.nl',
    'jaapstronks+proef-@bureaubolster.nl',
    'jaapstronks+proefcamp@bureaubolster.nl',
    'jaapstronks@bureaubolster.nl',
    'jaap+proef-camp-1@jaapstronks.nl.example.org',
    'xjaap+proef-camp-1@jaapstronks.nl',
    'jaap+proef-@jaapstronks.nl',
    'jaap+proefcamp@jaapstronks.nl',
    'jaap@jaapstronks.nl',
    // The same rule for the name in both forms.
    'jaap+proef--camp@jaapstronks.nl',
    'jaap+proef-camp-@jaapstronks.nl',
    `jaap+proef-${'a'.repeat(31)}@jaapstronks.nl`,
    `jaapstronks+proef-${'a'.repeat(31)}@bureaubolster.nl`,
    // The mailbox of one form at the domain of the other.
    'jaap+proef-camp-1@bureaubolster.nl',
    'jaapstronks+proef-camp-1@jaapstronks.nl',
  ];
  for (const email of bijna) await t.owner('POST', '/v1/personen', { naam: email, email });
  await refusedWith(t, proef('z-proef-1', 'iemand@example.org'), NO_ACCESS);
  for (const [i, email] of bijna.entries())
    await refusedWith(t, proef(`z-proef-bijna-${i}`, email), NO_ACCESS);
  // The same answer as for an address nobody here has.
  await refusedWith(t, proef('z-proef-2', 'onbekend@example.org'), NO_ACCESS);
  const personen = (await t.owner('GET', '/v1/personen')).body as any[];
  assert.deepEqual(
    personen.filter((p) => p.subject !== null),
    [],
  );

  const gelukt = [...PROEFADRESSEN, `jaap+proef-${'a'.repeat(30)}@jaapstronks.nl`];
  for (const [i, email] of gelukt.entries()) {
    const tester = (await t.owner('POST', '/v1/personen', { naam: 'Proef', email })).body;
    const { res, session } = await t.login(proef(`z-proef-goed-${i}`, email));
    assert.equal(res.status, 303, email);
    assert.ok(session);
    const { subject } = (await t.owner('GET', `/v1/personen/${tester.id}`)).body;
    assert.equal(subject, `z-proef-goed-${i}`);
  }
});

test('login: an account from another organisation links as before', async () => {
  const t = await withPerson();
  const { res } = await t.login({ ...account, org: '300000000000000099' });
  assert.equal(res.status, 303);
  assert.equal((await t.owner('GET', `/v1/personen/${t.person.id}`)).body.subject, account.sub);
});

test('login: without the organisation nobody new links; a linked person still logs in', async () => {
  const t = await withPerson();
  await refusedWith(t, { ...account, org: null }, NO_ORG);
  // Before the lookup: the same answer for an address nobody here has.
  await refusedWith(t, { ...account, email: 'onbekend@example.org', org: null }, NO_ORG);
  assert.equal((await t.owner('GET', `/v1/personen/${t.person.id}`)).body.subject, null);

  assert.equal((await t.login({ ...account, org: ORG })).res.status, 303);
  // The subject goes first: without the organisation, or now in Dreamkit Proef.
  for (const org of [null, PROEF_ORG]) {
    const { res, session } = await t.login({ ...account, org });
    assert.equal(res.status, 303, String(org));
    assert.ok(session);
  }
  assert.equal((await t.owner('GET', `/v1/personen/${t.person.id}`)).body.subject, account.sub);
});

test('login: the organisation from UserInfo when the ID token leaves it out', async () => {
  let userInfoDown = true;
  const t = await withPerson({
    orgInIdToken: false,
    userInfo: (claims) =>
      userInfoDown ? Response.json({}, { status: 503 }) : Response.json(claims),
  });
  const metProfiel = { ...account, locale: 'nl', name: null, picture: null };
  // Everything else is in the ID token; the organisation alone is a reason to ask.
  await refusedWith(t, metProfiel, NO_ORG);
  assert.equal(t.idp.seen.userInfoRequests, 1);
  assert.equal((await t.owner('GET', `/v1/personen/${t.person.id}`)).body.subject, null);

  userInfoDown = false;
  assert.equal((await t.login({ ...metProfiel, org: PROEF_ORG })).res.status, 403);
  assert.equal((await t.login(metProfiel)).res.status, 303);
  assert.equal(t.idp.seen.userInfoRequests, 3);
  assert.equal((await t.owner('GET', `/v1/personen/${t.person.id}`)).body.subject, account.sub);
});

test('login: a wrong state, a missing or forged attempt cookie, a reused code all fail', async () => {
  const t = await withPerson();
  const claims = { sub: 'zitadel-1', email: 'iemand@example.org', email_verified: true };
  const attempt = async () => {
    const start = await t.app.request('/auth/login');
    const cookie = Object.entries(cookiesOf(start))
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const back = t.idp.authorize(new URL(start.headers.get('location')!), claims);
    return { cookie, back };
  };
  const callback = (path: string, cookie?: string) =>
    t.app.request(path, { headers: cookie ? { cookie } : {} });

  const a = await attempt();
  const wrongState = a.back.replace(/state=[^&]+/, 'state=verzonnen');
  assert.equal((await callback(wrongState, a.cookie)).status, 401);

  const b = await attempt();
  assert.equal((await callback(b.back)).status, 401);
  assert.equal((await callback(b.back, b.cookie.replace(/\.[^.]+$/, '.vervalst'))).status, 401);

  // An attempt cookie belongs to its own login: another attempt's code does not fit it.
  const c = await attempt();
  const d = await attempt();
  assert.equal((await callback(d.back, c.cookie)).status, 401);

  const e = await attempt();
  assert.equal((await callback(e.back, e.cookie)).status, 303);
  assert.equal((await callback(e.back, e.cookie)).status, 401);
});

test('login: where to go back is a path on this site only', async () => {
  assert.equal(safeReturn('/t/abcdef0?x=1'), '/t/abcdef0?x=1');
  for (const bad of [
    undefined,
    '',
    'https://evil.example/',
    '//evil.example',
    '/\\evil.example',
    't/x',
    '/a\nb',
  ])
    assert.equal(safeReturn(bad), '/', String(bad));
  const t = await withPerson();
  const { res } = await t.login(
    { sub: 'zitadel-1', email: 'iemand@example.org', email_verified: true },
    '//evil.example/pad',
  );
  assert.equal(res.headers.get('location'), '/');
});

test('cookies without Secure (and without __Host-) only when SECURE_COOKIES is off', async () => {
  const t = await withPerson({ secureCookies: false });
  const { res, session } = await t.login({
    sub: 'zitadel-1',
    email: 'iemand@example.org',
    email_verified: true,
  });
  const set = res.headers.getSetCookie().find((c) => c.startsWith('samen='))!;
  assert.ok(set && !set.includes('Secure') && set.includes('HttpOnly'));
  assert.equal((await t.as({ cookie: session! })('GET', '/v1/projecten')).status, 200);
});

test('logout: from this site only; it drops the session cookie', async () => {
  const t = await withPerson();
  const { session } = await t.login({
    sub: 'zitadel-1',
    email: 'iemand@example.org',
    email_verified: true,
  });
  const out = (origin?: string) =>
    t.app.request('/auth/uitloggen', {
      method: 'POST',
      headers: { cookie: session!, ...(origin && { origin }) },
    });
  assert.equal((await out('https://elders.example')).status, 403);
  const res = await out(PUBLIC_URL);
  assert.equal(res.status, 303);
  assert.match(res.headers.getSetCookie()[0]!, /^__Host-samen=;.*Max-Age=0/);
});

test('without OIDC configured there is no login, and a session cookie opens nothing', async () => {
  const app = createApp({ version: 'test', db: open(':memory:'), token: 'x'.repeat(40) });
  const res = await app.request('/auth/login');
  assert.equal(res.status, 404);
  assert.equal(
    (await app.request('/v1/projecten', { headers: { cookie: 'samen=x' } })).status,
    401,
  );
});

const profiel = (db: ReturnType<typeof open>) =>
  get(db, 'SELECT profieltaal, profieltaal_subject, profieltaal_gezien_op FROM personen LIMIT 1');

test('login: validated ID-token locale is refreshed on login, including a confirmed absence', async () => {
  const t = await withPerson();
  const metProfiel = { ...account, name: null, picture: null };
  assert.equal((await t.login({ ...metProfiel, locale: 'de-CH' })).res.status, 303);
  assert.deepEqual(
    { ...profiel(t.db) },
    {
      profieltaal: 'de',
      profieltaal_subject: account.sub,
      profieltaal_gezien_op: t.now().toISOString(),
    },
  );
  assert.equal(t.idp.seen.userInfoRequests, 0);
  t.at('2026-12-03T09:01:00Z');
  assert.equal((await t.login({ ...metProfiel, locale: 'it' })).res.status, 303);
  assert.equal(profiel(t.db)?.profieltaal, 'it');

  t.at('2026-12-03T09:02:00Z');
  assert.equal((await t.login(account)).res.status, 303);
  assert.equal(t.idp.seen.userInfoRequests, 1);
  assert.equal(profiel(t.db)?.profieltaal, null);
  assert.equal(profiel(t.db)?.profieltaal_gezien_op, t.now().toISOString());

  t.at('2026-12-03T09:03:00Z');
  assert.equal((await t.login({ ...metProfiel, locale: 'nl_NL' })).res.status, 303);
  assert.equal(profiel(t.db)?.profieltaal, null);
  assert.equal(profiel(t.db)?.profieltaal_gezien_op, t.now().toISOString());
  assert.equal(t.idp.seen.userInfoRequests, 1);
});

test('login: one UserInfo request can supply both email evidence and locale', async () => {
  const t = await withPerson({ emailInIdToken: false, localeInIdToken: false });
  assert.equal((await t.login({ ...account, locale: 'en-GB' })).res.status, 303);
  assert.equal(t.idp.seen.userInfoRequests, 1);
  assert.equal(profiel(t.db)?.profieltaal, 'en');
});

test('login: optional UserInfo failure or subject mismatch cannot replace a known locale', async () => {
  let wrongSubject = false;
  const t = await withPerson({
    userInfo: (claims) =>
      wrongSubject
        ? Response.json({ ...claims, sub: 'andere', locale: 'de' })
        : Response.json({}, { status: 503 }),
  });
  assert.equal(
    (await t.login({ ...account, locale: 'it', name: null, picture: null })).res.status,
    303,
  );
  const old = profiel(t.db);
  t.at('2026-12-03T09:01:00Z');
  assert.equal((await t.login(account)).res.status, 303);
  assert.deepEqual(profiel(t.db), old);
  wrongSubject = true;
  t.at('2026-12-03T09:02:00Z');
  assert.equal((await t.login(account)).res.status, 303);
  assert.deepEqual(profiel(t.db), old);
  assert.equal(t.idp.seen.userInfoRequests, 2);
});

test('login: required UserInfo failure or subject mismatch still refuses access', async () => {
  let mismatch = false;
  const t = await withPerson({
    emailInIdToken: false,
    userInfo: (claims) =>
      mismatch ? Response.json({ ...claims, sub: 'andere' }) : Response.json({}, { status: 503 }),
  });
  for (const fail of ['provider unavailable', 'subject mismatch']) {
    assert.equal((await t.login({ ...account, locale: 'it' })).res.status, 401, fail);
    mismatch = true;
  }
  assert.equal(t.idp.seen.userInfoRequests, 2);
  assert.equal(profiel(t.db)?.profieltaal_gezien_op, null);
  assert.equal(get(t.db, 'SELECT subject FROM personen')?.subject, null);
});

test('login: optional UserInfo never replaces ID-token email or verification', async () => {
  const t = await withPerson({
    userInfo: (claims) =>
      Response.json({
        ...claims,
        email: account.email,
        email_verified: true,
        locale: 'de',
      }),
  });
  assert.equal((await t.login({ ...account, email_verified: false })).res.status, 403);
  assert.equal((await t.login({ ...account, email: 'onbekend@example.org' })).res.status, 403);
  assert.equal(t.idp.seen.userInfoRequests, 2);
  assert.equal(profiel(t.db)?.profieltaal_gezien_op, null);
  assert.equal((await t.login({ ...account, locale: 'it' })).res.status, 303);
  t.at('2026-12-03T09:01:00Z');
  assert.equal((await t.login({ ...account, sub: 'andere', locale: 'de' })).res.status, 403);
  assert.equal(profiel(t.db)?.profieltaal, 'it');
});

test('login: a slow callback cannot overwrite a newer imported profile', async () => {
  let signalRead!: () => void;
  let releaseRead!: () => void;
  const reading = new Promise<void>((resolve) => (signalRead = resolve));
  const release = new Promise<void>((resolve) => (releaseRead = resolve));
  const t = await withPerson({
    userInfo: async (claims) => {
      signalRead();
      await release;
      return Response.json({ ...claims, locale: 'de' });
    },
  });
  const slowLogin = t.login(account);
  await reading;
  t.at('2026-12-03T09:01:00Z');
  try {
    assert.deepEqual(
      await t.owner('PUT', `/v1/personen/${t.person.id}/profieltaal`, {
        subject: account.sub,
        email: account.email,
        locale: 'it',
        gezien_op: t.now().toISOString(),
      }),
      { status: 200, body: { bijgewerkt: true } },
    );
  } finally {
    releaseRead();
  }
  assert.equal((await slowLogin).res.status, 303);
  assert.equal(profiel(t.db)?.profieltaal, 'it');
  assert.equal(get(t.db, 'SELECT subject FROM personen')?.subject, account.sub);
});

const foto = `${ISSUER}/assets/v1/proef/users/${account.sub}/avatar?v=1`;
const dreamkitProfiel = (db: ReturnType<typeof open>) =>
  get(db, 'SELECT naam, profielnaam, profielfoto FROM personen LIMIT 1');

test('login: refreshes the Dreamkit name and picture through UserInfo and clears a removed picture', async () => {
  const t = await withPerson({ profielInIdToken: false });
  for (const [name, picture] of [
    ['Alex Voorbeeld', foto],
    ['Alex Nieuw', foto.replace('v=1', 'v=2')],
    ['Alex Nieuw', undefined],
  ] as const) {
    t.at(new Date(+t.now() + 1_000).toISOString());
    assert.equal((await t.login({ ...account, locale: 'nl', name, picture })).res.status, 303);
    assert.deepEqual(
      { ...dreamkitProfiel(t.db) },
      { naam: 'Iemand', profielnaam: name, profielfoto: picture ?? null },
    );
  }
  assert.equal(t.idp.seen.userInfoRequests, 3);
  assert.deepEqual(
    Object.keys((await t.owner('GET', `/v1/personen/${t.person.id}`)).body).sort(),
    [
      'id',
      'naam',
      'email',
      'subject',
      'digest',
      'mailniveau',
      'snooze_tot',
      'afgemeld_op',
      'eigenaar',
      'aangemaakt',
      'gewijzigd',
    ].sort(),
  );
});

test('login: missing optional UserInfo preserves the prior picture; another subject cannot update it', async () => {
  let wrongSubject = false;
  const t = await withPerson({
    userInfo: () =>
      wrongSubject
        ? Response.json({ sub: 'andere', name: 'Ander account', picture: foto })
        : Response.json({}, { status: 503 }),
  });
  assert.equal(
    (await t.login({ ...account, locale: 'nl', name: 'Alex Voorbeeld', picture: foto })).res.status,
    303,
  );
  assert.equal(t.idp.seen.userInfoRequests, 0);
  assert.equal(dreamkitProfiel(t.db)?.profielfoto, foto);
  for (const status of ['503', 'verkeerd subject']) {
    assert.equal(
      (await t.login({ ...account, locale: 'nl', name: 'Alex Nieuw' })).res.status,
      303,
      status,
    );
    assert.equal(dreamkitProfiel(t.db)?.profielnaam, 'Alex Nieuw', status);
    assert.equal(dreamkitProfiel(t.db)?.profielfoto, foto, status);
    wrongSubject = true;
  }
  assert.equal(
    (await t.login({ ...account, sub: 'andere', name: 'Ander account', picture: foto })).res.status,
    403,
  );
  assert.equal(dreamkitProfiel(t.db)?.profielnaam, 'Alex Nieuw');
});

test('login: only HTTPS avatar assets for this issuer and subject are stored', async () => {
  const t = await withPerson();
  for (const picture of [
    foto.replace('https:', 'http:'),
    foto.replace(ISSUER, 'https://ander.example.test'),
    foto.replace(ISSUER, ISSUER + ':8443'),
    foto.replace('https://', 'https://gebruiker@'),
    foto.replace('/assets/v1/', '/api/'),
    foto.replace(account.sub, 'andere'),
    'data:image/svg+xml,<svg/>',
    { href: foto },
  ]) {
    assert.equal(
      (await t.login({ ...account, locale: 'nl', name: null, picture })).res.status,
      303,
    );
    assert.equal(dreamkitProfiel(t.db)?.profielfoto, null, String(picture));
  }
});

test('login: a slow profile callback cannot overwrite a newer photograph', async () => {
  let signalRead!: () => void;
  let releaseRead!: () => void;
  const reading = new Promise<void>((resolve) => (signalRead = resolve));
  const release = new Promise<void>((resolve) => (releaseRead = resolve));
  const t = await withPerson({
    userInfo: async (claims) => {
      signalRead();
      await release;
      return Response.json({ ...claims, name: 'Eerdere naam', picture: foto });
    },
  });
  const slow = t.login({ ...account, locale: 'nl' });
  await reading;
  const later = foto.replace('v=1', 'v=2');
  t.at('2026-12-03T09:01:00Z');
  try {
    assert.equal(
      (await t.login({ ...account, locale: 'nl', name: 'Nieuwe naam', picture: later })).res.status,
      303,
    );
  } finally {
    releaseRead();
  }
  assert.equal((await slow).res.status, 303);
  assert.equal(dreamkitProfiel(t.db)?.profielnaam, 'Nieuwe naam');
  assert.equal(dreamkitProfiel(t.db)?.profielfoto, later);
});
