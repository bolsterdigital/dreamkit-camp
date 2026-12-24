// SAM-141 for mail: an answered task gets no reminder and no escalation, a new question starts a
// new series, and the question of the task stands in the mails as this person may read it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINK_SECRET, PUBLIC_URL, twoProjects } from '../testing.ts';
import { createMailer } from './mailer.ts';
import { memoryTransport } from './transport.ts';

async function world() {
  const t = await twoProjects();
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  t.at('2026-12-03T09:00:00.000Z');
  const taak = async (body: object) => {
    const r = await t.owner('POST', '/v1/taken', {
      project: 'a',
      toegewezen_aan: t.people.deelnemerA.id,
      ...body,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  };
  /** Every mail to deelnemer A until `until`, the mailer run every hour. */
  const totEnMet = async (until: string) => {
    const from = mem.sent.length;
    while (t.now().toISOString() < until) {
      await mailer.tick(t.now());
      t.at(new Date(t.now().getTime() + 3_600_000).toISOString());
    }
    return mem.sent.slice(from).filter((m) => m.to.email === 'deel-a@example.org');
  };
  const escalaties = async () => (await t.owner('GET', '/v1/escalaties')).body.length;
  return { ...t, taak, totEnMet, escalaties };
}

const TITEL = 'Beeld voor de poster';
const over = (mails: { text: string }[]) => mails.filter((m) => m.text.includes(TITEL)).length;

test('no reminder and no escalation once answered; after a new question the series runs again', async () => {
  const t = await world();
  const id = await t.taak({ titel: TITEL, deadline: '2026-12-09' });
  assert.equal(over(await t.totEnMet('2026-12-03T12:00:00.000Z')), 1, 'the assignment');
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Zie de map.' });
  assert.equal(over(await t.totEnMet('2027-01-20T09:00:00.000Z')), 0, 'with the maker');
  assert.equal(await t.escalaties(), 0);

  // An agent that only reports something leaves it so.
  await t.owner('POST', `/v1/taken/${id}/reacties`, { tekst: 'Dank.', beurt: 'meldt' });
  const naMelding = await t.totEnMet('2027-01-25T09:00:00.000Z');
  assert.ok(naMelding.every((m) => !/te laat|deadline/i.test(m.subject)));
  assert.equal(await t.escalaties(), 0);

  // With the owner token: by now a session has run out.
  const vraag = await t.owner('POST', `/v1/taken/${id}/reacties`, { tekst: 'Mag het liggend?' });
  assert.equal(vraag.status, 201);
  const daarna = await t.totEnMet('2027-03-01T09:00:00.000Z');
  assert.ok(over(daarna) >= 2, 'the question and the reminders after it');
  assert.equal(await t.escalaties(), 1, 'the new series ran out');
});

test('an answer that comes back later keeps the reminders', async () => {
  const t = await world();
  const id = await t.taak({ titel: TITEL, deadline: '2026-12-09' });
  await t.totEnMet('2026-12-04T09:00:00.000Z');
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Morgen.', beurt: 'meldt' });
  assert.ok(over(await t.totEnMet('2026-12-10T12:00:00.000Z')) >= 1);
});

test('the question stands in the mail at assignment and the reminder, masked for the reader', async () => {
  const t = await world();
  await t.taak({
    titel: TITEL,
    vraag: `Past [Geheime opzet](/b/${t.ids.conceptA}) & de rest?`,
    deadline: '2026-12-09',
  });
  const mails = (await t.totEnMet('2026-12-10T12:00:00.000Z')).filter((m) =>
    m.text.includes(TITEL),
  );
  assert.ok(mails.length >= 2);
  for (const m of mails) {
    assert.match(m.text, /^Past .* & de rest\?$/m);
    assert.match(m.html, /Past .* &amp; de rest\?<br>/);
    assert.doesNotMatch(m.text + m.html, /Geheime opzet/);
  }
});
