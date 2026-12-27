// The CLI against a real server on a free port: the SAM-1 scenario end to end (a project
// with two people, a briefing and three tasks, one reported done and closed, and a log
// that says who did what).

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { serve, type ServerType } from '@hono/node-server';
import { createApp } from '../app.ts';
import { open } from '../opslag/db.ts';
import { personForLogin } from '../domein/people.ts';
import { matchProjectToken, parseProjectTokens } from '../toegang/project-tokens.ts';
import { ORG, TOKEN } from '../testing.ts';

const run = promisify(execFile);
const CLI = join(import.meta.dirname, 'cli.ts');
let server: ServerType;
let url = '';
let db: ReturnType<typeof open>;

before(async () => {
  db = open(':memory:');
  const app = createApp({ version: 'test', db, token: TOKEN, gerichtDelen: true });
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve());
  });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

async function samen(args: string[], env: Record<string, string> = {}) {
  try {
    const { stdout } = await run(process.execPath, [CLI, ...args], {
      env: {
        PATH: process.env.PATH,
        SAMEN_URL: url,
        SAMEN_TOKEN: TOKEN,
        SAMEN_ENV_FILE: '/nonexistent',
        ...env,
      },
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr.trim() };
  }
}
const json = async (args: string[], env?: Record<string, string>) => {
  const res = await samen([...args, '--json'], env);
  assert.equal(res.code, 0, res.stderr);
  return JSON.parse(res.stdout);
};

test('the SAM-1 scenario through the CLI', async () => {
  await json(['project', 'nieuw', 'proef', '--naam', 'Proefproject']);
  const a = await json([
    'persoon',
    'nieuw',
    '--naam',
    'Onderzoeker',
    '--email',
    'onderzoek@example.org',
  ]);
  const b = await json(['persoon', 'nieuw', '--naam', 'Vormgever', '--email', 'vorm@example.org']);
  await json(['lid', 'toevoegen', 'proef', String(a.id), '--rol', 'beheerder']);
  await json(['lid', 'toevoegen', 'proef', 'vorm@example.org']);
  const briefing = await json([
    'briefing',
    'nieuw',
    'proef',
    '--titel',
    'Eerste ronde',
    '--tekst',
    'Wat we vragen.',
  ]);

  const t1 = await json([
    'taak',
    'nieuw',
    'proef',
    '--titel',
    'Schetsen',
    '--voor',
    'vorm@example.org',
    '--deadline',
    '2026-12-10',
    '--briefing',
    briefing.id,
  ]);
  await json([
    'taak',
    'nieuw',
    'proef',
    '--titel',
    'Teksten',
    '--voor',
    String(a.id),
    '--briefing',
    briefing.id,
  ]);
  await json(['taak', 'nieuw', 'proef', '--titel', 'Beeld', '--link', 'https://example.org/map'], {
    SAMEN_AGENT: 'claude',
  });

  const aanleverlink = 'https://example.test/werk';
  const reported = await json([
    'taak',
    'klaar',
    t1.id,
    '--tekst',
    'Staan in de map.',
    '--aanleverlink',
    aanleverlink,
  ]);
  assert.equal(reported.aanleverlink, aanleverlink);
  assert.equal(reported.status, 'klaar_gemeld');
  const closed = await json(['taak', 'afronden', t1.id], { SAMEN_AGENT: 'claude' });
  assert.equal(closed.status, 'afgerond');

  const open = await json(['taak', 'lijst', '--project', 'proef']);
  assert.deepEqual(open.map((t: any) => t.titel).sort(), ['Beeld', 'Teksten']);
  const detail = await json(['briefing', 'toon', briefing.id]);
  assert.deepEqual(detail.voortgang, { afgerond: 1, open: 1 });

  const log = await json(['log', '--taak', t1.id]);
  assert.deepEqual(
    log.map((e: any) => [e.actor, e.soort]),
    [
      ['eigenaar', 'taak.aangemaakt'],
      ['eigenaar', 'taak.klaar_gemeld'],
      ['agent:claude', 'taak.afgerond'],
    ],
  );

  // The human form shows the same history.
  const shown = await samen(['taak', 'toon', t1.id]);
  assert.match(shown.stdout, /eigenaar: Staan in de map\./);
  assert.match(shown.stdout, /agent:claude\s+taak\.afgerond/);
});

test('a refusal is the server line on stderr with exit 1; misuse is exit 2', async () => {
  const refused = await samen(['taak', 'toon', 'abcdef0']);
  assert.deepEqual([refused.code, refused.stderr], [1, 'onbekende taak abcdef0']);
  const noToken = await samen(['project', 'lijst'], { SAMEN_TOKEN: 'fout' });
  assert.deepEqual([noToken.code, noToken.stderr], [1, 'geen geldig token']);
  const misuse = await samen(['taak', 'nieuw', 'proef']);
  assert.equal(misuse.code, 2);
  assert.match(misuse.stderr, /^--titel ontbreekt/);
});

test('samen projecttoken: a token and its entry, made locally; a bad name is exit 2', async () => {
  const { stdout } = await run(
    process.execPath,
    [CLI, 'projecttoken', 'tafel-agent', 'proef', '--json'],
    {
      env: { PATH: process.env.PATH, SAMEN_ENV_FILE: '/nonexistent' },
    },
  );
  const made = JSON.parse(stdout);
  assert.ok(made.token.length >= 32);
  const [entry] = parseProjectTokens(made.regel);
  assert.equal(entry?.naam, 'tafel-agent');
  assert.equal(entry?.project, 'proef');
  assert.equal(matchProjectToken([entry!], made.token)?.project, 'proef');
  await assert.rejects(
    run(process.execPath, [CLI, 'projecttoken', 'Tafel Agent', 'proef'], {
      env: { PATH: process.env.PATH, SAMEN_ENV_FILE: '/nonexistent' },
    }),
    (err: any) => err.code === 2,
  );
});

test('mail per person through the CLI: pause, mail off and on, and the escalations', async () => {
  const p = await json([
    'persoon',
    'nieuw',
    '--naam',
    'Ontwerper',
    '--email',
    'ontwerp@example.org',
  ]);
  const paused = await json(['persoon', 'wijzig', String(p.id), '--pauze-tot', '2026-12-20']);
  assert.equal(paused.snooze_tot, '2026-12-20');
  const off = await samen(['persoon', 'wijzig', String(p.id), '--mail', 'uit']);
  assert.match(off.stdout, /Ontwerper <ontwerp@example\.org> · afgemeld sinds \d{4}-\d{2}-\d{2}/);
  assert.deepEqual(await json(['escalaties', '--na', '0']), []);
  await json(['lid', 'toevoegen', 'proef', String(p.id)]);
  const assigned = await samen([
    'taak',
    'nieuw',
    'proef',
    '--titel',
    'Mailproef',
    '--voor',
    String(p.id),
  ]);
  assert.match(assigned.stdout, /Deze persoon heeft zich afgemeld/);
  const on = await json([
    'persoon',
    'wijzig',
    String(p.id),
    '--mail',
    'aan',
    '--pauze-tot',
    'geen',
  ]);
  assert.equal(on.afgemeld_op, null);
  assert.equal(on.snooze_tot, null);
  assert.equal((await samen(['persoon', 'wijzig', String(p.id), '--mail', 'soms'])).code, 2);
  assert.equal((await json(['escalaties', '--na', '0']))[0].taken[0].titel, 'Mailproef');
});

test('samen pagina: a notitie from a Markdown file; samen briefing is the same with soort briefing', async () => {
  await json(['project', 'nieuw', 'paginas', '--naam', "Pagina's"]);
  const dir = mkdtempSync(join(tmpdir(), 'samen-cli-'));
  try {
    const file = join(dir, 'x.md');
    writeFileSync(file, '# Strategie\n\nWaar we heen willen.\n');
    const notitie = await json([
      'pagina',
      'nieuw',
      'paginas',
      '--soort',
      'notitie',
      '--titel',
      'Strategie',
      '--bestand',
      file,
    ]);
    assert.equal(notitie.soort, 'notitie');
    assert.equal(notitie.tekst, '# Strategie\n\nWaar we heen willen.\n');
    assert.equal(notitie.auteur, 'eigenaar');

    const briefing = await json(['briefing', 'nieuw', 'paginas', '--titel', 'Opdracht']);
    assert.equal(briefing.soort, 'briefing');
    const taak = await json([
      'taak',
      'nieuw',
      'paginas',
      '--titel',
      'Eronder',
      '--pagina',
      notitie.id,
    ]);
    assert.equal(taak.pagina_id, notitie.id);

    const ids = async (args: string[]) => (await json(args)).map((p: any) => p.id);
    assert.deepEqual(await ids(['pagina', 'lijst', '--project', 'paginas']), [
      notitie.id,
      briefing.id,
    ]);
    assert.deepEqual(await ids(['briefing', 'lijst', '--project', 'paginas']), [briefing.id]);
    assert.deepEqual(await ids(['pagina', 'lijst', '--soort', 'notitie']), [notitie.id]);

    // wijzig through the alias leaves the soort alone; another soort goes through samen pagina.
    const changed = await json(['briefing', 'wijzig', notitie.id, '--titel', 'Koers']);
    assert.deepEqual([changed.soort, changed.titel], ['notitie', 'Koers']);
    assert.equal(
      (await samen(['briefing', 'nieuw', 'paginas', '--titel', 'x', '--soort', 'idee'])).code,
      2,
    );
    assert.equal(
      (
        await samen([
          'pagina',
          'nieuw',
          'paginas',
          '--titel',
          'x',
          '--tekst',
          'a',
          '--bestand',
          file,
        ])
      ).code,
      2,
    );
    const human = await samen(['pagina', 'toon', notitie.id]);
    assert.match(human.stdout, /^Lezers: alleen beheerders$/m);
    assert.match(
      (await samen(['briefing', 'toon', notitie.id])).stdout,
      /^Lezers: alleen beheerders$/m,
    );
    assert.match(human.stdout, /^Koers · notitie · concept · paginas · [0-9a-f]{7}/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('samen pagina versies and terugzetten: an older text back, and the replaced one kept', async () => {
  await json(['project', 'nieuw', 'versies', '--naam', 'Versies']);
  const p = await json(['pagina', 'nieuw', 'versies', '--titel', 'Eerst', '--tekst', 'een']);
  await json(['pagina', 'wijzig', p.id, '--tekst', 'twee']);
  await json(['pagina', 'wijzig', p.id, '--titel', 'Later', '--tekst', 'drie']);
  const versies = await json(['pagina', 'versies', p.id]);
  assert.deepEqual(
    versies.map((v: any) => v.tekens),
    [4, 3],
  );
  const oudste = versies.at(-1).id;
  const terug = await json(['pagina', 'terugzetten', p.id, String(oudste)]);
  assert.deepEqual([terug.titel, terug.tekst], ['Eerst', 'een']);
  // The text it replaced is a version now too.
  assert.equal((await json(['pagina', 'versies', p.id])).length, 3);
  const lines = (await samen(['pagina', 'versies', p.id])).stdout;
  assert.match(lines, /Later \(4 tekens\)/);
  const missing = await samen(['pagina', 'terugzetten', p.id, '999']);
  assert.equal(missing.code, 1);
  assert.equal(missing.stderr, `onbekende versie 999 van pagina ${p.id}`);
});

test('samen persoon wijzig --eigenaar: one person, and the CLI then acts as that person', async () => {
  await json(['project', 'nieuw', 'vlag', '--naam', 'Vlagproject']);
  const jaap = await json(['persoon', 'nieuw', '--naam', 'Jaap', '--email', 'jaap@example.org']);
  const ander = await json(['persoon', 'nieuw', '--naam', 'Ander', '--email', 'ander@example.org']);
  const change = ['persoon', 'wijzig', String(jaap.id), '--eigenaar'];
  try {
    const refused = await samen([...change, 'ja']);
    assert.equal(refused.code, 1);
    assert.equal(
      refused.stderr,
      'deze persoon is nog nooit ingelogd; de vlag kan pas na de eerste login',
    );
    db.prepare('UPDATE personen SET eigenaar = 1 WHERE id = ?').run(jaap.id);
    const cleared = await json([...change, 'nee']);
    assert.equal(cleared.eigenaar, false);
    assert.equal(cleared.subject, null);

    const ctx = { db, now: new Date().toISOString(), actor: '' };
    for (const person of [jaap, ander]) {
      personForLogin(ctx, {
        subject: `sub-${person.id}`,
        email: person.email,
        emailVerified: true,
        org: ORG,
      });
    }
    const set = await samen([...change, 'ja']);
    assert.equal(set.code, 0, set.stderr);
    assert.match(set.stdout, /· eigenaar$/m);
    const second = await samen(['persoon', 'wijzig', String(ander.id), '--eigenaar', 'ja']);
    assert.equal(second.code, 1);
    assert.match(second.stderr, /Jaap is al eigenaar/);
    assert.equal((await samen(['persoon', 'wijzig', '1', '--eigenaar', 'misschien'])).code, 2);
    const taak = await json(['taak', 'nieuw', 'vlag', '--titel', 'Door Jaap']);
    assert.equal(taak.log[0].actor, `persoon:${jaap.id}`);
  } finally {
    // The other tests here expect the log to say eigenaar.
    await json([...change, 'nee']);
  }
});

test('samen persoon ontkoppel: takes the Dreamkit ID off a person, once', async () => {
  const person = await json(['persoon', 'nieuw', '--naam', 'Weg', '--email', 'weg@example.org']);
  personForLogin(
    { db, now: new Date().toISOString(), actor: '' },
    { subject: 'sub-weg', email: person.email, emailVerified: true, org: ORG },
  );
  const done = await samen(['persoon', 'ontkoppel', 'weg@example.org']);
  assert.equal(done.code, 0, done.stderr);
  assert.equal(
    done.stdout,
    `persoon ${person.id} Weg <weg@example.org> is ontkoppeld van Dreamkit ID\n`,
  );
  const again = await samen(['persoon', 'ontkoppel', String(person.id)]);
  assert.equal(again.code, 1);
  assert.equal(again.stderr, 'Weg is niet gekoppeld aan een Dreamkit ID');
  assert.equal((await samen(['persoon', 'ontkoppel'])).code, 2);
});

test('CLI imports a Dreamkit ID profile snapshot by person ID', async () => {
  const person = await json(['persoon', 'nieuw', '--naam', 'Proef', '--email', 'taal@example.org']);
  const command = [
    'persoon',
    'importeer-profieltaal',
    String(person.id),
    '--subject',
    'proef-subject',
    '--email',
    'taal@example.org',
    '--gezien-op',
    '2026-12-03T08:59:00Z',
    '--locale',
    'de-CH',
  ];
  assert.deepEqual(await json(command), { bijgewerkt: true });
  assert.deepEqual(await json(command), { bijgewerkt: false });
  assert.equal(
    db.prepare('SELECT profieltaal FROM personen WHERE id = ?').get(person.id)?.profieltaal,
    'de',
  );
});

test('samen taak volgen: aan or uit for the owner; misuse is exit 2', async () => {
  await json(['project', 'nieuw', 'volg', '--naam', 'Volgproject']);
  const taak = await json(['taak', 'nieuw', 'volg', '--titel', 'Te volgen']);
  assert.equal((await samen(['taak', 'volgen', taak.id, 'misschien'])).code, 2);
  assert.equal((await samen(['taak', 'volgen', taak.id])).code, 2);
  const nobody = await samen(['taak', 'volgen', taak.id, 'aan']);
  assert.equal(nobody.code, 1);
  assert.equal(nobody.stderr, 'er is geen eigenaar die de taak kan volgen');

  const eigenaar = await json([
    'persoon',
    'nieuw',
    '--naam',
    'Volger',
    '--email',
    'volg@example.org',
  ]);
  db.prepare('UPDATE personen SET eigenaar = 1 WHERE id = ?').run(eigenaar.id);
  try {
    // The task was made with the owner token: the owner made it, and always follows it.
    const uit = await samen(['taak', 'volgen', taak.id, 'uit']);
    assert.equal(uit.code, 1);
    assert.match(uit.stderr, /volgt hem altijd/);
    const aan = await samen(['taak', 'volgen', taak.id, 'aan']);
    assert.equal(aan.code, 0, aan.stderr);
    assert.equal(aan.stdout.trim(), `je volgt taak ${taak.id} (je hebt of maakte hem: altijd)`);
    const asJson = await json(['taak', 'volgen', taak.id, 'aan']);
    assert.deepEqual(asJson.volgen, { volgt: true, reden: 'maker', vast: true });
  } finally {
    db.prepare('UPDATE personen SET eigenaar = 0 WHERE id = ?').run(eigenaar.id);
  }
});

test('verzoek: the CLI confirms precisely the version shown by pagina toon', async () => {
  await json(['project', 'nieuw', 'samenvatting', '--naam', 'Samenvatting']);
  const { id } = await json([
    'verzoek',
    'nieuw',
    'samenvatting',
    '--type',
    'vraag',
    '--titel',
    'Hoe zoek ik?',
  ]);
  const a = await json(['verzoek', 'samenvatting', id, '--tekst', 'Tekst A']);
  const toon = await samen(['pagina', 'toon', id]);
  assert.equal(toon.code, 0, toon.stderr);
  assert.ok(toon.stdout.includes(`Samenvatting (${a.samenvatting_op}):\nTekst A`));
  const b = await json(['verzoek', 'samenvatting', id, '--tekst', 'Tekst B']);
  const ontbreekt = await samen(['verzoek', 'bevestig', id]);
  assert.equal(ontbreekt.code, 2);
  assert.match(ontbreekt.stderr, /^samenvatting-op uit pagina toon ontbreekt/);
  const verlopen = await samen(['verzoek', 'bevestig', id, a.samenvatting_op]);
  assert.equal(verlopen.code, 1);
  assert.match(verlopen.stderr, /^de samenvatting is intussen gewijzigd/);
  assert.equal((await json(['pagina', 'toon', id])).bevestigd_op, null);
  assert.ok((await json(['verzoek', 'bevestig', id, b.samenvatting_op])).bevestigd_op);
});

test('verzoek: incompatible type changes and CLI restores keep the current type and status', async () => {
  await json(['project', 'nieuw', 'terugzetten', '--naam', 'Terugzetten']);
  const vraag = { type: 'vraag' };
  const wens = { type: 'nieuw', doel: 'Gasten vinden', nu: 'Ik blader door de lijst' };
  const pagina = '/v1/paginas';

  for (const [oud, nieuw, status] of [
    [vraag, wens, 'live'],
    [wens, vraag, 'beantwoord'],
  ] as const) {
    const call = (path: string, method: string, body?: unknown) =>
      fetch(url + path, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const gemaakt = await call(pagina, 'POST', {
      project: 'terugzetten',
      soort: 'verzoek',
      titel: 'Gastenlijst',
      verzoek: oud,
    });
    assert.equal(gemaakt.status, 201);
    const { id } = await gemaakt.json();
    const pad = `${pagina}/${id}`;
    assert.equal((await call(pad, 'PATCH', { verzoek: nieuw })).status, 200);
    const [versie] = await (await call(pad + '/versies', 'GET')).json();
    await json(['verzoek', 'status', id, status]);
    assert.equal((await call(pad, 'PATCH', { verzoek: oud })).status, 422);
    const herstel = await samen(['pagina', 'terugzetten', id, String(versie.id)]);
    assert.equal(herstel.code, 1);
    assert.ok(herstel.stderr.includes(`kent de status ${status} niet`));
    const huidig = await json(['pagina', 'toon', id]);
    assert.deepEqual(huidig.verzoek, nieuw);
    assert.equal(huidig.verzoek_status, status);
    assert.equal((await json(['pagina', 'versies', id])).length, 1);
  }
});

test('SAM-121 CLI explicitly manages readers and separate recipients with a version', async () => {
  await json(['project', 'nieuw', 'sam121-cli', '--naam', 'Proef gericht delen']);
  const owner = await json([
    'persoon',
    'nieuw',
    '--naam',
    'Schrijver proef',
    '--email',
    'schrijver-cli@example.test',
  ]);
  const reader = await json([
    'persoon',
    'nieuw',
    '--naam',
    'Lezer proef',
    '--email',
    'lezer-cli@example.test',
  ]);
  const vorige = db.prepare('SELECT id FROM personen WHERE eigenaar=1').get()?.id;
  db.prepare('UPDATE personen SET eigenaar=0 WHERE eigenaar=1').run();
  db.prepare('UPDATE personen SET eigenaar=1 WHERE id=?').run(owner.id);
  try {
    await json(['lid', 'toevoegen', 'sam121-cli', String(reader.id)]);
    const made = await json([
      'pagina',
      'nieuw',
      'sam121-cli',
      '--titel',
      'Besloten CLI proef',
      '--status',
      'gepubliceerd',
      '--publiek',
      'personen',
      '--lezer',
      String(reader.id),
      '--bericht-aan',
      String(reader.id),
    ]);
    assert.deepEqual(made.publiek, { modus: 'personen', lezers: [reader.id] });
    assert.equal(made.auteur_persoon, owner.id);
    for (const alias of ['pagina', 'briefing'])
      assert.match(
        (await samen([alias, 'toon', made.id])).stdout,
        new RegExp(`^Lezers: schrijver ${owner.id}, ${reader.id}$`, 'm'),
      );
    const updated = await json([
      'pagina',
      'wijzig',
      made.id,
      '--publiek',
      'project',
      '--gewijzigd',
      made.gewijzigd,
    ]);
    assert.deepEqual(updated.publiek, { modus: 'project' });
    const request = [
      'verzoek',
      'nieuw',
      'sam121-cli',
      '--type',
      'vraag',
      '--titel',
      'CLI verzoekproef',
    ];
    const targeted = await json([
      ...request,
      '--publiek',
      'personen',
      '--lezer',
      String(reader.id),
      '--bericht-aan',
      String(reader.id),
    ]);
    assert.deepEqual(targeted.publiek, { modus: 'personen', lezers: [reader.id] });
    assert.equal(targeted.auteur_persoon, owner.id);
    assert.deepEqual(
      db
        .prepare(
          "SELECT persoon_id FROM gebeurtenissen WHERE pagina_id=? AND soort='pagina.gedeeld'",
        )
        .all(targeted.id)
        .map((r) => r.persoon_id),
      [reader.id],
    );
    const count = db.prepare('SELECT count(*) AS n FROM paginas').get()?.n;
    const invalid = await samen([...request, '--publiek', 'personen']);
    assert.notEqual(invalid.code, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM paginas').get()?.n, count);
    const legacy = await json(request);
    assert.deepEqual(legacy.publiek, { modus: 'project' });
  } finally {
    db.prepare('UPDATE personen SET eigenaar=0 WHERE eigenaar=1').run();
    if (vorige != null) db.prepare('UPDATE personen SET eigenaar=1 WHERE id=?').run(vorige);
  }
});

test('SAM-141: a comment on a task says whether it asks or reports; an agent asks in one line', async () => {
  const agent = { SAMEN_AGENT: 'claude' };
  await json(['project', 'nieuw', 'beurt', '--naam', 'Beurt']);
  const p = await json(['persoon', 'nieuw', '--naam', 'Lezer', '--email', 'lezer@example.org']);
  await json(['lid', 'toevoegen', 'beurt', String(p.id)]);
  const nieuw = ['taak', 'nieuw', 'beurt', '--titel', 'Beeld', '--voor', String(p.id)];
  const kaal = await samen(nieuw, agent);
  assert.equal(kaal.code, 1);
  assert.match(kaal.stderr, /geef vraag mee: één regel van hooguit 140 tekens/);
  const taak = await json([...nieuw, '--vraag', 'Welk beeld kies je?'], agent);
  assert.equal(taak.vraag, 'Welk beeld kies je?');
  assert.equal(taak.aan_zet, 'toegewezene');

  const reactie = ['taak', 'reactie', taak.id, 'Ter informatie.'];
  const zonder = await samen(reactie, agent);
  assert.equal(zonder.code, 2);
  assert.match(zonder.stderr, /--beurt vraagt\|meldt ontbreekt/);
  assert.equal((await samen([...reactie, '--beurt', 'misschien'], agent)).code, 1);
  const na = await json([...reactie, '--beurt', 'meldt'], agent);
  assert.equal(na.reacties.at(-1).beurt, 'meldt');

  const concept = await json([...reactie, '--beurt', 'meldt', '--concept'], agent);
  assert.equal(concept.beurt, 'meldt');
  const pad = [String(concept.id), 'En nu?'];
  const gewijzigd = await json(['concept', 'wijzig', ...pad, '--beurt', 'vraagt'], agent);
  assert.equal(gewijzigd.beurt, 'vraagt');
  const toon = await samen(['taak', 'toon', taak.id]);
  assert.match(toon.stdout, /vraag: Welk beeld kies je\?/);
  assert.match(toon.stdout, /aan zet: Lezer sinds/);
  const leeg = await json(['taak', 'wijzig', taak.id, '--vraag', 'geen']);
  assert.equal(leeg.vraag, null, 'a person may leave it out');
});

test('SAM-142: samen opruim lists what was left, and its commands close it', async () => {
  await json(['project', 'nieuw', 'opruimproef', '--naam', 'Proefproject opruimen']);
  const leeg = await samen(['opruim', 'opruimproef']);
  assert.equal(leeg.code, 0, leeg.stderr);
  assert.equal(leeg.stdout.match(/: 0$/gm)?.length, 4);

  const pagina = await json([
    ...['pagina', 'nieuw', 'opruimproef', '--titel', 'Proefpagina'],
    ...['--tekst', 'Een alinea.', '--status', 'gepubliceerd'],
  ]);
  const taak = await json(['taak', 'nieuw', 'opruimproef', '--titel', 'Van niemand']);
  const start = await fetch(`${url}/v1/paginas/${pagina.id}/passages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ citaat: 'alinea', versie: pagina.gewijzigd, tekst: 'Verwerkt.' }),
  });
  const { id: gesprek } = (await start.json()) as { id: number };

  const lijst = await samen(['opruim', 'opruimproef']);
  assert.equal(lijst.code, 0, lijst.stderr);
  assert.match(lijst.stdout, new RegExp(`${taak.id}  0 dagen stil  Van niemand`));
  const commando = `samen pagina gesprek ${pagina.id} ${gesprek} opgelost`;
  assert.ok(lijst.stdout.includes(commando), lijst.stdout);
  const gedaan = await samen(commando.split(' ').slice(1));
  assert.equal(gedaan.stdout.trim(), `gesprek ${gesprek} bij pagina ${pagina.id} · opgelost`);
  const na = await json(['opruim', 'opruimproef']);
  assert.deepEqual(
    na.groepen.map((g: any) => g.punten.length),
    [0, 1, 0, 0],
  );

  const onbekend = await samen(['opruim', 'bestaat-niet']);
  assert.equal(onbekend.code, 1);
  assert.match(onbekend.stderr, /^onbekend project bestaat-niet$/);
  const zonderStatus = await samen(['pagina', 'gesprek', pagina.id, String(gesprek)]);
  assert.equal(zonderStatus.code, 2);
});

test('the switch for the opening of the message, per organisation', async () => {
  const { id, opening } = await json(['organisatie', 'nieuw', 'Klant met opening']);
  assert.equal(opening, false);
  const wijzig = (stand: string) => ['organisatie', 'wijzig', String(id), '--opening', stand];
  const fout = await samen(wijzig('ja'));
  assert.notEqual(fout.code, 0);
  assert.match(fout.stderr, /--opening is aan of uit/);
  assert.match((await samen(wijzig('aan'))).stdout, /Klant met opening · opening aan/);
  assert.match(
    (await samen(['organisatie', 'lijst'])).stdout,
    /Klant met opening · opening door Claude/,
  );
  assert.equal((await json(wijzig('uit'))).opening, false);
});
