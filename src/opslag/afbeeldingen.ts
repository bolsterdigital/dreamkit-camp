import { bodyLimit } from 'hono/body-limit';
import type { Context } from 'hono';
import type { z } from 'zod';
import { body } from '../api/bodies.ts';
import { logEvent, type Ctx } from '../domein/events.ts';
import { invalid, notFound } from '../errors.ts';
import { all, get, type Db, type Row } from './db.ts';
import {
  bijlageHeaders,
  previewResponse,
  leesAfbeelding,
  MAX_SCREENSHOTS,
  SCREENSHOT_MIB,
  screenshotGrens,
  type Bijlage,
  type Upload,
} from './bijlagen.ts';
import { wantsPreview } from './previews.ts';

export const TAAK_BIJLAGEN = '/taken/:id/bijlagen';
export const TAAK_BIJLAGE = `${TAAK_BIJLAGEN}/:bijlage`;
export const reactieAfbeeldingPad = (doel: 'taken' | 'paginas') =>
  `/${doel}/:id/reacties/:reactie/afbeelding`;

export const afbeeldingUpload = (eigenaar: boolean) => ({
  mib: SCREENSHOT_MIB[eigenaar ? 'eigenaar' : 'deelnemer'],
  aantal: MAX_SCREENSHOTS,
});

const metadata = 'id, naam, length(bestand) AS bytes, type';

export function listTaakBijlagen(db: Db, taak: string): Bijlage[] {
  return all(
    db,
    `SELECT ${metadata} FROM afbeeldingen WHERE taak_id = ? ORDER BY id`,
    taak,
  ) as Bijlage[];
}

export function bewaarTaakAfbeelding(ctx: Ctx, taak: string, bestand: Upload): Bijlage {
  const row = get(ctx.db, 'SELECT project_id, pagina_id FROM taken WHERE id = ?', taak);
  if (!row) throw notFound(`onbekende taak ${taak}`);
  if (listTaakBijlagen(ctx.db, taak).length >= MAX_SCREENSHOTS)
    throw invalid(`voeg hooguit ${MAX_SCREENSHOTS} afbeeldingen toe per taak`);
  const bijlage = get(
    ctx.db,
    `INSERT INTO afbeeldingen (taak_id, naam, bestand, type) VALUES (?, ?, ?, ?)
     ON CONFLICT (taak_id, naam) DO NOTHING RETURNING ${metadata}`,
    taak,
    bestand.naam,
    bestand.bytes,
    bestand.type,
  ) as Bijlage | undefined;
  if (!bijlage) throw invalid('die bestandsnaam is al in gebruik bij deze taak');
  logEvent(
    ctx,
    'taak.bijlage-opgeslagen',
    {
      project_id: Number(row.project_id),
      pagina_id: row.pagina_id as string | null,
      taak_id: taak,
    },
    { bijlage: bijlage.id },
  );
  return bijlage;
}

export function bewaarReactieAfbeelding(db: Db, reactie: number, bestand: Upload) {
  db.prepare('INSERT INTO afbeeldingen (reactie_id, naam, bestand, type) VALUES (?, ?, ?, ?)').run(
    reactie,
    bestand.naam,
    bestand.bytes,
    bestand.type,
  );
}

export function metReactieAfbeeldingen(
  db: Db,
  doel: 'taken' | 'paginas',
  id: string,
  reacties: Row[],
) {
  const kolom = doel === 'taken' ? 'taak_id' : 'pagina_id';
  const bestanden = all(
    db,
    `SELECT a.id, a.naam, length(a.bestand) AS bytes, a.type, a.reactie_id
     FROM afbeeldingen a JOIN reacties r ON r.id = a.reactie_id
     WHERE r.${kolom} = ? AND r.ingetrokken IS NULL`,
    id,
  );
  const perReactie = new Map(bestanden.map(({ reactie_id, ...bijlage }) => [reactie_id, bijlage]));
  return reacties.map((r) => {
    const afbeelding = perReactie.get(r.id);
    return afbeelding ? { ...r, afbeelding } : r;
  });
}

function afbeeldingResponse(row: Row | undefined, request: Request) {
  if (wantsPreview(request)) return previewResponse(row, request);
  if (!row) throw notFound('onbekende bijlage');
  const headers = bijlageHeaders(row.type as Bijlage['type']);
  headers.set('Content-Length', String(row.bytes));
  return new Response(request.method === 'HEAD' ? null : (row.bestand as Uint8Array<ArrayBuffer>), {
    headers,
  });
}

export function downloadTaakAfbeelding(db: Db, taak: string, bijlage: number, request: Request) {
  return afbeeldingResponse(
    get(
      db,
      `SELECT type, length(bestand) AS bytes, bestand FROM afbeeldingen WHERE taak_id = ? AND id = ?`,
      taak,
      bijlage,
    ),
    request,
  );
}

export function downloadReactieAfbeelding(
  db: Db,
  doel: 'taken' | 'paginas',
  id: string,
  reactie: number,
  request: Request,
) {
  const kolom = doel === 'taken' ? 'taak_id' : 'pagina_id';
  return afbeeldingResponse(
    get(
      db,
      `SELECT a.type, length(a.bestand) AS bytes, a.bestand FROM afbeeldingen a
     JOIN reacties r ON r.id = a.reactie_id WHERE r.${kolom} = ? AND r.id = ? AND r.ingetrokken IS NULL`,
      id,
      reactie,
    ),
    request,
  );
}

/** JSON remains the ordinary reaction contract. An image and the same JSON arrive together in multipart. */
export async function leesReactie<S extends z.ZodType>(
  c: Context,
  schema: S,
  eigenaar: boolean,
  metAfbeelding = true,
): Promise<{
  invoer: z.output<S>;
  afbeelding?: Upload;
}> {
  if (!/^multipart\/form-data\s*;/i.test(c.req.header('content-type') ?? ''))
    return { invoer: await body(c, schema) };
  if (!metAfbeelding)
    throw invalid('afbeeldingen kunnen alleen door een ingelogde gebruiker worden toegevoegd');
  await bodyLimit({
    maxSize: screenshotGrens(eigenaar) + 1024 * 1024,
    onError: () => {
      throw invalid('de afbeelding is te groot');
    },
  })(c, async () => {});
  const form = await c.req.raw.formData().catch(() => {
    throw invalid('het uploadformulier is ongeldig');
  });
  const [json, ...extra] = form.getAll('reactie');
  const [file, ...overig] = form.getAll('bestand');
  if (typeof json !== 'string' || extra.length || !(file instanceof File) || overig.length)
    throw invalid('stuur één reactie en één afbeelding');
  let invoer: unknown;
  try {
    invoer = JSON.parse(json);
  } catch {
    throw invalid('body is geen geldige JSON');
  }
  return { invoer: schema.parse(invoer), afbeelding: await leesAfbeelding(file, eigenaar) };
}

export function controleerAfbeelding(bestand: Upload | undefined, eigenaar: boolean) {
  if (bestand && bestand.bytes.length > screenshotGrens(eigenaar))
    throw invalid('de afbeelding is te groot');
}
