// What a reference to a page or task is, and how one looks that the reader may not open
// (SAM-124). Shared by the renderer, the API's masking (domein/verwijzingen.ts) and the pages.

/** A page (`b`) or task (`t`) a link points to. */
export type Verwijzing = { soort: 'b' | 't'; id: string };
/** How many characters the texts of one answer may still count together (SAM-138). */
export type Leesbudget = { over: number };
/** What one reader may open; `basis` is this site's own address. */
export type Zicht = {
  basis: string;
  leest(doel: Verwijzing): boolean;
  /** Shared by all that is read for one answer. Without it nothing is counted. */
  budget?: Leesbudget;
  /** The eigenaar, who may replace a text that is withheld from them (SAM-139). */
  eigenaar?: boolean;
};

/** The label of a reference whose title this reader may not see, as the API gives it. */
export const DICHT = '@niet beschikbaar';
/** A quote that holds such a reference, as the API gives it. */
export const CITAAT_DICHT = '(citaat met een niet-beschikbare verwijzing)';

/** Written like the editor does, so nothing in it can still lead elsewhere. */
const GEWOON = /^\/([bt])\/([0-9a-f]{7})(?:[?#]|$)/;
const PAD = /^\/([bt])\/([0-9a-f]{7})(?:\/|$)/;
/** Where a text can stand, by depth: an address without a leading slash starts from there. */
const PLEKKEN = ['/b/-', '/', '/b/-/-', '/b/-/-/-'];
const PLAATSHOUDER = new RegExp(`\\[${DICHT}\\]\\(/([bt])/([0-9a-f]{7})\\)`, 'g');

const alsDoel = (match: RegExpExecArray | null): Verwijzing | undefined =>
  match ? { soort: match[1] as 'b' | 't', id: match[2]! } : undefined;

/**
 * The page or task an address of a link ends up on, however it is written (SAM-135): resolved
 * like a browser does, with capitals, a missing scheme, `..` or a percent code, and read like the
 * server does, which decodes the path once and takes a double slash for one. An address of only
 * an id is a page or a task by where it stands; that is taken for a page. Without `basis` only
 * the plain form counts, which is all a placeholder has.
 */
export function doelVan(href: string, basis = ''): Verwijzing | undefined {
  const kort = basis && href.startsWith(basis + '/') ? href.slice(basis.length) : href;
  const gewoon = alsDoel(GEWOON.exec(kort));
  if (gewoon || !basis) return gewoon;
  const site = URL.parse(basis)?.host;
  for (const plek of PLEKKEN) {
    const url = URL.parse(href, basis + plek);
    // http is sent on to https.
    if (!url || url.host !== site || !/^https?:$/.test(url.protocol)) return undefined;
    const doel = alsDoel(PAD.exec(ontcijferd(url.pathname).replace(/\/{2,}/g, '/')));
    if (doel) return doel;
  }
  return undefined;
}

function ontcijferd(pad: string) {
  try {
    return decodeURI(pad);
  } catch {
    return pad;
  }
}

export const plaatshouder = ({ soort, id }: Verwijzing) => `[${DICHT}](/${soort}/${id})`;

export const vervangPlaatshouders = (tekst: string, door: (doel: Verwijzing) => string) =>
  tekst.replace(PLAATSHOUDER, (_, soort: 'b' | 't', id: string) => door({ soort, id }));

export const heeftPlaatshouder = (tekst: string) => tekst.search(PLAATSHOUDER) >= 0;

/** A masked text shown as it is, without Markdown: a placeholder reads as `label`. */
export const leesbareVerwijzingen = (tekst: string, label: string) =>
  vervangPlaatshouders(tekst, () => label);
