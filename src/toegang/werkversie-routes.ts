import {
  PubliekBody,
  lezerVan,
  zietPaginaPubliek,
  paginaPubliek,
  deelkeuzeJson,
} from '../domein/publiek.ts';
import { z } from 'zod';
import { randomInt } from 'node:crypto';
import { bodyLimit } from 'hono/body-limit';
import { body, Text } from '../api/bodies.ts';
import { Id, NewPagina, PatchPagina, Soort, Versie } from '../api/v1.ts';
import { Slug } from '../domein/projects.ts';
import { conflict, forbidden, invalid, notFound, Refusal, unauthorized } from '../errors.ts';
import { all, get, run, type Db, type Row } from '../opslag/db.ts';
import { checkBlocks, createPagina, patchPagina, type PaginaSoort } from '../domein/paginas.ts';
import {
  herstelVerwijzingen,
  maskeerAntwoord,
  maskeerVerwijzingen,
} from '../domein/verwijzingen.ts';
import { gedeeldeTekst } from '../domein/persoonlijke-concepten.ts';
import { verzoekVan } from '../domein/verzoeken.ts';
import {
  bijlageHeaders,
  downloadBijlage,
  leesAfbeelding,
  listBijlagen,
  MAX_SCREENSHOTS,
  previewResponse,
  screenshotGrens,
  type Bijlage,
} from '../opslag/bijlagen.ts';
import { wantsPreview } from '../opslag/previews.ts';
import { paginaWeigering } from './paginaweigering.ts';
import type { Req } from './access.ts';
import type { RouteFn } from './verzoek-routes.ts';

const root = '/werkversies';
export const WERKVERSIE_ROUTES = [
  'GET /werkversies',
  'GET /werkversies/:id',
  'POST /werkversies',
  'POST /werkversies/:id/delen',
  'POST /werkversies/:id/bijlagen',
  'GET /werkversies/:id/bijlagen/:bijlage',
] as const;
const Invoer = z.strictObject({
  id: z.uuid(),
  project: Slug,
  bron: Id.optional(),
  basis: z.string().max(40).optional(),
  revisie: z.number().int().nonnegative(),
  verzoek: z.uuid(),
  soort: Soort,
  titel: z.string().max(500),
  tekst: Text,
  klaar_als: Text,
  nieuwe_basis: z.string().max(40).optional(),
  kopie: z.uuid().optional(),
  herstel_van: z.uuid().optional(),
});
const Delen = z.strictObject({
  revisie: z.number().int().positive(),
  status: z.enum(['concept', 'gepubliceerd']),
  bericht_aan: z.array(z.number().int().positive()).max(100).optional(),
  publiek: PubliekBody.optional(),
});
const select =
  'SELECT w.*, p.slug AS project FROM werkversies w JOIN projecten p ON p.id=w.project_id';
const onbekend = (id: string) => `onbekende werkversie ${id}`;

