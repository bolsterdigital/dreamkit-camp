import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../app.ts';
import { twoProjects, TOKEN, PUBLIC_URL, AUTH_SECRET, dashAsEigenaar } from '../testing.ts';
import { get, run } from '../opslag/db.ts';
import { escalate } from '../mail/escalations.ts';

const paginas = '/v1/paginas';
const taak = '/v1/taken';

test('SAM-121 page audience: author, selected reader, other member, owner and project token', async () => {
  const t = await twoProjects({ gerichtDelen: true });
  const { beheerderA, deelnemerA, deelnemerB } = t.people;
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'deelnemer' });
  const extra = (
    await t.owner('POST', '/v1/personen', { naam: 'Eigenaar proef', email: 'owner@example.test' })
  ).body;
  assert.ok(
    (await t.login({ sub: 'sub-eigenaar-proef', email: extra.email, email_verified: true }))
      .session,
  );
  assert.equal(
    (await t.owner('PATCH', `/v1/personen/${extra.id}`, { eigenaar: true })).status,
    200,
  );
  const created = await t.asBeheerderA('POST', paginas, {
    project: 'a',
    titel: 'Afgeschermde proef',
    tekst: 'Een synthetisch document',
    status: 'gepubliceerd',
    publiek: { modus: 'personen', lezers: [deelnemerA.id] },
    bericht_aan: [deelnemerA.id],
    deelactie: crypto.randomUUID(),
  });
  assert.equal(created.status, 201, JSON.stringify(created));
  const id = created.body.id;
  const path = `${paginas}/${id}`;
  assert.equal(created.body.auteur_persoon, beheerderA.id);
  assert.deepEqual(created.body.publiek, { modus: 'personen', lezers: [deelnemerA.id] });
  const child = await t.asBeheerderA('POST', taak, {
    project: 'a',
    pagina: id,
    titel: 'Afgeschermde taak',
    toegewezen_aan: deelnemerA.id,
  });
  assert.equal(child.status, 201, JSON.stringify(child));
  const childPath = `${taak}/${child.body.id}`;
  const viewers = [t.asDeelnemerB, t.owner, t.asAgentA];
  for (const viewer of viewers) {
    const hidden = await viewer('GET', path);
    const unknown = await viewer('GET', `${paginas}/0000000`);
    assert.equal(hidden.status, unknown.status);
    assert.ok([403, 404].includes(hidden.status));
    assert.equal((await viewer('GET', childPath)).status, hidden.status);
    assert.equal(
      (await viewer('GET', `${path}/versies`)).status,
      (await viewer('GET', `${paginas}/0000000/versies`)).status,
    );
    assert.equal(
      (await viewer('POST', `${path}/reacties`, { tekst: 'Proef' })).status,
      (await viewer('POST', `${paginas}/0000000/reacties`, { tekst: 'Proef' })).status,
    );
    assert.ok(
      !(await viewer('GET', `${paginas}?project=a`)).body.some(
        (page: { id: string }) => page.id === id,
      ),
    );
    assert.ok(
      !(await viewer('GET', `${taak}?project=a&alle=1`)).body.some(
        (task: { id: string }) => task.id === child.body.id,
      ),
    );
  }
  assert.equal((await t.asDeelnemerA('GET', path)).status, 200);
  assert.equal((await t.asDeelnemerA('GET', childPath)).status, 200);
  assert.equal(
    (await t.asDeelnemerA('POST', `${path}/reacties`, { tekst: 'Een reactie' })).status,
    201,
  );
  assert.equal(
    (
      await t.asDeelnemerA('POST', `${path}/reacties`, {
        tekst: 'Een vermelding',
        vermeldingen: [deelnemerB.id],
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await t.asDeelnemerA('PATCH', path, {
        gewijzigd: created.body.gewijzigd,
        publiek: { modus: 'project' },
      })
    ).status,
    403,
  );
  assert.equal((await t.asBeheerderA('PATCH', childPath, { pagina: null })).status, 422);
  assert.equal(
    (await t.asBeheerderA('PATCH', childPath, { toegewezen_aan: deelnemerB.id })).status,
    422,
  );
  assert.equal(
    (
      await t.asBeheerderA('PATCH', path, {
        gewijzigd: created.body.gewijzigd,
        publiek: { modus: 'personen', lezers: [deelnemerB.id] },
      })
    ).status,
    422,
  );
  const expanded = await t.asBeheerderA('PATCH', path, {
    gewijzigd: created.body.gewijzigd,
    publiek: { modus: 'personen', lezers: [deelnemerA.id, deelnemerB.id] },
  });
  assert.equal(expanded.status, 200, JSON.stringify(expanded));
  assert.equal((await t.asDeelnemerB('GET', path)).status, 200);
  assert.equal(
    (
      await t.asBeheerderA('PATCH', path, {
        gewijzigd: created.body.gewijzigd,
        publiek: { modus: 'project' },
      })
    ).status,
    409,
  );
  const revoked = await t.asBeheerderA('PATCH', path, {
    gewijzigd: expanded.body.gewijzigd,
    publiek: { modus: 'personen', lezers: [deelnemerA.id] },
  });
  assert.equal(revoked.status, 200);
  assert.equal((await t.asDeelnemerB('GET', path)).status, 404);
  assert.equal(
    (await t.asBeheerderA('PATCH', path, { titel: 'Nieuw via oude client' })).status,
    200,
  );
  assert.equal((await t.asDeelnemerB('GET', path)).status, 404);
  const publicatie = await t.asBeheerderA('POST', paginas, {
    project: 'a',
    titel: 'Tijdelijke toegang',
    status: 'gepubliceerd',
    publiek: { modus: 'personen', lezers: [deelnemerB.id] },
  });
  assert.equal(publicatie.status, 201);
  const tijdelijk = `${paginas}/${publicatie.body.id}`;
  assert.equal((await t.asDeelnemerB('GET', tijdelijk)).status, 200);
  assert.equal((await t.owner('DELETE', `/v1/projecten/a/leden/${deelnemerB.id}`)).status, 204);
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'deelnemer' });
  assert.equal((await t.asDeelnemerB('GET', tijdelijk)).status, 404);
  assert.deepEqual((await t.asBeheerderA('GET', tijdelijk)).body.publiek, {
    modus: 'personen',
    lezers: [],
  });
  assert.equal(
    (
      await t.asBeheerderA('PATCH', tijdelijk, {
        gewijzigd: publicatie.body.gewijzigd,
        publiek: { modus: 'project' },
      })
    ).status,
    409,
  );
  // Disable activation without disabling the read boundary for already restricted data.
  const inactive = createApp({
    version: 'test',
    token: TOKEN,
    db: t.db,
    publicUrl: PUBLIC_URL,
    authSecret: AUTH_SECRET,
    now: t.now,
  });
  assert.equal(
    (await inactive.request(tijdelijk, { headers: { authorization: `Bearer ${TOKEN}` } })).status,
    404,
  );
  assert.equal(
    (await inactive.request(path, { headers: { cookie: t.cookies.deelnemerA } })).status,
    200,
  );
  assert.equal(
    (await inactive.request(path, { headers: { cookie: t.cookies.deelnemerB } })).status,
    404,
  );
  assert.equal((await t.owner('GET', `/v1/gebeurtenissen?pagina=${id}`)).body.length, 0);
  const mirror = await t.asBeheerderA('POST', paginas, {
    project: 'a',
    titel: 'Beperkte pushproef',
    status: 'gepubliceerd',
  });
  assert.equal(mirror.status, 201);
  const mirrorPath = `${paginas}/${mirror.body.id}`;
  assert.equal((await t.owner('PATCH', mirrorPath, { kwestie: 'PRF-1' })).status, 200);
  assert.equal(
    (
      await t.asBeheerderA('PATCH', mirrorPath, {
        gewijzigd: mirror.body.gewijzigd,
        publiek: { modus: 'personen', lezers: [deelnemerA.id] },
      })
    ).status,
    200,
  );
  assert.equal(
    (await t.asDeelnemerA('POST', `${mirrorPath}/reacties`, { tekst: 'Afgeschermde reactie' }))
      .status,
    201,
  );
  assert.ok(
    !(await t.owner('GET', '/v1/meldingen?paginas=1')).body.meldingen.some(
      (melding: { titel: string }) => melding.titel.includes('Beperkte pushproef'),
    ),
  );
  assert.equal(get(t.db, 'PRAGMA foreign_key_check'), undefined);
  t.db.close();
});

