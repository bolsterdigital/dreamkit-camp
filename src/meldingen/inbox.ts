import { publiekSql } from '../domein/publiek.ts';
import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { actorName, causer, eventById, makerOf, nieuwsregel, ownerId, ziet } from './meldingen.ts';
import { notFound } from '../errors.ts';
import { fragment, type Zicht } from '../domein/verwijzingen.ts';

export function bewaarInbox(db: Db, id: number) {
  const e = eventById(db, id)!;
  const owner = ownerId(db);
  const ontvangers = new Set(nieuwsregel(db, e, owner)?.wie);
  if (e.taak_id && (e.soort === 'taak.aangemaakt' || e.soort === 'taak.toegewezen')) {
    run(db, 'DELETE FROM wachtende_toewijzingen WHERE taak=?', e.taak_id);
    if (e.persoon_id !== null && e.persoon_id !== causer(e.actor, owner)) {
      if (
        e.pagina_id &&
        get(db, "SELECT 1 FROM paginas WHERE id=? AND status='concept'", e.pagina_id)
      )
        run(
          db,
          'INSERT INTO wachtende_toewijzingen (taak, gebeurtenis) VALUES (?,?)',
          e.taak_id,
          id,
        );
      else ontvangers.add(e.persoon_id);
    }
  }
  if (e.soort === 'passagegesprek.aangemaakt' || e.soort === 'passagegesprek.reactie') {
    const { id: gesprek, reactie } = JSON.parse(e.gegevens);
    const mentions = all(
      db,
      'SELECT persoon_id FROM passagevermeldingen WHERE reactie_id=?',
      reactie,
    );
    for (const row of mentions) ontvangers.add(Number(row.persoon_id));
    if (e.soort === 'passagegesprek.reactie') {
      for (const row of all(
        db,
        'SELECT DISTINCT auteur FROM passagereacties WHERE gesprek_id=?',
        gesprek,
      )) {
        const persoon = makerOf(String(row.auteur), owner);
        if (persoon !== null) ontvangers.add(persoon);
      }
      for (const row of all(
        db,
        'SELECT DISTINCT v.persoon_id FROM passagevermeldingen v JOIN passagereacties r ON r.id=v.reactie_id WHERE r.gesprek_id=?',
        gesprek,
      ))
        ontvangers.add(Number(row.persoon_id));
    }
  }
  for (const persoon of ontvangers) {
    if (persoon !== causer(e.actor, owner) && ziet(db, persoon, e, owner))
      run(db, 'INSERT INTO inboxitems (persoon, gebeurtenis) VALUES (?,?)', persoon, id);
  }
}

// Called in the mutation transaction after the task or its parent becomes visible.
export function leverToewijzingen(db: Db, bron: { taak: string } | { pagina: string }) {
  const selectie = 'taak' in bron ? 't.id=?' : 't.pagina_id=?';
  const id = 'taak' in bron ? bron.taak : bron.pagina;
  const rows = all(
    db,
    `SELECT w.taak, w.gebeurtenis, t.toegewezen_aan FROM wachtende_toewijzingen w
    JOIN taken t ON t.id=w.taak WHERE ${selectie}`,
    id,
  );
  const owner = ownerId(db);
  for (const row of rows) {
    const e = eventById(db, Number(row.gebeurtenis))!;
    // This notification opens the current task. Its original parent can still be a draft.
    if (
      e.persoon_id !== null &&
      e.persoon_id === row.toegewezen_aan &&
      ziet(db, e.persoon_id, { ...e, pagina_id: null }, owner)
    )
      run(db, 'INSERT INTO inboxitems (persoon, gebeurtenis) VALUES (?,?)', e.persoon_id, e.id);
    run(db, 'DELETE FROM wachtende_toewijzingen WHERE taak=?', String(row.taak));
  }
}

// Every read and update uses this same set. A task may have moved under a draft;
// a withdrawn comment or deleted thread no longer has a usable destination.
const zichtbaar = `FROM inboxitems i JOIN personen pe ON pe.id=i.persoon
  JOIN gebeurtenissen g ON g.id=i.gebeurtenis
  JOIN projecten pr ON pr.id=g.project_id
  LEFT JOIN taken t ON t.id=g.taak_id AND t.project_id=pr.id
  LEFT JOIN paginas b ON b.id=g.pagina_id AND b.project_id=pr.id
  LEFT JOIN paginas parent ON parent.id=t.pagina_id AND parent.project_id=pr.id
  LEFT JOIN passagegesprekken pg ON g.soort IN ('passagegesprek.aangemaakt','passagegesprek.reactie')
    AND pg.id=json_extract(g.gegevens,'$.id') AND pg.pagina_id=b.id
  WHERE i.persoon=? AND (pe.eigenaar=1 OR EXISTS (
    SELECT 1 FROM lidmaatschappen l WHERE l.project_id=pr.id AND l.persoon_id=pe.id))
  AND ${publiekSql('b', 'pe.id')} AND ${publiekSql('parent', 'pe.id')}
  AND (g.taak_id IS NULL OR t.id IS NOT NULL)
  AND (g.pagina_id IS NULL OR b.status <> 'concept' OR (g.taak_id IS NOT NULL AND g.persoon_id=i.persoon AND g.soort IN ('taak.aangemaakt','taak.toegewezen')))
  AND (t.pagina_id IS NULL OR parent.status <> 'concept')
  AND (g.soort NOT LIKE 'passagegesprek.%' OR pg.id IS NOT NULL)
  AND (g.soort NOT IN ('taak.reactie','pagina.reactie') OR EXISTS (
    SELECT 1 FROM reacties r WHERE r.id=json_extract(g.gegevens,'$.reactie') AND r.ingetrokken IS NULL
      AND r.taak_id IS g.taak_id AND (g.taak_id IS NOT NULL OR r.pagina_id=b.id)))`;

