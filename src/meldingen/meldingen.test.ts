// SAM-19's klaar-als: a test per row of the table
// with deel 1, nothing from a concept or another project in anyone's daily mail, no melding
// to the owner of his own CLI work, and the daily mail with "Sinds de vorige mail". Two
// projects (testing.ts twoProjects): what A does must never reach B.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get, run } from '../opslag/db.ts';
import { createMailer } from '../mail/mailer.ts';
import { eventsBetween, regels } from './meldingen.ts';
import { LINK_SECRET, PUBLIC_URL, TOKEN, twoProjects } from '../testing.ts';
import { memoryTransport } from '../mail/transport.ts';

type World = Awaited<ReturnType<typeof twoProjects>>;

/** Two projects, and Jaap: a person with the flag eigenaar. Everything so far is old news. */
async function world() {
  const t = await twoProjects();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true });
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  /** A request with the owner token as one of his agents (X-Samen-Agent). */
  const agent = (method: string, path: string, body?: unknown) =>
    t.owner(method, path, body, { 'x-samen-agent': 'timer' });
  drain(t);
  return { ...t, jaap, agent };
}

const newest = (t: World) =>
  Number(get(t.db, 'SELECT coalesce(max(id), 0) AS id FROM gebeurtenissen')!.id);

/** Everyone has read everything up to now. */
function drain(t: World) {
  run(t.db, 'UPDATE personen SET nieuws_tot = ?, nieuws_dag = NULL', newest(t));
}

/** The lines of "Sinds de vorige mail" this person would get now. */
function nieuws(t: World, persoon: number): string[] {
  const from = Number(
    get(t.db, 'SELECT nieuws_tot FROM personen WHERE id = ?', persoon)!.nieuws_tot,
  );
  return regels(t.db, persoon, eventsBetween(t.db, from, newest(t)), PUBLIC_URL).map((r) =>
    r.project ? `${r.titel} | ${r.tekst}` : r.tekst,
  );
}

/** Jaap's channel, everything after `na`. */
async function kanaal(t: World, na = 0) {
  const res = await t.owner('GET', `/v1/meldingen?na=${na}`);
  assert.equal(res.status, 200);
  return res.body as {
    meldingen: {
      soort: string;
      titel: string;
      tekst: string | null;
      url: string;
      taak: { id: string };
    }[];
    tot: number;
  };
}

// ----------------------------------------------------------------- de tabel, deel 1

test('klaar gemeld reaches the maker: Jaap in his channel, a beheerder in his daily mail', async () => {
  const t = await world();
  const na = newest(t);
  // Jaap made this one with the CLI (owner token, no agent): it is his.
  const mine = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Tekst aanleveren',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  // The beheerder made this one in the app.
  const his = (
    await t.asBeheerderA('POST', '/v1/taken', {
      project: 'a',
      titel: 'Logo aanleveren',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  drain(t);
  await t.asDeelnemerA('POST', `/v1/taken/${mine}/klaar-melden`, { tekst: 'Staat in de map.' });
  await t.asDeelnemerA('POST', `/v1/taken/${his}/klaar-melden`, {});

  const { meldingen } = await kanaal(t, na);
  assert.equal(meldingen.length, 1);
  assert.equal(meldingen[0]!.soort, 'klaar_gemeld');
  assert.equal(meldingen[0]!.titel, 'Camp: Deelnemer A meldde "Tekst aanleveren" klaar');
  assert.equal(meldingen[0]!.tekst, 'Staat in de map.');
  assert.equal(meldingen[0]!.url, `${PUBLIC_URL}/t/${mine}`);
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), [
    'Logo aanleveren | Klaar gemeld door Deelnemer A',
  ]);
  // Not twice for Jaap, and nothing for who did it.
  assert.deepEqual(nieuws(t, t.jaap.id), []);
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
});

test('a task an agent made is Jaap’s: its klaarmelding reaches his channel', async () => {
  const t = await world();
  const na = newest(t);
  const id = (
    await t.asAgentA('POST', '/v1/taken', {
      project: 'a',
      titel: 'Via het projecttoken',
      vraag: 'Klopt dit?',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  await t.asDeelnemerA('POST', `/v1/taken/${id}/klaar-melden`, {});
  assert.deepEqual(
    (await kanaal(t, na)).meldingen.map((m) => m.taak.id),
    [id],
  );
});

test('deadline, titel or beschrijving changed: the assignee, in the daily mail', async () => {
  const t = await world();
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { deadline: '2026-12-18' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), [
    'Taak voor deelnemer A | Gewijzigd door Jaap (deadline nu 18 december 2026)',
  ]);
  drain(t);
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { titel: 'Nieuwe titel' });
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { beschrijving: 'Meer uitleg' });
  // Two changes of one task are one line, with the title as it is now.
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), [
    'Nieuwe titel | Gewijzigd door Jaap (deadline nu 18 december 2026)',
  ]);
  drain(t);
  // The reminder rule is no news; and nobody else hears of any of it.
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { herinneren: 'uit' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), []);
  assert.deepEqual((await kanaal(t)).meldingen, []);
});

