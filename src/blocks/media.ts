// What the media blocks (`samen:video`, `samen:afbeelding`) share: how a block names an
// attachment of its page, which attachments are images, and their styles. The stylesheet in
// `src/web/web.ts` takes `mediaCss` in, so block styles grow here and not in that file.

import { z } from 'zod';
import type { Bijlage } from '../opslag/bijlagen.ts';

/** An attachment id as a block writes it: the number of an attachment of the same page. */
export const bijlageId = z
  .string()
  .regex(/^[1-9]\d{0,15}$/, 'gebruik het nummer van de bijlage')
  .transform(Number)
  .pipe(z.number().int().positive());

export const isBeeld = (b: Bijlage) => b.type.startsWith('image/');

export const mediaCss = `
.blok-video, .blok-afbeelding { margin-inline: 0; }
.blok-video video { display: block; max-inline-size: 100%; max-block-size: 70vh; }
.blok-video figcaption, .blok-afbeelding figcaption { margin-block-start: 0.5rem; overflow-wrap: anywhere; }
.afbeelding-link { display: block; border-radius: 4px; }
.afbeelding-link img { display: block; inline-size: 100%; block-size: auto; }
.afbeelding-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.afbeelding-groot {
  display: flex; align-items: center; justify-content: flex-end; min-block-size: 44px;
  text-decoration: underline; font-size: 0.875rem; overflow-wrap: anywhere;
}
.afbeelding-link:hover .afbeelding-groot { text-decoration-thickness: 2px; }
.afbeelding-link:active .afbeelding-groot { color: var(--accent-donker); }
`;
