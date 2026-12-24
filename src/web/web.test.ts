// SAM-3's klaar-als for the web pages: a deelnemer sees his tasks across projects, reports a
// task done and comments without JavaScript, and a task or briefing outside what he sees is
// the same 404 page as one that does not exist. The pages read everything through the access
// layer, so these tests ask what a person sees, not how.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { signLink } from '../mail/maillinks.ts';
import {
  hiddenGewijzigd,
  LINK_SECRET,
  PUBLIC_URL,
  twoProjects,
  webPages as pages,
} from '../testing.ts';

const NONE = 'fffffff';

test('not logged in: shared links return the same generic preview and a login link', async () => {
  const { anon, ids } = await pages();
  const home = await anon.get('/');
  assert.equal(home.status, 200);
  assert.ok(home.text.includes('href="/auth/login?terug=%2F"'), home.text);
  const previews = [];
  for (const path of [
    `/t/${ids.taakA}`,
    `/b/${ids.gepubliceerdA}`,
    `/b/${ids.conceptA}`,
    '/p/a',
    `/b/${NONE}`,
    '/b/ongeldig',
  ]) {
    const res = await anon.get(path);
    const terug = path === '/b/ongeldig' ? '/' : path;
    const login = `href="/auth/login?terug=${encodeURIComponent(terug)}"`;
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('location'), null);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.text, /<title>Dreamkit Camp<\/title>/);
    assert.match(res.text, /property="og:title" content="Dreamkit Camp"/);
    assert.match(
      res.text,
      /property="og:description" content="Gedeeld via Dreamkit Camp\. Log in om de link te openen\."/,
    );
    assert.ok(res.text.includes(login));
    assert.doesNotMatch(res.text, /<script/);
    previews.push(res.text.replace(login, ''));
  }
  assert.equal(new Set(previews).size, 1);
  // A form posted without a session loses nothing to a redirect: a page with a login link.
  const post = await anon.post(`/t/${ids.taakA}/reacties`, { tekst: 'hallo' });
  assert.equal(post.status, 401);
  assert.ok(post.text.includes('Inloggen met Dreamkit ID'));
});

test('pages are noindex and uncached, with hashed header code and nonced editors', async () => {
  const { deelnemerA, anon, ids } = await pages();
  const editor = await deelnemerA.get(`/b/${ids.gepubliceerdA}`);
  const taskEditor = await deelnemerA.get(`/t/${ids.taakA}`);
  for (const res of [
    await anon.get('/'),
    await deelnemerA.get('/'),
    taskEditor,
    editor,
    await deelnemerA.get('/p/a'),
    await deelnemerA.get(`/t/${NONE}`),
  ]) {
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.ok(res.text.includes('<meta name="robots" content="noindex, nofollow" />'));
    assert.ok(res.text.includes('<html lang="nl">'));
    if (res !== editor && res !== taskEditor) {
      const scripts = [
        ...res.text.matchAll(/<script src="\/inbox.js" integrity="(sha256-[^"]+)"/g),
      ];
      assert.equal(scripts.length, 1);
      const csp = res.headers.get('content-security-policy') ?? '';
      assert.ok(csp.includes(`script-src '${scripts[0]![1]}'`), csp);
      if (!res.text.includes('id="meldingen-link"')) assert.ok(!csp.includes('connect-src'), csp);
    }
    assert.ok(res.text.includes('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />'));
  }
  const icon = await anon.get('/favicon.svg');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
  assert.match(icon.text, /^<svg /);
});

test('mijn taken: my tasks across my projects, and the briefings I may read', async () => {
  const { deelnemerA, owner, people, ids } = await pages();
  // A second project for deelnemer A, with a task for him there.
  await owner('PUT', `/v1/projecten/b/leden/${people.deelnemerA.id}`, {});
  const inB = (
    await owner('POST', '/v1/taken', {
      project: 'b',
      titel: 'Ook iets in B',
      toegewezen_aan: people.deelnemerA.id,
      deadline: '2026-12-01',
    })
  ).body.id;
  const page = (await deelnemerA.get('/')).text;
  assert.ok(page.includes(`href="/t/${ids.taakA}"`));
  assert.ok(page.includes(`href="/t/${inB}"`));
  assert.ok(page.includes('te laat'), 'a deadline in the past says so');
  assert.ok(!page.includes(ids.taakB), 'a task of someone else in B');
  assert.ok(!page.includes(ids.taakBeheerA), 'a task of someone else in A');
  assert.ok(page.includes(`href="/b/${ids.gepubliceerdA}"`));
  assert.ok(!page.includes(ids.conceptA), 'a concept is not for a deelnemer');
});

test('comments show short dates while preserving the original timestamp', async () => {
  const t = await pages();
  const posted = '2026-12-03T19:50:00.000Z';
  t.at(posted);
  const path = `/t/${t.ids.taakA}`;
  assert.equal((await t.deelnemerA.post(path + '/reacties', { tekst: 'Een reactie' })).status, 303);

  for (const [now, label] of [
    [posted, 'Zojuist'],
    ['2026-12-03T20:02:00Z', '12m'],
    ['2026-12-03T21:50:00Z', '2u'],
    ['2026-12-03T23:10:00Z', '1d'], // The calendar date has changed in Amsterdam.
    ['2026-12-06T09:00:00Z', '3d'],
    ['2026-12-07T09:00:00Z', '3 dec'],
  ] as const) {
    t.at(now);
    const res = await t.deelnemerA.get(path);
    assert.equal(res.status, 200);
    assert.ok(
      res.text
        .replace(/\s+>/g, '>')
        .includes(
          `<time datetime="${posted}" title="3 december 2026 om 20:50"><span aria-hidden="true">${label}</span><span class="sr-only">3 december 2026 om 20:50</span></time>`,
        ),
      `Expected ${label} at ${now}`,
    );
  }
});

test('home shows a recent comment on an older page, within the selected visible project', async () => {
  const t = await pages();
  await t.owner('PUT', `/v1/projecten/b/leden/${t.people.deelnemerA.id}`, {});
  const commentPath = `/v1/paginas/${t.ids.gepubliceerdA}`;
  t.at('2026-12-03T09:05:00Z');
  for (let i = 0; i < 10; i++)
    await t.owner('POST', '/v1/paginas', {
      project: 'a',
      status: 'gepubliceerd',
      titel: 'Nieuw document ' + i,
    });
  t.at('2026-12-03T09:10:00Z');
  assert.equal(
    (await t.asBeheerderA('POST', commentPath + '/reacties', { tekst: 'Kun je dit bekijken?' }))
      .status,
    201,
  );
  const id = (await t.asBeheerderA('GET', commentPath)).body.reacties[0].id;
  const target = `href="/b/${t.ids.gepubliceerdA}#reactie-${id}"`;
  const all = (await t.deelnemerA.get('/')).text;
  assert.ok(all.includes(target));
  assert.ok((all.match(/Nieuw document /g) ?? []).length < 10, 'recent list is bounded');
  const inA = (await t.deelnemerA.get('/?project=a')).text;
  assert.ok(inA.includes(target));
  assert.ok(inA.includes('Reactie van Beheerder A'));
  assert.ok(inA.includes('Kun je dit bekijken?'));
  assert.ok(!inA.includes(t.ids.paginaB));
  assert.ok(!inA.includes(t.ids.conceptA));
  assert.ok(!(await t.deelnemerA.get('/?project=b')).text.includes(target));
  const otherProject = await t.deelnemerB.get('/?project=a');
  assert.equal(otherProject.status, 404);
  assert.equal(otherProject.text, (await t.deelnemerB.get('/?project=bestaat-niet')).text);
  const other = otherProject.text;
  assert.ok(!other.includes(t.ids.gepubliceerdA));
  assert.ok(!other.includes('Kun je dit bekijken?'));
  assert.ok(!other.includes('Project A'));

  t.at('2026-12-03T09:11:00Z');
  assert.equal(
    (await t.owner('PATCH', commentPath, { tekst: 'Een latere aanvulling' })).status,
    200,
  );
  const updated = (await t.deelnemerA.get('/')).text;
  assert.ok(updated.includes(target), 'a later edit keeps the conversation reachable');
  assert.ok(updated.includes(`href="/b/${t.ids.gepubliceerdA}"`));

  assert.equal(
    (await t.asBeheerderA('POST', commentPath + '/reacties/' + id + '/intrekken')).status,
    200,
  );
  const after = (await t.deelnemerA.get('/')).text;
  assert.ok(!after.includes('Kun je dit bekijken?'));
  assert.ok(!after.includes(target));

  t.at('2026-12-03T09:12:00Z');
  const current = (await t.asDeelnemerA('GET', commentPath)).body;
  const passage = await t.asDeelnemerA('POST', commentPath + '/passages', {
    citaat: current.titel,
    versie: current.gewijzigd,
    tekst: 'Wat bedoel je met deze passage?',
  });
  assert.equal(passage.status, 201);
  const conversation = (await t.deelnemerA.get('/?project=a')).text;
  assert.ok(conversation.includes(`href="/b/${current.id}#passage-${passage.body.id}"`));
  assert.ok(conversation.includes('Wat bedoel je met deze passage?'));
  assert.ok(
    (await t.deelnemerA.get('/b/' + current.id)).text.includes(`id="passage-${passage.body.id}"`),
  );
});