test('afgerond, vervallen, taken away: one line for the assignee', async () => {
  const t = await world();
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/afronden`, {});
  await t.owner('PATCH', `/v1/taken/${t.ids.taakBeheerA}`, {
    toegewezen_aan: t.people.deelnemerA.id,
  });
  const extra = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Gaat niet door',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  await t.owner('POST', `/v1/taken/${extra}/vervallen`, { tekst: 'Niet meer nodig' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), [
    'Taak voor deelnemer A | Afgerond',
    'Gaat niet door | Vervallen',
  ]);
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), [
    'Taak voor beheerder A | Staat niet meer op jouw naam',
  ]);
});

test('a new page: every member of the project hears it, not its writer, not another project', async () => {
  const t = await world();
  const id = (
    await t.asDeelnemerA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'idee',
      titel: 'Een idee',
    })
  ).body.id;
  const line = `Een idee | Nieuw: idee van Deelnemer A`;
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), [line]);
  assert.deepEqual(nieuws(t, t.jaap.id), [line], 'the owner is in every project');
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
  assert.deepEqual(nieuws(t, t.people.deelnemerB.id), []);
  assert.ok(id);
  // A concept published later is new then, for everyone in the project.
  drain(t);
  await t.owner('PATCH', `/v1/paginas/${t.ids.conceptA}`, { status: 'gepubliceerd' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Concept in A | Nieuw: briefing van Jaap']);
});

for (const initial of ['concept', 'gepubliceerd']) {
  test(`republishing a page created as ${initial} only reaches its followers`, async () => {
    const t = await world();
    const page = (
      await t.owner('POST', '/v1/paginas', {
        project: 'a',
        titel: 'Het plan',
        status: initial,
      })
    ).body.id;
    if (initial === 'concept')
      await t.owner('PATCH', `/v1/paginas/${page}`, { status: 'gepubliceerd' });
    await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { pagina: page });
    await t.owner('PATCH', `/v1/paginas/${page}`, { status: 'concept' });
    drain(t);
    await t.owner('PATCH', `/v1/paginas/${page}`, { status: 'gepubliceerd' });
    assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Het plan | Gewijzigd door Jaap']);
    assert.deepEqual(nieuws(t, t.people.beheerderA.id), []);
  });
}

test('a page changed: its followers hear it, one line per page, the other members not', async () => {
  const t = await world();
  const page = t.ids.gepubliceerdA;
  await t.owner('PATCH', `/v1/paginas/${page}`, { tekst: 'Eerste versie' });
  // Nobody follows it yet: Jaap wrote it, and nobody has a task under it.
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { pagina: page });
  drain(t);
  await t.owner('PATCH', `/v1/paginas/${page}`, { tekst: 'Tweede versie' });
  await t.owner('PATCH', `/v1/paginas/${page}`, { klaar_als: 'Als het af is' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Gepubliceerd in A | Gewijzigd door Jaap']);
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), []);
  // Its writer follows it: a beheerder's change reaches Jaap, in his daily mail.
  drain(t);
  await t.asBeheerderA('PATCH', `/v1/paginas/${page}`, { titel: 'Herzien' });
  assert.deepEqual(nieuws(t, t.jaap.id), ['Herzien | Gewijzigd door Beheerder A']);
  assert.deepEqual((await kanaal(t)).meldingen, [], 'not in his channel');
});

test('a comment reaches the followers; Jaap hears it in his channel', async () => {
  const t = await world();
  const id = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Vraag erbij',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  await t.asBeheerderA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Ik kijk mee.' });
  const na = newest(t);
  drain(t);
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Welk formaat?' });
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'En welke maat?' });
  // The beheerder follows it because he commented; two comments are one line.
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), ['Vraag erbij | 2 reacties van Deelnemer A']);
  const { meldingen } = await kanaal(t, na);
  assert.deepEqual(
    meldingen.map((m) => [m.soort, m.tekst]),
    [
      ['reactie', 'Welk formaat?'],
      ['reactie', 'En welke maat?'],
    ],
  );
  assert.deepEqual(nieuws(t, t.jaap.id), [], 'not in his daily mail too');
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
  assert.deepEqual(nieuws(t, t.people.deelnemerB.id), []);
});

test('a digest combines comments by different actors with the localized count and names', async () => {
  const t = await world();
  const id = t.ids.taakBeheerA;
  await t.owner('POST', `/v1/taken/${id}/reacties`, { tekst: 'Eerste reactie' });
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Tweede reactie' });
  const receiver = t.people.beheerderA.id;
  const from = Number(
    get(t.db, 'SELECT nieuws_tot FROM personen WHERE id = ?', receiver)!.nieuws_tot,
  );
  const events = eventsBetween(t.db, from, newest(t));
  for (const [taal, expected] of [
    ['nl', '2 reacties van Jaap en Deelnemer A'],
    ['en', '2 comments by Jaap and Deelnemer A'],
    ['de', '2 Kommentare von Jaap und Deelnemer A'],
    ['it', '2 commenti di Jaap e Deelnemer A'],
  ] as const) {
    const [item, extra] = regels(t.db, receiver, events, PUBLIC_URL, 30, taal);
    assert.equal(extra, undefined);
    assert.equal(item?.tekst, expected);
  }
});

test('reopened: the assignee, in the daily mail until deel 2', async () => {
  const t = await world();
  await t.asDeelnemerA('POST', `/v1/taken/${t.ids.taakA}/klaar-melden`, {});
  drain(t);
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/heropenen`, { tekst: 'Mist nog een bijlage' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), [
    'Taak voor deelnemer A | Heropend door Jaap',
  ]);
});

