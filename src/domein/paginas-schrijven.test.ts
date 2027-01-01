// SAM-7 deel C in the API: who writes which page (besluit Jaap 2026-12-04: a deelnemer writes
// notitie and idee, changed only by their auteur and a beheerder), a save against an old
// version is a 409 that loses nothing, and every change of the text keeps what it replaced.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all } from '../opslag/db.ts';
import { twoProjects } from '../testing.ts';

const NONE = 'fffffff';
const ALLEEN_BEHEERDER = 'dat mag alleen een beheerder van dit project';

test('a deelnemer writes a notitie or an idee, published at once; no briefing, plan or concept', async () => {
  const { asDeelnemerA, asDeelnemerB, people } = await twoProjects();
  for (const soort of ['notitie', 'idee']) {
    const made = await asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort, titel: soort });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.status, 'gepubliceerd');
    assert.equal(made.body.auteur, `persoon:${people.deelnemerA.id}`);
    assert.equal((await asDeelnemerA('GET', `/v1/paginas/${made.body.id}`)).status, 200);
    assert.equal((await asDeelnemerB('GET', `/v1/paginas/${made.body.id}`)).status, 404);
  }
  for (const body of [
    { project: 'a', titel: 'zonder soort is een briefing' },
    { project: 'a', soort: 'briefing', titel: 'x' },
    { project: 'a', soort: 'plan', titel: 'x' },
  ]) {
    const res = await asDeelnemerA('POST', '/v1/paginas', body);
    assert.equal(res.status, 403, JSON.stringify(body));
    assert.equal(res.body.error, ALLEEN_BEHEERDER);
  }
  const concept = await asDeelnemerA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'idee',
    titel: 'x',
    status: 'concept',
  });
  assert.equal(concept.status, 403);
  // Another project is unknown, also for writing.
  const elsewhere = await asDeelnemerA('POST', '/v1/paginas', {
    project: 'b',
    soort: 'idee',
    titel: 'x',
  });
  assert.equal(elsewhere.status, 404);
});

test('his own page the deelnemer changes; someone else’s only a beheerder', async () => {
  const { asDeelnemerA, asBeheerderA, asAgentA, owner } = await twoProjects();
  const own = (
    await asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort: 'idee', titel: 'Mijn idee' })
  ).body.id;
  assert.equal(
    (await asDeelnemerA('PATCH', `/v1/paginas/${own}`, { tekst: 'uitgewerkt', status: 'afgerond' }))
      .status,
    200,
  );
  // A beheerder and the project token change it too.
  assert.equal(
    (await asBeheerderA('PATCH', `/v1/paginas/${own}`, { titel: 'Ons idee' })).status,
    200,
  );
  assert.equal((await asAgentA('PATCH', `/v1/paginas/${own}`, { tekst: 'aangevuld' })).status, 200);

  const theirs = (
    await asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Van de beheerder',
      status: 'gepubliceerd',
    })
  ).body.id;
  const res = await asDeelnemerA('PATCH', `/v1/paginas/${theirs}`, { tekst: 'overschreven' });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'alleen wie de pagina schreef of een beheerder kan hem wijzigen');
  assert.equal((await owner('GET', `/v1/paginas/${theirs}`)).body.tekst, '');
  // His own page back to concept: he would no longer see it.
  assert.equal(
    (await asDeelnemerA('PATCH', `/v1/paginas/${own}`, { status: 'concept' })).status,
    403,
  );
});

