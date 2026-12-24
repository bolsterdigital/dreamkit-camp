import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { all, get, type Db, type Row } from './db.ts';
import { invalid, notFound } from '../errors.ts';
import { logEvent, type Ctx } from '../domein/events.ts';
import { isAvcMp4 } from './mp4.ts';
import { findPagina } from '../domein/paginas.ts';
import { makePreview, MAX_PREVIEW_INPUT, wantsPreview } from './previews.ts';

export const BIJLAGEN_PATH = '/paginas/:id/bijlagen';
export const BIJLAGE_PATH = BIJLAGEN_PATH + '/:bijlage';
export const BIJLAGEN_UPLOAD = `POST ${BIJLAGEN_PATH}`;
export const BIJLAGE_DOWNLOAD = `GET ${BIJLAGE_PATH}`;
export const SCREENSHOTS_PATH = '/paginas/:id/screenshots';
export const MAX_SCREENSHOTS = 5;
export const SCREENSHOT_MIB = { deelnemer: 4, eigenaar: 10 } as const;
const MiB = 1024 * 1024;
export const IMAGE_FORM_MAX = SCREENSHOT_MIB.eigenaar * MiB + MiB;
export const screenshotGrens = (eigenaar: boolean) =>
  SCREENSHOT_MIB[eigenaar ? 'eigenaar' : 'deelnemer'] * MiB;

const formaten = {
  pdf: { veld: 'pdf', grens: 10 * 1024 * 1024, naam: 'PDF', limiet: '10 MiB' },
  video: { veld: 'bestand', grens: 50 * 1024 * 1024, naam: 'MP4', limiet: '50 MiB' },
  poster: { veld: 'bestand', grens: 512 * 1024, naam: 'poster', limiet: '512 KiB' },
} as const;

type Bestandstype = 'application/pdf' | 'video/mp4' | 'image/webp' | 'image/jpeg' | 'image/png';
export type Upload = { naam: string; bytes: Buffer; type: Bestandstype };
export type Bijlage = { id: number; naam: string; bytes: number; type: Bestandstype };

type UploadSoort = keyof typeof formaten | 'screenshot';

function bestandstype(soort: UploadSoort, naam: string, bytes: Buffer): Bestandstype {
  if (soort === 'pdf') {
    if (!/^.+\.pdf$/i.test(naam))
      throw invalid('geef de PDF een geldige bestandsnaam van hooguit 180 tekens');
    if (!/^%PDF-[12]\.\d[\r\n]/.test(bytes.toString('latin1', 0, 9)))
      throw invalid('dit bestand heeft geen geldige PDF-header');
    return 'application/pdf';
  }
  if (soort === 'video') {
    if (!/^.+\.mp4$/i.test(naam) || !isAvcMp4(bytes))
      throw invalid('kies een geldig MP4-bestand met H.264 en eventueel AAC');
    return 'video/mp4';
  }
  if (
    soort === 'screenshot' &&
    /^.+\.png$/i.test(naam) &&
    bytes.length >= 45 &&
    bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')) &&
    bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))
  )
    return 'image/png';
  if (
    /^.+\.webp$/i.test(naam) &&
    bytes.length >= 20 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.readUInt32LE(4) === bytes.length - 8 &&
    /^WEBPVP8[ LX]$/.test(bytes.toString('latin1', 8, 16))
  )
    return 'image/webp';
  if (
    /^.+\.jpe?g$/i.test(naam) &&
    bytes.length >= 5 &&
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) &&
    bytes.readUInt16BE(bytes.length - 2) === 0xffd9
  )
    return 'image/jpeg';
  throw invalid(
    soort === 'screenshot'
      ? 'kies een geldige PNG-, JPEG- of WebP-afbeelding'
      : 'kies een geldige WebP- of JPEG-poster',
  );
}

export function leesBijlage(c: Context): Promise<Upload> {
  const soort = c.req.query('soort') ?? 'pdf';
  if (soort !== 'pdf' && soort !== 'video' && soort !== 'poster')
    throw invalid('kies pdf, video of poster als soort bijlage');
  return leesBestand(c, soort, formaten[soort]);
}

