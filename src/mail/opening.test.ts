// SAM-144: what the model gets to know for the opening of a message, when it is not asked at
// all, and what happens to an answer that is late, wrong or steered. The mailer runs against the
// real app and database; the model is Anthropic's own client on a fetch of the test.
// 7 December 2026 is a Monday; Amsterdam is UTC+1.

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { inspect } from 'node:util';
import { all, get, run } from '../opslag/db.ts';
import { LINK_SECRET, PUBLIC_URL, twoProjects } from '../testing.ts';
import { createMailer } from './mailer.ts';
import { claudeSchrijver, keur, MODEL, type Schrijver } from './opening.ts';
import { memoryTransport } from './transport.ts';

const GOED =
  'Er wachten 2 punten op je. Begin met het beeld voor de poster, want dat is morgen nodig.';
const VAST = 'Er liggen 2 punten bij je in Camp.';
const ACHT = '2026-12-07T07:00:00Z';

type Antwoord = { tekst?: string; stop?: string; status?: number };

/** Claude's own client, with this answer; keeps what was sent. */
function claude(antwoord: Antwoord = {}) {
  const gevraagd: { url: string; body: string }[] = [];
  const { tekst = GOED, stop = 'end_turn', status = 200 } = antwoord;
  const schrijver = claudeSchrijver('test-sleutel', {
    fetch: async (url, init) => {
      gevraagd.push({ url: String(url), body: String(init?.body) });
      return Response.json(
        status === 200
          ? {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model: MODEL,
              content: [{ type: 'text', text: tekst }],
              stop_reason: stop,
              stop_sequence: null,
              usage: { input_tokens: 400, output_tokens: 100 },
            }
          : { type: 'error', error: { type: 'api_error', message: 'proeffout' } },
        { status },
      );
    },
  });
  return { schrijver, gevraagd };
}

/** Project a belongs to a client with the switch on, unless told otherwise. */
async function world(
  t: TestContext,
  schrijver: Schrijver,
  { opening = true, openingMs }: { opening?: boolean | null; openingMs?: number } = {},
) {
  const log: string[] = [];
  for (const soort of ['log', 'warn', 'error'] as const)
    t.mock.method(console, soort, (...regel: unknown[]) => void log.push(regel.join(' ')));
  const w = await twoProjects();
  const mem = memoryTransport();
  const mailer = createMailer({
    db: w.db,
    transport: mem.transport,
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
    schrijver,
    ...(openingMs && { openingMs }),
  });
  for (const id of [w.ids.taakA, w.ids.taakBeheerA, w.ids.taakB])
    await w.owner('POST', `/v1/taken/${id}/afronden`, {});
  run(w.db, 'UPDATE inboxitems SET gelezen = 1');
  const klant = (await w.owner('POST', '/v1/organisaties', { naam: 'Klant' })).body;
  if (opening !== null) await w.owner('PATCH', '/v1/projecten/a', { organisatie: klant.id });
  if (opening) await w.owner('PATCH', `/v1/organisaties/${klant.id}`, { opening });
  const taak = async (body: object = {}) => {
    const r = await w.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Beeld voor de poster',
      toegewezen_aan: w.people.deelnemerA.id,
      ...body,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  };
  const tick = async (tijd = ACHT) => {
    w.at(tijd);
    const van = mem.sent.length;
    await mailer.tick(w.now());
    return mem.sent.slice(van).filter((m) => m.to.email === 'deel-a@example.org');
  };
  return { ...w, mem, log, klant, taak, tick };
}