test('a change of soort weighs the old kind and the new, in both directions', async () => {
  const { asDeelnemerA, asBeheerderA, owner } = await twoProjects();
  const notitie = (
    await asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort: 'notitie', titel: 'N' })
  ).body.id;
  // notitie → idee: both his to write.
  assert.equal(
    (await asDeelnemerA('PATCH', `/v1/paginas/${notitie}`, { soort: 'idee' })).status,
    200,
  );
  // idee → plan: the new kind is not his.
  const up = await asDeelnemerA('PATCH', `/v1/paginas/${notitie}`, { soort: 'plan' });
  assert.equal(up.status, 403);
  assert.equal(up.body.error, 'van een idee maakt alleen een beheerder een plan');
  assert.equal((await owner('GET', `/v1/paginas/${notitie}`)).body.soort, 'idee');

  // plan → notitie: the old kind is not his, also when he is the auteur (a beheerder made
  // his notitie a plan).
  assert.equal(
    (await asBeheerderA('PATCH', `/v1/paginas/${notitie}`, { soort: 'plan' })).status,
    200,
  );
  const down = await asDeelnemerA('PATCH', `/v1/paginas/${notitie}`, { soort: 'notitie' });
  assert.equal(down.status, 403);
  assert.equal(down.body.error, ALLEEN_BEHEERDER);
  const plan = (
    await asBeheerderA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'plan',
      titel: 'P',
      status: 'gepubliceerd',
    })
  ).body.id;
  assert.equal(
    (await asDeelnemerA('PATCH', `/v1/paginas/${plan}`, { soort: 'notitie' })).status,
    403,
  );
  assert.equal((await owner('GET', `/v1/paginas/${plan}`)).body.soort, 'plan');
});

test('a deelnemer cannot embed a task under a concept: the same refusal as an unknown id', async () => {
  const { asDeelnemerA, asBeheerderA, owner, ids } = await twoProjects();
  const verborgen = (
    await owner('POST', '/v1/taken', { project: 'a', titel: 'Onder concept', pagina: ids.conceptA })
  ).body.id;
  const save = (id: string) =>
    asDeelnemerA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'x',
      tekst: '```samen:taak\n' + id + '\n```',
    });
  const hidden = await save(verborgen);
  const unknown = await save(NONE);
  assert.equal(hidden.status, 422);
  assert.equal(unknown.status, 422);
  assert.equal(hidden.body.error, unknown.body.error);
  assert.equal(
    hidden.body.error,
    'tekst: samen:taak: Een taakblok verwijst naar een taak die je niet kunt zien. Haal het blok weg of vraag de beheerder.',
  );
  // A beheerder sees the concept, so for him it is a task of this project.
  const beheer = await asBeheerderA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'x',
    tekst: '```samen:taak\n' + verborgen + '\n```',
  });
  assert.equal(beheer.status, 201);
  // A visible task is fine for the deelnemer.
  assert.equal((await save(ids.taakA)).status, 201);
});

test('a save on a version changed meanwhile is a 409, and loses nothing', async () => {
  const { asDeelnemerA, asBeheerderA, owner } = await twoProjects();
  const made = (
    await asDeelnemerA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Samen',
      tekst: 'eerste',
    })
  ).body;
  // Both load the same version; the beheerder saves first (in the same millisecond: the
  // test clock stands still, and gewijzigd still moves on).
  const geladen = made.gewijzigd;
  const first = await asBeheerderA('PATCH', `/v1/paginas/${made.id}`, {
    tekst: 'van de beheerder',
    gewijzigd: geladen,
  });
  assert.equal(first.status, 200);
  assert.notEqual(first.body.gewijzigd, geladen);
  const second = await asDeelnemerA('PATCH', `/v1/paginas/${made.id}`, {
    tekst: 'van de deelnemer',
    gewijzigd: geladen,
  });
  assert.equal(second.status, 409);
  assert.match(second.body.error, /intussen gewijzigd/);
  assert.equal((await owner('GET', `/v1/paginas/${made.id}`)).body.tekst, 'van de beheerder');
  // Against the version that is there now it goes through.
  const again = await asDeelnemerA('PATCH', `/v1/paginas/${made.id}`, {
    tekst: 'van de deelnemer',
    gewijzigd: first.body.gewijzigd,
  });
  assert.equal(again.status, 200);
  // Without gewijzigd the API saves as before (CLI, agents).
  assert.equal((await owner('PATCH', `/v1/paginas/${made.id}`, { titel: 'Zonder' })).status, 200);
});