export function leesScreenshot(c: Context, eigenaar: boolean): Promise<Upload> {
  const max = SCREENSHOT_MIB[eigenaar ? 'eigenaar' : 'deelnemer'];
  return leesBestand(c, 'screenshot', {
    veld: 'bestand',
    naam: 'afbeelding',
    grens: screenshotGrens(eigenaar),
    limiet: `${max} MiB`,
  });
}

async function leesBestand(
  c: Context,
  soort: UploadSoort,
  formaat: { veld: string; naam: string; grens: number; limiet: string },
): Promise<Upload> {
  const teGroot = () => invalid(`de ${formaat.naam} is te groot: hooguit ${formaat.limiet}`);
  if (!/^multipart\/form-data\s*;/i.test(c.req.header('content-type') ?? ''))
    throw invalid(`stuur één ${formaat.naam} in het formulierveld ${formaat.veld}`);

  await bodyLimit({
    maxSize: formaat.grens + 16 * 1024,
    onError: () => {
      throw teGroot();
    },
  })(c, async () => {});
  const form = await c.req.raw.formData().catch(() => {
    throw invalid('het uploadformulier is ongeldig');
  });
  const [file, ...overig] = form.getAll(formaat.veld);
  if (!(file instanceof File) || overig.length)
    throw invalid(`kies één ${formaat.naam} om toe te voegen`);
  return leesFile(file, soort, formaat);
}

export function leesAfbeelding(file: File, eigenaar: boolean) {
  return leesFile(file, 'screenshot', {
    naam: 'afbeelding',
    grens: screenshotGrens(eigenaar),
    limiet: `${SCREENSHOT_MIB[eigenaar ? 'eigenaar' : 'deelnemer']} MiB`,
  });
}

async function leesFile(
  file: File,
  soort: UploadSoort,
  formaat: { naam: string; grens: number; limiet: string },
): Promise<Upload> {
  if (file.size > formaat.grens)
    throw invalid(`de ${formaat.naam} is te groot: hooguit ${formaat.limiet}`);
  const naam = file.name.normalize('NFC').trim();
  if (!naam || naam.length > 180 || /[/\\\p{Cc}\p{Cf}]/u.test(naam))
    throw invalid(`geef de ${formaat.naam} een geldige bestandsnaam van hooguit 180 tekens`);
  const bytes = Buffer.from(await file.arrayBuffer());
  return { naam, bytes, type: bestandstype(soort, naam, bytes) };
}

// Keep the original blob column so existing PDF reads survive a rolling deployment.
const metadata = 'id, naam, length(pdf) AS bytes, type';
export function listBijlagen(db: Db, pagina: string): Bijlage[] {
  return all(
    db,
    `SELECT ${metadata} FROM pagina_bijlagen WHERE pagina_id = ? ORDER BY id`,
    pagina,
  ) as Bijlage[];
}

export function bewaarBijlage(
  ctx: Ctx,
  pagina: string,
  { naam, bytes, type }: Upload,
  screenshot = false,
): Bijlage {
  const page = findPagina(ctx.db, pagina);
  if ((screenshot || page.soort === 'verzoek') && type.startsWith('image/')) {
    const beelden = listBijlagen(ctx.db, pagina).filter(({ type }) => type.startsWith('image/'));
    if (beelden.length >= MAX_SCREENSHOTS && (screenshot || !beelden.some((b) => b.naam === naam)))
      throw invalid(`voeg hooguit ${MAX_SCREENSHOTS} afbeeldingen toe per pagina`);
  }
  const bijlage = get(
    ctx.db,
    `INSERT INTO pagina_bijlagen (pagina_id, naam, pdf, type) VALUES (?, ?, ?, ?)
     ON CONFLICT (pagina_id, naam) DO UPDATE SET pdf = excluded.pdf
     WHERE pagina_bijlagen.type = excluded.type AND NOT ?
     RETURNING ${metadata}`,
    pagina,
    naam,
    bytes,
    type,
    screenshot ? 1 : 0,
  ) as Bijlage | undefined;
  if (!bijlage)
    throw invalid(
      screenshot
        ? 'die bestandsnaam is al in gebruik bij deze pagina'
        : 'die bestandsnaam is al in gebruik voor een ander bestandstype',
    );
  logEvent(
    ctx,
    'pagina.bijlage-opgeslagen',
    { project_id: Number(page.project_id), pagina_id: pagina },
    { bijlage: bijlage.id },
  );
  return bijlage;
}

