import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { opmaakVoorbeelden } from '../blocks/rich-document-examples.ts';
import { hiddenGewijzigd, webPages as pages } from '../testing.ts';
import { publishPage, bewaarVelden, hidden } from './pagina-proef.ts';
const NONE = 'fffffff';
const fence = (naam: string, inhoud: string) => '```' + naam + '\n' + inhoud + '\n```\n';
test('a deelnemer writes a notitie in the app: form, preview that saves nothing, save', async () => {
  const { deelnemerA, owner, people } = await pages();
  const project = await deelnemerA.get('/p/a');
  assert.ok(project.text.includes('href="/p/a/nieuw"'), project.text);

  const form = await deelnemerA.get('/p/a/nieuw');
  assert.equal(form.status, 200);
  assert.ok(form.text.includes('value="notitie"') && form.text.includes('value="idee"'));
  assert.ok(!form.text.includes('value="plan"') && !form.text.includes('value="briefing"'));
  assert.ok(!form.text.includes('name="status"'));
  assert.match(form.text, /name="prive" value="bewaren">Privé bewaren/);
  assert.match(form.text, /name="prive" value="delen">Delen met project/);

  const typed = {
    soort: 'idee',
    titel: 'Artikel over buurten',
    tekst: '## Kern\n\n*Buurten* eerst.',
  };
  const preview = await deelnemerA.post('/p/a/voorbeeld', typed);
  assert.equal(preview.status, 200);
  assert.ok(preview.text.includes('<h2>Kern</h2>') && preview.text.includes('<em>Buurten</em>'));
  assert.ok(preview.text.includes('Er is nog niets opgeslagen'));
  // What was typed is still in the form, with the kind still chosen.
  assert.ok(preview.text.includes('value="Artikel over buurten"'));
  assert.match(preview.text, /value="idee"\s+selected/);
  assert.deepEqual((await owner('GET', '/v1/paginas?soort=idee')).body, []);

  const saved = await publishPage(deelnemerA, '/p/a/nieuw', typed);
  assert.equal(saved.status, 303);
  const id = saved.headers.get('location')!.slice(3);
  const page = await deelnemerA.get(`/b/${id}`);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('<h2>Kern</h2>'));
  assert.ok(page.text.includes('door Deelnemer A'), page.text);
  assert.ok(page.text.includes(`href="/b/${id}/bewerken"`));
  const stored = (await owner('GET', `/v1/paginas/${id}`)).body;
  assert.equal(stored.status, 'gepubliceerd');
  assert.equal(stored.auteur, `persoon:${people.deelnemerA.id}`);
});

test('a participant can preview and publish the document example and reread it as a version', async () => {
  const { deelnemerA, deelnemerB, owner } = await pages();
  const tekst = await readFile(
    new URL('../../docs/reference/sam-35-proefnotitie.md', import.meta.url),
    'utf8',
  );
  const typed = {
    soort: 'notitie',
    titel: 'Welke onderwerpen krijgen de meeste spreektijd?',
    tekst,
  };
  const expected = [
    '<nav class="document-inhoud"',
    'href="#document-tekst-kop-2"',
    '<h2 id="document-tekst-kop-2" tabindex="-1">Meetmethode en maandcijfers</h2>',
    '<figure class="document-grafiek">',
    '26,5 minuten',
    '0 minuten',
    'Bron: fictief meetlog',
    '<aside class="document-kanttekening"',
    '<strong>spreektijd</strong>',
    '<details class="document-details">',
    '<div class="md-tabel" tabindex="0">',
    'class="uitlijning-right"',
    'scope="col"',
    'Aantal gecontroleerde uitzendingen',
  ];
  const preview = await deelnemerA.post('/p/a/voorbeeld', typed);
  assert.equal(preview.status, 200);
  assert.match(preview.text, /Er is nog niets opgeslagen/);
  assert.deepEqual((await owner('GET', '/v1/paginas?soort=notitie')).body, []);
  const saved = await publishPage(deelnemerA, '/p/a/nieuw', typed);
  assert.equal(saved.status, 303);
  const web = saved.headers.get('location')!;
  const published = await deelnemerA.get(web);
  assert.equal(published.status, 200);
  for (const fragment of expected) {
    assert.ok(preview.text.includes(fragment), fragment);
    assert.ok(published.text.includes(fragment), fragment);
  }
  const buiten = await deelnemerB.get(web);
  assert.equal(buiten.status, 404);
  assert.equal(buiten.text, (await deelnemerB.get('/b/' + NONE)).text);
  const api = '/v1/paginas/' + web.slice(3);
  assert.equal((await owner('PATCH', api, { tekst: 'Een tekstwijziging.' })).status, 200);
  const [version] = (await owner('GET', api + '/versies')).body;
  const previous = await deelnemerA.get(web + '/versies/' + version.id);
  assert.equal(previous.status, 200);
  for (const fragment of expected) assert.ok(previous.text.includes(fragment), fragment);
  assert.equal((await deelnemerB.get(web + '/versies/' + version.id)).status, 404);
});