test('SAM-121 owner agents have explicit authorship; unbound project tokens cannot create restricted pages', async () => {
  const t = await twoProjects({ gerichtDelen: true });
  const { deelnemerA, beheerderA } = t.people;
  const payload = {
    project: 'a',
    titel: 'Een begrensd document',
    status: 'gepubliceerd',
    publiek: { modus: 'personen', lezers: [deelnemerA.id] },
  };
  assert.equal((await t.asAgentA('POST', paginas, payload)).status, 403);
  assert.equal((await t.owner('POST', paginas, payload)).status, 403);
  run(t.db, 'UPDATE personen SET eigenaar = 1 WHERE id = ?', beheerderA.id);
  const made = await t.owner('POST', paginas, payload, { 'x-samen-agent': 'proefagent' });
  assert.equal(made.status, 201);
  assert.equal(made.body.auteur, 'agent:proefagent');
  assert.equal(made.body.auteur_persoon, beheerderA.id);
  assert.equal((await t.asBeheerderA('GET', `${paginas}/${made.body.id}`)).status, 200);
  assert.equal((await t.asDeelnemerA('GET', `${paginas}/${made.body.id}`)).status, 200);
  t.db.close();
});

test('SAM-121 Dash, owner notifications and escalation follow explicitly granted readers', async () => {
  const t = await twoProjects({ gerichtDelen: true });
  const { beheerderA, deelnemerA, deelnemerB } = t.people;
  const dash = await dashAsEigenaar(t);
  assert.equal((await t.owner('GET', `/v1/personen/${beheerderA.id}`)).body.eigenaar, true);
  assert.equal(
    (await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'deelnemer' })).status,
    200,
  );
  const made = await t.asDeelnemerA('POST', paginas, {
    project: 'a',
    soort: 'notitie',
    titel: 'Proefnotitie',
    status: 'gepubliceerd',
    publiek: { modus: 'personen', lezers: [beheerderA.id, deelnemerB.id] },
  });
  assert.equal(made.status, 201);
  const path = `${paginas}/${made.body.id}`;
  assert.equal((await t.owner('PATCH', path, { kwestie: 'PRF-2' })).status, 200);
  const child = await t.owner('POST', taak, {
    project: 'a',
    pagina: made.body.id,
    titel: 'Proefopdracht',
    toegewezen_aan: deelnemerA.id,
  });
  assert.equal(child.status, 201);
  const childPath = `${taak}/${child.body.id}`;
  const comment = await t.asDeelnemerB('POST', `${path}/reacties`, {
    tekst: 'Een synthetische reactie',
  });
  assert.equal(comment.status, 201);
  escalate(
    { db: t.db, now: t.now().toISOString(), actor: 'systeem' },
    'reeks_op',
    { persoon_id: deelnemerA.id },
    { taken: [child.body.id] },
  );
  const checkVisible = async (visible: boolean) => {
    for (const caller of [t.owner, dash]) {
      assert.equal((await caller('GET', childPath)).status, visible ? 200 : 404);
    }
    const pushed = (await t.owner('GET', '/v1/meldingen?paginas=1')).body.meldingen.find(
      (m: { pagina?: { id: string } }) => m.pagina?.id === made.body.id,
    );
    assert.equal(!!pushed, visible);
    if (visible) {
      assert.match(pushed.titel, /Proefnotitie/);
      assert.equal(pushed.tekst, 'Een synthetische reactie');
      assert.equal(pushed.url, `${PUBLIC_URL}/b/${made.body.id}`);
    }
    for (const feed of [
      await t.owner('GET', '/v1/escalaties'),
      await dash('GET', '/v1/dash/escalaties'),
    ]) {
      assert.equal(feed.status, 200);
      assert.equal(
        feed.body.some((e: { taken: { id: string }[] }) =>
          e.taken.some((task) => task.id === child.body.id),
        ),
        visible,
      );
    }
  };
  await checkVisible(true);
  const change = async (lezers: number[]) => {
    const current = await t.asDeelnemerA('GET', path);
    assert.equal(
      (
        await t.asDeelnemerA('PATCH', path, {
          gewijzigd: current.body.gewijzigd,
          publiek: { modus: 'personen', lezers },
        })
      ).status,
      200,
    );
  };
  await change([deelnemerB.id]);
  await checkVisible(false);
  await change([beheerderA.id, deelnemerB.id]);
  await checkVisible(true);
  t.db.close();
});

