import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { gedeeldeTekst } from './persoonlijke-concepten.ts';
import { twoProjects, webPages, hiddenGewijzigd, PUBLIC_URL } from '../testing.ts';

const ROOT = '/v1/persoonlijke-concepten';
const input = {
  project: 'a',
  soort: 'notitie',
  titel: 'Persoonlijk klad',
  tekst: 'oude geheime tekst',
};
const png = readFileSync(new URL('../../scripts/fixtures/proef-screenshot.png', import.meta.url));

async function uploadImage(t: Awaited<ReturnType<typeof twoProjects>>, path: string) {
  t.db
    .prepare(
      "INSERT INTO pagina_bijlagen (id, pagina_id, naam, pdf, type) VALUES (100, ?, 'bestaand.png', ?, 'image/png')",
    )
    .run(t.ids.gepubliceerdA, png);
  const form = new FormData();
  form.set('bestand', new File([png], 'privé.png', { type: 'image/png' }));
  const upload = await t.app.request(`${path}/bijlagen`, {
    method: 'POST',
    headers: { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL },
    body: form,
  });
  assert.equal(upload.status, 201);
  return upload.json();
}

test('video attachment renumbering respects fences, optional posters and incomplete recovery', () => {
  const code = '```text\nposter: 123\n```\n\nposter: 123';
  const video = '> ```samen:video\n> bijlage: 4\n> poster: 123\n> titel: Proef\n> ```';
  const withoutPoster = '```samen:video\nbijlage: 4\ntitel: Proef\n```';
  const text = `${code}\n\n${video}\n\n${withoutPoster}`;
  const mapped = new Map([
    [4, 4],
    [123, 8],
  ]);
  assert.equal(
    gedeeldeTekst(text, mapped),
    `${code}\n\n${video.replace('poster: 123', 'poster: 8')}\n\n${withoutPoster}`,
  );
  assert.throws(() => gedeeldeTekst(video, new Map([[4, 4]])));
  const unfinished = '```samen:video\nbijlage: 4\nposter: 123';
  assert.equal(
    gedeeldeTekst(`${code}\n\n${unfinished}`, new Map([[123, 8]]), true),
    `${code}\n\n${unfinished.replace('poster: 123', 'poster: 8')}`,
  );
  assert.equal(gedeeldeTekst(unfinished, new Map(), true), unfinished);
});

test('sharing checks the length after renumbering an image', async () => {
  const t = await twoProjects();
  const a = t.asDeelnemerA;
  const draft = await a('POST', ROOT, { ...input, soort: 'idee' });
  const path = `${ROOT}/${draft.body.id}`;
  const uploaded = await uploadImage(t, path);
  assert.equal(uploaded.bijlagen[0].id, 1);
  const tekst = '```samen:afbeelding\nbijlage: 1\nbeschrijving: proef\n```\n\n'.padEnd(
    100_000,
    'x',
  );
  const save = (revisie: number, tekst: string) =>
    a('PATCH', path, { soort: 'idee', titel: input.titel, tekst, revisie });
  const share = (revisie: number) => a('POST', `${path}/delen`, { revisie, bericht_aan: [] });
  const saved = await save(uploaded.revisie, tekst);
  assert.equal(saved.status, 200);
  const counts = () =>
    t.db
      .prepare(
        `SELECT
           (SELECT count(*) FROM paginas) AS pages,
           (SELECT count(*) FROM pagina_bijlagen) AS files,
           (SELECT count(*) FROM gebeurtenissen) AS events`,
      )
      .get();
  const before = counts();
  const rejected = await share(saved.body.revisie);
  assert.equal(rejected.status, 422);
  assert.match(rejected.body.error, /kort de tekst in/i);
  assert.deepEqual(counts(), before);
  assert.deepEqual((await a('GET', path)).body, saved.body);

  const shorter = tekst.slice(0, -2);
  const revised = await save(saved.body.revisie, shorter);
  assert.equal(revised.status, 200);
  const result = await share(revised.body.revisie);
  assert.equal(result.status, 200);
  const page = `/v1/paginas/${result.body.id}`;
  const published = (await a('GET', page)).body.tekst;
  assert.equal(published.length, 100_000);
  assert.equal(published, shorter.replace('bijlage: 1', 'bijlage: 101'));
  assert.equal((await a('PATCH', page, { titel: 'Nieuw', tekst: published })).status, 200);
});