test('a participant can write, preview, edit and reread rich document markup', async () => {
  const { deelnemerA, owner } = await pages();
  const typed = {
    soort: 'notitie',
    titel: 'Zaal kiezen',
    tekst: [opmaakVoorbeelden[2], opmaakVoorbeelden[0]].join('\n\n'),
  };
  const form = await deelnemerA.get('/p/a/nieuw');
  for (const example of opmaakVoorbeelden) assert.ok(form.text.includes(example));
  const preview = await deelnemerA.post('/p/a/voorbeeld', typed);
  assert.equal(preview.status, 200);
  assert.deepEqual((await owner('GET', '/v1/paginas?soort=notitie')).body, []);
  const saved = await publishPage(deelnemerA, '/p/a/nieuw', typed);
  assert.equal(saved.status, 303);
  const route = saved.headers.get('location')!;
  const published = await deelnemerA.get(route);
  assert.equal(published.status, 200);
  const api = '/v1/paginas/' + route.slice(3);
  const stored = (await owner('GET', api)).body;
  assert.equal(stored.tekst, typed.tekst);
  const edited = {
    ...typed,
    tekst: typed.tekst.replace('positive Vrij', 'negative Bezet'),
    gewijzigd: stored.gewijzigd,
  };
  const previewEdit = await deelnemerA.post(route + '/voorbeeld', edited);
  assert.equal(previewEdit.status, 200);
  assert.equal((await owner('GET', api)).body.tekst, typed.tekst);
  const invalidColumns = opmaakVoorbeelden[1].replace('titel: Peildatum', 'Peildatum');
  assert.equal(
    (await publishPage(deelnemerA, route + '/bewerken', { ...edited, tekst: invalidColumns }))
      .status,
    422,
  );
  assert.equal((await publishPage(deelnemerA, route + '/bewerken', edited)).status, 303);
  const current = await deelnemerA.get(route);
  const [version] = (await owner('GET', api + '/versies')).body;
  const previous = await deelnemerA.get(route + '/versies/' + version.id);
  assert.equal(previous.status, 200);
  for (const response of [preview, published, previewEdit, current, previous]) {
    assert.match(response.text, /class="document-kolommen-rij kolommen-3"/);
    assert.match(response.text, /class="document-status status-unknown"/);
  }
  for (const response of [preview, published, previous])
    assert.match(response.text, /class="document-status status-positive"/);
  for (const response of [previewEdit, current])
    assert.doesNotMatch(response.text, /class="document-status status-positive"/);
});

test('long documents get one contents list and keep explicit placement', async () => {
  const { deelnemerA } = await pages();
  const intro = 'Intro voor de koppen.\n\n';
  const koppen = '## Dubbel\n\n### Midden\n\n## Dubbel\n\n## Slot';
  const marker = fence('samen:inhoudsopgave', '');
  const varianten = [
    { source: intro + koppen, automatic: true },
    { source: intro + marker + koppen, automatic: false },
  ];
  for (const { source, automatic } of varianten) {
    const saved = await publishPage(deelnemerA, '/p/a/nieuw', {
      soort: 'notitie',
      titel: 'Proef',
      tekst: source,
    });
    assert.equal(saved.status, 303);
    const page = await deelnemerA.get(saved.headers.get('location')!);
    assert.equal(page.status, 200);
    assert.equal((page.text.match(/<nav class="document-inhoud"/g) ?? []).length, 1);
    assert.equal(page.text.includes('class="document-met-inhoud"'), automatic);
    assert.equal(
      page.text.indexOf('<nav class="document-inhoud"') <
        page.text.indexOf('Intro voor de koppen.'),
      automatic,
    );
    for (const id of ['document-tekst-kop-1', 'document-tekst-kop-3']) {
      assert.ok(page.text.includes(`href="#${id}">Dubbel</a>`));
      assert.ok(page.text.includes(`<h2 id="${id}" tabindex="-1">Dubbel</h2>`));
    }
  }
});

