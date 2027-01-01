// Where Camp shows which date (SAM-161): a list says how long ago, the comment itself and the
// inbox say day and time, and the page keeps the full date. The forms are in taal/datums.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webPages } from '../testing.ts';

const flat = (page: string) => page.replace(/\s+>/g, '>').replace(/>\s+/g, '>');
/** What each <time> on the page shows, without the text for a screen reader. */
const shown = (page: string) =>
  [
    ...flat(page).matchAll(
      /<time datetime="[^"]*" title="([^"]+)"><span aria-hidden="true">([^<]+)<\/span><span class="sr-only">([^<]+)<\/span><\/time>/g,
    ),
  ].map(([, title, short, full]) => {
    assert.equal(title, full, 'mouse and screen reader get the same full date');
    assert.match(full!, /^3 (december|December) 2026 (om|at) \d\d:\d\d$/);
    return short;
  });

test('lists say how long ago, the comment and the inbox say day and time', async () => {
  const t = await webPages();
  const pagina = `/v1/paginas/${t.ids.gepubliceerdA}`;
  assert.equal((await t.owner('PATCH', pagina, { tekst: 'Lees de eerste versie.' })).status, 200);
  const versie = (await t.asBeheerderA('GET', pagina)).body.gewijzigd;
  const passage = { citaat: 'de eerste versie', versie, tekst: 'Kun je dit toelichten?' };
  assert.equal((await t.asBeheerderA('POST', pagina + '/passages', passage)).status, 201);
  assert.equal(
    (await t.asBeheerderA('POST', pagina + '/reacties', { tekst: 'Een reactie' })).status,
    201,
  );
  assert.equal(
    (
      await t.asBeheerderA('POST', '/v1/paginas', {
        project: 'a',
        soort: 'verzoek',
        titel: 'Kan de lijst ook op naam?',
        status: 'gepubliceerd',
        verzoek: { type: 'vraag' },
      })
    ).status,
    201,
  );
  await t.asBeheerderA('POST', `/v1/taken/${t.ids.taakA}/reacties`, { tekst: 'Kun je kijken?' });

  const lists = ['/', '/p/a', '/p/a/verzoeken'];
  const page = `/b/${t.ids.gepubliceerdA}`;
  const read = async (path: string) => {
    const res = await t.deelnemerA.get(path);
    assert.equal(res.status, 200, path);
    return res.text;
  };
  const taal = (code: string) =>
    t.db
      .prepare('UPDATE personen SET profieltaal = ?, profieltaal_subject = subject WHERE id = ?')
      .run(code, t.people.deelnemerA.id);

  for (const [code, now, ago, dayAndTime] of [
    ['nl', '2026-12-03T09:00:20Z', 'zojuist', 'vandaag 10:00'],
    ['nl', '2026-12-03T11:00:30Z', '2 uur geleden', 'vandaag 10:00'],
    ['nl', '2026-12-04T09:00:00Z', 'gisteren', 'gisteren 10:00'],
    ['nl', '2026-12-10T09:00:00Z', '3 dec', '3 dec, 10:00'],
    ['en', '2026-12-06T09:00:00Z', '3 days ago', '3 Dec, 10:00'],
  ] as const) {
    taal(code);
    t.at(now);
    for (const path of lists) {
      const times = shown(await read(path));
      assert.ok(times.length > 0, `${path} shows a time`);
      assert.deepEqual([...new Set(times)], [ago], `${path} at ${now}`);
    }
    // The page: its passage in the list, the comment in the conversation, the full date on top.
    const text = await read(page);
    const times = shown(text);
    assert.ok(times.includes(ago), `passage list at ${now}: ${times}`);
    assert.ok(times.includes(dayAndTime), `comment at ${now}: ${times}`);
    assert.match(flat(text), /<time datetime="[^"]+">3 [Dd]ecember 2026 (om|at) 10:00<\/time>/);
    assert.deepEqual([...new Set(shown(await read('/meldingen')))], [dayAndTime]);
  }
});