test('a task of another project, under a concept, or unknown: the same 404 page', async () => {
  const { deelnemerA, owner, people, ids } = await pages();
  const concept = (
    await owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'In concept',
      toegewezen_aan: people.deelnemerA.id,
      pagina: ids.conceptA,
    })
  ).body.id;
  const unknown = await deelnemerA.get(`/t/${NONE}`);
  assert.equal(unknown.status, 404);
  for (const id of [ids.taakB, concept]) {
    const res = await deelnemerA.get(`/t/${id}`);
    assert.equal(res.status, 404);
    assert.equal(res.text, unknown.text);
  }
  // Forms on them change nothing and answer the same.
  for (const action of ['reacties', 'klaar-melden']) {
    const res = await deelnemerA.post(`/t/${ids.taakB}/${action}`, { tekst: 'via de achterdeur' });
    assert.equal(res.status, 404);
    assert.equal(res.text, unknown.text);
  }
  assert.deepEqual((await owner('GET', `/v1/taken/${ids.taakB}`)).body.reacties, []);
  // Briefings: of another project, in concept, unknown.
  const noBriefing = await deelnemerA.get(`/b/${NONE}`);
  assert.equal(noBriefing.status, 404);
  for (const id of [ids.paginaB, ids.conceptA])
    assert.equal((await deelnemerA.get(`/b/${id}`)).text, noBriefing.text);
  assert.equal((await deelnemerA.get('/t/niet-hex')).status, 404);
});

test('a deelnemer reports his task done and comments, with plain forms', async () => {
  const { deelnemerA, owner, ids } = await pages();
  const page = (await deelnemerA.get(`/t/${ids.taakA}`)).text;
  assert.ok(page.includes(`action="/t/${ids.taakA}/klaar-melden"`));
  assert.ok(page.includes(`action="/t/${ids.taakA}/reacties"`));

  const comment = await deelnemerA.post(`/t/${ids.taakA}/reacties`, {
    tekst: 'Ik kijk er **morgen** naar',
  });
  assert.equal(comment.status, 303);
  assert.equal(comment.headers.get('location'), `/t/${ids.taakA}#reacties`);
  assert.ok(page.includes('Link naar wat je aanlevert'));
  const pad = `/t/${ids.taakA}/klaar-melden`;
  const refused = await deelnemerA.post(pad, {
    tekst: 'Staat in de map',
    aanleverlink: 'https://naam:wachtwoord@example.test/werk',
  });
  assert.equal(refused.status, 422);
  assert.ok(refused.text.includes('zonder inloggegevens'));
  assert.ok(refused.text.includes('Staat in de map'));
  assert.equal((await owner('GET', `/v1/taken/${ids.taakA}`)).body.status, 'open');

  const aanleverlink = 'https://example.test/werk?versie=2&taal=nl';
  const done = await deelnemerA.post(pad, { tekst: 'Staat in de map', aanleverlink });
  assert.equal(done.status, 303);

  const t = (await owner('GET', `/v1/taken/${ids.taakA}`)).body;
  assert.equal(t.status, 'klaar_gemeld');
  assert.deepEqual(
    t.reacties.map((r: any) => r.tekst),
    ['Ik kijk er **morgen** naar', 'Staat in de map'],
  );
  const after = (await deelnemerA.get(`/t/${ids.taakA}`)).text;
  assert.ok(after.includes('<strong>morgen</strong>'));
  assert.ok(after.includes('Deelnemer A meldde de taak klaar'));
  assert.equal(t.aanleverlink, aanleverlink);
  assert.ok(after.includes('href="https://example.test/werk?versie=2&amp;taal=nl"'));
  assert.ok(after.includes('Aangeleverd werk'));
  assert.ok(!after.includes('/klaar-melden"'), 'no second report');
});

test('a refused form comes back with the reason and what was typed', async () => {
  const { deelnemerA, owner, ids } = await pages();
  // Not his task: no form on the page, and a crafted post is refused with the API's line.
  assert.ok(!(await deelnemerA.get(`/t/${ids.taakBeheerA}`)).text.includes('/klaar-melden"'));
  const notHis = await deelnemerA.post(`/t/${ids.taakBeheerA}/klaar-melden`, { tekst: 'toch' });
  assert.equal(notHis.status, 403);
  assert.ok(notHis.text.includes('alleen wie de taak heeft kan hem klaar melden'));
  // An empty comment.
  const empty = await deelnemerA.post(`/t/${ids.taakA}/reacties`, { tekst: '   ' });
  assert.equal(empty.status, 422);
  assert.ok(empty.text.includes('role="alert"'));
  assert.ok(empty.text.includes('aria-invalid="true"'));
  // From another site: nothing happens.
  const elsewhere = await deelnemerA.post(
    `/t/${ids.taakA}/reacties`,
    { tekst: 'csrf' },
    'https://evil.example',
  );
  assert.equal(elsewhere.status, 403);
  const noOrigin = await deelnemerA.post(`/t/${ids.taakA}/reacties`, { tekst: 'csrf' }, null);
  assert.equal(noOrigin.status, 403);
  const t = (await owner('GET', `/v1/taken/${ids.taakA}`)).body;
  assert.deepEqual(t.reacties, []);
  assert.equal((await owner('GET', `/v1/taken/${ids.taakBeheerA}`)).body.status, 'open');
});

test('what users wrote is text on the page: no HTML, no script links', async () => {
  const { deelnemerA, owner, ids } = await pages();
  await owner('PATCH', `/v1/taken/${ids.taakA}`, {
    titel: '<b>Titel</b>',
    beschrijving: '<script>alert(1)</script> [klik](javascript:alert(1))',
  });
  await deelnemerA.post(`/t/${ids.taakA}/reacties`, { tekst: '<img src=x onerror=alert(1)>' });
  const page = (await deelnemerA.get(`/t/${ids.taakA}`)).text;
  // The inbox and the mention editor (SAM-58), both fixed files; nothing a user wrote.
  assert.equal([...page.matchAll(/<script\b/g)].length, 2);
  assert.match(page, /<script src="\/inbox.js"/);
  assert.match(page, /<script src="\/passages.js"/);
  assert.ok(!page.includes('<img'));
  assert.ok(!page.includes('<b>Titel'));
  assert.ok(!page.includes('href="javascript:'));
  assert.ok(page.includes('&lt;script&gt;'));
});

test('a briefing as a piece to read, with its tasks', async () => {
  const { deelnemerA, owner, people, ids } = await pages();
  await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
    tekst: '## Waarom\n\nOmdat het *moet*.',
    klaar_als: 'Alles staat erin.',
  });
  await owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Onder de briefing',
    toegewezen_aan: people.deelnemerA.id,
    pagina: ids.gepubliceerdA,
  });
  const res = await deelnemerA.get(`/b/${ids.gepubliceerdA}`);
  assert.equal(res.status, 200);
  assert.ok(res.text.includes('<h2>Waarom</h2>'));
  assert.ok(res.text.includes('<em>moet</em>'));
  assert.ok(res.text.includes('Klaar als'));
  assert.ok(res.text.includes('Onder de briefing'));
  assert.ok(res.text.includes('1 open'));
});

test('the page shows no id of a briefing the deelnemer does not see', async () => {
  const { deelnemerA, owner, ids } = await pages();
  await owner('PATCH', `/v1/taken/${ids.taakA}`, { pagina: ids.conceptA });
  await owner('PATCH', `/v1/taken/${ids.taakA}`, { pagina: null });
  const page = await deelnemerA.get(`/t/${ids.taakA}`);
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes(ids.conceptA));
  assert.ok(page.text.includes('wijzigde de pagina'));
});

test('a session of a person who was unlinked is logged out on the pages too', async () => {
  const { deelnemerA, db, people, ids } = await pages();
  db.prepare('UPDATE personen SET subject = NULL WHERE id = ?').run(people.deelnemerA.id);
  const task = await deelnemerA.get(`/t/${ids.taakA}`);
  assert.equal(task.status, 200);
  assert.match(task.text, /property="og:title" content="Dreamkit Camp"/);
  assert.equal((await deelnemerA.post(`/t/${ids.taakA}/reacties`, { tekst: 'x' })).status, 401);
});

// ------------------------------------------------------------------ SAM-7 deel B

const fence = (naam: string, inhoud: string) => '```' + naam + '\n' + inhoud + '\n```\n';

test('a page with samen:taak shows the task as it is now, without editing the page', async () => {
  const { deelnemerA, owner, ids } = await pages();
  await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
    tekst: `Eerst dit:\n\n${fence('samen:taak', ids.taakA)}`,
  });
  const before = (await deelnemerA.get(`/b/${ids.gepubliceerdA}`)).text;
  assert.ok(before.includes('class="blok blok-taak"'), before);
  assert.ok(before.includes(`href="/t/${ids.taakA}"`));
  assert.match(before, /blok-taak[\s\S]*Open · voor\s+Deelnemer A/);
  await deelnemerA.post(`/t/${ids.taakA}/klaar-melden`, { tekst: '' });
  const after = (await deelnemerA.get(`/b/${ids.gepubliceerdA}`)).text;
  assert.match(after, /blok-taak[\s\S]*Klaar gemeld · voor\s+Deelnemer A/);
  const versies = (await owner('GET', `/v1/gebeurtenissen?pagina=${ids.gepubliceerdA}`)).body;
  assert.equal(versies.length, 2, 'aangemaakt and the one text change: no edit in between');
});

