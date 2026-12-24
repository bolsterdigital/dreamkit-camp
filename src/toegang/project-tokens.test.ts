import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configErrors, loadConfig } from '../config.ts';
import { matchProjectToken, parseProjectTokens, sha256 } from './project-tokens.ts';

const TOKEN = 'een-projecttoken-van-minstens-32-tekens';
const hex = (s: string) => sha256(s).toString('hex');

test('project tokens: entries by newline or semicolon, comments skipped, matched by hash', () => {
  const tokens = parseProjectTokens(
    `# naam sha256 project\ntafel-agent ${hex(TOKEN)} proefproject; andere ${hex(`${TOKEN}-2`)} b`,
  );
  assert.deepEqual(
    tokens.map((t) => [t.naam, t.project]),
    [
      ['tafel-agent', 'proefproject'],
      ['andere', 'b'],
    ],
  );
  assert.equal(matchProjectToken(tokens, TOKEN)?.project, 'proefproject');
  assert.equal(matchProjectToken(tokens, `${TOKEN}x`), null);
  assert.equal(matchProjectToken(tokens, 'kort'), null);
  assert.deepEqual(parseProjectTokens(''), []);
});

test('project tokens: a broken entry stops the service instead of opening something', () => {
  const bad = [
    `tafel-agent ${hex(TOKEN)}`,
    `Tafel ${hex(TOKEN)} a`,
    `tafel-agent ${hex(TOKEN).toUpperCase()} a`,
    `tafel-agent ${hex(TOKEN)} Project_A`,
    `x ${hex(TOKEN)} a; x ${hex(`${TOKEN}2`)} a`,
    `x ${hex(TOKEN)} a; y ${hex(TOKEN)} b`,
  ];
  for (const text of bad) assert.throws(() => parseProjectTokens(text), Error, text);
  assert.throws(() => parseProjectTokens(`x ${hex(TOKEN)} a`, [TOKEN]), /gelijk aan SAMEN_TOKEN/);
  assert.throws(() => loadConfig({ SAMEN_PROJECT_TOKENS: 'kapot' }), /SAMEN_PROJECT_TOKENS/);
});

test('config: login half set up does not start', () => {
  const ok = {
    SAMEN_TOKEN: 'e'.repeat(32),
    OIDC_ISSUER: 'https://auth.dreamkit.eu/',
    OIDC_CLIENT_ID: 'samen',
    AUTH_SECRET: 's'.repeat(32),
  };
  const config = loadConfig(ok);
  assert.equal(config.oidc?.issuer, 'https://auth.dreamkit.eu');
  assert.equal(config.secureCookies, true);
  assert.deepEqual(configErrors(config), []);
  assert.deepEqual(configErrors(loadConfig({ SAMEN_TOKEN: 'e'.repeat(32) })), []);
  const errors = (env: Record<string, string>) => configErrors(loadConfig({ ...ok, ...env }));
  assert.match(errors({ OIDC_CLIENT_ID: '' }).join(), /OIDC_CLIENT_ID/);
  assert.match(errors({ AUTH_SECRET: 'kort' }).join(), /AUTH_SECRET/);
  assert.match(errors({ OIDC_ISSUER: 'http://auth.dreamkit.eu' }).join(), /https/);
  assert.match(errors({ SAMEN_PUBLIC_URL: 'http://localhost:8793' }).join(), /SECURE_COOKIES/);
  assert.deepEqual(
    errors({ SAMEN_PUBLIC_URL: 'http://localhost:8793', SECURE_COOKIES: 'false' }),
    [],
  );
  assert.match(errors({ SAMEN_TOKEN: '' }).join(), /SAMEN_TOKEN/);
});

test('config: what quietly weakens a login does not start either', () => {
  const base = { SAMEN_TOKEN: 'e'.repeat(32) };
  const errors = (env: Record<string, string>) => configErrors(loadConfig({ ...base, ...env }));
  // A short AUTH_SECRET signs cookies that are accepted with login off as well.
  assert.match(errors({ AUTH_SECRET: 'kort' }).join(), /AUTH_SECRET/);
  assert.deepEqual(errors({ AUTH_SECRET: 's'.repeat(32) }), []);
  // Half a login without its issuer is a mistake, not "login off".
  assert.match(errors({ OIDC_CLIENT_ID: 'samen' }).join(), /OIDC_CLIENT_ID staat.*OIDC_ISSUER/);
  assert.match(
    errors({ OIDC_CLIENT_SECRET: 'geheim' }).join(),
    /OIDC_CLIENT_SECRET staat.*OIDC_ISSUER/,
  );
  assert.match(
    errors({ OIDC_CLIENT_ID: 'samen', OIDC_CLIENT_SECRET: 'geheim' }).join(),
    /OIDC_CLIENT_ID en OIDC_CLIENT_SECRET staat/,
  );
  // Cookies without Secure only over http on this machine, with or without login.
  for (const SAMEN_PUBLIC_URL of [
    'https://camp.dreamkit.eu',
    'http://camp.dreamkit.eu',
    'https://localhost:8793',
    'http://localhost.example.org',
    'http://192.168.1.10:8793',
  ])
    for (const login of [
      {},
      { OIDC_ISSUER: 'https://auth.dreamkit.eu', OIDC_CLIENT_ID: 'samen' },
    ] as Record<string, string>[])
      assert.match(
        errors({
          ...login,
          AUTH_SECRET: 's'.repeat(32),
          SAMEN_PUBLIC_URL,
          SECURE_COOKIES: 'false',
        }).join(),
        /SECURE_COOKIES=false/,
        SAMEN_PUBLIC_URL,
      );
  for (const SAMEN_PUBLIC_URL of ['http://localhost:8793', 'http://127.0.0.1:8793'])
    assert.deepEqual(errors({ SAMEN_PUBLIC_URL, SECURE_COOKIES: 'false' }), []);
});
