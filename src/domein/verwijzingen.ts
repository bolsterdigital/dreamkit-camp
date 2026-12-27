// References to a page or task the reader may not open (SAM-124). The editor writes a reference
// as an ordinary link with the title of that moment, `[@Titel](/b/<id>)`, so a page that is later
// shared with a few people lives on by name in every text that already pointed to it. What leaves
// the API therefore depends on the reader: a reference to something they may not read goes out as
// one fixed placeholder without the title. The id stays in it, like in a `samen:taak` block, so
// that whoever edits the text can save it: `herstelVerwijzingen` puts the stored reference back.
//
// The rule is the one for opening the target itself, with one answer for hidden, unknown and
// another project's, so a reference is no existence oracle.

import { get, type Db } from '../opslag/db.ts';
import { TEXT_MAX } from '../api/bodies.ts';
import {
  adresVan,
  leesTekst,
  type Definitie,
  type TekstLezing,
  type VerwijzingToken,
} from '../blocks/markdown.ts';
import { bronKaart, genormaliseerd, lui, stukkenKaart, type Plek } from '../blocks/plek.ts';
import {
  doelVan,
  leesbareVerwijzingen,
  plaatshouder,
  vervangPlaatshouders,
  type Leesbudget,
  type Verwijzing,
  type Zicht,
} from '../blocks/verwijzing.ts';
import { publiekSql } from './publiek.ts';
import { invalid } from '../errors.ts';

export type { Zicht } from '../blocks/verwijzing.ts';

type Rolvraag = (project: number) => 'deelnemer' | 'beheerder' | 'projecttoken' | undefined;

/** What this reader may open, asked at the moment a reference is met. */
export function zichtVan(
  db: Db,
  basis: string,
  lezer: number | null,
  rolIn: Rolvraag = (project) => rolVan(db, lezer, project),
  budget: Leesbudget = leesbudget(),
): Zicht {
  return {
    basis,
    budget,
    leest: ({ soort, id }) => {
      const row = get(
        db,
        `SELECT ${soort === 'b' ? 'b' : 't'}.project_id, b.status
         FROM ${soort === 'b' ? 'paginas b' : 'taken t LEFT JOIN paginas b ON b.id = t.pagina_id'}
         WHERE ${soort === 'b' ? 'b' : 't'}.id = ? AND ${publiekSql('b', '?')}`,
        id,
        lezer,
      );
      const rol = row && rolIn(Number(row.project_id));
      return !!rol && (rol !== 'deelnemer' || row.status !== 'concept');
    },
  };
}

function rolVan(db: Db, persoon: number | null, project: number) {
  if (persoon === null) return undefined;
  if (get(db, 'SELECT 1 FROM personen WHERE id = ? AND eigenaar = 1', persoon)) return 'beheerder';
  return get(
    db,
    'SELECT rol FROM lidmaatschappen WHERE persoon_id = ? AND project_id = ?',
    persoon,
    project,
  )?.rol as ReturnType<Rolvraag>;
}

