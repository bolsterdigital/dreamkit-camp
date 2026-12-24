import assert from 'node:assert/strict';
import { test } from 'node:test';
import { get } from '../opslag/db.ts';
import { signLink, LINK_DAYS, type Doel } from '../mail/maillinks.ts';
import { createMailer } from '../mail/mailer.ts';
import { normaliseerTaal, profieltaal } from './profieltaal.ts';
import { LINK_SECRET, parked, PROJECT_TOKEN, PUBLIC_URL, setupAuth, TOKEN } from '../testing.ts';
import { memoryTransport } from '../mail/transport.ts';

const ontvanger = { sub: 'ontvanger', email: 'ontvanger@example.org', email_verified: true };
const t0 = '2026-12-03T08:59:00Z';
const t1 = '2026-12-03T09:00:00Z';
const path = (id: number) => `/v1/personen/${id}/profieltaal`;

async function world(opts: Parameters<typeof setupAuth>[0] = {}) {
  const t = setupAuth(opts);
  await t.owner('POST', '/v1/projecten', { slug: 'a', naam: 'Proefproject' });
  const person = async (email: string) => {
    const { body } = await t.owner('POST', '/v1/personen', { naam: 'Deelnemer', email });
    await t.owner('PUT', `/v1/projecten/a/leden/${body.id}`, {});
    return body.id as number;
  };
  const id = await person(ontvanger.email);
  const snapshot = () => ({ ...get(t.db, 'SELECT * FROM personen WHERE id = ?', id) });
  const importeer = (gezien_op: string, locale: string | null, extra: object = {}) =>
    t.owner('PUT', path(id), {
      subject: ontvanger.sub,
      email: ontvanger.email,
      locale,
      gezien_op,
      ...extra,
    });
  return { ...t, id, person, snapshot, importeer };
}

test('only supported and well-formed preferred languages are kept', () => {
  for (const [raw, want] of [
    ['nl', 'nl'],
    ['EN-gb', 'en'],
    ['en-GB-oed', 'en'],
    ['de-CH', 'de'],
    ['it-IT-x-test', 'it'],
    ['', null],
    ['und', null],
    ['es-ES', null],
    ['eng', null],
    ['nl_NL', null],
    ['de--CH', null],
    ['it-DE-DE', null],
    [null, null],
    [17, null],
  ] as const) {
    assert.equal(normaliseerTaal(raw), want, String(raw));
  }
});

test('owner imports by ID before first login and later by the linked subject', async () => {
  const w = await world();
  const original = w.snapshot();
  assert.equal(profieltaal(original), 'nl');
  assert.equal(original.profieltaal_gezien_op, null);
  assert.deepEqual(await w.importeer(t0, 'de-CH', { email: 'ONTVANGER@example.org' }), {
    status: 200,
    body: { bijgewerkt: true },
  });
  assert.deepEqual(w.snapshot(), {
    ...original,
    profieltaal: 'de',
    profieltaal_subject: ontvanger.sub,
    profieltaal_gezien_op: '2026-12-03T08:59:00.000Z',
  });
  assert.equal((await w.importeer(t0, 'de-CH')).body.bijgewerkt, false);
  assert.equal((await w.importeer(t0, 'it')).body.bijgewerkt, false);
  assert.equal((await w.importeer(t1, 'it', { email: 'onbekend@example.org' })).status, 409);
  assert.equal((await w.importeer(t1, 'it', { email: undefined })).status, 409);
  assert.equal((await w.importeer('2026-12-04T00:00:00Z', 'it')).status, 422);
  assert.equal((await w.importeer('2026-12-03', 'it')).status, 422);
  assert.equal((await w.importeer(t1, 'it', { email_verified: true })).status, 422);
  assert.equal(
    (await w.owner('PUT', '/v1/personen/ontvanger@example.org/profieltaal', {})).status,
    422,
  );
  assert.equal((await w.owner('PATCH', `/v1/personen/${w.id}`, { profieltaal: 'it' })).status, 422);
  assert.equal(w.snapshot().profieltaal, 'de');

  const { session } = await w.login({ ...ontvanger, locale: 'nl' });
  assert.ok(session);
  const linked = w.snapshot();
  assert.equal(linked.subject, ontvanger.sub);
  assert.equal((await w.importeer(t1, 'de', { subject: 'andere' })).status, 409);
  assert.equal((await w.importeer(t0, 'it')).body.bijgewerkt, false);
  w.at('2026-12-03T09:01:00Z');
  assert.deepEqual(await w.importeer('2026-12-03T10:01:00+01:00', null, { email: undefined }), {
    status: 200,
    body: { bijgewerkt: true },
  });
  assert.deepEqual(w.snapshot(), {
    ...linked,
    profieltaal: null,
    profieltaal_gezien_op: w.now().toISOString(),
  });
  const profile = { subject: ontvanger.sub, locale: 'it', gezien_op: w.now().toISOString() };
  const untouched = w.snapshot();
  for (const who of [{ cookie: session }, { bearer: PROJECT_TOKEN }]) {
    const blocked = await w.as(who)('PUT', path(w.id), profile);
    assert.deepEqual(blocked, {
      status: 404,
      body: { error: `onbekende route PUT ${path(w.id)}` },
    });
  }
  assert.equal((await w.as({ bearer: 'onbekend' })('PUT', path(w.id), profile)).status, 401);
  assert.deepEqual(w.snapshot(), untouched);
});