test('a long page keeps its loose tasks in the side column next to the contents', async () => {
  const { deelnemerA, owner, ids } = await pages();
  const koppen = '## Een\n\n## Twee\n\n## Drie\n\n## Vier\n';
  await owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Losse taak',
    pagina: ids.gepubliceerdA,
  });
  const ingebed = (
    await owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'In de tekst',
      pagina: ids.gepubliceerdA,
    })
  ).body.id;
  await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
    tekst: koppen + fence('samen:taak', ingebed),
  });
  const page = await deelnemerA.get(`/b/${ids.gepubliceerdA}`);
  assert.equal(page.status, 200);
  const zij = page.text.slice(
    page.text.indexOf('<div class="document-zijkolom">'),
    page.text.indexOf('<div class="document-tekst">'),
  );
  assert.ok(zij.includes('<nav class="document-inhoud"'));
  assert.ok(zij.includes('class="document-zijtaken"'));
  assert.ok(zij.includes('Losse taak'));
  assert.ok(!zij.includes('In de tekst'));

  // A short page has no side column, so its tasks stay only at the bottom.
  await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, { tekst: '## Een\n' });
  const kort = await deelnemerA.get(`/b/${ids.gepubliceerdA}`);
  assert.ok(!kort.text.includes('document-zijtaken'));
  assert.ok(kort.text.includes('Losse taak'));
});

test('preview explains an invalid chart and save refuses it', async () => {
  const { deelnemerA } = await pages();
  const typed = {
    soort: 'notitie',
    titel: 'Een ongeldige grafiek',
    tekst: fence(
      'samen:staven',
      'titel: Metingen\neenheid: minuten\nbijschrift: Bron: fictief\nwaarden: [["Wonen", -4]]',
    ),
  };
  const preview = await deelnemerA.post('/p/a/voorbeeld', typed);
  assert.equal(preview.status, 200);
  assert.match(preview.text, /Blok samen:staven niet herkend/);
  assert.doesNotMatch(preview.text, /class="document-grafiek"/);
  const saved = await publishPage(deelnemerA, '/p/a/nieuw', typed);
  assert.equal(saved.status, 422);
  assert.match(saved.text, /aria-invalid="true"/);
});

test('a refused new page comes back with the reason and what was typed', async () => {
  const { deelnemerA, owner } = await pages();
  // A crafted post for a kind that is not his.
  const res = await deelnemerA.post('/p/a/nieuw', {
    soort: 'plan',
    titel: 'Mijn plan',
    tekst: 'x',
  });
  assert.equal(res.status, 422);
  assert.ok(res.text.includes('soort'));
  assert.ok(res.text.includes('value="Mijn plan"'));
  // A block that does not exist: 422, the reason, the text kept, the field marked.
  const bad = await publishPage(deelnemerA, '/p/a/nieuw', {
    soort: 'notitie',
    titel: 'Met blok',
    tekst: '```samen:taak\nfffffff\n```',
  });
  assert.equal(bad.status, 422);
  assert.ok(
    bad.text.includes(
      'tekst: samen:taak: Een taakblok verwijst naar een taak die je niet kunt zien. Haal het blok weg of vraag de beheerder.',
    ),
  );
  assert.ok(bad.text.includes('samen:taak\nfffffff'));
  assert.match(bad.text, /id="pagina-tekst"[^>]*aria-invalid="true"/);
  assert.deepEqual((await owner('GET', '/v1/paginas?soort=notitie')).body, []);
});