test('an embedded task of another project, under a concept, or unknown: the same line', async () => {
  const { deelnemerA, beheerderA, owner, db, people, ids } = await pages();
  // Deelnemer A is in B as well, so B's task is one he could see on its own.
  await owner('PUT', `/v1/projecten/b/leden/${people.deelnemerA.id}`, {});
  const concept = (
    await owner('POST', '/v1/taken', { project: 'a', titel: 'Geheim', pagina: ids.conceptA })
  ).body.id;
  const blokken = async (id: string) => {
    // Straight into the database: the API refuses a task of another project (paginas.test.ts).
    db.prepare('UPDATE paginas SET tekst = ? WHERE id = ?').run(
      fence('samen:taak', id),
      ids.gepubliceerdA,
    );
    const page = (await deelnemerA.get(`/b/${ids.gepubliceerdA}`)).text;
    return page.match(/<div class="blok blok-taak">[\s\S]*?<\/div>/)![0];
  };
  const unknown = await blokken(NONE);
  assert.ok(unknown.includes('Onbekende taak'), unknown);
  for (const id of [ids.taakB, concept]) assert.equal(await blokken(id), unknown);
  // A beheerder sees the task under the concept.
  db.prepare('UPDATE paginas SET tekst = ? WHERE id = ?').run(
    fence('samen:taak', concept),
    ids.gepubliceerdA,
  );
  assert.ok((await beheerderA.get(`/b/${ids.gepubliceerdA}`)).text.includes('Geheim'));
});

test('filtered and overlapping blocks render each task once, with a fallback for the rest', async () => {
  const { deelnemerA, owner, people, ids } = await pages();
  const onder = async (titel: string, voor?: number) =>
    (
      await owner('POST', '/v1/taken', {
        project: 'a',
        titel,
        pagina: ids.gepubliceerdA,
        ...(voor && { toegewezen_aan: voor }),
      })
    ).body.id;
  const eigen = await onder('Voor mij', people.deelnemerA.id);
  const ander = await onder('Voor een ander', people.beheerderA.id);
  const klaar = await onder('Al klaar', people.beheerderA.id);
  await owner('POST', `/v1/taken/${klaar}/afronden`, {});
  await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
    tekst: fence('samen:taak', eigen) + fence('samen:takenlijst', 'status: open'),
    klaar_als: fence('samen:takenlijst', `persoon: ${people.deelnemerA.id}`),
  });
  const page = (await deelnemerA.get(`/b/${ids.gepubliceerdA}`)).text;
  const [blokken, vasteLijst] = page.split('<h2>Taken</h2>');
  assert.ok(blokken!.includes('Voor mij') && blokken!.includes('Voor een ander'));
  assert.ok(vasteLijst!.includes('Al klaar'));
  for (const id of [eigen, ander, klaar])
    assert.equal(page.split(`href="/t/${id}"`).length - 1, 1, id);

  await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
    tekst: fence('samen:takenlijst', ''),
    klaar_als: '',
  });
  const alles = (await deelnemerA.get(`/b/${ids.gepubliceerdA}`)).text;
  assert.ok(!alles.includes('<h2>Taken</h2>'));
  assert.ok(alles.includes('Nieuwe taak'));
  for (const id of [eigen, ander, klaar])
    assert.equal(alles.split(`href="/t/${id}"`).length - 1, 1, id);
});

test('what a page says is text: no script, no handlers, no script links, no foreign images', async () => {
  const { deelnemerA, owner, db, ids } = await pages();
  const tekst =
    '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[klik](javascript:alert(1))\n\n' +
    '![spion](https://tracker.example/p.gif)\n\n';
  const saved = await owner('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
    tekst,
    klaar_als: '<iframe src="https://evil.example"></iframe>',
  });
  assert.equal(saved.status, 200, 'Markdown with HTML in it is text, and may be saved');
  // An unknown block the API would refuse, as if it was saved before the register knew less.
  db.prepare('UPDATE paginas SET tekst = ? WHERE id = ?').run(
    tekst + fence('samen:grafiek', '<script>alert(2)</script>'),
    ids.gepubliceerdA,
  );
  const res = await deelnemerA.get(`/b/${ids.gepubliceerdA}`);
  assert.equal(res.status, 200);
  for (const bad of ['<img', '<iframe', 'href="javascript:'])
    assert.ok(!res.text.includes(bad), bad);
  assert.ok(!/<[a-z][^>]*\son[a-z]+=/i.test(res.text), 'no element with an on-handler');
  assert.ok(res.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(res.text.includes('onerror=alert(1)&gt;'));
  assert.ok(res.text.includes('href="https://tracker.example/p.gif"'), 'an image is a link');
  assert.ok(res.text.includes('Blok samen:grafiek niet herkend'));
  assert.ok(res.text.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  const nonce = /(?:^|;\s*)script-src 'nonce-([^']+)'(?:;|$)/.exec(csp)?.[1];
  assert.ok(nonce);
  const scripts = [...res.text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 2);
  assert.ok(scripts[0]![1]!.includes('src="/inbox.js"'));
  assert.ok(scripts[1]![1]!.includes('nonce="' + nonce + '"'));
  assert.equal(scripts[1]![2], '');
  assert.ok(scripts[0]![1]!.includes('nonce="' + nonce + '"'));
  assert.ok(scripts[1]![1]!.includes('src="/passages.js"'));
  assert.equal(scripts[0]![2], '');
  assert.ok(!/unsafe-inline|unsafe-eval/.test(csp), csp);
  const again = await deelnemerA.get(`/b/${ids.gepubliceerdA}`);
  assert.notEqual(again.headers.get('content-security-policy'), csp);
});

test('passage mention search works without JavaScript beyond the first twenty results', async () => {
  const { deelnemerA, owner, ids, people, asDeelnemerA } = await pages();
  const api = '/v1/paginas/' + ids.gepubliceerdA;
  const path = '/b/' + ids.gepubliceerdA;
  for (let i = 0; i < 21; i++) {
    const { body, status } = await owner('POST', '/v1/personen', {
      naam: 'Proefpersoon ' + String(i).padStart(2, '0'),
      email: `proefpersoon-${i}@example.org`,
    });
    assert.equal(status, 201);
    assert.ok((await owner('PUT', `/v1/projecten/a/leden/${body.id}`, {})).status < 300);
  }
  const last = (
    await owner('POST', '/v1/personen', { naam: 'Zichtbare Z', email: 'zichtbaar-z@example.org' })
  ).body;
  await owner('PUT', `/v1/projecten/a/leden/${last.id}`, {});
  const teamPage = await deelnemerA.get(path);
  assert.match(teamPage.text, /<noscript>\s*<form method="get"/);
  assert.doesNotMatch(teamPage.text, /Zichtbare Z/);
  const filtered = await deelnemerA.get(path + '?vermeldzoekterm=Zichtbare');
  assert.match(filtered.text, new RegExp(`<option value="${last.id}">Zichtbare Z</option>`));

  const gekozen = await asDeelnemerA(
    'GET',
    `${api}/vermeldingen?ids=${last.id},${people.deelnemerB.id}`,
  );
  assert.equal(gekozen.status, 200);
  assert.deepEqual(gekozen.body, [{ id: last.id, naam: 'Zichtbare Z' }]);

  const { body: pagina } = await asDeelnemerA('GET', api);
  const refused = await deelnemerA.post(path + '/passages', {
    citaat: 'Onbekend citaat',
    versie: pagina.gewijzigd,
    tekst: 'Een vraag bij de titel.',
    vermeldingen: String(last.id),
  });
  assert.equal(refused.status, 422);
  assert.ok(refused.text.includes(`name="vermeldingen" value="${last.id}" checked`));
  assert.match(refused.text, /@Zichtbare Z/);

  const posted = await deelnemerA.post(path + '/passages', {
    citaat: pagina.titel,
    versie: pagina.gewijzigd,
    tekst: 'Een vraag bij de titel.',
    vermeldingen: String(last.id),
    vermeldzoekterm: 'Zichtbare',
  });
  assert.equal(posted.status, 303);
  const { body: gesprekken } = await asDeelnemerA('GET', api + '/passages');
  assert.deepEqual(gesprekken[0].reacties[0].vermeldingen, [{ id: last.id, naam: 'Zichtbare Z' }]);
});

test('a passage draft survives a revision and requires a freshly selected quote', async () => {
  const { deelnemerA, owner, ids, people, asDeelnemerA, at, now } = await pages();
  const api = '/v1/paginas/' + ids.gepubliceerdA;
  const path = '/b/' + ids.gepubliceerdA;
  const before = (await asDeelnemerA('GET', api)).body;
  at(new Date(+now() + 60_000).toISOString());
  const after = (await owner('PATCH', api, { titel: 'Nieuwe titel' })).body;
  assert.notEqual(after.gewijzigd, before.gewijzigd);
  const form = {
    citaat: before.titel,
    versie: before.gewijzigd,
    tekst: 'Een reactie die behouden blijft.',
    vermeldingen: String(people.beheerderA.id),
    vermeldzoekterm: 'Beheerder',
  };
  const conflict = await deelnemerA.post(path + '/passages', form);
  assert.equal(conflict.status, 409);
  assert.match(conflict.text, /<textarea[^>]+id="passage-citaat"[^>]*>\s*<\/textarea>/);
  assert.match(conflict.text, /<blockquote class="passage-citaat">Gepubliceerd in A<\/blockquote>/);
  assert.match(conflict.text, /Een reactie die behouden blijft\.<\/textarea>/);
  assert.ok(conflict.text.includes(`name="versie" value="${after.gewijzigd}"`));
  assert.ok(conflict.text.includes(`name="vermeldingen" value="${people.beheerderA.id}" checked`));
  assert.equal(
    (
      await deelnemerA.post(path + '/passages', {
        ...form,
        citaat: after.titel,
        versie: after.gewijzigd,
      })
    ).status,
    303,
  );
});

