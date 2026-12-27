// Taking a deleted Dreamkit ID off a person (SAM-131): the old ID is out for good, also from the
// personal drafts, and the same person comes back with another ID and the same address.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_ACCESS, PROEF_ORG } from '../domein/people.ts';
import { get } from '../opslag/db.ts';
import { dashAsEigenaar, parked, PUBLIC_URL, settle, setupAuth, twoProjects } from '../testing.ts';
import { sha256 } from './project-tokens.ts';

const CONCEPTEN = '/v1/persoonlijke-concepten';
const GEEN_SESSIE = { status: 401, body: { error: 'geen geldig token' } };
const oud = { sub: 'sub-deel-a', email: 'deel-a@example.org', email_verified: true };
const nieuw = { ...oud, sub: 'sub-deel-a-nieuw' };

const unlink = (t: ReturnType<typeof setupAuth>, person: number | string) =>
  t.owner('POST', `/v1/personen/${person}/ontkoppelen`);

/** Deelnemer A with a personal draft, unlinked by the owner. */
async function unlinked() {
  const t = await twoProjects();
  const id = t.people.deelnemerA.id as number;
  const draft = await t.asDeelnemerA('POST', CONCEPTEN, {
    project: 'a',
    soort: 'notitie',
    titel: 'Alleen van mij',
    tekst: 'nog niet gedeeld',
  });
  assert.equal(draft.status, 201);
  const path = `${CONCEPTEN}/${draft.body.id}`;
  assert.equal((await t.asDeelnemerA('GET', path)).status, 200);
  const res = await unlink(t, id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.subject, null);
  return { ...t, id, path };
}

test('unlinking ends the session, also for the personal drafts, and stands in the log', async () => {
  const t = await unlinked();
  for (const path of ['/v1/projecten', '/v1/mijn-mailinstellingen', CONCEPTEN, t.path])
    assert.deepEqual(await t.asDeelnemerA('GET', path), GEEN_SESSIE, path);
  const page = await t.app.request('/', { headers: { cookie: t.cookies.deelnemerA } });
  assert.doesNotMatch(await page.text(), /Alleen van mij|Deelnemer A/);

  const log = (await t.owner('GET', `/v1/gebeurtenissen?persoon=${t.id}`)).body;
  assert.equal(log.at(-1).soort, 'persoon.ontkoppeld');
  // Work and membership stay; others keep their own sessions.
  assert.equal((await t.owner('GET', `/v1/taken/${t.ids.taakA}`)).body.toegewezen_aan.id, t.id);
  assert.ok((await t.owner('GET', '/v1/projecten/a/leden')).body.some((p: any) => p.id === t.id));
  assert.equal((await t.asBeheerderA('GET', '/v1/projecten')).status, 200);
});

test('the old ID is refused whatever comes with it, before and after the person is back', async () => {
  const t = await unlinked();
  const refused = async () => {
    for (const claims of [
      oud,
      { ...oud, email: 'elders@example.org' },
      { ...oud, email: 'elders@example.org', email_verified: false },
      { ...oud, org: null },
      { ...oud, org: PROEF_ORG },
    ]) {
      const { res, session } = await t.login(claims);
      assert.equal(res.status, 403, JSON.stringify(claims));
      assert.equal(session, undefined);
      assert.ok((await res.text()).includes(NO_ACCESS.slice(1)));
    }
  };
  await refused();
  assert.equal((await t.owner('GET', `/v1/personen/${t.id}`)).body.subject, null);

  const back = await t.login(nieuw);
  assert.equal(back.res.status, 303);
  const asNew = t.as({ cookie: back.session! });
  assert.equal((await asNew('GET', t.path)).body.tekst, 'nog niet gedeeld');
  assert.equal((await t.owner('GET', `/v1/personen/${t.id}`)).body.subject, nieuw.sub);

  await refused();
  assert.deepEqual(await t.asDeelnemerA('GET', t.path), GEEN_SESSIE);
  assert.equal((await t.owner('GET', `/v1/personen/${t.id}`)).body.subject, nieuw.sub);
});

test('a new ID links again only by the existing rules', async () => {
  const t = await unlinked();
  for (const claims of [
    { ...nieuw, email_verified: false },
    { ...nieuw, email: 'elders@example.org' },
    { ...nieuw, org: null },
    { ...nieuw, org: PROEF_ORG },
  ])
    assert.equal((await t.login(claims)).res.status, 403, JSON.stringify(claims));
  assert.equal((await t.owner('GET', `/v1/personen/${t.id}`)).body.subject, null);
});

test('unlinked while a request or a login is on its way: neither gets in', async () => {
  const t = await twoProjects();
  const id = t.people.deelnemerA.id;
  const request = parked(
    t.app,
    'POST',
    CONCEPTEN,
    { cookie: t.cookies.deelnemerA, origin: PUBLIC_URL },
    { project: 'a', soort: 'notitie', titel: 'Te laat', tekst: 'x' },
  );
  await settle();
  assert.equal((await unlink(t, id)).status, 200);
  assert.deepEqual(await request.finish(), GEEN_SESSIE);
  assert.equal(get(t.db, 'SELECT count(*) AS n FROM persoonlijke_concepten')?.n, 0);
  // Dreamkit ID can still hold a session of its own and send the browser straight back.
  assert.equal((await t.login(oud)).res.status, 403);
});

