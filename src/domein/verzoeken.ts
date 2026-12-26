// Verzoeken (SAM-96, besluit Jaap 2026-12-17): a page of
// soort `verzoek` is a wish or a question about a site. On top of the page it has the fixed
// questions (`verzoek`, one JSON object), a status of its own next to the page status, a summary
// "Zo begrijp ik het" that the author confirms, and the people who support it.
//
// Who may do what is the access layer's (verzoek-routes.ts); this module checks what follows
// from the data: the required questions per type, the statuses per type, that a confirmation
// names the current summary, and that nobody supports their own request.

import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { conflict, invalid, notFound } from '../errors.ts';
import { logEvent, logVervangen, type Ctx } from './events.ts';
import { plaatsPaginaReactie } from './reacties.ts';
import { herstelVerwijzingen } from './verwijzingen.ts';

/** What a request is about. "Iets werkt niet" is no type: that goes to support. */
export const VERZOEK_TYPES = ['anders', 'nieuw', 'vraag'] as const;
export type VerzoekType = (typeof VERZOEK_TYPES)[number];

export const HOE_VAAK = ['dagelijks', 'wekelijks', 'af_en_toe'] as const;

export const VERZOEK_STATUSSEN = [
  'ingediend',
  'vragen_open',
  'in_behandeling',
  'live',
  'niet_nu',
  'beantwoord',
] as const;
export type VerzoekStatus = (typeof VERZOEK_STATUSSEN)[number];

/** The statuses a type knows; a question is answered, not built. */
const STATUSSEN_PER_TYPE: Record<VerzoekType, readonly VerzoekStatus[]> = {
  anders: ['ingediend', 'vragen_open', 'in_behandeling', 'live', 'niet_nu'],
  nieuw: ['ingediend', 'vragen_open', 'in_behandeling', 'live', 'niet_nu'],
  vraag: ['ingediend', 'vragen_open', 'beantwoord'],
};

/** The fixed questions, as stored. Only `type` is always there. */
export type VerzoekVelden = {
  type: VerzoekType;
  doel?: string;
  nu?: string;
  plek?: string;
  hoe_vaak?: { frequentie?: (typeof HOE_VAAK)[number]; wie?: string };
  voor?: { datum: string; reden: string };
};

const leeg = (s: string | undefined) => !s?.trim();

export function magScreenshotToevoegen(pagina: Row, actor: string, eigenaar: boolean) {
  return pagina.soort !== 'verzoek' || eigenaar || pagina.auteur === actor;
}

/**
 * Refuse a set of questions that misses what its type needs. `klaar_als` is the
 * page's own field and never required.
 */
export function controleerVerzoek(v: VerzoekVelden) {
  if (v.type !== 'vraag') {
    if (leeg(v.doel)) throw invalid('verzoek.doel: vertel wat je probeert te doen', 'verzoek.doel');
    if (leeg(v.nu))
      throw invalid(
        'verzoek.nu: vertel waar je nu tegenaan loopt en hoe je het nu oplost',
        'verzoek.nu',
      );
  }
  if (v.type === 'anders' && leeg(v.plek))
    throw invalid(
      'verzoek.plek: geef de link naar de plek in de site die anders moet',
      'verzoek.plek',
    );
}

export function controleerVerzoekStatus(type: VerzoekType, status: string) {
  if (!STATUSSEN_PER_TYPE[type].some((toegestaan) => toegestaan === status))
    throw invalid(
      `een ${type === 'vraag' ? 'vraag' : 'verzoek'} kent de status ${status} niet`,
      'status',
    );
}

/** The request fields of a page row, parsed; nothing for a page of another kind. */
export function verzoekVan(row: Row) {
  if (row.soort !== 'verzoek') return {};
  return {
    verzoek: row.verzoek ? (JSON.parse(String(row.verzoek)) as VerzoekVelden) : null,
    verzoek_status: row.verzoek_status ?? null,
    samenvatting: row.samenvatting ?? null,
    samenvatting_op: row.samenvatting ? row.samenvatting_op : null,
    bevestigd_op: row.bevestigd_op ?? null,
  };
}

/** Who supports a request, oldest first: id and naam only, as everything about others. */
export function steunVan(db: Db, pagina: string) {
  return all(
    db,
    `SELECT p.id, p.naam FROM verzoeksteun s JOIN personen p ON p.id = s.persoon_id
     WHERE s.pagina_id = ? ORDER BY s.aangemaakt, p.id`,
    pagina,
  ).map((r) => ({ id: Number(r.id), naam: String(r.naam) }));
}

function verzoekRij(db: Db, id: string): Row {
  const row = get(
    db,
    `SELECT id, project_id, soort, auteur, verzoek, verzoek_status, samenvatting, samenvatting_op,
       bevestigd_op FROM paginas WHERE id = ?`,
    id,
  );
  if (!row) throw notFound(`onbekende pagina ${id}`);
  if (row.soort !== 'verzoek') throw invalid('deze pagina is geen verzoek');
  return row;
}

