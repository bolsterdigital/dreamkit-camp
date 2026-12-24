// A full recovery copy includes private work and is available only to the backup job.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../app.ts';
import { configErrors, loadConfig } from '../config.ts';
import { open } from './db.ts';
import { parseProjectTokens, sha256 } from '../toegang/project-tokens.ts';
import { AUTH_SECRET, PUBLIC_URL, TOKEN, dashAsEigenaar, twoProjects } from '../testing.ts';

const BACKUP_TOKEN = 'b'.repeat(64);
const backupHeaders = { authorization: `Bearer ${BACKUP_TOKEN}` };

test('GET /v1/backup: only the backup token, and only for the backup', async () => {
  const t = await twoProjects({ backupToken: BACKUP_TOKEN });
  const dash = await dashAsEigenaar(t);
  const agent = { 'X-Samen-Agent': 'proef' };
  for (const as of [t.asDeelnemerA, t.asBeheerderA, t.asAgentA, dash, t.owner]) {
    const denied = await as('GET', '/v1/backup');
    const unknown = await as('GET', '/v1/onbekend');
    assert.equal(denied.status, 404);
    assert.equal(denied.body.error, unknown.body.error.replace('/v1/onbekend', '/v1/backup'));
  }
  assert.equal((await t.owner('GET', '/v1/backup', undefined, agent)).status, 404);
  assert.equal((await t.owner('GET', '/v1/escalaties', undefined, agent)).status, 200);
  assert.equal((await t.owner('GET', '/v1/projecten')).status, 200);
  const deniedHeaders: Record<string, string>[] = [{}, { authorization: 'Bearer ongeldig' }, agent];
  for (const headers of deniedHeaders) {
    const response = await t.app.request('/v1/backup', { headers });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  const cookie = t.cookies.beheerderA;
  assert.equal(
    (await t.app.request('/v1/backup', { headers: { cookie, authorization: 'Bearer ongeldig' } }))
      .status,
    401,
  );
  for (const [method, path] of [
    ['GET', '/v1/projecten'],
    ['GET', '/v1/escalaties'],
    ['GET', '/v1/werkversies'],
    ['GET', '/v1/persoonlijke-concepten'],
    ['POST', '/v1/projecten'],
    ['POST', '/v1/backup'],
    ['DELETE', '/v1/backup'],
    ['POST', '/mcp'],
  ]) {
    const response = await t.app.request(path!, { method, headers: { ...backupHeaders, cookie } });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
});

test('backup configuration: absent disables it, malformed or shared secrets prevent startup', async () => {
  const env = { SAMEN_TOKEN: 'a'.repeat(64) };
  assert.deepEqual(configErrors(loadConfig(env)), []);
  assert.deepEqual(configErrors(loadConfig({ ...env, SAMEN_BACKUP_TOKEN: BACKUP_TOKEN })), []);
  const projectTokens = parseProjectTokens(`proef ${sha256(BACKUP_TOKEN).toString('hex')} a`);
  for (const extra of [
    { SAMEN_BACKUP_TOKEN: 'kort' },
    { SAMEN_BACKUP_TOKEN: `${BACKUP_TOKEN}\n` },
    { SAMEN_BACKUP_TOKEN: 'dash_' + 'a'.repeat(43) },
    { SAMEN_BACKUP_TOKEN: env.SAMEN_TOKEN },
    { SAMEN_BACKUP_TOKEN: BACKUP_TOKEN, AUTH_SECRET: BACKUP_TOKEN },
    { SAMEN_BACKUP_TOKEN: BACKUP_TOKEN, MAIL_LINK_SECRET: BACKUP_TOKEN },
    {
      SAMEN_BACKUP_TOKEN: BACKUP_TOKEN,
      SAMEN_PROJECT_TOKENS: `proef ${sha256(BACKUP_TOKEN).toString('hex')} a`,
    },
  ]) {
    assert.match(configErrors(loadConfig({ ...env, ...extra })).join(), /SAMEN_BACKUP_TOKEN/);
  }
  const t = await twoProjects();
  assert.equal((await t.owner('GET', '/v1/backup')).status, 404);
  assert.equal((await t.app.request('/v1/backup', { headers: backupHeaders })).status, 401);
  for (const extra of [
    { backupToken: 'kort' },
    { backupToken: BACKUP_TOKEN, token: BACKUP_TOKEN },
    { backupToken: BACKUP_TOKEN, projectTokens },
    { backupToken: BACKUP_TOKEN, authSecret: BACKUP_TOKEN },
    { backupToken: BACKUP_TOKEN, linkSecret: BACKUP_TOKEN },
  ]) {
    assert.throws(
      () => createApp({ version: 'test', db: t.db, token: TOKEN, ...extra }),
      /SAMEN_BACKUP_TOKEN/,
    );
  }
});

test('a full backup restores shared records and both authors’ private text, history and files', async () => {
  const t = await twoProjects({ backupToken: BACKUP_TOKEN });
  const fields = { soort: 'notitie', titel: 'Synthetische titel', tekst: 'Eerste versie' };
  const work = {
    ...fields,
    id: crypto.randomUUID(),
    revisie: 0,
    project: 'a',
    verzoek: crypto.randomUUID(),
    klaar_als: 'Eigen doel',
  };
  assert.equal((await t.asBeheerderA('POST', '/v1/werkversies', work)).status, 200);
  const draft = await t.asDeelnemerA('POST', '/v1/persoonlijke-concepten/klad', {
    ...fields,
    project: 'a',
    sleutel: crypto.randomUUID(),
  });
  assert.equal(draft.status, 201);
  const png = await readFile(
    new URL('../../scripts/fixtures/proef-screenshot.png', import.meta.url),
  );
  const privateRoutes = [
    {
      path: `/v1/werkversies/${work.id}`,
      cookie: t.cookies.beheerderA,
      extra: { klaar_als: work.klaar_als, revisie: '1' },
    },
    {
      path: `/v1/persoonlijke-concepten/${draft.body.id}`,
      cookie: t.cookies.deelnemerA,
      extra: { gewijzigd: '1' },
    },
  ];
  for (const { path, cookie, extra } of privateRoutes) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...fields, tekst: 'Tweede versie', ...extra }))
      form.set(key, value!);
    form.set('bestand', new File([png], 'proef.png', { type: 'image/png' }));
    const upload = await t.app.request(`${path}/bijlagen`, {
      method: 'POST',
      headers: { cookie, origin: PUBLIC_URL },
      body: form,
    });
    assert.equal(upload.status, 201);
    assert.equal((await t.owner('GET', path, undefined, { 'X-Samen-Agent': 'proef' })).status, 404);
    assert.equal((await t.app.request(path, { headers: backupHeaders })).status, 401);
  }

  const res = await t.app.request('/v1/backup', { headers: backupHeaders });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.sqlite3');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(
    res.headers.get('content-disposition') ?? '',
    /^attachment; filename="samen-\d{4}-\d\d-\d\d\.db"$/,
  );
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(Buffer.from(bytes.subarray(0, 16)).toString('latin1'), 'SQLite format 3\0');
  const dir = await mkdtemp(join(tmpdir(), 'samen-backup-test-'));
  try {
    const file = join(dir, 'kopie.db');
    await writeFile(file, bytes, { mode: 0o600 });
    const copy = open(file);
    try {
      assert.equal(copy.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
      assert.deepEqual(copy.prepare('PRAGMA foreign_key_check').all(), []);
      assert.deepEqual(
        copy.prepare('PRAGMA user_version').get(),
        t.db.prepare('PRAGMA user_version').get(),
      );
      for (const table of [
        'projecten',
        'personen',
        'taken',
        'gebeurtenissen',
        'werkversies',
        'werkversie_historie',
        'werkversie_bijlagen',
        'persoonlijke_concepten',
        'persoonlijke_versies',
        'persoonlijke_bijlagen',
      ]) {
        const rows = copy.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        assert.ok(rows.length, table);
        assert.deepEqual(rows, t.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(), table);
        if (table === 'werkversies' || table === 'persoonlijke_concepten')
          assert.equal(rows[0]!.tekst, 'Tweede versie');
        if (table === 'werkversie_historie' || table === 'persoonlijke_versies')
          assert.equal(rows[0]!.tekst, 'Eerste versie');
        if (table.endsWith('bijlagen'))
          assert.deepEqual(Buffer.from(rows[0]!.pdf as Uint8Array), png);
      }
      const restored = createApp({
        version: 'test',
        db: copy,
        token: TOKEN,
        backupToken: BACKUP_TOKEN,
        authSecret: AUTH_SECRET,
        now: t.now,
      });
      for (const { path, cookie } of privateRoutes) {
        const original = await t.app.request(path, { headers: { cookie } });
        const actual = await restored.request(path, { headers: { cookie } });
        assert.equal(actual.status, 200);
        const detail = await actual.json();
        assert.deepEqual(detail, await original.json());
        const attachment = await restored.request(`${path}/bijlagen/${detail.bijlagen[0].id}`, {
          headers: { cookie },
        });
        assert.equal(attachment.status, 200);
        assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), png);
        assert.equal(
          (await restored.request(path, { headers: { authorization: `Bearer ${TOKEN}` } })).status,
          404,
        );
      }
    } finally {
      copy.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
