// The pages behind the links in a mail (web.ts, /m/*): opening a link changes nothing, the
// button does, and a forged, expired or misdirected link changes nothing at all. Unsubscribing
// and pausing past a deadline escalate to Jaap.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get } from '../opslag/db.ts';
import { LINK_DAYS, signLink } from './maillinks.ts';
import { AUTH_SECRET, LINK_SECRET, PUBLIC_URL, seeded } from '../testing.ts';

async function world() {
  const t = await seeded();
  const page = async (method: 'GET' | 'POST', path: string, form?: Record<string, string>) => {
    const res = await t.app.request(path, {
      method,
      ...(form && {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
      }),
    });
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  const person = () =>
    get(t.db, 'SELECT afgemeld_op, snooze_tot FROM personen WHERE id = ?', t.deelnemer.id)!;
  const link = (doel: 'afmelden' | 'pauzeren', secret = LINK_SECRET, at = t.now()) =>
    encodeURIComponent(signLink(secret, doel, t.deelnemer.id, at));
  const escalations = async () => (await t.call('GET', '/v1/escalaties')).body;
  return { ...t, page, person, link, escalations };
}

test('opening the unsubscribe link changes nothing; the button does, once', async () => {
  const w = await world();
  await w.call('POST', '/v1/taken', {
    project: 'proef',
    titel: 'Nog open',
    toegewezen_aan: w.deelnemer.id,
  });
  const url = `/m/afmelden?t=${w.link('afmelden')}`;
  const shown = await w.page('GET', url);
  assert.equal(shown.status, 200);
  assert.match(shown.text, /<button[^>]*type="submit"[^>]*>\s*Afmelden\s*<\/button>/);
  assert.match(shown.text, /<form method="post" action="\/m\/afmelden\?t=/);
  assert.equal(shown.headers.get('x-robots-tag'), 'noindex, nofollow');
  await w.page('HEAD' as 'GET', url);
  assert.equal(w.person().afgemeld_op, null, 'GET and HEAD change nothing');

  const done = await w.page('POST', url);
  assert.equal(done.status, 200);
  assert.match(done.text, /Je bent afgemeld/);
  assert.equal(w.person().afgemeld_op, w.now().toISOString());
  const [esc] = await w.escalations();
  assert.equal(esc.reden, 'afgemeld');
  assert.equal(esc.titel, 'Camp: Deelnemer wil geen mail meer en heeft nog 1 open taak');

  await w.page('POST', url);
  assert.equal((await w.escalations()).length, 1, 'twice is once');
  assert.match((await w.page('GET', url)).text, /Je bent al afgemeld/);
});

test('one-click unsubscribe from a mail client works without Origin or cookie', async () => {
  const w = await world();
  const res = await w.page('POST', `/m/afmelden?t=${w.link('afmelden')}`, {
    'List-Unsubscribe': 'One-Click',
  });
  assert.equal(res.status, 200);
  assert.notEqual(w.person().afgemeld_op, null);
});

test('a forged, expired or misdirected link changes nothing', async () => {
  const w = await world();
  const past = new Date(w.now().getTime() - (LINK_DAYS + 1) * 86_400_000);
  const bad = [
    w.link('afmelden', AUTH_SECRET), // signed with the cookie key
    w.link('afmelden', LINK_SECRET, past), // expired
    w.link('pauzeren'), // a pause link
    `${w.link('afmelden')}x`,
    '',
  ];
  for (const t of bad)
    for (const method of ['GET', 'POST'] as const) {
      const res = await w.page(method, `/m/afmelden?t=${t}`);
      assert.equal(res.status, 404, `${method} ${t}`);
      assert.match(res.text, /Deze link werkt niet \(meer\)/);
    }
  const res = await w.page('POST', `/m/pauzeren?t=${w.link('afmelden')}`, { dagen: '7' });
  assert.equal(res.status, 404);
  assert.equal(w.person().afgemeld_op, null);
  assert.equal(w.person().snooze_tot, null);
  assert.deepEqual(await w.escalations(), []);
  // A person who is gone: the link no longer has anyone to act for.
  w.db.exec('PRAGMA foreign_keys = OFF');
  w.db.prepare('DELETE FROM lidmaatschappen WHERE persoon_id = ?').run(w.deelnemer.id);
  const link = w.link('afmelden');
  w.db.prepare('DELETE FROM personen WHERE id = ?').run(w.deelnemer.id);
  assert.equal((await w.page('POST', `/m/afmelden?t=${link}`)).status, 404);
});

test('pausing: a choice of a week or two, and a pause past a deadline tells Jaap', async () => {
  const w = await world(); // donderdag 3 december
  await w.call('POST', '/v1/taken', {
    project: 'proef',
    titel: 'Deadline in de pauze',
    toegewezen_aan: w.deelnemer.id,
    deadline: '2026-12-08',
  });
  const url = `/m/pauzeren?t=${w.link('pauzeren')}`;
  const shown = await w.page('GET', url);
  assert.match(
    shown.text.replace(/\s+/g, ' '),
    /Een week \(tot en met <time datetime="2026-12-10">/,
  );
  assert.match(shown.text, /<button[^>]*type="submit"[^>]*>\s*Pauzeren\s*<\/button>/);
  assert.equal(w.person().snooze_tot, null, 'GET changes nothing');

  assert.equal(
    (await w.page('POST', url, { dagen: '30' })).status,
    404,
    'only the offered choices',
  );
  assert.equal(w.person().snooze_tot, null);

  const done = await w.page('POST', url, { dagen: '14' });
  assert.equal(done.status, 200);
  assert.equal(w.person().snooze_tot, '2026-12-17');
  const [esc] = await w.escalations();
  assert.equal(esc.reden, 'pauze_voorbij_deadline');
  assert.equal(esc.tot, '2026-12-17');
  assert.equal(esc.url, `${PUBLIC_URL}/t/${esc.taken[0].id}`);
});

test('pausing twice is once; a longer pause tells Jaap only about the new stretch', async () => {
  const w = await world(); // donderdag 3 december
  const task = async (deadline: string) =>
    (
      await w.call('POST', '/v1/taken', {
        project: 'proef',
        titel: `Deadline ${deadline}`,
        toegewezen_aan: w.deelnemer.id,
        deadline,
      })
    ).body.id;
  const inWeek = await task('2026-12-08');
  const inSecond = await task('2026-12-15');
  const url = `/m/pauzeren?t=${w.link('pauzeren')}`;

  // A form sent again, or a forwarded link pressed three times: one pause, one escalation.
  for (let i = 0; i < 3; i++) assert.equal((await w.page('POST', url, { dagen: '7' })).status, 200);
  assert.equal(w.person().snooze_tot, '2026-12-10');
  let escs = await w.escalations();
  assert.equal(escs.length, 1);
  assert.deepEqual(
    escs[0].taken.map((t: { id: string }) => t.id),
    [inWeek],
  );

  // A day later, a week again: one day longer, with no deadline in that day.
  w.tick(24 * 60); // vrijdag 4 december
  await w.page('POST', url, { dagen: '7' });
  assert.equal(w.person().snooze_tot, '2026-12-11');
  assert.equal((await w.escalations()).length, 1);

  // Two weeks: the new stretch holds the second deadline, and only that one is told.
  await w.page('POST', url, { dagen: '14' });
  assert.equal(w.person().snooze_tot, '2026-12-18');
  escs = await w.escalations();
  assert.equal(escs.length, 2);
  assert.deepEqual(
    escs[1].taken.map((t: { id: string }) => t.id),
    [inSecond],
  );

  // Shorter than the running pause: nothing changes, and the page says until when it runs.
  const shorter = await w.page('POST', url, { dagen: '7' });
  assert.match(shorter.text.replace(/\s+/g, ' '), /tot en met <time datetime="2026-12-18">/);
  assert.equal(w.person().snooze_tot, '2026-12-18');
  assert.equal((await w.escalations()).length, 2);
});

test('unsubscribe before assignment bundles creates and reassignments until Taken polls', async () => {
  const w = await world();
  await w.page('POST', `/m/afmelden?t=${w.link('afmelden')}`);
  const task = async (voor?: number) =>
    (
      await w.call('POST', '/v1/taken', {
        project: 'proef',
        titel: 'Lees de tekst',
        toegewezen_aan: voor,
      })
    ).body;
  const first = await task(w.deelnemer.id);
  assert.match(first.waarschuwing, /afgemeld/);
  const second = await task();
  assert.equal(second.waarschuwing, undefined);
  const assign = () =>
    w.call('PATCH', '/v1/taken/' + second.id, { toegewezen_aan: w.deelnemer.id });
  assert.match((await assign()).body.waarschuwing, /afgemeld/);
  assert.equal((await assign()).body.waarschuwing, undefined);
  const feed = await w.escalations();
  assert.equal(feed.length, 1);
  assert.deepEqual(
    feed[0].taken.map((t: { id: string }) => t.id),
    [first.id, second.id],
  );
  const third = await task(w.deelnemer.id);
  const next = (await w.call('GET', '/v1/escalaties?na=' + feed[0].id)).body;
  assert.equal(next.length, 1);
  assert.deepEqual(
    next[0].taken.map((t: { id: string }) => t.id),
    [third.id],
  );
  assert.deepEqual((await w.escalations())[0], feed[0]);
});

test('a task reassigned before polling belongs only to its current assignee in the feed', async () => {
  const w = await world();
  await w.page('POST', `/m/afmelden?t=${w.link('afmelden')}`);
  await w.call('PATCH', `/v1/personen/${w.beheerder.id}`, { afgemeld: true });
  const created = await w.call('POST', '/v1/taken', {
    project: 'proef',
    titel: 'Lees de tekst',
    toegewezen_aan: w.deelnemer.id,
  });
  assert.equal(created.status, 201);
  const assign = (id: number) =>
    w.call('PATCH', `/v1/taken/${created.body.id}`, { toegewezen_aan: id });
  assert.equal((await assign(w.beheerder.id)).status, 200);

  const feed = await w.escalations();
  assert.deepEqual(
    feed.map((entry: { persoon: { id: number }; taken: { id: string }[] }) => ({
      persoon: entry.persoon.id,
      taken: entry.taken.map((t) => t.id),
    })),
    [
      { persoon: w.deelnemer.id, taken: [] },
      { persoon: w.beheerder.id, taken: [created.body.id] },
    ],
  );
  assert.equal(feed[0].titel, 'Camp: Deelnemer wil geen mail meer');

  const cursor = feed[1].id;
  assert.equal((await assign(w.deelnemer.id)).status, 200);
  const { body: next } = await w.call('GET', `/v1/escalaties?na=${cursor}`);
  assert.equal(next.length, 1);
  assert.ok(next[0].id > cursor);
  assert.equal(next[0].persoon.id, w.deelnemer.id);
  assert.deepEqual((await w.escalations()).slice(0, 2), feed);
});

test('a pause warning for a draft briefing says assignment mail waits for publication', async () => {
  const w = await world();
  const deadline = '2026-12-10';
  await w.call('PATCH', `/v1/personen/${w.deelnemer.id}`, { snooze_tot: deadline });
  await w.call('PATCH', `/v1/personen/${w.beheerder.id}`, { snooze_tot: deadline });
  const page = await w.call('POST', '/v1/paginas', { project: 'proef', titel: 'Concept' });
  const created = await w.call('POST', '/v1/taken', {
    project: 'proef',
    titel: 'Lees de tekst',
    pagina: page.body.id,
    deadline,
    toegewezen_aan: w.deelnemer.id,
  });
  const reassigned = await w.call('PATCH', `/v1/taken/${created.body.id}`, {
    toegewezen_aan: w.beheerder.id,
  });
  for (const result of [created, reassigned]) {
    assert.match(
      result.body.waarschuwing,
      /krijgt pas mail over de taak zodra je de briefing publiceert/i,
    );
    assert.match(result.body.waarschuwing, /herinneringen staan op pauze/i);
  }
  const feed = await w.escalations();
  assert.deepEqual(
    feed.map((entry: { persoon: { id: number } }) => entry.persoon.id),
    [w.beheerder.id],
  );
});

test('a deadline on the pause boundary escalates, a later deadline joins on extension', async () => {
  const w = await world();
  const url = `/m/pauzeren?t=${w.link('pauzeren')}`;
  await w.page('POST', url, { dagen: '7' });
  const assign = async (deadline: string) =>
    (
      await w.call('POST', '/v1/taken', {
        project: 'proef',
        titel: 'Mailpauze',
        deadline,
        toegewezen_aan: w.deelnemer.id,
      })
    ).body;
  const first = await assign('2026-12-10');
  const second = await assign('2026-12-11');
  assert.match(
    first.waarschuwing,
    /krijgt wel een mail over deze nieuwe taak\. De herinneringen staan op pauze/i,
  );
  assert.equal(second.waarschuwing, undefined);
  await w.page('POST', url, { dagen: '14' });
  const feed = await w.escalations();
  assert.equal(feed.length, 1);
  assert.equal(feed[0].tot, '2026-12-17');
  assert.deepEqual(
    feed[0].taken.map((t: { id: string }) => t.id),
    [first.id, second.id],
  );
  w.tick(15 * 24 * 60);
  assert.equal((await assign('2026-12-17')).waarschuwing, undefined);
  assert.deepEqual(await w.escalations(), feed);
});
