// SAM-2's klaar-als: a deelnemer of project A sees and changes nothing of project B (list,
// detail, prefix, comment, report done); a project token outside its project gets 403; a new
// route is closed by default. Hidden and unknown give the same answer throughout.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parked, PROJECT_TOKEN, PUBLIC_URL, settle, setupAuth, twoProjects } from '../testing.ts';

type Res = { status: number; body: any };

/** Hidden must look exactly like unknown: same status, same line apart from the id itself. */
function sameAsUnknown(
  hidden: Res,
  unknown: Res,
  hiddenId: string,
  unknownId: string,
  status = 404,
) {
  assert.equal(hidden.status, status, JSON.stringify(hidden.body));
  assert.equal(unknown.status, status, JSON.stringify(unknown.body));
  const words = (line: unknown, id: string) =>
    String(line)
      .split(' ')
      .map((w) => (w === id ? '<id>' : w))
      .join(' ');
  assert.equal(words(hidden.body.error, hiddenId), words(unknown.body.error, unknownId));
}

const NONE = 'fffffff';

test('a deelnemer of A: lists hold nothing of B', async () => {
  const { asDeelnemerA, ids } = await twoProjects();
  const taken = (await asDeelnemerA('GET', '/v1/taken?alle=1')).body;
  assert.deepEqual(new Set(taken.map((t: any) => t.project)), new Set(['a']));
  assert.ok(!taken.some((t: any) => t.id === ids.taakB));
  assert.deepEqual(
    (await asDeelnemerA('GET', '/v1/projecten?alle=1')).body.map((p: any) => [p.slug, p.rol]),
    [['a', 'deelnemer']],
  );
  // The concept briefing in A is not his to see either.
  assert.deepEqual(
    (await asDeelnemerA('GET', '/v1/paginas')).body.map((b: any) => b.id),
    [ids.gepubliceerdA],
  );
  // Filters that point into B answer like filters that point nowhere.
  sameAsUnknown(
    await asDeelnemerA('GET', '/v1/taken?project=b'),
    await asDeelnemerA('GET', '/v1/taken?project=nergens'),
    'b',
    'nergens',
  );
  sameAsUnknown(
    await asDeelnemerA('GET', '/v1/paginas?project=b'),
    await asDeelnemerA('GET', '/v1/paginas?project=nergens'),
    'b',
    'nergens',
  );
  sameAsUnknown(
    await asDeelnemerA('GET', '/v1/taken?persoon=deel-b@example.org'),
    await asDeelnemerA('GET', '/v1/taken?persoon=niemand@example.org'),
    'deel-b@example.org',
    'niemand@example.org',
  );
  assert.deepEqual((await asDeelnemerA('GET', `/v1/taken?pagina=${ids.paginaB}`)).body, []);
});

test('a deelnemer of A: details and prefixes of B look like unknown ids', async () => {
  const { asDeelnemerA, ids } = await twoProjects();
  sameAsUnknown(
    await asDeelnemerA('GET', `/v1/taken/${ids.taakB}`),
    await asDeelnemerA('GET', `/v1/taken/${NONE}`),
    ids.taakB,
    NONE,
  );
  sameAsUnknown(
    await asDeelnemerA('GET', `/v1/paginas/${ids.paginaB}`),
    await asDeelnemerA('GET', `/v1/paginas/${NONE}`),
    ids.paginaB,
    NONE,
  );
  sameAsUnknown(
    await asDeelnemerA('GET', `/v1/paginas/${ids.conceptA}`),
    await asDeelnemerA('GET', `/v1/paginas/${NONE}`),
    ids.conceptA,
    NONE,
  );
  sameAsUnknown(
    await asDeelnemerA('GET', '/v1/projecten/b'),
    await asDeelnemerA('GET', '/v1/projecten/nergens'),
    'b',
    'nergens',
  );
  sameAsUnknown(
    await asDeelnemerA('GET', '/v1/projecten/b/leden'),
    await asDeelnemerA('GET', '/v1/projecten/nergens/leden'),
    'b',
    'nergens',
  );
  // An id is exact: a prefix of B's task finds nothing, and says so like any other prefix.
  const prefix = ids.taakB.slice(0, 4);
  const res = await asDeelnemerA('GET', `/v1/taken/${prefix}`);
  assert.equal(res.status, 422);
  assert.deepEqual(res.body, (await asDeelnemerA('GET', '/v1/taken/ffff')).body);
});

test('a deelnemer of A: comment, report done and other writes on B change nothing', async () => {
  const { asDeelnemerA, owner, ids } = await twoProjects();
  const writes: [string, string, unknown][] = [
    ['POST', 'reacties', { tekst: 'via de achterdeur' }],
    ['POST', 'klaar-melden', {}],
    ['POST', 'afronden', {}],
    ['POST', 'vervallen', {}],
    ['POST', 'heropenen', { tekst: 'nog eens' }],
    ['PATCH', '', { titel: 'gekaapt' }],
  ];
  for (const [method, action, body] of writes) {
    const path = (id: string) => `/v1/taken/${id}${action ? `/${action}` : ''}`;
    sameAsUnknown(
      await asDeelnemerA(method, path(ids.taakB), body),
      await asDeelnemerA(method, path(NONE), body),
      ids.taakB,
      NONE,
    );
  }
  sameAsUnknown(
    await asDeelnemerA('POST', '/v1/taken', { project: 'b', titel: 'erbij' }),
    await asDeelnemerA('POST', '/v1/taken', { project: 'nergens', titel: 'erbij' }),
    'b',
    'nergens',
  );
  const b = (await owner('GET', `/v1/taken/${ids.taakB}`)).body;
  assert.equal(b.status, 'open');
  assert.equal(b.titel, 'Taak in B');
  assert.deepEqual(b.reacties, []);
  assert.deepEqual(
    b.log.map((e: any) => e.soort),
    ['taak.aangemaakt'],
  );
  assert.deepEqual((await owner('GET', '/v1/taken?project=b')).body.length, 1);
});

