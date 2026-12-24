import { html } from 'hono/html';
import { z } from 'zod';
import { listBijlagen, type Bijlage } from '../opslag/bijlagen.ts';
import { bijlageId, isBeeld } from './media.ts';
import type { Blok } from './types.ts';

// An image attachment of the same page in the text (SAM-84): for a chart that does not fit
// `samen:staven`. The description is the text alternative and is required; the caption is
// optional. The image fills the column and links to the attachment, which opens inline.
const schema = z.strictObject({
  bijlage: bijlageId,
  beschrijving: z.string().trim().min(1).max(1000),
  bijschrift: z.string().trim().min(1).max(500).optional(),
});

const geldig = (bijlage: number, bestanden: readonly Bijlage[]) =>
  bestanden.some((b) => b.id === bijlage && isBeeld(b));

export const afbeelding: Blok<typeof schema> = {
  schema,
  controleer: ({ bijlage }, { db, pagina }) =>
    pagina && geldig(bijlage, listBijlagen(db, pagina))
      ? null
      : 'bijlage niet herkend. Gebruik een PNG-, WebP- of JPEG-afbeelding van deze pagina.',
  render: ({ bijlage, beschrijving, bijschrift }, lezer) => {
    const media = lezer.bijlagen;
    const kopij = lezer.toon.kopij;
    if (!media || !geldig(bijlage, media.bestanden))
      return html`<div class="blok blok-onbekend">
        <p class="meta">${kopij.tekst('imageAttachmentUnknown')}</p>
      </div>`;
    const src = `/${media.werk ? 'w' : media.prive ? 'c' : 'b'}/${media.pagina}/bijlagen/${bijlage}`;
    return html`<figure class="blok blok-afbeelding">
      <a class="afbeelding-link" href="${src}">
        <img src="${src}" alt="${beschrijving}" loading="lazy" decoding="async" />
        <span class="afbeelding-groot">${kopij.tekst('imageOpenLarge')}</span>
      </a>
      ${bijschrift ? html`<figcaption>${bijschrift}</figcaption>` : ''}
    </figure>`;
  },
};
