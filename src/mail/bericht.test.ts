// SAM-143: the one message per working day, every reason to send it or not, the three mail
// settings, a pause, and the mail about a task that cannot wait. The mailer runs against the real
// app and database with a pinned clock. 4 December 2026 is a Friday; Amsterdam is UTC+1.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, get, run } from '../opslag/db.ts';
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
  // The tasks of the fixture are done, so a list starts empty.
  for (const id of [t.ids.taakA, t.ids.taakBeheerA, t.ids.taakB])
    assert.equal((await t.owner('POST', `/v1/taken/${id}/afronden`, {})).status, 200);
  run(t.db, 'UPDATE inboxitems SET gelezen = 1');
  const at = (time: string) => t.at(`${time}Z`);
  /** The mails that go to someone in one round of the mailer. */
  const tick = async (time: string, email = 'deel-a@example.org') => {
    at(time);
    const from = mem.sent.length;
    await mailer.tick(t.now());
    return mem.sent.slice(from).filter((m) => m.to.email === email);
  };
  const taak = async (body: object = {}, wie = t.owner) => {
    const r = await wie('POST', '/v1/taken', {
      project: 'a',
      titel: 'Beeld voor de poster',
      toegewezen_aan: t.people.deelnemerA.id,
      ...body,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  };
  const reageer = async (wie: typeof t.owner, id: string, body: object) => {
    const r = await wie('POST', `/v1/taken/${id}/reacties`, body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
  };
  const niveau = async (niveau: string) =>
    assert.equal(
      (await t.asDeelnemerA('PATCH', '/v1/mijn-mailinstellingen', { niveau })).status,
      200,
    );
  /** Up to Monday 7 December after the message, with nothing to say on either day. */
  const rustig = async () => {
    for (const dag of ['04', '07']) assert.deepEqual(await tick(`2026-12-${dag}T07:00:00`), []);
  };
  /** What goes to someone with the mailer running every minute, as [time, subject]. */
  const elkeMinuut = async (van: string, tot: string) => {
    const uit: [string, string][] = [];
    for (let nu = Date.parse(`${van}Z`); nu <= Date.parse(`${tot}Z`); nu += 60_000) {
      const tijd = new Date(nu).toISOString().slice(0, 19);
      for (const m of await tick(tijd)) uit.push([tijd, m.subject]);
    }
    return uit;
  };
  return { ...t, mem, at, tick, taak, reageer, niveau, rustig, elkeMinuut };
}

/** 08.00 in Amsterdam on a day of December 2026. */
const acht = (dag: number) => `2026-12-${String(dag).padStart(2, '0')}T07:00:00`;
const op = (dag: number, tijd: string) => `2026-12-${String(dag).padStart(2, '0')}T${tijd}:00`;

test('a new task without a deadline waits for eight o’clock, and is told once', async () => {
  const t = await world();
  t.at(op(3, '10:00'));
  const id = await t.taak({ vraag: 'Welk beeld kies je?' });
  assert.deepEqual(await t.tick(op(3, '10:30')), []);
  assert.deepEqual(await t.tick(op(4, '06:59')), []);
  const [mail, ...rest] = await t.tick(acht(4));
  assert.equal(rest.length, 0);
  assert.equal(mail!.subject, 'Voor je in Camp: Welk beeld kies je?');
  assert.match(mail!.text, /^Er ligt één punt bij je in Camp\.$/m);
  assert.ok(
    mail!.text.includes(
      `Welk beeld kies je?\nBeeld voor de poster · Project A · geen deadline\nGeef antwoord: ${PUBLIC_URL}/t/${id}\n`,
    ),
  );
  assert.ok(mail!.html.includes(`href="${PUBLIC_URL}/t/${id}"`));
  assert.equal(mail!.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.deepEqual(await t.tick(op(4, '12:00')), []);
  // Monday is the first of the week; Tuesday there is nothing new.
  assert.equal((await t.tick(acht(7))).length, 1);
  assert.deepEqual(await t.tick(acht(8)), []);
});

test('news alone is no reason, and becomes one line with a link in the next message', async () => {
  const t = await world();
  const id = await t.taak();
  await t.tick(acht(4));
  await t.tick(acht(7));
  t.at(op(7, '10:00'));
  for (const titel of ['Het plan', 'De planning'])
    await t.owner('POST', '/v1/paginas', { project: 'a', titel, status: 'gepubliceerd' });
  await t.owner('PATCH', `/v1/taken/${id}`, { titel: 'Beeld voor het affiche' });
  await t.reageer(t.owner, id, { tekst: 'Ter info.', beurt: 'meldt' });
  assert.deepEqual(await t.tick(op(7, '11:00')), []);
  assert.deepEqual(await t.tick(acht(8)), []);
  await t.taak({ titel: 'Tweede taak' });
  const [mail] = await t.tick(acht(9));
  assert.equal(mail!.subject, '2 punten voor je in Camp');
  // The changes of a task that stands in the message are not counted besides.
  assert.match(mail!.text, new RegExp(`Ook nieuw in Camp: 2 meldingen\\n${PUBLIC_URL}/meldingen`));
  assert.match(mail!.html, /Ook nieuw in Camp: <a href="[^"]+\/meldingen"[^>]*>2 meldingen<\/a>/);
  assert.doesNotMatch(mail!.text, /Het plan|De planning|Ter info/);
  await t.taak({ titel: 'Derde taak' });
  assert.doesNotMatch((await t.tick(acht(10)))[0]!.text, /Ook nieuw/, 'told once');
});

test('given back or reopened is asked anew; answered is one line', async () => {
  const t = await world();
  const id = await t.taak();
  const ander = await t.taak({ titel: 'Tekst aanleveren' });
  await t.tick(acht(4));
  await t.tick(acht(7));
  t.at(op(7, '10:00'));
  await t.reageer(t.asDeelnemerA, id, { tekst: 'Zie de map.' });
  await t.owner('POST', `/v1/taken/${ander}/afronden`, {});
  assert.deepEqual(await t.tick(acht(8)), [], 'both are off the list');
  t.at(op(8, '10:00'));
  await t.owner('POST', `/v1/taken/${ander}/heropenen`, { tekst: 'De bron ontbreekt.' });
  const [heropend] = await t.tick(acht(9));
  assert.equal(heropend!.subject, 'Voor je in Camp: Tekst aanleveren');
  assert.match(heropend!.text, /Eén punt dat je beantwoordde, ligt nu bij Jaap\./);
  assert.doesNotMatch(heropend!.text, /Beeld voor de poster/);
  t.at(op(9, '10:00'));
  await t.reageer(t.owner, id, { tekst: 'Mag het liggend?' });
  const [terug] = await t.tick(acht(10));
  assert.equal(terug!.subject, '2 punten voor je in Camp');
  assert.doesNotMatch(terug!.text, /beantwoordde/);
});

test('a mention or a page shared with someone has its own line; a hidden one has none', async () => {
  const t = await world();
  await t.rustig();
  const wie = t.people.deelnemerA.id;
  t.at(op(7, '10:00'));
  const vanAnder = await t.taak({ toegewezen_aan: t.people.beheerderA.id });
  await t.reageer(t.asBeheerderA, vanAnder, { tekst: 'Kijk je mee?', vermeldingen: [wie] });
  await t.reageer(t.asBeheerderA, vanAnder, { tekst: 'En hier?', vermeldingen: [wie] });
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  await t.asBeheerderA('POST', `${pagina}/reacties`, { tekst: 'Jij ook?', vermeldingen: [wie] });
  const [mail] = await t.tick(acht(8));
  assert.equal(mail!.subject, '2 punten voor je in Camp');
  assert.ok(
    mail!.text.includes(
      `Beheerder A vermeldde je bij "Beeld voor de poster"\nOpen in Camp: ${PUBLIC_URL}/t/${vanAnder}`,
    ),
  );
  assert.ok(mail!.text.includes(`Open in Camp: ${PUBLIC_URL}/b/${t.ids.gepubliceerdA}`));
  assert.doesNotMatch(mail!.text, /Ook nieuw/, 'what the message tells is not counted besides');
  assert.deepEqual(await t.tick(acht(9)), []);

  // A mention under a task that lies with them is that task, not a second line.
  t.at(op(9, '10:00'));
  const eigen = await t.taak({ titel: 'Eigen taak' });
  await t.reageer(t.asBeheerderA, eigen, { tekst: 'Zie ook dit.', vermeldingen: [wie] });
  assert.equal((await t.tick(acht(10)))[0]!.subject, 'Voor je in Camp: Eigen taak');

  // Out of sight before the message goes: no reason, no line.
  t.at(op(10, '10:00'));
  await t.asBeheerderA('POST', `${pagina}/reacties`, { tekst: 'Nog iets', vermeldingen: [wie] });
  await t.owner('PATCH', pagina, { status: 'concept' });
  assert.deepEqual(await t.tick(acht(11)), []);
});

test('a mention under a task that was told before is a reason, and stands with that task', async () => {
  for (const vanJaap of [false, true]) {
    const t = await world();
    const wie = t.people.deelnemerA.id;
    const id = await t.taak({ titel: 'Ligt er al' });
    for (const dag of [4, 7]) assert.equal((await t.tick(acht(dag))).length, 1);
    t.at(op(7, '10:00'));
    let auteur = t.owner;
    if (!vanJaap) {
      const collega = { naam: 'Collega', email: 'collega@example.org' };
      const { body } = await t.owner('POST', '/v1/personen', collega);
      await t.owner('PUT', `/v1/projecten/a/leden/${body.id}`, {});
      const { session } = await t.login({
        sub: 'sub-collega',
        email: collega.email,
        email_verified: true,
      });
      auteur = t.as({ cookie: session! });
    }
    await t.reageer(auteur, id, {
      tekst: 'Wat vind jij?',
      vermeldingen: [wie],
      ...(vanJaap && { beurt: 'meldt' }),
    });
    const [mail, ...rest] = await t.tick(acht(8));
    assert.equal(rest.length, 0);
    assert.equal(mail!.subject, 'Voor je in Camp: Ligt er al');
    const door = vanJaap ? 'Jaap' : 'Collega';
    assert.ok(
      mail!.text.includes(`Ligt er al\n${door} vermeldde je · Project A · geen deadline\n`),
    );
    assert.equal(mail!.text.split(`/t/${id}`).length, 2, 'the task stands there once');
    assert.deepEqual(await t.tick(acht(9)), [], 'told once');
  }
});

test('other news that the mailer before SAM-143 held back is no reason and no mention', async () => {
  const t = await world();
  await t.rustig();
  const wie = t.people.deelnemerA.id;
  t.at(op(7, '10:00'));
  const { body } = await t.owner('POST', '/v1/paginas', {
    project: 'a',
    titel: 'Nieuwe pagina',
    status: 'gepubliceerd',
  });
  const nieuws = get(
    t.db,
    'SELECT max(id) AS id FROM gebeurtenissen WHERE pagina_id = ?',
    body.id,
  )!;
  const mail = run(
    t.db,
    `INSERT INTO mails (persoon_id, soort, dag, onderwerp, status, fout, aangemaakt)
     VALUES (?, 'direct', '2026-12-07', '', 'overgeslagen', 'naar dagmail', ?)`,
    wie,
    '2026-12-07T10:00:00.000Z',
  ).lastInsertRowid;
  run(
    t.db,
    'INSERT INTO mail_gebeurtenissen (mail_id, gebeurtenis_id, uitgesteld) VALUES (?, ?, 1)',
    mail,
    nieuws.id as number,
  );
  assert.deepEqual(await t.tick(acht(8)), []);
  await t.taak();
  assert.doesNotMatch((await t.tick(acht(9)))[0]!.text, /vermeldde je/);
});

test('the first working day of the week brings the list again, also after a holiday', async () => {
  const t = await world();
  await t.taak();
  await t.taak({ titel: 'Zonder herinnering', herinneren: 'uit' });
  t.at('2027-03-25T09:00:00');
  const stil = await t.taak({ titel: 'Alleen deze', herinneren: 'uit' });
  await t.tick('2027-03-26T07:00:00'); // vrijdag
  assert.deepEqual(await t.tick('2027-03-29T06:00:00'), [], 'tweede paasdag');
  const [dinsdag] = await t.tick('2027-03-30T06:00:00'); // 08.00 zomertijd
  assert.equal(dinsdag!.subject, '3 punten voor je in Camp', 'all of them, whatever the reason');
  assert.deepEqual(await t.tick('2027-03-31T06:00:00'), []);

  // `herinneren: uit` keeps a task on the list and is no reason of its own.
  for (const { id } of all(t.db, "SELECT id FROM taken WHERE status = 'open'"))
    if (id !== stil) await t.owner('POST', `/v1/taken/${id}/afronden`, {});
  assert.deepEqual(await t.tick('2027-04-05T06:00:00'), []);
});

test('a step of the reminder rhythm is a reason, and the message has the whole list', async () => {
  const t = await world();
  await t.taak({ titel: 'Zonder datum' });
  await t.taak({ titel: 'Met datum', deadline: '2026-12-10' });
  await t.tick(acht(4));
  assert.equal((await t.tick(acht(7))).length, 1, 'drie werkdagen ervoor, en maandag');
  assert.deepEqual(await t.tick(acht(8)), []);
  assert.deepEqual(await t.tick(acht(9)), []);
  const [mail] = await t.tick(acht(10));
  assert.match(mail!.text, /Met datum\nProject A · deadline vandaag[\s\S]*Zonder datum\n/);
  assert.deepEqual(await t.tick(acht(11)), []);
  const [laat] = await t.tick(acht(14));
  assert.match(laat!.text, /deadline was donderdag 10 december/);
  assert.match(laat!.text, /Lukt het niet, of is het al gedaan\?/);
  assert.deepEqual(
    all(t.db, "SELECT stap FROM mail_taken WHERE stap IN ('voor', 'deadline', 'na1')").map(
      (r) => r.stap,
    ),
    ['voor', 'deadline', 'na1'],
  );
});

test('a task under a concept is asked when it becomes visible, one gone by eight is not', async () => {
  const t = await world();
  await t.rustig();
  t.at(op(7, '10:00'));
  await t.taak({ titel: 'Onder concept', pagina: t.ids.conceptA, deadline: '2026-12-08' });
  const weg = await t.taak({ titel: 'Al vervallen' });
  await t.owner('POST', `/v1/taken/${weg}/vervallen`, { tekst: 'Niet meer nodig' });
  assert.deepEqual(await t.tick(op(7, '10:10')), []);
  assert.deepEqual(await t.tick(acht(8)), []);
  await t.owner('PATCH', `/v1/paginas/${t.ids.conceptA}`, { status: 'gepubliceerd' });
  const [mail] = await t.tick(op(8, '10:00'));
  assert.equal(mail!.subject, 'Snel nodig: Onder concept');
});

test('what someone gives themselves is not asked of them', async () => {
  const t = await world();
  await t.tick(acht(4));
  t.at(op(7, '10:00'));
  await t.tick(op(7, '10:00'));
  const id = await t.taak(
    { titel: 'Voor mijzelf', toegewezen_aan: t.people.beheerderA.id },
    t.asBeheerderA,
  );
  await t.reageer(t.asBeheerderA, id, { tekst: 'Notitie' });
  assert.deepEqual(await t.tick(acht(8), 'beheer-a@example.org'), []);
  const [maandag] = await t.tick(acht(14), 'beheer-a@example.org');
  assert.equal(maandag!.subject, 'Voor je in Camp: Voor mijzelf');
});

test('an answer comes back to the member who made the task', async () => {
  const t = await world();
  const id = await t.taak({}, t.asBeheerderA);
  await t.tick(acht(4));
  await t.tick(acht(7));
  t.at(op(7, '10:00'));
  await t.asDeelnemerA('POST', `/v1/taken/${id}/klaar-melden`, {});
  const [mail] = await t.tick(acht(8), 'beheer-a@example.org');
  assert.match(mail!.text, /Beeld voor de poster\nKlaar gemeld door Deelnemer A · Project A/);
});

for (const [niveau, nieuw, vermeld, maandag, nadert] of [
  ['alles', 1, 1, 1, 0],
  ['dagmail', 1, 1, 1, 0],
  // Not told of the task before, so they hear of it once its deadline is near.
  ['eigen-taken', 0, 0, 0, 1],
] as const)
  test(`Mailinstellingen ${niveau}: which reasons count, and whether haste does`, async () => {
    const t = await world();
    await t.niveau(niveau);
    t.at(op(3, '10:00'));
    const id = await t.taak();
    assert.equal((await t.tick(acht(4))).length, nieuw);
    assert.equal((await t.tick(acht(7))).length, maandag);
    t.at(op(7, '10:00'));
    await t.asBeheerderA('POST', `/v1/paginas/${t.ids.gepubliceerdA}/reacties`, {
      tekst: 'Kijk je mee?',
      vermeldingen: [t.people.deelnemerA.id],
    });
    assert.equal((await t.tick(acht(8))).length, vermeld);
    t.at(op(8, '10:00'));
    await t.owner('PATCH', `/v1/taken/${id}`, { deadline: '2026-12-10' });
    assert.equal((await t.tick(acht(9))).length, nadert);
    assert.equal((await t.tick(acht(10))).length, 1, 'its deadline');
    t.at(op(10, '10:00'));
    await t.taak({ titel: 'Morgen nodig', deadline: '2026-12-11' });
    assert.equal((await t.tick(op(10, '10:05'))).length, niveau === 'alles' ? 1 : 0);
    // At eight the next day it is there for who did not hear yet: its deadline is today.
    assert.equal((await t.tick(acht(11))).length, 1);
  });

test('alleen bij een deadline: a new task that is needed soon is heard too', async () => {
  const t = await world();
  await t.niveau('eigen-taken');
  t.at(op(7, '10:00'));
  await t.tick(op(7, '10:00'));
  await t.taak({ titel: 'Vandaag nodig', deadline: '2026-12-07' });
  await t.owner('POST', '/v1/paginas', { project: 'a', titel: 'Nieuws', status: 'gepubliceerd' });
  const [mail] = await t.tick(acht(8));
  assert.equal(mail!.subject, 'Voor je in Camp: Vandaag nodig');
  assert.doesNotMatch(mail!.text, /Ook nieuw/);
});

for (const stil of ['pauze', 'herinneringen uit'])
  test(`${stil}: only a newly assigned task is told; the rest comes after`, async () => {
    const t = await world();
    const persoon = `/v1/personen/${t.people.deelnemerA.id}`;
    const oud = await t.taak({ titel: 'Lag er al' });
    await t.tick(acht(4));
    await t.owner(
      'PATCH',
      persoon,
      stil === 'pauze' ? { snooze_tot: '2026-12-10' } : { digest: false },
    );
    assert.deepEqual(await t.tick(acht(7)), [], 'no weekly list');
    t.at(op(7, '10:00'));
    await t.asBeheerderA('POST', `/v1/paginas/${t.ids.gepubliceerdA}/reacties`, {
      tekst: 'Kijk je mee?',
      vermeldingen: [t.people.deelnemerA.id],
    });
    await t.reageer(t.asDeelnemerA, oud, { tekst: 'Zie de map.' });
    await t.reageer(t.owner, oud, { tekst: 'Welke map?' });
    assert.deepEqual(await t.tick(acht(8)), []);
    t.at(op(8, '10:00'));
    await t.taak({ titel: 'Komt erbij' });
    const [nieuw] = await t.tick(acht(9));
    assert.equal(nieuw!.subject, 'Voor je in Camp: Komt erbij');
    assert.doesNotMatch(nieuw!.text, /Lag er al|vermeldde|Ook nieuw/);
    t.at(op(9, '10:00'));
    await t.taak({ titel: 'Met haast', deadline: '2026-12-10' });
    assert.equal((await t.tick(op(9, '10:05'))).length, 1);
    assert.deepEqual(await t.tick(acht(10)), []);
    if (stil !== 'pauze') await t.owner('PATCH', persoon, { digest: true });
    const [daarna] = await t.tick(acht(11));
    assert.match(daarna!.text, /Lag er al/);
    // Who turned reminders off does not get what was said meanwhile; a pause only waits.
    assert.equal(/vermeldde je/.test(daarna!.text), stil === 'pauze');
  });

test('a pause that starts while the message waits for another try keeps what it told', async () => {
  const t = await world();
  await t.rustig();
  t.at(op(7, '10:00'));
  const id = await t.taak();
  await t.reageer(t.asDeelnemerA, id, { tekst: 'Zie de map.' });
  await t.reageer(t.owner, id, { tekst: 'Welke map?' });
  await t.asBeheerderA('POST', `/v1/paginas/${t.ids.gepubliceerdA}/reacties`, {
    tekst: 'Kijk je mee?',
    vermeldingen: [t.people.deelnemerA.id],
  });
  t.mem.state.fail = true;
  await t.tick(acht(8));
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { snooze_tot: '2026-12-08' });
  t.mem.state.fail = false;
  const inPauze = await t.tick(op(8, '07:02'));
  for (const m of inPauze) assert.doesNotMatch(m.text, /vermeldde je/);
  const [mail] = await t.tick(acht(9));
  assert.match(mail!.text, /vermeldde je/);
});

test('needed by the next working day goes at once after five quiet minutes, bundled', async () => {
  const t = await world();
  await t.tick(acht(4));
  t.at(op(4, '10:00')); // vrijdag
  await t.taak({ titel: 'Maandag nodig', vraag: 'Mag dit zo?', deadline: '2026-12-07' });
  await t.taak({ titel: 'Dinsdag nodig', deadline: '2026-12-08' });
  t.at(op(4, '10:03'));
  await t.taak({ titel: 'Vandaag nodig', deadline: '2026-12-04' });
  assert.deepEqual(await t.tick(op(4, '10:07')), []);
  const [mail, ...rest] = await t.tick(op(4, '10:08'));
  assert.equal(rest.length, 0);
  assert.equal(mail!.subject, '2 punten die snel nodig zijn');
  assert.match(mail!.text, /Vandaag nodig\nProject A · deadline vandaag/);
  assert.match(mail!.text, /Mag dit zo\?\nMaandag nodig · Project A · deadline maandag 7 december/);
  assert.doesNotMatch(mail!.text, /Dinsdag nodig/);
  assert.deepEqual(await t.tick(op(4, '10:20')), []);

  // Given back is haste too; a comment that only reports something is not.
  const id = get(t.db, "SELECT id FROM taken WHERE titel = 'Vandaag nodig'")!.id as string;
  await t.reageer(t.asDeelnemerA, id, { tekst: 'Zie de map.' });
  await t.reageer(t.owner, id, { tekst: 'Welke map?' });
  const [terug] = await t.tick(op(4, '10:30'));
  assert.equal(terug!.subject, 'Snel nodig: Vandaag nodig');
  await t.reageer(t.owner, id, { tekst: 'Ik kijk zelf ook.', beurt: 'meldt' });
  assert.deepEqual(await t.tick(op(4, '10:40')), []);
});

test('three hasty mails a day; the fourth waits for the message', async () => {
  const t = await world();
  await t.rustig();
  for (const uur of [8, 9, 10, 11]) {
    const tijd = String(uur).padStart(2, '0');
    t.at(op(7, `${tijd}:00`));
    await t.taak({ titel: `Taak ${uur}`, deadline: '2026-12-08' });
    assert.equal((await t.tick(op(7, `${tijd}:05`))).length, uur < 11 ? 1 : 0);
  }
  // Midnight, 23.00 UTC, starts a new day but not a new chance for the fourth.
  assert.deepEqual(await t.elkeMinuut(op(7, '22:55'), op(7, '23:10')), []);
  // What is asked on the new day itself still goes at once, without the fourth.
  t.at(op(8, '05:00'));
  await t.taak({ titel: 'Vandaag gevraagd', deadline: '2026-12-08' });
  const [vroeg] = await t.tick(op(8, '05:05'));
  assert.equal(vroeg!.subject, 'Snel nodig: Vandaag gevraagd');
  const mails = await t.tick(acht(8));
  assert.equal(mails.length, 1);
  assert.equal(mails[0]!.subject, '5 punten voor je in Camp');
});

test('five quiet minutes count from publishing, so two pages in a row make one mail', async () => {
  const t = await world();
  await t.rustig();
  t.at(op(7, '10:00'));
  const { body: tweede } = await t.owner('POST', '/v1/paginas', { project: 'a', titel: 'Tweede' });
  for (const pagina of [t.ids.conceptA, tweede.id])
    await t.taak({ titel: `Onder ${pagina}`, pagina, deadline: '2026-12-08' });
  for (const [tijd, pagina] of [
    ['12:00', t.ids.conceptA],
    ['12:03', tweede.id],
  ]) {
    t.at(op(7, tijd!));
    const r = await t.owner('PATCH', `/v1/paginas/${pagina}`, { status: 'gepubliceerd' });
    assert.equal(r.status, 200);
    assert.deepEqual(await t.tick(op(7, tijd!)), []);
  }
  assert.deepEqual(await t.elkeMinuut(op(7, '12:04'), op(7, '12:20')), [
    [op(7, '12:08'), '2 punten die snel nodig zijn'],
  ]);
});

test('a hasty task that the message of eight o’clock tells gets no mail of its own', async () => {
  const t = await world();
  t.at(op(4, '06:58'));
  await t.taak({ titel: 'Net ervoor', deadline: '2026-12-04' });
  assert.equal((await t.tick(acht(4))).length, 1);
  assert.deepEqual(await t.tick(op(4, '07:10')), []);
});

test('a hasty mail that failed goes to the message when the setting changes', async () => {
  const t = await world();
  await t.rustig();
  t.at(op(7, '10:00'));
  await t.taak({ titel: 'Met haast', deadline: '2026-12-08' });
  t.mem.state.fail = true;
  await t.tick(op(7, '10:05'));
  await t.niveau('dagmail');
  t.mem.state.fail = false;
  assert.deepEqual(await t.tick(op(7, '10:10')), []);
  assert.equal((await t.tick(acht(8)))[0]!.subject, 'Voor je in Camp: Met haast');
});

test('the eigenaar gets the same message, without what his own channel brings', async () => {
  const t = await world();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body.id;
  await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true });
  await t.owner('PATCH', `/v1/personen/${jaap}`, { eigenaar: true });
  await t.owner('PUT', `/v1/projecten/a/leden/${jaap}`, {});
  await t.rustig();
  t.at(op(7, '10:00'));
  const uitgezet = await t.taak();
  await t.reageer(t.asDeelnemerA, uitgezet, { tekst: 'Zie de map.', vermeldingen: [jaap] });
  assert.deepEqual(await t.tick(acht(8), 'jaap@example.org'), [], 'that is a push');
  t.at(op(8, '10:00'));
  await t.taak({ titel: 'Besluit nemen', toegewezen_aan: jaap }, t.asBeheerderA);
  const [mail] = await t.tick(acht(9), 'jaap@example.org');
  assert.equal(mail!.subject, 'Voor je in Camp: Besluit nemen');
});

