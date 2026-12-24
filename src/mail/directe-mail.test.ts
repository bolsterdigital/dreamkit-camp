import assert from 'node:assert/strict';
import { test } from 'node:test';
import { all, get, run } from '../opslag/db.ts';
import { createMailer } from './mailer.ts';
import { LINK_SECRET, PUBLIC_URL, twoProjects } from '../testing.ts';
import { memoryTransport } from './transport.ts';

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
  const task = `/v1/taken/${t.ids.taakA}`;
  const comment = async (tekst: string, time: string) => {
    at(time);
    const res = await t.owner('POST', `${task}/reacties`, { tekst });
    assert.equal(res.status, 201);
    return res.body.reacties.at(-1).id as number;
  };
  const received = () => mem.sent.filter((m) => m.to.email === t.people.deelnemerA.email);
  return { ...t, mem, tick, at, task, comment, received };
}

test('three reactions in five minutes wait until quiet and go out together, with safe HTML', async () => {
  const t = await world();
  await t.comment('Eerste reactie', '03T10:00:00');
  await t.comment('Tweede reactie', '03T10:02:00');
  await t.comment('Derde <b>reactie</b>', '03T10:04:00');
  await t.tick('03T10:08:59');
  assert.equal(t.received().length, 0);
  await t.tick('03T10:09:00');
  assert.equal(t.received().length, 1);
  const [m] = t.received();
  assert.match(m!.text, /Eerste reactie[\s\S]*Tweede reactie[\s\S]*Derde <b>reactie<\/b>/);
  assert.match(m!.html, /Derde &lt;b&gt;reactie&lt;\/b&gt;/);
  assert.doesNotMatch(m!.html, /<b>reactie/);
  assert.match(m!.text, new RegExp(`Reageer op de pagina: ${PUBLIC_URL}/t/${t.ids.taakA}`));
  assert.match(m!.html, />Reageer op de pagina<\/a>/);
  assert.match(m!.text, /Mailinstellingen:/);
  assert.equal(m!.headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  await t.tick('04T07:00:00');
  assert.equal(t.received().length, 1, 'direct news does not repeat in the daily mail');
});

test('three direct mails per local day: overflow appears once in the next daily mail', async () => {
  const t = await world();
  for (const hour of [10, 11, 12, 13]) {
    await t.comment(`Reactie ${hour}`, `03T${hour}:00:00`);
    await t.tick(`03T${hour}:05:00`);
  }
  assert.equal(t.received().length, 3);
  assert.deepEqual(
    t.received().map((m) => m.text.match(/Reactie \d+/)?.[0]),
    ['Reactie 10', 'Reactie 11', 'Reactie 12'],
  );
  assert.equal(
    all(t.db, "SELECT id FROM mails WHERE soort = 'direct' AND dag = '2026-12-03'").length,
    3,
  );
  await t.tick('04T07:00:00');
  assert.equal(t.received().length, 4);
  assert.match(t.received()[3]!.text, /Project A[\s\S]*Reactie van Jaap/);
  assert.doesNotMatch(t.received()[3]!.text, /[2-9] reacties van/);
  await t.comment('Reactie op een nieuwe dag', '04T09:00:00');
  await t.tick('04T09:05:00');
  assert.match(t.received()[4]!.text, /Reactie op een nieuwe dag/);
  await t.tick('07T07:00:00');
  assert.equal(t.received().length, 5);
});

for (const niveau of ['alles', 'dagmail', 'eigen-taken'] as const) {
  test(`Mailinstellingen ${niveau}: keeps own reminders, respects its news channels`, async () => {
    const t = await world();
    assert.equal(
      (await t.asDeelnemerA('PATCH', '/v1/mijn-mailinstellingen', { niveau })).status,
      200,
    );
    await t.owner('PATCH', t.task, { deadline: '2026-12-04' });
    await t.comment('Even over de taak', '03T10:00:00');
    await t.tick('03T10:05:00');
    assert.equal(
      t.received().some((m) => m.text.includes('Even over de taak')),
      niveau === 'alles',
    );
    await t.tick('04T07:00:00');
    const daily = t.received().at(-1)!;
    assert.match(daily.subject, /^Herinnering:/);
    assert.equal(daily.text.includes('Reactie van Jaap'), niveau === 'dagmail');
    assert.equal(daily.text.includes('Sinds de vorige mail'), niveau !== 'eigen-taken');
  });
}

test('reopening and page comments go directly to followers, with no mail to the actor or another project', async () => {
  const t = await world();
  t.at('03T10:00:00');
  await t.owner('POST', `${t.task}/afronden`, {});
  assert.equal(
    (await t.owner('POST', `${t.task}/heropenen`, { tekst: 'Graag de bron erbij.' })).status,
    200,
  );
  const pagina = (
    await t.asDeelnemerA('POST', '/v1/paginas', { project: 'a', soort: 'idee', titel: 'Een idee' })
  ).body.id;
  const reacties = `/v1/paginas/${pagina}/reacties`;
  assert.equal(
    (await t.asBeheerderA('POST', reacties, { tekst: 'Opmerking beheerder' })).status,
    201,
  );
  await t.tick('03T10:05:00');
  assert.equal(t.received().length, 1);
  assert.match(t.received()[0]!.text, /heropende[\s\S]*Graag de bron erbij/);
  assert.match(t.received()[0]!.text, /Opmerking beheerder/);
  assert.ok(t.received()[0]!.text.includes(`Reageer op de pagina: ${PUBLIC_URL}/b/${pagina}`));
  assert.equal(t.mem.sent.length, 1);
  t.at('03T10:06:00');
  await t.asDeelnemerA('POST', reacties, { tekst: 'Antwoord auteur' });
  await t.tick('03T10:11:00');
  assert.equal(t.mem.sent.length, 2);
  assert.equal(t.mem.sent[1]!.to.email, t.people.beheerderA.email);
  assert.match(t.mem.sent[1]!.text, /Antwoord auteur/);
});

test('direct rendering uses edited text, clears withdrawn items and rechecks access on retry', async () => {
  const t = await world();
  const edit = await t.comment('Oorspronkelijke tekst', '03T10:00:00');
  const withdraw = await t.comment('In te trekken tekst', '03T10:01:00');
  t.mem.state.fail = true;
  await t.tick('03T10:06:00');
  assert.equal(get(t.db, "SELECT pogingen FROM mails WHERE soort = 'direct'")?.pogingen, 1);
  assert.equal(
    (await t.owner('POST', `${t.task}/reacties/${edit}/bewerken`, { tekst: 'Nieuwe tekst' }))
      .status,
    200,
  );
  assert.equal((await t.owner('POST', `${t.task}/reacties/${withdraw}/intrekken`)).status, 200);
  t.mem.state.fail = false;
  await t.tick('03T10:07:00');
  assert.match(t.received()[0]!.text, /Nieuwe tekst/);
  assert.doesNotMatch(t.received()[0]!.text, /Oorspronkelijke|In te trekken/);

  await t.comment('Niet meer zichtbaar', '03T10:20:00');
  t.mem.state.fail = true;
  await t.tick('03T10:25:00');
  run(t.db, 'DELETE FROM lidmaatschappen WHERE persoon_id = ?', t.people.deelnemerA.id);
  t.mem.state.fail = false;
  await t.tick('03T10:26:00');
  assert.equal(t.received().length, 1);
});

test('a queued direct retry becomes daily news when the recipient changes modes', async () => {
  const t = await world();
  await t.comment('Een reactie in de wachtrij', '03T10:00:00');
  t.mem.state.fail = true;
  await t.tick('03T10:05:00');
  await t.asDeelnemerA('PATCH', '/v1/mijn-mailinstellingen', { niveau: 'dagmail' });
  t.mem.state.fail = false;
  await t.tick('04T07:00:00');
  assert.equal(t.received().length, 1);
  assert.match(t.received()[0]!.text, /Project A[\s\S]*Reactie van Jaap/);
  await t.tick('07T07:00:00');
  assert.equal(t.received().length, 1);
});

test('a reaction during the morning quiet period is delivered once, as direct mail', async () => {
  const t = await world();
  await t.comment('Net voor de dagmail', '04T06:58:00');
  await t.tick('04T07:00:00');
  assert.equal(t.received().length, 0);
  await t.tick('04T07:03:00');
  assert.match(t.received()[0]!.text, /Net voor de dagmail/);
  await t.tick('07T07:00:00');
  assert.equal(t.received().length, 1);
});

test('Friday daily mail includes a deadline change while an earlier reaction waits for quiet', async () => {
  const t = await world();
  await t.comment('Vraag over de planning', '04T06:57:00');
  t.at('04T06:59:00');
  assert.equal((await t.owner('PATCH', t.task, { deadline: '2026-12-18' })).status, 200);

  await t.tick('04T07:00:00'); // 08.00 in Amsterdam
  assert.equal(t.received().length, 1);
  const daily = t.received()[0]!;
  assert.match(daily.text, /Project A[\s\S]*deadline nu 18 december 2026/);
  assert.doesNotMatch(daily.text, /Reactie van|Vraag over de planning/);

  await t.tick('04T07:02:00');
  assert.equal(t.received().length, 2);
  assert.match(t.received()[1]!.text, /Vraag over de planning/);
  assert.doesNotMatch(t.received()[1]!.text, /deadline nu/);
  await t.tick('07T07:00:00');
  assert.equal(t.received().length, 2);
});

test('comments made in a concept never become direct news when the page is later published', async () => {
  const t = await world();
  t.at('03T10:00:00');
  const task = (
    await t.owner('POST', '/v1/taken', {
      project: 'a',
      pagina: t.ids.conceptA,
      titel: 'Onder concept',
      toegewezen_aan: t.people.deelnemerA.id,
    })
  ).body.id;
  assert.equal(
    (await t.owner('POST', `/v1/taken/${task}/reacties`, { tekst: 'Privétekst' })).status,
    201,
  );
  await t.owner('PATCH', `/v1/paginas/${t.ids.conceptA}`, { status: 'gepubliceerd' });
  await t.tick('03T10:05:00');
  await t.tick('04T07:00:00');
  assert.ok(t.received().length > 0);
  for (const mail of t.received()) {
    assert.doesNotMatch(
      mail.text,
      /Privétekst|reageerde op "Onder concept"|Onder concept\nReactie van/,
    );
  }
  assert.equal(get(t.db, "SELECT id FROM mails WHERE soort = 'direct'"), undefined);
});

test('direct mail queued before local midnight falls back to daily news after midnight', async () => {
  const t = await world();
  await t.comment('Laat bericht', '03T22:53:00');
  t.mem.state.fail = true;
  await t.tick('03T22:58:00');
  await t.tick('03T22:59:00');
  t.mem.state.fail = false;
  await t.tick('03T23:00:00');
  assert.equal(t.received().length, 0);
  await t.tick('04T07:00:00');
  assert.equal(t.received().length, 1);
  assert.match(t.received()[0]!.text, /Project A[\s\S]*Reactie van Jaap/);
});

async function requestWorld() {
  const t = await world();
  t.at('03T10:00:00');
  const made = await t.asDeelnemerA('POST', '/v1/paginas', {
    project: 'a',
    soort: 'verzoek',
    titel: 'Filter op organisatie',
    verzoek: { type: 'nieuw', doel: 'Gasten vinden', nu: 'Ik zoek in een spreadsheet' },
  });
  assert.equal(made.status, 201);
  const pagina = '/v1/paginas/' + made.body.id;
  const url = PUBLIC_URL + '/b/' + made.body.id;
  const steun = async (steun: boolean) => {
    assert.equal((await t.asBeheerderA('POST', pagina + '/steun', { steun })).status, 200);
  };
  const status = async (status: string) => {
    assert.equal((await t.owner('POST', pagina + '/verzoek-status', { status })).status, 200);
  };
  const summary = async (tekst: string) => {
    assert.equal((await t.owner('POST', pagina + '/samenvatting', { tekst })).status, 200);
  };
  const supporterMail = () => t.mem.sent.filter((m) => m.to.email === t.people.beheerderA.email);
  return { ...t, pagina, url, steun, status, summary, supporterMail };
}

test('request news bundles a status, a summary and a page comment for the author and supporter', async () => {
  const t = await requestWorld();
  const nonFollower = await t.owner('POST', '/v1/personen', {
    naam: 'Collega zonder steun',
    email: 'collega@example.org',
  });
  assert.equal(nonFollower.status, 201);
  assert.equal(
    (await t.owner('PUT', '/v1/projecten/a/leden/' + nonFollower.body.id, {})).status,
    200,
  );
  await t.steun(true);
  await t.status('vragen_open');
  t.at('03T10:02:00');
  await t.summary('Zoeken op organisatie');
  t.at('03T10:04:00');
  assert.equal(
    (await t.owner('POST', t.pagina + '/reacties', { tekst: 'Welke organisaties?' })).status,
    201,
  );
  await t.tick('03T10:08:59');
  assert.equal(t.mem.sent.length, 0);
  await t.tick('03T10:09:00');
  assert.equal(t.mem.sent.length, 2);
  assert.equal(t.received().length, 1);
  assert.equal(t.supporterMail().length, 1);
  for (const mail of t.mem.sent) {
    assert.match(mail.text, /Nieuwe status: Vragen open/);
    assert.match(mail.text, /Er staat een nieuwe samenvatting klaar/);
    assert.match(mail.text, /Welke organisaties\?/);
    assert.ok(mail.text.includes(t.url));
  }

  await t.steun(false);
  await t.status('live');
  await t.tick('03T10:14:00');
  assert.match(t.received()[1]!.text, /Nieuwe status: Live/);
  assert.equal(t.supporterMail().length, 1);

  await t.tick('04T07:00:00');
  for (const mail of t.mem.sent.slice(3)) {
    assert.doesNotMatch(mail.text, /Nieuwe status|nieuwe samenvatting|Reactie van Jaap/);
  }
});

test('request news goes to the daily mail or stays silent according to mail preferences', async () => {
  const t = await requestWorld();
  await t.steun(true);
  assert.equal(
    (await t.asDeelnemerA('PATCH', '/v1/mijn-mailinstellingen', { niveau: 'dagmail' })).status,
    200,
  );
  assert.equal(
    (await t.asBeheerderA('PATCH', '/v1/mijn-mailinstellingen', { niveau: 'eigen-taken' })).status,
    200,
  );
  await t.status('vragen_open');
  await t.summary('Zoeken op organisatie');
  await t.summary('');
  await t.status('live');
  await t.tick('03T10:05:00');
  assert.equal(t.mem.sent.length, 0);
  await t.tick('04T07:00:00');
  assert.equal(t.received().length, 1);
  assert.match(t.received()[0]!.text, /Nieuwe status: Live/);
  assert.doesNotMatch(t.received()[0]!.text, /Vragen open|nieuwe samenvatting/);
  assert.equal(t.supporterMail().length, 0);

  t.at('04T10:00:00');
  await t.summary('Zoeken en filteren op organisatie');
  await t.tick('07T07:00:00');
  assert.equal(t.received().length, 2);
  assert.match(t.received()[1]!.text, /Er staat een nieuwe samenvatting klaar/);
  assert.equal(t.supporterMail().length, 0);
});

test('requests use the same direct cap as task reactions and spill into daily mail once', async () => {
  const t = await requestWorld();
  await t.status('vragen_open');
  await t.tick('03T10:05:00');
  await t.comment('Een reactie op een taak', '03T11:00:00');
  await t.tick('03T11:05:00');
  t.at('03T12:00:00');
  await t.summary('Zoeken op organisatie');
  await t.tick('03T12:05:00');
  t.at('03T13:00:00');
  await t.status('live');
  await t.tick('03T13:05:00');
  assert.equal(t.received().length, 3);
  assert.match(t.received()[0]!.text, /Nieuwe status: Vragen open/);
  assert.match(t.received()[1]!.text, /Een reactie op een taak/);
  assert.match(t.received()[2]!.text, /Er staat een nieuwe samenvatting klaar/);
  await t.tick('04T07:00:00');
  assert.equal(t.received().length, 4);
  assert.match(t.received()[3]!.text, /Nieuwe status: Live/);
  assert.doesNotMatch(t.received()[3]!.text, /Vragen open|nieuwe samenvatting|Reactie van Jaap/);
  await t.tick('07T07:00:00');
  assert.equal(t.received().length, 4);
});