test('inline mention offsets survive a new version while revoked choices become plain draft text', async () => {
  const { deelnemerA, owner, ids, asDeelnemerA, at, now } = await pages();
  const api = '/v1/paginas/' + ids.gepubliceerdA;
  const path = '/b/' + ids.gepubliceerdA;
  const before = (await asDeelnemerA('GET', api)).body;
  const { id, naam } = (
    await owner('POST', '/v1/personen', {
      naam: 'Proefpersoon A',
      email: 'proefpersoon-a@example.org',
    })
  ).body;
  assert.equal(
    (await owner('PUT', '/v1/projecten/a/leden/' + id, { rol: 'deelnemer' })).status,
    200,
  );
  const start = 'Eerste regel\n'.length;
  const end = start + 1 + naam.length;
  const metadata = JSON.stringify([{ id, start, end }]);
  const tekst = 'Eerste regel\r\n@' + naam + ' tussen woorden';
  const form = {
    citaat: before.titel,
    versie: before.gewijzigd,
    tekst,
    vermeldingen: String(id),
    vermeldingposities: metadata,
  };
  at(new Date(+now() + 60_000).toISOString());
  const after = (await owner('PATCH', api, { titel: 'Een andere titel' })).body;
  const conflict = await deelnemerA.post(path + '/passages', form);
  assert.equal(conflict.status, 409);
  assert.ok(conflict.text.includes(`value="${metadata.replaceAll('"', '&quot;')}"`));
  assert.match(conflict.text, /Eerste regel\n@Proefpersoon A tussen woorden/);
  assert.match(conflict.text, /data-passage-error/);

  assert.equal((await owner('DELETE', '/v1/projecten/a/leden/' + id)).status, 204);
  const revoked = await deelnemerA.post(path + '/passages', {
    ...form,
    citaat: after.titel,
    versie: after.gewijzigd,
  });
  assert.equal(revoked.status, 422);
  assert.match(revoked.text, /name="vermeldingposities" value="\[\]"/);
  assert.doesNotMatch(revoked.text, new RegExp(`name="vermeldingen" value="${id}" checked`));
  assert.match(revoked.text, /Eerste regel\n@Proefpersoon A tussen woorden/);
});

test('a reply remains copyable when a moderator archives its passage before submission', async () => {
  const { deelnemerA, beheerderA, ids, asDeelnemerA } = await pages();
  const api = '/v1/paginas/' + ids.gepubliceerdA;
  const path = '/b/' + ids.gepubliceerdA;
  const { body: pagina } = await asDeelnemerA('GET', api);
  const created = await asDeelnemerA('POST', api + '/passages', {
    citaat: pagina.titel,
    versie: pagina.gewijzigd,
    tekst: 'De eerste vraag.',
  });
  assert.equal(created.status, 201);
  const id = created.body.id;
  const gesprek = `${path}/passages/${id}`;
  const open = await deelnemerA.get(path);
  assert.ok(open.text.includes(`action="${gesprek}/reacties"`));
  assert.equal(
    (await beheerderA.post(gesprek + '/status', { status: 'gearchiveerd' })).status,
    303,
  );

  const tekst = '\nMijn antwoord met <tekst> & details.\nDit hoort er ook bij.';
  const conflict = await deelnemerA.post(gesprek + '/reacties', { tekst });
  assert.equal(conflict.status, 409);
  assert.match(conflict.text, /role="alert">Dit gesprek is intussen gearchiveerd/);
  assert.match(conflict.text, /<details\s+id="passage-archief"\s+class="geschiedenis"\s+open\s*>/);
  assert.ok(!conflict.text.includes(`action="${gesprek}/reacties"`));
  assert.ok(
    conflict.text.includes(
      `<textarea id="passage-${id}-concept" rows="4" readonly>\n\nMijn antwoord met &lt;tekst&gt; &amp; details.\nDit hoort er ook bij.</textarea>`,
    ),
    conflict.text.match(/<textarea[^>]+readonly>[\s\S]*?<\/textarea>/)?.[0],
  );
  assert.ok(!(await deelnemerA.get(path + '?archief=1')).text.includes('Dit hoort er ook bij.'));
  const { body: gesprekken } = await asDeelnemerA('GET', api + '/passages');
  assert.equal(gesprekken[0].status, 'gearchiveerd');
  assert.equal(gesprekken[0].reacties.length, 1);
});

test("a project's pages, grouped by kind; a project of someone else is the same 404", async () => {
  const { deelnemerA, deelnemerB, owner, ids } = await pages();
  const make = (soort: string, titel: string, status = 'gepubliceerd') =>
    owner('POST', '/v1/paginas', { project: 'a', soort, titel, status });
  await make('idee', 'Een idee');
  await make('plan', 'Het plan');
  await make('notitie', 'Een notitie in concept', 'concept');
  const res = await deelnemerA.get('/p/a');
  assert.equal(res.status, 200);
  const page = res.text;
  const order = ['<h3>Briefings</h3>', '<h3>Plannen</h3>', '<h3>Ideeën</h3>'].map((h) =>
    page
      .replace(/>\s+</g, '><')
      .replace(/<h3>\s+/g, '<h3>')
      .replace(/\s+<\/h3>/g, '</h3>')
      .indexOf(h),
  );
  assert.ok(
    order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1]!)),
    page,
  );
  assert.ok(page.includes(`href="/b/${ids.gepubliceerdA}"`));
  assert.ok(!page.includes('Notities'), 'only a concept there: not for a deelnemer');
  assert.ok(!page.includes(ids.conceptA));
  // Mijn taken links each project's page.
  assert.ok((await deelnemerA.get('/')).text.includes('href="/p/a"'));
  // Another project, an unknown one, a malformed slug: the same 404.
  const unknown = await deelnemerA.get('/p/bestaat-niet');
  assert.equal(unknown.status, 404);
  assert.equal((await deelnemerA.get('/p/b')).text, unknown.text);
  assert.equal((await deelnemerA.get('/p/B%20x')).status, 404);
  // And B's deelnemer does not reach A's pages either.
  assert.equal((await deelnemerB.get('/p/a')).status, 404);
  assert.equal((await deelnemerB.get(`/b/${ids.gepubliceerdA}`)).status, 404);
});

// ------------------------------------------------------------- SAM-7 deel C: schrijven

test('a shared note and comment by an owner agent show Jaap as author', async () => {
  const { owner, deelnemerA } = await pages();
  const headers = { 'x-samen-agent': 'claude' };
  const made = await owner(
    'POST',
    '/v1/paginas',
    { project: 'a', soort: 'notitie', titel: 'Een notitie', status: 'gepubliceerd' },
    headers,
  );
  assert.equal(made.status, 201);
  assert.equal(made.body.auteur, 'agent:claude');
  const comment = await owner(
    'POST',
    `/v1/paginas/${made.body.id}/reacties`,
    { tekst: 'Een reactie' },
    headers,
  );
  assert.equal(comment.status, 201);

  const page = await deelnemerA.get(`/b/${made.body.id}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /door Jaap · bijgewerkt/);
  assert.match(page.text, /<strong>Jaap<\/strong>/);
  assert.doesNotMatch(page.text, /agent claude/);
});

test('an agent page shows the agent name in concept and Jaap after publication', async () => {
  const { owner, login, app, deelnemerA } = await pages();
  const email = 'eigenaar@example.org';
  const person = await owner('POST', '/v1/personen', { naam: 'Jaap', email });
  assert.equal(person.status, 201);
  const { session } = await login({ sub: 'sub-eigenaar', email, email_verified: true });
  assert.ok(session);
  const flagged = await owner('PATCH', `/v1/personen/${person.body.id}`, { eigenaar: true });
  assert.equal(flagged.status, 200);

  const made = await owner(
    'POST',
    '/v1/paginas',
    { project: 'a', soort: 'notitie', titel: 'Een paginaconcept', status: 'concept' },
    { 'x-samen-agent': 'proef' },
  );
  assert.equal(made.status, 201);
  assert.equal(made.body.auteur, 'agent:proef');
  const url = `/b/${made.body.id}`;

  const concept = await app.request(url, { headers: { cookie: session } });
  assert.equal(concept.status, 200);
  assert.match(await concept.text(), /door Jaap \(agent proef\) · bijgewerkt/);
  assert.equal((await deelnemerA.get(url)).status, 404);

  const published = await owner('PATCH', `/v1/paginas/${made.body.id}`, { status: 'gepubliceerd' });
  assert.equal(published.status, 200);
  assert.equal(published.body.auteur, 'agent:proef');
  const page = await deelnemerA.get(url);
  assert.equal(page.status, 200);
  assert.match(page.text, /door Jaap · bijgewerkt/);
});

test('a beheerder closes a task reported done in the app; a deelnemer sees no such buttons', async () => {
  const { beheerderA, deelnemerA, owner, ids } = await pages();
  await deelnemerA.post(`/t/${ids.taakA}/klaar-melden`, { tekst: 'Staat in de map' });

  const voorDeelnemer = (await deelnemerA.get(`/t/${ids.taakA}`)).text;
  for (const action of ['afronden', 'heropenen', 'vervallen'])
    assert.ok(!voorDeelnemer.includes(`/t/${ids.taakA}/${action}"`), action);
  assert.ok(!voorDeelnemer.includes('Afhandelen'));

  const voorBeheerder = (await beheerderA.get(`/t/${ids.taakA}`)).text;
  assert.ok(voorBeheerder.includes(`action="/t/${ids.taakA}/afronden"`));
  assert.ok(voorBeheerder.includes(`formaction="/t/${ids.taakA}/heropenen"`));
  assert.ok(voorBeheerder.includes(`formaction="/t/${ids.taakA}/vervallen"`));
  assert.match(voorBeheerder, /id="afhandelen-tekst"[^>]*maxlength="100000"/);

  // A deelnemer who posts it anyway: refused with the API's line, nothing changes.
  const crafted = await deelnemerA.post(`/t/${ids.taakA}/afronden`, { tekst: '' });
  assert.equal(crafted.status, 403);
  assert.ok(crafted.text.includes('dat mag alleen een beheerder van dit project'));
  assert.equal((await owner('GET', `/v1/taken/${ids.taakA}`)).body.status, 'klaar_gemeld');

  const done = await beheerderA.post(`/t/${ids.taakA}/afronden`, {
    tekst: 'Dank, ziet er goed uit',
  });
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), `/t/${ids.taakA}`);
  const t = (await owner('GET', `/v1/taken/${ids.taakA}`)).body;
  assert.equal(t.status, 'afgerond');
  assert.equal(t.reacties.at(-1).tekst, 'Dank, ziet er goed uit');
  const after = (await beheerderA.get(`/t/${ids.taakA}`)).text;
  assert.ok(after.includes('Beheerder A rondde de taak af'));
  // Closed: only reopening is left.
  assert.ok(after.includes(`action="/t/${ids.taakA}/heropenen"`));
  assert.ok(!after.includes(`/t/${ids.taakA}/afronden"`));
  assert.ok(!after.includes(`/t/${ids.taakA}/vervallen"`));
});