test('every change of the text keeps the version it replaced; restoring is the owner’s', async () => {
  const { db, asDeelnemerA, asBeheerderA, owner, people } = await twoProjects();
  const id = (
    await asDeelnemerA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'idee',
      titel: 'Versie 1',
      tekst: 'een',
    })
  ).body.id;
  await asDeelnemerA('PATCH', `/v1/paginas/${id}`, { tekst: 'twee' });
  await asBeheerderA('PATCH', `/v1/paginas/${id}`, { titel: 'Versie 3', tekst: 'drie' });
  // A change of status only is no new version of the text.
  await asBeheerderA('PATCH', `/v1/paginas/${id}`, { status: 'afgerond' });
  const rows = all(
    db,
    'SELECT titel, tekst, actor FROM pagina_versies WHERE pagina_id = ? ORDER BY id',
    id,
  );
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { titel: 'Versie 1', tekst: 'een', actor: `persoon:${people.deelnemerA.id}` },
      { titel: 'Versie 1', tekst: 'twee', actor: `persoon:${people.beheerderA.id}` },
    ],
  );

  const versies = await owner('GET', `/v1/paginas/${id}/versies`);
  assert.equal(versies.status, 200);
  assert.deepEqual(
    versies.body.map((v: any) => v.titel),
    ['Versie 1', 'Versie 1'],
  );
  assert.equal(versies.body[0].tekst, undefined);
  const oudste = versies.body.at(-1).id;
  const versie = await owner('GET', `/v1/paginas/${id}/versies/${oudste}`);
  assert.equal(versie.body.tekst, 'een');
  assert.equal((await owner('GET', `/v1/paginas/${id}/versies/999`)).status, 404);
  assert.equal((await owner('GET', `/v1/paginas/${NONE}/versies`)).status, 404);
  const eigen = await asDeelnemerA('GET', `/v1/paginas/${id}/versies`);
  assert.deepEqual(eigen.body, versies.body);
  const beheerder = await asBeheerderA('GET', `/v1/paginas/${id}/versies/${oudste}`);
  assert.deepEqual(beheerder.body, versie.body);
});

test('a page write on a cookie without the right Origin is a 403', async () => {
  const { as, cookies, owner, people } = await twoProjects();
  const asDeelnemer = as({ cookie: cookies.deelnemerA });
  const id = (
    await asDeelnemer('POST', '/v1/paginas', { project: 'a', soort: 'idee', titel: 'Eigen' })
  ).body.id;
  for (const origin of ['https://elders.example', 'null']) {
    const patch = await asDeelnemer('PATCH', `/v1/paginas/${id}`, { titel: 'gekaapt' }, { origin });
    assert.equal(patch.status, 403, origin);
    assert.equal(patch.body.error, 'een wijziging kan alleen vanaf Camp zelf');
    const post = await asDeelnemer(
      'POST',
      '/v1/paginas',
      { project: 'a', soort: 'idee', titel: 'gekaapt' },
      { origin },
    );
    assert.equal(post.status, 403, origin);
  }
  assert.equal((await owner('GET', `/v1/paginas/${id}`)).body.titel, 'Eigen');
  assert.equal(
    (await owner('GET', '/v1/paginas?project=a&soort=idee')).body.filter(
      (p: any) => p.auteur === `persoon:${people.deelnemerA.id}`,
    ).length,
    1,
  );
});

test('a block line `__proto__: x` is refused at save, not silently dropped', async () => {
  const { asBeheerderA } = await twoProjects();
  const res = await asBeheerderA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'x',
    tekst: '```samen:takenlijst\n__proto__: x\n```',
  });
  assert.equal(res.status, 422);
  assert.equal(res.body.error, 'tekst: samen:takenlijst: onbekend veld __proto__');
});