test('private writing, attachments, revisions and one publication use separate storage', async () => {
  const t = await twoProjects();
  const a = t.asDeelnemerA;
  const extra = (
    await t.owner('POST', '/v1/personen', { naam: 'Ander lid', email: 'ander@example.org' })
  ).body;
  await t.owner('PUT', `/v1/projecten/a/leden/${extra.id}`, {});
  const loggedIn = await t.login({ sub: 'sub-ander', email: extra.email, email_verified: true });
  assert.ok(loggedIn.session);
  const other = t.as({ cookie: loggedIn.session });
  const member = t.people.beheerderA;
  const before = t.db.prepare('SELECT count(*) AS n FROM gebeurtenissen').get();
  const newDraft = await a('POST', ROOT, input);
  assert.equal(newDraft.status, 201);
  const path = `${ROOT}/${newDraft.body.id}`;
  const uploaded = await uploadImage(t, path);
  const file = uploaded.bijlagen[0];
  const asset = `${path}/bijlagen/${file.id}`;
  for (const url of [asset, `/c/${newDraft.body.id}/bijlagen/${file.id}`]) {
    for (const method of ['GET', 'HEAD']) {
      for (const variant of ['', '?preview=1']) {
        const response = await t.app.request(url + variant, {
          method,
          headers: { cookie: t.cookies.deelnemerA },
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), variant ? 'image/webp' : 'image/png');
        if (method === 'GET') assert.ok((await response.arrayBuffer()).byteLength > 0);
        assert.equal(
          (
            await t.app.request(url + variant, {
              method,
              headers: { cookie: t.cookies.beheerderA },
            })
          ).status,
          404,
        );
      }
    }
  }
  const secret = 'oude geheime tekst';
  for (const call of [other, t.asBeheerderA, t.asDeelnemerB, t.asAgentA, t.owner]) {
    assert.equal((await call('GET', path)).status, 404);
    assert.equal((await call('GET', `${asset}?preview=1`)).status, 404);
    assert.equal(
      (
        await call('PATCH', path, {
          soort: 'notitie',
          titel: 'anders',
          tekst: '',
          revisie: uploaded.revisie,
        })
      ).status,
      404,
    );
    const list = await call('GET', '/v1/paginas?activiteit=1');
    assert.doesNotMatch(JSON.stringify(list.body), /Persoonlijk klad|oude geheime tekst/);
  }
  assert.deepEqual((await t.asBeheerderA('GET', `${ROOT}?project=a`)).body, []);
  assert.deepEqual(t.db.prepare('SELECT count(*) AS n FROM gebeurtenissen').get(), before);
  const text = `Nieuwe tekst [@${member.naam}](#persoon-${member.id})\n\n\`\`\`samen:afbeelding\nbijlage: ${file.id}\nbeschrijving: proef\n\`\`\``;
  const revised = await a('PATCH', path, {
    soort: 'notitie',
    titel: 'Openbare tekst',
    tekst: text,
    revisie: uploaded.revisie,
  });
  assert.equal(revised.status, 200);
  assert.equal(revised.body.versies[0].tekst, secret);
  assert.equal(
    (await a('POST', `${path}/delen`, { revisie: uploaded.revisie, bericht_aan: [] })).status,
    409,
  );
  const publish = { revisie: revised.body.revisie, bericht_aan: [member.id, member.id] };
  const shared = await a('POST', `${path}/delen`, publish);
  assert.equal(shared.status, 200, JSON.stringify(shared.body));
  assert.deepEqual(await a('POST', `${path}/delen`, publish), shared);
  const sharedPage = await t.asBeheerderA('GET', `/v1/paginas/${shared.body.id}`);
  assert.equal(sharedPage.body.titel, 'Openbare tekst');
  assert.equal(sharedPage.body.bijlagen[0].naam, file.naam);
  assert.notEqual(sharedPage.body.bijlagen[0].id, file.id);
  assert.match(sharedPage.body.tekst, new RegExp(`bijlage: ${sharedPage.body.bijlagen[0].id}`));
  assert.doesNotMatch(JSON.stringify(sharedPage.body), /oude geheime tekst/);
  assert.deepEqual((await t.owner('GET', `/v1/paginas/${shared.body.id}/versies`)).body, []);
  assert.equal(
    t.db
      .prepare(
        "SELECT count(*) AS n FROM gebeurtenissen WHERE soort = 'pagina.vermelding' AND pagina_id = ?",
      )
      .get(shared.body.id)?.n,
    1,
  );
  assert.equal((await a('GET', path)).body.versies[0].tekst, secret);
  assert.equal((await a('GET', ROOT)).body[0].gedeeld, true);
  assert.equal(
    (await t.owner('PATCH', `/v1/personen/${member.id}`, { eigenaar: true })).status,
    200,
  );
  assert.equal((await t.asBeheerderA('GET', path)).status, 404);
});

