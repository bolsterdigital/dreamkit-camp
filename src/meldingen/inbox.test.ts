import assert from 'node:assert/strict';
import { test } from 'node:test';
import { twoProjects } from '../testing.ts';

const path = '/v1/mijn-meldingen';
test('assignment, readers and snapshot bulk updates are personal, including with mail off', async () => {
  const t = await twoProjects();
  const a = t.asDeelnemerA,
    b = t.asDeelnemerB;
  const person = t.people.deelnemerA.id;
  t.db.prepare('UPDATE personen SET afgemeld_op=? WHERE id=?').run('2026-12-01', person);
  const task = (
    await t.owner('POST', '/v1/taken', {
      titel: 'Nieuwe opdracht',
      project: 'a',
      toegewezen_aan: person,
    })
  ).body;
  const before = (await a('GET', path)).body;
  assert.equal(before.items[0].titel, 'Nieuwe opdracht');
  const first = before.items[0].id;
  const open = path + '/' + first + '/open';
  assert.deepEqual(await b('POST', open, {}), await b('POST', path + '/999999/open', {}));
  assert.equal((await b('POST', open, {})).status, 404);
  assert.equal((await t.asAgentA('GET', path)).status, 404);
  assert.equal((await t.asAgentA('POST', open, {})).status, 404);
  const unchanged = (await b('GET', path)).body;
  await a('POST', '/v1/taken/' + task.id + '/reacties', { tekst: 'Mijn eigen reactie' });
  assert.equal((await a('GET', path)).body.tot, before.tot);
  await t.asBeheerderA('POST', '/v1/taken/' + task.id + '/reacties', { tekst: 'Nieuwe reactie' });
  for (let i = 0; i < 2; i++)
    assert.equal((await a('POST', path + '/gelezen', { tot: before.tot })).status, 200);
  const after = (await a('GET', path + '?filter=ongelezen')).body;
  assert.equal(after.ongelezen, 1);
  assert.equal(after.items.length, 1);
  assert.equal(after.items[0].soort, 'taak.reactie');
  assert.equal(after.items[0].door, 'Beheerder A');
  assert.equal(after.items[0].fragment, 'Nieuwe reactie');
  assert.match(after.items[0].url, new RegExp('^/t/' + task.id + '#reactie-'));
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await a('POST', path + '/' + after.tot + '/open', {})).body.url,
      after.items[0].url,
    );
  assert.equal((await a('GET', path + '/stand')).body.ongelezen, 0);
  assert.deepEqual((await b('GET', path)).body, unchanged);
  const sliced = (await a('GET', path + '?limiet=1')).body;
  assert.equal(sliced.volgende, after.tot);
  assert.equal((await a('GET', path + '?voor=' + sliced.volgende)).body.items[0].id, first);
  await t.owner('PATCH', '/v1/taken/' + task.id, { toegewezen_aan: t.people.beheerderA.id });
  const assigned = (await t.asBeheerderA('GET', path)).body.items[0];
  const removed = (await a('GET', path)).body.items[0];
  assert.equal(assigned.soort, 'taak.toegewezen');
  assert.equal(removed.soort, 'taak.toegewezen');
  assert.equal(assigned.toegewezen, 1);
  assert.equal(removed.toegewezen, 0);
});