test('the opening stands above the list; Claude gets questions, titles and deadlines only', async (t) => {
  const { schrijver, gevraagd } = claude();
  const w = await world(t, schrijver);
  await w.owner('POST', '/v1/personen', { naam: 'Wendelien van Buuren', email: 'wb@example.org' });
  const geheim = (
    await w.owner('POST', '/v1/paginas', {
      project: 'a',
      titel: 'Reorganisatie',
      status: 'concept',
    })
  ).body.id;
  const id = await w.taak({
    vraag: `Klopt [@Reorganisatie](/b/${geheim}) volgens Wendelien?`,
    titel: 'Beeld van van Buuren, mail wb@example.org',
    beschrijving: 'Alleen in Camp te lezen.',
    deadline: '2026-12-09',
  });
  await w.taak({
    titel: `Zie https://example.org/map en [@Reorganisatie](${PUBLIC_URL}/b/${geheim})`,
  });
  const [mail] = await w.tick();
  assert.ok(mail!.text.startsWith(`Hoi Deelnemer,\n\n${GOED}\n\n`));
  assert.ok(mail!.html.includes(`>${GOED}</p>`));
  assert.ok(!mail!.text.includes(VAST));
  assert.ok(mail!.text.includes(`${PUBLIC_URL}/t/${id}`), 'the code writes the links');

  assert.equal(gevraagd.length, 1);
  const { url, body } = gevraagd[0]!;
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.doesNotMatch(
    body,
    /Reorganisatie|Wendelien|Buuren|Deelnemer|Beheerder|example\.org|Alleen in Camp|Project A|Klant/i,
  );
  assert.ok(!body.includes(geheim) && !body.includes(id));
  const invoer = JSON.parse(JSON.parse(body).messages[0].content);
  assert.deepEqual(invoer, {
    items_total: 2,
    items: [
      {
        question: 'Klopt (link) volgens (name)?',
        title: 'Beeld van van (name), mail (address)',
        deadline: 'deadline woensdag 9 december',
      },
      { title: 'Zie (link) en (link)', deadline: 'geen deadline' },
    ],
  });
  assert.deepEqual(
    w.log.filter((r) => r.startsWith('[opening]')),
    ['[opening] mail 1: 400 tokens in, 100 uit'],
  );
});

test('a text whose references cannot be taken out does not go along', async (t) => {
  const { schrijver, gevraagd } = claude();
  const w = await world(t, schrijver);
  const { conceptA } = w.ids;
  // Two readings of one label: the mask cannot tell which it is, and withholds the text.
  const id = await w.taak({ titel: 'Eerste', deadline: '2026-12-09' });
  run(
    w.db,
    'UPDATE taken SET vraag = ? WHERE id = ?',
    `[Geheime titel]\n\n- [Geheime titel]: /b/${conceptA}`,
    id,
  );
  await w.taak({ titel: 'Tweede' });
  assert.equal((await w.tick()).length, 1);
  assert.doesNotMatch(gevraagd[0]!.body, /Geheime/);
  const { items } = JSON.parse(JSON.parse(gevraagd[0]!.body).messages[0].content);
  assert.deepEqual(items[0], { title: 'Eerste', deadline: 'deadline woensdag 9 december' });
});

test('each side of a hyphen in a name stays in too, and an apostrophe is one however it is typed', async (t) => {
  const { schrijver, gevraagd } = claude();
  const w = await world(t, schrijver);
  for (const [naam, email] of [
    ['Zoë Çelik-de Wit', 'zc@example.org'],
    ['Anne-Marie O’Brien', 'am@example.org'],
    ["Ruud d'Hondt", 'rh@example.org'],
  ])
    assert.equal((await w.owner('POST', '/v1/personen', { naam, email })).status, 201, naam);
  const gevallen: [string, string][] = [
    // The part before a hyphen, which has a particle after it.
    ['Vraag Çelik en mevrouw Çelik-de Wit', 'Vraag (name) en mevrouw (name) (name)'],
    // Both sides of a hyphen, next to the whole.
    ['Anne en Marie, of Anne-Marie', '(name) en (name), of (name)'],
    // A space where the name has a hyphen.
    ['Anne Marie weet het', '(name) (name) weet het'],
    // Straight in the text, curly in the name.
    ["O'Brien en O'Briens plan", '(name) en (name) plan'],
    ['O’Brien en O‘Brien, O´Brien, O`Brien', '(name) en (name), (name), (name)'],
    // And the other way round.
    ['Bel d’Hondt of D’HONDT', 'Bel (name) of (name)'],
    // What it does not see: no accent or apostrophe, one word, a digit to it.
    ['Zoe Celik, Annemarie OBrien, Marie2', 'Zoe Celik, Annemarie OBrien, Marie2'],
  ];
  for (const [i, [titel]] of gevallen.entries())
    await w.taak({ titel, deadline: `2026-12-${10 + i}` });
  assert.equal((await w.tick()).length, 1);
  const { items } = JSON.parse(JSON.parse(gevraagd[0]!.body).messages[0].content);
  assert.deepEqual(
    items.map((item: { title: string }) => item.title),
    gevallen.map(([, verwacht]) => verwacht),
  );
});