test('a beheerder may write every kind, and chooses concept or published', async () => {
  const { beheerderA, owner } = await pages();
  const form = await beheerderA.get('/p/a/nieuw');
  for (const soort of ['briefing', 'notitie', 'plan', 'idee'])
    assert.ok(form.text.includes(`value="${soort}"`), soort);
  assert.match(form.text, /value="concept"\s*>\s*Delen met beheerders/);
  assert.ok(form.text.includes('name="klaar_als"'));
  const saved = await publishPage(beheerderA, '/p/a/nieuw', {
    soort: 'plan',
    titel: 'Het plan',
    tekst: 'Stap een.',
    klaar_als: 'Iedereen weet het.',
    status: 'gepubliceerd',
  });
  assert.equal(saved.status, 303);
  const plan = (await owner('GET', `/v1/paginas/${saved.headers.get('location')!.slice(3)}`)).body;
  assert.equal(plan.soort, 'plan');
  assert.equal(plan.status, 'gepubliceerd');
  assert.equal(plan.klaar_als, 'Iedereen weet het.');
});

test('editing: the form holds the text and its version; a save goes through and keeps the old', async () => {
  const { deelnemerA, db } = await pages();
  const id = (
    await publishPage(deelnemerA, '/p/a/nieuw', { soort: 'notitie', titel: 'N', tekst: 'een' })
  ).headers
    .get('location')!
    .slice(3);
  const form = await deelnemerA.get(`/b/${id}/bewerken`);
  assert.equal(form.status, 200);
  assert.ok(form.text.includes('>\neen</textarea'), form.text);
  const werk = hidden(form.text, 'werk');
  assert.ok(werk);
  assert.ok(form.text.includes(`action="/b/${id}/bewerken?werk=${werk}&amp;werkbewijs=`));
  assert.ok(form.text.includes(`formaction="/b/${id}/voorbeeld?werk=${werk}&amp;werkbewijs=`));
  assert.ok(form.text.includes(`href="/b/${id}">Annuleren</a>`));
  // A notitie without "klaar als" does not ask for one.
  assert.ok(!form.text.includes('name="klaar_als"'));

  const preview = await deelnemerA.post(`/b/${id}/voorbeeld`, {
    titel: 'N',
    tekst: '**twee**',
    gewijzigd: hiddenGewijzigd(form.text),
  });
  assert.ok(preview.text.includes('<strong>twee</strong>'));
  assert.equal(hiddenGewijzigd(preview.text), hiddenGewijzigd(form.text));
  assert.ok((await deelnemerA.get(`/b/${id}`)).text.includes('een'));

  for (const tekst of ['twee', 'drie']) {
    const current = await deelnemerA.get(`/b/${id}/bewerken`);
    const res = await publishPage(deelnemerA, `/b/${id}/bewerken`, {
      titel: 'N',
      tekst,
      gewijzigd: hiddenGewijzigd(current.text),
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), `/b/${id}`);
  }
  assert.ok((await deelnemerA.get(`/b/${id}`)).text.includes('<p>drie</p>'));
  const versies = db
    .prepare('SELECT tekst FROM pagina_versies WHERE pagina_id = ? ORDER BY id')
    .all(id)
    .map((r: any) => r.tekst);
  assert.deepEqual(versies, ['een', 'twee']);
});

