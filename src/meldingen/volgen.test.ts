// SAM-60: following a task or not, as a person's own choice. Synthetic people only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROUTES } from '../toegang/access.ts';
import { DASH_ROUTES } from '../api/dash.ts';
import { all, get } from '../opslag/db.ts';
import { createMailer } from '../mail/mailer.ts';
import { dashAsEigenaar, LINK_SECRET, PUBLIC_URL, twoProjects } from '../testing.ts';
import { memoryTransport } from '../mail/transport.ts';

type World = Awaited<ReturnType<typeof world>>;

const ROUTE = 'POST /taken/:id/volgen';

/** Project A with a second deelnemer, Collega A, who has no task; mail on a fake transport. */
async function world() {
  const t = await twoProjects();
  const mem = memoryTransport();
  const mailer = createMailer({
    db: t.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  const at = (time: string) => t.at(`2026-12-${time}Z`);
  const tick = async (time: string) => {
    at(time);
    await mailer.tick(t.now());
  };
  await tick('03T09:10:00');
  mem.sent.length = 0;
  const collega = (
    await t.owner('POST', '/v1/personen', { naam: 'Collega A', email: 'collega-a@example.org' })
  ).body;
  await t.owner('PUT', `/v1/projecten/a/leden/${collega.id}`, { rol: 'deelnemer' });
  const { session } = await t.login({
    sub: 'sub-collega-a',
    email: 'collega-a@example.org',
    email_verified: true,
  });
  assert.ok(session);
  const asCollega = t.as({ cookie: session });
  const task = `/v1/taken/${t.ids.taakA}`;
  const mails = (email: string) => mem.sent.filter((m) => m.to.email === email);
  const inbox = async () => (await asCollega('GET', '/v1/mijn-meldingen')).body;
  const stand = async () => (await asCollega('GET', task)).body.volgen;
  const volgen = (volgen: boolean) => asCollega('POST', `${task}/volgen`, { volgen });
  /** The task page as this person's browser sees it, and a form posted from it. */
  const page = async (cookie: string, path = `/t/${t.ids.taakA}`) => {
    const res = await t.app.request(PUBLIC_URL + path, { headers: { cookie } });
    assert.equal(res.status, 200, path);
    return res.text();
  };
  const post = (cookie: string, form: Record<string, string>, origin = PUBLIC_URL) =>
    t.app.request(`${PUBLIC_URL}/t/${t.ids.taakA}/volgen`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, origin },
      body: new URLSearchParams(form).toString(),
    });
  return {
    ...t,
    ...{ mem, tick, at, task, collega, asCollega, mails, inbox, stand, volgen, page, post },
    collegaCookie: session,
  };
}

/** A reaction by the beheerder at `time`, and the mailer run five minutes later. */
async function reactieVanBeheerder(t: World, time: string, tekst: string) {
  t.at(`03T${time}`);
  const res = await t.asBeheerderA('POST', `${t.task}/reacties`, { tekst });
  assert.equal(res.status, 201);
  const [h, m] = time.split(':').map(Number);
  await t.tick(`03T${String(h).padStart(2, '0')}:${String(m! + 5).padStart(2, '0')}:00`);
}

test('after a mention: off means no inbox item and no mail for a later reaction; on again, both', async () => {
  const t = await world();
  assert.deepEqual(await t.stand(), { volgt: false, reden: null, vast: false });

  t.at('03T10:00:00');
  await t.asDeelnemerA('POST', `${t.task}/reacties`, {
    tekst: '@Collega A kijk even mee',
    vermeldingen: [t.collega.id],
  });
  await t.tick('03T10:05:00');
  assert.equal(t.mails('collega-a@example.org').length, 1);
  assert.equal((await t.inbox()).items.length, 1);
  assert.deepEqual(await t.stand(), { volgt: true, reden: 'vermelding', vast: false });

  const uit = await t.volgen(false);
  assert.equal(uit.status, 200);
  assert.deepEqual(uit.body, {
    taak: t.ids.taakA,
    volgen: { volgt: false, reden: null, vast: false },
  });
  // Idempotent: the same choice again is the same answer, and still one row.
  assert.deepEqual((await t.volgen(false)).body, uit.body);
  assert.equal(all(t.db, 'SELECT 1 FROM taakvolgen').length, 1);

  await reactieVanBeheerder(t, '11:00:00', 'Een vervolg dat Collega A niet hoort.');
  assert.equal(t.mails('collega-a@example.org').length, 1);
  assert.equal((await t.inbox()).items.length, 1);

  const aan = await t.volgen(true);
  assert.deepEqual(aan.body.volgen, { volgt: true, reden: 'gekozen', vast: false });
  await reactieVanBeheerder(t, '12:00:00', 'En dit hoort Collega A weer.');
  const later = t.mails('collega-a@example.org');
  assert.equal(later.length, 2);
  assert.equal(later[1]!.subject, 'Beheerder A reageerde op "Taak voor deelnemer A"');
  const items = (await t.inbox()).items;
  assert.equal(items.length, 2);
  assert.equal(items[0].soort, 'taak.reactie');
});

