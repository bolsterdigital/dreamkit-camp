// The role of whoever asks, per project: read from the database at the moment of asking.

import { all, get, type Db } from '../opslag/db.ts';
import type { Principal } from './principal.ts';

export type Rol = 'deelnemer' | 'beheerder' | 'projecttoken';

/** Project id → this principal's role there, as it is at the moment of asking. */
export type Scope = Map<number, Rol>;

export function scopeOf(db: Db, p: Principal): Scope {
  if (
    p.soort === 'persoon' &&
    get(db, 'SELECT 1 FROM personen WHERE id = ? AND eigenaar = 1', p.persoon)
  )
    return new Map(
      all(db, 'SELECT id FROM projecten').map((r) => [Number(r.id), 'beheerder' as const]),
    );
  if (p.soort === 'persoon')
    return new Map(
      all(db, 'SELECT project_id, rol FROM lidmaatschappen WHERE persoon_id = ?', p.persoon).map(
        (r) => [Number(r.project_id), r.rol as Rol],
      ),
    );
  if (p.soort === 'projecttoken') {
    const own = get(db, 'SELECT id FROM projecten WHERE slug = ?', p.project);
    return new Map(own ? [[Number(own.id), 'projecttoken' as const]] : []);
  }
  return new Map();
}
