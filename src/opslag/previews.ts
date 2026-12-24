import sharp from 'sharp';
import { notFound } from '../errors.ts';

// A tile is at most 72 × 48 CSS pixels. Decode only a single frame, and keep
// the shared native image workers and their waiting input buffers bounded.
export const MAX_PREVIEW_INPUT = 10 * 1024 * 1024;
const MAX_PIXELS = 20_000_000;
const MAX_ACTIVE = 2;
const MAX_WAITING = 8;
let active = 0;
const waiting: (() => void)[] = [];
sharp.cache(false);
sharp.concurrency(1);

export function wantsPreview(request: Request): boolean {
  return new URL(request.url).searchParams.get('preview') === '1';
}

export async function makePreview(bytes: Uint8Array): Promise<Buffer<ArrayBuffer>> {
  if (bytes.length > MAX_PREVIEW_INPUT) throw notFound('geen kleine afbeelding beschikbaar');
  if (active < MAX_ACTIVE) active++;
  else {
    if (waiting.length >= MAX_WAITING) throw notFound('geen kleine afbeelding beschikbaar');
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await sharp(bytes, { limitInputPixels: MAX_PIXELS, pages: 1, failOn: 'warning' })
      .autoOrient()
      .resize(144, 96, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 75 })
      .timeout({ seconds: 3 })
      .toBuffer();
  } catch {
    // Existing uploads were checked for their file signature, not fully decoded.
    // Preserve their original download, even if a small variant cannot be made.
    throw notFound('geen kleine afbeelding beschikbaar');
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
