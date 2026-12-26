// Migration 004 (SAM-7 deel A): a database from before, with briefings, tasks under them and
// a log, comes out with every row, the tasks still under their page, the log untouched, and
// a soort and an auteur on every page.

import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createApp } from '../app.ts';
import { all, get, open } from './db.ts';
import { profieltaal } from '../taal/profieltaal.ts';
import { setSession } from '../toegang/session.ts';
import { AUTH_SECRET, cookiesOf } from '../testing.ts';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations');

test('031-screenshots preserves existing attachment ids, bytes, types and page ownership', () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-migratie-'));
  try {
    const path = join(dir, 'samen.db');
    const oud = databaseAt(path, 30);
    oud.exec(`
      INSERT INTO projecten (id, slug, naam, aangemaakt, gewijzigd)
        VALUES (2, 'proef', 'Proef', '${T}', '${T}');
      INSERT INTO paginas (id, project_id, titel, auteur, aangemaakt, gewijzigd)
        VALUES ('1111111', 2, 'Pagina', 'eigenaar', '${T}', '${T}');
      INSERT INTO pagina_bijlagen (id, pagina_id, naam, pdf, type) VALUES
        (3, '1111111', 'proef.pdf', X'00FF', 'application/pdf'),
        (8, '1111111', 'proef.mp4', X'FF00', 'video/mp4'),
        (9, '1111111', 'proef.webp', X'FF01', 'image/webp'),
        (12, '1111111', 'proef.jpg', X'0000', 'image/jpeg');
    `);
    const voor = all(oud, 'SELECT * FROM pagina_bijlagen ORDER BY id');
    oud.close();

    const db = open(path);
    try {
      assert.deepEqual(all(db, 'SELECT * FROM pagina_bijlagen ORDER BY id'), voor);
      assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
      db.exec("DELETE FROM paginas WHERE id = '1111111'");
      assert.deepEqual(all(db, 'SELECT * FROM pagina_bijlagen'), []);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A database file with the migrations up to and including `version`, as it was in production. */
function databaseAt(path: string, version: number): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (Number(file.slice(0, 3)) > version) continue;
    db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
  }
  db.exec(`PRAGMA user_version = ${version}`);
  return db;
}

const T = '2026-12-01T09:00:00.000Z';

test('035 keeps project-wide audiences and separates old notification records from grants', () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-publiek-migratie-'));
  try {
    const path = join(dir, 'samen.db');
    const old = databaseAt(path, 34);
    old.exec(`INSERT INTO projecten (id,slug,naam,aangemaakt,gewijzigd) VALUES (1,'proef','Proef','${T}','${T}');
      INSERT INTO personen (id,naam,email,aangemaakt,gewijzigd) VALUES (1,'Schrijver','writer@example.test','${T}','${T}'), (2,'Lezer','reader@example.test','${T}','${T}');
      INSERT INTO lidmaatschappen (persoon_id,project_id,rol,aangemaakt) VALUES (1,1,'beheerder','${T}'),(2,1,'deelnemer','${T}');
      INSERT INTO paginas (id,project_id,titel,tekst,status,auteur,aangemaakt,gewijzigd) VALUES ('1111111',1,'Oude pagina','Bron','gepubliceerd','persoon:1','${T}','${T}'), ('2222222',1,'Agentpagina','Bron','concept','agent:proef','${T}','${T}');
      INSERT INTO gebeurtenissen (tijd,actor,soort,project_id,pagina_id,persoon_id) VALUES ('${T}','persoon:1','pagina.vermelding',1,'1111111',2);`);
    old.close();
    const db = open(path);
    assert.deepEqual(
      all(db, 'SELECT id,deelmodus,auteur_persoon FROM paginas ORDER BY id').map((row) => ({
        ...row,
      })),
      [
        { id: '1111111', deelmodus: 'project', auteur_persoon: 1 },
        { id: '2222222', deelmodus: 'project', auteur_persoon: null },
      ],
    );
    assert.equal(get(db, "SELECT tekst FROM paginas WHERE id='1111111'")?.tekst, 'Bron');
    assert.equal(
      get(db, "SELECT persoon_id FROM gebeurtenissen WHERE soort='pagina.vermelding'")?.persoon_id,
      2,
    );
    assert.deepEqual(all(db, 'SELECT * FROM pagina_lezers'), []);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('004-paginas: briefings become pages, with every row and reference kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-migratie-'));
  try {
    const path = join(dir, 'samen.db');
    const old = databaseAt(path, 3);
    old.exec(`
      INSERT INTO projecten (id, slug, naam, aangemaakt, gewijzigd) VALUES (1, 'proef', 'Proef', '${T}', '${T}');
      INSERT INTO briefings (id, project_id, titel, status, aangemaakt, gewijzigd)
        VALUES ('aaaaaaa', 1, 'Door de eigenaar', 'gepubliceerd', '${T}', '${T}'),
               ('bbbbbbb', 1, 'Door een agent', 'concept', '${T}', '${T}'),
               ('ccccccc', 1, 'Zonder logregel', 'afgerond', '${T}', '${T}');
      INSERT INTO taken (id, project_id, briefing_id, titel, aangemaakt, gewijzigd)
        VALUES ('1111111', 1, 'aaaaaaa', 'Onder A', '${T}', '${T}'),
               ('2222222', 1, NULL, 'Los', '${T}', '${T}');
      INSERT INTO reacties(id,taak_id,auteur,tekst,aangemaakt) VALUES (9,'1111111','eigenaar','Statusnotitie','${T}');
      INSERT INTO gebeurtenissen (tijd, actor, soort, project_id, briefing_id, taak_id, gegevens)
        VALUES ('${T}', 'eigenaar', 'briefing.aangemaakt', 1, 'aaaaaaa', NULL, '{"titel":"A"}'),
               ('${T}', 'agent:claude', 'briefing.aangemaakt', 1, 'bbbbbbb', NULL, '{"titel":"B"}'),
               ('${T}', 'eigenaar', 'briefing.gewijzigd', 1, 'bbbbbbb', NULL, '{"titel":"B2"}'),
               ('${T}', 'eigenaar', 'taak.gewijzigd', 1, 'aaaaaaa', '1111111', '{"briefing":"aaaaaaa"}');
    `);
    const tables = ['projecten', 'taken', 'gebeurtenissen', 'reacties', 'personen', 'mails'];
    const count = (db: DatabaseSync, table: string) =>
      Number((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
    const before = Object.fromEntries(tables.map((t) => [t, count(old, t)]));
    const briefings = count(old, 'briefings');
    old.close();

    const db = open(path);
    assert.equal(
      get(db, 'PRAGMA user_version')?.user_version,
      readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).length,
    );
    for (const t of tables) assert.equal(count(db, t), before[t], t);
    assert.equal(count(db, 'paginas'), briefings);
    assert.equal(get(db, "SELECT 1 AS x FROM sqlite_master WHERE name = 'briefings'"), undefined);

    assert.deepEqual(
      all(db, 'SELECT id, soort, auteur FROM paginas ORDER BY id').map((r) => ({ ...r })),
      [
        { id: 'aaaaaaa', soort: 'briefing', auteur: 'eigenaar' },
        { id: 'bbbbbbb', soort: 'briefing', auteur: 'agent:claude' },
        { id: 'ccccccc', soort: 'briefing', auteur: null },
      ],
    );
    assert.deepEqual(
      all(db, 'SELECT id, pagina_id FROM taken ORDER BY id').map((r) => ({ ...r })),
      [
        { id: '1111111', pagina_id: 'aaaaaaa' },
        { id: '2222222', pagina_id: null },
      ],
    );
    assert.deepEqual(
      { ...get(db, 'SELECT * FROM reacties WHERE id = 9') },
      {
        id: 9,
        taak_id: '1111111',
        pagina_id: null,
        auteur: 'eigenaar',
        tekst: 'Statusnotitie',
        aangemaakt: T,
        bewerkt: null,
        ingetrokken: null,
        oorsprong: null,
        verlegt_beurt: 1,
      },
    );
    // The log is history: its soorten and gegevens stay as they were written.
    assert.deepEqual(
      all(db, 'SELECT soort, pagina_id, gegevens FROM gebeurtenissen ORDER BY id').map((r) => [
        r.soort,
        r.pagina_id,
        r.gegevens,
      ]),
      [
        ['briefing.aangemaakt', 'aaaaaaa', '{"titel":"A"}'],
        ['briefing.aangemaakt', 'bbbbbbb', '{"titel":"B"}'],
        ['briefing.gewijzigd', 'bbbbbbb', '{"titel":"B2"}'],
        ['taak.gewijzigd', 'aaaaaaa', '{"briefing":"aaaaaaa"}'],
      ],
    );

    // The foreign key followed the rename: a task can only hang under a page that exists.
    assert.match(
      String(get(db, "SELECT sql FROM sqlite_master WHERE name = 'taken'")?.sql),
      /pagina_id TEXT REFERENCES "?paginas"?/,
    );
    assert.throws(() => db.exec(`UPDATE taken SET pagina_id = 'fffffff' WHERE id = '2222222'`));
    assert.deepEqual(
      all(
        db,
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name GLOB '*pagina*' AND name NOT GLOB 'sqlite_*' ORDER BY name",
      ).map((r) => r.name),
      [
        'concepten_pagina',
        'gebeurtenissen_pagina',
        'pagina_versies_pagina',
        'paginas_id_project',
        'paginas_kwestie',
        'paginas_project',
        'paginas_verzoek_status',
        'passagegesprekken_pagina',
        'reacties_pagina',
        'taken_pagina',
      ],
    );
    // Nothing in the schema still names the old table or column (soort's default is 'briefing').
    assert.deepEqual(
      all(
        db,
        "SELECT name FROM sqlite_master WHERE name GLOB '*briefing*' OR sql GLOB '*briefings*' OR sql GLOB '*briefing_id*'",
      ),
      [],
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('006-eigenaar: every existing person is no eigenaar, and at most one can become one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-migratie-'));
  try {
    const path = join(dir, 'samen.db');
    const old = databaseAt(path, 5);
    old.exec(`
      INSERT INTO personen (id, naam, email, aangemaakt, gewijzigd)
        VALUES (1, 'Een', 'een@example.org', '${T}', '${T}'),
               (2, 'Twee', 'twee@example.org', '${T}', '${T}');
    `);
    old.close();

    const db = open(path);
    assert.deepEqual(
      all(db, 'SELECT id, eigenaar FROM personen ORDER BY id').map((r) => [r.id, r.eigenaar]),
      [
        [1, 0],
        [2, 0],
      ],
    );
    db.exec('UPDATE personen SET eigenaar = 1 WHERE id = 1');
    assert.throws(() => db.exec('UPDATE personen SET eigenaar = 1 WHERE id = 2'), /UNIQUE/);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('010-directe-mail preserves the outbox, linked news, and legacy preferences', () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-migratie-'));
  try {
    const path = join(dir, 'samen.db');
    const old = databaseAt(path, 9);
    old.exec(`
      INSERT INTO personen (id, naam, email, digest, afgemeld_op, snooze_tot, aangemaakt, gewijzigd)
        VALUES (7, 'Deelnemer', 'deel@example.org', 0, '${T}', '2026-12-07', '${T}', '${T}');
      INSERT INTO projecten (id, slug, naam, aangemaakt, gewijzigd)
        VALUES (1, 'proef', 'Proef', '${T}', '${T}');
      INSERT INTO taken (id, project_id, titel, aangemaakt, gewijzigd)
        VALUES ('1111111', 1, 'Taak', '${T}', '${T}');
      INSERT INTO gebeurtenissen (id, tijd, actor, soort, project_id, taak_id, gegevens)
        VALUES (21, '${T}', 'eigenaar', 'taak.aangemaakt', 1, '1111111', '{}');
      INSERT INTO mails (id, persoon_id, soort, dag, onderwerp, status, pogingen, aangemaakt, volgende_poging)
        VALUES (4, 7, 'herinnering', '2026-12-01', 'Herinnering', 'wachtrij', 2, '${T}', '${T}');
      INSERT INTO mail_taken (mail_id, taak_id, stap, deadline)
        VALUES (4, '1111111', 'voor', '2026-12-03');
      INSERT INTO mail_gebeurtenissen (mail_id, gebeurtenis_id, uitgesteld) VALUES (4, 21, 1);
    `);
    const tables = ['mails', 'mail_taken', 'mail_gebeurtenissen'];
    const before = tables.map((table) =>
      all(
        old,
        table === 'mails'
          ? `SELECT *, aangemaakt AS verzendclaim_tot, NULL AS verzendclaim_aan,
                    NULL AS opening, NULL AS opening_bron FROM mails`
          : `SELECT * FROM ${table}`,
      ),
    );
    old.close();

    const db = open(path);
    assert.deepEqual(
      tables.map((table) => all(db, `SELECT * FROM ${table}`)),
      before,
    );
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(
      {
        ...get(
          db,
          'SELECT digest, afgemeld_op, snooze_tot, mailniveau, direct_tot FROM personen WHERE id = 7',
        ),
      },
      { digest: 0, afgemeld_op: T, snooze_tot: '2026-12-07', mailniveau: 'alles', direct_tot: 21 },
    );
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('017-profieltaal preserves an existing linked person, session, tasks and pending mail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-migratie-'));
  try {
    const path = join(dir, 'samen.db');
    const old = databaseAt(path, 16);
    old.exec(`
      INSERT INTO personen (id, naam, email, subject, aangemaakt, gewijzigd)
        VALUES (7, 'Deelnemer', 'deel@example.org', 'sub-7', '${T}', '${T}');
      INSERT INTO projecten (id, slug, naam, aangemaakt, gewijzigd)
        VALUES (2, 'proef', 'Proef', '${T}', '${T}');
      INSERT INTO lidmaatschappen (project_id, persoon_id, rol, aangemaakt)
        VALUES (2, 7, 'deelnemer', '${T}');
      INSERT INTO taken (id, project_id, titel, toegewezen_aan, aangemaakt, gewijzigd)
        VALUES ('1111111', 2, 'Taak', 7, '${T}', '${T}');
      INSERT INTO mails (id, persoon_id, soort, dag, onderwerp, status, pogingen, aangemaakt, volgende_poging)
        VALUES (4, 7, 'herinnering', '2026-12-01', 'Herinnering', 'wachtrij', 2, '${T}', '${T}');
      INSERT INTO mail_taken (mail_id, taak_id, stap, deadline)
        VALUES (4, '1111111', 'voor', '2026-12-03');
    `);
    const person = get(old, 'SELECT * FROM personen');
    const tables = ['lidmaatschappen', 'taken', 'mails', 'mail_taken'];
    const before = tables.map((table) =>
      all(
        old,
        table === 'mails'
          ? `SELECT *, aangemaakt AS verzendclaim_tot, NULL AS verzendclaim_aan,
                    NULL AS opening, NULL AS opening_bron FROM mails`
          : table === 'taken'
            ? 'SELECT *, NULL AS kwestie, NULL AS vraag FROM taken'
            : `SELECT * FROM ${table}`,
      ),
    );
    const legacy = new Hono();
    const now = new Date(T);
    legacy.get('/', async (c) => {
      await setSession(
        c,
        { secret: AUTH_SECRET, secure: true },
        { persoon: 7, subject: 'sub-7' },
        now,
      );
      return c.text('ok');
    });
    const cookie = cookiesOf(await legacy.request('/'))['__Host-samen'];
    assert.ok(cookie);
    old.close();

    const db = open(path);
    try {
      assert.deepEqual(
        tables.map((table) => all(db, `SELECT * FROM ${table}`)),
        before,
      );
      const current = get(db, 'SELECT * FROM personen');
      assert.deepEqual(
        { ...current },
        {
          ...person,
          profieltaal: null,
          profieltaal_subject: null,
          profieltaal_gezien_op: null,
          profielnaam: null,
          profielfoto: null,
          profiel_subject: null,
          profiel_issuer: null,
          profiel_gezien_op: null,
        },
      );
      assert.equal(profieltaal(current), 'nl');
      const app = createApp({
        db,
        version: 'test',
        authSecret: AUTH_SECRET,
        secureCookies: true,
        now: () => now,
      });
      const res = await app.request('/v1/projecten', {
        headers: { cookie: `__Host-samen=${cookie}` },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(
        ((await res.json()) as { slug: string }[]).map((p) => p.slug),
        ['proef'],
      );
      assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('023-mediabijlagen behoudt de bytes, naam en id van bestaande PDF’s', () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-media-'));
  try {
    const path = join(dir, 'samen.db');
    const old = databaseAt(path, 22);
    old.exec(`
      INSERT INTO projecten (id, slug, naam, aangemaakt, gewijzigd)
        VALUES (1, 'proef', 'Proef', '${T}', '${T}');
      INSERT INTO paginas (id, project_id, titel, aangemaakt, gewijzigd)
        VALUES ('aaaaaaa', 1, 'Bestaande pagina', '${T}', '${T}');
      INSERT INTO pagina_bijlagen (id, pagina_id, naam, pdf)
        VALUES (9, 'aaaaaaa', 'Proef.pdf', X'255044462d312e370a80ff');
    `);
    old.close();
    const db = open(path);
    try {
      assert.deepEqual(
        { ...get(db, 'SELECT id, pagina_id, naam, type, hex(pdf) AS hex FROM pagina_bijlagen') },
        {
          id: 9,
          pagina_id: 'aaaaaaa',
          naam: 'Proef.pdf',
          type: 'application/pdf',
          hex: '255044462D312E370A80FF',
        },
      );
      db.exec("DELETE FROM paginas WHERE id = 'aaaaaaa'");
      assert.equal(get(db, 'SELECT id FROM pagina_bijlagen'), undefined);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('034-werkversies preserves personal drafts, revisions and attachments from 033', () => {
  const dir = mkdtempSync(join(tmpdir(), 'samen-werk-'));
  try {
    const path = join(dir, 'samen.db');
    const old = databaseAt(path, 33);
    old.exec(`
      INSERT INTO projecten (id, slug, naam, aangemaakt, gewijzigd) VALUES (1,'proef','Proef','${T}','${T}');
      INSERT INTO personen (id, naam, email, aangemaakt, gewijzigd) VALUES (1,'Schrijver','proef@example.org','${T}','${T}');
      INSERT INTO paginas (id,project_id,titel,tekst,aangemaakt,gewijzigd) VALUES ('aaaaaaa',1,'Bron','Gedeeld','${T}','${T}');
      INSERT INTO persoonlijke_concepten (id,persoon_id,project_id,soort,titel,tekst,revisie) VALUES ('bbbbbbb',1,1,'idee','Klad','  Tekst  ',2);
      INSERT INTO persoonlijke_versies (concept_id,revisie,titel,tekst,soort) VALUES ('bbbbbbb',1,'Eerst','Oud','idee');
      INSERT INTO persoonlijke_bijlagen (id,pagina_id,naam,pdf,type) VALUES (9,'bbbbbbb','proef.png',X'89504E47','image/png');
    `);
    old.close();
    const db = open(path);
    try {
      assert.deepEqual(
        { ...get(db, 'SELECT persoon_id, titel, tekst, revisie FROM persoonlijke_concepten') },
        { persoon_id: 1, titel: 'Klad', tekst: '  Tekst  ', revisie: 2 },
      );
      assert.equal(get(db, 'SELECT tekst FROM persoonlijke_versies')?.tekst, 'Oud');
      assert.equal(
        get(db, 'SELECT hex(pdf) AS bytes FROM persoonlijke_bijlagen')?.bytes,
        '89504E47',
      );
      assert.equal(get(db, 'SELECT tekst FROM paginas')?.tekst, 'Gedeeld');
      assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
      assert.deepEqual(all(db, 'SELECT * FROM werkversies'), []);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