test('changing an unlinked address invalidates the profile and a racing old import', async () => {
  const w = await world();
  assert.equal((await w.importeer(t0, 'de')).body.bijgewerkt, true);
  const patch = (email: string) => w.owner('PATCH', `/v1/personen/${w.id}`, { email });
  await patch('ONTVANGER@example.org');
  assert.equal(profieltaal(w.snapshot()), 'de', 'same invitation address');
  const delayed = parked(
    w.app,
    'PUT',
    path(w.id),
    { authorization: `Bearer ${TOKEN}` },
    {
      subject: ontvanger.sub,
      email: ontvanger.email,
      locale: 'en',
      gezien_op: t1,
    },
  );
  w.at('2026-12-03T09:01:00Z');
  await patch('nieuw@example.org');
  assert.equal(profieltaal(w.snapshot()), 'nl');
  assert.equal((await w.importeer(t0, 'de')).status, 409);
  w.at('2026-12-03T09:02:00Z');
  await patch(ontvanger.email);
  assert.deepEqual(await delayed.finish(), { status: 200, body: { bijgewerkt: false } });
  assert.equal(w.snapshot().profieltaal_subject, null);
  w.at('2026-12-03T09:03:00Z');
  assert.equal((await w.importeer(w.now().toISOString(), 'it')).body.bijgewerkt, true);
  assert.equal(profieltaal(w.snapshot()), 'it');
});

test('first login only keeps the imported language when its subject matches', async () => {
  const w = await world({ userInfo: () => Response.json({}, { status: 503 }) });
  assert.equal((await w.importeer(t0, 'de')).body.bijgewerkt, true);
  const id2 = await w.person('tweede@example.org');
  assert.equal(
    (
      await w.owner('PUT', path(id2), {
        subject: 'eerder',
        email: 'tweede@example.org',
        locale: 'it',
        gezien_op: t0,
      })
    ).status,
    200,
  );
  assert.equal((await w.login(ontvanger)).res.status, 303);
  assert.equal(profieltaal(w.snapshot()), 'de');
  assert.equal(
    (
      await w.login({
        sub: 'later',
        email: 'tweede@example.org',
        email_verified: true,
      })
    ).res.status,
    303,
  );
  const second = get(w.db, 'SELECT * FROM personen WHERE id = ?', id2);
  assert.equal(profieltaal(second), 'nl');
  assert.equal(second?.profieltaal_subject, null);
});