test('a particle of a name is no name: it stays in the text where it stands alone', async (t) => {
  const { schrijver, gevraagd } = claude();
  const w = await world(t, schrijver);
  for (const [naam, email] of [
    ['Jan in ’t Veld', 'jv@example.org'],
    ['Sanne op den Akker', 'sa@example.org'],
  ])
    assert.equal((await w.owner('POST', '/v1/personen', { naam, email })).status, 201, naam);
  await w.taak({ titel: 'Beeld in de poster, ’t is voor Jan in ’t Veld', deadline: '2026-12-10' });
  await w.taak({ titel: 'Reageer op het plan van Akker en Veld', deadline: '2026-12-11' });
  assert.equal((await w.tick()).length, 1);
  const { items } = JSON.parse(JSON.parse(gevraagd[0]!.body).messages[0].content);
  assert.deepEqual(
    items.map((item: { title: string }) => item.title),
    ["Beeld in de poster, 't is voor (name)", 'Reageer op het plan van (name) en (name)'],
  );
});

test('each side of an apostrophe in a name stays in too, from two letters', async (t) => {
  const { schrijver, gevraagd } = claude();
  const w = await world(t, schrijver);
  for (const [naam, email] of [
    ['D’Angelo Russell', 'da@example.org'],
    ["Ruud d'Hondt", 'rh@example.org'],
    ['Anne-Marie O’Brien-Smit', 'am@example.org'],
    ["Jan 'Bolle' Jansen", 'jb@example.org'],
    ['Maarten ’t Hart', 'mh@example.org'],
    ['Lia Dell’Acqua', 'la@example.org'],
    ['Keola Kaʻahu', 'kk@example.org'],
  ])
    assert.equal((await w.owner('POST', '/v1/personen', { naam, email })).status, 201, naam);
  const gevallen: [string, string][] = [
    ['Angelo, Hondt, Brien en Bolle', '(name), (name), (name) en (name)'],
    ["D'Angelo, d’Hondt, O'Brien en 'Bolle'", '(name), (name), (name) en (name)'],
    ['ANGELO’s plan, Briens plan, Smit', '(name) plan, (name) plan, (name)'],
    // Two apostrophes that are rarely typed: U+201B, and U+02BB, which Unicode calls a letter.
    ['O‛Brien, OʻBrien en Ka’ahu', '(name), (name) en (name)'],
    // One letter is no name, and neither is the article before an Italian one.
    ['’t Is d of O: il tema dell’arte', "'t Is d of O: il tema dell'arte"],
    // As before: without its apostrophe it is another word.
    ['DAngelo, dHondt', 'DAngelo, dHondt'],
  ];
  for (const [i, [titel]] of gevallen.entries())
    await w.taak({ titel, deadline: `2026-12-${10 + i}` });
  assert.equal((await w.tick()).length, 1);
  const { items } = JSON.parse(JSON.parse(gevraagd[0]!.body).messages[0].content);
  assert.deepEqual(
    items.map((item: { title: string }) => item.title),
    gevallen.map(([, verwacht]) => verwacht),
  );
});

test('an apostrophe that Unicode calls a letter is one too, and a blank letter is a space', async (t) => {
  const { schrijver, gevraagd } = claude();
  const w = await world(t, schrijver);
  for (const [naam, email] of [
    ["Sean O'Brien", 'sb@example.org'],
    // The same the other way round: such a letter in the name, a straight one in the text.
    ['Ruud d\ua78cHondt', 'rh@example.org'],
  ])
    assert.equal((await w.owner('POST', '/v1/personen', { naam, email })).status, 201, naam);
  const letters = [
    ...'\u02b9\u02ba\u02bb\u02bc\u02bd\u02be\u02bf\u02c8\u02ca\u02cb\u02ee',
    ...'\u0374\u0559\u07f4\u07f5\ua78b\ua78c',
  ];
  const gevallen: [string, string][] = [
    [letters.map((a) => `O${a}Brien`).join(', '), letters.map(() => '(name)').join(', ')],
    [letters.map((a) => `x${a}brien`).join(', '), letters.map(() => "x'(name)").join(', ')],
    ["d'Hondt, Hondt en d\u02b9hondts plan", '(name), (name) en (name) plan'],
    ['Brien\u3164belt, \uffa0Brien\u1160, \u115fHondt', '(name) belt, (name) , (name)'],
  ];
  for (const [i, [titel]] of gevallen.entries())
    await w.taak({ titel, deadline: `2026-12-${10 + i}` });
  assert.equal((await w.tick()).length, 1);
  const { items } = JSON.parse(JSON.parse(gevraagd[0]!.body).messages[0].content);
  assert.deepEqual(
    items.map((item: { title: string }) => item.title),
    gevallen.map(([, verwacht]) => verwacht),
  );
});