test('a deelnemer within A: own task done, comments; not someone else’s, not beheer', async () => {
  const { asDeelnemerA, people, ids } = await twoProjects();
  const done = await asDeelnemerA('POST', `/v1/taken/${ids.taakA}/klaar-melden`, {
    tekst: 'staat in de map',
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.status, 'klaar_gemeld');
  const actor = `persoon:${people.deelnemerA.id}`;
  assert.equal(done.body.reacties[0].auteur, actor);
  assert.equal(done.body.log.at(-1).actor, actor);

  const other = await asDeelnemerA('POST', `/v1/taken/${ids.taakBeheerA}/klaar-melden`, {});
  assert.equal(other.status, 403);
  const comment = await asDeelnemerA('POST', `/v1/taken/${ids.taakBeheerA}/reacties`, {
    tekst: 'ik kijk mee',
  });
  assert.equal(comment.status, 201);
  assert.equal(comment.body.reacties[0].auteur, actor);

  for (const [method, path, body] of [
    ['POST', `/v1/taken/${ids.taakA}/afronden`, {}],
    ['POST', '/v1/paginas', { project: 'a', titel: 'zelf erbij' }],
  ] as const) {
    const res = await asDeelnemerA(method, path, body);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.equal(res.body.error, 'dat mag alleen een beheerder van dit project');
  }
});

test('what a person sees of others: id, naam and rol, no mail address or subject', async () => {
  const { asDeelnemerA, ids } = await twoProjects();
  const project = (await asDeelnemerA('GET', '/v1/projecten/a')).body;
  assert.equal(project.rol, 'deelnemer');
  for (const lid of project.leden) assert.deepEqual(Object.keys(lid).sort(), ['id', 'naam', 'rol']);
  assert.deepEqual((await asDeelnemerA('GET', '/v1/projecten/a/leden')).body, project.leden);
  const task = (await asDeelnemerA('GET', `/v1/taken/${ids.taakBeheerA}`)).body;
  assert.deepEqual(Object.keys(task.toegewezen_aan).sort(), ['id', 'naam']);
  for (const t of (await asDeelnemerA('GET', '/v1/taken')).body)
    assert.equal(t.toegewezen_aan.email, undefined);
  const briefing = (await asDeelnemerA('GET', `/v1/paginas/${ids.gepubliceerdA}`)).body;
  assert.equal(briefing.titel, 'Gepubliceerd in A');
});

test('a beheerder of A runs A and nothing of B; names from B look unknown', async () => {
  const { asBeheerderA, people, ids } = await twoProjects();
  const made = await asBeheerderA('POST', '/v1/taken', {
    project: 'a',
    titel: 'Nieuw in A',
    toegewezen_aan: people.deelnemerA.id,
    deadline: '2026-12-18',
    pagina: ids.gepubliceerdA,
  });
  assert.equal(made.status, 201);
  assert.equal(made.body.log[0].actor, `persoon:${people.beheerderA.id}`);
  assert.equal((await asBeheerderA('GET', `/v1/paginas/${ids.conceptA}`)).status, 200);
  assert.equal(
    (await asBeheerderA('POST', `/v1/taken/${ids.taakA}/afronden`, { tekst: 'kreeg het per mail' }))
      .body.status,
    'afgerond',
  );
  assert.equal((await asBeheerderA('GET', '/v1/projecten/a/leden')).body.length, 2);

  sameAsUnknown(
    await asBeheerderA('POST', '/v1/taken', { project: 'b', titel: 'erbij' }),
    await asBeheerderA('POST', '/v1/taken', { project: 'nergens', titel: 'erbij' }),
    'b',
    'nergens',
  );
  // Someone from B, or a briefing from B, named in a write in A: the same as unknown.
  sameAsUnknown(
    await asBeheerderA('PATCH', `/v1/taken/${ids.taakBeheerA}`, {
      toegewezen_aan: 'deel-b@example.org',
    }),
    await asBeheerderA('PATCH', `/v1/taken/${ids.taakBeheerA}`, {
      toegewezen_aan: 'niemand@example.org',
    }),
    'deel-b@example.org',
    'niemand@example.org',
    422,
  );
  sameAsUnknown(
    await asBeheerderA('POST', '/v1/taken', { project: 'a', titel: 'x', pagina: ids.paginaB }),
    await asBeheerderA('POST', '/v1/taken', { project: 'a', titel: 'x', pagina: NONE }),
    ids.paginaB,
    NONE,
  );
  sameAsUnknown(
    await asBeheerderA('PATCH', `/v1/paginas/${ids.paginaB}`, { titel: 'gekaapt' }),
    await asBeheerderA('PATCH', `/v1/paginas/${NONE}`, { titel: 'gekaapt' }),
    ids.paginaB,
    NONE,
  );
});

test('a project token reaches its own project only: everything outside is the same 403', async () => {
  const { asAgentA, owner, ids } = await twoProjects();
  const outside = { status: 403, body: { error: 'dit token ziet alleen project a' } };
  assert.deepEqual(await asAgentA('GET', `/v1/taken/${ids.taakB}`), outside);
  assert.deepEqual(await asAgentA('GET', `/v1/taken/${NONE}`), outside);
  assert.deepEqual(await asAgentA('GET', '/v1/taken?project=b'), outside);
  assert.deepEqual(await asAgentA('GET', '/v1/projecten/b'), outside);
  assert.deepEqual(await asAgentA('GET', `/v1/paginas/${ids.paginaB}`), outside);
  assert.deepEqual(await asAgentA('POST', '/v1/taken', { project: 'b', titel: 'x' }), outside);
  assert.deepEqual(
    await asAgentA('POST', `/v1/taken/${ids.taakB}/reacties`, { tekst: 'x' }),
    outside,
  );
  assert.deepEqual(await asAgentA('POST', `/v1/taken/${ids.taakB}/afronden`, {}), outside);
  assert.deepEqual(await asAgentA('GET', '/v1/taken?persoon=deel-b@example.org'), outside);
  assert.deepEqual((await asAgentA('GET', '/v1/taken')).body.map((t: any) => t.project).sort(), [
    'a',
    'a',
  ]);
  assert.deepEqual(
    (await asAgentA('GET', '/v1/projecten')).body.map((p: any) => [p.slug, p.rol]),
    [['a', 'projecttoken']],
  );

  // Inside: it works, and the log names the token, whatever X-Samen-Agent says.
  const made = await asAgentA(
    'POST',
    '/v1/taken',
    { project: 'a', titel: 'Van de agent' },
    { 'x-samen-agent': 'iemand-anders' },
  );
  assert.equal(made.status, 201);
  assert.equal(made.body.log[0].actor, 'agent:a-agent');
  assert.equal((await asAgentA('GET', `/v1/paginas/${ids.conceptA}`)).status, 200);
  assert.equal(
    (await asAgentA('POST', `/v1/taken/${ids.taakA}/reacties`, { tekst: 'gezien' })).status,
    201,
  );
  // Reporting done is the assignee's, not an agent's; owner routes do not exist for it.
  for (const [method, path] of [
    ['POST', `/v1/taken/${ids.taakA}/klaar-melden`],
    ['GET', '/v1/personen'],
    ['GET', '/v1/gebeurtenissen'],
    ['PUT', `/v1/projecten/a/leden/1`],
  ] as const) {
    const res = await asAgentA(method, path, method === 'GET' ? undefined : {});
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.body.error, `onbekende route ${method} ${path}`);
  }
  assert.equal((await owner('GET', `/v1/taken/${ids.taakB}`)).body.reacties.length, 0);
});

