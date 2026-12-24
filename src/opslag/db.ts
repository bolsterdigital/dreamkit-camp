// The database: one SQLite file in WAL mode, opened with node:sqlite (built into Node, so
// no native dependency to build). The schema lives in migrations/NNN-*.sql; open() applies
// whatever this file has not seen yet, in order, and records the number in PRAGMA
// user_version. A migration is never edited after it shipped: add the next one.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations');

export type Db = DatabaseSync;
export type Row = Record<string, unknown>;
export type Params = SQLInputValue[];

/** Open (and create) the database at `path`; ':memory:' for tests. */
export function open(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const current = Number(get(db, 'PRAGMA user_version')?.user_version ?? 0);
  const files = readdirSync(MIGRATIONS)
    .filter((f) => /^\d{3}-.*\.sql$/.test(f))
    .sort();
  for (const file of files) {
    const version = Number(file.slice(0, 3));
    if (version <= current) continue;
    tx(db, () => {
      db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
      // PRAGMA takes no bound parameters; the version is a number from a file name.
      db.exec(`PRAGMA user_version = ${version}`);
    });
  }
}

export function all(db: Db, sql: string, ...params: Params): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

export function get(db: Db, sql: string, ...params: Params): Row | undefined {
  return db.prepare(sql).get(...params) as Row | undefined;
}

export function run(db: Db, sql: string, ...params: Params) {
  return db.prepare(sql).run(...params);
}

/**
 * Run `fn` in one transaction. BEGIN IMMEDIATE takes the write lock up front. Not
 * reentrant: a nested call joins the outer transaction instead of opening its own.
 */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** A random 7-hex id that `table` does not use yet (taken, paginas). */
export function newId(db: Db, table: 'taken' | 'paginas'): string {
  for (;;) {
    const id = randomBytes(4).toString('hex').slice(0, 7);
    if (!get(db, `SELECT 1 FROM ${table} WHERE id = ?`, id)) return id;
  }
}