function byteBereik(header: string, lengte: number): [number, number] | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const eind = lengte - 1;
  if (!match[1]) {
    const aantal = Number(match[2]);
    return aantal > 0 ? [Math.max(0, lengte - aantal), eind] : null;
  }
  const vanaf = Number(match[1]);
  const tot = match[2] ? Math.min(Number(match[2]), eind) : eind;
  return vanaf <= tot ? [vanaf, tot] : null;
}

// A link to a PDF or MP4 downloads the file. Under the sandbox CSP a browser that
// navigates to an MP4 builds a media document it cannot play: Chrome blocks the
// bytes for the opaque origin, WebKit blocks the scripts of its controls. Media
// elements on the page ignore Content-Disposition. Posters still open inline.
const downloadnamen: Partial<Record<Bestandstype, string>> = {
  'application/pdf': 'bijlage.pdf',
  'video/mp4': 'bijlage.mp4',
};

export function downloadBijlage(db: Db, pagina: string, id: number, verzoek: Request) {
  if (wantsPreview(verzoek)) {
    const row = get(
      db,
      `SELECT type, pdf AS bestand FROM pagina_bijlagen
       WHERE pagina_id = ? AND id = ? AND type IN ('image/png', 'image/jpeg', 'image/webp')
         AND length(pdf) <= ?`,
      pagina,
      id,
      MAX_PREVIEW_INPUT,
    );
    return previewResponse(row, verzoek);
  }
  // Keep the metadata and the bytes on the same snapshot if another process replaces a file.
  db.exec('BEGIN');
  try {
    const bijlage = get(
      db,
      `SELECT ${metadata} FROM pagina_bijlagen WHERE pagina_id = ? AND id = ?`,
      pagina,
      id,
    ) as Bijlage | undefined;
    if (!bijlage) throw notFound('onbekende bijlage');
    const { type, bytes, naam } = bijlage;
    const headers = bijlageHeaders(type);
    let begin = 0;
    let lengte = bytes;
    let status = 200;
    const download = downloadnamen[type];
    if (download) {
      const encoded = encodeURIComponent(naam).replace(
        /['()*]/g,
        (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
      );
      headers.set(
        'Content-Disposition',
        `attachment; filename="${download}"; filename*=UTF-8''${encoded}`,
      );
    }
    if (type === 'video/mp4') {
      headers.set('Accept-Ranges', 'bytes');
      const range =
        verzoek.method === 'GET' &&
        !verzoek.headers.has('If-Range') &&
        verzoek.headers.get('Range');
      if (range) {
        const bereik = byteBereik(range, bytes);
        if (!bereik) {
          headers.set('Content-Range', `bytes */${bytes}`);
          headers.set('Content-Length', '0');
          return new Response(null, { status: 416, headers });
        }
        const [vanaf, tot] = bereik;
        begin = vanaf;
        lengte = tot - vanaf + 1;
        status = 206;
        headers.set('Content-Range', `bytes ${vanaf}-${tot}/${bytes}`);
      }
    }
    headers.set('Content-Length', String(lengte));
    const row =
      verzoek.method === 'HEAD'
        ? undefined
        : get(
            db,
            'SELECT substr(pdf, ?, ?) AS deel FROM pagina_bijlagen WHERE pagina_id = ? AND id = ?',
            begin + 1,
            lengte,
            pagina,
            id,
          );
    return new Response(row ? (row.deel as Uint8Array<ArrayBuffer>) : null, { status, headers });
  } finally {
    db.exec('COMMIT');
  }
}

export function bijlageHeaders(type: Bestandstype): Headers {
  return new Headers({
    'Content-Type': type,
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': 'sandbox',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
}

export async function previewResponse(row: Row | undefined, request: Request): Promise<Response> {
  if (!row || !['image/png', 'image/jpeg', 'image/webp'].includes(String(row.type)))
    throw notFound('onbekende bijlage');
  const preview = await makePreview(row.bestand as Uint8Array);
  const headers = bijlageHeaders('image/webp');
  headers.set('Content-Length', String(preview.length));
  return new Response(request.method === 'HEAD' ? null : preview, { headers });
}