test('a project token whose project does not exist reaches nothing', async () => {
  const { asAgentA, db } = await twoProjects();
  db.exec("UPDATE projecten SET slug = 'a-oud' WHERE slug = 'a'");
  assert.deepEqual((await asAgentA('GET', '/v1/taken')).body, []);
  assert.equal((await asAgentA('GET', '/v1/projecten/a-oud')).status, 403);
});

test('a session: tampered cookie, cross-site write, wrong bearer and unlinking all end it', async () => {
  const t = await twoProjects();
  const { session } = await t.login({
    sub: 'sub-deel-a',
    email: 'deel-a@example.org',
    email_verified: true,
  });
  const read = (headers: Record<string, string>) =>
    Promise.resolve(t.app.request('/v1/taken', { headers })).then((r) => r.status);
  assert.equal(await read({ cookie: session! }), 200);
  const [name, value] = session!.split('=') as [string, string];
  const forged = `${name}=${Buffer.from('{"persoon":3,"subject":"sub-deel-b","exp":9999999999}').toString('base64url')}.${value.split('.')[1]}`;
  assert.equal(await read({ cookie: forged }), 401);
  assert.equal(await read({ cookie: session!, authorization: 'Bearer verkeerd' }), 401);

  // A write with the cookie but from another site (or no Origin at all) is refused and does nothing.
  for (const origin of [undefined, 'https://elders.example', 'https://evil.dreamkit.eu']) {
    const res = await t.app.request(`/v1/taken/${t.ids.taakA}/reacties`, {
      method: 'POST',
      headers: {
        cookie: session!,
        'content-type': 'application/json',
        ...(origin && { origin }),
      },
      body: JSON.stringify({ tekst: 'van elders' }),
    });
    assert.equal(res.status, 403, String(origin));
  }
  assert.deepEqual((await t.owner('GET', `/v1/taken/${t.ids.taakA}`)).body.reacties, []);

  t.db.exec(`UPDATE personen SET subject = NULL WHERE id = ${t.people.deelnemerA.id}`);
  assert.equal(await read({ cookie: session! }), 401);
});

// ------------------------------------------------- review PR planning#2: rights are read after the body

test('membership removed while the body is on its way: the write does not happen', async () => {
  for (const contentLength of [true, false]) {
    const t = await twoProjects();
    const { owner, ids, people } = t;
    // A member with open work cannot be removed, so his own task is closed first.
    await owner('POST', `/v1/taken/${ids.taakA}/afronden`, {});
    const path = `/v1/taken/${ids.taakBeheerA}/reacties`;
    const request = parked(
      t.app,
      'POST',
      path,
      { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL },
      { tekst: 'kwam te laat' },
      { contentLength },
    );
    await settle();
    assert.equal(
      (await owner('DELETE', `/v1/projecten/a/leden/${people.deelnemerA.id}`)).status,
      204,
    );
    sameAsUnknown(
      await request.finish(),
      await t.asDeelnemerA('POST', `/v1/taken/${NONE}/reacties`, { tekst: 'x' }),
      ids.taakBeheerA,
      NONE,
    );
    assert.deepEqual((await owner('GET', `/v1/taken/${ids.taakBeheerA}`)).body.reacties, []);
  }
});

