import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, get, run } from '../opslag/db.ts';
import { createMailer } from '../mail/mailer.ts';
import { LINK_SECRET, PUBLIC_URL, twoProjects, webPages } from '../testing.ts';
import { memoryTransport } from '../mail/transport.ts';

async function camp() {
  const t = await twoProjects();
  // The actual owner need not be a member of the project in which someone asks a question.
  const ownerPerson = (
    await t.owner('POST', '/v1/personen', {
      naam: 'Test-eigenaar',
      email: 'eigenaar@example.org',
    })
  ).body;
  const { session } = await t.login({
    sub: 'sam11-eigenaar',
    email: 'eigenaar@example.org',
    email_verified: true,
  });
  assert.ok(session);
  assert.equal(
    (await t.owner('PATCH', `/v1/personen/${ownerPerson.id}`, { eigenaar: true })).status,
    200,
  );
  return { ...t, ownerPerson, ownerCookie: session, asEigenaar: t.as({ cookie: session }) };
}

test('the owner can make, change, assign, close, reopen, lapse and comment in any project', async () => {
  const { asEigenaar: call, people, ids } = await camp();
  const task = await call('POST', '/v1/taken', {
    project: 'a',
    titel: 'Opdracht',
    beschrijving: 'Eerste afspraak',
    deadline: '2026-12-10',
    toegewezen_aan: people.beheerderA.id,
    links: ['https://example.test/oud'],
    pagina: ids.conceptA,
  });
  assert.equal(task.status, 201);
  const path = `/v1/taken/${task.body.id}`;
  const changed = await call('PATCH', path, {
    titel: 'Aangepast',
    beschrijving: 'Tweede afspraak',
    deadline: '2026-12-11',
    toegewezen_aan: people.deelnemerA.id,
    links: [],
    pagina: ids.gepubliceerdA,
    herinneren: 'uit',
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.log.at(-2).gegevens, {
    van: people.beheerderA.id,
    naar: people.deelnemerA.id,
  });
  assert.deepEqual(changed.body.log.at(-1).gegevens, {
    titel: { van: 'Opdracht', naar: 'Aangepast' },
    beschrijving: { van: 'Eerste afspraak', naar: 'Tweede afspraak' },
    deadline: { van: '2026-12-10', naar: '2026-12-11' },
    links: { van: ['https://example.test/oud'], naar: [] },
    pagina: { van: ids.conceptA, naar: ids.gepubliceerdA },
    herinneren: { van: 'standaard', naar: 'uit' },
  });
  assert.equal((await call('POST', path + '/reacties', { tekst: 'Geplaatst' })).status, 201);
  assert.equal((await call('POST', path + '/afronden')).body.status, 'afgerond');
  assert.equal(
    (await call('POST', path + '/heropenen', { tekst: 'Extra werk' })).body.status,
    'open',
  );
  assert.equal((await call('POST', path + '/vervallen')).status, 422);
  assert.equal(
    (await call('POST', path + '/vervallen', { tekst: 'Afspraak vervalt' })).body.status,
    'vervallen',
  );
});

test('participants manage their own work and cannot change a task made by Jaap', async () => {
  const { asDeelnemerA: call, asEigenaar, ids, people } = await camp();
  const t = await call('POST', '/v1/taken', { project: 'a', titel: 'Eigen taak' });
  assert.equal(t.status, 201);
  assert.equal(t.body.toegewezen_aan.id, people.deelnemerA.id);
  const path = `/v1/taken/${t.body.id}`;
  assert.equal(
    (
      await call('POST', '/v1/taken', {
        project: 'a',
        titel: 'Voor iemand',
        toegewezen_aan: people.beheerderA.id,
      })
    ).status,
    403,
  );
  const ownerTask = await asEigenaar('POST', '/v1/taken', {
    project: 'a',
    titel: 'Taak van Jaap',
    toegewezen_aan: people.deelnemerA.id,
  });
  const ownerPath = `/v1/taken/${ownerTask.body.id}`;
  for (const patch of [
    { titel: 'Andere titel' },
    { beschrijving: 'Andere afspraak' },
    { deadline: '2026-12-10' },
  ])
    assert.equal((await call('PATCH', ownerPath, patch)).status, 403);
  for (const actie of ['afronden', 'heropenen', 'vervallen'])
    assert.equal((await call('POST', ownerPath + '/' + actie, { tekst: 'Reden' })).status, 403);
  for (const patch of [
    { toegewezen_aan: null },
    { pagina: ids.gepubliceerdA },
    { herinneren: 'uit' },
  ])
    assert.equal((await call('PATCH', path, patch)).status, 403);
  const changed = await call('PATCH', path, {
    titel: 'Nieuwe titel',
    beschrijving: 'Tekst',
    deadline: '2026-12-10',
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.log.at(-1).gegevens.titel, {
    van: 'Eigen taak',
    naar: 'Nieuwe titel',
  });
  assert.equal(
    (await call('POST', path + '/uitstel', { deadline: '2026-12-20', tekst: 'Meer tijd' })).status,
    403,
  );
  assert.equal((await call('POST', path + '/reacties', { tekst: 'Gelezen' })).status, 201);
  assert.equal((await call('POST', path + '/klaar-melden')).body.status, 'afgerond');
  assert.equal(
    (await call('POST', path + '/heropenen', { tekst: 'Ik ga verder' })).body.status,
    'open',
  );
  assert.equal((await call('POST', path + '/afronden')).body.status, 'afgerond');
  await call('POST', path + '/heropenen', { tekst: 'Toch nog werk' });
  assert.equal((await call('POST', path + '/vervallen', {})).status, 422);
  assert.equal(
    (await call('POST', path + '/vervallen', { tekst: 'Niet meer nodig' })).body.status,
    'vervallen',
  );
  assert.equal((await call('POST', ownerPath + '/klaar-melden')).body.status, 'klaar_gemeld');
});

test('scope stays closed for hidden tasks, concept page links and a project token', async () => {
  const { asDeelnemerA, asAgentA, asBeheerderA, asDeelnemerB, asEigenaar, ids } = await camp();
  const task = await asEigenaar('POST', '/v1/taken', {
    project: 'a',
    titel: 'Concepttaak',
    pagina: ids.conceptA,
  });
  const path = `/v1/taken/${task.body.id}`;
  const aanvraag = { deadline: '2026-12-10', tekst: 'Toelichting' };
  const hidden = await asDeelnemerA('POST', path + '/uitstel', aanvraag);
  assert.equal(hidden.status, 404);
  assert.equal(
    hidden.body.error.replace(task.body.id, 'fffffff'),
    (await asDeelnemerA('POST', '/v1/taken/fffffff/uitstel', aanvraag)).body.error,
  );
  assert.equal(
    (
      await asDeelnemerA('POST', '/v1/taken', {
        project: 'a',
        titel: 'Niet zichtbaar',
        pagina: ids.conceptA,
      })
    ).status,
    404,
  );
  assert.equal(
    (await asDeelnemerB('POST', '/v1/projecten/a/vraag', { titel: 'Ander project' })).status,
    404,
  );
  assert.equal((await asAgentA('POST', '/v1/projecten/a/vraag', { titel: 'Agent' })).status, 404);
  assert.equal((await asAgentA('POST', path + '/uitstel', aanvraag)).status, 404);
  assert.equal(
    (await asBeheerderA('POST', path + '/uitstel-behandelen', { verzoek: 1 })).status,
    403,
  );
  await asEigenaar('PATCH', path, { pagina: ids.gepubliceerdA });
  const visible = await asDeelnemerA('GET', path);
  assert.equal(visible.status, 200);
  assert.ok(!JSON.stringify(visible.body).includes(ids.conceptA));
  assert.deepEqual(visible.body.log.at(-1).gegevens.pagina, { van: null, naar: ids.gepubliceerdA });
});

test('pending extensions pause reminders, acceptance restarts the series and answers keep the deadline', async () => {
  const t = await camp();
  const { asEigenaar, asDeelnemerA, ids, db } = t;
  const path = `/v1/taken/${ids.taakA}`;
  await asEigenaar('PATCH', path, { deadline: '2026-12-04' });
  const mem = memoryTransport();
  const mailer = createMailer({
    db,
    transport: mem.transport,
    timeZone: 'Europe/Amsterdam',
    publicUrl: PUBLIC_URL,
    linkSecret: LINK_SECRET,
  });
  t.at('2026-12-03T09:10:00.000Z');
  await mailer.tick(t.now());
  const request = await asDeelnemerA('POST', path + '/uitstel', {
    deadline: '2026-12-10',
    tekst: 'Extra tijd nodig',
  });
  assert.equal(request.status, 200);
  assert.equal(request.body.deadline, '2026-12-04');
  const verzoek = request.body.uitstel.id;
  assert.equal(
    (await asDeelnemerA('POST', path + '/uitstel', { deadline: '2026-12-11', tekst: 'Tweede' }))
      .status,
    409,
  );
  assert.equal((await asDeelnemerA('POST', path + '/uitstel-behandelen', { verzoek })).status, 403);
  t.at('2026-12-04T09:00:00.000Z');
  await mailer.tick(t.now());
  const reminders = () =>
    all(
      db,
      `SELECT m.status FROM mails m JOIN mail_taken mt ON mt.mail_id = m.id
    WHERE mt.taak_id = ? AND m.soort = 'herinnering'`,
      ids.taakA,
    );
  assert.deepEqual(reminders(), []);
  assert.equal(
    (await asEigenaar('GET', '/v1/taken')).body.find((task: any) => task.id === ids.taakA).uitstel
      .id,
    verzoek,
  );
  const accept = await asEigenaar('POST', path + '/uitstel-behandelen', { verzoek });
  assert.equal(accept.status, 200);
  assert.equal(accept.body.deadline, '2026-12-10');
  assert.equal(accept.body.uitstel, null);
  assert.equal(
    get(db, 'SELECT reeks_sinds FROM taken WHERE id = ?', ids.taakA)?.reeks_sinds,
    t.now().toISOString(),
  );
  t.at('2026-12-07T09:00:00.000Z');
  await mailer.tick(t.now());
  assert.deepEqual(
    reminders().map((row) => row.status),
    ['verstuurd'],
  );
  const next = await asDeelnemerA('POST', path + '/uitstel', {
    deadline: '2026-12-15',
    tekst: 'Tweede verzoek',
  });
  assert.equal(next.status, 200);
  assert.equal((await asEigenaar('POST', path + '/uitstel-behandelen', { verzoek })).status, 409);
  const answer = await asEigenaar('POST', path + '/uitstel-behandelen', {
    verzoek: next.body.uitstel.id,
    antwoord: 'De afspraak blijft staan.',
  });
  assert.equal(answer.body.deadline, '2026-12-10');
  assert.equal(answer.body.uitstel, null);
  assert.equal(answer.body.reacties.at(-1).tekst, 'De afspraak blijft staan.');
});

test('a participant question goes once to the existing pull and never to the reminder queue', async () => {
  const t = await camp();
  const res = await t.asDeelnemerA('POST', '/v1/projecten/a/vraag', {
    titel: 'Is dit afgesproken?',
    beschrijving: 'Vraag uit het project',
    deadline: '2026-12-04',
  });
  assert.equal(res.status, 201);
  const { id } = res.body;
  assert.equal(res.body.toegewezen_aan.id, t.ownerPerson.id);
  assert.equal(res.body.herinneren, 'uit');
  assert.equal(
    (await t.asDeelnemerA('PATCH', `/v1/taken/${id}`, { titel: 'Nog even scherp' })).status,
    200,
  );
  assert.equal((await t.asDeelnemerA('PATCH', `/v1/taken/${id}`, { deadline: null })).status, 403);
  const escalaties = (await t.owner('GET', '/v1/escalaties')).body;
  assert.equal(escalaties.length, 1);
  assert.equal(escalaties[0].reden, 'vraag_aan_eigenaar');
  assert.equal(escalaties[0].taken[0].id, id);
  assert.equal(escalaties[0].url, `${PUBLIC_URL}/t/${id}`);
  assert.deepEqual((await t.owner('GET', `/v1/escalaties?na=${escalaties[0].id}`)).body, []);
  const mine = await t.asEigenaar('GET', `/v1/taken?persoon=${t.ownerPerson.id}`);
  assert.deepEqual(
    mine.body.map((task: any) => task.id),
    [id],
  );
  const mail = memoryTransport();
  t.at('2026-12-04T09:00:00.000Z');
  await createMailer({
    db: t.db,
    transport: mail.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  }).tick(t.now());
  assert.ok(!get(t.db, 'SELECT 1 FROM mail_taken WHERE taak_id = ?', id));
  assert.ok(!mail.sent.some((item) => item.to.email === 'eigenaar@example.org'));
});

test('a queued digest retries with its other tasks only after an extension request', async () => {
  const t = await camp();
  const first = `/v1/taken/${t.ids.taakA}`;
  t.at('2026-12-03T09:00:00.000Z');
  await t.asEigenaar('PATCH', first, { deadline: '2026-12-04' });
  const second = await t.asEigenaar('POST', '/v1/taken', {
    project: 'a',
    titel: 'De andere taak',
    deadline: '2026-12-04',
    toegewezen_aan: t.people.deelnemerA.id,
  });
  assert.equal(second.status, 201);
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    timeZone: 'Europe/Amsterdam',
    publicUrl: PUBLIC_URL,
    linkSecret: LINK_SECRET,
  });
  t.at('2026-12-03T09:10:00.000Z');
  await mailer.tick(t.now());

  mem.state.fail = true;
  t.at('2026-12-04T08:00:00.000Z');
  await mailer.tick(t.now());
  const queued = get(
    t.db,
    `SELECT id FROM mails WHERE soort = 'herinnering' AND status = 'wachtrij'
    AND persoon_id = ?`,
    t.people.deelnemerA.id,
  );
  assert.ok(queued);
  const inDigest = () =>
    all(t.db, 'SELECT taak_id FROM mail_taken WHERE mail_id = ?', Number(queued.id)).map(
      (r) => r.taak_id,
    );
  assert.deepEqual(new Set(inDigest()), new Set([t.ids.taakA, second.body.id]));
  t.at('2026-12-04T08:01:00.000Z');
  assert.equal(
    (
      await t.asDeelnemerA('POST', first + '/uitstel', {
        deadline: '2026-12-10',
        tekst: 'Meer tijd nodig',
      })
    ).status,
    200,
  );
  assert.deepEqual(inDigest(), [second.body.id]);
  mem.state.fail = false;
  t.at('2026-12-04T08:10:00.000Z');
  await mailer.tick(t.now());
  assert.equal(
    get(t.db, 'SELECT status FROM mails WHERE id = ?', Number(queued.id))?.status,
    'verstuurd',
  );
  const bericht = mem.sent.filter((m) => m.to.email === 'deel-a@example.org').at(-1)!.text;
  assert.match(bericht, /De andere taak/);
  assert.doesNotMatch(bericht, /Taak voor deelnemer A/);
});