test('reopening and letting lapse ask why; a refusal keeps what was typed', async () => {
  const { beheerderA, owner, ids } = await pages();
  // Open: afronden and vervallen, no heropenen.
  const open = (await beheerderA.get(`/t/${ids.taakA}`)).text;
  assert.ok(open.includes(`action="/t/${ids.taakA}/afronden"`));
  assert.ok(!open.includes(`/t/${ids.taakA}/heropenen"`));

  const zonderReden = await beheerderA.post(`/t/${ids.taakA}/vervallen`, { tekst: '  ' });
  assert.equal(zonderReden.status, 422);
  assert.ok(zonderReden.text.includes('Zeg waarom de taak vervalt'));
  assert.ok(zonderReden.text.includes('id="afhandelen-fout"'));
  assert.equal((await owner('GET', `/v1/taken/${ids.taakA}`)).body.status, 'open');

  const vervallen = await beheerderA.post(`/t/${ids.taakA}/vervallen`, {
    tekst: 'Niet meer nodig',
  });
  assert.equal(vervallen.status, 303);
  assert.equal((await owner('GET', `/v1/taken/${ids.taakA}`)).body.status, 'vervallen');

  const leeg = await beheerderA.post(`/t/${ids.taakA}/heropenen`, { tekst: '' });
  assert.equal(leeg.status, 422);
  assert.ok(leeg.text.includes('heropenen vraagt een reactie'));
  assert.match(leeg.text, /id="afhandelen-tekst"[^>]*required/);

  const heropend = await beheerderA.post(`/t/${ids.taakA}/heropenen`, {
    tekst: 'Toch nog een versie in het Engels',
  });
  assert.equal(heropend.status, 303);
  const t = (await owner('GET', `/v1/taken/${ids.taakA}`)).body;
  assert.equal(t.status, 'open');
  assert.deepEqual(
    t.reacties.map((r: any) => r.tekst),
    ['Niet meer nodig', 'Toch nog een versie in het Engels'],
  );
  // From another site, or on a task of another project: nothing happens.
  const elders = await beheerderA.post(
    `/t/${ids.taakA}/afronden`,
    { tekst: '' },
    'https://elders.example',
  );
  assert.equal(elders.status, 403);
  const anderProject = await beheerderA.post(`/t/${ids.taakB}/afronden`, { tekst: '' });
  assert.equal(anderProject.status, 404);
  assert.equal((await owner('GET', `/v1/taken/${ids.taakA}`)).body.status, 'open');
  assert.equal((await owner('GET', `/v1/taken/${ids.taakB}`)).body.status, 'open');
});

test('the project page shows the open tasks per person, late ones marked', async () => {
  const { deelnemerA, beheerderA, owner, people, ids } = await pages();
  await owner('PATCH', `/v1/taken/${ids.taakA}`, { deadline: '2026-12-01' }); // voor vandaag
  await owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Later aanleveren',
    toegewezen_aan: people.deelnemerA.id,
    deadline: '2027-01-15',
  });
  await owner('POST', '/v1/taken', { project: 'a', titel: 'Nog aan niemand' });
  await owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Onder een concept',
    toegewezen_aan: people.deelnemerA.id,
    pagina: ids.conceptA,
  });
  const klaar = (await owner('POST', '/v1/taken', { project: 'a', titel: 'Al afgerond' })).body.id;
  await owner('POST', `/v1/taken/${klaar}/afronden`, {});

  const page = (await deelnemerA.get('/p/a')).text;
  const at = (s: string) => page.indexOf(s);
  assert.ok(at('Open taken') > 0, page);
  // Per person by name, "Nog niemand" last.
  assert.ok(at('<h3>Beheerder A</h3>') < at('<h3>Deelnemer A</h3>'));
  assert.ok(at('<h3>Deelnemer A</h3>') < at('<h3>Nog niemand</h3>'));
  assert.ok(page.includes('2 open, 1 te laat'));
  // Nearest deadline first, and the late one marked.
  assert.ok(at('Taak voor deelnemer A') < at('Later aanleveren'));
  const late = page.slice(at('Taak voor deelnemer A'), at('Later aanleveren'));
  assert.ok(late.includes('te laat'), late);
  assert.ok(!page.includes('Al afgerond'), 'only what is open');
  assert.ok(!page.includes('Onder een concept'), 'not for a deelnemer');
  assert.ok(!page.includes('Taak in B'));
  // The beheerder sees the task under the concept too.
  assert.ok((await beheerderA.get('/p/a')).text.includes('Onder een concept'));
});

// ------------------------------------------------------------------- SAM-18: de eigenaar

test('the eigenaar opens a task in a project he is no member of, and closes it there', async () => {
  const t = await pages();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  // Before the flag: the same 404 as anyone outside the project.
  const { session } = await t.login({
    sub: 'sub-jaap',
    email: 'jaap@example.org',
    email_verified: true,
  });
  const cookie = session!;
  const get = async (path: string) => {
    const res = await t.app.request(path, { headers: { cookie } });
    return { status: res.status, text: await res.text() };
  };
  assert.equal((await get(`/t/${t.ids.taakB}`)).status, 404);
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });

  const page = await get(`/t/${t.ids.taakB}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Taak in B/);
  // Both projects on his start page, and the project page of B.
  const start = await get('/');
  assert.match(start.text, /Project A/);
  assert.match(start.text, /Project B/);
  assert.equal((await get('/p/b')).status, 200);
  // He manages there as a beheerder does: close the task with the form.
  const res = await t.app.request(`/t/${t.ids.taakB}/afronden`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie,
      origin: PUBLIC_URL,
    },
    body: new URLSearchParams({ tekst: '' }).toString(),
  });
  assert.ok(res.status < 400, String(res.status));
  assert.equal((await t.owner('GET', `/v1/taken/${t.ids.taakB}`)).body.status, 'afgerond');
});

test("the eigenaar's CLI work is Jaap on the page, also for a deelnemer, never a former member", async () => {
  const t = await pages();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  await t.login({ sub: 'sub-jaap', email: 'jaap@example.org', email_verified: true });
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  const made = await t.owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Via de CLI',
    toegewezen_aan: t.people.deelnemerA.id,
  });
  assert.equal(made.body.log[0].actor, `persoon:${jaap.id}`);
  const page = await t.deelnemerA.get(`/t/${made.body.id}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Jaap maakte de taak aan/);
  assert.doesNotMatch(page.text, /geen lid meer/);
});

// ------------------------------------------------------------- SAM-19: Wacht op jou

test('"Wacht op jou" on the owner’s start page: a task reported done, a question unanswered', async () => {
  const t = await pages();
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  const { session } = await t.login({
    sub: 'sub-jaap',
    email: 'jaap@example.org',
    email_verified: true,
  });
  await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  const start = async () => (await t.app.request('/', { headers: { cookie: session! } })).text();

  assert.doesNotMatch(await start(), /<h2[^>]*>Wacht op jou/);
  await t.asDeelnemerA('POST', `/v1/taken/${t.ids.taakA}/klaar-melden`, {});
  await t.asDeelnemerB('POST', `/v1/taken/${t.ids.taakB}/reacties`, { tekst: 'Welk formaat?' });
  let page = await start();
  assert.match(page, /<h3>Klaar gemeld<\/h3>[\s\S]*Taak voor deelnemer A/);
  assert.match(page, /<h3>Vraag of reactie zonder antwoord<\/h3>[\s\S]*Taak in B/);
  // His answer (with the CLI) takes it off the list.
  await t.owner('POST', `/v1/taken/${t.ids.taakB}/reacties`, { tekst: 'A4.' });
  page = await start();
  assert.doesNotMatch(page, /Vraag of reactie zonder antwoord/);
  // Not on anyone else's start page, also not a beheerder's.
  assert.doesNotMatch((await t.beheerderA.get('/')).text, /Wacht op jou/);
  assert.doesNotMatch((await t.deelnemerA.get('/')).text, /Wacht op jou/);
});