test('a text over 100.000 tekens gets its own line; the limit counts after line breaks become \\n (SAM-16)', async () => {
  const { owner, asDeelnemerA } = await twoProjects();
  const id = (await owner('POST', '/v1/paginas', { project: 'a', titel: 'Lang' })).body.id;
  const te = await owner('PATCH', `/v1/paginas/${id}`, { tekst: 'x'.repeat(100_001) });
  assert.equal(te.status, 422);
  assert.equal(te.body.error, 'tekst: is te lang: hooguit 100.000 tekens');
  const klaar = await owner('PATCH', `/v1/paginas/${id}`, { klaar_als: 'x'.repeat(100_001) });
  assert.equal(klaar.body.error, 'klaar_als: is te lang: hooguit 100.000 tekens');
  // Same rule for the description of a task; a comment has its own (SAM-155, reacties.test.ts).
  const taak = (beschrijving: string) =>
    asDeelnemerA('POST', '/v1/taken', { project: 'a', titel: 'T', beschrijving });
  const beschrijving = await taak('x'.repeat(100_001));
  assert.equal(beschrijving.body.error, 'beschrijving: is te lang: hooguit 100.000 tekens');
  assert.equal((await taak('x'.repeat(100_000))).status, 201);
  // 50.000 line breaks as \r\n are 100.000 tekens after normalising: that fits, as in a text area.
  const precies = await owner('PATCH', `/v1/paginas/${id}`, { tekst: '\r\n'.repeat(50_000) });
  assert.equal(precies.status, 200, JSON.stringify(precies.body));
  assert.equal(precies.body.tekst.length, 50_000);
});

test('line breaks become \\n at the edge, for pages, tasks and comments (SAM-15)', async () => {
  const { db, owner, asDeelnemerA } = await twoProjects();
  const pagina = await owner('POST', '/v1/paginas', {
    project: 'a',
    titel: 'P',
    tekst: 'een\r\ntwee\rdrie',
    klaar_als: 'a\r\nb',
  });
  assert.equal(pagina.body.tekst, 'een\ntwee\ndrie');
  assert.equal(pagina.body.klaar_als, 'a\nb');
  const taak = await owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'T',
    beschrijving: 'x\r\ny',
  });
  assert.equal(taak.body.beschrijving, 'x\ny');
  await asDeelnemerA('POST', `/v1/taken/${taak.body.id}/reacties`, { tekst: 'r\r\ns' });
  for (const [table, column] of [
    ['paginas', 'tekst'],
    ['paginas', 'klaar_als'],
    ['taken', 'beschrijving'],
    ['reacties', 'tekst'],
  ])
    assert.deepEqual(
      all(db, `SELECT ${column} FROM ${table} WHERE instr(${column}, char(13)) > 0`),
      [],
      `${table}.${column}`,
    );
});

test('a version is kept with the moment the new `gewijzigd` began (SAM-16)', async () => {
  // The test clock stands still, so every save falls in the same millisecond: the case where
  // `gewijzigd` is moved one millisecond on, and where the version used to lag behind it.
  const { db, owner } = await twoProjects();
  const id = (await owner('POST', '/v1/paginas', { project: 'a', titel: 'K', tekst: 'een' })).body
    .id;
  for (const tekst of ['twee', 'drie']) {
    const saved = await owner('PATCH', `/v1/paginas/${id}`, { tekst });
    const versie = all(
      db,
      'SELECT tijd FROM pagina_versies WHERE pagina_id = ? ORDER BY id DESC LIMIT 1',
      id,
    )[0];
    assert.equal(versie?.tijd, saved.body.gewijzigd, tekst);
  }
  const tijden = all(db, 'SELECT tijd FROM pagina_versies WHERE pagina_id = ? ORDER BY id', id);
  assert.notEqual(tijden[0]?.tijd, tijden[1]?.tijd);
});
