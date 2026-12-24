// SAM-4's klaar-als for mail: the mail at assignment (bundled, not under a concept), the daily
// reminder over a week with a weekend (at most one mail per person per day), escalation when
// the series runs out, and what pausing, unsubscribing and digest uit do. The mailer runs
// against the real app and database with a pinned clock; the transport keeps the mails.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, get, run } from '../opslag/db.ts';
import { verifyLink } from './maillinks.ts';
import { createMailer, localDay } from './mailer.ts';
import { isWorkday } from './rhythm.ts';
import { LINK_SECRET, PUBLIC_URL, seeded } from '../testing.ts';
import { memoryTransport, type Transport } from './transport.ts';

const TZ = 'Europe/Amsterdam';

async function world(start = '2026-11-30T09:00:00.000Z') {
  const t = await seeded();
  t.at(start);
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: TZ,
    linkSecret: LINK_SECRET,
  });
  const run = () => mailer.tick(t.now());
  /** Mails to the participant, by local day. */
  const toDeelnemer = () => mem.sent.filter((m) => m.to.email === 'deel@example.org');
  return { ...t, mem, run, toDeelnemer };
}

const task = (w: Awaited<ReturnType<typeof world>>, body: object) =>
  w.call('POST', '/v1/taken', { project: 'proef', toegewezen_aan: w.deelnemer.id, ...body });

/** Run the mailer every hour from now until `until`, as the service does every minute. */
async function runUntil(w: Awaited<ReturnType<typeof world>>, until: string) {
  const days: Record<string, string[]> = {};
  while (w.now().toISOString() < until) {
    const before = w.mem.sent.length;
    await w.run();
    for (const m of w.mem.sent.slice(before)) {
      const day = localDay(w.now(), TZ);
      (days[day] ??= []).push(m.subject);
    }
    w.tick(60);
  }
  return days;
}

test('no reminder goes out on Christmas Day or New Year’s Day (SAM-17)', async () => {
  const w = await world('2026-12-14T09:00:00.000Z'); // maandag
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-23' });
  await task(w, { titel: 'Feestdagkaart', deadline: '2026-12-25' });
  const days = await runUntil(w, '2027-01-05T12:00:00.000Z');
  assert.ok(!('2026-12-25' in days), 'niets op eerste kerstdag');
  assert.ok(!('2027-01-01' in days), 'niets op nieuwjaarsdag');
  for (const day of Object.keys(days)) assert.ok(isWorkday(day), `${day} is een werkdag`);
  // The series went on after the holidays.
  assert.ok('2026-12-28' in days);
  assert.ok('2027-01-04' in days);
});

