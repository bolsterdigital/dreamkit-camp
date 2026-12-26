import { publiekSql } from './publiek.ts';
// The event log (architectuur § Datamodel, "Gebeurtenis"): every write leaves a row that
// says who did it (eigenaar, agent:<naam>, persoon:<id>), what, when and about
// what. SAM-4 adds one row per mail sent.

import type { Zicht } from './verwijzingen.ts';
import { bewaarInbox } from '../meldingen/inbox.ts';
import { all, run, tx, type Db, type Params, type Row } from '../opslag/db.ts';

/** What every write needs: the database, the moment and who is acting. */
export type Ctx = {
  db: Db;
  now: string;
  actor: string;
  persoon?: number;
  gerichtDelen?: boolean;
  oorsprong?: string;
  timeZone?: string;
  /** What the writer may read: a reference hidden from them is put back on saving (SAM-124). */
  zicht?: Zicht;
};

export const localToday = (ctx: Ctx) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: ctx.timeZone ?? 'Europe/Amsterdam' }).format(
    new Date(ctx.now),
  );

export type Refs = {
  project_id?: number | null;
  pagina_id?: string | null;
  taak_id?: string | null;
  persoon_id?: number | null;
};

export function logEvent(ctx: Ctx, soort: string, refs: Refs, gegevens: object = {}): number {
  return tx(ctx.db, () => {
    const id = Number(
      run(
        ctx.db,
        `INSERT INTO gebeurtenissen (tijd, actor, soort, project_id, pagina_id, taak_id, persoon_id, gegevens, oorsprong)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ctx.now,
        ctx.actor,
        soort,
        refs.project_id ?? null,
        refs.pagina_id ?? null,
        refs.taak_id ?? null,
        refs.persoon_id ?? null,
        JSON.stringify(gegevens),
        ctx.oorsprong ?? null,
      ).lastInsertRowid,
    );
    if (refs.project_id && (refs.taak_id || refs.pagina_id)) bewaarInbox(ctx.db, id);
    return id;
  });
}

/** The eigenaar replaced a text that was withheld from them, in these fields (SAM-139). */
export function logVervangen(ctx: Ctx, refs: Refs, velden: string[]) {
  if (velden.length) logEvent(ctx, 'tekst.achtergehouden_vervangen', refs, { velden });
}

export type EventFilter = {
  project_id?: number;
  pagina_id?: string;
  taak_id?: string;
  persoon_id?: number;
  limit?: number;
  lezer?: number | null;
};

/** Oldest first, so a task's log reads as its history. */
export function listEvents(db: Db, filter: EventFilter): Row[] {
  const where: string[] = [];
  const params: Params = [];
  if (filter.lezer !== undefined) {
    where.push(publiekSql('b', '?'), publiekSql('parent', '?'));
    params.push(filter.lezer, filter.lezer);
    where.push(
      `NOT EXISTS (SELECT 1 FROM paginas bp WHERE bp.id IN (json_extract(g.gegevens, '$.pagina'), json_extract(g.gegevens, '$.pagina.van'), json_extract(g.gegevens, '$.pagina.naar'), json_extract(g.gegevens, '$.briefing'), json_extract(g.gegevens, '$.briefing.van'), json_extract(g.gegevens, '$.briefing.naar')) AND NOT ${publiekSql('bp', '?')})`,
    );
    params.push(filter.lezer);
    where.push(
      `NOT EXISTS (SELECT 1 FROM json_each(g.gegevens, '$.taken') j JOIN taken t2 ON t2.id = j.value JOIN paginas bp ON bp.id = t2.pagina_id WHERE NOT ${publiekSql('bp', '?')})`,
    );
    params.push(filter.lezer);
    where.push(
      `NOT EXISTS (SELECT 1 FROM mail_taken mt JOIN taken t2 ON t2.id = mt.taak_id JOIN paginas bp ON bp.id = t2.pagina_id WHERE mt.mail_id = json_extract(g.gegevens, '$.mail') AND NOT ${publiekSql('bp', '?')})`,
    );
    params.push(filter.lezer);
    where.push(
      `NOT EXISTS (SELECT 1 FROM mail_gebeurtenissen mg JOIN gebeurtenissen e ON e.id = mg.gebeurtenis_id LEFT JOIN paginas bp ON bp.id = e.pagina_id LEFT JOIN taken t2 ON t2.id = e.taak_id LEFT JOIN paginas tp ON tp.id = t2.pagina_id WHERE mg.mail_id = json_extract(g.gegevens, '$.mail') AND (NOT ${publiekSql('bp', '?')} OR NOT ${publiekSql('tp', '?')}))`,
    );
    params.push(filter.lezer, filter.lezer);
  }
  for (const key of ['project_id', 'pagina_id', 'taak_id', 'persoon_id'] as const) {
    const value = filter[key];
    if (value === undefined) continue;
    where.push(`g.${key} = ?`);
    params.push(value);
  }
  const rows = all(
    db,
    `SELECT * FROM (
       SELECT g.id, g.tijd, g.actor, g.soort, p.slug AS project, g.pagina_id, g.taak_id,
              g.persoon_id, g.gegevens, g.oorsprong
       FROM gebeurtenissen g LEFT JOIN projecten p ON p.id = g.project_id
       LEFT JOIN paginas b ON b.id = g.pagina_id LEFT JOIN taken t ON t.id = g.taak_id LEFT JOIN paginas parent ON parent.id = t.pagina_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY g.id DESC LIMIT ?
     ) ORDER BY id`,
    ...params,
    filter.limit ?? 200,
  );
  return rows.map((r) => ({ ...r, gegevens: JSON.parse(String(r.gegevens)) }));
}
