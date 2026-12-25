import { publiekSql, zietTaakPubliek } from '../domein/publiek.ts';
// Escalation (architectuur § Escalatie): when the service stops chasing someone, Jaap gets one
// task in Taken. Here it is an event of soort `escalatie`; Taken is only reachable on the
// tailnet, so a timer there pulls GET /v1/escalaties?na=<laatste id> with the owner token and
// makes the task (pull, no tailnet on the Coolify box). The cursor is the event id: what the
// timer saw is what it already handled.
//
// Four reasons: a reminder series ran out (reeks_op), someone unsubscribed (afgemeld),
// someone paused reminders past a deadline (pauze_voorbij_deadline), or a mail did not get
// out after hours of trying (mail_mislukt, SAM-5). The event carries no
// taak_id column, so it never shows in a task's log for the participant; the task ids are in
// its data.

import { all, get, run, tx, type Db } from '../opslag/db.ts';
import { logEvent, type Ctx } from '../domein/events.ts';

export const REDENEN = [
  'reeks_op',
  'afgemeld',
  'pauze_voorbij_deadline',
  'mail_mislukt',
  'vraag_aan_eigenaar',
] as const;
export type Reden = (typeof REDENEN)[number];

export function escalate(
  ctx: Ctx,
  reden: Reden,
  refs: { persoon_id: number; project_id?: number | null },
  gegevens: {
    taken: string[];
    tot?: string;
    mail?: number;
    soort?: string;
    fout?: string;
    onzeker?: boolean;
  },
): void {
  logEvent(ctx, 'escalatie', refs, { reden, ...gegevens });
}

/** Collect preference changes and assignments until the next poll. Exported event ids
 * stay immutable so a Taken retry can resume at any individual record. */
export function bundleMailEscalation(
  ctx: Ctx,
  persoon: number,
  reden: 'afgemeld' | 'pauze_voorbij_deadline',
  taken: string[],
  opties: { tot?: string; zelfAfgemeld?: boolean } = {},
) {
  const prior = get(
    ctx.db,
    'SELECT taken FROM mailescalaties WHERE persoon_id = ? AND reden = ?',
    persoon,
    reden,
  );
  const ids = new Set<string>(prior ? JSON.parse(String(prior.taken)) : []);
  for (const id of taken) ids.add(id);
  run(
    ctx.db,
    `INSERT INTO mailescalaties (persoon_id, reden, tijd, actor, taken, tot, zelf_afgemeld)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (persoon_id, reden) DO UPDATE SET
      taken = excluded.taken, tot = excluded.tot,
      zelf_afgemeld = max(mailescalaties.zelf_afgemeld, excluded.zelf_afgemeld)`,
    persoon,
    reden,
    ctx.now,
    ctx.actor,
    JSON.stringify([...ids]),
    opties.tot ?? null,
    Number(opties.zelfAfgemeld ?? false),
  );
}

const openTasks = (ctx: Ctx, persoon: number) =>
  all(
    ctx.db,
    `SELECT id, deadline FROM taken WHERE toegewezen_aan = ? AND status = 'open' AND vraag_aan_eigenaar = 0
     ORDER BY deadline IS NULL, deadline, id`,
    persoon,
  );

export function reportUnsubscribe(ctx: Ctx, persoon: number, zelfAfgemeld: boolean) {
  const ids = openTasks(ctx, persoon).map((t) => String(t.id));
  if (ids.length || zelfAfgemeld)
    bundleMailEscalation(ctx, persoon, 'afgemeld', ids, { zelfAfgemeld });
}

export function reportPause(ctx: Ctx, persoon: number, tot: string, lopend: string | null) {
  const late = openTasks(ctx, persoon).filter(
    (t) =>
      t.deadline !== null &&
      String(t.deadline) <= tot &&
      (lopend === null || String(t.deadline) > lopend),
  );
  if (late.length)
    bundleMailEscalation(
      ctx,
      persoon,
      'pauze_voorbij_deadline',
      late.map((t) => String(t.id)),
      { tot },
    );
}

/** Whether the series that started at `since` already escalated this task. */
export function seriesEscalated(db: Db, taak: string, since: string): boolean {
  return !!get(
    db,
    `SELECT 1 FROM gebeurtenissen WHERE soort = 'escalatie' AND tijd >= ?
       AND json_extract(gegevens, '$.reden') = 'reeks_op'
       AND EXISTS (SELECT 1 FROM json_each(gegevens, '$.taken') WHERE value = ?)`,
    since,
    taak,
  );
}

