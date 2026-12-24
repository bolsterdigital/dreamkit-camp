import { html } from 'hono/html';
import { z } from 'zod';
import { listBijlagen, type Bijlage } from '../opslag/bijlagen.ts';
import { bijlageId as id, isBeeld } from './media.ts';
import type { Blok } from './types.ts';

const alternatief = z.string().trim().min(1).max(1000);
const schema = z
  .object({
    bijlage: id,
    poster: id.optional(),
    titel: alternatief.optional(),
    beschrijving: alternatief.optional(),
  })
  .strict()
  .refine(({ titel, beschrijving }) => titel || beschrijving, 'geef een titel of beschrijving');

function geldigeBijlagen(
  { bijlage, poster }: z.output<typeof schema>,
  bestanden: readonly Bijlage[],
) {
  return (
    bestanden.some((b) => b.id === bijlage && b.type === 'video/mp4') &&
    (poster === undefined || bestanden.some((b) => b.id === poster && isBeeld(b)))
  );
}

export const video: Blok<typeof schema> = {
  schema,
  controleer: (input, { db, pagina }) =>
    pagina && geldigeBijlagen(input, listBijlagen(db, pagina))
      ? null
      : 'video- of posterbijlage niet herkend. Gebruik een MP4 en eventueel een poster van deze pagina.',
  render: ({ bijlage, poster, titel, beschrijving }, lezer) => {
    const media = lezer.bijlagen;
    if (!media || !geldigeBijlagen({ bijlage, poster, titel, beschrijving }, media.bestanden)) {
      const kopij = lezer.toon.kopij;
      return html`<div class="blok blok-onbekend">
        <p class="meta">${kopij.tekst('videoAttachmentUnknown')}</p>
      </div>`;
    }
    const pad = `/${media.werk ? 'w' : 'b'}/${media.pagina}/bijlagen/`;
    return html`<figure class="blok blok-video">
      <video
        controls
        playsinline
        preload="metadata"
        aria-label="${titel ?? beschrijving}"
        src="${pad + bijlage}"
        ${poster === undefined ? '' : html`poster="${pad + poster}"`}
      ></video>
      <figcaption>
        ${titel && beschrijving ? html`<strong>${titel}</strong> ` : ''} ${beschrijving ?? titel}
      </figcaption>
    </figure>`;
  },
};