test('a participant can preview and restore their own idea, with the current text kept', async () => {
  const { deelnemerA, asBeheerderA, asDeelnemerA, owner } = await pages();
  const { id } = (
    await asDeelnemerA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'idee',
      titel: 'Eerste titel',
      tekst: '**Eerste tekst**',
    })
  ).body;
  const api = `/v1/paginas/${id}`;
  const web = `/b/${id}`;
  assert.match((await deelnemerA.get(web)).text, /Eerdere versies/);
  assert.match((await deelnemerA.get(web + '/versies')).text, /Er zijn nog geen eerdere versies/);
  await asBeheerderA('PATCH', api, { klaar_als: 'Eerste criterium' });
  await asDeelnemerA('PATCH', api, { titel: 'Tweede titel', tekst: 'Tweede tekst', klaar_als: '' });
  const [v] = (await owner('GET', api + '/versies')).body;
  const pad = web + '/versies/' + v.id;
  const lijst = await deelnemerA.get(web + '/versies');
  assert.equal(lijst.status, 200);
  assert.match(lijst.text, /Eerste titel/);
  assert.ok(!lijst.text.includes('Eerste tekst'));
  const detail = await deelnemerA.get(pad);
  assert.equal(detail.status, 200);
  assert.match(detail.text, /<strong>Eerste tekst<\/strong>/);
  assert.match(detail.text, /Eerste criterium/);
  const form = { gewijzigd: hiddenGewijzigd(detail.text), tekst: 'Genegeerde formulierwaarde' };
  assert.equal((await deelnemerA.post(pad, form, 'https://ander.example')).status, 403);
  assert.equal((await deelnemerA.post(pad, {})).status, 422);
  await asBeheerderA('PATCH', api, { status: 'afgerond' });
  assert.equal((await deelnemerA.post(pad, form)).status, 409);
  assert.equal((await asDeelnemerA('GET', api)).body.tekst, 'Tweede tekst');
  const updated = await deelnemerA.get(pad);
  const restored = await deelnemerA.post(pad, {
    ...form,
    gewijzigd: hiddenGewijzigd(updated.text),
  });
  assert.equal(restored.status, 303);
  assert.equal(restored.headers.get('location'), web);
  const current = (await asDeelnemerA('GET', api)).body;
  assert.equal(current.titel, 'Eerste titel');
  assert.equal(current.tekst, '**Eerste tekst**');
  assert.equal(current.klaar_als, 'Eerste criterium');
  assert.equal(current.soort, 'idee');
  assert.equal(current.status, 'afgerond');
  const [previous] = (await owner('GET', api + '/versies')).body;
  assert.equal((await owner('GET', api + '/versies/' + previous.id)).body.tekst, 'Tweede tekst');
});

test('version titles and texts stay hidden from participants who cannot edit the page', async () => {
  const { deelnemerA, beheerderA, owner, asDeelnemerA, asAgentA, ids } = await pages();
  const andermansIdee = (
    await owner('POST', '/v1/paginas', {
      project: 'a',
      soort: 'idee',
      titel: 'Idee van iemand anders',
      status: 'gepubliceerd',
    })
  ).body.id as string;
  for (const [id, soort] of [
    [ids.gepubliceerdA, 'briefing'],
    [ids.conceptA, 'idee'],
    [andermansIdee, 'idee'],
  ] as const) {
    const api = `/v1/paginas/${id}`;
    const web = `/b/${id}`;
    await owner('PATCH', api, { soort, titel: 'Oude titel', tekst: 'Oude tekst' });
    await owner('PATCH', api, { titel: 'Nieuwe titel', tekst: 'Nieuwe tekst' });
    const [v] = (await owner('GET', api + '/versies')).body;
    for (const suffix of ['/versies', '/versies/' + v.id]) {
      const antwoord = await asDeelnemerA('GET', api + suffix);
      assert.equal(antwoord.status, 404);
      assert.equal(antwoord.body.error, `onbekende pagina ${id}`);
      assert.equal((await asAgentA('GET', api + suffix)).status, 404);
      const verborgen = await deelnemerA.get(web + suffix);
      assert.equal(verborgen.status, 404);
      assert.ok(!verborgen.text.includes('Oude titel') && !verborgen.text.includes('Oude tekst'));
    }
    const pad = web + '/versies/' + v.id;
    const detail = await beheerderA.get(pad);
    assert.equal(detail.status, 200);
    assert.match(detail.text, /Oude tekst/);
    assert.equal(
      (await deelnemerA.post(pad, { gewijzigd: hiddenGewijzigd(detail.text) })).status,
      404,
    );
    assert.ok(!(await deelnemerA.get(web)).text.includes('Eerdere versies'));
  }
});