/** The escalations after event `na`, oldest first, each ready to become one task in Taken. */
export function listEscalations(
  db: Db,
  opts: { na?: number; limit?: number; publicUrl: string; lezer?: number | null },
) {
  tx(db, () => {
    for (const r of all(db, 'SELECT * FROM mailescalaties ORDER BY rowid')) {
      const persoon = Number(r.persoon_id);
      const ctx = { db, now: String(r.tijd), actor: String(r.actor) };
      const open = new Set(openTasks(ctx, persoon).map((task) => String(task.id)));
      const bundled = JSON.parse(String(r.taken)) as string[];
      const taken = bundled.filter((id) => open.has(id));
      if (!taken.length && !r.zelf_afgemeld) continue;
      escalate(
        ctx,
        r.reden as Reden,
        { persoon_id: persoon },
        { taken, ...(r.tot != null && { tot: String(r.tot) }) },
      );
    }
    run(db, 'DELETE FROM mailescalaties');
  });
  const rows = all(
    db,
    `SELECT g.id, g.tijd, g.gegevens, g.persoon_id, pe.naam AS persoon_naam, p.slug AS project
     FROM gebeurtenissen g LEFT JOIN personen pe ON pe.id = g.persoon_id
     LEFT JOIN projecten p ON p.id = g.project_id
     WHERE g.soort = 'escalatie' AND g.id > ?
     ${
       opts.lezer !== undefined
         ? `AND (NOT EXISTS (SELECT 1 FROM json_each(g.gegevens, '$.taken')) OR EXISTS (SELECT 1 FROM json_each(g.gegevens, '$.taken') j JOIN taken t ON t.id = j.value LEFT JOIN paginas b ON b.id = t.pagina_id WHERE ${publiekSql('b', '?')}))
       AND NOT EXISTS (SELECT 1 FROM mail_taken mt JOIN taken t ON t.id=mt.taak_id LEFT JOIN paginas b ON b.id=t.pagina_id WHERE mt.mail_id=json_extract(g.gegevens,'$.mail') AND NOT ${publiekSql('b', '?')})
       AND NOT EXISTS (SELECT 1 FROM mail_gebeurtenissen mg JOIN gebeurtenissen e ON e.id=mg.gebeurtenis_id LEFT JOIN paginas b ON b.id=e.pagina_id LEFT JOIN taken t ON t.id=e.taak_id LEFT JOIN paginas parent ON parent.id=t.pagina_id WHERE mg.mail_id=json_extract(g.gegevens,'$.mail') AND (NOT ${publiekSql('b', '?')} OR NOT ${publiekSql('parent', '?')}))`
         : ''
     }
     ORDER BY g.id LIMIT ?`,
    opts.na ?? 0,
    ...(opts.lezer !== undefined ? [opts.lezer, opts.lezer, opts.lezer, opts.lezer] : []),
    opts.limit ?? 100,
  );
  return rows.map((r) => {
    const g = JSON.parse(String(r.gegevens)) as {
      reden: Reden;
      taken: string[];
      tot?: string;
      mail?: number;
      soort?: string;
      fout?: string;
      onzeker?: boolean;
    };
    const taken = g.taken
      .filter((id) => opts.lezer === undefined || zietTaakPubliek(db, id, opts.lezer))
      .map((id) => {
        const t = get(db, 'SELECT id, titel, deadline, status FROM taken WHERE id = ?', id);
        return {
          id,
          ref: `samen:task:${id}`,
          titel: t?.titel ?? null,
          deadline: t?.deadline ?? null,
          status: t?.status ?? null,
          url: `${opts.publicUrl}/t/${id}`,
        };
      });
    const naam = String(r.persoon_naam ?? `persoon ${r.persoon_id}`);
    const n = taken.length;
    const titel =
      g.reden === 'vraag_aan_eigenaar'
        ? `Camp: vraag in ${r.project}: ${taken[0]?.titel ?? g.taken[0]}`
        : g.reden === 'reeks_op'
          ? `Camp: ${naam} heeft "${taken[0]?.titel ?? g.taken[0]}" na drie herinneringen nog niet gedaan`
          : g.reden === 'afgemeld'
            ? `Camp: ${naam} wil geen mail meer${n ? ` en heeft nog ${n} open ${n === 1 ? 'taak' : 'taken'}` : ''}`
            : g.reden === 'mail_mislukt'
              ? g.onzeker
                ? `Camp: verzending van het bericht aan ${naam} niet bevestigd`
                : `Camp: ${g.soort === 'herinnering' ? 'het bericht' : g.soort === 'direct' ? 'de mail over een taak met haast' : 'de mail bij toewijzen'} aan ${naam} kwam niet aan${n ? ` (${n} ${n === 1 ? 'taak' : 'taken'})` : ''}`
              : `Camp: ${naam} pauzeerde herinneringen tot ${g.tot}, voorbij de deadline van ${n} ${n === 1 ? 'taak' : 'taken'}`;
    return {
      id: Number(r.id),
      ref: `samen:escalatie:${r.id}`,
      tijd: r.tijd,
      reden: g.reden,
      titel,
      url: taken.length === 1 ? taken[0]!.url : `${opts.publicUrl}/`,
      persoon: { id: r.persoon_id, naam: r.persoon_naam ?? null },
      project: r.project ?? null,
      ...(g.tot && { tot: g.tot }),
      ...(g.mail && { mail: g.mail, soort: g.soort, fout: g.fout }),
      taken,
    };
  });
}
