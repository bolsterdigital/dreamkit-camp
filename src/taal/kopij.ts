import { html } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';
import { campTeksten } from './kopij-camp.ts';
import { verzoekTeksten } from './kopij-verzoeken.ts';
import { mailTeksten } from './kopij-mail.ts';
import type { Taal } from './profieltaal.ts';

type Vertalingen = readonly [nl: string, en: string, de: string, it: string];
export const campKopij = {
  ...campTeksten,
  ...mailTeksten,
  ...verzoekTeksten,
} as const satisfies Record<string, Vertalingen>;

export type KopijSleutel = keyof typeof campKopij;
type Bericht<K extends KopijSleutel> = (typeof campKopij)[K][0];
type ParametersVoor<S extends string, V> = S extends `${string}{0}${infer Rest}`
  ? [V, ...ParametersNaNul<Rest, V>]
  : [];
type ParametersNaNul<S extends string, V> = S extends `${string}{1}${infer Rest}`
  ? [V, ...ParametersNaEen<Rest, V>]
  : [];
type ParametersNaEen<S extends string, V> = S extends `${string}{2}${infer Rest}`
  ? [V, ...ParametersNaTwee<Rest, V>]
  : [];
type ParametersNaTwee<S extends string, V> = S extends `${string}{3}${string}` ? [V] : [];

const locale = {
  nl: ['nl-NL', 0],
  en: ['en-GB', 1],
  de: ['de-DE', 2],
  it: ['it-IT', 3],
} as const satisfies Record<Taal, readonly [string, number]>;

export const kopijVoor = (taal: Taal) => {
  const [tag, index] = locale[taal];
  return {
    taal,
    tag,
    tekst<K extends KopijSleutel>(
      sleutel: K,
      ...waarden: ParametersVoor<Bericht<K>, string | number>
    ) {
      return campKopij[sleutel][index].replace(/\{(\d+)\}/g, (_, i) => String(waarden[Number(i)]));
    },
    html<K extends KopijSleutel>(
      sleutel: K,
      ...waarden: ParametersVoor<
        Bericht<K>,
        string | number | HtmlEscapedString | Promise<HtmlEscapedString>
      >
    ) {
      const delen = campKopij[sleutel][index].split(/\{(\d+)\}/);
      const vasteTekst = delen.filter((_, i) => i % 2 === 0);
      const invoegingen = delen.filter((_, i) => i % 2 === 1).map((i) => waarden[Number(i)]);
      return html(vasteTekst as unknown as TemplateStringsArray, ...invoegingen);
    },
    datum(iso: string, options: Intl.DateTimeFormatOptions) {
      return new Intl.DateTimeFormat(tag, { timeZone: 'UTC', ...options }).format(new Date(iso));
    },
  };
};
