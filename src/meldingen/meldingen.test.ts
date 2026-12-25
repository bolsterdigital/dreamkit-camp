// SAM-19's klaar-als: a test per row of the table, nothing from a concept or another project for
// anyone, and no melding to the owner of his own CLI work. What the mail makes of it is in
// mail/bericht.test.ts. Two projects (testing.ts twoProjects): what A does must never reach B.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, get, run } from '../opslag/db.ts';
import { eventById, weeg } from './meldingen.ts';
import { PUBLIC_URL, TOKEN, twoProjects } from '../testing.ts';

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

/** What reaches this person's inbox now, one line per subject and kind of news. */
function nieuws(t: World, persoon: number): string[] {
  const sinds = get(t.db, 'SELECT nieuws_tot FROM personen WHERE id = ?', persoon)!.nieuws_tot;
  const regels = all(t.db, 'SELECT id FROM gebeurtenissen WHERE id > ? ORDER BY id', Number(sinds))
    .map((r) => eventById(t.db, Number(r.id))!)
    .flatMap((e) => {
      const w = weeg(t.db, e);
      if (!w?.ontvangers.some((o) => o.persoon === persoon && o.kanaal === 'inbox')) return [];
      const doel = e.taak_id
        ? get(t.db, 'SELECT titel FROM taken WHERE id = ?', e.taak_id)
        : get(t.db, 'SELECT titel FROM paginas WHERE id = ?', e.pagina_id);
      return [`${doel!.titel} | ${w.soort}`];
    });
  return [...new Set(regels)];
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

test('klaar gemeld reaches the maker: Jaap in his channel, a beheerder in the inbox', async () => {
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
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), ['Logo aanleveren | klaar_gemeld']);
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

test('deadline, titel or beschrijving changed: the assignee hears it', async () => {
  const t = await world();
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { deadline: '2026-12-18' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Taak voor deelnemer A | gewijzigd']);
  drain(t);
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { titel: 'Nieuwe titel' });
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { beschrijving: 'Meer uitleg' });
  // Two changes of one task, with the title as it is now.
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Nieuwe titel | gewijzigd']);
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
    'Taak voor deelnemer A | afgerond',
    'Gaat niet door | vervallen',
  ]);
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), ['Taak voor beheerder A | weggehaald']);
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
  const line = `Een idee | pagina_nieuw`;
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), [line]);
  assert.deepEqual(nieuws(t, t.jaap.id), [line], 'the owner is in every project');
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
  assert.deepEqual(nieuws(t, t.people.deelnemerB.id), []);
  assert.ok(id);
  // A concept published later is new then, for everyone in the project.
  drain(t);
  await t.owner('PATCH', `/v1/paginas/${t.ids.conceptA}`, { status: 'gepubliceerd' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Concept in A | pagina_nieuw']);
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
    assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Het plan | pagina_gewijzigd']);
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
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Gepubliceerd in A | pagina_gewijzigd']);
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), []);
  // Its writer follows it: a beheerder's change reaches Jaap, in his inbox.
  drain(t);
  await t.asBeheerderA('PATCH', `/v1/paginas/${page}`, { titel: 'Herzien' });
  assert.deepEqual(nieuws(t, t.jaap.id), ['Herzien | pagina_gewijzigd']);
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
  // The beheerder follows it because he commented; two comments, one kind of news.
  assert.deepEqual(nieuws(t, t.people.beheerderA.id), ['Vraag erbij | reactie']);
  const { meldingen } = await kanaal(t, na);
  assert.deepEqual(
    meldingen.map((m) => [m.soort, m.tekst]),
    [
      ['reactie', 'Welk formaat?'],
      ['reactie', 'En welke maat?'],
    ],
  );
  assert.deepEqual(nieuws(t, t.jaap.id), [], 'not in his inbox too');
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
  assert.deepEqual(nieuws(t, t.people.deelnemerB.id), []);
});

test('reopened: the assignee hears it', async () => {
  const t = await world();
  await t.asDeelnemerA('POST', `/v1/taken/${t.ids.taakA}/klaar-melden`, {});
  drain(t);
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/heropenen`, { tekst: 'Mist nog een bijlage' });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Taak voor deelnemer A | heropend']);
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
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Concept in A | pagina_nieuw']);
  assert.deepEqual((await kanaal(t)).meldingen, []);
  // And news of a task that is put under a concept afterwards is gone too.
  drain(t);
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { deadline: '2026-12-21' });
  const back = await t.owner('POST', '/v1/paginas', { project: 'a', titel: 'Nieuw concept' });
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { pagina: back.body.id });
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), []);
});

test('nothing from another project, also not to a former member', async () => {
  const t = await world();
  await t.owner('POST', `/v1/taken/${t.ids.taakB}/reacties`, { tekst: 'Voor B' });
  await t.owner('PATCH', `/v1/taken/${t.ids.taakB}`, { deadline: '2026-12-22' });
  assert.deepEqual(nieuws(t, t.people.deelnemerB.id), [
    'Taak in B | reactie',
    'Taak in B | gewijzigd',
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

test('a page published by Jaap’s agent reaches the members', async () => {
  const t = await world();
  const made = await t.agent('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Een notitie',
    status: 'gepubliceerd',
  });
  assert.equal(made.status, 201);
  assert.deepEqual(nieuws(t, t.people.deelnemerA.id), ['Een notitie | pagina_nieuw']);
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