test('each read and update follows current source visibility, including archived but readable projects', async () => {
  const t = await twoProjects();
  const a = t.asDeelnemerA;
  const read = async () => (await a('GET', path)).body;
  const item = (await read()).items.find(
    (x: { titel: string }) => x.titel === 'Taak voor deelnemer A',
  );
  const open = path + '/' + item.id + '/open';
  await t.owner('PATCH', '/v1/projecten/a', { status: 'gearchiveerd' });
  assert.equal((await a('GET', '/v1/taken/' + t.ids.taakA)).status, 200);
  assert.ok((await read()).items.some((x: { id: number }) => x.id === item.id));
  await t.owner('PATCH', '/v1/projecten/a', { status: 'actief' });
  await t.owner('PATCH', '/v1/taken/' + t.ids.taakA, { pagina: t.ids.conceptA });
  assert.equal((await a('POST', open, {})).status, 404);
  assert.ok(!(await read()).items.some((x: { id: number }) => x.id === item.id));
  await a('POST', path + '/gelezen', { tot: item.id });
  await t.owner('PATCH', '/v1/taken/' + t.ids.taakA, { pagina: null });
  assert.equal((await read()).items.find((x: { id: number }) => x.id === item.id).gelezen, 0);
  t.db.prepare('DELETE FROM lidmaatschappen WHERE persoon_id=?').run(t.people.deelnemerA.id);
  assert.deepEqual(await read(), { ongelezen: 0, tot: 0, leeg: true, items: [], volgende: null });
  assert.equal((await a('POST', open, {})).status, 404);
});

test('passage mentions and replies deliver once, withdrawn comments and disappeared sources disappear', async () => {
  const t = await twoProjects(),
    a = t.asDeelnemerA,
    beheer = t.asBeheerderA;
  const page = '/v1/paginas/' + t.ids.gepubliceerdA;
  const current = (await a('GET', page)).body;
  const thread = await beheer('POST', page + '/passages', {
    citaat: current.titel,
    versie: current.gewijzigd,
    tekst: 'Kijk even',
    vermeldingen: [t.people.deelnemerA.id, t.people.deelnemerA.id],
  });
  assert.equal(thread.status, 201);
  const threadPath = page + '/passages/' + thread.body.id;
  const item = (await a('GET', path)).body.items[0];
  assert.equal(item.soort, 'passagegesprek.aangemaakt');
  assert.equal(item.fragment, 'Kijk even');
  assert.equal(item.url, '/b/' + current.id + '#passage-' + thread.body.id);
  assert.equal(
    (await a('POST', path + '/' + item.id + '/open', {})).body.url,
    '/b/' + current.id + '#passage-' + thread.body.id,
  );
  await a('POST', threadPath + '/reacties', {
    tekst: 'Gelezen',
    vermeldingen: [t.people.beheerderA.id],
  });
  assert.equal((await beheer('GET', path)).body.items[0].soort, 'passagegesprek.reactie');
  assert.equal((await a('GET', path)).body.tot, item.id);
  t.db
    .prepare(
      'DELETE FROM passagevermeldingen WHERE reactie_id IN (SELECT id FROM passagereacties WHERE gesprek_id=?)',
    )
    .run(thread.body.id);
  t.db.prepare('DELETE FROM passagereacties WHERE gesprek_id=?').run(thread.body.id);
  t.db.prepare('DELETE FROM passagegesprekken WHERE id=?').run(thread.body.id);
  assert.equal((await a('POST', path + '/' + item.id + '/open', {})).status, 404);
  await beheer('POST', '/v1/taken/' + t.ids.taakA + '/reacties', { tekst: 'Tijdelijk' });
  const news = (await a('GET', path)).body.items[0];
  const comment = (await beheer('GET', '/v1/taken/' + t.ids.taakA)).body.reacties.at(-1);
  await beheer('POST', '/v1/taken/' + t.ids.taakA + '/reacties/' + comment.id + '/intrekken', {});
  assert.equal((await a('POST', path + '/' + news.id + '/open', {})).status, 404);
});

test('a failed inbox write rolls back its event and task', async () => {
  const t = await twoProjects();
  const before = t.db.prepare('SELECT count(*) AS aantal FROM gebeurtenissen').get();
  t.db.exec(
    "CREATE TRIGGER inbox_weigering BEFORE INSERT ON inboxitems BEGIN SELECT RAISE(ABORT,'proef'); END;",
  );
  assert.equal(
    (
      await t.owner('POST', '/v1/taken', {
        titel: 'Transactieproef',
        project: 'a',
        toegewezen_aan: t.people.deelnemerA.id,
      })
    ).status,
    500,
  );
  assert.deepEqual(t.db.prepare('SELECT count(*) AS aantal FROM gebeurtenissen').get(), before);
  assert.equal(t.db.prepare("SELECT id FROM taken WHERE titel='Transactieproef'").get(), undefined);
});