test('a beheerder made deelnemer while the body is on its way: the write does not happen', async () => {
  const t = await twoProjects();
  const { owner, ids, people } = t;
  const request = parked(
    t.app,
    'PATCH',
    `/v1/taken/${ids.taakA}`,
    { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
    { titel: 'gewijzigd na degraderen' },
  );
  await settle();
  await owner('PUT', `/v1/projecten/a/leden/${people.beheerderA.id}`, { rol: 'deelnemer' });
  const fresh = await t.asBeheerderA('PATCH', `/v1/taken/${ids.taakA}`, { titel: 'vers' });
  assert.equal(fresh.status, 403);
  assert.deepEqual(await request.finish(), fresh);
  assert.equal((await owner('GET', `/v1/taken/${ids.taakA}`)).body.titel, 'Taak voor deelnemer A');
});

test('unlinked, or the token’s project gone, while the body is on its way: no write', async () => {
  const t = await twoProjects();
  const { owner, ids, people } = t;
  const path = `/v1/taken/${ids.taakA}/reacties`;
  const person = parked(
    t.app,
    'POST',
    path,
    { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL },
    { tekst: 'na ontkoppelen' },
  );
  const agent = parked(
    t.app,
    'POST',
    path,
    { authorization: `Bearer ${PROJECT_TOKEN}` },
    { tekst: 'na hernoemen' },
  );
  await settle();
  t.db.exec(`UPDATE personen SET subject = NULL WHERE id = ${people.deelnemerA.id}`);
  t.db.exec("UPDATE projecten SET slug = 'a-oud' WHERE slug = 'a'");
  assert.deepEqual(await person.finish(), { status: 401, body: { error: 'geen geldig token' } });
  assert.deepEqual(await agent.finish(), {
    status: 403,
    body: { error: 'dit token ziet alleen project a' },
  });
  assert.deepEqual((await owner('GET', `/v1/taken/${ids.taakA}`)).body.reacties, []);
});

// --------------------------------- review PR planning#2: a concept briefing hides its tasks as well

/** A task for deelnemer A under the concept briefing in A. */
async function conceptTask(t: Awaited<ReturnType<typeof twoProjects>>) {
  const made = await t.owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Staat nog in concept',
    toegewezen_aan: t.people.deelnemerA.id,
    pagina: t.ids.conceptA,
  });
  assert.equal(made.status, 201);
  return made.body.id as string;
}

test('a deelnemer: a task under a concept briefing is as hidden as the briefing', async () => {
  const t = await twoProjects();
  const { asDeelnemerA, owner, ids } = t;
  const before = (await asDeelnemerA('GET', '/v1/projecten/a')).body.taken;
  const taak = await conceptTask(t);

  for (const query of ['?alle=1', '?project=a', `?persoon=${t.people.deelnemerA.id}`])
    assert.ok(
      !(await asDeelnemerA('GET', `/v1/taken${query}`)).body.some((x: any) => x.id === taak),
      query,
    );
  // The filter on the concept answers like a filter on a briefing that is not there.
  assert.deepEqual((await asDeelnemerA('GET', `/v1/taken?pagina=${ids.conceptA}`)).body, []);
  assert.deepEqual((await asDeelnemerA('GET', `/v1/taken?pagina=${NONE}`)).body, []);
  // Not in the project's counts either.
  assert.deepEqual((await asDeelnemerA('GET', '/v1/projecten/a')).body.taken, before);

  const requests: [string, string, unknown][] = [
    ['GET', '', undefined],
    ['POST', '/reacties', { tekst: 'ik zie hem toch' }],
    ['POST', '/klaar-melden', {}],
    // Routes a deelnemer does not have: still unknown first, never the role's 403.
    ['POST', '/afronden', {}],
    ['POST', '/vervallen', {}],
    ['POST', '/heropenen', { tekst: 'nog eens' }],
    ['PATCH', '', { titel: 'gekaapt' }],
  ];
  for (const [method, action, body] of requests)
    sameAsUnknown(
      await asDeelnemerA(method, `/v1/taken/${taak}${action}`, body),
      await asDeelnemerA(method, `/v1/taken/${NONE}${action}`, body),
      taak,
      NONE,
    );
  const seen = (await owner('GET', `/v1/taken/${taak}`)).body;
  assert.equal(seen.status, 'open');
  assert.equal(seen.titel, 'Staat nog in concept');
  assert.deepEqual(seen.reacties, []);
});

test('a deelnemer: PATCH on a concept briefing is unknown, on a published one 403', async () => {
  const { asDeelnemerA, owner, ids } = await twoProjects();
  sameAsUnknown(
    await asDeelnemerA('PATCH', `/v1/paginas/${ids.conceptA}`, { titel: 'gekaapt' }),
    await asDeelnemerA('PATCH', `/v1/paginas/${NONE}`, { titel: 'gekaapt' }),
    ids.conceptA,
    NONE,
  );
  const visible = await asDeelnemerA('PATCH', `/v1/paginas/${ids.gepubliceerdA}`, {
    titel: 'gekaapt',
  });
  assert.equal(visible.status, 403);
  assert.equal(visible.body.error, 'dat mag alleen een beheerder van dit project');
  assert.equal((await owner('GET', `/v1/paginas/${ids.conceptA}`)).body.titel, 'Concept in A');
});

