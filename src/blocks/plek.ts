// Where in a source text something stands that markdown-it read. The parser gives a block only
// its lines and an inline text no place at all, and it works on a text of its own: line breaks
// normalized, quote marks and indents taken off, in a table the backslash before a pipe. Each
// function here goes back one such step, and gives nothing where the two texts do not match.

import type { Token } from 'markdown-it';

/** From `van` up to `tot`. */
export type Plek = { van: number; tot: number };
/** For each character of a text the parser made, its index in the text it was made from. */
export type Kaart = (index: number) => number | undefined;

export function lui<T>(maak: () => T): () => T {
  let waarde: { is: T } | undefined;
  return () => (waarde ??= { is: maak() }).is;
}

/** The text as markdown-it normalizes it. A NUL stays one character, a CRLF becomes one. */
export const genormaliseerd = (source: string) =>
  source.replace(/\r\n?/g, '\n').replaceAll('\0', '\ufffd');

/** From a normalized text to its source. */
export function bronKaart(source: string): Kaart {
  if (!source.includes('\r')) return (index) => index;
  const kaart = lui(() => {
    const plek: number[] = [];
    for (let i = 0; i < source.length; i++) {
      plek.push(i);
      if (source[i] === '\r' && source[i + 1] === '\n') i++;
    }
    return plek;
  });
  return (index) => kaart()[index];
}

/**
 * A way back that is written down only where it jumps: `vanaf` says where in the other text a
 * character stands, and the ones after it follow on from there. Called in the order of the text.
 */
export function stukkenKaart() {
  const begin = [0];
  const naar = [0];
  return {
    vanaf(index: number, plek: number) {
      if (plek - index === naar.at(-1)! - begin.at(-1)!) return;
      begin.push(index);
      naar.push(plek);
    },
    plek(index: number) {
      let onder = 0;
      let boven = begin.length;
      while (boven - onder > 1) {
        const midden = (onder + boven) >> 1;
        if (begin[midden]! <= index) onder = midden;
        else boven = midden;
      }
      return naar[onder]! + index - begin[onder]!;
    },
  };
}

type Regel = { tekst: string; van: number };

export function regelsVan(tekst: string): Regel[] {
  let van = 0;
  return tekst.split('\n').map((regel) => {
    const deze = { tekst: regel, van };
    van += regel.length + 1;
    return deze;
  });
}

const zonderEind = (s: string, tekens: string) => {
  let tot = s.length;
  while (tot && tekens.includes(s[tot - 1]!)) tot--;
  return s.slice(0, tot);
};

/**
 * From the text of a paragraph, heading or fence to the lines it was read from. A quote, a list
 * and an indent take something off the start of a line and never off its end, so each line is
 * laid against the end of its own.
 */
export function inhoudKaart(regels: Regel[], inhoud: string, eerste: number): Kaart | undefined {
  const kaart = stukkenKaart();
  let index = -1;
  for (const [i, deel] of inhoud.split('\n').entries()) {
    const vorige = regels[eerste + i - 1];
    if (i) kaart.vanaf(index, vorige!.van + vorige!.tekst.length);
    index++;
    const kern = deel.replace(/^[ \t]+/, '');
    const regel = regels[eerste + i];
    if (!kern) {
      // No link starts or ends in white space.
      if (deel) kaart.vanaf(index, regel?.van ?? 0);
      index += deel.length;
      continue;
    }
    if (!regel) return undefined;
    // The last line of a paragraph is trimmed, and a heading can end in `##`.
    const kaal = zonderEind(regel.tekst, ' \t\v\f\r');
    const kop = zonderEind(zonderEind(kaal, '#'), ' \t\v\f\r');
    const eind = [regel.tekst, kaal, kop].find((s) => s.endsWith(kern))?.length;
    if (eind === undefined) return undefined;
    kaart.vanaf(index, regel.van + eind - deel.length);
    index += deel.length;
  }
  return (plek) => (plek < index ? kaart.plek(plek) : undefined);
}

/** The cells of a table row that starts at `van`, split like markdown-it does. */
export function cellen(tekst: string, van: number): { tekst: string; plek: number[] }[] {
  const uit = [{ tekst: '', plek: [] as number[] }];
  for (let i = van; i < tekst.length && tekst[i] !== '\n'; i++) {
    let cel = uit.at(-1)!;
    if (tekst[i] === '|') {
      if (i === van || tekst[i - 1] !== '\\') {
        uit.push({ tekst: '', plek: [] });
        continue;
      }
      cel.tekst = cel.tekst.slice(0, -1);
      cel.plek.pop();
    }
    cel.tekst += tekst[i];
    cel.plek.push(i);
  }
  if (!uit[0]!.tekst.trim()) uit.shift();
  if (uit.length && !uit.at(-1)!.tekst.trim()) uit.pop();
  return uit.map((cel) => {
    const begin = cel.tekst.length - cel.tekst.trimStart().length;
    return { tekst: cel.tekst.trim(), plek: cel.plek.slice(begin) };
  });
}

/** Per inline token of a text: the way back to that text. */
export function inlineKaarten(tekst: string, tokens: Token[]): Map<Token, Kaart> {
  const regels = lui(() => regelsVan(tekst));
  const kaarten = new Map<Token, Kaart>();
  let rij: (() => ReturnType<typeof cellen>) | undefined;
  let kolom = 0;
  for (const token of tokens) {
    if (token.type === 'tr_open') {
      const van = token.meta!.van as number;
      rij = lui(() => cellen(tekst, van));
      kolom = 0;
    } else if (token.type === 'tr_close') rij = undefined;
    if (token.type !== 'inline') continue;
    const deze = rij;
    const nr = kolom++;
    const kaart = lui(() => {
      if (!deze) return inhoudKaart(regels(), token.content, token.map![0]);
      const cel = deze()[nr];
      return cel?.tekst === token.content ? (index: number) => cel.plek[index] : undefined;
    });
    kaarten.set(token, (index) => kaart()?.(index));
  }
  return kaarten;
}
