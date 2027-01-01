// The boundaries of the two short forms (SAM-161), with a fixed clock: a minute, an hour,
// midnight, seven days, the turn of the year, summer time and a reader in another zone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dagEnTijd, geleden } from './datums.ts';
import { kopijVoor } from './kopij.ts';
import type { Taal } from './profieltaal.ts';

const ZONE = 'Europe/Amsterdam';
const NU = '2026-12-29T15:00:00+01:00';

const vorm =
  (maak: typeof geleden) =>
  (taal: Taal, iso: string, nu = NU, timeZone = ZONE) =>
    maak(new Date(iso).toISOString(), {
      kopij: kopijVoor(taal),
      timeZone,
      now: new Date(nu),
    }).replace(/[\u2009\u202f\u00a0]/g, ' ');
const lijst = vorm(geleden);
const gesprek = vorm(dagEnTijd);

type Geval = [iso: string, nl: string, en: string, nu?: string];
const beide = (maak: typeof lijst, gevallen: Geval[]) => {
  for (const [iso, nl, en, nu] of gevallen) {
    assert.equal(maak('nl', iso, nu), nl, `nl ${iso}`);
    assert.equal(maak('en', iso, nu), en, `en ${iso}`);
  }
};

test('a list says how long ago, and gives a date from seven calendar days', () => {
  beide(lijst, [
    ['2026-12-29T14:59:01+01:00', 'zojuist', 'just now'],
    ['2026-12-29T14:59:00+01:00', '1 minuut geleden', '1 minute ago'],
    ['2026-12-29T14:00:01+01:00', '59 minuten geleden', '59 minutes ago'],
    ['2026-12-29T14:00:00+01:00', '1 uur geleden', '1 hour ago'],
    ['2026-12-29T00:00:00+01:00', '15 uur geleden', '15 hours ago'],
    ['2026-12-28T23:59:00+01:00', 'gisteren', 'yesterday'],
    ['2026-12-27T23:59:00+01:00', 'eergisteren', '2 days ago'],
    ['2026-12-26T09:00:00+01:00', '3 dagen geleden', '3 days ago'],
    ['2026-12-23T00:00:00+01:00', '6 dagen geleden', '6 days ago'],
    ['2026-12-22T23:59:00+01:00', '22 dec', '22 Dec'],
    ['2025-12-22T09:00:00+01:00', '22 dec 2025', '22 Dec 2025'],
  ]);
});

test('within the hour minutes count across midnight; after that the calendar day does', () => {
  const nacht = '2026-12-29T00:20:00+01:00';
  beide(lijst, [
    ['2026-12-28T23:50:00+01:00', '30 minuten geleden', '30 minutes ago', nacht],
    ['2026-12-28T23:20:00+01:00', 'gisteren', 'yesterday', nacht],
  ]);
  beide(gesprek, [['2026-12-28T23:50:00+01:00', 'gisteren 23:50', 'yesterday 23:50', nacht]]);
});

test('after the turn of the year last week stays relative and older gets a year', () => {
  const januari = '2027-01-02T12:00:00+01:00';
  beide(lijst, [
    ['2026-12-30T12:00:00+01:00', '3 dagen geleden', '3 days ago', januari],
    ['2026-12-26T12:00:00+01:00', '26 dec 2026', '26 Dec 2026', januari],
  ]);
  beide(gesprek, [
    ['2026-12-30T12:00:00+01:00', '30 dec 2026, 12:00', '30 Dec 2026, 12:00', januari],
  ]);
  // Half past midnight in Amsterdam is still last year in UTC.
  beide(lijst, [['2027-01-01T00:30:00+01:00', '1 jan', '1 Jan', '2027-01-20T12:00:00+01:00']]);
});

test('a day of 23 or 25 hours is still one day', () => {
  const voorjaar = '2026-03-29T12:00:00+02:00';
  const najaar = '2026-10-25T23:30:00+01:00';
  beide(lijst, [
    ['2026-03-28T12:30:00+01:00', 'gisteren', 'yesterday', voorjaar],
    ['2026-03-23T00:00:00+01:00', '6 dagen geleden', '6 days ago', voorjaar],
    ['2026-03-22T23:59:00+01:00', '22 mrt', '22 Mar', voorjaar],
    ['2026-10-25T00:00:00+02:00', '24 uur geleden', '24 hours ago', najaar],
    ['2026-10-24T23:59:00+02:00', 'gisteren', 'yesterday', najaar],
  ]);
  beide(gesprek, [
    ['2026-03-29T01:30:00+01:00', 'vandaag 01:30', 'today 01:30', voorjaar],
    ['2026-03-29T03:30:00+02:00', 'vandaag 03:30', 'today 03:30', voorjaar],
  ]);
});

test('a conversation gives day and time, and the year only when it is another one', () => {
  beide(gesprek, [
    ['2026-12-29T15:00:00+01:00', 'vandaag 15:00', 'today 15:00'],
    ['2026-12-29T00:00:00+01:00', 'vandaag 00:00', 'today 00:00'],
    ['2026-12-28T09:12:00+01:00', 'gisteren 09:12', 'yesterday 09:12'],
    ['2026-12-27T09:12:00+01:00', '27 dec, 09:12', '27 Dec, 09:12'],
    ['2025-12-22T14:05:00+01:00', '22 dec 2025, 14:05', '22 Dec 2025, 14:05'],
  ]);
});

test('the zone decides the day', () => {
  assert.equal(lijst('en', '2026-12-29T04:00:00Z', NU, 'America/New_York'), 'yesterday');
  assert.equal(lijst('en', '2026-12-29T04:00:00Z'), '10 hours ago');
});

test('German and Italian read as a sentence in the page list', () => {
  const rij = (taal: Taal, iso: string) =>
    kopijVoor(taal).tekst('pageUpdatedWithTag', 'x', lijst(taal, iso), '');
  assert.equal(rij('de', '2026-12-29T14:59:30+01:00'), 'x · aktualisiert gerade eben');
  assert.equal(rij('de', '2026-12-26T09:00:00+01:00'), 'x · aktualisiert vor 3 Tagen');
  assert.equal(rij('de', '2026-12-22T09:00:00+01:00'), 'x · aktualisiert 22. Dez.');
  assert.equal(rij('it', '2026-12-29T14:59:30+01:00'), 'x · aggiornata poco fa');
  assert.equal(rij('it', '2026-12-28T09:00:00+01:00'), 'x · aggiornata ieri');
  assert.equal(rij('it', '2026-12-22T09:00:00+01:00'), 'x · aggiornata 22 dic');
  assert.equal(gesprek('de', '2026-12-28T09:12:00+01:00'), 'gestern 09:12');
  assert.equal(gesprek('it', '2026-12-29T14:05:00+01:00'), 'oggi 14:05');
});
