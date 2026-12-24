// What a person does with the links in a mail (architectuur § Mail): pause reminders for a
// while, or stop all mail. Neither is a disappearing trick: unsubscribing, and pausing past a
// deadline, escalates to Jaap (escalations.ts). The person can turn mail back on in Camp.

import { z } from 'zod';
import { get, run, type Row } from '../opslag/db.ts';
import { reportPause, reportUnsubscribe } from './escalations.ts';
import { logEvent, type Ctx } from '../domein/events.ts';
import { discardNews, MAILNIVEAUS } from '../domein/people.ts';

export const ZelfMailBody = z
  .object({
    niveau: z.enum(MAILNIVEAUS),
    hervatten: z.boolean().optional(),
    pauze_stoppen: z.boolean().optional(),
  })
  .strict();

export const selfMailView = (person: Row) => ({
  niveau: person.mailniveau,
  afgemeld: person.afgemeld_op !== null,
  herinneringen_uit: person.digest === 0,
  snooze_tot: person.snooze_tot,
});

/** How long a pause can be, in days; the page offers these. */
export const PAUZES = [7, 14] as const;

/** Stop all mail to this person. Twice is once: the second time changes nothing. */
export function unsubscribe(ctx: Ctx, persoon: number): 'afgemeld' | 'al_afgemeld' {
  const row = get(ctx.db, 'SELECT afgemeld_op FROM personen WHERE id = ?', persoon);
  if (!row) throw new Error(`onbekende persoon ${persoon}`);
  if (row.afgemeld_op) return 'al_afgemeld';
  run(
    ctx.db,
    'UPDATE personen SET afgemeld_op = ?, gewijzigd = ? WHERE id = ?',
    ctx.now,
    ctx.now,
    persoon,
  );
  discardNews(ctx.db, persoon);
  logEvent(ctx, 'persoon.afgemeld', { persoon_id: persoon });
  reportUnsubscribe(ctx, persoon, true);
  return 'afgemeld';
}

/**
 * No reminders up to and including `tot` (a local date; `vandaag` is today's). The mail at a
 * new task still goes. Returns the day the pause runs to.
 *
 * Twice is once: a pause that does not reach past the running one changes nothing. A pause
 * that reaches a deadline of an open task tells Jaap, but only for deadlines in the new
 * stretch: what the running pause already covered, it already told.
 */
export function pause(ctx: Ctx, persoon: number, tot: string, vandaag: string): string {
  const row = get(ctx.db, 'SELECT snooze_tot FROM personen WHERE id = ?', persoon);
  if (!row) throw new Error(`onbekende persoon ${persoon}`);
  const lopend =
    row.snooze_tot && String(row.snooze_tot) >= vandaag ? String(row.snooze_tot) : null;
  if (lopend && lopend >= tot) return lopend;
  run(
    ctx.db,
    'UPDATE personen SET snooze_tot = ?, gewijzigd = ? WHERE id = ?',
    tot,
    ctx.now,
    persoon,
  );
  logEvent(ctx, 'persoon.gepauzeerd', { persoon_id: persoon }, { tot });
  reportPause(ctx, persoon, tot, lopend);
  return tot;
}
