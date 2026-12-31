// How a moment reads on a screen (SAM-161). A list says how long ago something was; a
// conversation and the inbox say day and time. What counts is the calendar day in the
// reader's zone, not 24 hours. The full date stays with the item itself, and beside both
// forms for a mouse and a screen reader (`tijdstip` in web.ts).
import type { kopijVoor } from './kopij.ts';

type Lezer = { kopij: ReturnType<typeof kopijVoor>; timeZone: string; now: Date };

const MINUUT = 60_000;
const UUR = 60 * MINUUT;
const DAG = 24 * UUR;
/** From this many calendar days a list shows a date. */
const DATUM_VANAF = 7;

/** The calendar date in the reader's zone, as YYYY-MM-DD. */
const kalenderdag = (moment: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(moment);

/** Whole calendar days from now to the moment: -1 is yesterday. */
const dagenVerschil = (moment: Date, { timeZone, now }: Lezer) =>
  (Date.parse(kalenderdag(moment, timeZone)) - Date.parse(kalenderdag(now, timeZone))) / DAG;

const relatief = ({ kopij }: Lezer, count: number, unit: 'minute' | 'hour' | 'day') =>
  new Intl.RelativeTimeFormat(kopij.tag, { numeric: 'auto' }).format(count, unit);

/** "22 dec", with the year when it is another one. */
const korteDatum = (iso: string, lezer: Lezer, extra: Intl.DateTimeFormatOptions = {}) => {
  const { kopij, timeZone, now } = lezer;
  const jaar = (moment: Date) => kalenderdag(moment, timeZone).slice(0, 4);
  return kopij.datum(iso, {
    day: 'numeric',
    month: 'short',
    year: jaar(new Date(iso)) === jaar(now) ? undefined : 'numeric',
    timeZone,
    ...extra,
  });
};

/** For a list: "3 dagen geleden", from seven calendar days "22 dec". Never a time of day. */
export function geleden(iso: string, lezer: Lezer): string {
  const moment = new Date(iso);
  const verschil = lezer.now.getTime() - moment.getTime();
  const dagen = dagenVerschil(moment, lezer);
  if (Math.abs(verschil) < MINUUT) return lezer.kopij.tekst('justNow');
  // Within the hour minutes count, also across midnight.
  if (verschil > 0 && verschil < UUR)
    return relatief(lezer, -Math.floor(verschil / MINUUT), 'minute');
  if (verschil > 0 && dagen === 0) return relatief(lezer, -Math.floor(verschil / UUR), 'hour');
  if (dagen < 0 && dagen > -DATUM_VANAF) return relatief(lezer, dagen, 'day');
  return korteDatum(iso, lezer);
}

/** For a conversation or the inbox: "gisteren 09:12", further away "22 dec, 14:05". */
export function dagEnTijd(iso: string, lezer: Lezer): string {
  const dagen = dagenVerschil(new Date(iso), lezer);
  const tijd = { hour: '2-digit', minute: '2-digit' } as const;
  if (Math.abs(dagen) > 1) return korteDatum(iso, lezer, tijd);
  return `${relatief(lezer, dagen, 'day')} ${lezer.kopij.datum(iso, { ...tijd, timeZone: lezer.timeZone })}`;
}