test('Instellingen links to the existing pages and shows Dash-toegang to the owner or a grant holder', async () => {
  const t = await pages();
  const id = t.people.beheerderA.id;
  assert.equal((await t.owner('PATCH', `/v1/personen/${id}`, { eigenaar: true })).status, 200);

  const anon = await t.anon.get('/instellingen');
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), '/auth/login?terug=%2Finstellingen');

  const overview = await t.beheerderA.get('/instellingen');
  assert.equal(overview.status, 200);
  assert.doesNotMatch(overview.text, /Je profieltaal is Nederlands/);
  assert.match(overview.text, /Profieltaal wijzigen/);
  assert.match(overview.text, /href="\/instellingen"\s+aria-current="page"\s*>Instellingen/);
  assert.match(overview.text, /href="\/mailinstellingen">Mailinstellingen/);
  assert.match(overview.text, /href="\/dash-toegang">Dash-toegang/);
  for (const path of ['/mailinstellingen', '/dash-toegang']) {
    const subpage = await t.beheerderA.get(path);
    assert.equal(subpage.status, 200);
    assert.match(subpage.text, /href="\/instellingen"\s+aria-current="location"/);
    assert.match(subpage.text, /href="\/instellingen">Terug naar Instellingen/);
  }
  assert.doesNotMatch((await t.beheerderA.get('/mailinstellingen')).text, /href="\/dash-toegang"/);

  const participant = await t.deelnemerA.get('/instellingen');
  assert.equal(participant.status, 200);
  assert.match(participant.text, /href="\/mailinstellingen">Mailinstellingen/);
  assert.doesNotMatch(participant.text, /Dash-toegang/);
  assert.equal((await t.deelnemerA.get('/dash-toegang')).status, 404);

  assert.equal((await t.beheerderA.post('/dash-toegang', { actie: 'koppelen' })).status, 200);
  assert.equal((await t.owner('PATCH', `/v1/personen/${id}`, { eigenaar: false })).status, 200);
  assert.match(
    (await t.beheerderA.get('/instellingen')).text,
    /href="\/dash-toegang">Dash-toegang/,
  );
  assert.equal((await t.beheerderA.get('/dash-toegang')).status, 200);
});

test('Mailinstellingen lets the signed-in person turn their own mail back on after one-click unsubscribe', async () => {
  const t = await pages();
  const id = t.people.deelnemerA.id;
  const token = signLink(LINK_SECRET, 'afmelden', id, t.now());
  const stopped = await t.anon.post(
    `/m/afmelden?t=${token}`,
    { 'List-Unsubscribe': 'One-Click' },
    null,
  );
  assert.equal(stopped.status, 200);
  assert.match(stopped.text, /href="\/mailinstellingen"/);
  const own = '/v1/mijn-mailinstellingen';
  assert.equal((await t.asDeelnemerA('GET', own)).body.afgemeld, true);
  assert.equal((await t.anon.get('/mailinstellingen')).status, 303);
  const form = await t.deelnemerA.get('/mailinstellingen');
  assert.match(form.text, /Je bent afgemeld voor alle mail/);
  assert.match(form.text, /Zet mail weer aan/);
  assert.equal(
    (
      await t.deelnemerA.post(
        '/mailinstellingen',
        { niveau: 'dagmail', hervatten: 'ja' },
        'https://anders.example',
      )
    ).status,
    403,
  );
  assert.equal(
    (await t.deelnemerA.post('/mailinstellingen', { niveau: 'onbekend', hervatten: 'ja' })).status,
    422,
  );
  assert.equal((await t.asDeelnemerA('GET', own)).body.afgemeld, true);
  const saved = await t.deelnemerA.post('/mailinstellingen', {
    niveau: 'dagmail',
    hervatten: 'ja',
  });
  assert.equal(saved.status, 303);
  const result = await t.deelnemerA.get(saved.headers.get('location')!);
  assert.match(result.text, /Je mailinstellingen zijn opgeslagen/);
  assert.match(result.text, /value="dagmail"\s+checked/);
  assert.doesNotMatch(result.text, /Zet mail weer aan/);
  assert.deepEqual((await t.asDeelnemerA('GET', own)).body, {
    niveau: 'dagmail',
    afgemeld: false,
    herinneringen_uit: false,
    snooze_tot: null,
  });
  assert.equal((await t.asDeelnemerB('GET', own)).body.niveau, 'alles');
});

test('Mailinstellingen uses the session identity and rejects project tokens and extra fields', async () => {
  const t = await pages();
  const path = '/v1/mijn-mailinstellingen';
  assert.equal((await t.asAgentA('GET', path)).status, 404);
  assert.equal((await t.asAgentA('PATCH', path, { niveau: 'dagmail' })).status, 404);
  assert.equal(
    (await t.asDeelnemerA('PATCH', path, { niveau: 'dagmail', persoon: t.people.deelnemerB.id }))
      .status,
    422,
  );
  assert.equal((await t.asDeelnemerA('GET', path)).body.niveau, 'alles');

  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { snooze_tot: '2026-12-10' });
  const result = await t.deelnemerA.post('/mailinstellingen', { niveau: 'eigen-taken' });
  assert.equal(result.status, 303);
  assert.equal((await t.asDeelnemerA('GET', path)).body.snooze_tot, '2026-12-10');
  await t.deelnemerA.post('/mailinstellingen', { niveau: 'eigen-taken', pauze_stoppen: 'ja' });
  assert.equal((await t.asDeelnemerA('GET', path)).body.snooze_tot, null);
});

test('the task forms save, preserve older text and guard concurrent edits', async () => {
  const t = await pages();
  const make = await t.deelnemerA.get(`/p/a/taak?pagina=${t.ids.gepubliceerdA}`);
  assert.equal(make.status, 200);
  assert.match(make.text, /Nieuwe taak/);
  const created = await t.deelnemerA.post('/p/a/taak', {
    titel: 'Eerste titel',
    beschrijving: 'Eerdere beschrijving',
    deadline: '2026-12-10',
    pagina: t.ids.gepubliceerdA,
  });
  assert.equal(created.status, 303, created.text);
  const task = created.headers.get('location')!;
  const edit = await t.deelnemerA.get(task + '/bewerken');
  const revisie = edit.text.match(/name="revisie" value="(\d+)"/)?.[1];
  assert.ok(revisie);
  assert.equal(
    (
      await t.deelnemerA.post(task + '/bewerken', {
        titel: 'Bewaarde titel',
        beschrijving: 'Nieuwe tekst',
        deadline: '2026-12-12',
        revisie,
      })
    ).status,
    303,
  );
  const conflict = await t.deelnemerA.post(task + '/bewerken', {
    titel: 'Nog niet opgeslagen',
    beschrijving: 'Concepttekst',
    deadline: '2026-12-13',
    revisie,
  });
  assert.equal(conflict.status, 409);
  assert.match(conflict.text, /Nog niet opgeslagen/);
  assert.match(conflict.text, /Huidige titel: Bewaarde titel/);
  assert.equal(
    (await t.deelnemerA.post(task + '/bewerken', { titel: 'Ongewenst' }, 'https://other.example'))
      .status,
    403,
  );
  const history = await t.deelnemerA.get(task);
  assert.match(history.text, /van “Eerste titel” naar “Bewaarde titel”/);
  assert.match(history.text, /van “Eerdere beschrijving” naar “Nieuwe tekst”/);
  assert.match(history.text, /van “10 december 2026” naar “12 december 2026”/);
});

test('the postponement picker starts on the day after the task deadline', async () => {
  const t = await pages();
  const task = `/t/${t.ids.taakA}`;
  const picker = /<input[^>]*id="uitstel-datum"[^>]*>/;
  const withoutDeadline = (await t.deelnemerA.get(task)).text.match(picker)?.[0];
  assert.ok(withoutDeadline);
  assert.doesNotMatch(withoutDeadline, /\bmin=/);

  assert.equal(
    (await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { deadline: '2026-12-31' })).status,
    200,
  );
  assert.match((await t.deelnemerA.get(task)).text, /id="uitstel-datum"\s+min="2027-01-01"/);

  const refused = await t.deelnemerA.post(task + '/uitstel', {
    deadline: '2026-12-31',
    tekst: 'Ik heb meer tijd nodig.',
  });
  assert.equal(refused.status, 422);
  assert.match(refused.text, /kies een datum na de huidige deadline/);
  assert.match(refused.text, /id="uitstel-datum"\s+min="2027-01-01"\s+value="2026-12-31"/);

  const accepted = await t.deelnemerA.post(task + '/uitstel', {
    deadline: '2027-01-01',
    tekst: 'Ik heb meer tijd nodig.',
  });
  assert.equal(accepted.status, 303);
});

test('from Wacht op jou the owner can take over a request without opening the task', async () => {
  const t = await pages();
  await t.owner('PATCH', `/v1/personen/${t.people.beheerderA.id}`, { eigenaar: true });
  const task = `/t/${t.ids.taakA}`;
  assert.equal(
    (
      await t.deelnemerA.post(task + '/uitstel', {
        deadline: '2026-12-21',
        tekst: 'Ik heb meer tijd nodig.',
      })
    ).status,
    303,
  );
  const home = await t.beheerderA.get('/');
  assert.match(home.text, /Uitstelverzoeken/);
  assert.match(home.text, /Ik heb meer tijd nodig/);
  assert.match(home.text, /Overnemen/);
  assert.match(home.text, /Antwoorden/);
  const verzoek = home.text.match(/name="verzoek" value="(\d+)"/)?.[1];
  assert.ok(verzoek);
  const done = await t.beheerderA.post(task + '/uitstel-behandelen', { verzoek, overzicht: '1' });
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), '/#wacht-op-jou');
  assert.doesNotMatch((await t.beheerderA.get('/')).text, /Uitstelverzoeken/);
  assert.match((await t.deelnemerA.get(task)).text, /deadline van “geen” naar “21 december 2026”/);
});