test('one mail at assignment, after a quiet moment, with the links and List-Unsubscribe', async () => {
  const w = await world();
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-09' });
  await w.run();
  assert.equal(w.mem.sent.length, 0, 'not straight away: more may follow');
  w.tick(2);
  await task(w, { titel: 'Beeld kiezen' });
  w.tick(4);
  await w.run();
  assert.equal(w.mem.sent.length, 0, 'the second assignment restarted the quiet period');
  w.tick(2);
  await w.run();
  await w.run();
  assert.equal(w.mem.sent.length, 1, 'two tasks, one mail, once');
  const [m] = w.mem.sent;
  assert.equal(m!.to.email, 'deel@example.org');
  assert.equal(m!.subject, '2 nieuwe taken voor je');
  assert.match(m!.text, /Tekst aanleveren\nProefproject · deadline woensdag 9 december/);
  assert.match(m!.text, /Beeld kiezen\nProefproject · geen deadline/);
  assert.equal(m!.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  const unsub = /^<(.+)>$/.exec(m!.headers['List-Unsubscribe']!)![1]!;
  assert.ok(unsub.startsWith(`${PUBLIC_URL}/m/afmelden?t=`));
  const token = new URL(unsub).searchParams.get('t')!;
  assert.equal(verifyLink(LINK_SECRET, 'afmelden', token, w.now()), w.deelnemer.id);
  assert.match(m!.text, new RegExp(`Even geen herinneringen: ${PUBLIC_URL}/m/pauzeren\\?t=`));
  assert.ok(m!.text.includes(`${PUBLIC_URL}/mailinstellingen`));
  // Reassigning to the same person later is a new assignment, and a new mail.
  const sent = (await w.call('GET', `/v1/gebeurtenissen?persoon=${w.deelnemer.id}`)).body;
  assert.ok(sent.some((e: { soort: string }) => e.soort === 'mail.verstuurd'));
});

test('a task under a concept briefing is mailed when the briefing is published', async () => {
  const w = await world();
  const b = (await w.call('POST', '/v1/paginas', { project: 'proef', titel: 'Plan' })).body;
  await task(w, { titel: 'Onder concept', pagina: b.id });
  w.tick(10);
  await w.run();
  assert.equal(w.mem.sent.length, 0);
  await w.call('PATCH', `/v1/paginas/${b.id}`, { status: 'gepubliceerd' });
  await w.run();
  assert.equal(w.mem.sent.length, 1);
  assert.equal(w.mem.sent[0]!.subject, 'Nieuwe taak: Onder concept');
});

test('the series starts when the task becomes visible, not when it was made', async () => {
  // The scenario from the review: made under a concept on 23/11, deadline 27/11, published 7/12.
  const w = await world('2026-11-23T09:00:00.000Z'); // maandag
  const b = (await w.call('POST', '/v1/paginas', { project: 'proef', titel: 'Plan' })).body;
  await task(w, { titel: 'Onder concept', pagina: b.id, deadline: '2026-11-27' });
  const moved = (await task(w, { titel: 'Verhuisd', pagina: b.id, deadline: '2026-11-27' })).body
    .id;
  await runUntil(w, '2026-11-24T00:00:00.000Z');
  assert.equal(w.mem.sent.length, 0);

  w.at('2026-12-07T08:30:00.000Z'); // maandag, na het mailuur
  await w.call('PATCH', `/v1/taken/${moved}`, { pagina: null });
  await w.call('PATCH', `/v1/paginas/${b.id}`, { status: 'gepubliceerd' });
  const since = all(w.db, 'SELECT reeks_sinds FROM taken ORDER BY titel').map((r) => r.reeks_sinds);
  assert.deepEqual(since, [w.now().toISOString(), w.now().toISOString()]);

  const days = await runUntil(w, '2026-12-18T12:00:00.000Z');
  assert.deepEqual(days, {
    // The mail at assignment, and no reminder with it. The news that the page is out goes to
    // both members in the daily mail (SAM-19): the deelnemer's is his one daily mail.
    '2026-12-07': ['2 nieuwe taken voor je', 'Nieuws uit Camp', 'Nieuws uit Camp'],
    '2026-12-09': ['Herinnering: 2 taken'],
    '2026-12-11': ['Herinnering: 2 taken'],
    '2026-12-15': ['Herinnering: 2 taken'],
  });
  const escs = (await w.call('GET', '/v1/escalaties')).body;
  assert.equal(escs.length, 2);
  assert.ok(escs.every((e: { reden: string; tijd: string }) => e.reden === 'reeks_op'));
  assert.ok(escs.every((e: { tijd: string }) => e.tijd.startsWith('2026-12-17')));
});

test('a week with a weekend: the rhythm, one mail a day at most, then escalation', async () => {
  const w = await world('2026-11-30T09:00:00.000Z'); // maandag
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-09' }); // woensdag
  await task(w, { titel: 'Logo leveren', deadline: '2026-12-09' });
  const days = await runUntil(w, '2026-12-24T12:00:00.000Z');
  assert.deepEqual(Object.keys(days), [
    '2026-11-30', // toewijzing
    '2026-12-04', // drie werkdagen voor
    '2026-12-09', // deadline
    '2026-12-11',
    '2026-12-15',
    '2026-12-17',
  ]);
  for (const [day, subjects] of Object.entries(days)) {
    assert.ok(isWorkday(day), `${day} is een werkdag`);
    assert.equal(subjects.length, 1, `${day}: één mail`);
  }
  assert.equal(days['2026-12-04']![0], 'Herinnering: 2 taken');
  const reminder = w.toDeelnemer().find((m) => m.subject === 'Herinnering: 2 taken')!;
  assert.match(reminder.text, /deadline woensdag 9 december/);
  assert.match(w.toDeelnemer().at(-1)!.text, /deadline was woensdag 9 december/);
  // The morning, not before: 08:00 Amsterdam is 07:00 UTC in December.
  const firstReminder = all(
    w.db,
    `SELECT aangemaakt FROM mails WHERE soort = 'herinnering' ORDER BY id`,
  )[0]!;
  assert.equal(firstReminder.aangemaakt, '2026-12-04T07:00:00.000Z');

  const esc = (await w.call('GET', '/v1/escalaties')).body;
  assert.equal(esc.length, 2, 'one per task, two working days after the third');
  assert.equal(esc[0].reden, 'reeks_op');
  assert.equal(esc[0].tijd.slice(0, 10), '2026-12-21');
  assert.match(esc[0].titel, /^Camp: Deelnemer heeft ".+" na drie herinneringen nog niet gedaan$/);
  assert.equal(esc[0].url, `${PUBLIC_URL}/t/${esc[0].taken[0].id}`);
  assert.deepEqual(
    (await w.call('GET', `/v1/escalaties?na=${esc[0].id}`)).body.map((e: { id: number }) => e.id),
    [esc[1].id],
  );
  // And after the escalation it stays quiet.
  const more = await runUntil(w, '2027-01-08T12:00:00.000Z');
  assert.deepEqual(more, {});
  assert.equal((await w.call('GET', '/v1/escalaties')).body.length, 2);
});

test('done is done: a task reported done gets no reminders', async () => {
  const w = await world();
  const t = (await task(w, { titel: 'Snel klaar', deadline: '2026-12-09' })).body;
  await runUntil(w, '2026-12-01T12:00:00.000Z');
  await w.call('POST', `/v1/taken/${t.id}/klaar-melden`, {});
  assert.deepEqual(await runUntil(w, '2026-12-31T12:00:00.000Z'), {});
});

test('a new deadline starts a new series', async () => {
  const w = await world();
  const t = (await task(w, { titel: 'Verschuift', deadline: '2026-12-02' })).body;
  await runUntil(w, '2026-12-08T12:00:00.000Z'); // deadline + na1 (vrijdag 4) gehad
  await w.call('PATCH', `/v1/taken/${t.id}`, { deadline: '2026-12-16' });
  const days = await runUntil(w, '2026-12-17T12:00:00.000Z');
  // 9 December: the news of the new deadline, in the daily mail (SAM-19).
  assert.deepEqual(days['2026-12-09'], ['Nieuws uit Camp']);
  assert.deepEqual(Object.keys(days), ['2026-12-09', '2026-12-11', '2026-12-16']);
});

test('digest uit: no reminder mails, but the series still runs out and escalates', async () => {
  const w = await world();
  await w.call('PATCH', `/v1/personen/${w.deelnemer.id}`, { digest: false });
  await task(w, { titel: 'Stil', deadline: '2026-12-09' });
  const days = await runUntil(w, '2026-12-24T12:00:00.000Z');
  assert.deepEqual(Object.keys(days), ['2026-11-30'], 'only the mail at assignment');
  const skipped = all(w.db, `SELECT count(*) AS n FROM mails WHERE status = 'overgeslagen'`)[0]!;
  assert.equal(skipped.n, 5);
  assert.equal((await w.call('GET', '/v1/escalaties')).body.length, 1);
});

/** Run the mailer every minute from now until `until`. */
async function everyMinute(w: Awaited<ReturnType<typeof world>>, until: string) {
  while (w.now().toISOString() < until) {
    await w.run();
    w.tick(1);
  }
}

test('an outage of an hour at the mail hour: the reminder still goes that same day', async () => {
  const w = await world(); // maandag 30 november
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-09' });
  await runUntil(w, '2026-12-04T07:00:00.000Z'); // vrijdag, het mailuur (08:00 in Amsterdam)
  const before = w.mem.sent.length;
  w.mem.state.fail = true;
  await everyMinute(w, '2026-12-04T08:00:00.000Z');
  w.mem.state.fail = false;
  await everyMinute(w, '2026-12-04T10:00:00.000Z');
  assert.deepEqual(
    w.mem.sent.slice(before).map((m) => m.subject),
    ['Herinnering: Tekst aanleveren (deadline woensdag 9 december)'],
    'one reminder, that same morning',
  );
  // Spread out, not hammered: 07:00, 07:01, 07:06, 07:21, 07:51 fail, 08:51 goes.
  const [mail] = all(
    w.db,
    `SELECT status, pogingen, verstuurd_op, fout FROM mails WHERE soort = 'herinnering'`,
  );
  assert.deepEqual(
    { ...mail },
    { status: 'verstuurd', pogingen: 6, verstuurd_op: '2026-12-04T08:51:00.000Z', fout: null },
  );
  assert.deepEqual((await w.call('GET', '/v1/escalaties')).body, []);
});

test('a mail at assignment that keeps failing is given up after a day, and reaches Jaap', async () => {
  const w = await world();
  const t = (await task(w, { titel: 'Valt om' })).body;
  w.tick(10);
  w.mem.state.fail = true;
  const queued = w.now().getTime();
  await runUntil(w, new Date(queued + 23.5 * 3_600_000).toISOString());
  const [busy] = all(w.db, 'SELECT status, pogingen FROM mails');
  assert.deepEqual({ ...busy }, { status: 'wachtrij', pogingen: 24 }, 'still trying, hourly');
  await runUntil(w, new Date(queued + 25 * 3_600_000).toISOString());
  const [mail] = all(w.db, 'SELECT id, status, pogingen, fout FROM mails');
  assert.deepEqual(
    { ...mail, id: 0 },
    { id: 0, status: 'mislukt', pogingen: 25, fout: 'proeffout' },
  );
  const log = (await w.call('GET', `/v1/gebeurtenissen?persoon=${w.deelnemer.id}`)).body;
  assert.ok(log.some((e: { soort: string }) => e.soort === 'mail.mislukt'));
  const [esc] = (await w.call('GET', '/v1/escalaties')).body;
  assert.equal(esc.reden, 'mail_mislukt');
  assert.equal(esc.titel, 'Camp: de mail bij toewijzen aan Deelnemer kwam niet aan (1 taak)');
  assert.equal(esc.url, `${PUBLIC_URL}/t/${t.id}`);
  assert.deepEqual(
    { mail: esc.mail, soort: esc.soort, fout: esc.fout, project: esc.project },
    { mail: mail!.id, soort: 'toegewezen', fout: 'proeffout', project: 'proef' },
  );
  // Given up is given up: no more tries, no second escalation.
  await runUntil(w, new Date(queued + 30 * 3_600_000).toISOString());
  assert.equal(all(w.db, 'SELECT pogingen FROM mails')[0]!.pogingen, 25);
  assert.equal((await w.call('GET', '/v1/escalaties')).body.length, 1);
});

test('a reminder that fails all day is given up that evening, and reaches Jaap', async () => {
  const w = await world();
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-09' });
  await runUntil(w, '2026-12-04T07:00:00.000Z');
  w.mem.state.fail = true;
  await runUntil(w, '2026-12-04T23:00:00.000Z'); // middernacht in Amsterdam
  const [mail] = all(w.db, `SELECT status, fout FROM mails WHERE soort = 'herinnering'`);
  assert.deepEqual({ ...mail }, { status: 'mislukt', fout: 'proeffout' });
  const [esc] = (await w.call('GET', '/v1/escalaties')).body;
  assert.equal(esc.reden, 'mail_mislukt');
  assert.equal(esc.soort, 'herinnering');
  assert.equal(esc.titel, 'Camp: de herinnering aan Deelnemer kwam niet aan (1 taak)');
  assert.ok(esc.tijd < '2026-12-04T23:00:00.000Z', 'on its own day, not the next morning');
});

test('a reminder left in the queue does not go out on a later day', async () => {
  const w = await world(); // maandag 30 november
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-09' }); // woensdag
  await runUntil(w, '2026-12-09T07:00:00.000Z'); // tot woensdag, het mailuur
  const before = w.mem.sent.length;
  // Wednesday the send fails twice, then the service is down (a deploy is enough).
  w.mem.state.fail = true;
  await w.run();
  w.tick(1);
  await w.run();
  w.mem.state.fail = false;
  w.at('2026-12-10T09:00:00.000Z'); // donderdag
  await w.run();
  assert.equal(w.mem.sent.length, before, 'no "deadline vandaag" for a deadline of yesterday');
  // It was tried and failed, so it failed: the transport error stays, and Jaap hears of it.
  const [wed] = all(w.db, `SELECT status, pogingen, fout FROM mails WHERE dag = '2026-12-09'`);
  assert.deepEqual({ ...wed }, { status: 'mislukt', pogingen: 2, fout: 'proeffout' });
  const escs = (await w.call('GET', '/v1/escalaties')).body;
  assert.deepEqual(
    escs.map((e: { reden: string; soort: string }) => [e.reden, e.soort]),
    [['mail_mislukt', 'herinnering']],
  );
  // The series counts it, and goes on as it would have: the next one on Friday.
  const days = await runUntil(w, '2026-12-11T12:00:00.000Z');
  assert.deepEqual(Object.keys(days), ['2026-12-11']);
  assert.match(w.mem.sent.at(-1)!.text, /deadline was woensdag 9 december/);
});

test('a queued mail leaves out a task that was closed or handed on since', async () => {
  const w = await world();
  const ids: string[] = [];
  for (const titel of ['Blijft', 'Wordt afgerond', 'Gaat naar een ander'])
    ids.push((await task(w, { titel, deadline: '2026-12-09' })).body.id);
  w.tick(10);
  w.mem.state.fail = true;
  await w.run(); // the mail at assignment, queued with all three
  w.mem.state.fail = false;
  await w.call('POST', `/v1/taken/${ids[1]}/afronden`);
  await w.call('PATCH', `/v1/taken/${ids[2]}`, { toegewezen_aan: w.beheerder.id });
  w.tick(1);
  await w.run();
  const [mail] = w.toDeelnemer();
  assert.equal(mail!.subject, 'Nieuwe taak: Blijft');
  assert.doesNotMatch(mail!.text, /Wordt afgerond|Gaat naar een ander/);
});

test('nobody who unsubscribed gets mail, and the owner can turn it back on', async () => {
  const w = await world();
  await w.call('PATCH', `/v1/personen/${w.deelnemer.id}`, { afgemeld: true });
  await task(w, { titel: 'Niet mailen', deadline: '2026-12-09' });
  assert.deepEqual(await runUntil(w, '2026-12-10T12:00:00.000Z'), {});
  const p = (await w.call('PATCH', `/v1/personen/${w.deelnemer.id}`, { afgemeld: false })).body;
  assert.equal(p.afgemeld_op, null);
  const days = await runUntil(w, '2026-12-10T18:00:00.000Z');
  assert.deepEqual(Object.values(days).flat(), ['Nieuwe taak: Niet mailen']);
});

test("the escalations are the owner's only", async () => {
  const w = await world();
  const { twoProjects } = await import('../testing.ts');
  const t2 = await twoProjects();
  assert.equal((await t2.asDeelnemerA('GET', '/v1/escalaties')).status, 404);
  assert.equal((await t2.asAgentA('GET', '/v1/escalaties')).status, 404);
  assert.equal((await w.call('GET', '/v1/escalaties?na=x')).status, 422);
});

test('mail that is half set up does not start', async () => {
  const { configErrors, loadConfig } = await import('../config.ts');
  const base = { SAMEN_TOKEN: 't'.repeat(40), AUTH_SECRET: 'a'.repeat(40) };
  const errors = (env: Record<string, string>) => configErrors(loadConfig({ ...base, ...env }));
  assert.deepEqual(errors({}), [], 'mail is off by default');
  assert.deepEqual(errors({ MAIL_TRANSPORT: 'smtp' }), ['MAIL_TRANSPORT is uit, log, tem of leeg']);
  assert.deepEqual(errors({ MAIL_TRANSPORT: 'log' }), [
    'MAIL_LINK_SECRET ontbreekt of is korter dan 32 tekens',
  ]);
  // Its own key: not the cookie secret, not the owner token, not a project token.
  const own =
    'MAIL_LINK_SECRET moet een eigen waarde zijn, niet die van AUTH_SECRET, SAMEN_TOKEN of een projecttoken';
  for (const same of [base.AUTH_SECRET, base.SAMEN_TOKEN])
    assert.deepEqual(errors({ MAIL_TRANSPORT: 'log', MAIL_LINK_SECRET: same }), [own]);
  const link = { MAIL_LINK_SECRET: 'l'.repeat(40) };
  assert.deepEqual(errors({ MAIL_TRANSPORT: 'log', ...link }), []);
  assert.deepEqual(errors({ MAIL_TRANSPORT: 'tem', ...link }), [
    'MAIL_TRANSPORT=tem, maar TEM_SECRET_KEY ontbreekt',
    'MAIL_TRANSPORT=tem, maar TEM_PROJECT_ID ontbreekt',
  ]);
  const tem = { MAIL_TRANSPORT: 'tem', TEM_SECRET_KEY: 'k', TEM_PROJECT_ID: 'p', ...link };
  assert.deepEqual(errors(tem), []);
  assert.deepEqual(errors({ ...tem, SAMEN_MAIL_UUR: '25', MAIL_FROM: 'geen adres' }), [
    'MAIL_FROM is geen mailadres',
    'SAMEN_MAIL_UUR is een heel uur van 0 tot 23',
  ]);
  assert.equal(loadConfig(base).mail.from.email, 'samen@camp.dreamkit.eu');
});

test('the link key holds with mail off too, because /m/* checks links with it', async () => {
  const { configErrors, loadConfig } = await import('../config.ts');
  const { sha256 } = await import('../toegang/project-tokens.ts');
  const agent = 'p'.repeat(40);
  const base = {
    SAMEN_TOKEN: 't'.repeat(40),
    AUTH_SECRET: 'a'.repeat(40),
    SAMEN_PROJECT_TOKENS: `tafel-agent ${sha256(agent).toString('hex')} tafel`,
  };
  const errors = (env: Record<string, string>) => configErrors(loadConfig({ ...base, ...env }));
  const own =
    'MAIL_LINK_SECRET moet een eigen waarde zijn, niet die van AUTH_SECRET, SAMEN_TOKEN of een projecttoken';
  // Missing is only an error when mail goes out.
  assert.deepEqual(errors({}), []);
  assert.deepEqual(errors({ MAIL_TRANSPORT: 'uit' }), []);
  // Set but weak, or someone else's: stops the service whatever the transport.
  for (const MAIL_TRANSPORT of ['uit', 'log']) {
    assert.deepEqual(errors({ MAIL_TRANSPORT, MAIL_LINK_SECRET: 'kort' }), [
      'MAIL_LINK_SECRET ontbreekt of is korter dan 32 tekens',
    ]);
    for (const same of [base.AUTH_SECRET, base.SAMEN_TOKEN, agent])
      assert.deepEqual(errors({ MAIL_TRANSPORT, MAIL_LINK_SECRET: same }), [own], same);
    assert.deepEqual(errors({ MAIL_TRANSPORT, MAIL_LINK_SECRET: 'l'.repeat(40) }), []);
  }
});

test('workers share a claim and reconcile a TEM timeout without another POST', async () => {
  const w = await world('2026-12-04T07:00:00.000Z');
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-04' });
  run(w.db, "UPDATE taken SET toegewezen_op = NULL, reeks_sinds = '2026-12-03T07:00:00.000Z'");
  let rejectSend!: (error: Error) => void;
  let markStarted!: () => void;
  const result = new Promise<string>((_, reject) => {
    rejectSend = reject;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let sends = 0;
  let lookups = 0;
  const transport: Transport = {
    send() {
      sends++;
      markStarted();
      return result;
    },
    async findAccepted({ email, subject, since, until }) {
      lookups++;
      assert.equal(email, 'deel@example.org');
      assert.equal(
        subject,
        get(w.db, "SELECT onderwerp FROM mails WHERE soort = 'herinnering'")!.onderwerp,
      );
      const accepted = '2026-12-04T07:00:03.000Z';
      assert.ok(since.toISOString() < accepted && accepted < until.toISOString());
      return { id: 'tem-1', createdAt: accepted };
    },
  };
  const makeWorker = () =>
    createMailer({
      db: w.db,
      transport,
      publicUrl: PUBLIC_URL,
      timeZone: TZ,
      linkSecret: LINK_SECRET,
    });
  const first = makeWorker().tick(w.now());
  await started;
  await makeWorker().tick(w.now());
  assert.equal(sends, 1);
  rejectSend(new DOMException('timeout', 'TimeoutError'));
  await first;
  w.tick(2);
  await makeWorker().tick(w.now());
  assert.equal(sends, 1);
  assert.equal(lookups, 0);
  w.tick(4);
  // A fresh worker reconciles using the original envelope, even after an address change.
  run(w.db, 'UPDATE personen SET email = ? WHERE id = ?', 'nieuw@example.org', w.deelnemer.id);
  await makeWorker().tick(w.now());
  assert.equal(sends, 1);
  assert.equal(lookups, 1);
  assert.deepEqual(
    { ...get(w.db, 'SELECT status, pogingen, bericht_id, verstuurd_op FROM mails') },
    {
      status: 'verstuurd',
      pogingen: 1,
      bericht_id: 'tem-1',
      verstuurd_op: '2026-12-04T07:00:03.000Z',
    },
  );
});

test('a failed database commit after POST survives restart and escalates after two inconclusive lookups', async () => {
  const w = await world('2026-12-04T07:00:00.000Z');
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-04' });
  run(w.db, "UPDATE taken SET toegewezen_op = NULL, reeks_sinds = '2026-12-03T07:00:00.000Z'");
  w.db.exec(`
    CREATE TRIGGER proef_fout BEFORE INSERT ON gebeurtenissen
    WHEN NEW.soort = 'mail.verstuurd'
    BEGIN SELECT RAISE(ABORT, 'proeffout registratie'); END;
  `);
  let sends = 0;
  let lookups = 0;
  const transport: Transport = {
    async send() {
      return `tem-${++sends}`;
    },
    async findAccepted() {
      if (++lookups === 1) throw new Error('proeffout verzendlog');
      return null;
    },
  };
  const makeWorker = () =>
    createMailer({
      db: w.db,
      transport,
      publicUrl: PUBLIC_URL,
      timeZone: TZ,
      linkSecret: LINK_SECRET,
    });
  await assert.rejects(makeWorker().tick(w.now()), /proeffout registratie/);
  w.db.exec('DROP TRIGGER proef_fout');
  assert.equal(get(w.db, 'SELECT status FROM mails')?.status, 'wachtrij');
  w.tick(6);
  await makeWorker().tick(w.now());
  assert.equal(get(w.db, 'SELECT status FROM mails')?.status, 'wachtrij');
  w.tick(5);
  await makeWorker().tick(w.now());
  assert.equal(sends, 1);
  assert.equal(lookups, 2);
  const [esc] = (await w.call('GET', '/v1/escalaties')).body;
  assert.equal(esc.titel, 'Camp: verzending van de dagmail aan Deelnemer niet bevestigd');
  assert.match(esc.fout, /Controleer het verzendlog van Scaleway TEM/);
  w.tick(5);
  await makeWorker().tick(w.now());
  assert.equal(sends, 1);
  assert.equal((await w.call('GET', '/v1/escalaties')).body.length, 1);
});

test('an explicitly refused dagmail keeps its normal retry schedule', async () => {
  const w = await world('2026-12-04T07:00:00.000Z');
  await task(w, { titel: 'Tekst aanleveren', deadline: '2026-12-04' });
  run(w.db, "UPDATE taken SET toegewezen_op = NULL, reeks_sinds = '2026-12-03T07:00:00.000Z'");
  w.mem.state.fail = true;
  await w.run();
  assert.deepEqual(
    { ...get(w.db, 'SELECT status, volgende_poging, verzendclaim_tot FROM mails') },
    { status: 'wachtrij', volgende_poging: '2026-12-04T07:01:00.000Z', verzendclaim_tot: null },
  );
  w.mem.state.fail = false;
  await w.run();
  assert.equal(w.mem.sent.length, 0);
  w.tick(1);
  await w.run();
  assert.equal(w.mem.sent.length, 1);
  assert.equal(get(w.db, 'SELECT pogingen FROM mails')?.pogingen, 2);
});