test('a second save on a version changed meanwhile: 409, own text kept, the other beside it', async () => {
  const { deelnemerA, beheerderA, owner } = await pages();
  const id = (
    await publishPage(deelnemerA, '/p/a/nieuw', { soort: 'idee', titel: 'I', tekst: 'begin' })
  ).headers
    .get('location')!
    .slice(3);
  const mine = await deelnemerA.get(`/b/${id}/bewerken`);
  const theirs = await beheerderA.get(`/b/${id}/bewerken`);
  assert.equal(
    (
      await publishPage(beheerderA, `/b/${id}/bewerken`, {
        titel: 'I',
        tekst: 'werk van de beheerder',
        gewijzigd: hiddenGewijzigd(theirs.text),
      })
    ).status,
    303,
  );
  const late = await deelnemerA.post(`/b/${id}/bewerken`, {
    ...bewaarVelden(mine.text),
    titel: 'I',
    tekst: 'werk van de deelnemer',
    gewijzigd: hiddenGewijzigd(mine.text),
  });
  assert.equal(late.status, 409);
  assert.ok(late.text.includes('Er is een andere versie'));
  assert.ok(late.text.includes('>\nwerk van de deelnemer</textarea'), 'own text in the form');
  assert.ok(late.text.includes('<pre>werk van de beheerder</pre>'), 'the version that is there');
  assert.equal((await owner('GET', `/v1/paginas/${id}`)).body.tekst, 'werk van de beheerder');
  // The hidden basis still names the original. Ordinary repeat save cannot publish.
  assert.equal(hiddenGewijzigd(late.text), hiddenGewijzigd(mine.text));
  const again = await deelnemerA.post(`/b/${id}/bewerken`, {
    ...bewaarVelden(late.text),
    titel: 'I',
    tekst: 'werk van de deelnemer',
  });
  assert.equal(again.status, 409);
  const shared = (await owner('GET', `/v1/paginas/${id}`)).body;
  assert.equal(shared.tekst, 'werk van de beheerder');
  const current = await deelnemerA.get(`/b/${id}/bewerken`);
  assert.equal(
    (
      await deelnemerA.post(`/b/${id}/bewerken`, {
        ...bewaarVelden(current.text),
        titel: 'I',
        tekst: 'werk van de deelnemer',
        herstel: JSON.stringify({
          id: hidden(current.text, 'werk'),
          revisie: Number(hidden(current.text, 'revisie')),
          basis: shared.gewijzigd,
        }),
      })
    ).status,
    303,
  );
  assert.equal(
    (
      await publishPage(deelnemerA, `/b/${id}/bewerken`, {
        titel: 'I',
        tekst: 'werk van de deelnemer',
      })
    ).status,
    303,
  );
  assert.equal((await owner('GET', `/v1/paginas/${id}`)).body.tekst, 'werk van de deelnemer');
});

test('no Bewerken for what is not his; the edit page is 403, and of another project 404', async () => {
  const { deelnemerA, deelnemerB, beheerderA, owner, ids } = await pages();
  const page = await deelnemerA.get(`/b/${ids.gepubliceerdA}`);
  assert.ok(!page.text.includes('/bewerken'));
  const edit = await deelnemerA.get(`/b/${ids.gepubliceerdA}/bewerken`);
  assert.equal(edit.status, 403);
  assert.ok(edit.text.includes('Dat mag alleen een beheerder van dit project.'));
  const post = await deelnemerA.post(`/b/${ids.gepubliceerdA}/bewerken`, {
    titel: 'gekaapt',
    tekst: '',
  });
  assert.equal(post.status, 403);
  assert.equal(
    (await owner('GET', `/v1/paginas/${ids.gepubliceerdA}`)).body.titel,
    'Gepubliceerd in A',
  );
  // A beheerder gets Bewerken on the same page.
  assert.ok((await beheerderA.get(`/b/${ids.gepubliceerdA}`)).text.includes('/bewerken'));
  // Of another project, under a concept, unknown: the same 404 as everywhere.
  const unknown = await deelnemerB.get('/b/fffffff/bewerken');
  assert.equal(unknown.status, 404);
  for (const path of [`/b/${ids.gepubliceerdA}/bewerken`, '/p/a/nieuw'])
    assert.equal((await deelnemerB.get(path)).text, unknown.text, path);
  assert.equal(
    (await deelnemerA.get(`/b/${ids.conceptA}/bewerken`)).text,
    (await deelnemerA.get('/b/fffffff/bewerken')).text,
  );
  assert.equal((await deelnemerB.post('/p/a/nieuw', { soort: 'idee', titel: 'x' })).status, 404);
});

