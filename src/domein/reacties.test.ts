import assert from 'node:assert/strict';
import test from 'node:test';
import { twoProjects } from '../testing.ts';

test('a reader can comment, drafts stay closed and another project stays hidden', async () => {
  const { asDeelnemerA, asBeheerderA, owner, ids } = await twoProjects();
  for (const [who, id, status] of [
    [asDeelnemerA, ids.gepubliceerdA, 201],
    [owner, ids.gepubliceerdA, 201],
    [asDeelnemerA, ids.conceptA, 404],
    [asBeheerderA, ids.conceptA, 403],
    [owner, ids.conceptA, 403],
    [asDeelnemerA, ids.paginaB, 404],
  ] as const)
    assert.equal(
      (await who('POST', `/v1/paginas/${id}/reacties`, { tekst: 'Proef' })).status,
      status,
    );
});

for (const doel of ['taken', 'paginas'] as const)
  test(`${doel}: authorship, deadline, withdrawal and private revision history`, async () => {
    const { asDeelnemerA, asDeelnemerB, asBeheerderA, owner, db, ids } = await twoProjects();
    const base = '/v1/' + doel + '/' + (doel === 'taken' ? ids.taakA : ids.gepubliceerdA);
    const thread = base + '/reacties';
    const read = async () => (await asDeelnemerA('GET', base)).body.reacties;
    await asDeelnemerA('POST', thread, { tekst: 'Oorspronkelijk' });
    const id = (await read())[0].id;
    const edit = thread + '/' + id + '/bewerken';
    const patch = { tekst: 'Verbeterd' };
    assert.equal((await asBeheerderA('POST', edit, patch)).status, 403);
    assert.equal((await owner('POST', edit, patch)).status, 403);
    assert.equal((await asDeelnemerB('POST', edit, patch)).status, 404);
    const other =
      '/v1/' +
      doel +
      '/' +
      (doel === 'taken' ? ids.taakBeheerA : ids.paginaB) +
      '/reacties/' +
      id +
      '/bewerken';
    assert.equal((await owner('POST', other, patch)).status, 404);
    const age = (date: string) =>
      db.prepare('UPDATE reacties SET aangemaakt=? WHERE id=?').run(date, id);
    age('2026-12-03T08:45:00.001Z');
    assert.equal((await asDeelnemerA('POST', edit, patch)).status, 200);
    assert.ok((await read())[0].bewerkt);
    age('2026-12-03T08:45:00.000Z');
    assert.equal((await asDeelnemerA('POST', edit, { tekst: 'Te laat' })).status, 409);
    age('2026-12-03T08:46:00.000Z');
    assert.equal((await asDeelnemerA('POST', thread + '/' + id + '/intrekken')).status, 200);
    const withdrawn = (await read())[0];
    assert.equal(withdrawn.id, id);
    assert.ok(withdrawn.ingetrokken);
    assert.equal(withdrawn.tekst, '');
    assert.deepEqual(
      db
        .prepare('SELECT tekst FROM reactie_versies WHERE reactie_id=? ORDER BY id')
        .all(id)
        .map((v) => v.tekst),
      ['Oorspronkelijk', 'Verbeterd'],
    );
    assert.ok(!JSON.stringify((await asDeelnemerA('GET', base)).body).includes('Verbeterd'));
  });