test('dell, dall and degl are an article before a vowel, and a name on their own', async (t) => {
  const titels = [
    'Dell belt morgen, Dells plan, Dell’s plan, DELL',
    "Dell'll call, Dell'd like it, 'Dell'",
    'il tema dell’arte, DALL’INIZIO, degl’altri, dell’Èremo, dell’hotel',
    'Dell’Acqua, dell’acqua, Acqua, Dall’Oglio',
  ];
  const acqua = ['Lia Dell’Acqua', 'la@example.org'];
  const dell = ['Michael Dell', 'md@example.org'];
  const arte = "il tema dell'arte, DALL'INIZIO, degl'altri, dell'Èremo, dell'hotel";
  for (const [namen, verwacht] of [
    // Nobody is called Dell: it stays, and only the other side of the apostrophe is a name.
    [
      [acqua],
      [
        "Dell belt morgen, Dells plan, Dell's plan, DELL",
        "Dell'll call, Dell'd like it, 'Dell'",
        arte,
        "(name), (name), (name), Dall'Oglio",
      ],
    ],
    // Somebody is, and the article still stays.
    [
      [acqua, dell],
      [
        '(name) belt morgen, (name) plan, (name) plan, (name)',
        "(name)'ll call, (name)'d like it, '(name)'",
        arte,
        "(name), (name), (name), Dall'Oglio",
      ],
    ],
  ] as const) {
    const { schrijver, gevraagd } = claude();
    const w = await world(t, schrijver);
    for (const [naam, email] of namen)
      assert.equal((await w.owner('POST', '/v1/personen', { naam, email })).status, 201, naam);
    for (const [i, titel] of titels.entries())
      await w.taak({ titel, deadline: `2026-12-${10 + i}` });
    assert.equal((await w.tick()).length, 1);
    const { items } = JSON.parse(JSON.parse(gevraagd[0]!.body).messages[0].content);
    assert.deepEqual(
      items.map((item: { title: string }) => item.title),
      verwacht,
    );
    t.mock.restoreAll();
  }
});

test('no call without the switch, without an organisation, or for a single point', async (t) => {
  for (const opening of [false, null]) {
    const { schrijver, gevraagd } = claude();
    const w = await world(t, schrijver, { opening });
    await w.taak();
    await w.taak({ titel: 'Tweede' });
    const [mail] = await w.tick();
    assert.ok(mail!.text.includes(VAST), String(opening));
    assert.equal(gevraagd.length, 0, String(opening));
    t.mock.restoreAll();
  }
  const { schrijver, gevraagd } = claude();
  const w = await world(t, schrijver);
  await w.taak();
  assert.match((await w.tick())[0]!.text, /Er ligt één punt bij je/);
  assert.equal(gevraagd.length, 0);
});

test('one point of a project that is off keeps the whole message from the model', async (t) => {
  for (const soort of ['taak', 'vermelding']) {
    const { schrijver, gevraagd } = claude();
    const w = await world(t, schrijver);
    const wie = w.people.deelnemerA.id;
    await w.owner('PUT', `/v1/projecten/b/leden/${wie}`, {});
    await w.tick('2026-12-04T07:00:00Z');
    w.at('2026-12-04T10:00:00Z');
    await w.taak();
    if (soort === 'taak') await w.taak({ project: 'b', titel: 'Van een ander' });
    else
      await w.owner('POST', `/v1/paginas/${w.ids.paginaB}/reacties`, {
        tekst: 'Kijk je mee?',
        vermeldingen: [wie],
      });
    const [mail] = await w.tick();
    assert.ok(mail!.text.includes(VAST), soort);
    assert.equal(gevraagd.length, 0, soort);
    t.mock.restoreAll();
  }
});

