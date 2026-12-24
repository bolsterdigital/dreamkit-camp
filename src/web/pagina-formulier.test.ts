import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { bewaarVelden, publishPage } from './pagina-proef.ts';
import { hiddenGewijzigd, webPages } from '../testing.ts';

test('a project manager can publish an existing draft from the editor', async () => {
  const { beheerderA, deelnemerA, deelnemerB, owner, ids, at, now } = await webPages();
  const path = `/b/${ids.conceptA}`;
  const edit = path + '/bewerken';
  const form = await beheerderA.get(edit);
  assert.match(form.text, /value="publiceren"\s*>\s*Publiceren in project/);
  assert.equal((await deelnemerA.get(path)).status, 404);
  assert.equal((await deelnemerA.get(edit)).status, 404);

  const revised = {
    ...bewaarVelden(form.text),
    titel: 'Uitleg voor het project',
    tekst: 'Eerste tekst',
    gewijzigd: hiddenGewijzigd(form.text),
  };
  const publish = { ...revised, tekst: 'De tekst voor deelnemers', status: 'gepubliceerd' };
  const preview = await beheerderA.post(path + '/voorbeeld', publish);
  assert.equal(preview.status, 200);
  assert.match(preview.text, /De tekst voor deelnemers/);
  assert.equal((await owner('GET', `/v1/paginas/${ids.conceptA}`)).body.status, 'concept');
  assert.equal((await deelnemerA.post(edit, publish)).status, 404);

  at(new Date(+now() + 60_000).toISOString());
  assert.equal((await beheerderA.post(edit, revised)).status, 303);
  assert.equal((await deelnemerA.get(path)).status, 404);
  const conflict = await beheerderA.post(edit, publish);
  assert.equal(conflict.status, 409);
  assert.match(conflict.text, /De tekst voor deelnemers/);
  assert.equal((await deelnemerA.get(path)).status, 404);

  const actuele = await beheerderA.get(edit);
  const published = await publishPage(beheerderA, edit, {
    titel: publish.titel,
    tekst: publish.tekst,
    ...bewaarVelden(actuele.text),
  });
  assert.equal(published.status, 303);
  assert.equal(published.headers.get('location'), path);
  const stored = await owner('GET', `/v1/paginas/${ids.conceptA}`);
  assert.equal(stored.body.status, 'gepubliceerd');
  assert.equal(stored.body.tekst, publish.tekst);
  assert.match((await deelnemerA.get(path)).text, /De tekst voor deelnemers/);
  assert.equal((await deelnemerB.get(path)).status, 404);
  assert.doesNotMatch((await beheerderA.get(edit)).text, /Publiceren in project/);
});

test('only page forms request the editor script with its own integrity hash', async () => {
  const { beheerderA, ids } = await webPages();
  const script = await beheerderA.get('/inbox.js?editor=1');
  const header = await beheerderA.get('/inbox.js');
  assert.equal(script.status, 200);
  assert.equal(header.status, 200);
  assert.match(script.text, /data-pagina-editor/);
  assert.doesNotMatch(header.text, /data-pagina-editor/);
  const integrity = 'sha256-' + createHash('sha256').update(script.text).digest('base64');
  const edit = `/b/${ids.conceptA}/bewerken`;
  const form = await beheerderA.get(edit);
  const typed = { titel: 'Proef', tekst: 'Tekst', gewijzigd: hiddenGewijzigd(form.text) };
  for (const result of [
    form,
    await beheerderA.get('/p/a/nieuw'),
    await beheerderA.post('/p/a/voorbeeld', { ...typed, soort: 'notitie' }),
    await beheerderA.post(`/b/${ids.conceptA}/voorbeeld`, typed),
  ]) {
    assert.equal(result.status, 200);
    assert.ok(result.text.includes(`src="/inbox.js?editor=1" integrity="${integrity}"`));
    assert.ok(result.headers.get('content-security-policy')?.includes(`script-src '${integrity}'`));
  }
  assert.match((await beheerderA.get('/p/a')).text, /src="\/inbox.js"/);
});
