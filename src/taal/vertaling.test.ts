import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get, run } from '../opslag/db.ts';
import { PUBLIC_URL, twoProjects } from '../testing.ts';
import { markdownVorm } from '../blocks/markdown.ts';
import { verwerkVertaling as verwerk } from './vertaling.ts';

const verwerkVertaling = (
  db: Parameters<typeof verwerk>[0],
  vertaal: Parameters<typeof verwerk>[1],
  klok?: () => number,
) => verwerk(db, vertaal, PUBLIC_URL, klok);

async function proef() {
  const t = await twoProjects();
  const id = t.ids.taakA;
  const persoon = t.people.deelnemerA.id;
  run(
    t.db,
    "UPDATE personen SET profieltaal='it', profieltaal_subject=subject WHERE id=?",
    persoon,
  );
  run(
    t.db,
    "UPDATE taken SET titel='Review the draft', beschrijving='Send three corrections.' WHERE id=?",
    id,
  );
  const lees = async (taak = id, cookie = t.cookies.deelnemerA) =>
    (await t.app.request('/t/' + taak, { headers: { cookie } })).text();
  return { ...t, id, persoon, lees };
}
const it = { bron: 'en', titel: 'Rivedi la bozza', beschrijving: 'Invia tre correzioni.' } as const;

test('two readers queue once; the last reply for an old revision cannot replace the new one', async () => {
  const t = await proef();
  const [a, b] = await Promise.all([t.lees(), t.lees()]);
  // Each answer has its own script nonce (the mention editor, SAM-58); the rest is the same.
  const zonderNonce = (html: string) => html.replace(/nonce="[^"]+"/g, 'nonce=""');
  assert.equal(zonderNonce(a), zonderNonce(b));
  assert.match(a, /Traduzione in preparazione/);
  assert.equal(get(t.db, 'SELECT count(*) n FROM taakvertalingen')?.n, 1);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const slow = verwerkVertaling(t.db, async () => {
    await gate;
    return it;
  });
  assert.equal(await verwerkVertaling(t.db, async () => it), false);
  run(t.db, "UPDATE taken SET titel='Review the appendix' WHERE id=?", t.id);
  const before = await t.lees();
  assert.match(before, /Review the appendix/);
  assert.doesNotMatch(before, /Rivedi la bozza/);
  await verwerkVertaling(t.db, async () => ({ ...it, titel: 'Rivedi l’appendice' }));
  finish();
  await slow;
  const after = await t.lees();
  assert.match(after, /lang="it">Rivedi l’appendice/);
  assert.match(after, /lang="en">\s*<h2>Review the appendix/);
  assert.doesNotMatch(after, /Rivedi la bozza/);
  run(t.db, "UPDATE taken SET deadline='2027-01-08' WHERE id=?", t.id);
  assert.match(await t.lees(), /Mostra originale/);
  assert.equal(await verwerkVertaling(t.db, async () => it), false);
  const edit = await t.app.request('/t/' + t.id + '/bewerken', {
    headers: { cookie: t.cookies.beheerderA },
  });
  assert.match(await edit.text(), /value="Review the appendix"/);
  assert.equal(
    (await t.asDeelnemerA('GET', '/v1/taken/' + t.id)).body.titel,
    'Review the appendix',
  );
  assert.equal(
    await t.lees(t.id, t.cookies.deelnemerB),
    await t.lees('fffffff', t.cookies.deelnemerB),
  );
  run(t.db, "UPDATE personen SET profieltaal='de' WHERE id=?", t.persoon);
  assert.match(await t.lees(), /Übersetzung in Vorbereitung/);
});

test('failed work backs off, recovers and leaves uncertain source readable', async () => {
  const t = await proef();
  await t.lees();
  let time = Date.parse('2026-12-03T09:00:00Z');
  const clock = () => time;
  await verwerkVertaling(
    t.db,
    async () => {
      throw new TypeError('offline');
    },
    clock,
  );
  assert.match(await t.lees(), /Traduzione non disponibile/);
  assert.equal(await verwerkVertaling(t.db, async () => it, clock), false);
  time += 60000;
  await verwerkVertaling(t.db, async () => ({ ...it, beschrijving: '' }), clock);
  assert.match(await t.lees(), /Traduzione non disponibile/);
  time += 300000;
  await verwerkVertaling(t.db, async () => it, clock);
  assert.match(await t.lees(), /Mostra originale/);
  run(t.db, "UPDATE taken SET titel='XYZ' WHERE id=?", t.id);
  await t.lees();
  await verwerkVertaling(t.db, async () => ({ ...it, bron: 'unknown' }), clock);
  assert.match(await t.lees(), /Traduzione non disponibile/);
  assert.equal(await verwerkVertaling(t.db, async () => it, clock), false);
});

test('Markdown verification preserves links, code, numbers and block boundaries', () => {
  const source = '## Check\n\n- Open [file](https://example.org/a)\n- Read `source` 3 times';
  const translation = source.replace('Check', 'Controleer').replace('file', 'bestand');
  assert.equal(markdownVorm(source), markdownVorm(translation));
  for (const changed of [
    translation.replace('/a)', '/b)'),
    translation.replace('source', 'bron'),
    translation.replace('3', '4'),
    translation.replace('##', '###'),
    translation.replace('\n- Read', ' Read'),
  ])
    assert.notEqual(markdownVorm(source), markdownVorm(changed));
});

test('after a restart an expired claim is reclaimed and three failures wait for renewed demand', async () => {
  const t = await proef();
  await t.lees();
  const start = Date.parse('2026-12-03T09:00:00Z');
  run(t.db, "UPDATE taakvertalingen SET status='bezig', claim='onderbroken', vanaf=?", start);
  let now = start - 1;
  const offline = async () => {
    throw new TypeError('offline');
  };
  const retry = () => verwerkVertaling(t.db, offline, () => now);
  assert.equal(await retry(), false);
  for (const delay of [1, 60000, 300000]) {
    now += delay;
    assert.equal(await retry(), true);
  }
  now += 86400000;
  assert.equal(await retry(), false);
  t.db.prepare('UPDATE taakvertalingen SET vanaf=0').run();
  await t.lees();
  assert.equal(
    await verwerkVertaling(
      t.db,
      async () => it,
      () => now,
    ),
    true,
  );
  assert.match(await t.lees(), /Mostra originale/);
});