test('each task update, status and publication records the actor and its recipients at write time', async () => {
  const t = await twoProjects();
  const a = t.people.deelnemerA.id,
    moderator = t.people.beheerderA.id;
  const rows = (kind: string) =>
    t.db
      .prepare(
        `SELECT g.actor, i.persoon FROM gebeurtenissen g JOIN inboxitems i ON i.gebeurtenis=g.id
    WHERE g.id=(SELECT max(id) FROM gebeurtenissen WHERE soort=?) ORDER BY i.persoon`,
      )
      .all(kind)
      .map((r) => [r.actor, r.persoon]);
  const url = '/v1/taken/' + t.ids.taakA;
  await t.asBeheerderA('PATCH', url, { deadline: '2026-12-25' });
  assert.deepEqual(rows('taak.gewijzigd'), [['persoon:' + moderator, a]]);
  await t.asBeheerderA('POST', url + '/afronden', {});
  assert.deepEqual(rows('taak.afgerond'), [['persoon:' + moderator, a]]);
  await t.asAgentA('POST', url + '/heropenen', { tekst: 'Aanvulling' });
  assert.deepEqual(rows('taak.heropend'), [['agent:a-agent', a]]);
  await t.asBeheerderA('PATCH', '/v1/paginas/' + t.ids.conceptA, { status: 'gepubliceerd' });
  assert.deepEqual(rows('pagina.gepubliceerd'), [['persoon:' + moderator, a]]);
});

for (const reveal of ['publiceren', 'verplaatsen']) {
  test('concepttoewijzing bij ' + reveal + ' bereikt alleen de actuele ontvanger', async () => {
    const t = await twoProjects();
    const titel = 'Verborgen opdracht';
    const current = t.people.deelnemerA.id;
    t.db.prepare('UPDATE personen SET afgemeld_op=? WHERE id=?').run('2026-12-01', current);
    const created = await t.owner('POST', '/v1/taken', {
      project: 'a',
      pagina: t.ids.conceptA,
      titel,
      toegewezen_aan: t.people.beheerderA.id,
    });
    assert.equal(created.status, 201);
    const url = '/v1/taken/' + created.body.id;
    const assignments = async (as: typeof t.asDeelnemerA) =>
      (await as('GET', path)).body.items.filter(
        (item: { titel: string; toegewezen: number }) =>
          item.titel === titel && item.toegewezen === 1,
      );
    assert.equal((await t.owner('PATCH', url, { toegewezen_aan: current })).status, 200);
    assert.equal((await t.asDeelnemerA('GET', url)).status, 404);
    assert.deepEqual(await assignments(t.asDeelnemerA), []);
    const show = () =>
      reveal === 'publiceren'
        ? t.owner('PATCH', '/v1/paginas/' + t.ids.conceptA, { status: 'gepubliceerd' })
        : t.owner('PATCH', url, { pagina: null });
    await t.asBeheerderA('POST', '/v1/taken/' + t.ids.taakA + '/reacties', {
      tekst: 'Ander nieuws',
    });
    const before = (await t.asDeelnemerA('GET', path)).body.tot;
    assert.equal((await show()).status, 200);
    assert.equal((await show()).status, 200);
    assert.equal((await t.asDeelnemerA('POST', path + '/gelezen', { tot: before })).status, 200);
    assert.deepEqual(await assignments(t.asBeheerderA), []);
    const items = await assignments(t.asDeelnemerA);
    assert.equal(items.length, 1);
    assert.equal(items[0].gelezen, 0);
    assert.equal(
      (await t.asDeelnemerA('POST', path + '/' + items[0].id + '/open', {})).body.url,
      '/t/' + created.body.id,
    );
  });
}