// ------------------------------------------------------------ wat nooit meegaat

test('nothing from a concept reaches anyone, also not after it is published', async () => {
  const t = await world();
  const under = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Onder het concept',
      pagina: t.ids.conceptA,
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  drain(t);
  await t.asBeheerderA('POST', `/v1/taken/${under}/reacties`, { tekst: 'Nog geheim' });
  await t.owner('PATCH', `/v1/taken/${under}`, { deadline: '2026-12-20' });
  await t.asBeheerderA('PATCH', `/v1/paginas/${t.ids.conceptA}`, { tekst: 'Nog niet af' });
  for (const p of [t.people.deelnemerA, t.people.beheerderA, t.people.deelnemerB, t.jaap])
    assert.deepEqual(nieuws(t, p.id), [], `niets voor ${p.naam}`);
  assert.deepEqual((await kanaal(t)).meldingen, []);
  // Published: the page is new; what happened in the concept stays out.
  await t.owner('PATCH', `/v1/paginas/${t.ids.conceptA}`, { status: 'gepubliceerd' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Concept in A | Nieuw: briefing van Jaap']);
  assert.deepEqual((await kanaal(t)).meldingen, []);
  // And news of a task that is put under a concept afterwards is gone from the mail too.
  drain(t);
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { deadline: '2026-12-21' });
  const back = await t.owner('POST', '/v1/paginas', { project: 'a', titel: 'Nieuw concept' });
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { pagina: back.body.id });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
});