test('an error, a refusal or a rejected answer gives the fixed sentence, and the mail goes', async (t) => {
  const gevallen: [Antwoord, RegExp][] = [
    [{ status: 401 }, /: dienst 401$/],
    [{ status: 529 }, /: dienst 529$/],
    [{ stop: 'refusal', tekst: '' }, /: refusal$/],
    [{ stop: 'max_tokens' }, /: max_tokens$/],
    [{ tekst: 'Er wachten 2 punten op je. Kijk op https://kwaad.example.' }, /, afgekeurd$/],
  ];
  for (const [antwoord, regel] of gevallen) {
    const w = await world(t, claude(antwoord).schrijver);
    await w.taak();
    await w.taak({ titel: 'Tweede' });
    const [mail, ...rest] = await w.tick();
    assert.equal(rest.length, 0);
    assert.ok(mail!.text.includes(VAST), String(regel));
    assert.doesNotMatch(mail!.text, /kwaad/);
    const [log] = w.log.filter((r) => r.startsWith('[opening]'));
    assert.match(log!, regel);
    assert.doesNotMatch(log!, /poster|Tweede|kwaad/);
    t.mock.restoreAll();
  }
});

test('a model that does not answer holds the mail up no longer than its time', async (t) => {
  const wakker = setInterval(() => {}, 1000);
  try {
    const w = await world(t, () => new Promise(() => {}), { openingMs: 50 });
    await w.taak();
    await w.taak({ titel: 'Tweede' });
    const [mail] = await w.tick();
    assert.ok(mail!.text.includes(VAST));
    assert.ok(w.log.includes('[opening] mail 1: te laat'));
  } finally {
    clearInterval(wakker);
  }
});

test('a mail asks once: another try has the same opening, or the fixed one if the points changed', async (t) => {
  for (const verandert of [false, true]) {
    const { schrijver, gevraagd } = claude();
    const w = await world(t, schrijver);
    const id = await w.taak();
    await w.taak({ titel: 'Tweede' });
    w.mem.state.fail = true;
    assert.deepEqual(await w.tick(), []);
    assert.equal(get(w.db, 'SELECT opening FROM mails')!.opening, GOED);
    w.mem.state.fail = false;
    if (verandert) await w.owner('PATCH', `/v1/taken/${id}`, { titel: 'Iets anders' });
    const [mail] = await w.tick('2026-12-07T07:02:00Z');
    assert.ok(mail!.text.includes(verandert ? VAST : GOED));
    assert.equal(gevraagd.length, 1);
    t.mock.restoreAll();
  }
});

test('what changes during the call counts: no mail to who unsubscribed, no text of a hidden task', async (t) => {
  let tussendoor = async () => {};
  const w = await world(t, async () => {
    await tussendoor();
    return { tekst: GOED, tokens: { in: 1, uit: 1 } };
  });
  const wie = w.people.deelnemerA.id;
  const id = await w.taak();
  await w.taak({ titel: 'Tweede' });
  await w.taak({ titel: 'Derde' });
  tussendoor = async () => {
    await w.owner('PATCH', `/v1/taken/${id}`, { pagina: w.ids.conceptA });
  };
  const [mail] = await w.tick();
  assert.ok(mail!.text.includes(VAST));
  assert.doesNotMatch(mail!.text, /poster/);

  w.at('2026-12-07T10:00:00Z');
  await w.taak({ titel: 'Vierde' });
  tussendoor = async () => {
    run(w.db, "UPDATE personen SET afgemeld_op = '2026-12-08' WHERE id = ?", wie);
  };
  assert.deepEqual(await w.tick('2026-12-08T07:00:00Z'), []);
});

test('a mail whose opening cannot be kept goes with the fixed sentence, and the others go as well', async (t) => {
  const w = await world(t, claude().schrijver);
  const { beheerderA, deelnemerA } = w.people;
  for (const toegewezen_aan of [beheerderA.id, deelnemerA.id]) {
    await w.taak({ toegewezen_aan });
    await w.taak({ titel: 'Tweede', toegewezen_aan });
  }
  // The database refuses to keep what was asked for the mail of one of them.
  w.db.exec(
    `CREATE TRIGGER proef BEFORE UPDATE OF opening_bron ON mails WHEN NEW.persoon_id = ${deelnemerA.id}
     BEGIN SELECT RAISE(ABORT, 'Beeld voor de poster'); END`,
  );
  const [mail, ...rest] = await w.tick();
  assert.equal(rest.length, 0);
  assert.ok(mail!.text.includes(VAST));
  const ander = w.mem.sent.filter((m) => m.to.email === 'beheer-a@example.org');
  assert.equal(ander.length, 1);
  assert.ok(ander[0]!.text.includes(GOED));
  const regels = w.log.filter((r) => r.startsWith('[opening]'));
  assert.equal(regels.length, 2);
  assert.ok(
    regels.some((r) => /^\[opening\] mail \d+: ERR_SQLITE_ERROR$/.test(r)),
    regels.join(),
  );
  assert.doesNotMatch(regels.join(), /poster/);
});