test('SAM-147 the length of the question counts with the hidden references back in it', async () => {
  const t = await webPages();
  const dicht = `[@niet beschikbaar](/b/${t.ids.conceptA})`;
  // A question with a reference its own maker may not open; `titel` sets how long it is stored.
  const maak = async (vraag: string) => {
    const res = await t.asDeelnemerA('POST', '/v1/taken', { project: 'a', titel: 'T', vraag });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.id as string;
  };
  const opgeslagen = (id: string) =>
    get(t.db, 'SELECT vraag, titel, revisie FROM taken WHERE id = ?', id)!;
  // As the browser does it: what stands in the form goes back.
  const formulier = async (id: string) => {
    const { text } = await t.deelnemerA.get(`/t/${id}/bewerken`);
    const veld = text.match(/name="vraag"[^>]*?maxlength="(\d+)"[^>]*?value="([^"]*)"/)!;
    return {
      max: Number(veld[1]),
      vraag: veld[2]!,
      revisie: text.match(/revisie" value="(\d+)/)![1]!,
    };
  };
  const bewaar = (id: string, vraag: string, revisie: string, titel = 'T') =>
    t.deelnemerA.post(`/t/${id}/bewerken`, {
      titel,
      vraag,
      beschrijving: '',
      deadline: '',
      revisie,
    });

  // Stored 140, shown longer: the placeholder is longer than the reference.
  const kort = `[@X](/b/${t.ids.conceptA})`;
  const vol = 'x'.repeat(139 - kort.length) + ` ${kort}`;
  assert.equal(vol.length, 140);
  const id = await maak(vol);
  const gezien = await formulier(id);
  assert.equal(gezien.vraag, vol.replace(kort, dicht));
  assert.ok(gezien.vraag.length > 140 && gezien.max >= gezien.vraag.length);
  const heel = await bewaar(id, gezien.vraag, gezien.revisie, 'Andere titel');
  assert.equal(heel.status, 303, heel.text);
  assert.equal(opgeslagen(id).vraag, vol);
  assert.equal(opgeslagen(id).titel, 'Andere titel');
  // An edit of the same length is fine, one character more is not, in the form and in the API.
  const { revisie } = await formulier(id);
  const anders = gezien.vraag.replace('x', 'y');
  assert.equal((await bewaar(id, anders, revisie)).status, 303);
  assert.equal(opgeslagen(id).vraag, vol.replace('x', 'y'));
  const voor = opgeslagen(id);
  const teLang = await bewaar(id, `x${anders}`, String(voor.revisie));
  assert.equal(teLang.status, 422);
  assert.match(teLang.text, /hooguit 140 tekens/);
  assert.ok(teLang.text.includes(`value="x${anders}"`));
  const api = await t.asDeelnemerA('PATCH', `/v1/taken/${id}`, { vraag: `x${anders}` });
  assert.equal(api.status, 422);
  assert.equal(api.body.error, 'vraag: is te lang: hooguit 140 tekens');
  assert.deepEqual(opgeslagen(id), voor);

  // Shown shorter than stored: 140 as sent is not 140 as stored.
  const lang = `[@${'G'.repeat(80)}](/b/${t.ids.conceptA})`;
  const ander = await maak(`Zie ${lang}`);
  const vul = (tot: number) => `Zie ${dicht} ${'x'.repeat(tot - lang.length - 5)}`;
  assert.ok(vul(141).length < 140);
  const over = await t.asDeelnemerA('PATCH', `/v1/taken/${ander}`, { vraag: vul(141) });
  assert.equal(over.status, 422);
  assert.doesNotMatch(JSON.stringify(over.body), /GG/);
  assert.equal(
    (await t.asDeelnemerA('PATCH', `/v1/taken/${ander}`, { vraag: vul(140) })).status,
    200,
  );
  assert.equal(String(opgeslagen(ander).vraag).length, 140);
});

test('SAM-147 without a hidden reference 140 stays the limit, for every writer', async () => {
  const t = await webPages();
  const id = t.ids.taakA;
  for (const schrijver of [t.asBeheerderA, t.owner, t.asAgentA]) {
    const zet = (vraag: string) => schrijver('PATCH', `/v1/taken/${id}`, { vraag });
    assert.equal((await zet('x'.repeat(140))).status, 200);
    for (const lengte of [141, 420, 421, 5000]) {
      const res = await zet('y'.repeat(lengte));
      assert.equal(res.status, 422, String(lengte));
      assert.equal(res.body.error, 'vraag: is te lang: hooguit 140 tekens');
    }
    assert.equal((await zet('kort')).status, 200);
  }
  assert.match(
    (await t.beheerderA.get(`/t/${id}/bewerken`)).text,
    /name="vraag"[^>]*maxlength="140"/,
  );
  // One that is too long from before this rule holds back no edit of something else.
  const oud = 'z'.repeat(200);
  run(t.db, 'UPDATE taken SET vraag = ? WHERE id = ?', oud, id);
  const res = await t.asBeheerderA('PATCH', `/v1/taken/${id}`, { titel: 'Nieuw', vraag: oud });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.vraag, oud);
});
