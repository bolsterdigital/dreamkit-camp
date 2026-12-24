// The nightly backup (architectuur § Datamodel, SAM-5): a consistent snapshot of the whole
// database with VACUUM INTO, checked with PRAGMA integrity_check before it leaves. The
// Coolify box does not back up app volumes, so the copy outside the box is pulled: a timer
// on another host asks GET /v1/backup with its dedicated backup token and keeps it with
// the other backups. The full copy includes private work.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from './db.ts';

/** A snapshot of `db` as the bytes of a SQLite file. */
export async function snapshot(db: Db): Promise<Uint8Array<ArrayBuffer>> {
  const dir = await mkdtemp(join(tmpdir(), 'samen-backup-'));
  const file = join(dir, 'samen.db');
  try {
    db.prepare('VACUUM INTO ?').run(file);
    const copy = new DatabaseSync(file, { readOnly: true });
    try {
      const check = copy.prepare('PRAGMA integrity_check').get();
      if (check?.integrity_check !== 'ok') throw new Error('backup: integrity_check faalde');
    } finally {
      copy.close();
    }
    return new Uint8Array(await readFile(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