test('editing a project question keeps its owner outside the project membership', async () => {
  const t = await pages();
  const eigenaar = t.people.deelnemerB;
  assert.equal(
    (await t.owner('PATCH', '/v1/personen/' + eigenaar.id, { eigenaar: true })).status,
    200,
  );
  const created = await t.deelnemerA.post('/p/a/taak', { voor: 'vraag', titel: 'Projectvraag' });
  assert.equal(created.status, 303);
  const path = created.headers.get('location')!;
  const edit = await t.beheerderA.get(path + '/bewerken');
  assert.equal(edit.status, 200);
  const selected = edit.text.match(/<option value="([^"]+)"\s+selected>([^<]+)<\/option>/);
  assert.ok(selected?.[1]);
  assert.equal(selected[2], eigenaar.naam);
  const revision = edit.text.match(/name="revisie" value="(\d+)"/);
  assert.ok(revision?.[1]);
  const saved = await t.beheerderA.post(path + '/bewerken', {
    voor: selected[1],
    titel: 'Aangepaste vraag',
    revisie: revision[1],
  });
  assert.equal(saved.status, 303, saved.text);
  const task = await t.owner('GET', '/v1/taken/' + path.split('/').pop());
  assert.equal(task.body.titel, 'Aangepaste vraag');
  assert.equal(task.body.toegewezen_aan.id, eigenaar.id);
});

