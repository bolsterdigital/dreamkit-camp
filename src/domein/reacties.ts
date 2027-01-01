import { all, get, run, type Db } from '../opslag/db.ts';
import { REACTIE_MAX, REACTIE_TE_LANG } from '../api/bodies.ts';
import { conflict, forbidden, invalid, notFound } from '../errors.ts';
import { logEvent, logVervangen, type Ctx } from './events.ts';
import { metReactieAfbeeldingen } from '../opslag/afbeeldingen.ts';
import { herstelVerwijzingen } from './verwijzingen.ts';
import { checkMentions, saveMentions } from './reactievermeldingen.ts';
import { beurtVan, metBeurt } from './aan-zet.ts';

export type Doel = 'taken' | 'paginas';
const kolom = { taken: 'taak_id', paginas: 'pagina_id' } as const;
export const BEWERKTERMIJN = 15 * 60_000;

export function gesprek(db: Db, doel: Doel, id: string) {
  const reacties = all(
    db,
    `SELECT id, auteur, tekst, aangemaakt, bewerkt, ingetrokken, verlegt_beurt FROM reacties
    WHERE ${kolom[doel]} = ? ORDER BY id`,
    id,
  ).map(({ verlegt_beurt, ...reactie }) =>
    // Only a task has a turn (SAM-141).
    doel === 'taken' ? { ...reactie, beurt: beurtVan(verlegt_beurt) } : reactie,
  );
  return metReactieAfbeeldingen(db, doel, id, reacties);
}

/**
 * A comment as it is stored holds at most REACTIE_MAX characters (SAM-155), so this comes after
 * `herstelVerwijzingen`. One left as it was (`oud`) passes: it can be from before this rule.
 */
export function begrensReactie(tekst: string, oud: string) {
  if (tekst !== oud && tekst.length > REACTIE_MAX)
    throw invalid(`tekst: ${REACTIE_TE_LANG}`, 'tekst');
  return tekst;
}

function paginaVoorReactie(db: Db, id: string) {
  const b = get(db, 'SELECT project_id, status FROM paginas WHERE id = ?', id);
  if (!b) throw notFound(`onbekende pagina ${id}`);
  if (b.status === 'concept') throw forbidden('op een concept kun je niet reageren');
  return b;
}

/**
 * Place a reaction under a page. `vermeldingen` are the people it mentions (SAM-66,
 * reactievermeldingen.ts): each must see the page, or nothing is written (422). They are stored
 * before the event, so its meldingen reach them.
 */
export function plaatsPaginaReactie(
  ctx: Ctx,
  id: string,
  tekst: string,
  vermeldingen?: readonly number[],
) {
  const b = paginaVoorReactie(ctx.db, id);
  const mentioned = checkMentions(ctx.db, 'paginas', id, vermeldingen);
  const row = run(
    ctx.db,
    'INSERT INTO reacties(pagina_id,auteur,tekst,aangemaakt,oorsprong) VALUES (?,?,?,?,?)',
    id,
    ctx.actor,
    tekst,
    ctx.now,
    ctx.oorsprong ?? null,
  );
  const reactie = Number(row.lastInsertRowid);
  saveMentions(ctx.db, reactie, mentioned);
  logEvent(ctx, 'pagina.reactie', { project_id: Number(b.project_id), pagina_id: id }, { reactie });
  return reactie;
}

export function veranderReactie(
  ctx: Ctx,
  doel: Doel,
  id: string,
  reactie: string,
  tekst: string | null,
) {
  const page = doel === 'paginas';
  const target = page
    ? paginaVoorReactie(ctx.db, id)
    : get(ctx.db, 'SELECT project_id, pagina_id FROM taken WHERE id = ?', id);
  if (!target) throw notFound(`onbekende taak ${id}`);
  const row = get(
    ctx.db,
    `SELECT * FROM reacties WHERE ${kolom[doel]} = ? AND id = ?`,
    id,
    reactie,
  );
  if (!row) throw notFound('onbekende reactie');
  if (
    row.auteur !== ctx.actor ||
    (ctx.actor.startsWith('agent:') && row.oorsprong !== ctx.oorsprong)
  )
    throw forbidden('alleen de schrijver kan deze reactie wijzigen');
  if (row.ingetrokken || Date.parse(ctx.now) - Date.parse(String(row.aangemaakt)) >= BEWERKTERMIJN)
    throw conflict('deze reactie kun je niet meer wijzigen');
  run(
    ctx.db,
    'INSERT INTO reactie_versies(reactie_id, tekst, vervangen) VALUES (?,?,?)',
    reactie,
    String(row.tekst),
    ctx.now,
  );
  const actie = tekst === null ? 'ingetrokken' : 'bewerkt';
  const vervangen: string[] = [];
  const oud = String(row.tekst);
  const nieuw = herstelVerwijzingen(tekst, oud, ctx.zicht, () => vervangen.push('reactie')) ?? '';
  begrensReactie(nieuw, oud);
  const bewaar = () =>
    run(
      ctx.db,
      `UPDATE reacties SET tekst = ?, ${actie} = ? WHERE id = ?`,
      nieuw,
      ctx.now,
      reactie,
    );
  if (page) bewaar();
  else metBeurt(ctx, id, bewaar);
  const refs = {
    project_id: Number(target.project_id),
    pagina_id: page ? id : (target.pagina_id as string | null),
    taak_id: page ? null : id,
  };
  logVervangen(ctx, refs, vervangen);
  logEvent(ctx, `${page ? 'pagina' : 'taak'}.reactie_${actie}`, refs, {
    reactie: Number(reactie),
  });
}