test('web, old signed links and mail retries read the current recipient profile', async () => {
  const w = await world();
  assert.equal((await w.importeer(t0, 'de')).body.bijgewerkt, true);
  const atStart = w.now();
  const link = (doel: Doel, date = atStart, id = w.id) => signLink(LINK_SECRET, doel, id, date);
  const read = (url: string, headers: HeadersInit = {}) => w.app.request(url, { headers });
  const hasLang = async (response: Response, taal: string, status = 200) => {
    assert.equal(response.status, status);
    assert.ok((await response.text()).includes(`<html lang="${taal}">`));
  };
  const pauze = `/m/pauzeren?t=${link('pauzeren')}`;
  const afmeld = `/m/afmelden?t=${link('afmelden')}`;
  await hasLang(await read(pauze), 'de');
  await hasLang(await read(afmeld), 'de');

  const otherId = await w.person('ander@example.org');
  const { session: other } = await w.login({
    sub: 'andere',
    email: 'ander@example.org',
    email_verified: true,
    locale: 'en',
  });
  assert.ok(other);
  await hasLang(await read('/instellingen', { cookie: other }), 'en');

  const mem = memoryTransport();
  const attempts: { to: string; text: string }[] = [];
  const mailer = createMailer({
    db: w.db,
    publicUrl: PUBLIC_URL,
    linkSecret: LINK_SECRET,
    timeZone: 'Europe/Amsterdam',
    transport: {
      async send(mail) {
        attempts.push({ to: mail.to.email, text: mail.text });
        return mem.transport.send(mail);
      },
    },
  });
  const assigned = await w.owner('POST', '/v1/taken', {
    project: 'a',
    titel: 'Proeftaak',
    toegewezen_aan: w.id,
  });
  assert.equal(assigned.status, 201);
  assert.equal(
    (
      await w.owner('POST', '/v1/taken', {
        project: 'a',
        titel: 'Proeftaak in dezelfde ronde',
        toegewezen_aan: otherId,
      })
    ).status,
    201,
  );
  const onderwerp = () =>
    get(w.db, "SELECT onderwerp FROM mails WHERE persoon_id = ? AND soort = 'toegewezen'", w.id)
      ?.onderwerp;
  w.at('2026-12-03T09:10:00Z');
  mem.state.fail = true;
  await mailer.tick(w.now());
  assert.deepEqual(attempts.map((a) => a.to).sort(), ['ander@example.org', ontvanger.email]);
  assert.match(attempts.find((a) => a.to === ontvanger.email)!.text, /^Hallo /);
  assert.match(attempts.find((a) => a.to === 'ander@example.org')!.text, /^Hi /);
  assert.equal(onderwerp(), 'Neue Aufgabe: Proeftaak');
  assert.equal(w.snapshot().subject, null);

  assert.equal((await w.importeer(w.now().toISOString(), 'it')).body.bijgewerkt, true);
  await hasLang(await read(afmeld, { cookie: other }), 'it');
  await hasLang(await read(pauze, { cookie: other }), 'it');
  assert.equal(w.snapshot().afgemeld_op, null);
  assert.equal(w.snapshot().snooze_tot, null);
  assert.equal(w.snapshot().subject, null);

  for (const token of [
    link('pauzeren'),
    link('afmelden', new Date(+atStart - (LINK_DAYS + 1) * 86_400_000)),
    link('afmelden', atStart, 9999),
    `${link('afmelden')}x`,
  ]) {
    await hasLang(await read(`/m/afmelden?t=${token}`, { cookie: other }), 'nl', 404);
  }
  mem.state.fail = false;
  w.at('2026-12-03T09:12:00Z');
  await mailer.tick(w.now());
  assert.equal(attempts.length, 4);
  const it = mem.sent.find((mail) => mail.to.email === ontvanger.email)!;
  const en = mem.sent.find((mail) => mail.to.email === 'ander@example.org')!;
  assert.match(it.text, /^Ciao /);
  assert.match(it.html, /<html lang="it">/);
  assert.match(en.html, /<html lang="en">/);
  assert.equal(onderwerp(), it.subject);
  assert.equal(it.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  await hasLang(
    await w.app.request(afmeld, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    }),
    'it',
  );
  assert.equal(w.snapshot().afgemeld_op, w.now().toISOString());
  await hasLang(await read(afmeld), 'it');
});

const talen = [
  {
    claim: 'nl',
    lang: 'nl',
    cta: 'Open in Camp',
    actie: 'Klaar melden',
    fout: /tekst:.*leeg/,
    onbekend: 'Niet gevonden',
    enkel: 'Nieuwe taak:',
    meer: '2 nieuwe taken voor je',
    nieuws: 'Sinds de vorige mail',
    herinnering: 'Herinnering:',
    wijziging: 'deadline nu',
    reactie: 'reageerde op',
    heropend: 'heropende',
    week: 'Een week',
    pauze: 'Gepauzeerd',
    afmeld: 'Je bent afgemeld',
    alAf: 'Je bent al afgemeld',
    instellingen: 'Mailinstellingen',
    maand: 'december',
  },
  {
    claim: 'en-GB',
    lang: 'en',
    cta: 'Open in Camp',
    actie: 'Mark as done',
    fout: /Edit your text and try again/,
    onbekend: 'Not found',
    enkel: 'New task:',
    meer: '2 new tasks for you',
    nieuws: 'Since the last email',
    herinnering: 'Reminder:',
    wijziging: 'now due',
    reactie: 'commented on',
    heropend: 'reopened',
    week: 'One week',
    pauze: 'Paused',
    afmeld: 'You are unsubscribed',
    alAf: 'You are already unsubscribed',
    instellingen: 'Email settings',
    maand: 'December',
  },
  {
    claim: 'de-CH',
    lang: 'de',
    cta: 'In Camp öffnen',
    actie: 'Als erledigt melden',
    fout: /Passe den Text an/,
    onbekend: 'Nicht gefunden',
    enkel: 'Neue Aufgabe:',
    meer: '2 neue Aufgaben für dich',
    nieuws: 'Seit der letzten E-Mail',
    herinnering: 'Erinnerung:',
    wijziging: 'neue Frist',
    reactie: 'kommentiert',
    heropend: 'wieder geöffnet',
    week: 'Eine Woche',
    pauze: 'Pausiert',
    afmeld: 'Du bist abgemeldet',
    alAf: 'Du bist bereits abgemeldet',
    instellingen: 'E-Mail-Einstellungen',
    maand: 'Dezember',
  },
  {
    claim: 'it',
    lang: 'it',
    cta: 'Apri in Camp',
    actie: 'Segna come svolta',
    fout: /Modifica il testo/,
    onbekend: 'Pagina non trovata',
    enkel: 'Nuova attività:',
    meer: '2 nuove attività per te',
    nieuws: 'Dall’ultima email',
    herinnering: 'Promemoria:',
    wijziging: 'nuova scadenza',
    reactie: 'ha commentato',
    heropend: 'ha riaperto',
    week: 'Una settimana',
    pauze: 'In pausa',
    afmeld: 'Hai disattivato le email',
    alAf: 'Hai già disattivato le email',
    instellingen: 'Impostazioni email',
    maand: 'dicembre',
  },
] as const;

