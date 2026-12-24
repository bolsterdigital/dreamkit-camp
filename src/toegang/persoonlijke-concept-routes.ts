import { z } from 'zod';
import { werkversieRoutes } from './werkversie-routes.ts';
import { bodyLimit } from 'hono/body-limit';
import { body } from '../api/bodies.ts';
import { Id, Versie } from '../api/v1.ts';
import { all, get, run, type Db } from '../opslag/db.ts';
import {
  bijlageHeaders,
  leesAfbeelding,
  previewResponse,
  screenshotGrens,
} from '../opslag/bijlagen.ts';
import { wantsPreview } from '../opslag/previews.ts';
import { conflict, forbidden, invalid, notFound, unauthorized } from '../errors.ts';
import {
  ConceptDelen,
  ConceptInvoer,
  KladInvoer,
  Revisie,
  ConceptWijziging,
  bewaarConceptBijlage,
  conceptBijlagen,
  deelConcept,
  eigenConcept,
  eigenConcepten,
  gedeeldeTekst,
  nieuweConcept,
  wijzigConcept,
} from '../domein/persoonlijke-concepten.ts';
import { paginaWeigering } from './paginaweigering.ts';
import type { Req } from './access.ts';
import type { RouteFn } from './verzoek-routes.ts';

const ROOT = '/persoonlijke-concepten';
export const PERSOONLIJKE_ROUTES = [
  `GET ${ROOT}`,
  `POST ${ROOT}`,
  `POST ${ROOT}/klad`,
  `GET ${ROOT}/klad`,
  `POST ${ROOT}/:id/bewaren`,
  `GET ${ROOT}/:id`,
  `PATCH ${ROOT}/:id`,
  `POST ${ROOT}/:id/delen`,
  `POST ${ROOT}/:id/bijlagen`,
  `GET ${ROOT}/:id/bijlagen/:bijlage`,
] as const;