test('after an own reaction: off holds, until they comment again or are mentioned again', async () => {
  const t = await world();
  t.at('03T10:00:00');
  await t.asCollega('POST', `${t.task}/reacties`, { tekst: 'Ik heb een vraag.' });
  assert.deepEqual(await t.stand(), { volgt: true, reden: 'reactie', vast: false });
  assert.equal((await t.volgen(false)).status, 200);

  await reactieVanBeheerder(t, '11:00:00', 'Een antwoord dat Collega A niet hoort.');
  assert.equal(t.mails('collega-a@example.org').length, 0);
  assert.equal((await t.inbox()).items.length, 0);

  // Commenting again is a new reason: they follow again and hear the next one.
  t.at('03T12:00:00');
  await t.asCollega('POST', `${t.task}/reacties`, { tekst: 'Nog een vraag.' });
  assert.deepEqual(await t.stand(), { volgt: true, reden: 'reactie', vast: false });
  await reactieVanBeheerder(t, '13:00:00', 'Dit hoort Collega A.');
  assert.equal(t.mails('collega-a@example.org').length, 1);
  assert.equal((await t.inbox()).items.length, 1);

  // Off again; a new mention is a new reason too, and the mention itself reaches them.
  assert.equal((await t.volgen(false)).status, 200);
  await reactieVanBeheerder(t, '14:00:00', 'Niet voor Collega A.');
  assert.equal((await t.inbox()).items.length, 1);
  t.at('03T15:00:00');
  await t.asDeelnemerA('POST', `${t.task}/reacties`, {
    tekst: '@Collega A toch even kijken',
    vermeldingen: [t.collega.id],
  });
  assert.deepEqual(await t.stand(), { volgt: true, reden: 'vermelding', vast: false });
  assert.equal((await t.inbox()).items.length, 2);
});

test('a project member who did not follow can choose to; the choice is theirs alone', async () => {
  const t = await world();
  const log = () => all(t.db, 'SELECT id FROM gebeurtenissen').length;
  const before = log();
  const aan = await t.volgen(true);
  assert.equal(aan.status, 200);
  assert.deepEqual(aan.body.volgen, { volgt: true, reden: 'gekozen', vast: false });
  // No event: the task's history, which others read, says nothing of it.
  assert.equal(log(), before);

  // Another member reads only their own state, never Collega A's choice.
  const asAssignee = (await t.asDeelnemerA('GET', t.task)).body;
  assert.deepEqual(asAssignee.volgen, { volgt: true, reden: 'toegewezen', vast: true });
  assert.doesNotMatch(JSON.stringify(asAssignee), /gekozen/);
  const asBeheerder = (await t.asBeheerderA('GET', t.task)).body;
  assert.deepEqual(asBeheerder.volgen, { volgt: false, reden: null, vast: false });

  await reactieVanBeheerder(t, '11:00:00', 'Voor wie volgt.');
  assert.equal(t.mails('collega-a@example.org').length, 1);
  assert.equal((await t.inbox()).items.length, 1);
});

test('the assignee and the maker always follow: off is refused, nothing is written', async () => {
  const t = await world();
  const uit = await t.asDeelnemerA('POST', `${t.task}/volgen`, { volgen: false });
  assert.equal(uit.status, 409);
  assert.match(uit.body.error, /volgt hem altijd/);
  const aan = await t.asDeelnemerA('POST', `${t.task}/volgen`, { volgen: true });
  assert.equal(aan.status, 200);
  assert.deepEqual(aan.body.volgen, { volgt: true, reden: 'toegewezen', vast: true });

  // A task the beheerder made for the deelnemer: the beheerder is its maker.
  const made = await t.asBeheerderA('POST', '/v1/taken', {
    project: 'a',
    titel: 'Gemaakt door de beheerder',
    toegewezen_aan: t.people.deelnemerA.id,
  });
  assert.equal(made.status, 201);
  const asMaker = (await t.asBeheerderA('GET', `/v1/taken/${made.body.id}`)).body;
  assert.deepEqual(asMaker.volgen, { volgt: true, reden: 'maker', vast: true });
  const path = `/v1/taken/${made.body.id}/volgen`;
  assert.equal((await t.asBeheerderA('POST', path, { volgen: false })).status, 409);
  assert.equal(all(t.db, 'SELECT 1 FROM taakvolgen').length, 0);
});