test('the question stands in every mail as this reader may read it', async () => {
  const t = await world();
  t.at(op(3, '10:00'));
  await t.taak({
    vraag: `Past [Geheime opzet](/b/${t.ids.conceptA}) & de rest?`,
    deadline: '2026-12-04',
  });
  const [haast] = await t.tick(op(3, '10:05'));
  const [bericht] = await t.tick(acht(4));
  assert.ok(haast && bericht);
  for (const m of [haast, bericht]) {
    assert.match(m.text, /^Past .* & de rest\?$/m);
    assert.match(m.html, /Past .* &amp; de rest\?</);
    assert.doesNotMatch(m.subject + m.text + m.html, /Geheime opzet/);
  }
});

test('someone added after eight waits for the next working day', async () => {
  const t = await world();
  t.at(op(4, '10:00'));
  const p = (await t.owner('POST', '/v1/personen', { naam: 'Nieuw', email: 'nieuw@example.org' }))
    .body;
  await t.owner('PUT', `/v1/projecten/a/leden/${p.id}`, {});
  await t.taak({ toegewezen_aan: p.id });
  assert.deepEqual(await t.tick(op(4, '10:30'), 'nieuw@example.org'), []);
  assert.equal((await t.tick(acht(7), 'nieuw@example.org')).length, 1);
});