test('revoked membership blocks sharing and the draft remains author-only', async () => {
  const t = await twoProjects();
  const result = await t.asDeelnemerA('POST', ROOT, input);
  const path = `${ROOT}/${result.body.id}`;
  assert.equal((await t.owner('POST', `/v1/taken/${t.ids.taakA}/afronden`, {})).status, 200);
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
    204,
  );
  assert.equal((await t.asDeelnemerA('GET', path)).status, 200);
  assert.equal(
    (await t.asDeelnemerA('POST', `${path}/delen`, { revisie: 1, bericht_aan: [] })).status,
    404,
  );
  assert.equal((await t.asBeheerderA('GET', path)).status, 404);
});

test('provisional key recovery is scoped to the author and project, and checks the chosen revision', async () => {
  const t = await webPages();
  const a = t.asDeelnemerA;
  const sleutel = randomUUID();
  const create = { ...input, sleutel };
  const lookup = (project: string, key = sleutel) =>
    `${ROOT}/klad?project=${project}&sleutel=${key}`;
  const first = await a('POST', `${ROOT}/klad`, create);
  assert.equal(first.status, 201);
  assert.deepEqual(await a('POST', `${ROOT}/klad`, create), first);
  assert.equal((await a('POST', `${ROOT}/klad`, { ...create, tekst: 'tweede' })).status, 409);
  const id = first.body.id;
  const path = `${ROOT}/${id}`;
  assert.equal((await a('GET', lookup('a'))).body.id, id);
  const missing = await t.asBeheerderA('GET', lookup('a', randomUUID()));
  assert.equal(missing.status, 404);
  assert.deepEqual(await t.asBeheerderA('GET', lookup('a')), missing);
  for (const caller of [t.asDeelnemerB, t.asAgentA, t.owner])
    assert.equal((await caller('GET', lookup('a'))).status, 404);
  assert.equal(
    (await t.owner('PUT', `/v1/projecten/a/leden/${t.people.deelnemerB.id}`, { rol: 'deelnemer' }))
      .status,
    200,
  );
  assert.deepEqual(await t.asDeelnemerB('GET', lookup('a')), missing);
  const secondWriter = await t.asDeelnemerB('POST', `${ROOT}/klad`, {
    ...create,
    tekst: 'Eigen klad',
  });
  assert.equal(secondWriter.status, 201);
  assert.notEqual(secondWriter.body.id, id);
  assert.equal((await t.asDeelnemerB('GET', lookup('a'))).body.tekst, 'Eigen klad');
  await t.owner('PUT', `/v1/projecten/b/leden/${t.people.deelnemerA.id}`, { rol: 'deelnemer' });
  assert.equal((await a('GET', lookup('b'))).status, 404);
  const other = await a('POST', ROOT, { ...input, project: 'b' });
  const recover = {
    werk: sleutel,
    revisie: '0',
    titel: 'Herstel',
    tekst: 'tweede',
    soort: 'notitie',
    herstel: JSON.stringify({ id: other.body.id, revisie: 1 }),
    verzoek: randomUUID(),
  };
  assert.equal((await t.deelnemerA.post('/p/a/nieuw', recover)).status, 404);
  assert.equal(
    (
      await t.deelnemerA.post('/p/b/nieuw', {
        ...recover,
        herstel: JSON.stringify({ id, revisie: 1 }),
      })
    ).status,
    404,
  );
  assert.equal((await a('GET', path)).body.tekst, input.tekst);
  assert.equal((await a('GET', `${ROOT}/${other.body.id}`)).body.tekst, input.tekst);
  const valid = { ...recover, herstel: JSON.stringify({ id, revisie: 1 }) };
  assert.equal((await t.deelnemerB.post('/p/a/nieuw', valid)).status, 404);
  assert.equal((await t.asDeelnemerB('GET', lookup('a'))).body.tekst, 'Eigen klad');
  assert.equal(
    (
      await t.asDeelnemerB('POST', `${ROOT}/${secondWriter.body.id}/delen`, {
        revisie: 1,
        bericht_aan: [],
      })
    ).status,
    200,
  );
  assert.deepEqual(await t.asDeelnemerB('GET', lookup('a')), missing);
  const recovered = await t.deelnemerA.post('/p/a/nieuw', valid);
  assert.equal(recovered.status, 303);
  assert.equal(recovered.headers.get('location'), `/c/${id}`);
  assert.equal((await t.deelnemerA.post('/p/a/nieuw', valid)).status, 303);
  assert.equal((await a('GET', path)).body.revisie, 2);
  assert.equal((await a('GET', path)).body.tekst, 'tweede');
  assert.equal((await a('POST', `${ROOT}/klad`, create)).status, 409);
  assert.equal((await a('GET', `${ROOT}?project=a`)).body.length, 1);
  assert.equal(
    (await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { toegewezen_aan: null })).status,
    200,
  );
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
    204,
  );
  assert.equal((await a('GET', lookup('a'))).status, 404);
  assert.equal((await t.deelnemerA.post('/p/a/nieuw', valid)).status, 404);
  assert.equal((await a('GET', path)).body.tekst, 'tweede');
});