test('the client of Claude logs no request, whatever the environment asks', async (t) => {
  process.env.ANTHROPIC_LOG = 'debug';
  t.after(() => delete process.env.ANTHROPIC_LOG);
  const gezegd: string[] = [];
  for (const soort of ['debug', 'info'] as const)
    t.mock.method(console, soort, (...regel: unknown[]) => {
      gezegd.push(regel.map((deel) => inspect(deel, { depth: 8 })).join(' '));
    });
  const w = await world(t, claude().schrijver);
  await w.taak();
  await w.taak({ titel: 'Tweede' });
  assert.ok((await w.tick())[0]!.text.includes(GOED));
  assert.doesNotMatch([...gezegd, ...w.log].join('\n'), /poster|Tweede|test-sleutel/);
});

test('an answer passes only as plain text with the right number and nothing to click or call', () => {
  const bron = { taal: 'nl' as const, items_total: 2, items: [] };
  for (const goed of [
    GOED,
    '2 items are waiting for you. Start with the poster, due on 9 December 2026.',
    'Bei dir liegen 2 Punkte. Fang mit dem Plakat an, denn die Frist ist am 9. Dezember.',
    'Ci sono 2 punti per te; comincia dal manifesto, perché scade domani!',
    // A colon with a space after it, a time, a short number and a second date are no number to call.
    'Er wachten 2 punten op je: begin met de poster, die is om 14:30 uur nodig.',
    'Er wachten 2 punten op je. Begin met de poster voor 14 020 bezoekers op 9 en 10 december.',
    // A word between two numbers keeps them apart, and so does a letter when they are short.
    'Er wachten 2 punten op je. Begin met de begroting van 2026 en 2027.',
    'Er wachten 2 punten op je. Begin met de poster, die is over 3 à 4 dagen nodig.',
  ])
    assert.equal(keur(` ${goed}\n`, bron), goed);
  for (const fout of [
    '',
    'Er zijn 2.',
    'Er wachten 3 punten op je. Begin met de poster.',
    'Er wachten 12 punten op je. Begin met de poster.',
    'Er wachten 2 punten. Begin met de poster. Die is morgen nodig.',
    'Er wachten 2 punten op je.\nBegin met de poster.',
    'Er wachten 2 punten op je en begin met de poster',
    `Er wachten 2 punten op je. ${'Begin met de poster '.repeat(20)}.`,
    'Er wachten 2 punten op je. Ga naar https://kwaad.example nu.',
    'Er wachten 2 punten op je. Ga naar kwaad.example nu.',
    'Er wachten 2 punten op je. Ga naar kwaad．example nu.',
    'Er wachten 2 punten op je. Ga naar kwaad。example nu.',
    'Er wachten 2 punten op je. Mail naar iemand@kwaad nu.',
    'Er wachten 2 punten op je. Bel 06-1234 5678 nu.',
    // Whatever stands between the digits: a dash of a word processor, two spaces, a comma.
    'Er wachten 2 punten op je. Bel 06–1234–5678 nu.',
    'Er wachten 2 punten op je. Bel 06‐1234‑5678 nu.',
    'Er wachten 2 punten op je. Bel 06‒1234−5678 nu.',
    'Er wachten 2 punten op je. Bel 06 - 1234 - 5678 nu.',
    'Er wachten 2 punten op je. Bel 06  1234  5678 nu.',
    'Er wachten 2 punten op je. Bel +31–6–1234–5678 nu.',
    'Er wachten 2 punten op je. Bel 06,1234,5678 nu.',
    'Er wachten 2 punten op je. Bel 06·1234·5678 nu.',
    "Er wachten 2 punten op je. Bel 06'1234'5678 nu.",
    'Er wachten 2 punten op je. Bel 06:1234:5678 nu.',
    'Er wachten 2 punten op je. Bel 0800–1234 nu.',
    // One letter between the digits: an x, a long vowel mark, an apostrophe, a blank one.
    'Er wachten 2 punten op je. Bel 06x1234x5678 nu.',
    'Er wachten 2 punten op je. Bel 06 X 1234 X 5678 nu.',
    'Er wachten 2 punten op je. Bel 06ー1234ー5678 nu.',
    'Er wachten 2 punten op je. Bel 06\uff701234\uff705678 nu.',
    'Er wachten 2 punten op je. Bel 06ʼ1234ʼ5678 nu.',
    'Er wachten 2 punten op je. Bel 06123\u316445678 nu.',
    // Two blank letters are no word, and one has no place anywhere.
    'Er wachten 2 punten op je. Bel 06123\u3164\u316445678 nu.',
    'Er wachten 2 punten op je. Bel 06123\u1160\u116045678 nu.',
    'Er wachten 2 punten op je. Bel 06123\u115f\u116045678 nu.',
    'Er wachten 2 punten op je. Bel 06123\uffa0\uffa045678 nu.',
    'Er wachten 2 punten op je. Begin met de\u3164poster nu.',
    // Digits of another script.
    'Er wachten 2 punten op je. Bel ٠٦١٢٣٤٥٦٧٨ nu.',
    'Er wachten 2 punten op je. Bel ０６１２３４５６７８ nu.',
    // A scheme and what it opens.
    'Er wachten 2 punten op je. Tik tel:112 nu.',
    'Er wachten 2 punten op je. Tik sms:12345 nu.',
    'Er wachten 2 punten op je. Tik mailto:jaap nu.',
    'Er wachten 2 punten op je. Ga naar https:kwaad nu.',
    // The number of points is the first number, not one that stands somewhere.
    'Er wachten 3 punten op je. Begin met de poster van 2 december.',
    'Op 9 december is de poster nodig, het eerste van je 2 punten.',
    'Er wachten ٢ punten op je. Begin met de poster.',
    // And it ends there.
    'Er wachten 2.000 punten op je. Begin met de poster.',
    'Er wachten 2 000 punten op je. Begin met de poster.',
    'Er wachten 2\u202f000 punten op je. Begin met de poster.',
    'Er wachten 2,5 punten op je. Begin met de poster.',
    'Er wachten 2 à 3 punten op je. Begin met de poster.',
    'Er wachten 2 punten op je. Begin met [de poster] nu.',
    'Er wachten 2 punten op je. Begin met <b>de poster</b> nu.',
    'Er wachten 2 punten op je. Begin met **de poster** nu.',
    'Er wachten 2 punten op je. Vraag het aan (name) nu.',
    'Er wachten 2 punten op je. Begin met de \u202eposter nu.',
    'Er wachten 2 punten op je. Begin met de pos\u200bter nu.',
  ])
    assert.equal(keur(fout, bron), undefined, fout);
});