test('the task page shows the assignment warning after the form redirects', async () => {
  const t = await pages();
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerA.id}`, { afgemeld: true });
  const result = await t.beheerderA.post('/p/a/taak', {
    titel: 'Controleer de afspraak',
    voor: String(t.people.deelnemerA.id),
  });
  assert.equal(result.status, 303);
  const url = result.headers.get('location')!;
  assert.match((await t.beheerderA.get(url)).text, /Deze persoon heeft zich afgemeld/);
  assert.doesNotMatch(
    (await t.deelnemerA.get(url.split('?')[0]!)).text,
    /Deze persoon heeft zich afgemeld/,
  );
});

test('extension refusals tell an English participant which field to correct', async () => {
  const t = await pages();
  t.db
    .prepare("UPDATE personen SET profieltaal = 'en', profieltaal_subject = subject WHERE id = ?")
    .run(t.people.deelnemerA.id);
  const task = t.ids.taakA;
  assert.equal(
    (await t.owner('PATCH', `/v1/taken/${task}`, { deadline: '2026-12-31' })).status,
    200,
  );
  for (const [deadline, tekst, expected] of [
    ['2027-01-01', '   ', 'Check the reason for your extension request.'],
    ['2026-12-31', 'More time', 'Choose a date after the current deadline.'],
    ['invalid', 'More time', 'Choose a date after the current deadline.'],
  ] as const) {
    const res = await t.deelnemerA.post(`/t/${task}/uitstel`, { deadline, tekst });
    assert.equal(res.status, 422);
    assert.ok(res.text.includes(expected));
  }
});

test('preview explains an invalid task block in English and preserves its source', async () => {
  const t = await pages();
  t.db
    .prepare("UPDATE personen SET profieltaal = 'en', profieltaal_subject = subject WHERE id = ?")
    .run(t.people.deelnemerA.id);
  const input = {
    soort: 'idee',
    titel: 'Originele titel',
    tekst: ['```samen:taak', 'id: <naam>', '```'].join('\n'),
  };
  const res = await t.deelnemerA.post('/p/a/voorbeeld', input);
  assert.equal(res.status, 200);
  assert.match(
    res.text,
    /Block samen:taak was not recognised \(id: enter a task ID of seven hexadecimal characters\)/,
  );
  assert.match(res.text, /<pre><code>id: &lt;naam&gt;\s*<\/code>/);
});

test('only the Camp owner can archive and reactivate a project in the browser', async () => {
  const t = await pages();
  const path = '/p/a/status';
  const api = '/v1/projecten/a/status';
  const archive = { status: 'gearchiveerd' };
  const reactivate = { status: 'actief' };
  assert.doesNotMatch((await t.beheerderA.get('/p/a')).text, /Projectbeheer/);
  assert.equal((await t.beheerderA.post(path, archive)).status, 404);
  assert.equal((await t.deelnemerA.post(path, archive)).status, 404);
  assert.equal((await t.anon.post(path, archive)).status, 401);
  assert.equal((await t.asAgentA('PATCH', api, archive)).status, 404);
  assert.equal((await t.asBeheerderA('PATCH', api, archive)).status, 404);

  // The Camp owner can manage projects even without a membership.
  await t.owner('PATCH', `/v1/personen/${t.people.deelnemerB.id}`, { eigenaar: true });
  const camp = t.deelnemerB;
  const before = await camp.get('/p/a');
  assert.match(before.text, /Project archiveren/);
  assert.equal((await camp.get(path)).status, 404);
  assert.equal((await camp.post(path, archive, 'https://ander.example')).status, 403);
  assert.equal((await camp.post(path, {})).status, 422);
  assert.equal((await t.asDeelnemerB('PATCH', api, { ...archive, naam: 'Anders' })).status, 422);
  assert.equal((await t.owner('GET', '/v1/projecten/a')).body.status, 'actief');
  assert.equal((await camp.post('/p/onbekend/status', archive)).status, 404);
  const archived = await camp.post(path, archive);
  assert.equal(archived.status, 303);
  assert.equal(archived.headers.get('location'), '/p/a');
  assert.equal((await camp.post(path, archive)).status, 303);
  const detail = await camp.get('/p/a');
  assert.match(detail.text, /Dit project is gearchiveerd/);
  assert.match(detail.text, /Project heractiveren/);
  assert.match(detail.text, /Taak voor deelnemer A/);
  assert.match(detail.text, /Gepubliceerd in A/);
  assert.doesNotMatch(detail.text, /href="\/p\/a\/taak"/);
  assert.doesNotMatch((await t.deelnemerA.get('/')).text, /Gearchiveerde projecten/);
  const home = await camp.get('/');
  assert.match(home.text, /Gearchiveerde projecten[\s\S]*href="\/p\/a"/);
  assert.doesNotMatch(home.text, /<option value="a"/);

  assert.equal((await camp.post(path, reactivate)).status, 303);
  const restored = (await camp.get('/')).text;
  assert.match(restored, /<option value="a"/);
  assert.match(restored, /href="\/p\/a"/);
  assert.doesNotMatch((await camp.get('/')).text, /Gearchiveerde projecten/);
  assert.equal((await t.owner('GET', '/v1/projecten/a')).body.status, 'actief');
});

test('a comment under a task mentions someone who sees it, with and without the script (SAM-58)', async () => {
  const { deelnemerA, deelnemerB, ids, people, asDeelnemerA, asBeheerderA } = await pages();
  const path = `/t/${ids.taakA}`;
  const page = await deelnemerA.get(path);
  assert.equal(page.status, 200);
  const form = /<form[^>]*action="\/t\/[^"]+\/reacties"[^>]*>[\s\S]*?<\/form>/.exec(page.text)?.[0];
  assert.ok(form, 'the comment form');
  assert.match(form, /data-mention-editor/);
  assert.ok(form.includes(`data-mention-url="${path}/vermeldingen"`));
  assert.match(form, /<textarea[^>]*id="reactie-tekst"[^>]*data-mention-text/);
  assert.match(form, /name="vermeldingposities" value="\[\]"/);
  // Without the script: a list of who sees the task, nobody from another project.
  const select =
    /<select id="reactie-vermeldingen" name="vermeldingen" multiple>[\s\S]*?<\/select>/.exec(
      form,
    )?.[0];
  assert.ok(select);
  assert.ok(select.includes(`<option value="${people.beheerderA.id}">Beheerder A</option>`));
  assert.ok(!select.includes('Deelnemer B'));
  assert.match(page.text, /<script src="\/passages.js" nonce="[^"]+" defer><\/script>/);

  // The search route of the script, as this person.
  const search = await deelnemerA.get(`${path}/vermeldingen?q=beheer`);
  assert.deepEqual(JSON.parse(search.text), [{ id: people.beheerderA.id, naam: 'Beheerder A' }]);
  assert.equal((await deelnemerB.get(`${path}/vermeldingen?q=beheer`)).status, 404);

  // Typed with the script: an inline position. Posted without it: a choice from the list.
  const tekst = 'Vraag aan\r\n@Beheerder A: klopt dit?';
  const start = 'Vraag aan\n'.length;
  const posted = await deelnemerA.post(path + '/reacties', {
    tekst,
    vermeldingen: String(people.beheerderA.id),
    vermeldingposities: JSON.stringify([
      { id: people.beheerderA.id, start, end: start + '@Beheerder A'.length },
    ]),
  });
  assert.equal(posted.status, 303);
  const reactie = (await asDeelnemerA('GET', '/v1/taken/' + ids.taakA)).body.reacties.at(-1);
  assert.equal(reactie.tekst, 'Vraag aan\n**@Beheerder A**: klopt dit?');
  assert.deepEqual(reactie.vermeldingen, [{ id: people.beheerderA.id, naam: 'Beheerder A' }]);
  const after = await deelnemerA.get(path);
  assert.match(after.text, /<strong>@Beheerder A<\/strong>: klopt dit\?/);
  assert.doesNotMatch(after.text, /class="comment-mentions"/);
  const inbox = (await asBeheerderA('GET', '/v1/mijn-meldingen')).body;
  assert.equal(inbox.items[0].vermeld, 1);

  // Someone outside the project: refused, the text stays, the choice does not.
  const refused = await deelnemerA.post(path + '/reacties', {
    tekst: 'Voor buiten',
    vermeldingen: String(people.deelnemerB.id),
  });
  assert.equal(refused.status, 422);
  assert.match(refused.text, /Voor buiten<\/textarea>/);
  assert.ok(!refused.text.includes(`value="${people.deelnemerB.id}" checked`));
  assert.ok(!refused.text.includes('Deelnemer B'));
});

test('a comment under a page mentions someone who sees it, with and without the script (SAM-66)', async () => {
  const { deelnemerA, deelnemerB, beheerderA, ids, people, owner, asDeelnemerA, asBeheerderA } =
    await pages();
  const path = `/b/${ids.gepubliceerdA}`;
  const page = await deelnemerA.get(path);
  assert.equal(page.status, 200);
  const formOf = (text: string) =>
    /<form[^>]*action="\/b\/[^"]+\/reacties"[^>]*>[\s\S]*?<\/form>/.exec(text)?.[0] ?? '';
  const form = formOf(page.text);
  assert.ok(form, 'the comment form');
  assert.match(form, /data-mention-editor/);
  // Its own search: who sees the page, not the wider circle of /b/<id>/vermeldingen.
  assert.ok(form.includes(`data-mention-url="${path}/reacties/vermeldingen"`));
  assert.match(form, /<textarea[^>]*id="reactie-tekst"[^>]*data-mention-text/);
  assert.match(form, /name="vermeldingposities" value="\[\]"/);
  const select =
    /<select id="reactie-vermeldingen" name="vermeldingen" multiple>[\s\S]*?<\/select>/.exec(
      form,
    )?.[0];
  assert.ok(select);
  assert.ok(select.includes(`<option value="${people.beheerderA.id}">Beheerder A</option>`));
  assert.ok(!select.includes('Deelnemer B'));
  assert.match(page.text, /<script src="\/passages.js" nonce="[^"]+" defer><\/script>/);

  const search = await deelnemerA.get(`${path}/reacties/vermeldingen?q=beheer`);
  assert.deepEqual(JSON.parse(search.text), [{ id: people.beheerderA.id, naam: 'Beheerder A' }]);
  assert.equal((await deelnemerB.get(`${path}/reacties/vermeldingen?q=beheer`)).status, 404);

  // Typed with the script: an inline position. Posted without it: a choice from the list.
  const tekst = 'Vraag aan\r\n@Beheerder A: klopt dit?';
  const start = 'Vraag aan\n'.length;
  const posted = await deelnemerA.post(path + '/reacties', {
    tekst,
    vermeldingen: String(people.beheerderA.id),
    vermeldingposities: JSON.stringify([
      { id: people.beheerderA.id, start, end: start + '@Beheerder A'.length },
    ]),
  });
  assert.equal(posted.status, 303);
  const reactie = (await asDeelnemerA('GET', '/v1/paginas/' + ids.gepubliceerdA)).body.reacties.at(
    -1,
  );
  assert.equal(reactie.tekst, 'Vraag aan\n**@Beheerder A**: klopt dit?');
  assert.deepEqual(reactie.vermeldingen, [{ id: people.beheerderA.id, naam: 'Beheerder A' }]);
  assert.match((await deelnemerA.get(path)).text, /<strong>@Beheerder A<\/strong>: klopt dit\?/);
  const inbox = (await asBeheerderA('GET', '/v1/mijn-meldingen')).body;
  assert.equal(inbox.items[0].soort, 'pagina.reactie');
  assert.equal(inbox.items[0].vermeld, 1);
  assert.match((await beheerderA.get('/meldingen')).text, /Vermeld in een reactie/);

  // Someone outside the project: refused, the text stays, the choice does not.
  const refused = await deelnemerA.post(path + '/reacties', {
    tekst: 'Voor buiten',
    vermeldingen: String(people.deelnemerB.id),
  });
  assert.equal(refused.status, 422);
  assert.match(refused.text, /Voor buiten<\/textarea>/);
  assert.ok(!refused.text.includes(`value="${people.deelnemerB.id}" checked`));
  assert.ok(!formOf(refused.text).includes('Deelnemer B'));

  // A page in concept takes no comments: no form, no editor, no names.
  const concept = await beheerderA.get(`/b/${ids.conceptA}`);
  assert.equal(concept.status, 200);
  assert.equal(formOf(concept.text), '');
  assert.deepEqual(
    JSON.parse((await beheerderA.get(`/b/${ids.conceptA}/reacties/vermeldingen?q=b`)).text),
    [],
  );
  await owner('PATCH', `/v1/paginas/${ids.conceptA}`, { status: 'gepubliceerd' });
  assert.match(formOf((await beheerderA.get(`/b/${ids.conceptA}`)).text), /data-mention-editor/);
});

test('under a page in concept the comment form says mentioning waits for publishing (SAM-59)', async () => {
  const { beheerderA, owner, ids, people } = await pages();
  const taak = (
    await owner('POST', '/v1/taken', { project: 'a', titel: 'Onder concept', pagina: ids.conceptA })
  ).body.id;
  const path = `/t/${taak}`;
  const form = (text: string) =>
    /<form[^>]*action="\/t\/[^"]+\/reacties"[^>]*>[\s\S]*?<\/form>/.exec(text)?.[0] ?? '';
  const page = await beheerderA.get(path);
  assert.equal(page.status, 200);
  const concept = form(page.text);
  assert.ok(concept, 'the comment form');
  assert.doesNotMatch(concept, /data-mention-editor|data-mention-text|name="vermeldingen"/);
  assert.match(
    concept,
    /<p class="hint">Iemand vermelden kan zodra de pagina gepubliceerd is\.<\/p>/,
  );
  assert.doesNotMatch(page.text, /passages\.js/);
  assert.deepEqual(JSON.parse((await beheerderA.get(`${path}/vermeldingen?q=b`)).text), []);

  // A stale form that still names someone: refused, the text stays.
  const refused = await beheerderA.post(path + '/reacties', {
    tekst: 'Nog even niet',
    vermeldingen: String(people.beheerderA.id),
  });
  assert.equal(refused.status, 422);
  assert.match(refused.text, /vermelden kan zodra de pagina gepubliceerd is/);
  assert.match(refused.text, /Nog even niet<\/textarea>/);

  // Published: the editor is back, the line is gone.
  await owner('PATCH', `/v1/paginas/${ids.conceptA}`, { status: 'gepubliceerd' });
  const after = await beheerderA.get(path);
  assert.match(form(after.text), /data-mention-editor/);
  assert.doesNotMatch(after.text, /Iemand vermelden kan zodra/);
});

test('comment link suggestions use the reader’s task and page access', async () => {
  const { deelnemerA, deelnemerB, beheerderA, ids, owner, people } = await pages();
  const taakOnderConcept = (
    await owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Proef taak in concept',
      pagina: ids.conceptA,
    })
  ).body.id;
  const zichtbareTaak = (await owner('POST', '/v1/taken', { project: 'a', titel: 'Proef taak' }))
    .body.id;
  const verborgenPagina = (
    await owner('POST', '/v1/paginas', {
      project: 'b',
      titel: 'Proef pagina in B',
      tekst: 'Proef',
      status: 'gepubliceerd',
    })
  ).body.id;
  const opties = [
    `/t/${ids.taakA}/vermeldingen`,
    `/b/${ids.gepubliceerdA}/reacties/vermeldingen`,
    `/b/${ids.gepubliceerdA}/vermeldingen`,
  ].map((path) => path + '?q=proef&links=1');
  for (const url of opties) {
    const deelnemer = JSON.parse((await deelnemerA.get(url)).text);
    assert.deepEqual(deelnemer, [{ href: `/t/${zichtbareTaak}`, naam: 'Proef taak' }]);
    assert.ok(!deelnemer.some(({ href }: { href: string }) => href === `/b/${verborgenPagina}`));
    assert.equal((await deelnemerB.get(url)).status, 404);
    const beheerder = JSON.parse((await beheerderA.get(url)).text);
    assert.ok(beheerder.some(({ href }: { href: string }) => href === `/t/${taakOnderConcept}`));
  }
  const linkTekst = '@Proef taak';
  const tekst = `${linkTekst} en @Beheerder A`;
  const post = await deelnemerA.post(`/t/${ids.taakA}/reacties`, {
    tekst,
    vermeldingen: String(people.beheerderA.id),
    vermeldingposities: JSON.stringify([
      { href: `/t/${zichtbareTaak}`, start: 0, end: linkTekst.length },
      { href: 'https://example.org', start: linkTekst.length + 4, end: tekst.length },
    ]),
  });
  assert.equal(post.status, 303);
  const html = (await deelnemerA.get(`/t/${ids.taakA}`)).text;
  assert.ok(
    html.includes(`href="/t/${zichtbareTaak}" rel="noopener noreferrer nofollow">@Proef taak</a>`),
  );
  assert.doesNotMatch(html, /href="https:\/\/example.org"/);
});