test('who does not see the task, a project token and the Dash grant cannot reach the route', async () => {
  // In the lists of deelnemer and beheerder only: not the project token's, not Dash's.
  assert.ok(ROUTES.deelnemer.includes(ROUTE) && ROUTES.beheerder.includes(ROUTE));
  assert.equal(ROUTES.projecttoken.includes(ROUTE), false);
  assert.equal((DASH_ROUTES as readonly string[]).includes(ROUTE), false);

  const t = await world();
  // Outside the project: the same 404 as an unknown task.
  const hidden = await t.asDeelnemerB('POST', `${t.task}/volgen`, { volgen: true });
  const none = await t.asDeelnemerB('POST', '/v1/taken/0000000/volgen', { volgen: true });
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden.body, { error: `onbekende taak ${t.ids.taakA}` });
  assert.equal(none.status, 404);
  assert.deepEqual(none.body, { error: 'onbekende taak 0000000' });

  // A project token is nobody: an unknown route, also in its own project, and no state.
  const token = await t.asAgentA('POST', `${t.task}/volgen`, { volgen: true });
  assert.equal(token.status, 404);
  assert.match(token.body.error, /onbekende route POST/);
  assert.equal('volgen' in (await t.asAgentA('GET', t.task)).body, false);

  // The Dash grant of the eigenaar does not know the route either (SAM-61), and gets no state.
  const dash = await dashAsEigenaar(t);
  const viaDash = await dash('POST', `${t.task}/volgen`, { volgen: true });
  assert.equal(viaDash.status, 404);
  assert.match(viaDash.body.error, /onbekende route POST/);
  const gezien = await dash('GET', t.task);
  assert.equal(gezien.status, 200, JSON.stringify(gezien.body));
  assert.equal('volgen' in gezien.body, false);

  // A body that is not a choice is refused, and nothing is written.
  const bad = await t.asCollega('POST', `${t.task}/volgen`, { volgen: 'uit' });
  assert.equal(bad.status, 422);
  assert.equal(all(t.db, 'SELECT 1 FROM taakvolgen').length, 0);
});

test('with the owner token it is the owner’s own choice', async () => {
  const t = await world();
  // No person with the flag eigenaar yet: nobody to follow for.
  const nobody = await t.owner('POST', `${t.task}/volgen`, { volgen: true });
  assert.equal(nobody.status, 409);

  await t.owner('PATCH', `/v1/personen/${t.people.beheerderA.id}`, { eigenaar: true });
  // taakA was made with the owner token: the owner is its maker.
  assert.equal((await t.owner('POST', `${t.task}/volgen`, { volgen: false })).status, 409);
  const made = await t.asDeelnemerA('POST', '/v1/taken', { project: 'a', titel: 'Eigen taak' });
  const path = `/v1/taken/${made.body.id}/volgen`;
  const aan = await t.owner('POST', path, { volgen: true });
  assert.equal(aan.status, 200);
  assert.deepEqual(aan.body.volgen, { volgt: true, reden: 'gekozen', vast: false });
  const row = get(t.db, 'SELECT persoon_id, volgt FROM taakvolgen WHERE taak_id = ?', made.body.id);
  assert.deepEqual({ ...row }, { persoon_id: t.people.beheerderA.id, volgt: 1 });
  assert.equal((await t.owner('POST', '/v1/taken/0000000/volgen', { volgen: true })).status, 404);
});

test('the task page: one button, a plain form, for who may choose; none for assignee or maker', async () => {
  const t = await world();
  const form = `action="/t/${t.ids.taakA}/volgen"`;
  let html = await t.page(t.collegaCookie);
  assert.match(html, new RegExp(form));
  assert.match(html, /name="volgen" value="aan"/);
  assert.match(html, /Je krijgt geen bericht van nieuwe reacties op deze taak\./);
  assert.match(html, />\s*Volgen\s*</);

  const aan = await t.post(t.collegaCookie, { volgen: 'aan' });
  assert.equal(aan.status, 303);
  assert.equal(aan.headers.get('location'), `/t/${t.ids.taakA}#volgen`);
  html = await t.page(t.collegaCookie);
  assert.match(html, /name="volgen" value="uit"/);
  assert.match(html, /Je krijgt bericht van nieuwe reacties op deze taak\./);
  assert.match(html, />\s*Niet meer volgen\s*</);
  assert.deepEqual(await t.stand(), { volgt: true, reden: 'gekozen', vast: false });

  assert.equal((await t.post(t.collegaCookie, { volgen: 'uit' })).status, 303);
  assert.deepEqual(await t.stand(), { volgt: false, reden: null, vast: false });

  // Not from this site, or no choice at all: refused, and the choice stays as it was.
  const cross = await t.post(t.collegaCookie, { volgen: 'aan' }, 'https://voorbeeld.test');
  assert.equal(cross.status, 403);
  const leeg = await t.post(t.collegaCookie, {});
  assert.equal(leeg.status, 422);
  assert.match(await leeg.text(), /id="volgen-fout"/);
  assert.deepEqual(await t.stand(), { volgt: false, reden: null, vast: false });

  // The assignee and the maker always follow: no button.
  assert.doesNotMatch(await t.page(t.cookies.deelnemerA), new RegExp(form));
  const made = await t.asBeheerderA('POST', '/v1/taken', {
    project: 'a',
    titel: 'Gemaakt door de beheerder',
    toegewezen_aan: t.people.deelnemerA.id,
  });
  const madeHtml = await t.page(t.cookies.beheerderA, `/t/${made.body.id}`);
  assert.doesNotMatch(madeHtml, /\/volgen"/);
  // The beheerder who neither has nor made taakA may follow it.
  assert.match(await t.page(t.cookies.beheerderA), new RegExp(form));
});
