import { get, type Db, type Row } from '../opslag/db.ts';
import { isKwestieGebeurtenis } from '../domein/kwestie.ts';
import type { Rol } from './access.ts';

/**
 * A task's log as this role may read it. A task can have hung under a page that a
 * deelnemer does not see (a concept, before the task was moved out of it): the log then
 * names that page, and for a deelnemer that id is blanked, in the column and in what the
 * event says. Lines from before SAM-7 name it under `briefing`, later ones under `pagina`.
 * The rest of the line stays: that the task changed is his to know.
 *
 * The kwestie-sleutel (SAM-52) is the owner token's: its events leave this layer for no
 * role, also not for the eigenaar in the app. The field itself only for the eigenaar's Dash
 * grant, on the task list and detail (SAM-56, `dashKwestie`).
 */
export function logFor(db: Db, rol: Rol, volledig: Row[]): Row[] {
  const log = volledig.filter((e) => !isKwestieGebeurtenis(e.soort));
  if (rol === 'deelnemer') {
    const hiddenPagina = (id: unknown) => {
      if (typeof id !== 'string') return false;
      const row = get(db, 'SELECT status FROM paginas WHERE id = ?', id);
      return !row || row.status === 'concept';
    };
    // A later publication does not publish text discarded during drafting. Both the
    // source and destination count when an edit moves the task in the same event.
    const draftAt = (page: unknown, eventId: number) => {
      if (typeof page !== 'string') return false;
      if (hiddenPagina(page)) return true;
      const state = get(
        db,
        `SELECT CASE WHEN soort IN ('pagina.aangemaakt', 'briefing.aangemaakt')
            THEN json_extract(gegevens, '$.status') ELSE substr(soort, instr(soort, '.') + 1) END AS status
          FROM gebeurtenissen WHERE pagina_id = ? AND id <= ?
            AND soort IN ('pagina.aangemaakt', 'pagina.concept', 'pagina.gepubliceerd', 'pagina.afgerond',
              'briefing.aangemaakt', 'briefing.concept', 'briefing.gepubliceerd', 'briefing.afgerond')
          ORDER BY id DESC LIMIT 1`,
        page,
        eventId,
      );
      return state?.status !== 'gepubliceerd' && state?.status !== 'afgerond';
    };
    return log.map((e) => {
      const gegevens = { ...(e.gegevens as Record<string, unknown>) };
      const pages = [e.pagina_id];
      for (const key of ['pagina', 'briefing']) {
        const value = gegevens[key];
        if (value && typeof value === 'object' && 'van' in value && 'naar' in value) {
          pages.push(value.van, value.naar);
          gegevens[key] = {
            van: hiddenPagina(value.van) ? null : value.van,
            naar: hiddenPagina(value.naar) ? null : value.naar,
          };
        } else {
          pages.push(value);
          if (hiddenPagina(value)) gegevens[key] = null;
        }
      }
      const content = ['titel', 'beschrijving', 'links'];
      if (
        content.some((key) => key in gegevens) &&
        pages.some((page) => draftAt(page, Number(e.id)))
      ) {
        for (const key of content) delete gegevens[key];
      }
      return {
        ...e,
        pagina_id: hiddenPagina(e.pagina_id) ? null : e.pagina_id,
        gegevens,
      };
    });
  }
  return log;
}