test('only the owner token turns the switch, and the log says so', async () => {
  const t = await twoProjects();
  const { id } = (await t.owner('POST', '/v1/organisaties', { naam: 'Klant' })).body;
  const pad = `/v1/organisaties/${id}`;
  const stand = async () => (await t.owner('GET', '/v1/organisaties')).body[0].opening;
  assert.equal(await stand(), false, 'off until someone turns it on');
  for (const wie of [t.asBeheerderA, t.asDeelnemerA, t.asAgentA])
    assert.equal((await wie('PATCH', pad, { opening: true })).status, 404);
  await t.owner('PATCH', `/v1/personen/${t.people.beheerderA.id}`, { eigenaar: true });
  assert.equal((await t.asBeheerderA('PATCH', pad, { opening: true })).status, 404);
  assert.equal((await t.owner('PATCH', pad, {})).status, 422);
  assert.equal((await t.owner('PATCH', pad, { opening: 'ja' })).status, 422);
  assert.equal((await t.owner('PATCH', '/v1/organisaties/99', { opening: true })).status, 404);
  assert.equal(await stand(), false);
  for (const opening of [true, true, false]) {
    const r = await t.owner('PATCH', pad, { opening });
    assert.deepEqual([r.status, r.body.opening], [200, opening]);
    assert.equal(await stand(), opening);
  }
  assert.deepEqual(
    all(t.db, "SELECT gegevens FROM gebeurtenissen WHERE soort = 'organisatie.gewijzigd'").map(
      (r) => JSON.parse(String(r.gegevens)),
    ),
    [
      { id, opening: true },
      { id, opening: false },
    ],
  );
});
