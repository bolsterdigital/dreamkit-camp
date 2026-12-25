// SAM-141: whose turn a task is, by every rule of aan-zet.ts, over the API as each person.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get } from '../opslag/db.ts';
import { twoProjects } from '../testing.ts';

const AGENT = { 'x-samen-agent': 'claude' };

/** Project a with a second member, Jaap with the flag eigenaar, and an agent with his token. */
async function world() {
  const camp = await twoProjects();
  const tick = (minutes: number) =>
    camp.at(new Date(camp.now().getTime() + minutes * 60_000).toISOString());
  const t = { ...camp, tick };
  const person = async (naam: string, email: string, sub: string) => {
    const p = (await t.owner('POST', '/v1/personen', { naam, email })).body;
    await t.owner('PUT', `/v1/projecten/a/leden/${p.id}`, { rol: 'deelnemer' });
    const { session } = await t.login({ sub, email, email_verified: true });
    assert.ok(session);
    return { id: Number(p.id), as: t.as({ cookie: session }) };
  };
  const jaap = await person('Jaap', 'jaap@example.org', 'sub-jaap');
  const collega = await person('Collega', 'collega@example.org', 'sub-collega');
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  t.tick(1);
  const agent = (method: string, path: string, body?: unknown) =>
    t.owner(method, path, body, AGENT);
  const stand = async (id: string) => (await t.owner('GET', `/v1/taken/${id}`)).body;
  const zet = async (id: string) => (await stand(id)).aan_zet;
  /** A comment, a minute later, as whoever `door` is. */
  const zeg = async (door: typeof agent, id: string, tekst = 'Tekst', beurt?: string) => {
    t.tick(1);
    const r = await door('POST', `/v1/taken/${id}/reacties`, { tekst, beurt });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  return { ...t, jaap, collega, agent, stand, zet, zeg };
}

test('the newest standing comment that moves the turn decides', async () => {
  const t = await world();
  const id = t.ids.taakA;
  assert.equal(await t.zet(id), 'toegewezene', 'without a comment');

  await t.zeg(t.asDeelnemerA, id, 'Hier is het.');
  assert.equal(await t.zet(id), 'maker', 'an answer of the assignee');
  const sinds = (await t.stand(id)).aan_zet_sinds;
  assert.equal(sinds, t.now().toISOString());

  await t.zeg(t.collega.as, id, 'Mooi.');
  assert.equal(await t.zet(id), 'maker', 'another member moves nothing');
  assert.equal((await t.stand(id)).aan_zet_sinds, sinds);

  for (const [wie, door] of [
    ['a beheerder', t.asBeheerderA],
    ['the maker with the owner token', t.owner],
    ['the eigenaar in the app', t.jaap.as],
    ['an agent', t.agent],
    ['an agent with a project token', t.asAgentA],
  ] as const) {
    await t.zeg(door, id, 'Nog één vraag.');
    assert.equal(await t.zet(id), 'toegewezene', wie);
    await t.zeg(t.asDeelnemerA, id);
    assert.equal(await t.zet(id), 'maker', wie);
  }
});

test('nobody has a closed task or one without an assignee; the maker has a reported one', async () => {
  const t = await world();
  const id = t.ids.taakA;
  await t.asDeelnemerA('POST', `/v1/taken/${id}/klaar-melden`, {});
  assert.equal(await t.zet(id), 'maker');
  t.tick(1);
  await t.asBeheerderA('POST', `/v1/taken/${id}/heropenen`, { tekst: 'Nog dit.' });
  assert.equal(await t.zet(id), 'toegewezene', 'reopened');
  await t.asBeheerderA('POST', `/v1/taken/${id}/afronden`, {});
  assert.equal(await t.zet(id), null);
  assert.equal((await t.stand(id)).aan_zet_sinds, null);
  const vrij = (await t.owner('POST', '/v1/taken', { project: 'a', titel: 'Vrij' })).body;
  assert.equal(vrij.aan_zet, null);
});

test('reopening gives the task back, whatever was said before', async () => {
  const t = await world();
  const id = t.ids.taakA;
  await t.zeg(t.asDeelnemerA, id, 'Klaar, zie de map.');
  await t.asDeelnemerA('POST', `/v1/taken/${id}/klaar-melden`, {});
  t.tick(1);
  await t.asBeheerderA('POST', `/v1/taken/${id}/heropenen`, { tekst: 'Er mist een bestand.' });
  assert.equal(await t.zet(id), 'toegewezene');
});

test('a request for more time is with the maker until it is settled', async () => {
  const t = await world();
  const id = t.ids.taakA;
  const vraag = async (deadline: string) => {
    t.tick(1);
    const r = await t.asDeelnemerA('POST', `/v1/taken/${id}/uitstel`, { deadline, tekst: 'Meer' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.uitstel.id;
  };
  // Answered before the request: taking the request over still gives the task back.
  await t.zeg(t.asDeelnemerA, id, 'Bijna.');
  let verzoek = await vraag('2026-12-20');
  assert.equal(await t.zet(id), 'maker');
  assert.equal((await t.stand(id)).aan_zet_sinds, t.now().toISOString());
  t.tick(1);
  await t.jaap.as('POST', `/v1/taken/${id}/uitstel-behandelen`, { verzoek });
  assert.equal(await t.zet(id), 'toegewezene', 'taken over');
  verzoek = await vraag('2026-12-29');
  t.tick(1);
  await t.jaap.as('POST', `/v1/taken/${id}/uitstel-behandelen`, { verzoek, antwoord: 'Nee.' });
  assert.equal(await t.zet(id), 'toegewezene', 'answered');
});

test('a comment that only reports, a withdrawn answer and a new assignee', async () => {
  const t = await world();
  const id = t.ids.taakA;
  await t.zeg(t.asDeelnemerA, id, 'Ik kijk er morgen naar.', 'meldt');
  assert.equal(await t.zet(id), 'toegewezene', 'comes back to it');

  const { reacties } = await t.zeg(t.asDeelnemerA, id, 'Hier is het.', 'vraagt');
  assert.deepEqual(
    reacties.map((r: { beurt: string }) => r.beurt),
    ['meldt', 'vraagt'],
  );
  assert.equal(await t.zet(id), 'maker');
  await t.zeg(t.agent, id, 'Ontvangen, dank.', 'meldt');
  assert.equal(await t.zet(id), 'maker', 'a report of an agent leaves the answer standing');

  const antwoord = reacties[1].id;
  const weg = await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties/${antwoord}/intrekken`);
  assert.equal(weg.status, 200, JSON.stringify(weg.body));
  assert.equal(await t.zet(id), 'toegewezene', 'withdrawn');

  await t.zeg(t.asDeelnemerA, id, 'Toch hier.');
  assert.equal(await t.zet(id), 'maker');
  t.tick(1);
  await t.owner('PATCH', `/v1/taken/${id}`, { toegewezen_aan: t.collega.id });
  assert.equal(await t.zet(id), 'toegewezene', 'a new assignee starts afresh');
  await t.zeg(t.asDeelnemerA, id, 'Nog een tip.');
  assert.equal(await t.zet(id), 'toegewezene', 'the former assignee moves nothing');
  await t.zeg(t.collega.as, id, 'Gedaan.');
  assert.equal(await t.zet(id), 'maker');
});

test('a task for oneself stays; one an agent gave to Jaap is with the agent once he answers', async () => {
  const t = await world();
  const eigen = (
    await t.asDeelnemerA('POST', '/v1/taken', {
      project: 'a',
      titel: 'Van mij',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  await t.zeg(t.asDeelnemerA, eigen, 'Notitie.');
  assert.equal(await t.zet(eigen), 'toegewezene');
  // Handed on by a beheerder it has a maker to go back to.
  await t.asBeheerderA('PATCH', `/v1/taken/${eigen}`, { toegewezen_aan: t.collega.id });
  await t.zeg(t.collega.as, eigen, 'Klopt.');
  assert.equal(await t.zet(eigen), 'maker');

  const id = (
    await t.agent('POST', '/v1/taken', {
      project: 'a',
      titel: 'Akkoord op de opzet',
      vraag: 'Ben je akkoord?',
      toegewezen_aan: t.jaap.id,
    })
  ).body.id;
  assert.equal(await t.zet(id), 'toegewezene');
  await t.zeg(t.jaap.as, id, 'Akkoord.');
  assert.equal(await t.zet(id), 'maker');
  await t.zeg(t.agent, id, 'En de tweede?');
  assert.equal(await t.zet(id), 'toegewezene');
});

test('an agent answers for the eigenaar: a question someone gave him goes back to them', async () => {
  const t = await world();
  const r = await t.asDeelnemerA('POST', '/v1/projecten/a/vraag', { titel: 'Mag dit weg?' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { id } = r.body;
  assert.equal(await t.zet(id), 'toegewezene', 'asked');

  await t.zeg(t.agent, id, 'Ik zoek het uit.', 'meldt');
  assert.equal(await t.zet(id), 'toegewezene', 'a report moves nothing');
  for (const [wie, door] of [
    ['an agent', t.agent],
    ['an agent with a project token', t.asAgentA],
    ['the eigenaar himself', t.jaap.as],
  ] as const) {
    await t.zeg(door, id, 'Ja. Welke map bedoel je?', 'vraagt');
    assert.equal(await t.zet(id), 'maker', wie);
    const sinds = t.now().toISOString();
    assert.equal((await t.stand(id)).aan_zet_sinds, sinds, wie);
    await t.zeg(t.agent, id, 'Genoteerd.', 'meldt');
    await t.zeg(t.collega.as, id, 'Mooi.');
    assert.equal(await t.zet(id), 'maker', wie);
    assert.equal((await t.stand(id)).aan_zet_sinds, sinds, 'since the comment that decides');
    await t.zeg(t.asDeelnemerA, id, 'De oude map.');
    assert.equal(await t.zet(id), 'toegewezene', 'the maker again');
    assert.equal((await t.stand(id)).aan_zet_sinds, t.now().toISOString());
  }

  // Withdrawn, the answer no longer counts.
  const { reacties } = await t.zeg(t.agent, id, 'Toch niet.', 'vraagt');
  assert.equal(await t.zet(id), 'maker');
  const pad = `/v1/taken/${id}/reacties/${reacties.at(-1).id}/intrekken`;
  assert.equal((await t.agent('POST', pad)).status, 200);
  assert.equal(await t.zet(id), 'toegewezene', 'withdrawn');

  // Only for the eigenaar: with another assignee an agent asks, whoever made the task.
  await t.asBeheerderA('PATCH', `/v1/taken/${id}`, { toegewezen_aan: t.collega.id });
  await t.zeg(t.collega.as, id, 'Klopt.');
  await t.zeg(t.agent, id, 'Zeker?', 'vraagt');
  assert.equal(await t.zet(id), 'toegewezene', 'a colleague');
});

test('a task an agent gave to the eigenaar stays with him when any agent asks', async () => {
  const t = await world();
  const id = (
    await t.agent('POST', '/v1/taken', {
      project: 'a',
      titel: 'Akkoord op de opzet',
      vraag: 'Ben je akkoord?',
      toegewezen_aan: t.jaap.id,
    })
  ).body.id;
  for (const [wie, door] of [
    ['its maker', t.agent],
    ['another agent', t.asAgentA],
  ] as const) {
    await t.zeg(door, id, 'En dit dan?', 'vraagt');
    assert.equal(await t.zet(id), 'toegewezene', wie);
    await t.zeg(t.jaap.as, id, 'Akkoord.');
    assert.equal(await t.zet(id), 'maker', wie);
    await t.zeg(door, id, 'En de tweede?', 'vraagt');
    assert.equal(await t.zet(id), 'toegewezene', wie + ', after his answer');
  }
});

test('coming back starts a new reminder series, an answer or a report does not', async () => {
  const t = await world();
  const id = t.ids.taakA;
  const reeks = () => get(t.db, 'SELECT reeks_sinds FROM taken WHERE id = ?', id)!.reeks_sinds;
  const begin = reeks();
  await t.zeg(t.asBeheerderA, id, 'Lukt het?');
  await t.zeg(t.asDeelnemerA, id, 'Hier is het.');
  await t.zeg(t.agent, id, 'Ontvangen.', 'meldt');
  assert.equal(reeks(), begin);
  await t.zeg(t.asBeheerderA, id, 'Mag het korter?');
  assert.equal(reeks(), t.now().toISOString());
});

test('after an answer of an agent the next comment of the maker starts a new series', async () => {
  const t = await world();
  const gemaakt = await t.asBeheerderA('POST', '/v1/taken', {
    project: 'a',
    titel: 'Kies een datum',
    toegewezen_aan: t.jaap.id,
    deadline: '2026-12-10',
  });
  assert.equal(gemaakt.status, 201, JSON.stringify(gemaakt.body));
  const { id } = gemaakt.body;
  const reeks = () => get(t.db, 'SELECT reeks_sinds FROM taken WHERE id = ?', id)!.reeks_sinds;
  const begin = reeks();
  assert.ok(begin);
  await t.zeg(t.agent, id, 'De tiende, goed?', 'vraagt');
  assert.equal(await t.zet(id), 'maker');
  assert.equal(reeks(), begin, 'an answer starts none');
  for (const tekst of ['Liever de elfde.', 'Of de twaalfde.']) {
    await t.zeg(t.agent, id, 'Kan dat?', 'vraagt');
    await t.zeg(t.asBeheerderA, id, tekst);
    assert.equal(await t.zet(id), 'toegewezene');
    assert.equal(reeks(), t.now().toISOString(), tekst);
  }
  const terug = reeks();
  await t.zeg(t.asBeheerderA, id, 'Nog iets.');
  assert.equal(reeks(), terug, 'it was with him already');
});

test('the question of one line: an agent has to give it, a person may', async () => {
  const t = await world();
  const voor = { project: 'a', titel: 'Beeld', toegewezen_aan: t.people.deelnemerA.id };
  for (const door of [t.agent, t.asAgentA]) {
    const kaal = await door('POST', '/v1/taken', voor);
    assert.equal(kaal.status, 422);
    assert.match(kaal.body.error, /^geef vraag mee: één regel van hooguit 140 tekens/);
    assert.equal((await door('POST', '/v1/taken', { ...voor, vraag: null })).status, 422);
    const vraag = '  Welk beeld kies je?  ';
    const goed = await door('POST', '/v1/taken', { ...voor, vraag });
    assert.equal(goed.status, 201);
    assert.equal(goed.body.vraag, 'Welk beeld kies je?');
  }
  // Without an assignee there is nobody to ask yet; assigning later asks for it then.
  const vrij = await t.agent('POST', '/v1/taken', { project: 'a', titel: 'Later' });
  assert.equal(vrij.status, 201);
  const pad = `/v1/taken/${vrij.body.id}`;
  const toe = { toegewezen_aan: t.people.deelnemerA.id };
  assert.equal((await t.agent('PATCH', pad, toe)).status, 422);
  assert.equal((await t.agent('PATCH', pad, { ...toe, vraag: 'Lukt dit?' })).status, 200);
  assert.equal((await t.agent('PATCH', pad, { vraag: null })).status, 422);
  assert.equal((await t.agent('PATCH', pad, { deadline: '2026-12-20' })).status, 200);

  const mens = await t.owner('POST', '/v1/taken', voor);
  assert.equal(mens.status, 201);
  assert.equal(mens.body.vraag, null);
  for (const vraag of ['', 'x'.repeat(141), 'twee\nregels', 'twee\u2028regels'])
    assert.equal((await t.owner('POST', '/v1/taken', { ...voor, vraag })).status, 422, vraag);
  assert.equal(
    (await t.owner('POST', '/v1/taken', { ...voor, vraag: 'x'.repeat(140) })).status,
    201,
  );
});

test('the maker may change the question of a task, another deelnemer may not', async () => {
  const t = await world();
  const eigen = (await t.asDeelnemerA('POST', '/v1/taken', { project: 'a', titel: 'Van mij' }))
    .body;
  const pad = `/v1/taken/${eigen.id}`;
  const changed = await t.asDeelnemerA('PATCH', pad, { vraag: 'Wat nu?' });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.deepEqual(changed.body.log.at(-1).gegevens, { vraag: { van: null, naar: 'Wat nu?' } });
  assert.equal((await t.collega.as('PATCH', pad, { vraag: 'Anders?' })).status, 403);
});

test('a question goes through the mask: no title of a page the reader cannot see', async () => {
  const t = await world();
  const vraag = `Klopt [Geheime opzet](/b/${t.ids.conceptA})?`;
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { vraag });
  assert.equal((await t.stand(t.ids.taakA)).vraag, vraag);
  const gezien = await t.asDeelnemerA('GET', `/v1/taken/${t.ids.taakA}`);
  assert.equal(gezien.status, 200);
  assert.doesNotMatch(JSON.stringify(gezien.body), /Geheime opzet/);
});

test('a concept keeps the choice of the agent; who places it may change it', async () => {
  const t = await world();
  const id = t.ids.taakA;
  await t.zeg(t.asDeelnemerA, id, 'Hier is het.');
  const concept = async (beurt?: string) => {
    t.tick(1);
    const r = await t.agent('POST', `/v1/taken/${id}/reacties`, {
      tekst: 'Dank.',
      concept: true,
      beurt,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const meldt = await concept('meldt');
  assert.equal(meldt.beurt, 'meldt');
  const pad = `/v1/concepten/${meldt.id}`;
  assert.equal((await t.jaap.as('PATCH', pad, { tekst: 'Dank je.' })).body.beurt, 'meldt');
  await t.jaap.as('POST', `${pad}/plaatsen`, {});
  assert.equal(await t.zet(id), 'maker', 'placed as it was: a report');

  const gewijzigd = await concept('meldt');
  await t.jaap.as('POST', `/v1/concepten/${gewijzigd.id}/plaatsen`, { beurt: 'vraagt' });
  assert.equal(await t.zet(id), 'toegewezene', 'placed as a question');

  // A page has no turn.
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}/reacties`;
  assert.equal((await t.agent('POST', pagina, { tekst: 'X', beurt: 'meldt' })).status, 422);
  const los = (await t.agent('POST', pagina, { tekst: 'X', concept: true })).body;
  assert.equal(los.beurt, null);
  const fout = await t.jaap.as('POST', `/v1/concepten/${los.id}/plaatsen`, { beurt: 'meldt' });
  assert.equal(fout.status, 422);
});