const doelKolommen = `t.id AS taak, b.id AS pagina, pg.id AS gesprek, pg.status,
  CASE WHEN g.soort IN ('taak.reactie','pagina.reactie') THEN json_extract(g.gegevens,'$.reactie') END AS reactie`;

function inboxDoel(row: Row): string {
  const page = row.taak
    ? '/t/' + encodeURIComponent(String(row.taak))
    : '/b/' + encodeURIComponent(String(row.pagina));
  if (row.reactie) return page + '#reactie-' + row.reactie;
  return row.gesprek
    ? page + (row.status === 'gearchiveerd' ? '?archief=1' : '') + '#passage-' + row.gesprek
    : page;
}

export function inboxStand(db: Db, persoon: number) {
  const r = get(
    db,
    `SELECT count(CASE WHEN i.gelezen=0 THEN 1 END) AS ongelezen, coalesce(max(i.id),0) AS tot ${zichtbaar}`,
    persoon,
  )!;
  return { ongelezen: Number(r.ongelezen), tot: Number(r.tot) };
}
/** The unread items of what happened after `sinds`, each with the task or page it is about. */
export const ongelezenSinds = (db: Db, persoon: number, sinds: string) =>
  all(
    db,
    `SELECT t.id AS taak, b.id AS pagina ${zichtbaar} AND i.gelezen=0 AND g.tijd > ?`,
    persoon,
    sinds,
  );
export function inboxLijst(
  db: Db,
  persoon: number,
  voor: number,
  ongelezen: boolean,
  limit: number,
  zicht: Zicht,
) {
  const rows = all(
    db,
    `SELECT i.id, g.soort, g.tijd, i.gelezen, pr.naam AS project, g.actor, g.project_id,
    ${doelKolommen},
    CASE
      WHEN g.soort IN ('taak.reactie','pagina.reactie') THEN (
        SELECT r.tekst FROM reacties r
        WHERE r.id=json_extract(g.gegevens,'$.reactie') AND r.ingetrokken IS NULL
          AND r.taak_id IS g.taak_id AND (g.taak_id IS NOT NULL OR r.pagina_id=b.id))
      WHEN pg.id IS NOT NULL THEN (
        SELECT r.tekst FROM passagereacties r
        WHERE r.id=json_extract(g.gegevens,'$.reactie') AND r.gesprek_id=pg.id)
    END AS fragment,
    coalesce(t.titel,b.titel) AS titel, g.persoon_id = i.persoon AS toegewezen,
    (g.soort = 'pagina.vermelding' OR (g.soort IN ('taak.reactie','pagina.reactie') AND EXISTS (SELECT 1 FROM reactievermeldingen v
      WHERE v.reactie_id = json_extract(g.gegevens,'$.reactie') AND v.persoon_id = i.persoon))) AS vermeld
    ${zichtbaar} AND i.id < ? ${ongelezen ? 'AND i.gelezen=0' : ''}
    ORDER BY i.id DESC LIMIT ?`,
    persoon,
    voor,
    limit + 1,
  );
  const items = rows.slice(0, limit);
  const stand = inboxStand(db, persoon);
  return {
    ongelezen: stand.ongelezen,
    leeg: stand.tot === 0,
    tot: Number(items[0]?.id ?? 0),
    items: items.map(({ actor, project_id, taak, pagina, gesprek, status, reactie, ...item }) => {
      const maker = String(actor);
      return {
        ...item,
        fragment: item.fragment === null ? null : fragment(String(item.fragment), zicht),
        url: inboxDoel({ taak, pagina, gesprek, status, reactie }),
        doel: taak ? 'taak' : 'pagina',
        // Resolve names within the project, with the owner as the exception.
        door:
          maker.startsWith('persoon:') || maker.startsWith('agent:') || maker === 'eigenaar'
            ? actorName(db, maker.startsWith('agent:') ? 'eigenaar' : maker, Number(project_id))
            : null,
      };
    }),
    volgende: rows.length > limit ? Number(items.at(-1)!.id) : null,
  };
}
export function openInbox(db: Db, persoon: number, id: number) {
  const row = get(db, `SELECT ${doelKolommen} ${zichtbaar} AND i.id=?`, persoon, id);
  if (!row) throw notFound('onbekende melding');
  run(db, 'UPDATE inboxitems SET gelezen=1 WHERE persoon=? AND id=?', persoon, id);
  return inboxDoel(row);
}
export function leesInbox(db: Db, persoon: number, tot: number) {
  run(
    db,
    `UPDATE inboxitems SET gelezen=1 WHERE persoon=? AND id IN (
    SELECT i.id ${zichtbaar} AND i.gelezen=0 AND i.id<=?)`,
    persoon,
    persoon,
    tot,
  );
}
