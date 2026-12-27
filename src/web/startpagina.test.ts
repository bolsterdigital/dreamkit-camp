// SAM-141 on the pages: "Dit ligt bij jou", "Beantwoord" and "Wacht op jou" on the start page,
// and the question, the answer and the tick on the task page. Every form posts without a script.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webPages } from '../testing.ts';

async function world() {
  const camp = await webPages();
  const tick = () => camp.at(new Date(camp.now().getTime() + 60_000).toISOString());
  const taak = async (body: object, headers = {}) => {
    tick();
    const r = await camp.owner(
      'POST',
      '/v1/taken',
      { project: 'a', toegewezen_aan: camp.people.deelnemerA.id, ...body },
      headers,
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  };
  return { ...camp, tick, taak };
}

/** One section of a page by its id, up to the end of that section. */
const deel = (page: string, id: string) =>
  page.match(new RegExp(`<section[^>]*id="${id}"[\\s\\S]*?</section>`))?.[0] ?? '';
const titels = (stuk: string) =>
  [...stuk.matchAll(/class="overzichtstitel">([^<]*)</g)].map((m) => m[1]!.trim());

test('the start page begins with what is with this person, the most urgent first', async () => {
  const t = await world();
  await t.taak({ titel: 'Later', vraag: 'Kun je dit nalezen?', deadline: '2026-12-20' });
  await t.taak({ titel: 'Eerst', deadline: '2026-12-08' });
  const page = (await t.deelnemerA.get('/')).text;
  assert.match(page, /<h2 id="bij-jou-kop">Dit ligt bij jou<\/h2>/);
  assert.deepEqual(titels(deel(page, 'bij-jou')), [
    'Eerst',
    'Kun je dit nalezen?',
    'Taak voor deelnemer A',
  ]);
  assert.ok(page.indexOf('id="bij-jou"') < page.indexOf('id="recente-activiteit"'));
  assert.equal(deel(page, 'beantwoord'), '');
});

test('an answer moves the task to Beantwoord, a question brings it back', async () => {
  const t = await world();
  const id = t.ids.taakA;
  t.tick();
  const res = await t.deelnemerA.post(`/t/${id}/reacties`, {
    tekst: 'Zie de map.',
    bovenaan: '1',
    beurtkeuze: '1',
  });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), `/t/${id}#beurt`);
  let page = (await t.deelnemerA.get('/')).text;
  assert.match(deel(page, 'bij-jou'), /Er ligt nu niets bij je\./);
  assert.match(deel(page, 'beantwoord'), /<h2>Beantwoord, ligt nu bij Jaap<\/h2>/);
  assert.match(
    deel(page, 'beantwoord'),
    /Je antwoordde op <time[^>]*>donderdag 3 december<\/time>/,
  );
  assert.deepEqual(titels(deel(page, 'beantwoord')), ['Taak voor deelnemer A']);

  t.tick();
  await t.owner('POST', `/v1/taken/${id}/reacties`, { tekst: 'Mag het korter?' });
  page = (await t.deelnemerA.get('/')).text;
  assert.deepEqual(titels(deel(page, 'bij-jou')), ['Taak voor deelnemer A']);
  assert.equal(deel(page, 'beantwoord'), '');
});