test('passage routes use live page visibility and scope each thread to its page', async () => {
  const { app, asAgentA, asBeheerderA, asDeelnemerA, asDeelnemerB, cookies, ids, owner } =
    await twoProjects();
  const page = `/v1/paginas/${ids.gepubliceerdA}`;
  const other = `/v1/paginas/${ids.paginaB}`;
  const concept = `/v1/paginas/${ids.conceptA}`;
  const updated = await owner('PATCH', page, { tekst: 'Een passage in A' });
  const input = {
    citaat: 'Een passage',
    versie: updated.body.gewijzigd,
    tekst: 'Een vraag',
  };
  const started = await asDeelnemerA('POST', `${page}/passages`, input);
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const thread = started.body.id;
  assert.equal((await asAgentA('GET', `${page}/passages`)).body[0].id, thread);
  assert.equal((await asBeheerderA('GET', `${concept}/passages`)).status, 200);
  assert.deepEqual(
    await asAgentA('GET', `${other}/passages`),
    await asAgentA('GET', `/v1/paginas/${NONE}/passages`),
  );
  const unknown = `/v1/paginas/${NONE}`;
  for (const hidden of [concept, other]) {
    for (const [method, suffix, body] of [
      ['GET', '/passages', undefined],
      ['GET', '/vermeldingen?q=Beheerder', undefined],
      ['POST', '/passages', input],
      ['POST', `/passages/${thread}/reacties`, { tekst: 'Een antwoord' }],
      ['PATCH', `/passages/${thread}`, { status: 'opgelost' }],
    ] as const) {
      sameAsUnknown(
        await asDeelnemerA(method, hidden + suffix, body),
        await asDeelnemerA(method, unknown + suffix, body),
        hidden.split('/').at(-1)!,
        NONE,
      );
    }
  }
  assert.equal(
    (await asDeelnemerB('POST', `${other}/passages/${thread}/reacties`, { tekst: 'Ook hier?' }))
      .status,
    404,
  );
  const waiting = parked(
    app,
    'POST',
    `${page}/passages/${thread}/reacties`,
    { cookie: cookies.deelnemerA, origin: PUBLIC_URL },
    { tekst: 'Net te laat' },
  );
  await settle();
  assert.equal((await owner('PATCH', page, { status: 'concept' })).status, 200);
  assert.equal((await waiting.finish()).status, 404);
  const after = await owner('GET', `${page}/passages`);
  assert.equal(after.body[0].reacties.length, 1);
});

test('passage authors and project managers moderate, with archive and history visible', async () => {
  const { asAgentA, asBeheerderA, asDeelnemerA, ids, owner } = await twoProjects();
  const page = `/v1/paginas/${ids.gepubliceerdA}`;
  const updated = await owner('PATCH', page, { tekst: 'Originele tekst' });
  const input = {
    citaat: 'Originele tekst',
    versie: updated.body.gewijzigd,
    tekst: 'Een vraag',
  };
  const first = await asDeelnemerA('POST', `${page}/passages`, input);
  const second = await asBeheerderA('POST', `${page}/passages`, input);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const ownThread = `${page}/passages/${first.body.id}`;
  const otherThread = `${page}/passages/${second.body.id}`;
  assert.equal((await asDeelnemerA('PATCH', otherThread, { status: 'opgelost' })).status, 403);
  assert.equal(
    (await asDeelnemerA('PATCH', ownThread, { status: 'opgelost' })).body.status,
    'opgelost',
  );
  assert.equal((await asBeheerderA('PATCH', ownThread, { status: 'open' })).body.status, 'open');
  assert.equal(
    (await asAgentA('PATCH', ownThread, { status: 'gearchiveerd' })).body.status,
    'gearchiveerd',
  );
  const later = await owner('PATCH', page, { tekst: 'Nieuwe tekst' });
  assert.equal(later.status, 200);
  assert.equal((await asDeelnemerA('POST', `${page}/passages`, input)).status, 409);
  const archived = (await asDeelnemerA('GET', `${page}/passages`)).body.find(
    (entry: { id: number }) => entry.id === first.body.id,
  );
  assert.equal(archived.status, 'gearchiveerd');
  assert.equal(archived.citaat, input.citaat);
  assert.equal(archived.versie, input.versie);
  assert.equal(
    (await asDeelnemerA('POST', `${ownThread}/reacties`, { tekst: 'Een antwoord' })).status,
    409,
  );
});

test('beheerder and project token see a concept’s tasks; the deelnemer once it is published', async () => {
  const t = await twoProjects();
  const { asDeelnemerA, asBeheerderA, asAgentA, ids } = t;
  const taak = await conceptTask(t);
  for (const call of [asBeheerderA, asAgentA]) {
    assert.ok((await call('GET', '/v1/taken')).body.some((x: any) => x.id === taak));
    assert.equal((await call('GET', `/v1/taken/${taak}`)).body.pagina_id, ids.conceptA);
    assert.equal((await call('GET', `/v1/taken?pagina=${ids.conceptA}`)).body.length, 1);
    assert.equal((await call('GET', '/v1/projecten/a')).body.taken.open, 3);
  }
  assert.equal((await asDeelnemerA('GET', '/v1/projecten/a')).body.taken.open, 2);

  const published = await asBeheerderA('PATCH', `/v1/paginas/${ids.conceptA}`, {
    status: 'gepubliceerd',
  });
  assert.equal(published.status, 200);
  assert.equal((await asDeelnemerA('GET', `/v1/taken?pagina=${ids.conceptA}`)).body.length, 1);
  assert.equal((await asDeelnemerA('GET', '/v1/projecten/a')).body.taken.open, 3);
  const done = await asDeelnemerA('POST', `/v1/taken/${taak}/klaar-melden`, {});
  assert.equal(done.status, 200);
  assert.equal(done.body.status, 'klaar_gemeld');
});

// ------------------------- herreview PR planning#2: a task's log names no briefing he does not see

