import assert from 'node:assert/strict';
import { test } from 'node:test';
import { twoProjects } from '../testing.ts';

test('a published request has one navigation row on the project page', async () => {
  const { app, asDeelnemerA, cookies } = await twoProjects();
  const get = (path: string) => app.request(path, { headers: { cookie: cookies.deelnemerA } });
  const titel = 'Hoe vind ik de organisatie van een gast?';
  const made = await asDeelnemerA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'verzoek',
    titel,
    verzoek: { type: 'vraag' },
  });
  assert.equal(made.status, 201);

  const project = await get('/p/a');
  assert.equal(project.status, 200);
  const html = await project.text();
  assert.equal(html.split(`href="/b/${made.body.id}"`).length, 2);
  assert.ok(html.includes(titel));
  const formulier = await get('/p/a/nieuw');
  assert.equal(formulier.status, 200);
  assert.doesNotMatch(await formulier.text(), /value="verzoek"/);
});

test('only managers see the status advice while the requester has an open linked task', async () => {
  const { app, asDeelnemerA, asBeheerderA, owner, people, cookies } = await twoProjects();
  const made = await asDeelnemerA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'verzoek',
    titel: 'Een nieuwe wens',
    verzoek: { type: 'nieuw', doel: 'Overzicht krijgen', nu: 'Via een losse lijst' },
  });
  assert.equal(made.status, 201);
  const id = made.body.id;
  const pagina = '/v1/paginas/' + id;
  const advies = async (cookie = cookies.beheerderA) => {
    const res = await app.request('/b/' + id, { headers: { cookie } });
    assert.equal(res.status, 200);
    return (await res.text()).includes('id="verzoek-statusadvies"');
  };
  const taak = async (voor: number, pagina?: string) => {
    const res = await owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Verduidelijking',
      toegewezen_aan: voor,
      pagina,
    });
    assert.equal(res.status, 201);
    return '/v1/taken/' + res.body.id;
  };
  const zetStatus = async (status: string, reden?: string) => {
    assert.equal((await owner('POST', pagina + '/verzoek-status', { status, reden })).status, 200);
  };
  assert.equal(await advies(), false);
  await taak(people.beheerderA.id, id);
  await taak(people.deelnemerA.id);
  assert.equal(await advies(), false);

  const verduidelijking = await taak(people.deelnemerA.id, id);
  assert.equal(await advies(), true);
  assert.equal(await advies(cookies.deelnemerA), false);
  assert.equal((await asBeheerderA('GET', pagina)).body.verzoek_status, 'ingediend');
  for (const status of ['vragen_open', 'live', 'niet_nu']) {
    await zetStatus(status, status === 'niet_nu' ? 'Later' : undefined);
    assert.equal(await advies(), false, status);
  }
  await zetStatus('in_behandeling', 'Proef');
  assert.equal(await advies(), true);
  assert.equal((await owner('POST', verduidelijking + '/afronden')).status, 200);
  assert.equal(await advies(), false);
  assert.equal(
    (await owner('POST', verduidelijking + '/heropenen', { tekst: 'Nog een vraag' })).status,
    200,
  );
  assert.equal(await advies(), true);
  // The owner need not be a member of this project.
  assert.equal(
    (await owner('PATCH', `/v1/personen/${people.deelnemerB.id}`, { eigenaar: true })).status,
    200,
  );
  assert.equal(await advies(cookies.deelnemerB), true);
  assert.equal((await asBeheerderA('GET', pagina)).body.verzoek_status, 'in_behandeling');
});