const typeVan = (row: Row): VerzoekType =>
  row.verzoek ? (JSON.parse(String(row.verzoek)) as VerzoekVelden).type : 'nieuw';

export type StatusWissel = { status: VerzoekStatus; reden?: string };

/**
 * Set the status of a request. `niet_nu` needs a reason; `in_behandeling` needs the author's
 * confirmation of the summary. Only the owner can skip that with a reason. A reason is placed as a reaction
 * on the page, so everyone who reads the request sees why.
 */
export function zetVerzoekStatus(
  ctx: Ctx,
  id: string,
  { status, reden }: StatusWissel,
  { eigenaar }: { eigenaar: boolean },
) {
  const row = verzoekRij(ctx.db, id);
  controleerVerzoekStatus(typeVan(row), status);
  if (row.verzoek_status === status) return;
  const metReden = !leeg(reden);
  if (status === 'niet_nu' && !metReden)
    throw invalid('reden: zeg waarom het nu niet gebeurt', 'reden');
  if (status === 'in_behandeling' && !row.bevestigd_op && !(eigenaar && metReden))
    throw conflict(
      eigenaar
        ? 'de indiener heeft de samenvatting nog niet bevestigd; geef een reden om toch te beginnen'
        : 'de indiener heeft de samenvatting nog niet bevestigd',
    );
  run(ctx.db, 'UPDATE paginas SET verzoek_status = ? WHERE id = ?', status, id);
  logEvent(
    ctx,
    'verzoek.status',
    { project_id: Number(row.project_id), pagina_id: id },
    { van: row.verzoek_status ?? null, naar: status },
  );
  if (metReden) plaatsPaginaReactie(ctx, id, reden!.trim());
}

/** Set "Zo begrijp ik het". A new text asks for a new confirmation. */
export function zetSamenvatting(ctx: Ctx, id: string, tekst: string) {
  const row = verzoekRij(ctx.db, id);
  const vervangen: string[] = [];
  const nieuw = herstelVerwijzingen(tekst.trim(), String(row.samenvatting ?? ''), ctx.zicht, () =>
    vervangen.push('samenvatting'),
  );
  if (nieuw === (row.samenvatting ?? '')) return;
  // Keep the last version even after a clear, so a later summary cannot reuse it.
  const vorige = String(row.samenvatting_op ?? '');
  const op = ctx.now > vorige ? ctx.now : new Date(Date.parse(vorige) + 1).toISOString();
  run(
    ctx.db,
    'UPDATE paginas SET samenvatting = ?, samenvatting_op = ?, bevestigd_op = NULL WHERE id = ?',
    nieuw || null,
    op,
    id,
  );
  const refs = { project_id: Number(row.project_id), pagina_id: id };
  logVervangen(ctx, refs, vervangen);
  logEvent(ctx, 'verzoek.samenvatting', refs, { samenvatting: nieuw ? 'gewijzigd' : 'gewist' });
}

/**
 * The author confirms the summary as they read it: `samenvatting_op` names that version, so a
 * summary that changed in between is a 409 and nothing is confirmed.
 */
export function bevestigSamenvatting(ctx: Ctx, id: string, samenvattingOp: string) {
  const row = verzoekRij(ctx.db, id);
  if (row.auteur !== ctx.actor)
    throw invalid('alleen wie het verzoek indiende, bevestigt de samenvatting');
  if (!row.samenvatting) throw conflict('er is nog geen samenvatting om te bevestigen');
  if (row.samenvatting_op !== samenvattingOp)
    throw conflict('de samenvatting is intussen gewijzigd; lees hem opnieuw');
  if (row.bevestigd_op) return;
  run(ctx.db, 'UPDATE paginas SET bevestigd_op = ? WHERE id = ?', ctx.now, id);
  logEvent(
    ctx,
    'verzoek.bevestigd',
    { project_id: Number(row.project_id), pagina_id: id },
    { samenvatting_op: samenvattingOp },
  );
}

/** Support a request or take the support back; idempotent. Never one's own request. */
export function zetSteun(ctx: Ctx, id: string, persoon: number, steun: boolean) {
  const row = verzoekRij(ctx.db, id);
  if (row.auteur === `persoon:${persoon}`)
    throw conflict('je eigen verzoek steun je niet: dat is al van jou');
  const had = !!get(
    ctx.db,
    'SELECT 1 FROM verzoeksteun WHERE pagina_id = ? AND persoon_id = ?',
    id,
    persoon,
  );
  if (had === steun) return steunVan(ctx.db, id);
  if (steun)
    run(
      ctx.db,
      'INSERT INTO verzoeksteun (pagina_id, persoon_id, aangemaakt) VALUES (?, ?, ?)',
      id,
      persoon,
      ctx.now,
    );
  else run(ctx.db, 'DELETE FROM verzoeksteun WHERE pagina_id = ? AND persoon_id = ?', id, persoon);
  logEvent(ctx, steun ? 'verzoek.gesteund' : 'verzoek.steun_ingetrokken', {
    project_id: Number(row.project_id),
    pagina_id: id,
    persoon_id: persoon,
  });
  return steunVan(ctx.db, id);
}