test('a question to the eigenaar is back with who asked it once an agent answers', async () => {
  const t = await world();
  await t.owner('PATCH', `/v1/personen/${t.people.beheerderA.id}`, { eigenaar: true });
  t.tick();
  const vraag = await t.asDeelnemerA('POST', '/v1/projecten/a/vraag', { titel: 'Mag dit weg?' });
  assert.equal(vraag.status, 201);
  const zeg = async (tekst: string, beurt: string) => {
    t.tick();
    const pad = `/v1/taken/${vraag.body.id}/reacties`;
    const r = await t.owner('POST', pad, { tekst, beurt }, { 'x-samen-agent': 'claude' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  };
  const bij = async (wie: typeof t.deelnemerA, id = 'bij-jou') =>
    titels(deel((await wie.get('/')).text, id)).includes('Mag dit weg?');

  await zeg('Ik zoek het uit.', 'meldt');
  assert.equal(await bij(t.deelnemerA), false);
  assert.equal(await bij(t.beheerderA), true);
  await zeg('Ja. Welke map bedoel je?', 'vraagt');
  assert.equal(await bij(t.deelnemerA), true);
  assert.equal(await bij(t.beheerderA), false);
  assert.equal(await bij(t.beheerderA, 'beantwoord'), true);
});

test('the tick leaves the task with the assignee', async () => {
  const t = await world();
  const id = t.ids.taakA;
  t.tick();
  const res = await t.deelnemerA.post(`/t/${id}/reacties`, {
    tekst: 'Morgen meer.',
    beurtkeuze: '1',
    meldt: '1',
  });
  assert.equal(res.headers.get('location'), `/t/${id}#reacties`);
  const page = (await t.deelnemerA.get('/')).text;
  assert.deepEqual(titels(deel(page, 'bij-jou')), ['Taak voor deelnemer A']);
  assert.equal((await t.owner('GET', `/v1/taken/${id}`)).body.reacties[0].beurt, 'meldt');
});

test('a maker who is not the eigenaar gets the answer back in Dit ligt bij jou', async () => {
  const t = await world();
  const id = (
    await t.asBeheerderA('POST', '/v1/taken', {
      project: 'a',
      titel: 'Van de beheerder',
      vraag: 'Welke kleur?',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  const beheer = async () => deel((await t.beheerderA.get('/')).text, 'bij-jou');
  assert.doesNotMatch(await beheer(), /Van de beheerder/);
  t.tick();
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Blauw.' });
  assert.match(await beheer(), /Van de beheerder[\s\S]*Antwoord van Deelnemer A/);
  assert.match(
    deel((await t.deelnemerA.get('/')).text, 'beantwoord'),
    /ligt nu bij Beheerder A[\s\S]*Welke kleur\?/,
  );
  await t.asDeelnemerA('POST', `/v1/taken/${id}/klaar-melden`, {});
  assert.match(await beheer(), /Van de beheerder[\s\S]*Klaar gemeld door Deelnemer A/);
});

test('the eigenaar keeps Wacht op jou on top; a report of an agent leaves the answer there', async () => {
  const t = await world();
  await t.owner('PATCH', `/v1/personen/${t.people.beheerderA.id}`, { eigenaar: true });
  const id = t.ids.taakA;
  t.tick();
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Zie de map.' });
  t.tick();
  await t.owner(
    'POST',
    `/v1/taken/${id}/reacties`,
    { tekst: 'Ontvangen.', beurt: 'meldt' },
    { 'x-samen-agent': 'claude' },
  );
  let page = (await t.beheerderA.get('/')).text;
  assert.match(page, /<h3>Vraag of reactie zonder antwoord<\/h3>[\s\S]*Taak voor deelnemer A/);
  assert.ok(page.indexOf('id="wacht-op-jou"') < page.indexOf('id="bij-jou"'));
  assert.match(page, /<h2 id="bij-jou-kop">Te doen<\/h2>/);
  assert.doesNotMatch(page, /Dit ligt bij jou/);
  t.tick();
  await t.owner('POST', `/v1/taken/${id}/reacties`, { tekst: 'En de tweede?' });
  page = (await t.beheerderA.get('/')).text;
  assert.doesNotMatch(page, /Vraag of reactie zonder antwoord/);
});

test('the task page: the question with the answer under it, then who has the task', async () => {
  const t = await world();
  const id = await t.taak({
    titel: 'Beeld',
    vraag: 'Welk beeld <kies> je?',
    beschrijving: 'Uitleg',
  });
  const pad = `/t/${id}`;
  let page = (await t.deelnemerA.get(pad)).text;
  const beurt = deel(page, 'beurt');
  assert.match(beurt, /<h2 id="beurt-kop">Welk beeld &lt;kies&gt; je\?<\/h2>/);
  assert.match(beurt, /<label for="reactie-tekst">Je antwoord<\/label>/);
  assert.match(beurt, /Ik kom hier nog op terug/);
  assert.ok(page.indexOf('id="beurt"') < page.indexOf('class="gegevens"'));
  assert.equal(page.split('id="reactie-tekst"').length, 2, 'one comment form');

  t.tick();
  await t.deelnemerA.post(`${pad}/reacties`, { tekst: 'De eerste.', bovenaan: '1' });
  page = (await t.deelnemerA.get(pad)).text;
  assert.match(
    deel(page, 'beurt').replace(/\s+/g, ' '),
    /Je antwoordde op <time[^>]*>donderdag 3 december<\/time>\. De taak ligt nu bij Jaap\./,
  );
  assert.match(page.replace(/\s+/g, ' '), /<dt>Ligt nu bij<\/dt> <dd>Jaap<\/dd>/);
  assert.match(deel(page, 'reacties'), /id="reactie-tekst"/);

  // The other side reads the question too, and may say it is for information only.
  const beheer = (await t.beheerderA.get(pad)).text;
  assert.match(deel(beheer, 'beurt'), /Welk beeld/);
  assert.match(beheer, /Alleen ter informatie, Deelnemer A hoeft niets te doen/);
});

test('without a question the answer stands under the task; a refused one keeps its tick', async () => {
  const t = await world();
  const pad = `/t/${t.ids.taakA}`;
  const page = (await t.deelnemerA.get(pad)).text;
  assert.match(deel(page, 'beurt'), /<h2 id="beurt-kop">Dit ligt bij jou<\/h2>/);
  assert.ok(page.indexOf('id="beurt"') > page.indexOf('class="gegevens"'));
  const leeg = await t.deelnemerA.post(`${pad}/reacties`, {
    tekst: ' ',
    bovenaan: '1',
    beurtkeuze: '1',
    meldt: '1',
  });
  assert.equal(leeg.status, 422);
  assert.match(deel(leeg.text, 'beurt'), /role="alert"[\s\S]*name="meldt" value="1" checked/);
});

test('no tick where there is no turn: another member, a closed task, a task for oneself', async () => {
  const t = await world();
  const eigen = (
    await t.asDeelnemerA('POST', '/v1/taken', {
      project: 'a',
      titel: 'Van mij',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  assert.doesNotMatch((await t.deelnemerA.get(`/t/${eigen}`)).text, /name="meldt"/);
  assert.doesNotMatch((await t.deelnemerA.get(`/t/${t.ids.taakBeheerA}`)).text, /name="meldt"/);
  assert.match((await t.beheerderA.get(`/t/${t.ids.taakA}`)).text, /name="meldt"/);
  await t.owner('POST', `/v1/taken/${t.ids.taakA}/afronden`, {});
  const dicht = (await t.beheerderA.get(`/t/${t.ids.taakA}`)).text;
  assert.doesNotMatch(dicht, /name="meldt"/);
  assert.equal(deel(dicht, 'beurt'), '');
});

test('a concept shows the choice of the agent and places what the eigenaar ticks', async () => {
  const t = await world();
  await t.owner('PATCH', `/v1/personen/${t.people.beheerderA.id}`, { eigenaar: true });
  const id = t.ids.taakA;
  t.tick();
  await t.asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'Zie de map.' });
  const concept = async () =>
    (
      await t.owner(
        'POST',
        `/v1/taken/${id}/reacties`,
        { tekst: 'Dank.', concept: true, beurt: 'meldt' },
        { 'x-samen-agent': 'claude' },
      )
    ).body.id;
  const zet = async () => (await t.owner('GET', `/v1/taken/${id}`)).body.aan_zet;
  let k = await concept();
  const page = (await t.beheerderA.get(`/t/${id}`)).text;
  assert.match(page, new RegExp(`id="concept-${k}"[\\s\\S]*?name="meldt" value="1" checked`));
  t.tick();
  await t.beheerderA.post(`/t/${id}/concepten/${k}/plaatsen`, {
    tekst: 'Dank.',
    beurtkeuze: '1',
    meldt: '1',
  });
  assert.equal(await zet(), 'maker');
  k = await concept();
  t.tick();
  await t.beheerderA.post(`/t/${id}/concepten/${k}/plaatsen`, { tekst: 'En?', beurtkeuze: '1' });
  assert.equal(await zet(), 'toegewezene');
});

test('the task form takes the question of one line, and may leave it empty', async () => {
  const t = await world();
  const form = { titel: 'Nieuw', beschrijving: '', deadline: '', voor: '' };
  const pad = '/p/a/taak';
  assert.match((await t.beheerderA.get(pad)).text, /name="vraag"[^>]*maxlength="140"/);
  const gemaakt = await t.beheerderA.post(pad, { ...form, vraag: ' Lukt dit? ' });
  assert.equal(gemaakt.status, 303);
  const taak = gemaakt.headers.get('location')!.slice(3, 10);
  const vraag = async () => (await t.owner('GET', `/v1/taken/${taak}`)).body;
  assert.equal((await vraag()).vraag, 'Lukt dit?');
  const { revisie } = await vraag();
  const wijzig = { ...form, vraag: '', revisie: String(revisie) };
  assert.equal((await t.beheerderA.post(`/t/${taak}/bewerken`, wijzig)).status, 303);
  assert.equal((await vraag()).vraag, null);
  const lang = await t.beheerderA.post(pad, { ...form, vraag: 'x'.repeat(141) });
  assert.equal(lang.status, 422);
  assert.match(lang.text, /De vraag past in één regel van hooguit 140 tekens|hooguit 140 tekens/);
});

test('SAM-159 every field the task form shows can go with a question to the owner', async () => {
  const t = await world();
  const { deelnemerB } = t.people;
  await t.owner('PATCH', '/v1/personen/' + deelnemerB.id, { eigenaar: true });
  const { text } = await t.deelnemerA.get('/p/a/taak');
  const formulier = text.match(/<form[^>]*taakformulier[\s\S]*?<\/form>/)![0];
  // As the browser sends it: each named field, the empty ones too.
  const velden = Object.fromEntries(
    [...formulier.matchAll(/<(?:input|textarea|select)[^>]*? name="([^"]+)"/g)].map((m) => [
      m[1]!,
      '',
    ]),
  );
  assert.ok('vraag' in velden && 'voor' in velden);
  for (const vraag of ['', 'Welke datum geldt?']) {
    const res = await t.deelnemerA.post('/p/a/taak', {
      ...velden,
      voor: 'vraag',
      titel: 'Projectvraag',
      vraag,
    });
    assert.equal(res.status, 303, res.text);
    const taak = await t.owner('GET', '/v1/taken/' + res.headers.get('location')!.slice(3, 10));
    assert.equal(taak.body.vraag, vraag || null);
    assert.equal(taak.body.toegewezen_aan.id, deelnemerB.id);
  }
});
