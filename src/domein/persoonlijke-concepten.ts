import { randomBytes } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import { z } from 'zod';
import { Text, Title } from '../api/bodies.ts';
import { blokNaam, leesBlok } from '../blocks/index.ts';
import { conflict, invalid, notFound } from '../errors.ts';
import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { MAX_SCREENSHOTS, type Bijlage, type Upload } from '../opslag/bijlagen.ts';
import { PubliekBody, deelkeuzeJson } from './publiek.ts';
import { createPagina } from './paginas.ts';
import type { Ctx } from './events.ts';

export const ConceptInvoer = z.strictObject({
  soort: z.enum(['notitie', 'idee']),
  titel: Title,
  tekst: Text,
});
export const KladInvoer = ConceptInvoer.extend({ titel: z.string().max(500) });
export const Revisie = z.number().int().positive();
export const ConceptWijziging = ConceptInvoer.extend({ revisie: Revisie });
export const ConceptDelen = z.strictObject({
  revisie: Revisie,
  bericht_aan: z.array(z.number().int().positive()).max(100).default([]),
  publiek: PubliekBody.optional(),
});
export type ConceptInvoer = z.infer<typeof ConceptInvoer>;

const select = `SELECT c.*, p.slug AS project FROM persoonlijke_concepten c JOIN projecten p ON p.id = c.project_id`;
export function eigenConcept(db: Db, persoon: number, id: string) {
  const row = get(db, `${select} WHERE c.id = ? AND c.persoon_id = ?`, id, persoon);
  if (!row) throw notFound(`onbekend persoonlijk concept ${id}`);
  return row;
}
export function eigenConcepten(db: Db, persoon: number, project?: number) {
  const filter = project === undefined ? '' : ' AND c.project_id = ? AND c.gedeeld_id IS NULL';
  return all(
    db,
    `${select} WHERE c.persoon_id = ?${filter} ORDER BY c.gedeeld_id IS NOT NULL, c.id`,
    persoon,
    ...(project === undefined ? [] : [project]),
  ).map(({ id, titel, soort, revisie, project, gedeeld_id }) => ({
    id,
    titel,
    soort,
    revisie,
    project,
    gedeeld: !!gedeeld_id,
  }));
}
export function nieuweConcept(db: Db, persoon: number, project: number, input: ConceptInvoer) {
  let id: string;
  do id = randomBytes(4).toString('hex').slice(0, 7);
  while (get(db, 'SELECT 1 FROM persoonlijke_concepten WHERE id = ?', id));
  run(
    db,
    'INSERT INTO persoonlijke_concepten (id, persoon_id, project_id, soort, titel, tekst) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    persoon,
    project,
    input.soort,
    input.titel,
    input.tekst,
  );
  return eigenConcept(db, persoon, id);
}
function actueel(concept: Row, revisie: number) {
  if (concept.gedeeld_id || concept.revisie !== revisie)
    throw conflict('het concept is intussen gewijzigd of gedeeld');
}
export function wijzigConcept(db: Db, concept: Row, input: z.infer<typeof ConceptWijziging>) {
  actueel(concept, input.revisie);
  if (
    concept.titel === input.titel &&
    concept.tekst === input.tekst &&
    concept.soort === input.soort
  )
    return;
  run(
    db,
    'INSERT INTO persoonlijke_versies (concept_id, revisie, titel, tekst, soort) VALUES (?, ?, ?, ?, ?)',
    String(concept.id),
    input.revisie,
    String(concept.titel),
    String(concept.tekst),
    String(concept.soort),
  );
  run(
    db,
    'UPDATE persoonlijke_concepten SET titel = ?, tekst = ?, soort = ?, revisie = revisie + 1, laatste_verzoek = NULL WHERE id = ?',
    input.titel,
    input.tekst,
    input.soort,
    String(concept.id),
  );
}
export function conceptBijlagen(db: Db, id: string): Bijlage[] {
  return all(
    db,
    'SELECT id, naam, length(pdf) AS bytes, type FROM persoonlijke_bijlagen WHERE pagina_id = ? ORDER BY id',
    id,
  ) as Bijlage[];
}
export function bewaarConceptBijlage(db: Db, concept: Row, upload: Upload) {
  if (concept.gedeeld_id) throw conflict('het concept is al gedeeld');
  const id = String(concept.id);
  if (conceptBijlagen(db, id).length >= MAX_SCREENSHOTS)
    throw invalid(`voeg hooguit ${MAX_SCREENSHOTS} afbeeldingen toe`);
  if (
    get(db, 'SELECT 1 FROM persoonlijke_bijlagen WHERE pagina_id = ? AND naam = ?', id, upload.naam)
  )
    throw invalid('die bestandsnaam is al in gebruik bij deze pagina');
  run(
    db,
    'INSERT INTO persoonlijke_bijlagen (pagina_id, naam, pdf, type) VALUES (?, ?, ?, ?)',
    id,
    upload.naam,
    upload.bytes,
    upload.type,
  );
  run(
    db,
    'UPDATE persoonlijke_concepten SET revisie = revisie + 1, laatste_verzoek = NULL WHERE id = ?',
    id,
  );
}