test('SAM-121 revisions, direct files, task counts and publication receipts use the audience', async () => {
  const t = await twoProjects({ gerichtDelen: true });
  const { beheerderA, deelnemerA, deelnemerB } = t.people;
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'beheerder' });
  const workId = crypto.randomUUID();
  const work = await t.asBeheerderA('POST', '/v1/werkversies', {
    id: workId,
    project: 'a',
    revisie: 0,
    verzoek: crypto.randomUUID(),
    soort: 'plan',
    titel: 'Proefplan',
    tekst: 'De tekst',
    klaar_als: 'Klaar',
  });
  assert.equal(work.status, 200);
  const confirm = {
    revisie: work.body.revisie,
    status: 'gepubliceerd',
    publiek: { modus: 'personen', lezers: [deelnemerA.id] },
    bericht_aan: [deelnemerA.id],
  };
  const [shared, concurrent] = await Promise.all([
    t.asBeheerderA('POST', `/v1/werkversies/${workId}/delen`, confirm),
    t.asBeheerderA('POST', `/v1/werkversies/${workId}/delen`, confirm),
  ]);
  assert.deepEqual(shared, concurrent);
  assert.equal(shared.status, 200, JSON.stringify(shared));
  const page = `${paginas}/${shared.body.id}`;
  const countBefore = get(t.db, 'SELECT count(*) AS n FROM gebeurtenissen')!.n;
  assert.deepEqual(
    await t.asBeheerderA('POST', `/v1/werkversies/${workId}/delen`, confirm),
    shared,
  );
  assert.equal(get(t.db, 'SELECT count(*) AS n FROM gebeurtenissen')!.n, countBefore);
  assert.equal(
    (
      await t.asBeheerderA('POST', `/v1/werkversies/${workId}/delen`, {
        ...confirm,
        publiek: { modus: 'project' },
      })
    ).status,
    409,
  );
  assert.equal((await t.asDeelnemerB('GET', page)).status, 404);
  // Synthetic PDF bytes, no external data, via the same protected download route.
  const stored = run(
    t.db,
    `INSERT INTO pagina_bijlagen (pagina_id, naam, pdf, type) VALUES (?, 'proef.pdf', X'25504446', 'application/pdf')`,
    shared.body.id,
  );
  const file = `${page}/bijlagen/${stored.lastInsertRowid}`;
  for (const [cookie, status] of [
    [t.cookies.deelnemerA, 200],
    [t.cookies.deelnemerB, 404],
  ] as const) {
    const response = await t.app.request(file, { headers: { cookie } });
    assert.equal(response.status, status);
    if (status === 200) assert.equal(await response.text(), '%PDF');
  }
  const before = (await t.asDeelnemerB('GET', '/v1/projecten/a')).body.taken;
  const child = await t.asBeheerderA('POST', taak, {
    project: 'a',
    pagina: shared.body.id,
    titel: 'Proeftaak',
    toegewezen_aan: deelnemerA.id,
  });
  assert.equal(child.status, 201);
  assert.deepEqual((await t.asDeelnemerB('GET', '/v1/projecten/a')).body.taken, before);
  assert.equal(
    (
      await t.asBeheerderA('POST', paginas, {
        project: 'a',
        titel: 'Andere pagina',
        tekst: `[@Proefplan](/b/${shared.body.id})`,
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await t.asBeheerderA('POST', paginas, {
        project: 'a',
        titel: 'Andere pagina',
        tekst: `[@Proeftaak](/t/${child.body.id})`,
      })
    ).status,
    422,
  );
  const source = (await t.asBeheerderA('GET', page)).body;
  const staleId = crypto.randomUUID();
  assert.equal(
    (
      await t.asBeheerderA('POST', '/v1/werkversies', {
        id: staleId,
        project: 'a',
        bron: source.id,
        basis: source.gewijzigd,
        revisie: 0,
        verzoek: crypto.randomUUID(),
        soort: source.soort,
        titel: source.titel,
        tekst: 'Eigen tekst in de werkversie',
        klaar_als: source.klaar_als,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await t.asBeheerderA('PATCH', page, {
        gewijzigd: source.gewijzigd,
        publiek: { modus: 'personen', lezers: [deelnemerA.id, deelnemerB.id] },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await t.asBeheerderA('POST', `/v1/werkversies/${staleId}/delen`, {
        revisie: 1,
        status: 'gepubliceerd',
      })
    ).status,
    409,
  );
  assert.equal(
    (await t.asBeheerderA('GET', `/v1/werkversies/${staleId}`)).body.tekst,
    'Eigen tekst in de werkversie',
  );
  const current = (await t.asBeheerderA('GET', page)).body;
  assert.equal(
    (
      await t.asBeheerderA('PATCH', page, {
        gewijzigd: current.gewijzigd,
        publiek: { modus: 'project' },
      })
    ).status,
    200,
  );
  assert.equal((await t.asDeelnemerB('GET', page)).status, 200);
  assert.equal((await t.asAgentA('GET', page)).status, 200);
  t.db.close();
});

test('SAM-121 targeted requests use the same confirmation, version and visibility rules', async () => {
  const t = await twoProjects({ gerichtDelen: true });
  const { beheerderA, deelnemerB } = t.people;
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'beheerder' });
  const path = '/p/a/verzoeken/nieuw';
  const post = (values: Record<string, string>) =>
    t.app.request(path, {
      method: 'POST',
      headers: {
        cookie: t.cookies.deelnemerA,
        origin: PUBLIC_URL,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(values).toString(),
    });
  const form = { type: 'vraag', titel: 'Een besloten verzoek', tekst: 'Een synthetische vraag.' };
  const before = get(t.db, 'SELECT count(*) AS n FROM paginas')!.n;
  const choose = await post(form);
  assert.equal(choose.status, 200);
  const chooseHtml = await choose.text();
  assert.match(chooseHtml, /name="deelmodus"/);
  const action = /name="deelactie" value="([^"]+)"/.exec(chooseHtml)?.[1];
  assert.ok(action);
  const selected = {
    ...form,
    deelactie: action,
    deelmodus: 'personen',
    lezers: String(beheerderA.id),
  };
  const confirm = await post({ ...selected, delen: 'lezers' });
  assert.equal(confirm.status, 200);
  assert.match(await confirm.text(), /name="bericht_aan"/);
  assert.equal(get(t.db, 'SELECT count(*) AS n FROM paginas')!.n, before);
  const submitted = { ...selected, delen: 'bevestigd', bericht_aan: String(beheerderA.id) };
  const published = await post(submitted);
  assert.equal(published.status, 303);
  const url = published.headers.get('location')!;
  const retry = await post(submitted);
  assert.equal(retry.status, 303);
  assert.equal(retry.headers.get('location'), url);
  assert.equal(get(t.db, 'SELECT count(*) AS n FROM paginas')!.n, Number(before) + 1);
  const id = url.slice(3);
  const api = `${paginas}/${id}`;
  assert.equal((await t.asBeheerderA('GET', api)).status, 200);
  assert.equal((await t.asDeelnemerB('GET', api)).status, 404);
  assert.equal((await t.asDeelnemerB('POST', `${api}/steun`, { steun: true })).status, 404);
  const hidden = await t.app.request(url, { headers: { cookie: t.cookies.deelnemerB } });
  assert.equal(hidden.status, 404);
  assert.doesNotMatch(await hidden.text(), /Een besloten verzoek/);
  t.db.close();
});

test('SAM-121 equivalent publication receipts retain one publication and notification choice', async () => {
  for (const gerichtDelen of [false, true]) {
    const t = await twoProjects({ gerichtDelen });
    const { beheerderA, deelnemerA, deelnemerB } = t.people;
    const author = t.asBeheerderA;
    assert.equal(
      (await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'deelnemer' })).status,
      200,
    );
    const counts = () =>
      ['paginas', 'gebeurtenissen', 'inboxitems', 'mails'].map(
        (table) => get(t.db, `SELECT count(*) AS n FROM ${table}`)!.n,
      );
    const body = {
      project: 'a',
      soort: 'notitie',
      titel: 'Opnieuw delen',
      tekst: 'Dezelfde inhoud',
    };
    const workId = crypto.randomUUID();
    const work = await author('POST', '/v1/werkversies', {
      ...body,
      id: workId,
      revisie: 0,
      verzoek: crypto.randomUUID(),
      klaar_als: '',
    });
    assert.equal(work.status, 200);
    const workPath = `/v1/werkversies/${workId}/delen`;
    const confirm = { revisie: 1, status: 'gepubliceerd', bericht_aan: [] };
    const first = await author('POST', workPath, confirm);
    assert.equal(first.status, 200);
    const after = counts();
    assert.deepEqual(await author('POST', workPath, { revisie: 1, status: 'gepubliceerd' }), first);
    assert.deepEqual(counts(), after);
    const draft = await t.asDeelnemerA('POST', '/v1/persoonlijke-concepten', body);
    assert.equal(draft.status, 201);
    const draftPath = `/v1/persoonlijke-concepten/${draft.body.id}/delen`;
    const revision = (await t.asDeelnemerA('GET', `/v1/persoonlijke-concepten/${draft.body.id}`))
      .body.revisie;
    const published = await t.asDeelnemerA('POST', draftPath, {
      revisie: revision,
      bericht_aan: [],
    });
    assert.ok([200, 201].includes(published.status));
    const shared = counts();
    assert.deepEqual(await t.asDeelnemerA('POST', draftPath, { revisie: revision }), published);
    assert.deepEqual(counts(), shared);
    if (gerichtDelen) {
      const request = {
        project: 'a',
        soort: 'verzoek',
        titel: 'Een verzoek',
        status: 'gepubliceerd',
        verzoek: { type: 'vraag' },
        deelactie: crypto.randomUUID(),
        publiek: { modus: 'personen', lezers: [deelnemerA.id, deelnemerB.id] },
        bericht_aan: [],
      };
      const made = await author('POST', paginas, request);
      assert.equal(made.status, 201);
      const later = counts();
      const { bericht_aan, ...noRecipients } = request;
      assert.deepEqual(
        await author('POST', paginas, {
          ...noRecipients,
          publiek: { modus: 'personen', lezers: [deelnemerB.id, deelnemerA.id] },
        }),
        made,
      );
      assert.deepEqual(counts(), later);
      assert.equal(
        (await author('POST', paginas, { ...request, bericht_aan: [deelnemerA.id] })).status,
        409,
      );
      assert.deepEqual(counts(), later);
      assert.equal(made.body.auteur_persoon, beheerderA.id);
      const selected = {
        publiek: { modus: 'personen', lezers: [deelnemerA.id, deelnemerB.id] },
        bericht_aan: [deelnemerA.id, deelnemerB.id],
      };
      const reversed = {
        publiek: { modus: 'personen', lezers: [deelnemerB.id, deelnemerA.id] },
        bericht_aan: [deelnemerB.id, deelnemerA.id],
      };
      const secondWork = await author('POST', '/v1/werkversies', {
        ...body,
        id: crypto.randomUUID(),
        revisie: 0,
        verzoek: crypto.randomUUID(),
        klaar_als: '',
      });
      assert.equal(secondWork.status, 200);
      const secondWorkPath = `/v1/werkversies/${secondWork.body.id}/delen`;
      const secondDraft = await author('POST', '/v1/persoonlijke-concepten', body);
      assert.equal(secondDraft.status, 201);
      const secondDraftPath = `/v1/persoonlijke-concepten/${secondDraft.body.id}/delen`;
      const secondDraftRevision = (
        await author('GET', `/v1/persoonlijke-concepten/${secondDraft.body.id}`)
      ).body.revisie;
      const sameRequest = { ...request, deelactie: crypto.randomUUID() };
      for (const [path, fields] of [
        [secondWorkPath, { revisie: 1, status: 'gepubliceerd' }],
        [secondDraftPath, { revisie: secondDraftRevision }],
        [paginas, sameRequest],
      ] as const) {
        const share = await author('POST', path, { ...fields, ...selected });
        assert.ok([200, 201].includes(share.status), JSON.stringify(share));
        const sharedCount = counts();
        assert.deepEqual(await author('POST', path, { ...fields, ...reversed }), share);
        assert.deepEqual(counts(), sharedCount);
        assert.equal(
          (await author('POST', path, { ...fields, ...selected, bericht_aan: [deelnemerA.id] }))
            .status,
          409,
        );
        assert.deepEqual(counts(), sharedCount);
      }
    }
    t.db.close();
  }
});
