// The reminder rhythm (architectuur § Herinneringsregels, besluit Jaap 2026-12-03): three
// working days before the deadline; on the deadline; then every two working days. After three
// reminders past the deadline the series stops and Jaap gets a task in Taken. Since SAM-143 a
// step is a reason for the one message of the day (bericht.ts), not a mail of its own.
// Only on working days, in the morning: Monday to Friday, except the Dutch public holidays of
// the Algemene termijnenwet (SAM-17: 25 December and 1 January 2027 are Fridays).
//
// A pure function of the task's state and what was already sent, so a day the mailer did not
// run is caught up the next working day instead of being lost:
//   - before the deadline: "voor" from three working days before it, "deadline" on the last
//     working day on or before it (a Saturday deadline is reminded on Friday). A step whose day
//     came before the task was assigned is skipped: the message that brought the task said it;
//   - past the deadline: na1, na2, na3, each at least two working days after the previous one
//     (the first two working days after the deadline, or after the assignment when the task was
//     already late then), and two working days after na3 the escalation.
// Dates are local dates (YYYY-MM-DD) in SAMEN_TZ.

export type Step = 'voor' | 'deadline' | 'na1' | 'na2' | 'na3';
export type Due = Step | 'escalatie' | null;

const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => d.toISOString().slice(0, 10);

/** Easter Sunday of a year (the anonymous Gregorian algorithm), as YYYY-MM-DD. */
export function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d =
    (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const e = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - d - (c % 4)) % 7;
  const f = Math.floor((a + 11 * d + 22 * e) / 451);
  const month = Math.floor((d + e - 7 * f + 114) / 31);
  const day = ((d + e - 7 * f + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const shift = (iso: string, days: number) =>
  toIso(new Date(toDate(iso).getTime() + days * 86_400_000));

const holidayCache = new Map<number, Set<string>>();

/**
 * The public holidays of a year as the Algemene termijnenwet names them: Nieuwjaarsdag, tweede
 * Paasdag, Koningsdag (26 April when the 27th is a Sunday), 5 mei, Hemelvaartsdag, tweede
 * Pinksterdag and both Kerstdagen. Not Goede Vrijdag: the law does not name it.
 */
export function holidays(year: number): Set<string> {
  let set = holidayCache.get(year);
  if (!set) {
    const pasen = easter(year);
    const koningsdag =
      toDate(`${year}-04-27`).getUTCDay() === 0 ? `${year}-04-26` : `${year}-04-27`;
    set = new Set([
      `${year}-01-01`,
      shift(pasen, 1),
      koningsdag,
      `${year}-05-05`,
      shift(pasen, 39),
      shift(pasen, 50),
      `${year}-12-25`,
      `${year}-12-26`,
    ]);
    holidayCache.set(year, set);
  }
  return set;
}

export function isWorkday(iso: string): boolean {
  const day = toDate(iso).getUTCDay();
  return day >= 1 && day <= 5 && !holidays(Number(iso.slice(0, 4))).has(iso);
}

/** `n` working days after `iso` (before it when negative); `iso` itself need not be one. */
export function addWorkdays(iso: string, n: number): string {
  const d = toDate(iso);
  const step = n < 0 ? -1 : 1;
  for (let left = Math.abs(n); left > 0;) {
    d.setUTCDate(d.getUTCDate() + step);
    if (isWorkday(toIso(d))) left--;
  }
  return toIso(d);
}

/** The Monday of the week `iso` is in. */
export function monday(iso: string): string {
  return shift(iso, -((toDate(iso).getUTCDay() + 6) % 7));
}

/** The last working day on or before `iso`. */
export function workdayOnOrBefore(iso: string): string {
  return isWorkday(iso) ? iso : addWorkdays(iso, -1);
}

/** Working days in (from, to]: how many working days `to` is after `from`. */
export function workdaysAfter(from: string, to: string): number {
  let n = 0;
  for (let d = from; d < to;) {
    d = shift(d, 1);
    if (isWorkday(d)) n++;
  }
  return n;
}

export type Series = {
  /** The task's deadline; without one there are no reminders. */
  deadline: string | null;
  /** The day the series started (assignment, new deadline, reopening). */
  start: string;
  /** What this series already sent (or skipped on purpose), with the day. */
  sent: { stap: string; dag: string }[];
  /** Whether this series already escalated. */
  escalated: boolean;
};

export const DAYS_BEFORE = 3;
export const DAYS_BETWEEN = 2;
export const AFTER = ['na1', 'na2', 'na3'] as const;

/** What is due for this task today, a working day; null on any other day. */
export function due(series: Series, today: string): Due {
  const { deadline, start, sent } = series;
  if (!deadline || !isWorkday(today)) return null;
  const has = (stap: string) => sent.some((s) => s.stap === stap);
  const onDeadline = workdayOnOrBefore(deadline);

  if (today <= deadline) {
    if (today >= onDeadline) return !has('deadline') && start < onDeadline ? 'deadline' : null;
    const before = addWorkdays(onDeadline, -DAYS_BEFORE);
    if (today >= before && !has('voor') && start < before) return 'voor';
    return null;
  }

  const after = sent.filter((s) => (AFTER as readonly string[]).includes(s.stap));
  const last = after.length ? after.map((s) => s.dag).sort()[after.length - 1]! : null;
  const from = last ?? (start > onDeadline ? start : onDeadline);
  if (workdaysAfter(from, today) < DAYS_BETWEEN) return null;
  if (after.length < AFTER.length) return AFTER[after.length]!;
  return series.escalated ? null : 'escalatie';
}