test('unsubscribed: nothing now, and nothing kept of what was said meanwhile', async () => {
  const t = await world();
  await t.rustig();
  const persoon = `/v1/personen/${t.people.deelnemerA.id}`;
  await t.owner('PATCH', persoon, { afgemeld: true });
  t.at(op(7, '10:00'));
  await t.taak({ titel: 'Ligt er straks nog', deadline: '2026-12-08' });
  await t.asBeheerderA('POST', `/v1/paginas/${t.ids.gepubliceerdA}/reacties`, {
    tekst: 'Kijk je mee?',
    vermeldingen: [t.people.deelnemerA.id],
  });
  assert.deepEqual(await t.tick(op(7, '10:10')), []);
  assert.deepEqual(await t.tick(acht(8)), []);
  await t.owner('PATCH', persoon, { afgemeld: false });
  const [mail] = await t.tick(acht(9));
  assert.match(mail!.text, /Ligt er straks nog/);
});

test('once answered no reminder and no escalation; a new question starts the series again', async () => {
  const t = await world();
  const escalaties = async () => (await t.owner('GET', '/v1/escalaties')).body.length;
  /** Every mail until `tot`, one round an hour, as far as it is about this task. */
  const over = async (tot: string) => {
    let n = 0;
    for (let nu = +t.now(); nu < Date.parse(`${tot}Z`); nu += 3_600_000)
      for (const m of await t.tick(new Date(nu).toISOString().slice(0, 19)))
        if (m.text.includes('Beeld voor de poster')) n++;
    t.at(tot);
    return n;
  };
  t.at(op(3, '10:00'));
  const id = await t.taak({ deadline: '2026-12-09' });
  assert.equal(await over('2026-12-04T12:00:00'), 1);
  // An answer that comes back later keeps the turn, and the list on Monday.
  await t.reageer(t.asDeelnemerA, id, { tekst: 'Komt eraan.', beurt: 'meldt' });
  assert.equal(await over('2026-12-07T12:00:00'), 1);
  await t.reageer(t.asDeelnemerA, id, { tekst: 'Zie de map.' });
  assert.equal(await over('2027-01-20T09:00:00'), 0, 'with the maker');
  await t.reageer(t.owner, id, { tekst: 'Dank.', beurt: 'meldt' });
  assert.equal(await over('2027-01-22T09:00:00'), 0);
  assert.equal(await escalaties(), 0);
  await t.reageer(t.owner, id, { tekst: 'Mag het liggend?' });
  assert.ok((await over('2027-02-20T09:00:00')) >= 3);
  assert.equal(await escalaties(), 1, 'the new series ran out');
});

test('what waited for a pause, or was asked longer ago, comes at eight and not at once', async () => {
  const t = await world();
  await t.rustig();
  const persoon = `/v1/personen/${t.people.deelnemerA.id}`;
  t.at(op(7, '10:00'));
  const id = await t.taak({ deadline: '2026-12-08' });
  assert.equal((await t.tick(op(7, '10:05'))).length, 1);
  await t.reageer(t.asDeelnemerA, id, { tekst: 'Zie de map.' });
  await t.owner('PATCH', persoon, { snooze_tot: '2026-12-08' });
  t.at(op(8, '20:00'));
  await t.reageer(t.owner, id, { tekst: 'Welke map?' });
  assert.deepEqual(await t.tick(op(8, '23:30')), [], 'the pause is over, at half past midnight');
  assert.equal((await t.tick(acht(9))).length, 1);

  await t.niveau('dagmail');
  t.at(op(9, '10:00'));
  await t.taak({ titel: 'Oude vraag', deadline: '2026-12-10' });
  await t.niveau('alles');
  assert.deepEqual(await t.tick(op(10, '10:01')).then((m) => m.map((x) => x.subject)), [
    '2 punten voor je in Camp',
  ]);
});