export function persoonlijkeConceptRoutes(db: Db, route: RouteFn) {
  werkversieRoutes(db, route);
  function persoon(r: Req) {
    if (r.p.soort !== 'persoon' || r.p.machtiging !== undefined) throw notFound('onbekende route');
    if (!get(db, 'SELECT 1 FROM personen WHERE id = ? AND subject = ?', r.p.persoon, r.p.subject))
      throw unauthorized('geen geldig token');
    return r.p.persoon;
  }
  const eigen = (r: Req) => eigenConcept(db, persoon(r), Id.parse(r.c.req.param('id')));
  function bestemming(r: Req, slug: string, soort?: 'notitie' | 'idee') {
    const project = get(db, 'SELECT id, status FROM projecten WHERE slug = ?', slug);
    const rol = r.allow(project && Number(project.id), `onbekend project ${slug}`);
    if (soort) {
      const weigering = paginaWeigering(rol, r.p.actor, null, { soort, status: 'gepubliceerd' });
      if (weigering || project!.status !== 'actief')
        throw forbidden(weigering ?? 'dit project is gearchiveerd');
    }
    return Number(project!.id);
  }
  const conceptDetail = (row: ReturnType<typeof eigenConcept>) => {
    const { persoon_id, project_id, laatste_verzoek, deelverzoek, ...concept } = row;
    return {
      ...concept,
      bijlagen: conceptBijlagen(db, String(concept.id)),
      versies: all(
        db,
        'SELECT revisie, titel, tekst, soort FROM persoonlijke_versies WHERE concept_id = ? ORDER BY revisie DESC',
        String(concept.id),
      ),
    };
  };
  const detail = (r: Req) => ({
    ...conceptDetail(eigen(r)),
    gerichtDelen: r.ctx().gerichtDelen === true,
  });
  route('GET', ROOT, (r) => {
    const id = persoon(r);
    const slug = z.string().min(1).optional().parse(r.c.req.query('project'));
    return r.c.json(eigenConcepten(db, id, slug === undefined ? undefined : bestemming(r, slug)));
  });
  route('POST', ROOT, async (r) => {
    const { project, ...input } = await body(
      r.c,
      ConceptInvoer.extend({ project: z.string().min(1) }),
    );
    const concept = r.write(() =>
      nieuweConcept(db, persoon(r), bestemming(r, project, input.soort), input),
    );
    return r.c.json({ id: concept.id }, 201);
  });
  route('GET', `${ROOT}/klad`, (r) => {
    const p = persoon(r);
    const project = z.string().min(1).parse(r.c.req.query('project'));
    const sleutel = z.uuid().parse(r.c.req.query('sleutel'));
    const projectId = bestemming(r, project);
    const row = get(
      db,
      `SELECT id FROM persoonlijke_concepten WHERE persoon_id=? AND project_id=? AND kladsleutel=?${r.c.req.query('afgesloten') === '1' ? '' : ' AND gedeeld_id IS NULL'}`,
      p,
      projectId,
      sleutel,
    );
    if (!row) throw notFound('onbekende kladversie');
    return r.c.json(conceptDetail(eigenConcept(db, p, String(row.id))));
  });
  route('POST', `${ROOT}/klad`, async (r) => {
    const { project, sleutel, ...input } = await body(
      r.c,
      KladInvoer.extend({ project: z.string().min(1), sleutel: z.uuid() }),
    );
    return r.c.json(
      r.write(() => {
        const p = persoon(r);
        const projectId = bestemming(r, project, input.soort);
        const oud = get(
          db,
          'SELECT * FROM persoonlijke_concepten WHERE persoon_id=? AND kladsleutel=?',
          p,
          sleutel,
        );
        if (oud) {
          if (
            oud.project_id !== projectId ||
            oud.gedeeld_id ||
            oud.revisie !== 1 ||
            oud.titel !== input.titel ||
            oud.tekst !== input.tekst ||
            oud.soort !== input.soort
          )
            throw conflict('de kladversie bestaat al');
          return { id: oud.id, revisie: oud.revisie };
        }
        const concept = nieuweConcept(db, p, projectId, input);
        run(
          db,
          'UPDATE persoonlijke_concepten SET kladsleutel=? WHERE id=?',
          sleutel,
          String(concept.id),
        );
        return { id: concept.id, revisie: concept.revisie };
      }),
      201,
    );
  });
  route('POST', `${ROOT}/:id/bewaren`, async (r) => {
    const { verzoek, kopie, ...input } = await body(
      r.c,
      KladInvoer.extend({ revisie: Revisie, verzoek: z.uuid(), kopie: z.uuid().optional() }),
    );
    return r.c.json(
      r.write(() => {
        const concept = eigen(r);
        if (kopie) {
          if (!concept.gedeeld_id || concept.revisie !== input.revisie)
            throw conflict('het concept is intussen gewijzigd of gedeeld');
          const p = persoon(r);
          const bestaand = get(
            db,
            'SELECT id FROM persoonlijke_concepten WHERE persoon_id=? AND kladsleutel=?',
            p,
            kopie,
          );
          if (bestaand) {
            const herstel = eigenConcept(db, p, String(bestaand.id));
            if (
              herstel.project_id !== concept.project_id ||
              herstel.laatste_verzoek !== verzoek ||
              herstel.gedeeld_id
            )
              throw conflict('de herstelversie bestaat al');
            const ids = new Map(
              all(
                db,
                'SELECT oud.id AS oud, nieuw.id AS nieuw FROM persoonlijke_bijlagen oud JOIN persoonlijke_bijlagen nieuw ON nieuw.naam=oud.naam WHERE oud.pagina_id=? AND nieuw.pagina_id=?',
                String(concept.id),
                String(herstel.id),
              ).map((file) => [Number(file.oud), Number(file.nieuw)]),
            );
            if (
              herstel.titel !== input.titel ||
              herstel.soort !== input.soort ||
              herstel.tekst !== gedeeldeTekst(input.tekst, ids, true)
            )
              throw conflict('dit bewaarverzoek is al gebruikt');
            return conceptDetail(herstel);
          }
          // An author retains their own private material after leaving a project.
          const herstel = nieuweConcept(db, p, Number(concept.project_id), input);
          const ids = new Map<number, number>();
          for (const file of all(
            db,
            'SELECT * FROM persoonlijke_bijlagen WHERE pagina_id=?',
            String(concept.id),
          )) {
            const nieuw = run(
              db,
              'INSERT INTO persoonlijke_bijlagen(pagina_id,naam,pdf,type) VALUES (?,?,?,?)',
              String(herstel.id),
              String(file.naam),
              file.pdf as Uint8Array,
              String(file.type),
            );
            ids.set(Number(file.id), Number(nieuw.lastInsertRowid));
          }
          const tekst = KladInvoer.shape.tekst.parse(gedeeldeTekst(input.tekst, ids, true));
          run(
            db,
            'UPDATE persoonlijke_concepten SET kladsleutel=?, laatste_verzoek=?, tekst=? WHERE id=?',
            kopie,
            verzoek,
            tekst,
            String(herstel.id),
          );
          return conceptDetail(eigenConcept(db, p, String(herstel.id)));
        }
        if (
          concept.laatste_verzoek === verzoek &&
          !concept.gedeeld_id &&
          [input.revisie, input.revisie + 1].includes(Number(concept.revisie)) &&
          concept.titel === input.titel &&
          concept.tekst === input.tekst &&
          concept.soort === input.soort
        )
          return detail(r);
        wijzigConcept(db, concept, input);
        run(
          db,
          'UPDATE persoonlijke_concepten SET laatste_verzoek=? WHERE id=?',
          verzoek,
          String(concept.id),
        );
        return detail(r);
      }),
    );
  });
  route('GET', `${ROOT}/:id`, (r) => r.c.json(detail(r)));
  route('PATCH', `${ROOT}/:id`, async (r) => {
    const input = await body(r.c, ConceptWijziging);
    return r.c.json(
      r.write(() => {
        wijzigConcept(db, eigen(r), input);
        return detail(r);
      }),
    );
  });
  route('POST', `${ROOT}/:id/delen`, async (r) => {
    const input = await body(r.c, ConceptDelen);
    return r.c.json(
      r.write(() => {
        const concept = eigen(r);
        bestemming(r, String(concept.project), concept.soort as 'notitie' | 'idee');
        return { id: deelConcept(r.ctx(), concept, input) };
      }),
    );
  });
  route('POST', `${ROOT}/:id/bijlagen`, async (r) => {
    eigen(r);
    await bodyLimit({
      maxSize: screenshotGrens(false) + 1024 * 1024,
      onError: () => {
        throw invalid('de afbeelding of tekst is te groot');
      },
    })(r.c, async () => {});
    const form = await r.c.req.raw.formData().catch(() => {
      throw invalid('het uploadformulier is ongeldig');
    });
    const [bestand, ...overig] = form.getAll('bestand');
    if (!(bestand instanceof File) || overig.length)
      throw invalid('kies één afbeelding om toe te voegen');
    const upload = await leesAfbeelding(bestand, false);
    const input = form.has('gewijzigd')
      ? KladInvoer.extend({ revisie: Revisie }).parse({
          soort: form.get('soort'),
          titel: form.get('titel'),
          tekst: form.get('tekst'),
          revisie: Number(form.get('gewijzigd')),
        })
      : undefined;
    return r.c.json(
      r.write(() => {
        const concept = eigen(r);
        if (input) wijzigConcept(db, concept, input);
        bewaarConceptBijlage(db, concept, upload);
        return detail(r);
      }),
      201,
    );
  });
  route('GET', `${ROOT}/:id/bijlagen/:bijlage`, (r) => {
    const concept = eigen(r);
    const id = Versie.parse(r.c.req.param('bijlage'));
    const row = get(
      db,
      'SELECT type, pdf AS bestand FROM persoonlijke_bijlagen WHERE pagina_id = ? AND id = ?',
      String(concept.id),
      id,
    );
    if (!row) throw notFound('onbekende bijlage');
    if (wantsPreview(r.c.req.raw)) return previewResponse(row, r.c.req.raw);
    return new Response(
      r.c.req.raw.method === 'HEAD' ? null : (row.bestand as Uint8Array<ArrayBuffer>),
      { headers: bijlageHeaders(row.type as 'image/png' | 'image/jpeg' | 'image/webp') },
    );
  });
}
