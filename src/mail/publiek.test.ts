import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMailer } from './mailer.ts';
import { memoryTransport, MailNotAccepted } from './transport.ts';
import { twoProjects, PUBLIC_URL, LINK_SECRET } from '../testing.ts';
import { all } from '../opslag/db.ts';

test('SAM-121 rechecks queued direct mail, inbox and daily mail after audience revocation', async () => {
  const t = await twoProjects({ gerichtDelen: true });
  const { deelnemerA, deelnemerB } = t.people;
  await t.owner('PUT', `/v1/projecten/a/leden/${deelnemerB.id}`, { rol: 'deelnemer' });
  const mem = memoryTransport();
  let refuseB = false;
  const mailer = createMailer({
    db: t.db,
    transport: {
      async send(message) {
        if (
          refuseB &&
          message.to.email === deelnemerB.email &&
          message.text.includes('Afgeschermde mailproef')
        )
          throw new MailNotAccepted('synthetisch geweigerd');
        return mem.transport.send(message);
      },
    },
    publicUrl: PUBLIC_URL,
    timeZone: 'Europe/Amsterdam',
    linkSecret: LINK_SECRET,
  });
  t.at('2026-12-03T09:10:00Z');
  await mailer.tick(t.now());
  mem.sent.length = 0;
  t.at('2026-12-03T10:00:00Z');
  const made = await t.asBeheerderA('POST', '/v1/paginas', {
    project: 'a',
    titel: 'Afgeschermde mailproef',
    tekst: 'Synthetische tekst',
    status: 'gepubliceerd',
    publiek: { modus: 'personen', lezers: [deelnemerA.id, deelnemerB.id] },
    bericht_aan: [deelnemerA.id, deelnemerB.id],
    deelactie: crypto.randomUUID(),
  });
  assert.equal(made.status, 201);
  const id = made.body.id;
  const page = `/v1/paginas/${id}`;
  assert.ok(
    (await t.asDeelnemerB('GET', '/v1/mijn-meldingen')).body.items.some(
      (i: { titel: string }) => i.titel === made.body.titel,
    ),
  );
  refuseB = true;
  t.at('2026-12-03T10:06:00Z');
  await mailer.tick(t.now());
  const a = mem.sent.filter(
    (m) => m.to.email === deelnemerA.email && m.text.includes(made.body.titel),
  );
  assert.equal(a.length, 1);
  assert.match(a[0]!.text, /deelde/);
  assert.ok(a[0]!.text.includes(`${PUBLIC_URL}/b/${id}`));
  assert.ok(a[0]!.html.includes(`${PUBLIC_URL}/b/${id}`));
  assert.ok(a[0]!.subject.includes(made.body.titel));
  assert.equal(
    all(
      t.db,
      `SELECT m.id FROM mails m JOIN mail_gebeurtenissen mg ON mg.mail_id=m.id JOIN gebeurtenissen g ON g.id=mg.gebeurtenis_id WHERE m.persoon_id=? AND m.status='wachtrij' AND g.pagina_id=?`,
      deelnemerB.id,
      id,
    ).length,
    1,
  );
  assert.equal(
    (
      await t.asBeheerderA('PATCH', page, {
        gewijzigd: made.body.gewijzigd,
        publiek: { modus: 'personen', lezers: [deelnemerA.id] },
      })
    ).status,
    200,
  );
  assert.ok(
    !(await t.asDeelnemerB('GET', '/v1/mijn-meldingen')).body.items.some(
      (i: { titel: string }) => i.titel === made.body.titel,
    ),
  );
  const controlTask = await t.owner('POST', '/v1/taken', {
    project: 'b',
    titel: 'Zichtbare herinneringsproef',
    toegewezen_aan: deelnemerB.id,
    deadline: '2026-12-07',
  });
  assert.equal(controlTask.status, 201);
  const controlPage = await t.owner('POST', '/v1/paginas', {
    project: 'b',
    titel: 'Zichtbare dagmailproef',
    status: 'gepubliceerd',
  });
  assert.equal(controlPage.status, 201);
  refuseB = false;
  t.at('2026-12-03T10:30:00Z');
  await mailer.tick(t.now());
  t.at('2026-12-04T08:00:00Z');
  await mailer.tick(t.now());
  const dayMail = mem.sent.find(
    (m) => m.to.email === deelnemerB.email && m.text.includes(controlPage.body.titel),
  );
  assert.ok(dayMail, 'zichtbaar nieuws is per dagmail afgeleverd');
  assert.ok(dayMail.html.includes(`/b/${controlPage.body.id}`));
  t.at('2026-12-07T08:00:00Z');
  await mailer.tick(t.now());
  const reminder = mem.sent.find(
    (m) =>
      m.to.email === deelnemerB.email &&
      m.subject.includes('Herinnering') &&
      m.text.includes(controlTask.body.titel),
  );
  assert.ok(reminder, 'zichtbare taak is per herinnering afgeleverd');
  assert.ok(reminder.html.includes(`/t/${controlTask.body.id}`));
  assert.ok(
    !mem.sent
      .filter((m) => m.to.email === deelnemerB.email)
      .some((m) =>
        [m.subject, m.text, m.html].some(
          (text) => text.includes(made.body.titel) || text.includes(`/b/${id}`),
        ),
      ),
  );
  t.db.close();
});