test('private save, resume and confirm using ordinary browser forms', async () => {
  const t = await webPages();
  const created = await t.deelnemerA.post('/p/a/nieuw', { ...input, prive: 'bewaren' });
  assert.equal(created.status, 303);
  const path = created.headers.get('location')!;
  assert.match(path, /^\/c\//);
  assert.match((await t.deelnemerA.get('/p/a')).text, /Persoonlijk klad/);
  assert.doesNotMatch((await t.beheerderA.get('/p/a')).text, /Persoonlijk klad/);
  const resumed = await t.deelnemerA.get(path);
  assert.match(resumed.text, /oude geheime tekst/);
  assert.equal((await t.beheerderA.get(path)).status, 404);
  const confirm = await t.deelnemerA.post(path, {
    soort: 'notitie',
    titel: 'Definitief',
    tekst: 'nieuw',
    gewijzigd: hiddenGewijzigd(resumed.text),
    prive: 'delen',
  });
  assert.equal(confirm.status, 200);
  assert.match(confirm.text, /Delen in /);
  const published = await t.deelnemerA.post(`${path}/delen`, {
    gewijzigd: hiddenGewijzigd(confirm.text),
    delen: 'zonder',
  });
  assert.equal(published.status, 303);
  assert.match(published.headers.get('location')!, /^\/b\//);
});

test('closed personal draft can be privately recovered by its author after departure', async () => {
  const t = await twoProjects();
  const a = t.asDeelnemerA;
  const draft = await a('POST', ROOT, input);
  const path = `${ROOT}/${draft.body.id}`;
  const uploaded = await uploadImage(t, path);
  const image = `\`\`\`samen:afbeelding\nbijlage: ${uploaded.bijlagen[0].id}\nbeschrijving: proef\n\`\`\``;
  const shared = await a('POST', `${path}/delen`, { revisie: uploaded.revisie, bericht_aan: [] });
  assert.equal(shared.status, 200);
  const closed = (await a('GET', path)).body;
  const repair = {
    soort: 'idee',
    titel: 'Nieuwe eigen versie',
    tekst: image,
    revisie: closed.revisie,
    verzoek: randomUUID(),
    kopie: randomUUID(),
  };
  for (const other of [t.asBeheerderA, t.asDeelnemerB, t.asAgentA, t.owner])
    assert.equal((await other('POST', `${path}/bewaren`, repair)).status, 404);
  await t.owner('PATCH', `/v1/taken/${t.ids.taakA}`, { toegewezen_aan: null });
  assert.equal(
    (await t.owner('DELETE', `/v1/projecten/a/leden/${t.people.deelnemerA.id}`)).status,
    204,
  );
  const recovered = await a('POST', `${path}/bewaren`, repair);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.revisie, 1);
  assert.notEqual(recovered.body.id, closed.id);
  assert.equal(recovered.body.gedeeld_id, null);
  assert.equal(
    recovered.body.tekst,
    image.replace(
      `bijlage: ${uploaded.bijlagen[0].id}`,
      `bijlage: ${recovered.body.bijlagen[0].id}`,
    ),
  );
  assert.deepEqual((await a('POST', `${path}/bewaren`, repair)).body, recovered.body);
  assert.equal((await a('POST', `${path}/bewaren`, { ...repair, tekst: 'anders' })).status, 409);
  assert.deepEqual((await a('GET', path)).body, closed);
  const copy = `${ROOT}/${recovered.body.id}`;
  const file = `${copy}/bijlagen/${recovered.body.bijlagen[0].id}`;
  assert.equal(
    (await t.app.request(file, { headers: { cookie: t.cookies.deelnemerA } })).status,
    200,
  );
  assert.equal(
    (await t.app.request(file, { headers: { cookie: t.cookies.beheerderA } })).status,
    404,
  );
  assert.equal((await a('POST', `${copy}/delen`, { revisie: 1, bericht_aan: [] })).status, 404);
});