for (const k of talen) {
  test(`Camp in ${k.claim}: bestaande deelnemer, taak, mail en anonieme maillinks`, async () => {
    const w = await world();
    const aanmaken = (titel: string, deadline?: string) =>
      w.owner('POST', '/v1/taken', { project: 'a', titel, toegewezen_aan: w.id, deadline });
    // The participant already has a Camp account and task when the Dreamkit ID profile is read.
    const taak = await aanmaken('Bron <titel>', '2026-12-05');
    assert.equal(taak.status, 201);
    const { session } = await w.login({ ...ontvanger, locale: k.claim });
    assert.ok(session);
    const web = `/t/${taak.body.id}`;
    const api = `/v1/taken/${taak.body.id}`;
    const read = async (
      path: string,
      status = 200,
      cookie?: string,
      form?: Record<string, string>,
    ) => {
      const response = await w.app.request(path, {
        method: form ? 'POST' : 'GET',
        headers: {
          accept: 'text/html',
          ...(cookie && { cookie, origin: PUBLIC_URL }),
          ...(form && { 'content-type': 'application/x-www-form-urlencoded' }),
        },
        body: form && new URLSearchParams(form),
      });
      assert.equal(response.status, status, path);
      const html = await response.text();
      assert.ok(html.includes(`<html lang="${k.lang}">`), path);
      return html;
    };
    const instellingen = await read('/instellingen', 200, session);
    const [waarde, link, uitleg] = (
      {
        nl: [
          'Je profieltaal is Nederlands.',
          'Profieltaal wijzigen',
          'af bij Camp en meld je opnieuw aan',
        ],
        en: [
          'Your profile language is English.',
          'Change profile language',
          'sign out of Camp and sign in again',
        ],
        de: [
          'Deine Profilsprache ist Deutsch.',
          'Profilsprache ändern',
          'bei Camp ab und wieder an',
        ],
        it: [
          'La lingua del tuo profilo è l’italiano.',
          'Modifica la lingua del profilo',
          'esci da Camp e accedi di nuovo',
        ],
      } as const
    )[k.lang];
    assert.ok(instellingen.includes(waarde));
    const profielLink = instellingen.match(
      /<a href="https:\/\/portal\.dreamkit\.eu\/settings#profile-language"\s*>([^<]+)<\/a\s*>/,
    );
    assert.equal(profielLink?.[1], link);
    assert.ok(instellingen.includes(uitleg));
    const taakHtml = await read(web, 200, session);
    assert.ok(taakHtml.includes(k.actie));
    assert.ok(taakHtml.includes('Bron &lt;titel&gt;'));
    assert.ok(taakHtml.includes('datetime="2026-12-05"'));
    assert.ok(taakHtml.includes(k.maand));
    const ongeldigeReactie = await read(web + '/reacties', 422, session, { tekst: '  ' });
    assert.match(ongeldigeReactie, k.fout);
    assert.match(ongeldigeReactie, /aria-invalid="true"/);
    const apiFout = await w.as({ cookie: session })('POST', api + '/reacties', { tekst: '  ' });
    assert.equal(apiFout.status, 422);
    assert.match(apiFout.body.error, /^tekst:/);
    assert.ok((await read('/bestaat-niet', 404, session)).includes(k.onbekend));

    const mem = memoryTransport();
    const mailer = createMailer({
      db: w.db,
      publicUrl: PUBLIC_URL,
      linkSecret: LINK_SECRET,
      timeZone: 'Europe/Amsterdam',
      transport: mem.transport,
    });
    const tick = async (time: string) => {
      w.at(time);
      await mailer.tick(w.now());
    };
    const laatsteMail = () => {
      const mail = mem.sent.at(-1)!;
      assert.equal(mail.to.email, ontvanger.email);
      assert.ok(mail.html.includes(`<html lang="${k.lang}">`));
      assert.ok(mail.text.includes(k.instellingen));
      assert.ok(mail.html.includes(k.instellingen));
      assert.equal(mail.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
      return mail;
    };
    await tick('2026-12-03T09:10:00Z');
    const eerste = laatsteMail();
    assert.equal(eerste.subject, `${k.enkel} Bron <titel>`);
    assert.ok(eerste.text.includes(k.maand));
    assert.ok(eerste.html.includes('Bron &lt;titel&gt;'));
    await aanmaken('Tweede taak');
    await aanmaken('Derde taak');
    await tick('2026-12-03T09:20:00Z');
    assert.equal(laatsteMail().subject, k.meer);

    assert.equal(
      (await w.owner('POST', api + '/reacties', { tekst: 'Bron <reactie>' })).status,
      201,
    );
    await tick('2026-12-03T10:00:00Z');
    const reactie = laatsteMail();
    assert.ok(reactie.subject.includes(k.reactie));
    assert.ok(reactie.text.includes('Bron <reactie>'));
    assert.ok(reactie.html.includes('Bron &lt;reactie&gt;'));
    assert.equal((await w.owner('POST', api + '/afronden', {})).status, 200);
    assert.equal(
      (await w.owner('POST', api + '/heropenen', { tekst: 'Bron heropening' })).status,
      200,
    );
    await tick('2026-12-03T10:10:00Z');
    assert.ok(laatsteMail().subject.includes(k.heropend));
    assert.equal((await w.owner('PATCH', api, { deadline: '2026-12-04' })).status, 200);
    await tick('2026-12-04T07:00:00Z');
    const dagmail = laatsteMail();
    assert.ok(dagmail.subject.startsWith(k.herinnering));
    assert.ok(dagmail.text.includes(k.nieuws) && dagmail.text.includes(k.wijziging));
    assert.ok(dagmail.html.includes(k.nieuws) && dagmail.html.includes(k.wijziging));
    assert.ok(dagmail.text.includes(k.maand));
    assert.ok(dagmail.text.includes(`\n${k.cta}: ${PUBLIC_URL}/t/`));
    assert.ok(dagmail.html.includes(`>${k.cta}</a>`));
    assert.ok(dagmail.html.includes('<strong>Bron &lt;titel&gt;</strong>'));

    const afmeld = new URL(eerste.headers['List-Unsubscribe']!.slice(1, -1));
    const afmeldPad = afmeld.pathname + afmeld.search;
    const pauze = '/m/pauzeren?t=' + signLink(LINK_SECRET, 'pauzeren', w.id, w.now());
    assert.ok((await read(pauze)).includes(k.week));
    assert.ok((await read(pauze, 200, undefined, { dagen: '14' })).includes(k.pauze));
    assert.ok((await read(afmeldPad)).includes('<form'));
    const bevestiging = await read(afmeldPad, 200, undefined, { 'List-Unsubscribe': 'One-Click' });
    assert.ok(bevestiging.includes(k.afmeld));
    assert.ok(bevestiging.includes('href="/mailinstellingen"'));
    assert.ok((await read(afmeldPad)).includes(k.alAf));
  });
}

test('Camp and a valid old mail link fall back to Dutch for und, empty and unsupported claims', async () => {
  const w = await world();
  const link = '/m/afmelden?t=' + signLink(LINK_SECRET, 'afmelden', w.id, w.now());
  for (const locale of ['de', 'und', '', 'es']) {
    w.at(new Date(+w.now() + 60_000).toISOString());
    const { session } = await w.login({ ...ontvanger, locale });
    assert.ok(session);
    const de = locale === 'de';
    const htmlLang = de ? '<html lang="de">' : '<html lang="nl">';
    const instellingen = await w.app.request('/instellingen', { headers: { cookie: session } });
    assert.match(await instellingen.text(), new RegExp(htmlLang));
    const afmelden = await w.app.request(link);
    const html = await afmelden.text();
    assert.ok(html.includes(htmlLang));
    assert.ok(html.includes(de ? 'Keine E-Mails mehr von Camp?' : 'Geen mail meer van Camp?'));
  }
  assert.equal(w.snapshot().afgemeld_op, null);
});