test('grants for Claude and Dash go with the ID and do not return with a new one', async () => {
  const t = await twoProjects();
  const id = t.people.beheerderA.id;
  const dash = await dashAsEigenaar(t);
  assert.equal((await dash('GET', '/v1/dash/mij')).status, 200);

  const resource = `${PUBLIC_URL}/mcp`;
  const code_verifier = 'x'.repeat(48);
  const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
  const client_id = 'camp-claude';
  const query = new URLSearchParams({
    resource,
    redirect_uri,
    client_id,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: sha256(code_verifier).toString('base64url'),
  });
  const consent = async () => {
    const res = await t.app.request(`/oauth/authorize?${query}`, {
      method: 'POST',
      headers: { cookie: t.cookies.beheerderA, origin: PUBLIC_URL },
    });
    return new URL(res.headers.get('location')!).searchParams.get('code')!;
  };
  const exchange = (code: string) =>
    t.app.request('/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier,
        client_id,
        redirect_uri,
        resource,
      }),
    });
  const bearer = (await (await exchange(await consent())).json()).access_token as string;
  const claude = () =>
    t.as({ bearer })('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal((await claude()).status, 200);
  const unused = await consent();

  await t.owner('PATCH', `/v1/personen/${id}`, { eigenaar: false });
  assert.equal((await unlink(t, id)).status, 200);
  assert.equal(get(t.db, 'SELECT count(*) AS n FROM mcp_grants WHERE persoon = ?', id)?.n, 0);
  const closed = async () => {
    assert.equal((await claude()).status, 401);
    assert.equal((await exchange(unused)).status, 400);
    assert.equal((await dash('GET', '/v1/dash/mij')).status, 401);
  };
  await closed();

  const back = { sub: 'sub-beheer-a-nieuw', email: 'beheer-a@example.org', email_verified: true };
  assert.equal((await t.login(back)).res.status, 303);
  assert.equal((await t.owner('PATCH', `/v1/personen/${id}`, { eigenaar: true })).status, 200);
  await closed();
});

test('the profile of the old ID is wiped; the mail keeps its language until a new ID links', async () => {
  const t = await twoProjects();
  const id = t.people.deelnemerA.id;
  t.at('2026-12-03T10:00:00.000Z');
  await t.login({ ...oud, locale: 'de', name: 'Naam bij Dreamkit ID' });
  const row = () => ({
    ...get(
      t.db,
      `SELECT profielnaam, profielfoto, profiel_subject, profiel_issuer, profiel_gezien_op,
         profieltaal FROM personen WHERE id = ?`,
      id,
    ),
  });
  assert.equal(row().profielnaam, 'Naam bij Dreamkit ID');
  await unlink(t, id);
  assert.deepEqual(row(), {
    profielnaam: null,
    profielfoto: null,
    profiel_subject: null,
    profiel_issuer: null,
    profiel_gezien_op: null,
    profieltaal: 'de',
  });
  t.at('2026-12-03T11:00:00.000Z');
  await t.login({ ...nieuw, locale: 'en' });
  assert.equal(row().profieltaal, 'en');
});

test('refused: the eigenaar, someone without a linked ID, someone unknown', async () => {
  const t = await twoProjects();
  const { id } = t.people.beheerderA;
  await t.owner('PATCH', `/v1/personen/${id}`, { eigenaar: true });
  const eigenaar = await unlink(t, id);
  assert.equal(eigenaar.status, 409);
  assert.match(eigenaar.body.error, /is eigenaar; haal de vlag eerst weg/);
  assert.equal((await t.asBeheerderA('GET', '/v1/projecten')).status, 200);

  assert.equal((await unlink(t, 'deel-a@example.org')).status, 200);
  const twice = await unlink(t, 'deel-a@example.org');
  assert.deepEqual(twice, {
    status: 409,
    body: { error: 'Deelnemer A is niet gekoppeld aan een Dreamkit ID' },
  });
  assert.equal((await unlink(t, 999)).status, 404);
});

test('only the owner token unlinks: a route that does not exist for anyone else', async () => {
  const t = await twoProjects();
  const path = `/v1/personen/${t.people.deelnemerA.id}/ontkoppelen`;
  const dash = await dashAsEigenaar(t);
  // Beheerder A is the eigenaar here: not in the app or through Dash either.
  for (const call of [t.asDeelnemerA, t.asDeelnemerB, t.asBeheerderA, t.asAgentA, dash])
    assert.deepEqual(await call('POST', path), {
      status: 404,
      body: { error: `onbekende route POST ${path}` },
    });
  assert.equal((await t.asDeelnemerA('GET', '/v1/projecten')).status, 200);
});
