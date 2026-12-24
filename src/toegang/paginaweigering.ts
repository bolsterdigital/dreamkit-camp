// Who may write which page (besluit Jaap 2026-12-04, SAM-7 deel C; verzoeken SAM-96). One rule
// for the access layer and the web pages, which ask it to know whether to offer "Bewerken".
// Moved out of access.ts (SAM-96) so that file only shrinks (scripts/gates).

import type { PaginaSoort, PaginaStatus } from '../domein/paginas.ts';
import type { Rol } from './access.ts';

/** The kinds of page a deelnemer writes himself (besluit Jaap 2026-12-04; verzoek 2026-12-17). */
export const DEELNEMER_SOORTEN: readonly PaginaSoort[] = ['notitie', 'idee', 'verzoek'];

export const ALLEEN_BEHEERDER = 'dat mag alleen een beheerder van dit project';

/**
 * Why this role may not write this page, or null. `oud` is the page as it is (null for a new
 * one), `nieuw` what the write sets. A deelnemer writes only a kind of DEELNEMER_SOORTEN, a
 * page he made himself, and no concept (he would not see it). A change of kind weighs the old
 * kind and the new: a deelnemer makes no plan of a notitie, and no notitie of a plan.
 */
export function paginaWeigering(
  rol: Rol,
  actor: string,
  oud: { soort?: unknown; auteur?: unknown } | null,
  nieuw: { soort?: PaginaSoort; status?: PaginaStatus },
): string | null {
  if (rol !== 'deelnemer') return null;
  const mag = (soort: unknown) => DEELNEMER_SOORTEN.includes(soort as PaginaSoort);
  if (oud && !mag(oud.soort)) return ALLEEN_BEHEERDER;
  if (oud && oud.auteur !== actor)
    return 'alleen wie de pagina schreef of een beheerder kan hem wijzigen';
  const soort = nieuw.soort ?? (oud ? undefined : 'briefing');
  if (soort !== undefined && !mag(soort))
    return oud ? `van een ${oud.soort} maakt alleen een beheerder een ${soort}` : ALLEEN_BEHEERDER;
  if (nieuw.status === 'concept')
    return 'een concept is alleen voor beheerders: dat zie je zelf niet';
  return null;
}