export function werkversieRoutes(db: Db, route: RouteFn) {
  function persoon(r: Req) {
    if (r.p.soort !== 'persoon' || r.p.machtiging !== undefined) throw notFound('onbekende route');
    if (!get(db, 'SELECT 1 FROM personen WHERE id=? AND subject=?', r.p.persoon, r.p.subject))
      throw unauthorized('geen geldig token');
    return r.p.persoon;
  }
  function toegang(
    r: Req,
    projectId: number,
    soort: PaginaSoort,
    bron: string | null,
    naam: string,
  ) {
    const project = Number.isFinite(projectId)
      ? get(db, 'SELECT status FROM projecten WHERE id=?', projectId)
      : undefined;
    const pagina =
      bron && project
        ? get(db, 'SELECT * FROM paginas WHERE id=? AND project_id=?', bron, projectId)
        : undefined;
    const rol = r.allow(
      project && projectId,
      naam,
      (rol) =>
        !bron ||
        (!!pagina &&
          zietPaginaPubliek(db, bron, lezerVan(db, r.p)) &&
          (rol !== 'deelnemer' || pagina.status !== 'concept')),
    );
    if (
      paginaWeigering(rol, r.p.actor, pagina ?? null, { soort }) ||
      (!bron && soort === 'verzoek')
    )
      throw notFound(naam);
    if (project!.status !== 'actief') throw notFound(naam);
    return { rol, pagina };
  }
  function rechten(r: Req, w: Row) {
    return toegang(
      r,
      Number(w.project_id),
      w.soort as PaginaSoort,
      (w.bron ?? w.gedeeld_id) as string | null,
      onbekend(String(w.id)),
    );
  }
  function eigen(r: Req, id: string) {
    const w = get(db, `${select} WHERE w.id=? AND w.persoon_id=?`, id, persoon(r));
    if (!w) throw notFound(onbekend(id));
    rechten(r, w);
    return w;
  }
  function eigenBestanden(w: Row) {
    return all(
      db,
      'SELECT id, naam, length(pdf) AS bytes, type FROM werkversie_bijlagen WHERE werk_id=? ORDER BY id',
      String(w.id),
    ) as Bijlage[];
  }
  function bestanden(w: Row) {
    return [...(w.bron ? listBijlagen(db, String(w.bron)) : []), ...eigenBestanden(w)];
  }
  function historie(w: Row) {
    run(
      db,
      'INSERT INTO werkversie_historie (werk_id,revisie,basis,soort,titel,tekst,klaar_als) VALUES (?,?,?,?,?,?,?)',
      String(w.id),
      Number(w.revisie),
      w.basis as string | null,
      String(w.soort),
      String(w.titel),
      String(w.tekst),
      String(w.klaar_als),
    );
  }
  function detail(r: Req, w: Row) {
    const { persoon_id, project_id, laatste_verzoek, deelverzoek, ...werk } = w;
    const { pagina } = rechten(r, w);
    const zicht = r.zicht();
    const gelijk = (eigen: unknown, gedeeld: unknown) =>
      eigen === gedeeld || eigen === maskeerVerwijzingen(String(gedeeld), zicht);
    return {
      ...werk,
      bevestigdVerzoek: laatste_verzoek,
      bijlagen: bestanden(w),
      versies: all(
        db,
        'SELECT revisie,basis,soort,titel,tekst,klaar_als FROM werkversie_historie WHERE werk_id=? ORDER BY revisie DESC',
        String(w.id),
      ),
      bewaardBijBeheerders:
        pagina?.status === 'concept' &&
        w.basis === pagina.gewijzigd &&
        String(w.titel).trim() === pagina.titel &&
        gelijk(w.tekst, pagina.tekst) &&
        gelijk(w.klaar_als, pagina.klaar_als),
      gerichtDelen:
        r.ctx().gerichtDelen === true && (!pagina || pagina.auteur_persoon === persoon_id),
      // The shared page is not the writer's own text: as this reader sees it.
      huidig: pagina && {
        ...(maskeerAntwoord(
          {
            ...(pagina.soort === 'verzoek' && { verzoek: verzoekVan(pagina).verzoek }),
            tekst: pagina.tekst,
            klaar_als: pagina.klaar_als,
          },
          zicht,
        ) as object),
        publiek: paginaPubliek(db, pagina),
        titel: pagina.titel,
        soort: pagina.soort,
        gewijzigd: pagina.gewijzigd,
        status: pagina.status,
      },
    };
  }
  async function begrens(r: Req) {
    await bodyLimit({
      maxSize: 1_500_000,
      onError: () => {
        throw new Refusal(422, 'de tekst is te groot');
      },
    })(r.c, async () => {});
  }
  route('GET', root, (r) => {
    const id = persoon(r);
    const slug = Slug.optional().parse(r.c.req.query('project'));
    const bron = Id.optional().parse(r.c.req.query('bron'));
    return r.c.json(
      all(db, `${select} WHERE w.persoon_id=? AND w.gedeeld_id IS NULL`, id)
        .filter((w) => (!slug || w.project === slug) && (!bron || w.bron === bron))
        .flatMap((w) => {
          try {
            rechten(r, w);
          } catch (e) {
            if (e instanceof Refusal && e.status === 404) return [];
            throw e;
          }
          return [
            {
              id: w.id,
              titel: w.titel,
              project: w.project,
              bron: w.bron,
              soort: w.soort,
              revisie: w.revisie,
            },
          ];
        }),
    );
  });
  route('GET', `${root}/:id`, (r) => {
    const id = z.uuid().parse(r.c.req.param('id'));
    try {
      return r.c.json(detail(r, eigen(r, id)));
    } catch (e) {
      // Only the internal editor reads the refusal field, after validating
      // a signed provisional ID. The HTTP response is identical to unknown.
      if (
        e instanceof Refusal &&
        e.status === 404 &&
        get(db, 'SELECT 1 FROM werkversies WHERE id=?', id)
      )
        throw new Refusal(404, e.message, 'werk');
      throw e;
    }
  });
  route('POST', root, async (r) => {
    const persoonId = persoon(r);
    await begrens(r);
    const input = await body(r.c, Invoer);
    return r.c.json(
      r.write(() => {
        const projectId = Number(
          get(db, 'SELECT id FROM projecten WHERE slug=?', input.project)?.id,
        );
        const naam = onbekend(input.id);
        const { rol, pagina } = toegang(r, projectId, input.soort, input.bron ?? null, naam);
        if (pagina && pagina.soort !== input.soort) throw notFound(naam);
        const w = get(db, `${select} WHERE w.id=? AND w.persoon_id=?`, input.id, persoonId);
        if (!w && get(db, 'SELECT 1 FROM werkversies WHERE id=?', input.id)) throw notFound(naam);
        if (w && (w.project !== input.project || w.bron !== (input.bron ?? null)))
          throw notFound(naam);
        if (w) rechten(r, w);
        if (input.herstel_van) {
          const oud = eigen(r, input.herstel_van);
          if (
            !input.bron ||
            !input.nieuwe_basis ||
            input.kopie ||
            oud.id === input.id ||
            oud.project_id !== projectId ||
            oud.bron !== input.bron ||
            oud.gedeeld_id !== input.bron
          )
            throw notFound(naam);
          // Only the files published from this writer's closed version onto this
          // very source can replace its old private references. Deleted files
          // have no mapping; their references remain editable and fail sharing.
          const ids = new Map(
            all(
              db,
              `SELECT oud.id AS oud, gedeeld.id AS nieuw FROM werkversie_bijlagen oud
               JOIN pagina_bijlagen gedeeld ON gedeeld.id=oud.gedeeld_bijlage
               WHERE oud.werk_id=? AND gedeeld.pagina_id=?`,
              input.herstel_van,
              input.bron,
            ).map((file) => [Number(file.oud), Number(file.nieuw)]),
          );
          input.tekst = Text.parse(gedeeldeTekst(input.tekst, ids, true));
          input.klaar_als = Text.parse(gedeeldeTekst(input.klaar_als, ids, true));
        }
        if (input.kopie) {
          if (!w?.gedeeld_id || w.bron || input.bron || w.revisie !== input.revisie)
            throw conflict('de werkversie is intussen gewijzigd of gedeeld');
          rechten(r, w);
          const bestaand = get(
            db,
            `${select} WHERE w.id=? AND w.persoon_id=?`,
            input.kopie,
            persoonId,
          );
          if (bestaand) {
            if (
              bestaand.project_id !== projectId ||
              bestaand.laatste_verzoek !== input.verzoek ||
              bestaand.gedeeld_id
            )
              throw conflict('de herstelversie bestaat al');
            const ids = new Map(
              all(
                db,
                'SELECT oud.id AS oud, nieuw.id AS nieuw FROM werkversie_bijlagen oud JOIN werkversie_bijlagen nieuw ON nieuw.naam=oud.naam WHERE oud.werk_id=? AND nieuw.werk_id=?',
                input.id,
                input.kopie,
              ).map((file) => [Number(file.oud), Number(file.nieuw)]),
            );
            if (
              bestaand.titel !== input.titel ||
              bestaand.soort !== input.soort ||
              bestaand.tekst !== gedeeldeTekst(input.tekst, ids, true) ||
              bestaand.klaar_als !== gedeeldeTekst(input.klaar_als, ids, true)
            )
              throw conflict('dit bewaarverzoek is al gebruikt');
            return detail(r, bestaand);
          }
          if (get(db, 'SELECT 1 FROM werkversies WHERE id=?', input.kopie)) throw notFound(naam);
          run(
            db,
            'INSERT INTO werkversies(id,persoon_id,project_id,soort,titel,tekst,klaar_als,revisie,laatste_verzoek) VALUES (?,?,?,?,?,?,?,1,?)',
            input.kopie,
            persoonId,
            projectId,
            input.soort,
            input.titel,
            input.tekst,
            input.klaar_als,
            input.verzoek,
          );
          const ids = new Map<number, number>();
          for (const file of all(
            db,
            'SELECT * FROM werkversie_bijlagen WHERE werk_id=?',
            input.id,
          )) {
            let nr: number;
            do nr = randomInt(1_000_000_000_000, 10_000_000_000_000);
            while (
              get(
                db,
                'SELECT 1 FROM werkversie_bijlagen WHERE id=? UNION SELECT 1 FROM pagina_bijlagen WHERE id=?',
                nr,
                nr,
              )
            );
            run(
              db,
              'INSERT INTO werkversie_bijlagen(id,werk_id,naam,pdf,type) VALUES (?,?,?,?,?)',
              nr,
              input.kopie,
              String(file.naam),
              file.pdf as Uint8Array,
              String(file.type),
            );
            ids.set(Number(file.id), nr);
          }
          run(
            db,
            'UPDATE werkversies SET tekst=?,klaar_als=? WHERE id=?',
            Text.parse(gedeeldeTekst(input.tekst, ids, true)),
            Text.parse(gedeeldeTekst(input.klaar_als, ids, true)),
            input.kopie,
          );
          return detail(r, eigen(r, input.kopie));
        }
        if (w?.gedeeld_id) {
          rechten(r, w);
          throw conflict('de werkversie is al gepubliceerd');
        }
        if (w?.laatste_verzoek === input.verzoek) {
          if (
            w.titel !== input.titel ||
            w.tekst !== input.tekst ||
            w.klaar_als !== input.klaar_als ||
            w.soort !== input.soort
          )
            throw conflict('dit bewaarverzoek is al gebruikt');
          return detail(r, w);
        }
        if (Number(w?.revisie ?? 0) !== input.revisie)
          throw conflict('de werkversie is intussen gewijzigd');
        if (
          !w &&
          input.bron &&
          get(
            db,
            'SELECT 1 FROM werkversies WHERE persoon_id=? AND bron=? AND gedeeld_id IS NULL',
            persoonId,
            input.bron,
          )
        )
          throw conflict('er bestaat al een persoonlijke werkversie voor deze pagina');
        let basis = w ? (w.basis as string | null) : (input.basis ?? null);
        if (pagina && !basis) throw conflict('de versie van de bronpagina ontbreekt');
        if (input.nieuwe_basis !== undefined) {
          if (!pagina || input.nieuwe_basis !== pagina.gewijzigd)
            throw conflict('de bronpagina is intussen opnieuw gewijzigd');
          basis = input.nieuwe_basis;
        }
        // Valid edits to an existing manager draft retain the shared save contract.
        // Invalid text remains recoverable only in the working copy.
        if (pagina?.status === 'concept' && basis === pagina.gewijzigd && rol === 'beheerder') {
          const patch = PatchPagina.safeParse({
            titel: input.titel,
            tekst: input.tekst,
            klaar_als: input.klaar_als,
            gewijzigd: basis,
          });
          if (patch.success) {
            try {
              const bijgewerkt = patchPagina(r.ctx(), String(pagina.id), patch.data);
              basis = String((bijgewerkt as Row).gewijzigd);
            } catch (e) {
              if (!(e instanceof Refusal && e.status === 422)) throw e;
            }
          }
        }
        // An explicit retry can promote privately stored manager text to the
        // shared draft. If validation still refuses it, the existing private
        // revision already contains exactly that input.
        if (
          w &&
          pagina?.status === 'concept' &&
          !input.nieuwe_basis &&
          w.basis === basis &&
          w.soort === input.soort &&
          w.titel === input.titel &&
          w.tekst === input.tekst &&
          w.klaar_als === input.klaar_als
        )
          return detail(r, w);
        if (w) {
          historie(w);
          run(
            db,
            'UPDATE werkversies SET basis=?, soort=?, titel=?, tekst=?, klaar_als=?, revisie=revisie+1, laatste_verzoek=? WHERE id=?',
            basis,
            input.soort,
            input.titel,
            input.tekst,
            input.klaar_als,
            input.verzoek,
            input.id,
          );
        } else {
          run(
            db,
            'INSERT INTO werkversies(id,persoon_id,project_id,bron,basis,soort,titel,tekst,klaar_als,revisie,laatste_verzoek) VALUES (?,?,?,?,?,?,?,?,?,1,?)',
            input.id,
            persoonId,
            projectId,
            input.bron ?? null,
            basis,
            input.soort,
            input.titel,
            input.tekst,
            input.klaar_als,
            input.verzoek,
          );
        }
        return detail(r, eigen(r, input.id));
      }),
    );
  });
  route('POST', `${root}/:id/bijlagen`, async (r) => {
    const id = z.uuid().parse(r.c.req.param('id'));
    eigen(r, id);
    await bodyLimit({
      maxSize: screenshotGrens(false) + 1_500_000,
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
    return r.c.json(
      r.write(() => {
        const w = eigen(r, id);
        if (w.gedeeld_id || Number(form.get('revisie')) !== w.revisie)
          throw conflict('de werkversie is intussen gewijzigd');
        const invoer = Invoer.pick({
          titel: true,
          tekst: true,
          klaar_als: true,
          soort: true,
        }).parse({
          titel: form.get('titel'),
          tekst: form.get('tekst'),
          klaar_als: form.get('klaar_als') ?? '',
          soort: form.get('soort') ?? w.soort,
        });
        toegang(r, Number(w.project_id), invoer.soort, w.bron as string | null, onbekend(id));
        if (w.bron && w.soort !== invoer.soort) throw notFound(onbekend(id));
        const bijlagen = bestanden(w);
        if (bijlagen.filter((b) => b.type.startsWith('image/')).length >= MAX_SCREENSHOTS)
          throw invalid(`voeg hooguit ${MAX_SCREENSHOTS} afbeeldingen toe`);
        if (bijlagen.some((b) => b.naam === upload.naam))
          throw invalid('die bestandsnaam is al in gebruik bij deze pagina');
        let nr: number;
        do nr = randomInt(1_000_000_000_000, 10_000_000_000_000);
        while (
          get(
            db,
            'SELECT 1 FROM werkversie_bijlagen WHERE id=? UNION SELECT 1 FROM pagina_bijlagen WHERE id=?',
            nr,
            nr,
          )
        );
        historie(w);
        run(
          db,
          'INSERT INTO werkversie_bijlagen(id,werk_id,naam,pdf,type) VALUES (?,?,?,?,?)',
          nr,
          id,
          upload.naam,
          upload.bytes,
          upload.type,
        );
        run(
          db,
          'UPDATE werkversies SET titel=?,tekst=?,klaar_als=?,soort=?,revisie=revisie+1,laatste_verzoek=? WHERE id=?',
          invoer.titel,
          invoer.tekst,
          invoer.klaar_als,
          invoer.soort,
          crypto.randomUUID(),
          id,
        );
        return detail(r, eigen(r, id));
      }),
      201,
    );
  });
  route('GET', `${root}/:id/bijlagen/:bijlage`, (r) => {
    const w = eigen(r, z.uuid().parse(r.c.req.param('id')));
    const id = Versie.parse(r.c.req.param('bijlage'));
    const file = get(
      db,
      'SELECT type,pdf AS bestand FROM werkversie_bijlagen WHERE id=? AND werk_id=?',
      id,
      String(w.id),
    );
    if (!file) {
      if (w.bron) return downloadBijlage(db, String(w.bron), id, r.c.req.raw);
      throw notFound('onbekende bijlage');
    }
    if (wantsPreview(r.c.req.raw)) return previewResponse(file, r.c.req.raw);
    return new Response(
      r.c.req.raw.method === 'HEAD' ? null : (file.bestand as Uint8Array<ArrayBuffer>),
      { headers: bijlageHeaders(file.type as 'image/png' | 'image/jpeg' | 'image/webp') },
    );
  });
  route('POST', `${root}/:id/delen`, async (r) => {
    const id = z.uuid().parse(r.c.req.param('id'));
    const input = await body(r.c, Delen);
    return r.c.json(
      r.write(() => {
        const w = eigen(r, id);
        const { rol, pagina } = rechten(r, w);
        if (w.revisie !== input.revisie) throw conflict('de werkversie is intussen gewijzigd');
        const deelverzoek = deelkeuzeJson(input);
        if (w.gedeeld_id) {
          if (
            w.deelverzoek &&
            deelkeuzeJson(Delen.parse(JSON.parse(String(w.deelverzoek)))) !== deelverzoek
          )
            throw conflict('deze werkversie is al met een andere keuze gedeeld');
          return { id: w.gedeeld_id };
        }
        if (rol === 'deelnemer' && input.status === 'concept')
          throw forbidden('alleen beheerders kunnen een gedeeld concept maken');
        if (pagina && w.basis !== pagina.gewijzigd)
          throw conflict('de bronpagina is intussen gewijzigd');
        const files = all(db, 'SELECT * FROM werkversie_bijlagen WHERE werk_id=?', id);
        const ids = new Map(
          (pagina ? listBijlagen(db, String(pagina.id)) : []).map((b) => [b.id, b.id]),
        );
        let next = Number(get(db, 'SELECT coalesce(max(id),0) AS id FROM pagina_bijlagen')!.id);
        for (const file of files) ids.set(Number(file.id), ++next);
        function kopieerBestanden(paginaId: string) {
          const existing = listBijlagen(db, paginaId);
          if (
            existing.filter((b) => b.type.startsWith('image/')).length + files.length >
            MAX_SCREENSHOTS
          )
            throw invalid(`voeg hooguit ${MAX_SCREENSHOTS} afbeeldingen toe`);
          for (const file of files) {
            if (existing.some((b) => b.naam === file.naam))
              throw invalid('die bestandsnaam is al in gebruik bij deze pagina');
            run(
              db,
              'INSERT INTO pagina_bijlagen(id,pagina_id,naam,pdf,type) VALUES (?,?,?,?,?)',
              ids.get(Number(file.id))!,
              paginaId,
              String(file.naam),
              file.pdf as Uint8Array,
              String(file.type),
            );
            run(
              db,
              'UPDATE werkversie_bijlagen SET gedeeld_bijlage=? WHERE id=? AND werk_id=?',
              ids.get(Number(file.id))!,
              Number(file.id),
              id,
            );
          }
        }
        // The check below weighs the references as they will be stored.
        const zicht = r.zicht();
        const herstel = (tekst: string, oud: unknown) =>
          // Weighed again and logged by patchPagina, which gets the same text.
          herstelVerwijzingen(tekst, String(oud ?? ''), zicht, () => {});
        const fields = {
          titel: w.titel,
          tekst: herstel(gedeeldeTekst(String(w.tekst), ids), pagina?.tekst),
          klaar_als: herstel(gedeeldeTekst(String(w.klaar_als), ids), pagina?.klaar_als),
        };
        if (pagina) {
          kopieerBestanden(String(pagina.id));
          checkBlocks(
            db,
            Number(w.project_id),
            { tekst: fields.tekst, klaar_als: fields.klaar_als },
            { zonderConcept: rol === 'deelnemer' },
            String(pagina.id),
            pagina,
          );
        }
        const status = pagina && pagina.status !== 'concept' ? undefined : input.status;
        const res = pagina
          ? patchPagina(
              r.ctx(),
              String(pagina.id),
              PatchPagina.parse({
                ...fields,
                gewijzigd: w.basis,
                ...(status && { status }),
                ...(input.publiek && {
                  publiek: input.publiek,
                  bericht_aan: input.bericht_aan ?? [],
                }),
                ...(pagina.status === 'concept' &&
                  status === 'gepubliceerd' &&
                  input.bericht_aan && { bericht_aan: input.bericht_aan }),
              }),
              { zonderConcept: rol === 'deelnemer' },
            )
          : createPagina(
              r.ctx(),
              NewPagina.parse({
                ...fields,
                project: w.project,
                soort: w.soort,
                status: input.status,
                ...(input.publiek && { publiek: input.publiek }),
                ...(input.status === 'gepubliceerd' &&
                  input.bericht_aan && { bericht_aan: input.bericht_aan, deelactie: id }),
              }),
              { zonderConcept: rol === 'deelnemer' },
              kopieerBestanden,
            );
        run(
          db,
          'UPDATE werkversies SET gedeeld_id=?, deelverzoek=? WHERE id=?',
          String((res as Row).id),
          deelverzoek,
          id,
        );
        return { id: (res as Row).id };
      }),
    );
  });
}
