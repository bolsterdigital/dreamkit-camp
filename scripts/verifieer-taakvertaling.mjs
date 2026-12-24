import assert from 'node:assert/strict';
import { PUBLIC_URL, twoProjects } from '../src/testing.ts';
import { ollamaVertaler, verwerkVertaling } from '../src/taal/vertaling.ts';

const t = await twoProjects();
t.db
  .prepare("UPDATE personen SET profieltaal='it', profieltaal_subject=subject WHERE id=?")
  .run(t.people.deelnemerA.id);
const vertaal = ollamaVertaler(
  process.env.SAMEN_OLLAMA_URL ?? 'http://127.0.0.1:11434',
  process.env.SAMEN_VERTAALMODEL ?? 'qwen2.5:7b',
);

async function leesproef(bron, titel, beschrijving, id) {
  const invoer = { titel, beschrijving };
  if (id) {
    const wijziging = await t.owner('PATCH', '/v1/taken/' + id, invoer);
    assert.equal(wijziging.status, 200);
  } else {
    const nieuw = await t.owner('POST', '/v1/taken', {
      ...invoer,
      project: 'a',
      toegewezen_aan: t.people.deelnemerA.id,
    });
    assert.equal(nieuw.status, 201);
    id = nieuw.body.id;
  }
  const lees = async () =>
    (await t.app.request('/t/' + id, { headers: { cookie: t.cookies.deelnemerA } })).text();
  const eerst = await lees();
  assert.ok(eerst.includes('Traduzione in preparazione'));
  assert.ok(eerst.includes(titel));
  assert.ok(!eerst.includes('Mostra originale'));
  await verwerkVertaling(t.db, vertaal, PUBLIC_URL);
  const resultaat = t.db
    .prepare('SELECT status,bron,titel,beschrijving FROM taakvertalingen WHERE taak=?')
    .get(id);
  console.log(titel, resultaat);
  assert.equal(resultaat.bron, bron);
  assert.equal(resultaat.status, bron === 'it' ? 'origineel' : 'klaar');
  const daarna = await lees();
  assert.equal(daarna.includes('Mostra originale'), bron !== 'it');
  assert.ok(daarna.includes(titel));
  return id;
}
const nederlands = await leesproef(
  'nl',
  'Controleer de bijlage',
  'Stuur vrijdag de twee opmerkingen.',
);
const engels = await leesproef('en', 'Review the draft', 'Send the three corrections on Monday.');
await leesproef('nl', 'Controleer de bijlage', 'Stuur dinsdag de twee opmerkingen.', nederlands);
await leesproef('en', 'Review the appendix', 'Send the three corrections on Monday.', engels);
await leesproef('it', 'Controlla la bozza', 'Invia le tre correzioni lunedì.');
await leesproef('en', 'Read the attachment', '');
await leesproef(
  'en',
  'Check the file',
  'Open [the report](https://example.org/report) and read section 3.',
);