test('a deelnemer: the log of a task that left a concept names no concept', async () => {
  const t = await twoProjects();
  const { asDeelnemerA, asBeheerderA, owner, ids } = t;
  // Made under the concept, moved out of it; and a visible task moved into it and back.
  const taak = await conceptTask(t);
  assert.equal((await owner('PATCH', `/v1/taken/${taak}`, { pagina: null })).status, 200);
  for (const briefing of [ids.conceptA, ids.gepubliceerdA])
    assert.equal(
      (await owner('PATCH', `/v1/taken/${ids.taakA}`, { pagina: briefing })).status,
      200,
    );

  for (const id of [taak, ids.taakA]) {
    const seen = await asDeelnemerA('GET', `/v1/taken/${id}`);
    assert.equal(seen.status, 200);
    assert.ok(!JSON.stringify(seen.body).includes(ids.conceptA), JSON.stringify(seen.body.log));
    // The lines are still there: that the task changed is his to know.
    assert.ok(seen.body.log.some((e: any) => e.soort === 'taak.gewijzigd'));
    // Writes answer with the same detail.
    const reply = await asDeelnemerA('POST', `/v1/taken/${id}/reacties`, { tekst: 'gezien' });
    assert.equal(reply.status, 201);
    assert.ok(!JSON.stringify(reply.body).includes(ids.conceptA));
    // A beheerder sees the concept, and so its id.
    assert.ok(
      JSON.stringify((await asBeheerderA('GET', `/v1/taken/${id}`)).body).includes(ids.conceptA),
    );
  }
  // Once published, the deelnemer sees the briefing and its id comes back.
  await owner('PATCH', `/v1/paginas/${ids.conceptA}`, { status: 'gepubliceerd' });
  assert.ok(
    JSON.stringify((await asDeelnemerA('GET', `/v1/taken/${taak}`)).body).includes(ids.conceptA),
  );
});

// ------------------------------------------- review PR planning#2: a mail address confirms nobody

test('a person names others by numeric id only; a project token may use the mail address', async () => {
  const { asDeelnemerA, asBeheerderA, asAgentA, people, ids } = await twoProjects();
  // The address of someone in the same project answers like an address nobody has.
  sameAsUnknown(
    await asDeelnemerA('GET', '/v1/taken?persoon=beheer-a@example.org'),
    await asDeelnemerA('GET', '/v1/taken?persoon=niemand@example.org'),
    'beheer-a@example.org',
    'niemand@example.org',
  );
  sameAsUnknown(
    await asBeheerderA('GET', '/v1/taken?persoon=deel-a@example.org'),
    await asBeheerderA('GET', '/v1/taken?persoon=niemand@example.org'),
    'deel-a@example.org',
    'niemand@example.org',
  );
  for (const [method, path, body] of [
    ['PATCH', `/v1/taken/${ids.taakBeheerA}`, {}],
    ['POST', '/v1/taken', { project: 'a', titel: 'Op mailadres' }],
  ] as const)
    sameAsUnknown(
      await asBeheerderA(method, path, { ...body, toegewezen_aan: 'deel-a@example.org' }),
      await asBeheerderA(method, path, { ...body, toegewezen_aan: 'niemand@example.org' }),
      'deel-a@example.org',
      'niemand@example.org',
      422,
    );
  // The id works, as a number and as the digits a query string carries.
  assert.deepEqual(
    (await asDeelnemerA('GET', `/v1/taken?persoon=${people.beheerderA.id}`)).body.map(
      (x: any) => x.id,
    ),
    [ids.taakBeheerA],
  );
  const byId = await asBeheerderA('PATCH', `/v1/taken/${ids.taakBeheerA}`, {
    toegewezen_aan: people.deelnemerA.id,
  });
  assert.equal(byId.body.toegewezen_aan.id, people.deelnemerA.id);

  // Our own agents keep the mail address, inside their project.
  assert.equal((await asAgentA('GET', '/v1/taken?persoon=deel-a@example.org')).body.length, 2);
  const byMail = await asAgentA('PATCH', `/v1/taken/${ids.taakBeheerA}`, {
    toegewezen_aan: 'beheer-a@example.org',
    vraag: 'Kijk je mee?',
  });
  assert.equal(byMail.body.toegewezen_aan.id, people.beheerderA.id);
});

// -------------------------------------------- SAM-7 deel A: a page of any soort, same rules

test('a notitie: seen by a deelnemer of its project, unknown to one of another', async () => {
  const { asBeheerderA, asDeelnemerA, asDeelnemerB, asAgentA, people, ids } = await twoProjects();
  const made = await asBeheerderA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'notitie',
    titel: 'Strategie',
    tekst: 'Waar we heen willen.',
    status: 'gepubliceerd',
  });
  assert.equal(made.status, 201);
  assert.equal(made.body.auteur, `persoon:${people.beheerderA.id}`);
  const id = made.body.id;

  const seen = await asDeelnemerA('GET', `/v1/paginas/${id}`);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.soort, 'notitie');
  assert.deepEqual(
    (await asDeelnemerA('GET', '/v1/paginas?soort=notitie')).body.map((p: any) => p.id),
    [id],
  );

  // The other project's deelnemer: the page answers as an id that does not exist, and his
  // lists do not hold it; a project token of A sees it, one outside would get its 403.
  sameAsUnknown(
    await asDeelnemerB('GET', `/v1/paginas/${id}`),
    await asDeelnemerB('GET', `/v1/paginas/${NONE}`),
    id,
    NONE,
  );
  assert.deepEqual(
    (await asDeelnemerB('GET', '/v1/paginas')).body.map((p: any) => p.id),
    [ids.paginaB],
  );
  assert.equal((await asAgentA('GET', `/v1/paginas/${id}`)).status, 200);

  // A deelnemer writes an idee or a notitie himself, no plan or briefing (besluit 2026-12-04;
  // the rest of that rule in paginas-schrijven.test.ts).
  assert.equal(
    (await asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort: 'idee', titel: 'x' })).status,
    201,
  );
  assert.equal(
    (await asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort: 'plan', titel: 'x' })).status,
    403,
  );
  // The old route is no route at all, for anyone outside the owner too.
  const old = await asDeelnemerA('GET', '/v1/briefings');
  assert.equal(old.status, 404);
  assert.match(old.body.error, /^onbekende route /);
});