/** For a text whose hidden reference cannot be located in the source: nothing of it goes out. */
const ACHTERGEHOUDEN = '(tekst met een niet-beschikbare verwijzing)';
/** For a text beyond the budget of its answer. Said before it is read, so it tells nothing. */
const NIET_GETOOND = '(tekst niet getoond: hier staat te veel tekst bij elkaar)';
/** Without one of these there is no link or definition with an address of its own. */
const HEEFT_ADRES = /\][(:]/;
const TEKEN = /[0-9a-f]|&#?\w{1,31};/.source;
/**
 * Where an address or a part of one starts, seven characters that can be an id, each as itself,
 * as an entity or as a percent code. The parser and `doelVan` say what it is.
 */
const HEEFT_ID = new RegExp(
  String.raw`(?:[/:;]|\][(:][\s>]*<?)(?:${TEKEN}|(?:\\?%|&#?\w{1,31};)(?:${TEKEN}){2}){7}(?![0-9A-Za-z])`,
);
const mogelijk = (source: string) => HEEFT_ADRES.test(source) && HEEFT_ID.test(source);

/**
 * What one text may cost whoever reads or saves it (SAM-136). A link, a definition, a line that
 * looks like one and a place where a copy can start each take a bracket, so their number bounds
 * all the searching below. Above it a text with a hidden reference is withheld without a search.
 */
export const MAX_HAKEN = 2000;
/**
 * A long title comes back for each placeholder, so a restored text can outgrow what was sent.
 * What is stored that way is read as often as any other text, and gets no more room.
 */
export const MAX_HERSTELD = TEXT_MAX;
/**
 * What the texts with a possible reference in one answer may count together, in characters
 * (SAM-138). The parser has no bound of its own, and nobody else is served while it reads. The
 * largest answer in production held 87,000 (26 December 2026).
 */
export const LEESBUDGET = 4 * TEXT_MAX;
export const leesbudget = (): Leesbudget => ({ over: LEESBUDGET });
const teVeelHaken = (source: string) => {
  let aantal = 0;
  for (const _ of source.matchAll(/[[\]]/g)) if (++aantal > MAX_HAKEN) return true;
  return false;
};

type Origineel = Verwijzing & { bron: string };
/** The shape of a hidden reference; `los` when only a definition makes it a link. */
type Bron = { doel: Verwijzing; raw: string; los?: boolean };

/** Backslashes before a pipe, and a line break with the marks and indent after it. */
const VORM = /(?<!\\)\\+\||(?:\r\n?|\n)[ \t>]*/g;

/**
 * One shape for a link as it stands in the source and as the parser gives it: a parser drops
 * quote marks and indents after a line break, and in a table the backslash before a pipe. Where
 * it does depends on the place, so all searching and comparing goes by this shape.
 */
const gelijkvormig = (s: string) => s.replace(VORM, (deel) => (deel.endsWith('|') ? '|' : '\n'));

/** A source in that shape, and the place in the source of a character in it. */
function inVorm(source: string) {
  const tekst = genormaliseerd(source);
  const terug = bronKaart(source);
  const kaart = stukkenKaart();
  let weg = 0;
  for (const { 0: deel, index } of tekst.matchAll(VORM)) {
    if (deel.length === 1) continue;
    // Of the backslashes the pipe stays, of a line break with its marks the break.
    if (deel.endsWith('|')) kaart.vanaf(index - weg, index + deel.length - 1);
    else kaart.vanaf(index - weg + 1, index + deel.length);
    weg += deel.length - 1;
  }
  return { vorm: gelijkvormig(tekst), plek: (index: number) => terug(kaart.plek(index))! };
}

/** Where the text of a link or image can start. */
const BEGIN = /!(?=\[)|\[/g;

/** Finds which of these texts stand at a place, the longest first. */
function zoeker(teksten: Iterable<string>) {
  const lijst = [...new Set(teksten)].sort();
  const langste = lijst.reduce((max, { length }) => Math.max(max, length), 0);
  // Per text the longest other one it starts with. Whatever stands at a place starts with the
  // last text that does not sort after it, or with one of those.
  const korter: number[] = [];
  for (const [i, tekst] of lijst.entries()) {
    let j = i - 1;
    while (j >= 0 && !tekst.startsWith(lijst[j]!)) j = korter[j]!;
    korter.push(j);
  }
  return (bron: string, van: number): string[] => {
    const hier = bron.slice(van, van + langste);
    let onder = 0;
    let boven = lijst.length;
    while (onder < boven) {
      const midden = (onder + boven) >> 1;
      if (lijst[midden]! <= hier) onder = midden + 1;
      else boven = midden;
    }
    const gevonden: string[] = [];
    for (let i = onder - 1; i >= 0; i = korter[i]!)
      if (hier.startsWith(lijst[i]!)) gevonden.push(lijst[i]!);
    return gevonden;
  };
}

/** What the mask puts in place of a reference, and what it takes for one of its own. */
type Vorm = {
  schrijf: (doel: Verwijzing) => string;
  eigen: (raw: string, doel: Verwijzing) => boolean;
};
const GEWOON: Vorm = { schrijf: plaatshouder, eigen: (raw, doel) => raw === plaatshouder(doel) };

/** The target of an address when this reader may not open it. Asks once per target. */
function dichtVoor(zicht: Zicht) {
  const leest = new Map<string, boolean>();
  return (href: string) => {
    const doel = doelVan(href, zicht.basis);
    if (!doel) return undefined;
    const sleutel = pad(doel);
    if (!leest.has(sleutel)) leest.set(sleutel, zicht.leest(doel));
    return leest.get(sleutel) ? undefined : doel;
  };
}

/** Per shape of a hidden reference its target. */
type Verborgen = Map<string, Verwijzing>;

/** The ways a text is read; one when a page reads it like a comment. */
const WIJZEN = ['reactie', 'pagina'] as const;
const wijzenVan = (...lezingen: TekstLezing[]) =>
  lezingen.some(({ reactie, pagina }) => reactie !== pagina) ? WIJZEN : WIJZEN.slice(0, 1);

/** Reads each text once, for work that comes back to it. */
function onthoudLezing() {
  const gelezen = new Map<string, TekstLezing>();
  return (source: string) => {
    const lezing = gelezen.get(source) ?? leesTekst(source);
    gelezen.set(source, lezing);
    return lezing;
  };
}

/**
 * The references in a text, and the hidden ones among them. A comment and a page read a text
 * differently, and a link for either of them is one to mask. `botst` when the shape of a hidden
 * one is also read with another target, so that a copy in the source does not say which of them
 * it is.
 */
function weeg(
  lezing: TekstLezing,
  basis: string,
  dicht: (href: string) => Verwijzing | undefined,
  eigen: Vorm['eigen'],
) {
  const doelen = new Map<string, Set<string>>();
  const verborgen: Verborgen = new Map();
  const tokens = wijzenVan(lezing).flatMap((wijze) =>
    lezing[wijze].map((token) => {
      const doel = doelVan(token.href, basis);
      const raw = gelijkvormig(token.raw);
      doelen.set(raw, (doelen.get(raw) ?? new Set()).add(doel ? pad(doel) : token.href));
      const gesloten = doel && !eigen(token.raw, doel) ? dicht(token.href) : undefined;
      if (gesloten) verborgen.set(raw, gesloten);
      return { token, dicht: gesloten };
    }),
  );
  const botst = [...doelen].some(([link, van]) =>
    delen(link).some((deel) => {
      const doel = verborgen.get(deel);
      return doel !== undefined && (van.size > 1 || !van.has(pad(doel)));
    }),
  );
  return { tokens, verborgen, botst };
}

const pad = ({ soort, id }: Verwijzing) => `/${soort}/${id}`;

/**
 * A link and what could be one by itself at its start or end: `[a]` is a link by its definition,
 * and also stands in `![a]`, `[a][1]`, `[a](…)` and `[x][a]`.
 */
const delen = (link: string) => [
  link,
  ...[...link.matchAll(/\]/g)].flatMap(({ index }) => [
    link.slice(0, index + 1),
    link.slice(link.startsWith('!') ? 1 : 0, index + 1),
    link.slice(index + 1),
  ]),
];

type Gemaskeerd = {
  tekst: string;
  originelen: Origineel[];
  /** Each hidden reference, also one inside another, which has no placeholder of its own. */
  bronnen: Bron[];
};

/**
 * `[label][1]` as an inline link, an image as an image: its definition does not leave the text
 * it stands in.
 */
const alsInline = (raw: string, { soort, id }: Verwijzing) => {
  const label = /^(!?\[[\s\S]*?\])(?:\[[^\]]*\])?$/.exec(raw)?.[1];
  return label === undefined ? undefined : `${label}(/${soort}/${id})`;
};

/** A part of the source that goes: for a reference to `doel`, or with nothing in its place. */
type Stuk = Plek & { doel?: Verwijzing; kopie?: boolean };

/**
 * These parts in the order of the text, without those inside another. Undefined when one starts
 * in another and ends outside it, or when a copy has something in it that was read: then there
 * is no telling which of the two to replace.
 */
function losVanElkaar(stukken: Stuk[]): Stuk[] | undefined {
  const uit: Stuk[] = [];
  const volgorde = stukken.sort(
    (a, b) => a.van - b.van || b.tot - a.tot || Number(!!a.kopie) - Number(!!b.kopie),
  );
  for (const stuk of volgorde) {
    const vorig = uit.at(-1);
    if (!vorig || stuk.van >= vorig.tot) uit.push(stuk);
    else if (stuk.tot > vorig.tot || (vorig.kopie && !stuk.kopie)) return undefined;
  }
  return uit;
}

/** The whole lines a definition stands on, or undefined when something else starts there. */
function eigenRegels(source: string, { van, tot }: Plek): Plek | undefined {
  let begin = van;
  while (begin && ' \t>'.includes(source[begin - 1]!)) begin--;
  return begin === 0 || '\r\n'.includes(source[begin - 1]!) ? { van: begin, tot } : undefined;
}

/** A line that looks like a definition, with its address. */
const ALS_DEFINITIE =
  /^[ \t>]*\[(?:\\.|[^\]\\])+\]:\s*(\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/gm;

/**
 * What to replace in a text: each hidden reference and definition at the place where it was
 * read, and each copy of one elsewhere, like in code. Undefined when a place is not known, or
 * cannot be replaced without touching something else that was read.
 */
function teVervangen(
  source: string,
  tokens: { token: VerwijzingToken; dicht?: Verwijzing | undefined }[],
  definities: { plek: Plek | undefined; raw: string; dicht?: Verwijzing | undefined }[],
  verborgen: Verborgen,
  basis: string,
): Stuk[] | undefined {
  const stukken: Stuk[] = [];
  for (const { token, dicht } of tokens) {
    if (!dicht) continue;
    const plek = token.plek();
    if (!plek) return undefined;
    stukken.push({ ...plek, doel: dicht });
  }
  const ids = new Set([...verborgen.values()].map(pad));
  const raws = new Set<string>();
  for (const { plek, raw, dicht } of definities) {
    if (!plek) return undefined;
    if (!dicht) continue;
    // In a list item it does not start the line, and without it the item is another text.
    const regels = eigenRegels(source, plek);
    if (!regels) return undefined;
    stukken.push(regels);
    ids.add(pad(dicht));
    raws.add(gelijkvormig(raw).trimEnd());
  }
  // A line that only looks like a definition of a hidden target. In one that was read, like in
  // its title, no line goes by itself.
  let vanaf = 0;
  const gelezen = definities.map(({ plek }) => plek!).sort((a, b) => a.van - b.van);
  for (const { van, tot } of [...gelezen, { van: source.length, tot: 0 }]) {
    for (const { 0: regel, 1: adres, index } of source.slice(vanaf, van).matchAll(ALS_DEFINITIE)) {
      const begin = vanaf + index;
      if (begin && !'\r\n'.includes(source[begin - 1]!)) continue;
      const doel = doelVan(adresVan(adres!), basis);
      if (
        !(doel && ids.has(pad(doel))) &&
        !adres!.match(/\/[bt]\/[0-9a-f]{7}/g)?.some((id) => ids.has(id))
      )
        continue;
      stukken.push({ van: begin, tot: begin + regel.length, kopie: true });
    }
    vanaf = tot;
  }

  const zoekLink = zoeker(verborgen.keys());
  const zoekDefinitie = zoeker(raws);
  const { vorm, plek } = inVorm(source);
  const regeleinde = /[ \t]*(?:\n|$)/y;
  for (const { index } of vorm.matchAll(BEGIN)) {
    // Without a title it can also be the start of another one, which goes on with its own.
    const definitie = zoekDefinitie(vorm, index).find((raw) => {
      if (/["')]$/.test(raw)) return true;
      regeleinde.lastIndex = index + raw.length;
      return regeleinde.test(vorm);
    });
    const raw = definitie ?? zoekLink(vorm, index)[0];
    if (raw === undefined) continue;
    const hier = { van: plek(index), tot: plek(index + raw.length - 1) + 1 };
    if (definitie) stukken.push({ ...(eigenRegels(source, hier) ?? hier), kopie: true });
    else stukken.push({ ...hier, doel: verborgen.get(raw)!, kopie: true });
  }
  return losVanElkaar(stukken);
}

/** The text with these parts replaced, and per part how far what follows it has moved. */
function vervang(
  source: string,
  stukken: Stuk[],
  door: (doel: Verwijzing, bron: string) => string,
) {
  let tekst = '';
  let vanaf = 0;
  const schuif: number[] = [];
  for (const { van, tot, doel } of stukken) {
    tekst += source.slice(vanaf, van);
    if (doel) tekst += door(doel, source.slice(van, tot));
    vanaf = tot;
    schuif.push(tekst.length - tot);
  }
  return { tekst: tekst + source.slice(vanaf), schuif };
}

/** A link, image or definition as it was read, with its place. */
type Gelezen = { href: string; raw: string; plek: Plek | undefined };
const metPlek = ({ href, raw, plek }: Definitie): Gelezen => ({ href, raw, plek: plek() });

/**
 * Whether what was not replaced is read again at its own place with its own target, and nothing
 * else but what `isEigen` knows. A copy that took a part of a link along, or a definition that
 * no longer is one, shows here.
 */
function blijftGelezen(stukken: Stuk[], schuif: number[]) {
  /** The first part that ends after this place. */
  const stukNa = (plek: number) => {
    let onder = 0;
    let boven = stukken.length;
    while (onder < boven) {
      const midden = (onder + boven) >> 1;
      if (stukken[midden]!.tot <= plek) onder = midden + 1;
      else boven = midden;
    }
    return onder;
  };
  return (voor: Gelezen[], na: Gelezen[], isEigen: (token: Gelezen) => boolean): boolean => {
    const verwacht = new Map<string, 'zeker' | 'misschien'>();
    for (const { href, plek } of voor) {
      if (!plek) return false;
      const eerste = stukNa(plek.van);
      const stuk = stukken[eerste];
      if (stuk && stuk.van <= plek.van) {
        if (stuk.kopie || stuk.tot < plek.tot) return false;
        continue;
      }
      // A link around a hidden image is none around its placeholder: no link stands in a link.
      let binnen = false;
      for (let i = eerste; !binnen && i < stukken.length && stukken[i]!.van < plek.tot; i++)
        binnen = !stukken[i]!.kopie;
      const van = plek.van + (schuif[eerste - 1] ?? 0);
      verwacht.set(`${van} ${href}`, binnen ? 'misschien' : 'zeker');
    }
    for (const token of na)
      if (!verwacht.delete(`${token.plek?.van} ${token.href}`) && !isEigen(token)) return false;
    return ![...verwacht.values()].includes('zeker');
  };
}

function maskeer(
  source: string,
  zicht: Zicht,
  { schrijf, eigen } = GEWOON,
  lees = leesTekst,
): Gemaskeerd {
  const originelen: Origineel[] = [];
  if (!mogelijk(source)) return { tekst: source, originelen, bronnen: [] };
  const dicht = dichtVoor(zicht);
  const lezing = lees(source);
  if (teVeelHaken(source)) {
    const verborgen =
      wijzenVan(lezing).some((wijze) =>
        lezing[wijze].some(({ href, raw }) => {
          const doel = dicht(href);
          return doel && !eigen(raw, doel);
        }),
      ) || lezing.definities.some(({ href }) => dicht(href));
    return { tekst: verborgen ? ACHTERGEHOUDEN : source, originelen, bronnen: [] };
  }
  const { tokens, verborgen, botst } = weeg(lezing, zicht.basis, dicht, eigen);
  // `[label]: /b/<id> "title"` names the target of a reference-style link; the link itself
  // becomes an inline placeholder, so the definition only still holds the title. The parser
  // says what is one, also where no link uses it.
  const gelezen = lezing.definities.map((token) => ({ token, dicht: dicht(token.href) }));
  if (!verborgen.size && !gelezen.some((definitie) => definitie.dicht))
    return { tekst: source, originelen, bronnen: [] };
  const bronnen = [...verborgen].flatMap(([raw, doel]): Bron[] => {
    const inline = alsInline(raw, doel);
    return inline === undefined
      ? [{ doel, raw }]
      : [
          { doel, raw: inline },
          { doel, raw, los: true },
        ];
  });
  const achtergehouden = { tekst: ACHTERGEHOUDEN, originelen, bronnen };
  const definities = gelezen.map(({ token, dicht }) => ({ ...metPlek(token), dicht }));
  const stukken = botst
    ? undefined
    : teVervangen(source, tokens, definities, verborgen, zicht.basis);
  if (!stukken) return achtergehouden;

  const { tekst, schuif } = vervang(source, stukken, (doel, bron) => {
    originelen.push({ ...doel, bron: alsInline(bron, doel) ?? bron });
    return schrijf(doel);
  });
  const blijft = blijftGelezen(stukken, schuif);
  const na = lees(tekst);
  const klopt =
    wijzenVan(lezing, na).every((wijze) =>
      blijft(lezing[wijze].map(metPlek), na[wijze].map(metPlek), ({ href, raw }) => {
        const doel = doelVan(href, zicht.basis);
        return !!doel && eigen(raw, doel);
      }),
    ) && blijft(definities, na.definities.map(metPlek), () => false);
  return klopt ? { tekst, originelen, bronnen } : achtergehouden;
}

/**
 * Whether one of these source texts stands somewhere without being a link or image there: in
 * code, in a bare address. Nobody is asked what they may read. Such a copy can be masked for
 * the writer, by the same link elsewhere or by a longer hidden one around it, and not for
 * somebody else. So each place where one stands has to be read as a link to its target.
 */
function heeftKopie(source: string, bronnen: Bron[], basis: string, lees = leesTekst): boolean {
  const perRaw = new Map<string, Bron[]>();
  for (const bron of bronnen) perRaw.set(bron.raw, [...(perRaw.get(bron.raw) ?? []), bron]);
  const zoek = zoeker(perRaw.keys());
  const { vorm, plek } = inVorm(source);
  /** Whether this text has its address in it, however that is written. */
  const metAdres = (raw: string, naar: string) =>
    raw.includes(naar) ||
    leesTekst(raw).reactie.some((token) => {
      const doel = token.raw === raw && doelVan(token.href, basis);
      return doel && pad(doel) === naar;
    });
  // By target and end: `[a](…)` is also read where `![a](…)` is.
  const links = lui(() => {
    const begin = new Map<string, number>();
    const lezing = lees(source);
    for (const wijze of wijzenVan(lezing))
      for (const token of lezing[wijze]) {
        const doel = doelVan(token.href, basis);
        const hier = doel && token.plek();
        if (!hier) continue;
        const sleutel = `${pad(doel)} ${hier.tot}`;
        begin.set(sleutel, Math.min(begin.get(sleutel) ?? Infinity, hier.van));
      }
    return begin;
  });
  for (const { index } of vorm.matchAll(BEGIN))
    for (const raw of zoek(vorm, index))
      for (const { doel, los } of perRaw.get(raw)!) {
        const eind = index + raw.length;
        const naar = pad(doel);
        // Not a link without its definition. The inline form of the same label is.
        if (los || !metAdres(raw, naar)) {
          if (!vorm.startsWith(`(${naar})`, eind)) return true;
        } else if (!(links().get(`${naar} ${plek(eind - 1) + 1}`)! <= plek(index))) return true;
      }
  return false;
}

/**
 * A text as this reader may see it. One that no longer fits the budget of the answer is not
 * read, whatever is in it; a shorter one after it still can be.
 */
export function maskeerVerwijzingen(source: string, zicht: Zicht): string {
  const { budget } = zicht;
  if (budget && mogelijk(source)) {
    if (source.length > budget.over) return NIET_GETOOND;
    budget.over -= source.length;
  }
  return maskeer(source, zicht).tekst;
}

/** The start of a comment. Cut after masking: half a link no longer says where it points. */
export const fragment = (tekst: string, zicht: Zicht | undefined, max = 160) =>
  (zicht ? maskeerVerwijzingen(tekst, zicht) : tekst).slice(0, max);

/** A text for this reader outside Camp: mail, a push. */
export const zonderVerborgen = (source: string, zicht: Zicht, label: string) =>
  leesbareVerwijzingen(maskeerVerwijzingen(source, zicht), label);

/**
 * A text this writer edited, with the references they could not see as `oud` holds them: their
 * order counts per target, and a reference copied more often repeats the last one. An edit that
 * would show the writer a title is refused.
 *
 * A text withheld from this writer takes no edit, or a link to an unknown id could lock it for
 * everybody: the eigenaar may replace it as a whole (SAM-139). They lose with it a reference
 * they cannot see, so only a caller that logs that, with `vervangen`, can let them.
 */
export function herstelVerwijzingen<T extends string | null | undefined>(
  nieuw: T,
  oud: string,
  zicht: Zicht | undefined,
  vervangen?: () => void,
): T {
  if (typeof nieuw !== 'string' || !zicht || nieuw === oud) return nieuw;
  if (nieuw.includes(NIET_GETOOND) && !oud.includes(NIET_GETOOND))
    throw invalid('deze tekst is niet getoond, dus je kunt haar hier niet wijzigen');
  const lees = onthoudLezing();
  const { tekst, originelen, bronnen } = maskeer(oud, zicht, GEWOON, lees);
  if (tekst === oud) return nieuw;
  if (nieuw === tekst) return oud as T & string;
  if (tekst === ACHTERGEHOUDEN) {
    if (!zicht.eigenaar || !vervangen)
      throw invalid('deze tekst bevat een verwijzing die je niet kunt zien; vraag de beheerder');
    if (nieuw.includes(ACHTERGEHOUDEN))
      throw invalid(
        'deze tekst is voor jou achtergehouden; je kunt haar alleen in haar geheel vervangen',
      );
    vervangen();
    return nieuw;
  }
  const perDoel = new Map<string, Origineel[]>();
  for (const origineel of originelen) {
    const hier = perDoel.get(pad(origineel));
    if (hier) hier.push(origineel);
    else perDoel.set(pad(origineel), [origineel]);
  }
  const geteld = new Map<string, number>();
  let teruggezet = 0;
  let lengte = nieuw.length;
  const hersteld = vervangPlaatshouders(nieuw, (doel) => {
    const hier = perDoel.get(pad(doel));
    if (!hier) return plaatshouder(doel);
    teruggezet++;
    const n = geteld.get(pad(doel)) ?? 0;
    geteld.set(pad(doel), n + 1);
    const { bron } = hier[Math.min(n, hier.length - 1)]!;
    lengte += bron.length;
    return lengte > MAX_HERSTELD ? '' : bron;
  });
  if (!teruggezet) return nieuw;
  if (lengte > MAX_HERSTELD || teVeelHaken(hersteld))
    throw invalid(
      'deze tekst is te groot om de niet-beschikbare verwijzingen erin te bewaren; haal er een paar weg',
    );
  // Outside a link (in code, after a backslash) the title would be ordinary text, which nothing
  // masks. So each placeholder must still be a link, and the result may show this writer no
  // more than what they sent. The restored text is read again: a title can break the link its
  // placeholder was (after a bare address, over two lines), and then it would be a copy, which
  // somebody who may open more or less than this writer could read.
  const alsLink = lees(nieuw).reactie.filter(({ href, raw }) => {
    const doel = doelVan(href);
    return doel && raw === plaatshouder(doel) && perDoel.has(pad(doel));
  }).length;
  const gezien = maskeer(hersteld, zicht, GEWOON, lees);
  if (
    alsLink !== teruggezet ||
    heeftKopie(hersteld, bronnen, zicht.basis, lees) ||
    gezien.tekst === ACHTERGEHOUDEN ||
    gezien.tekst !== maskeer(nieuw, zicht, GEWOON, lees).tekst
  )
    throw invalid(
      'een niet-beschikbare verwijzing kan alleen als gewone link blijven staan; zet haar terug of haal haar weg',
    );
  return hersteld as T & string;
}

/** A reference as `zonderTitels` writes it, with its number. */
export const NEUTRAAL = /\[@REF(\d+)\]\(\/[bt]\/REF\1\)/g;

/**
 * A text for the translation model, which one steers with the text itself and whose answer is
 * shared by every reader: each reference as `[@REF1](/b/REF1)`, without its title or its id,
 * whoever may open it. The model rewrote an id that starts with zeros (SAM-129). `vulIn` gives a
 * translation the references back as this reader may see them, or nothing when not each of them
 * stands in it once, with its own address. Undefined for a text that cannot be stripped.
 */
export function zonderTitels(source: string, basis: string) {
  const niemand: Zicht = { basis, leest: () => false };
  const lees = onthoudLezing();
  // The placeholder has a space and `@REF1` has none, which can read differently.
  if (maskeer(source, niemand, GEWOON, lees).tekst === ACHTERGEHOUDEN) return undefined;
  const refs: string[] = [];
  const alsRef: Vorm = {
    schrijf: ({ soort, id }) => {
      refs.push(`[@REF${refs.length + 1}](/${soort}/${id})`);
      return refs.at(-1)!;
    },
    eigen: (raw) => refs.includes(raw),
  };
  const { tekst, originelen, bronnen } = maskeer(source, niemand, alsRef, lees);
  // Filled in without the text around it, so there each has to be a link too, with no copy of
  // another inside. Over two lines of a quote it is not a link by itself, on one line it is.
  const opEenRegel = (bron: string) => bron.replace(/\\?\s*(?:\r\n?|\n)[ \t>]*/g, ' ');
  const los = originelen.map(({ soort, id, bron }) => ({
    doel: { soort, id },
    bron: opEenRegel(bron),
  }));
  const kopie = heeftKopie(
    los.map(({ bron }) => bron).join('\n\n'),
    bronnen.map((bron) => ({ ...bron, raw: opEenRegel(bron.raw) })),
    basis,
  );
  if (tekst === ACHTERGEHOUDEN || kopie) return undefined;
  // The mask reads its result again and knows a reference by its id, so that goes out last.
  const neutraal = los.map(({ doel }, i) => `[@REF${i + 1}](/${doel.soort}/REF${i + 1})`);
  const naarModel = tekst.replace(/\[@REF(\d+)\]\(\/[bt]\/[0-9a-f]{7}\)/g, (ref, nr) =>
    refs[nr - 1] === ref ? neutraal[nr - 1]! : ref,
  );
  const heel = (vertaald: string) => neutraal.every((ref) => vertaald.split(ref).length === 2);
  // Somebody can have written one of these, with either address: no telling them apart.
  if (!heel(naarModel)) return undefined;
  return {
    tekst: naarModel,
    heel,
    vulIn: (vertaald: string, zicht: Zicht) =>
      heel(vertaald)
        ? vertaald.replace(NEUTRAAL, (ref, nr) => {
            if (neutraal[nr - 1] !== ref) return ref;
            // The target decides, not a reading of the text. The mask is for what stands inside.
            const { doel, bron } = los[nr - 1]!;
            return zicht.leest(doel) ? maskeerVerwijzingen(bron, zicht) : plaatshouder(doel);
          })
        : undefined,
  };
}

/**
 * Every text in an answer as this reader may see it; a title is no Markdown and stays. The log of
 * a task holds a text once as what it became and once as what it was: that is one reading.
 */
export function maskeerAntwoord(antwoord: unknown, zicht: Zicht): unknown {
  const gemaskeerd = new Map<string, string>();
  const loop = (value: unknown, sleutel?: string): unknown => {
    if (typeof value === 'string') {
      if (sleutel === 'titel') return value;
      const tekst = gemaskeerd.get(value) ?? maskeerVerwijzingen(value, zicht);
      gemaskeerd.set(value, tekst);
      return tekst;
    }
    if (Array.isArray(value)) return value.map((item) => loop(item, sleutel));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, loop(item, key)]));
    return value;
  };
  return loop(antwoord);
}

/** A JSON answer of the API for this reader. Everything that leaves a route passes here. */
export async function maskeerResponse(res: Response, zicht: () => Zicht): Promise<Response> {
  if (!res.headers.get('content-type')?.includes('application/json')) return res;
  const text = await res.text();
  // In JSON an address has more escapes; each text is weighed by itself once it is out of it.
  const next = HEEFT_ADRES.test(text)
    ? JSON.stringify(maskeerAntwoord(JSON.parse(text), zicht()))
    : text;
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  return new Response(next, { status: res.status, headers });
}
