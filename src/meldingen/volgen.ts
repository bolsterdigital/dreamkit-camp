// Volgen (SAM-60): a person's own choice whether they follow a task, so one mention or one
// reaction does not fill the inbox for good. Who follows is weighed in meldingen.ts (taskFollowReasons):
// the choice wins over a reason from a reaction (commented, mentioned) and can add a project
// member who sees the task. The assignee and the maker always follow: `uit` is refused them
// (409), `aan` changes nothing for them.
//
// `uit` holds until a later reaction gives a new reason: the person comments again, or someone
// mentions them again. That is why the row remembers the last reaction on the task when it was
// set (tot_reactie, migration 027).
//
// What a person reads of this is their own state only: nobody sees another's choice, and the
// choice leaves no event in the log. Who may call it is the access layer's (access.ts:
// deelnemer and beheerder, never a project token) and the owner token's for the owner (v1.ts).

import { get, run, type Db } from '../opslag/db.ts';
import { conflict } from '../errors.ts';
import { ownerId, taskFollowReasons, type VolgReden } from './meldingen.ts';

export type VolgStand = {
  /** Whether new reactions on this task reach this person's inbox. */
  volgt: boolean;
  /** Why, or null if not. */
  reden: VolgReden | null;
  /** Assignee or maker: they always follow, and have no choice to make. */
  vast: boolean;
};

/** Whether this person follows this task now, and why. Visibility is the caller's. */
export function volgStand(db: Db, taak: string, persoon: number): VolgStand {
  const reden = taskFollowReasons(db, taak, ownerId(db)).get(persoon) ?? null;
  return { volgt: reden !== null, reden, vast: reden === 'toegewezen' || reden === 'maker' };
}

/**
 * Set this person's choice for this task; idempotent. Called in the write transaction, after
 * the caller has checked that the person sees the task.
 */
export function zetVolgen(
  db: Db,
  now: string,
  taak: string,
  persoon: number,
  volgen: boolean,
): VolgStand {
  const stand = volgStand(db, taak, persoon);
  if (stand.vast) {
    if (!volgen)
      throw conflict('wie de taak heeft of maakte, volgt hem altijd: niet meer volgen kan niet');
    return stand;
  }
  const laatste = get(db, 'SELECT max(id) AS id FROM reacties WHERE taak_id = ?', taak)?.id;
  const tot = laatste == null ? null : Number(laatste);
  run(
    db,
    `INSERT INTO taakvolgen (taak_id, persoon_id, volgt, tot_reactie, gezet_op)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (taak_id, persoon_id) DO UPDATE SET
       volgt = excluded.volgt, tot_reactie = excluded.tot_reactie, gezet_op = excluded.gezet_op`,
    taak,
    persoon,
    volgen ? 1 : 0,
    tot,
    now,
  );
  return volgStand(db, taak, persoon);
}