test('a log line from before SAM-7 names a concept as `briefing`: blanked for a deelnemer too', async () => {
  const { db, asDeelnemerA, owner, ids } = await twoProjects();
  // As migration 004 leaves such a line: the column renamed, the gegevens as written.
  db.prepare(
    `INSERT INTO gebeurtenissen (tijd, actor, soort, project_id, pagina_id, taak_id, gegevens)
     SELECT '2026-12-01T09:00:00.000Z', 'eigenaar', 'taak.gewijzigd', project_id, ?, id, ?
     FROM taken WHERE id = ?`,
  ).run(ids.conceptA, JSON.stringify({ briefing: ids.conceptA }), ids.taakA);
  const line = (log: any[]) => log.find((e) => e.tijd === '2026-12-01T09:00:00.000Z');
  const seen = line((await asDeelnemerA('GET', `/v1/taken/${ids.taakA}`)).body.log);
  assert.deepEqual([seen.pagina_id, seen.gegevens], [null, { briefing: null }]);
  const full = line((await owner('GET', `/v1/taken/${ids.taakA}`)).body.log);
  assert.deepEqual([full.pagina_id, full.gegevens], [ids.conceptA, { briefing: ids.conceptA }]);
});

// ------------------------------------------------------------------- SAM-18: de eigenaar

/** Jaap: a person in no project, with the flag eigenaar, logged in; on twoProjects by default. */
async function withOwner(given?: Awaited<ReturnType<typeof twoProjects>>) {
  const t = given ?? (await twoProjects());
  const jaap = (await t.owner('POST', '/v1/personen', { naam: 'Jaap', email: 'jaap@example.org' }))
    .body;
  const { session } = await t.login({
    sub: 'sub-jaap',
    email: 'jaap@example.org',
    email_verified: true,
  });
  assert.ok(session);
  const flagged = await t.owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: true });
  assert.equal(flagged.status, 200, JSON.stringify(flagged.body));
  assert.equal(flagged.body.eigenaar, true);
  return { ...t, jaap, jaapCookie: session, asJaap: t.as({ cookie: session }) };
}

test('the owner flag requires a linked login, and an old unlinked flag can be removed', async () => {
  const { db, owner, login } = setupAuth();
  const email = 'eigenaar@example.org';
  const { body: person } = await owner('POST', '/v1/personen', { naam: 'Test-eigenaar', email });
  const path = `/v1/personen/${person.id}`;
  const refused = await owner('PATCH', path, { eigenaar: true, naam: 'Gewijzigde naam' });
  assert.deepEqual(refused, {
    status: 409,
    body: { error: 'deze persoon is nog nooit ingelogd; de vlag kan pas na de eerste login' },
  });
  assert.deepEqual((await owner('GET', path)).body, person);

  // A row that already had the flag before SAM-25 must still be demotable.
  db.prepare('UPDATE personen SET eigenaar = 1 WHERE id = ?').run(person.id);
  const cleared = await owner('PATCH', path, { eigenaar: false });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.eigenaar, false);
  assert.equal(cleared.body.subject, null);

  const { session } = await login({ sub: 'sub-eigenaar', email, email_verified: true });
  assert.ok(session);
  const flagged = await owner('PATCH', path, { eigenaar: true });
  assert.equal(flagged.status, 200);
  assert.equal(flagged.body.eigenaar, true);
  assert.equal(flagged.body.subject, 'sub-eigenaar');
});

test('the eigenaar sees and manages every project without a membership', async () => {
  const { asJaap, ids } = await withOwner();
  assert.deepEqual(
    (await asJaap('GET', '/v1/projecten?alle=1')).body.map((p: any) => [p.slug, p.rol]),
    [
      ['a', 'beheerder'],
      ['b', 'beheerder'],
    ],
  );
  // A task in B, where he is no member: open, comment, change, close.
  const taak = await asJaap('GET', `/v1/taken/${ids.taakB}`);
  assert.equal(taak.status, 200, JSON.stringify(taak.body));
  assert.equal(taak.body.project, 'b');
  assert.equal(
    (await asJaap('POST', `/v1/taken/${ids.taakB}/reacties`, { tekst: 'Hoi' })).status,
    201,
  );
  assert.equal(
    (await asJaap('PATCH', `/v1/taken/${ids.taakB}`, { deadline: '2026-12-20' })).status,
    200,
  );
  assert.equal((await asJaap('POST', `/v1/taken/${ids.taakB}/afronden`, {})).status, 200);
  // He sees concepts like a beheerder, and writes every kind of page.
  assert.ok((await asJaap('GET', '/v1/paginas')).body.some((b: any) => b.id === ids.conceptA));
  assert.equal(
    (await asJaap('POST', '/v1/paginas', { project: 'b', soort: 'plan', titel: 'Plan' })).status,
    201,
  );
  // What he did in the app is on his person, like everyone's.
  const log = (await asJaap('GET', `/v1/taken/${ids.taakB}`)).body.log;
  assert.ok(
    log
      .filter((e: any) => e.soort !== 'taak.aangemaakt')
      .every((e: any) => e.actor.startsWith('persoon:')),
  );
});

test('a membership as deelnemer does not make the eigenaar less', async () => {
  const { owner, asJaap, jaap, ids } = await withOwner();
  await owner('PUT', `/v1/projecten/a/leden/${jaap.id}`, { rol: 'deelnemer' });
  assert.equal((await asJaap('GET', `/v1/paginas/${ids.conceptA}`)).status, 200);
  assert.equal((await asJaap('POST', '/v1/taken', { project: 'a', titel: 'Nog een' })).status, 201);
});