// Only rewrite the attachment fields of actual media fences. Other Markdown stays intact.
export function gedeeldeTekst(tekst: string, ids: Map<number, number>, herstel = false) {
  const lines = tekst.split('\n');
  for (const token of new MarkdownIt().parse(tekst, {})) {
    const naam = blokNaam(token.info);
    if (token.type !== 'fence' || !token.map || (naam !== 'afbeelding' && naam !== 'video'))
      continue;
    const velden = naam === 'video' ? ['bijlage', 'poster'] : ['bijlage'];
    const verwacht = new Map<string, number>();
    if (!herstel) {
      const gelezen = leesBlok(naam, token.content);
      if (!gelezen.ok) throw invalid(gelezen.reden, 'tekst');
      const input = gelezen.input as { bijlage: number; poster?: number };
      for (const veld of velden) {
        const oud = input[veld as keyof typeof input];
        if (oud === undefined) continue;
        if (!ids.has(oud)) throw invalid('bijlage niet herkend in dit concept', 'tekst');
        verwacht.set(veld, oud);
      }
    }
    // Recovery may contain unfinished media fences. Only renumber recognized
    // fields with an available mapping, leaving incomplete input editable.
    for (let i = token.map[0] + 1; i < token.map[1]; i++) {
      const match = /^(\s*(?:>\s*)*(bijlage|poster):\s*)(\d+)(\s*)$/.exec(lines[i]!);
      if (!match || !velden.includes(match[2]!)) continue;
      const oud = Number(match[3]);
      if (!herstel && verwacht.get(match[2]!) !== oud) continue;
      const nieuw = ids.get(oud);
      if (nieuw === undefined) continue;
      lines[i] = `${match[1]}${nieuw}${match[4]}`;
      verwacht.delete(match[2]!);
    }
    if (verwacht.size) throw invalid('bijlageverwijzing in dit concept is ongeldig', 'tekst');
  }
  return lines.join('\n');
}

export function deelConcept(ctx: Ctx, concept: Row, input: z.infer<typeof ConceptDelen>) {
  const deelverzoek = deelkeuzeJson(input);
  if (concept.gedeeld_id && concept.revisie === input.revisie) {
    if (
      concept.deelverzoek &&
      deelkeuzeJson(ConceptDelen.parse(JSON.parse(String(concept.deelverzoek)))) !== deelverzoek
    )
      throw conflict('dit concept is al met een andere keuze gedeeld');
    return String(concept.gedeeld_id);
  }
  actueel(concept, input.revisie);
  const files = all(
    ctx.db,
    'SELECT id, naam, pdf, type FROM persoonlijke_bijlagen WHERE pagina_id = ? ORDER BY id',
    String(concept.id),
  );
  // Allocate from the shared table under the write lock; a draft attachment id is local to its draft.
  let next = Number(get(ctx.db, 'SELECT coalesce(max(id), 0) AS id FROM pagina_bijlagen')!.id);
  const ids = new Map(files.map((file) => [Number(file.id), ++next]));
  const titel = Title.safeParse(concept.titel);
  if (!titel.success) throw invalid('titel: mag niet leeg zijn', 'titel');
  const tekst = Text.safeParse(gedeeldeTekst(String(concept.tekst), ids));
  if (!tekst.success)
    throw invalid(
      'Door de nieuwe bijlagenummers is de tekst te lang. Kort de tekst in en deel het concept opnieuw.',
      'tekst',
    );
  const page = createPagina(
    ctx,
    {
      project: String(concept.project),
      soort: concept.soort as 'notitie' | 'idee',
      titel: titel.data,
      tekst: tekst.data,
      status: 'gepubliceerd',
      bericht_aan: input.bericht_aan,
      publiek: input.publiek,
      deelactie: crypto.randomUUID(),
    },
    { zonderConcept: true },
    (id) => {
      for (const file of files)
        run(
          ctx.db,
          'INSERT INTO pagina_bijlagen (id, pagina_id, naam, pdf, type) VALUES (?, ?, ?, ?, ?)',
          ids.get(Number(file.id))!,
          id,
          String(file.naam),
          file.pdf as Uint8Array,
          String(file.type),
        );
    },
  );
  run(
    ctx.db,
    'UPDATE persoonlijke_concepten SET gedeeld_id = ?, deelverzoek = ? WHERE id = ?',
    String((page as Row).id),
    deelverzoek,
    String(concept.id),
  );
  return String((page as Row).id);
}