test('nothing from another project, and no mail address of anyone', async () => {
  const t = await world();
  await t.owner('POST', `/v1/taken/${t.ids.taakB}/reacties`, { tekst: 'Voor B' });
  await t.owner('PATCH', `/v1/taken/${t.ids.taakB}`, { deadline: '2026-12-22' });
  assert.deepEqual(nieuws(t, t.people.deelnemerB.id), [
    'Taak in B | Reactie van Jaap',
    'Taak in B | Gewijzigd door Jaap (deadline nu 22 december 2026)',
  ]);
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), []);
  // A former member: the person stays, the news of the project stops.
  await t.owner('POST', `/v1/taken/${t.ids.taakB}/afronden`, {});
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/b/leden/${t.people.deelnemerB.id}`)).status,
    204,
  );
  assert.deepEqual(nieuws(t, t.people.deelnemerB.id), []);
});

test('Jaap hears nothing of his own CLI work, and does hear what his agents do', async () => {
  const t = await world();
  const na = newest(t);
  const id = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Van Jaap',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  // The CLI as Jaap himself: comment, report done on someone's behalf, reopen.
  await t.owner('POST', `/v1/taken/${id}/reacties`, { tekst: 'Zelf geschreven' });
  await t.owner('POST', `/v1/taken/${id}/klaar-melden`, {});
  await t.owner('POST', `/v1/taken/${id}/heropenen`, { tekst: 'Toch niet' });
  assert.deepEqual((await kanaal(t, na)).meldingen, []);
  assert.deepEqual(nieuws(t, t.jaap.id), []);
  // A timer with X-Samen-Agent is not Jaap: its klaarmelding is news.
  await t.agent('POST', `/v1/taken/${id}/klaar-melden`, {});
  const { meldingen } = await kanaal(t, na);
  assert.deepEqual(
    meldingen.map((m) => m.titel),
    ['Camp: Jaap (agent timer) meldde "Van Jaap" klaar'],
  );
});

test('the daily mail names Jaap as author of a page published by his agent', async () => {
  const t = await world();
  const made = await t.agent('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Een notitie',
    status: 'gepubliceerd',
  });
  assert.equal(made.status, 201);
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Een notitie | Nieuw: notitie van Jaap']);
});

test('the cursor of Jaap’s channel moves on, also past events that are not for him', async () => {
  const t = await world();
  const before = newest(t);
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { deadline: '2026-12-18' });
  const first = await kanaal(t, before);
  assert.deepEqual(first.meldingen, []);
  assert.equal(first.tot, newest(t));
  await t.asDeelnemerA('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Vraag' });
  const second = await kanaal(t, first.tot);
  assert.equal(second.meldingen.length, 1);
  assert.equal((await kanaal(t, second.tot)).meldingen.length, 0);
  // Only with the owner token: a person or a project token does not reach the route.
  assert.equal((await t.asBeheerderA('GET', '/v1/meldingen')).status, 404);
  assert.equal((await t.asAgentA('GET', '/v1/meldingen')).status, 404);
  assert.ok(TOKEN);
});

// --------------------------------------------------------------------- de dagmail

test('the daily mail: news under its project heading, once a day, and a pause keeps it', async () => {
  const t = await world();
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  await t.asDeelnemerA('PATCH', '/v1/mijn-mailinstellingen', { niveau: 'dagmail' });
  const to = (email: string) => mem.sent.filter((m) => m.to.email === email);
  await mailer.tick(new Date('2026-12-04T07:30:00.000Z')); // vrijdag 8:30, wat er nog lag
  mem.sent.length = 0;

  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { deadline: '2026-12-18' });
  await t.asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort: 'idee', titel: 'Idee' });
  // Before the mail hour: nothing yet.
  await mailer.tick(new Date('2026-12-07T06:30:00.000Z')); // maandag 7:30
  assert.equal(mem.sent.length, 0);
  await mailer.tick(new Date('2026-12-07T07:00:00.000Z')); // maandag 8:00
  const [mail] = to('deel-a@example.org');
  assert.ok(mail);
  assert.equal(mail.subject, 'Nieuws uit Camp');
  assert.doesNotMatch(mail.text, /Sinds de vorige mail/);
  assert.match(
    mail.text,
    /Taak voor deelnemer A\nGewijzigd door Jaap \(deadline nu 18 december 2026\)/,
  );
  assert.doesNotMatch(mail.text, /Idee/, 'not his own page');
  assert.match(mail.html, /<h2[^>]*>Project A<\/h2>/);
  const beheer = to('beheer-a@example.org');
  assert.equal(beheer.length, 1);
  assert.match(beheer[0]!.text, /Project A\n\nIdee\nNieuw: idee van Deelnemer A/);
  for (const m of mem.sent)
    assert.doesNotMatch(
      m.text.replace(m.to.email, ''),
      /@example\.org/,
      'no mail address of anyone else',
    );
  // Nobody without news gets a mail.
  assert.equal(to('deel-b@example.org').length, 0);

  // Later that day: news waits for the next morning, one mail a day.
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Nog iets' });
  await mailer.tick(new Date('2026-12-07T12:00:00.000Z'));
  assert.equal(to('deel-a@example.org').length, 1);
  await mailer.tick(new Date('2026-12-08T07:00:00.000Z')); // dinsdag 8:00
  assert.equal(to('deel-a@example.org').length, 2);
  assert.match(to('deel-a@example.org')[1]!.text, /Taak voor deelnemer A\nReactie van Jaap/);

  // A pause: no mail, and the news is in the first mail after it.
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { snooze_tot: '2026-12-09' });
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'In de pauze' });
  await mailer.tick(new Date('2026-12-09T07:00:00.000Z'));
  assert.equal(to('deel-a@example.org').length, 2);
  await mailer.tick(new Date('2026-12-10T07:00:00.000Z'));
  assert.equal(to('deel-a@example.org').length, 3);
  assert.match(to('deel-a@example.org')[2]!.text, /Taak voor deelnemer A\nReactie van Jaap/);
});

test('a daily mail groups reminders and current news under one heading per visible project', async () => {
  const t = await world();
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  const receiver = t.people.deelnemerA;
  await mailer.tick(new Date('2026-12-03T09:10:00Z'));
  mem.sent.length = 0;
  assert.equal((await t.owner('PUT', `/v1/projecten/b/leden/${receiver.id}`, {})).status, 200);
  assert.equal(
    (await t.owner('POST', '/v1/projecten', { slug: 'c', naam: 'Verborgen project' })).status,
    201,
  );
  const post = (project: string, titel: string) =>
    t.owner('POST', '/v1/paginas', { project, titel, status: 'gepubliceerd' });
  assert.equal(
    (
      await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, {
        titel: 'Controle <bron>',
        deadline: '2026-12-04',
      })
    ).status,
    200,
  );
  const first = await post('a', 'Nieuws <A>');
  const second = await post('b', 'Nieuws B');
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal((await post('c', 'Verborgen titel')).status, 201);
  assert.equal(
    (await t.owner('PATCH', '/v1/projecten/a', { naam: 'Project A & partners' })).status,
    200,
  );

  await mailer.tick(new Date('2026-12-04T07:00:00Z'));
  const [mail, extra] = mem.sent.filter((item) => item.to.email === receiver.email);
  assert.ok(mail);
  assert.equal(extra, undefined);
  assert.deepEqual(mail.text.match(/^Project .*$/gm), ['Project A & partners', 'Project B']);
  assert.equal(mail.text.match(/^Sinds de vorige mail$/gm)?.length, 1);
  const a = mail.text.split('Project B')[0]!;
  assert.ok(
    a.includes(`Controle <bron>\ndeadline vandaag\nOpen in Camp: ${PUBLIC_URL}/t/${t.ids.taakA}`),
  );
  assert.ok(
    a.includes(
      `Nieuws <A>\nNieuw: briefing van Jaap\nOpen in Camp: ${PUBLIC_URL}/b/${first.body.id}`,
    ),
  );
  assert.ok(
    mail.text.includes(
      `Project B\n\nNieuws B\nNieuw: briefing van Jaap\nOpen in Camp: ${PUBLIC_URL}/b/${second.body.id}`,
    ),
  );
  assert.deepEqual(
    [...mail.html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((m) => m[1]),
    ['Project A &amp; partners', 'Project B'],
  );
  assert.match(
    mail.html,
    /<strong>Nieuws &lt;A&gt;<\/strong><br>\n<span[^>]*>Nieuw: briefing van Jaap<\/span><br>\n<a[^>]*>Open in Camp<\/a>/,
  );
  assert.doesNotMatch(mail.text + mail.html, /Verborgen project|Verborgen titel/);
});

test('the daily digest keeps the news limit across projects and links overflow to Camp', async () => {
  const t = await world();
  const receiver = t.people.deelnemerA;
  assert.equal((await t.owner('PUT', `/v1/projecten/b/leden/${receiver.id}`, {})).status, 200);
  for (let n = 0; n < 32; n++) {
    const page = await t.owner('POST', '/v1/paginas', {
      project: n % 2 === 0 ? 'a' : 'b',
      titel: `Bericht ${n}`,
      status: 'gepubliceerd',
    });
    assert.equal(page.status, 201);
  }
  const from = Number(
    get(t.db, 'SELECT nieuws_tot FROM personen WHERE id = ?', receiver.id)!.nieuws_tot,
  );
  const news = regels(t.db, receiver.id, eventsBetween(t.db, from, newest(t)), PUBLIC_URL);
  assert.equal(news.filter((item) => item.project).length, 29);
  assert.deepEqual(news.at(-1), {
    project: null,
    tekst: 'En nog 3 andere berichten: kijk in Camp',
    url: `${PUBLIC_URL}/`,
  });
});

test('digest uit or unsubscribed: no news, and none piled up for later', async () => {
  const t = await world();
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  // The mail at assignment of the two projects' tasks is not what this is about.
  const news = () =>
    mem.sent.filter((m) => m.to.email === 'deel-a@example.org' && /Nieuws/.test(m.subject));
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { digest: false });
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Een' });
  await mailer.tick(new Date('2026-12-07T07:00:00.000Z'));
  assert.equal(news().length, 0);
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { digest: true });
  await mailer.tick(new Date('2026-12-08T07:00:00.000Z'));
  assert.equal(news().length, 0);
  // Unsubscribed is the same: nothing now, nothing kept for after.
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { afgemeld: true });
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Twee' });
  await mailer.tick(new Date('2026-12-09T07:00:00.000Z'));
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { afgemeld: false });
  await mailer.tick(new Date('2026-12-10T07:00:00.000Z'));
  assert.equal(news().length, 0);
});

for (const preference of ['pauze', 'digest uit']) {
  test(`a daily mail retry respects ${preference} and handles its news once`, async () => {
    const t = await world();
    const mem = memoryTransport();
    const mailer = createMailer({
      db: t.db,
      transport: mem.transport,
      publicUrl: PUBLIC_URL,
      timeZone: 'Europe/Amsterdam',
      linkSecret: LINK_SECRET,
    });
    const tick = (time: string) => mailer.tick(new Date(`2026-12-${time}Z`));
    const person = `/v1/personen/${t.people.deelnemerA.id}`;
    await t.asDeelnemerA('PATCH', '/v1/mijn-mailinstellingen', { niveau: 'dagmail' });
    const task = `/v1/taken/${t.ids.taakA}`;
    await tick('04T07:30:00');
    mem.sent.length = 0;
    await t.owner('POST', `${task}/reacties`, { tekst: 'Gelezen' });
    mem.state.fail = true;
    await tick('07T07:00:00');
    assert.equal(
      get(
        t.db,
        `SELECT pogingen FROM mails WHERE persoon_id = ?
      AND soort = 'herinnering' AND status = 'wachtrij'`,
        t.people.deelnemerA.id,
      )?.pogingen,
      1,
    );

    const paused = preference === 'pauze';
    await t.owner('PATCH', person, paused ? { snooze_tot: '2026-12-08' } : { digest: false });
    mem.state.fail = false;
    await tick('07T07:02:00');
    await t.owner('POST', `${task}/reacties`, { tekst: 'En aangevuld' });
    await tick('08T07:00:00');
    const received = () => mem.sent.filter((m) => m.to.email === 'deel-a@example.org');
    assert.equal(received().length, 0);
    if (!paused) await t.owner('PATCH', person, { digest: true });
    await t.owner('PATCH', task, { titel: 'Het eindverslag' });
    await tick('09T07:00:00');
    const mails = received();
    assert.equal(mails.length, 1);
    assert.match(mails[0]!.text, /Het eindverslag\nGewijzigd door Jaap/);
    if (paused) assert.match(mails[0]!.text, /Het eindverslag\n2 reacties van Jaap/);
    else assert.doesNotMatch(mails[0]!.text, /reacties? van/);
    await tick('10T07:00:00');
    assert.equal(received().length, 1);
  });
}