test('a second person cannot get the flag eigenaar, not even past the API', async () => {
  const { owner, db, jaap, people } = await withOwner();
  const second = await owner('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true });
  assert.equal(second.status, 409);
  assert.match(second.body.error, /^Jaap is al eigenaar/);
  assert.equal((await owner('GET', `/v1/personen/${people.beheerderA.id}`)).body.eigenaar, false);
  // The database holds the line itself.
  assert.throws(
    () => db.prepare('UPDATE personen SET eigenaar = 1 WHERE id = ?').run(people.beheerderA.id),
    /UNIQUE constraint failed/,
  );
  assert.throws(
    () => db.prepare('UPDATE personen SET eigenaar = 2 WHERE id = ?').run(people.beheerderA.id),
    /CHECK constraint failed/,
  );
  // Moving it: off first, then on.
  assert.equal(
    (await owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: false })).body.eigenaar,
    false,
  );
  assert.equal(
    (await owner('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true })).body
      .eigenaar,
    true,
  );
});

test('only the owner token sets the flag: from the access layer it is no route', async () => {
  const { asBeheerderA, asAgentA, asJaap, people } = await withOwner();
  for (const as of [asBeheerderA, asAgentA, asJaap]) {
    const res = await as('PATCH', `/v1/personen/${people.beheerderA.id}`, { eigenaar: true });
    assert.equal(res.status, 404);
    assert.match(res.body.error, /^onbekende route /);
  }
});

test('the flag is read at the moment of asking: taken off, the eigenaar sees only his own', async () => {
  const { owner, asJaap, jaap, ids } = await withOwner();
  assert.equal((await asJaap('GET', `/v1/taken/${ids.taakB}`)).status, 200);
  await owner('PATCH', `/v1/personen/${jaap.id}`, { eigenaar: false });
  sameAsUnknown(
    await asJaap('GET', `/v1/taken/${ids.taakB}`),
    await asJaap('GET', `/v1/taken/${NONE}`),
    ids.taakB,
    NONE,
  );
  assert.deepEqual((await asJaap('GET', '/v1/projecten')).body, []);
});

test('what the owner token does is logged on the person with the flag; an agent stays an agent', async () => {
  const { owner, jaap, people } = await withOwner();
  const made = await owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Via de CLI',
    toegewezen_aan: people.deelnemerA.id,
  });
  assert.equal(made.status, 201);
  assert.equal(made.body.log[0].actor, `persoon:${jaap.id}`);
  const page = await owner('POST', '/v1/paginas', { project: 'a', titel: 'Via de CLI' });
  assert.equal(page.body.auteur, `persoon:${jaap.id}`);
  const byAgent = await owner(
    'POST',
    `/v1/taken/${made.body.id}/reacties`,
    { tekst: 'Van een agent' },
    { 'x-samen-agent': 'claude' },
  );
  assert.equal(byAgent.body.log.at(-1).actor, 'agent:claude');
});

test('without anyone flagged, the owner token is logged as eigenaar, as before', async () => {
  const { owner } = await twoProjects();
  const made = await owner('POST', '/v1/taken', { project: 'a', titel: 'Zonder vlag' });
  assert.equal(made.body.log[0].actor, 'eigenaar');
});

test('with an eigenaar, deelnemers and project tokens see exactly what they saw before', async () => {
  const t = await twoProjects();
  const { ids } = t;
  const paths = [
    '/v1/projecten?alle=1',
    '/v1/projecten/a',
    '/v1/projecten/b',
    '/v1/projecten/a/leden',
    '/v1/paginas',
    '/v1/taken?alle=1',
    `/v1/taken/${ids.taakA}`,
    `/v1/taken/${ids.taakB}`,
    `/v1/paginas/${ids.conceptA}`,
    `/v1/paginas/${ids.paginaB}`,
  ];
  const views = async () => {
    const out: unknown[] = [];
    for (const as of [t.asDeelnemerA, t.asDeelnemerB, t.asBeheerderA, t.asAgentA])
      for (const path of paths) out.push([path, await as('GET', path)]);
    return out;
  };
  const before = await views();
  const after = await withOwner(t);
  assert.deepEqual(await views(), before);
  // He cannot be named by a deelnemer as if he were a member.
  sameAsUnknown(
    await t.asDeelnemerA('GET', `/v1/taken?persoon=${after.jaap.id}`),
    await t.asDeelnemerA('GET', '/v1/taken?persoon=99999'),
    String(after.jaap.id),
    '99999',
  );
});

for (const simultaneous of [false, true]) {
  test(`discarded draft content stays private when the task moves (simultaneous=${simultaneous})`, async () => {
    const { owner, asDeelnemerA, ids } = await twoProjects();
    const draft = {
      titel: 'Interne werktitel',
      beschrijving: 'Interne aantekening',
      links: ['https://intern.example/document'],
    };
    const clean = { titel: 'Definitieve titel', beschrijving: 'Voor de deelnemers', links: [] };
    const created = await owner('POST', '/v1/taken', {
      project: 'a',
      pagina: ids.conceptA,
      ...draft,
    });
    assert.equal(created.status, 201);
    const path = '/v1/taken/' + created.body.id;
    if (!simultaneous) assert.equal((await owner('PATCH', path, clean)).status, 200);
    assert.equal((await owner('PATCH', path, { ...clean, pagina: ids.gepubliceerdA })).status, 200);
    for (const publish of [false, true]) {
      if (publish)
        assert.equal(
          (await owner('PATCH', '/v1/paginas/' + ids.conceptA, { status: 'gepubliceerd' })).status,
          200,
        );
      const seen = await asDeelnemerA('GET', path);
      assert.equal(seen.status, 200);
      assert.equal(seen.body.titel, clean.titel);
      const history = (await owner('GET', path)).body.log;
      for (const value of [draft.titel, draft.beschrijving, ...draft.links]) {
        assert.ok(!JSON.stringify(seen.body).includes(value));
        assert.ok(JSON.stringify(history).includes(value));
      }
    }
  });
}