test('a page form posted without the right Origin changes nothing: 403', async () => {
  const { deelnemerA, owner } = await pages();
  const id = (
    await publishPage(deelnemerA, '/p/a/nieuw', { soort: 'idee', titel: 'Eigen', tekst: '' })
  ).headers
    .get('location')!
    .slice(3);
  for (const origin of [null, 'https://elders.example']) {
    for (const path of [
      '/p/a/nieuw',
      '/p/a/voorbeeld',
      `/b/${id}/bewerken`,
      `/b/${id}/voorbeeld`,
    ]) {
      const res = await deelnemerA.post(
        path,
        { soort: 'idee', titel: 'gekaapt', tekst: '' },
        origin,
      );
      assert.equal(res.status, 403, `${origin} ${path}`);
      assert.ok(res.text.includes('Een wijziging kan alleen vanaf Camp zelf'));
    }
  }
  assert.equal((await owner('GET', `/v1/paginas/${id}`)).body.titel, 'Eigen');
  assert.equal((await owner('GET', '/v1/paginas?soort=idee')).body.length, 1);
});

test('the author is a name on the page, never a mail address', async () => {
  const { deelnemerA, beheerderA } = await pages();
  const id = (
    await publishPage(deelnemerA, '/p/a/nieuw', { soort: 'idee', titel: 'Van A', tekst: '' })
  ).headers
    .get('location')!
    .slice(3);
  const seen = await beheerderA.get(`/b/${id}`);
  assert.ok(seen.text.includes('door Deelnemer A'));
  assert.ok(!seen.text.includes('deel-a@example.org'));
  assert.ok(!seen.text.includes('persoon:'));
});

test('saving unchanged from the browser, which posts \r\n: no new version, `gewijzigd` stays (SAM-15)', async () => {
  const { beheerderA, owner, db } = await pages();
  // Written with \n, as the CLI does.
  const tekst = 'regel een\nregel twee\n\nalinea';
  const id = (
    await owner('POST', '/v1/paginas', {
      project: 'a',
      soort: 'plan',
      titel: 'Uit de CLI',
      tekst,
      klaar_als: 'een\ntwee',
      status: 'gepubliceerd',
    })
  ).body.id;
  const voor = (await owner('GET', `/v1/paginas/${id}`)).body.gewijzigd;
  const form = await beheerderA.get(`/b/${id}/bewerken`);
  // A browser sends the text area back with \r\n.
  const res = await beheerderA.post(`/b/${id}/bewerken`, {
    titel: 'Uit de CLI',
    tekst: tekst.replace(/\n/g, '\r\n'),
    klaar_als: 'een\r\ntwee',
    gewijzigd: hiddenGewijzigd(form.text),
  });
  assert.equal(res.status, 303);
  const na = (await owner('GET', `/v1/paginas/${id}`)).body;
  assert.equal(na.gewijzigd, voor);
  assert.equal(na.tekst, tekst);
  assert.deepEqual(db.prepare('SELECT id FROM pagina_versies WHERE pagina_id = ?').all(id), []);
  assert.deepEqual(
    db.prepare('SELECT id FROM paginas WHERE instr(tekst || klaar_als, char(13)) > 0').all(),
    [],
  );
});

test('every text area carries maxlength 100000, the limit the API holds (SAM-16)', async () => {
  const { beheerderA, deelnemerA, ids } = await pages();
  const form = await beheerderA.get(`/b/${ids.gepubliceerdA}/bewerken`);
  for (const name of ['tekst', 'klaar_als'])
    assert.match(form.text, new RegExp(`name="${name}"[^>]*maxlength="100000"`), name);
  const nieuw = await beheerderA.get('/p/a/nieuw');
  assert.match(nieuw.text, /name="tekst"[^>]*maxlength="100000"/);
  const taak = await deelnemerA.get(`/t/${ids.taakA}`);
  for (const id of ['reactie-tekst', 'klaar-tekst'])
    assert.match(taak.text, new RegExp(`id="${id}"[^>]*maxlength="100000"`), id);
});

// SAM-17: the beheerder's actions on the task page, and the project's open tasks per person.
