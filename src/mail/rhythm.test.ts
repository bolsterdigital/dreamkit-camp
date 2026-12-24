// The reminder rhythm as a pure function, day by day (architectuur § Herinneringsregels): which
// step falls on which day, never in the weekend, and what happens to a day that was missed.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addWorkdays,
  due,
  easter,
  holidays,
  isWorkday,
  workdayOnOrBefore,
  workdaysAfter,
  type Series,
} from './rhythm.ts';

const next = (iso: string) =>
  new Date(new Date(`${iso}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);

/** Run the series every day from `from` to `to` and return what fell on which day. */
function simulate(
  deadline: string | null,
  start: string,
  from: string,
  to: string,
  skip: string[] = [],
) {
  const series: Series = { deadline, start, sent: [], escalated: false };
  const out: Record<string, string> = {};
  for (let d = from; d <= to; d = next(d)) {
    if (skip.includes(d)) continue;
    const step = due(series, d);
    if (!step) continue;
    out[d] = step;
    if (step === 'escalatie') series.escalated = true;
    else series.sent.push({ stap: step, dag: d });
  }
  return out;
}

test('working days: Monday to Friday', () => {
  assert.equal(isWorkday('2026-12-04'), true); // vrijdag
  assert.equal(isWorkday('2026-12-05'), false);
  assert.equal(isWorkday('2026-12-06'), false);
  assert.equal(addWorkdays('2026-12-04', 1), '2026-12-07');
  assert.equal(addWorkdays('2026-12-09', -3), '2026-12-04');
  assert.equal(workdayOnOrBefore('2026-12-12'), '2026-12-11');
  assert.equal(workdaysAfter('2026-12-04', '2026-12-08'), 2);
  assert.equal(workdaysAfter('2026-12-04', '2026-12-06'), 0);
});

test('Dutch public holidays are no working days (Algemene termijnenwet)', () => {
  assert.equal(easter(2026), '2026-04-05');
  assert.equal(easter(2027), '2027-03-28');
  assert.equal(easter(2025), '2025-04-20');
  assert.deepEqual([...holidays(2027)].sort(), [
    '2027-01-01', // nieuwjaarsdag, vrijdag
    '2027-03-29', // tweede paasdag
    '2027-04-27', // koningsdag
    '2027-05-05', // bevrijdingsdag
    '2027-05-06', // hemelvaartsdag
    '2027-05-17', // tweede pinksterdag
    '2027-12-25',
    '2027-12-26',
  ]);
  // Koningsdag on a Sunday moves to the Saturday before.
  assert.ok(holidays(2025).has('2025-04-26'));
  assert.ok(!holidays(2025).has('2025-04-27'));
  assert.equal(isWorkday('2026-12-25'), false); // eerste kerstdag, vrijdag
  assert.equal(isWorkday('2027-01-01'), false); // nieuwjaarsdag, vrijdag
  assert.equal(isWorkday('2026-12-24'), true);
  assert.equal(isWorkday('2026-04-03'), true); // goede vrijdag telt niet mee
  assert.equal(addWorkdays('2026-12-24', 1), '2026-12-28');
  assert.equal(workdaysAfter('2026-12-24', '2026-12-28'), 1);
  assert.equal(workdayOnOrBefore('2026-12-26'), '2026-12-24');
});

test('a series over Christmas and New Year skips the holidays', () => {
  const days = simulate('2026-12-23', '2026-12-14', '2026-12-14', '2027-01-15');
  assert.deepEqual(days, {
    '2026-12-18': 'voor',
    '2026-12-23': 'deadline',
    '2026-12-28': 'na1', // 24 december, dan 25 en 26 feestdag, weekend: maandag
    '2026-12-30': 'na2',
    '2027-01-04': 'na3', // 31 december, dan 1 januari feestdag, weekend: maandag
    '2027-01-06': 'escalatie',
  });
  // A deadline on Christmas Day is reminded on the 24th.
  const kerst = simulate('2026-12-25', '2026-12-14', '2026-12-14', '2026-12-31');
  assert.equal(kerst['2026-12-24'], 'deadline');
});

test('a deadline on a Wednesday: the whole series, never on a weekend day', () => {
  const days = simulate('2026-12-09', '2026-11-30', '2026-11-30', '2027-01-15');
  assert.deepEqual(days, {
    '2026-12-04': 'voor', // drie werkdagen voor woensdag, over het weekend heen
    '2026-12-09': 'deadline',
    '2026-12-11': 'na1', // twee werkdagen later
    '2026-12-15': 'na2', // vrijdag + twee werkdagen = dinsdag
    '2026-12-17': 'na3',
    '2026-12-21': 'escalatie', // en dan niets meer
  });
  for (const day of Object.keys(days)) assert.ok(isWorkday(day), `${day} is een werkdag`);
});

test('a Saturday deadline is reminded on the Friday before', () => {
  const days = simulate('2026-12-12', '2026-11-30', '2026-11-30', '2026-12-31');
  assert.equal(days['2026-12-08'], 'voor');
  assert.equal(days['2026-12-11'], 'deadline');
  assert.equal(days['2026-12-15'], 'na1');
  assert.equal(Object.values(days).filter((s) => s === 'deadline').length, 1);
});

test('a step whose day came before the assignment is skipped', () => {
  // Assigned on Monday the 7th, deadline Wednesday the 9th: "voor" was Friday the 4th.
  const days = simulate('2026-12-09', '2026-12-07', '2026-12-07', '2026-12-31');
  assert.equal(Object.values(days).includes('voor'), false);
  assert.equal(days['2026-12-09'], 'deadline');
  // Assigned on the deadline itself: the mail at assignment is the reminder.
  const today = simulate('2026-12-09', '2026-12-09', '2026-12-09', '2026-12-10');
  assert.deepEqual(today, {});
});

test('a task that was already late when assigned starts two working days later', () => {
  const days = simulate('2026-11-20', '2026-12-03', '2026-12-03', '2026-12-31');
  assert.deepEqual(Object.entries(days)[0], ['2026-12-07', 'na1']);
});

test('a day the mailer did not run is caught up on the next working day', () => {
  const days = simulate('2026-12-09', '2026-11-30', '2026-11-30', '2026-12-31', [
    '2026-12-04',
    '2026-12-09',
  ]);
  assert.equal(days['2026-12-07'], 'voor');
  // The deadline day was missed and has passed: no late "deadline", straight on to na1.
  assert.equal(Object.values(days).includes('deadline'), false);
  assert.equal(days['2026-12-11'], 'na1');
});

test('no deadline, no reminders', () => {
  assert.deepEqual(simulate(null, '2026-11-30', '2026-11-30', '2027-01-31'), {});
});
