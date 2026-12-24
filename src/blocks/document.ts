import { html } from 'hono/html';
import { z } from 'zod';
import type { Blok } from './types.ts';

const kort = z.string().trim().min(1).max(160);
const tekst = z.string().refine((value) => value.trim().length > 0, 'Voeg Markdown-tekst toe.');
const tekstblok = z.strictObject({ titel: kort, tekst });

// The values on the same baseline are part of the list text. The meters are decorative.
const waarden = z
  .array(z.tuple([kort, z.number().min(0).max(1e12).multipleOf(0.001)]))
  .min(1)
  .max(20);
const grafiek = z.strictObject({
  titel: kort,
  eenheid: z.string().trim().min(1).max(40),
  bijschrift: z.string().trim().min(1).max(500),
  waarden: z
    .string()
    .transform((value, ctx): unknown => {
      try {
        return JSON.parse(value);
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: 'Gebruik een JSON-lijst met paren [label, getal].',
        });
        return z.NEVER;
      }
    })
    .pipe(waarden),
});

export const staven: Blok<typeof grafiek> = {
  schema: grafiek,
  render: ({ titel, eenheid, bijschrift, waarden }, { toon }) => {
    const maximum = Math.max(0, ...waarden.map(([, waarde]) => waarde)) || 1;
    const getal = new Intl.NumberFormat(toon.kopij.tag, { maximumFractionDigits: 3 });
    return html`<figure class="document-grafiek">
      <figcaption>
        <strong>${titel}</strong>
        <p>${bijschrift}</p>
      </figcaption>
      <ul role="list">
        ${waarden.map(
          ([label, waarde]) =>
            html`<li>
              <div class="grafiek-waarde">
                <span>${label}</span><strong>${getal.format(waarde)} ${eenheid}</strong>
              </div>
              <meter min="0" max="${maximum}" value="${waarde}" aria-hidden="true"></meter>
            </li>`,
        )}
      </ul>
    </figure>`;
  },
};

export const kanttekening: Blok<typeof tekstblok> = {
  schema: tekstblok,
  markdown: true,
  render: ({ titel, tekst }, _lezer, { markdown }) =>
    html`<aside class="document-kanttekening" aria-label="${titel}">
      <p><strong>${titel}</strong></p>
      ${markdown(tekst)}
    </aside>`,
};

export const details: Blok<typeof tekstblok> = {
  schema: tekstblok,
  markdown: true,
  render: ({ titel, tekst }, _lezer, { markdown }) =>
    html`<details class="document-details">
      <summary>${titel}</summary>
      ${markdown(tekst)}
    </details>`,
};

const leeg = z.strictObject({});

export const inhoudsopgave: Blok<typeof leeg> = {
  schema: leeg,
  render: (_input, _lezer, document) => document.inhoudsopgave,
};
