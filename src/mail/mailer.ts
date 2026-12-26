// The mailer (architectuur § Mail): every minute it looks at the database and does what is due.
// Nothing in the write paths sends mail; a task, its log and what earlier mails told say
// everything (bericht.ts).
//
//   1. On working days from the mail hour: at most one message per person with all that lies
//      with them, when there is a reason to send it (SAM-143). The same pass keeps the reminder
//      series and escalates the ones that ran out.
//   2. Any time: a task newly asked with a deadline up to the next working day goes at once,
//      after five quiet minutes, at most three mails per person per day. More than that waits
//      for the message, like everything else.
//   3. The outbox sends and retries. Before a message goes for the first time, a language model
//      may word its opening (opening.ts); without it the fixed sentence stands there.
//
// Nobody who unsubscribed gets anything. During a pause, and with `digest` off, someone only
// hears of tasks newly assigned to them. Each mail sent is an event (mail.verstuurd), on the
// person, not on a task, so it does not show in a task's log.

import { kopijVoor } from '../taal/kopij.ts';
import { all, get, run, tx, type Db, type Row } from '../opslag/db.ts';
import { profieltaal } from '../taal/profieltaal.ts';
import type { Taal } from '../taal/profieltaal.ts';
import { zichtVan, zonderVerborgen } from '../domein/verwijzingen.ts';
import { escalate, seriesEscalated } from './escalations.ts';
import { logEvent, type Ctx } from '../domein/events.ts';
import { signLink } from './maillinks.ts';
import {
  openingBron,
  soortFout,
  vingerafdruk,
  vraagOpening,
  type Bron,
  type Schrijver,
} from './opening.ts';
import {
  aandacht,
  aandachtTussen,
  beantwoord,
  ligtBij,
  nieuwGevraagd,
  overigNieuws,
  type Stap,
} from './bericht.ts';
import {
  berichtMail,
  dringendMail,
  type Footer,
  type MailTask,
  type Rendered,
} from './mailtext.ts';
import { eventById, ownerId, type Gebeurtenis } from '../meldingen/meldingen.ts';
import { wantsNews } from '../domein/people.ts';
import { addWorkdays, DAYS_BEFORE, due, isWorkday, monday, type Step } from './rhythm.ts';
import { MailNotAccepted, oneLine, TEM_TIMEOUT_MS, type Transport } from './transport.ts';

export type MailerOptions = {
  db: Db;
  transport: Transport;
  publicUrl: string;
  timeZone: string;
  /** Signs the pause and unsubscribe links (MAIL_LINK_SECRET). */
  linkSecret: string;
  /** From this local hour on a working day, the message goes (SAMEN_MAIL_UUR). */
  mailHour?: number;
  /** Quiet period before a mail about an urgent task, in minutes. */
  quietMinutes?: number;
  /** Words the opening of a message; without it that is the fixed sentence. */
  schrijver?: Schrijver | undefined;
  /** How long all the openings of one round may hold up the mail. */
  openingMs?: number;
};

export const ACTOR = 'samen';
/** Minutes to wait after the 1st, 2nd, ... failed try; after the last, every hour. */
export const RETRY_MINUTES = [1, 5, 15, 30, 60];
/** A mail about an urgent task that has not gone out this long after it was queued is given up. */
export const GIVE_UP_HOURS = 24;
const DIRECT_PER_DAY = 3;
const CLAIM_MS = 5 * 60_000;
const RECHECK_MS = 5 * 60_000;
const LOOKUP_CLOCK_MARGIN_MS = 30_000;
const OPENING_MS = 30_000;
const UNKNOWN_DELIVERY = 'Verzending niet bevestigd';
const isPaused = (person: Row, today: string) =>
  typeof person.snooze_tot === 'string' && person.snooze_tot >= today;

const retryDelay = (tries: number): number =>
  (RETRY_MINUTES[tries - 1] ?? RETRY_MINUTES.at(-1)!) * 60_000;

/** Someone who only hears of tasks newly assigned to them: a pause, or reminders turned off. */
const isQuiet = (person: Row, today: string) => person.digest !== 1 || isPaused(person, today);

function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    out.set(k, [...(out.get(k) ?? []), item]);
  }
  return out;
}

export function localDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
}

function localHour(now: Date, timeZone: string): number {
  const h = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  return Number(h);
}

export function createMailer(opts: MailerOptions) {
  const { db, transport, publicUrl, timeZone, linkSecret } = opts;
  const mailHour = opts.mailHour ?? 8;
  const quietMs = (opts.quietMinutes ?? 5) * 60_000;
  let running = false;

  const ctxAt = (now: Date): Ctx => ({ db, now: now.toISOString(), actor: ACTOR });
  /** A row of `ligtBij` as this person may read it, like every other text (SAM-124). */
  const mailTasks = (
    rows: Row[],
    persoon: number,
    taal: Taal,
    vermeld: ReadonlyMap<string | null, string> = new Map(),
  ): MailTask[] => {
    const { tekst } = kopijVoor(taal);
    const zicht = zichtVan(db, publicUrl, persoon);
    const onbekend = tekst('referenceUnavailable');
    return rows.map((r) => ({
      titel: String(r.titel),
      vraag: r.vraag === null ? null : zonderVerborgen(String(r.vraag), zicht, onbekend),
      terug:
        persoon === r.toegewezen_aan
          ? null
          : tekst(
              r.status === 'klaar_gemeld'
                ? 'reportedBy'
                : r.uitstel
                  ? 'extensionAskedBy'
                  : 'answerFrom',
              String(r.toegewezene),
            ),
      vermeldDoor: vermeld.get(String(r.id)) ?? null,
      project: String(r.project),
      deadline: r.deadline as string | null,
      url: `${publicUrl}/t/${r.id}`,
    }));
  };

  /** Queue one mail with its tasks and events; its subject is written when it goes. */
  const queue = (
    ctx: Ctx,
    persoon: number,
    soort: 'herinnering' | 'direct',
    dag: string,
    tasks: { row: Row; stap: Stap }[],
    status: 'wachtrij' | 'overgeslagen' = 'wachtrij',
    events: number[] = [],
  ): void => {
    const { lastInsertRowid } = run(
      db,
      `INSERT INTO mails (persoon_id, soort, dag, onderwerp, status, aangemaakt)
       VALUES (?, ?, ?, ?, ?, ?)`,
      persoon,
      soort,
      dag,
      '',
      status,
      ctx.now,
    );
    const id = Number(lastInsertRowid);
    for (const t of tasks)
      run(
        db,
        'INSERT INTO mail_taken (mail_id, taak_id, stap, deadline) VALUES (?, ?, ?, ?)',
        id,
        String(t.row.id),
        t.stap,
        t.row.deadline as string | null,
      );
    for (const g of events)
      run(db, 'INSERT INTO mail_gebeurtenissen (mail_id, gebeurtenis_id) VALUES (?, ?)', id, g);
    if (status === 'overgeslagen')
      logEvent(
        ctx,
        'mail.overgeslagen',
        { persoon_id: persoon },
        {
          mail: id,
          soort,
          reden: 'digest uit',
          taken: tasks.map((t) => String(t.row.id)),
        },
      );
  };

  const newestEvent = () =>
    Number(get(db, 'SELECT coalesce(max(id), 0) AS id FROM gebeurtenissen')!.id);

  const mailEvents = (id: number) =>
    all(
      db,
      'SELECT gebeurtenis_id FROM mail_gebeurtenissen WHERE mail_id = ? ORDER BY gebeurtenis_id',
      id,
    )
      .map((r) => eventById(db, Number(r.gebeurtenis_id)))
      .filter((e): e is Gebeurtenis => e !== undefined);

  const skip = (id: number, why: string) =>
    run(
      db,
      `UPDATE mails SET status = 'overgeslagen', fout = ?
       WHERE id = ? AND status = 'wachtrij' AND verzendclaim_tot IS NULL`,
      why,
      id,
    );

  /** The next message tells these events again; it checks once more who may see them. */
  const deferEvents = (id: number) =>
    run(db, 'UPDATE mail_gebeurtenissen SET uitgesteld = 1 WHERE mail_id = ?', id);

  // ----------------------------------------------------------------- 1. het bericht

  /**
   * The mentions and shared pages since this person's previous turn, with those a mail held back.
   * Moves their cursor. During a pause nothing moves: they wait.
   */
  const takeEvents = (person: Row, today: string, tot: number): Gebeurtenis[] => {
    const id = Number(person.id);
    const wants = wantsNews(person);
    if (isPaused(person, today) && wants) return [];
    // Without news also clears what was held back.
    const deferred = all(
      db,
      `UPDATE mail_gebeurtenissen SET uitgesteld = 0
       WHERE uitgesteld = 1 AND mail_id IN (SELECT id FROM mails WHERE persoon_id = ?)
       RETURNING gebeurtenis_id`,
      id,
    ).map((r) => Number(r.gebeurtenis_id));
    run(db, 'UPDATE personen SET nieuws_tot = ? WHERE id = ?', tot, id);
    if (!wants) return [];
    const held = [...new Set(deferred)]
      .sort((a, b) => a - b)
      .map((e) => eventById(db, e))
      .filter((e): e is Gebeurtenis => e !== undefined);
    return [...held, ...aandachtTussen(db, id, Number(person.nieuws_tot), tot)];
  };

  /** The step of the reminder series that falls today for the assignee; escalates one that ran out. */
  const stepToday = (ctx: Ctx, task: Row, today: string): Step | null => {
    if (task.persoon !== task.toegewezen_aan || task.herinneren !== 'standaard') return null;
    if (task.status !== 'open' || task.deadline === null || task.reeks_sinds === null) return null;
    const since = String(task.reeks_sinds);
    const persoon = Number(task.persoon);
    const sent = all(
      db,
      `SELECT mt.stap, m.dag FROM mail_taken mt JOIN mails m ON m.id = mt.mail_id
       WHERE mt.taak_id = ? AND m.persoon_id = ? AND m.aangemaakt >= ?
         AND NOT (m.status = 'overgeslagen' AND m.fout IS 'gepauzeerd')`,
      String(task.id),
      persoon,
      since,
    ).map((s) => ({ stap: String(s.stap), dag: String(s.dag) }));
    const step = due(
      {
        deadline: String(task.deadline),
        start: localDay(new Date(since), timeZone),
        sent,
        escalated: seriesEscalated(db, String(task.id), since),
      },
      today,
    );
    if (step !== 'escalatie') return step;
    escalate(
      ctx,
      'reeks_op',
      { persoon_id: persoon, project_id: Number(task.project_id) },
      { taken: [String(task.id)] },
    );
    return null;
  };

  const queueMessages = (now: Date) => {
    const today = localDay(now, timeZone);
    if (!isWorkday(today) || localHour(now, timeZone) < mailHour) return;
    const people = all(
      db,
      `SELECT * FROM personen
       WHERE afgemeld_op IS NULL AND (nieuws_dag IS NULL OR nieuws_dag < ?) ORDER BY id`,
      today,
    );
    if (!people.length) return;
    const tasks = groupBy(ligtBij(db), (r) => Number(r.persoon));
    const owner = ownerId(db);
    const tot = newestEvent();
    const ctx = ctxAt(now);
    for (const person of people)
      tx(db, () => {
        const id = Number(person.id);
        // One turn a day, whichever worker takes it. What is asked later today waits.
        const { changes } = run(
          db,
          'UPDATE personen SET nieuws_dag = ? WHERE id = ? AND (nieuws_dag IS NULL OR nieuws_dag < ?)',
          today,
          id,
          today,
        );
        if (!changes) return;
        const made = new Date(String(person.aangemaakt));
        if (localDay(made, timeZone) === today && localHour(made, timeZone) >= mailHour) return;

        const paused = isPaused(person, today);
        const quiet = isQuiet(person, today);
        const onlyDeadlines = person.mailniveau === 'eigen-taken';
        const near = addWorkdays(today, DAYS_BEFORE);
        const firstOfWeek = person.nieuws_dag === null || String(person.nieuws_dag) < monday(today);
        const stapVan = (task: Row): Stap => {
          const asked = nieuwGevraagd(task, owner);
          const step = paused ? null : stepToday(ctx, task, today);
          // Who only hears of new tasks, hears of this one; the step would hold it back.
          if (step && !(quiet && asked === 'toegewezen')) return step;
          const reminded = task.herinneren === 'standaard';
          const isNear = reminded && task.deadline !== null && String(task.deadline) <= near;
          if (asked && (!onlyDeadlines || isNear)) return asked;
          return firstOfWeek && reminded && !onlyDeadlines ? 'week' : 'ligt';
        };
        let items = (tasks.get(id) ?? []).map((row) => ({ row, stap: stapVan(row) }));
        if (quiet) items = items.filter(({ stap }) => !['terug', 'week', 'ligt'].includes(stap));
        const events = takeEvents(person, today, tot);
        const asks = aandacht(db, id, events, publicUrl, profieltaal(person)).length > 0;
        if (!asks && !items.some(({ stap }) => stap !== 'ligt')) return;
        // With reminders off the series still counts its steps, so it runs out and escalates.
        const goes = person.digest === 1 || items.some(({ stap }) => stap === 'toegewezen');
        queue(
          ctx,
          id,
          'herinnering',
          today,
          items,
          goes ? 'wachtrij' : 'overgeslagen',
          events.map((e) => e.id),
        );
      });
  };

  // ------------------------------------------------------------------- 2. met haast

  /** Whether this person has had all the hasty mails of that day. */
  const isFull = (persoon: number, dag: string) =>
    Number(
      get(
        db,
        `SELECT count(*) AS n FROM mails
         WHERE persoon_id = ? AND dag = ? AND soort = 'direct' AND status <> 'overgeslagen'`,
        persoon,
        dag,
      )!.n,
    ) >= DIRECT_PER_DAY;

  const queueUrgent = (now: Date) => {
    const today = localDay(now, timeZone);
    const owner = ownerId(db);
    const rows = ligtBij(db, { tot: addWorkdays(today, 1) }).flatMap((row) => {
      const stap = row.mailniveau === 'alles' ? nieuwGevraagd(row, owner) : null;
      if (!stap) return [];
      // Asked, or become visible, in the last day: what is older is for the message.
      const asked = new Date([String(row.sinds), String(row.reeks_sinds ?? '')].sort().at(-1)!);
      if (now.getTime() - asked.getTime() > GIVE_UP_HOURS * 3_600_000) return [];
      // What waited for the end of a pause waits for the message too.
      const waited = String(row.snooze_tot ?? '') >= localDay(asked, timeZone);
      if (stap !== 'toegewezen' && (row.digest !== 1 || waited)) return [];
      // Too much for the day it was asked waits for the message; midnight does not free it.
      if (isFull(Number(row.persoon), localDay(asked, timeZone))) return [];
      return [{ row, stap, asked: asked.getTime() }];
    });
    for (const [persoon, tasks] of groupBy(rows, ({ row }) => Number(row.persoon))) {
      const newest = Math.max(...tasks.map(({ asked }) => asked));
      if (now.getTime() - newest < quietMs) continue;
      tx(db, () => {
        if (!isFull(persoon, today)) queue(ctxAt(now), persoon, 'direct', today, tasks);
      });
    }
  };

  // ------------------------------------------------------------------ 3. versturen

  /**
   * The mail as it goes now: current titles, fresh links, and only what still lies with this
   * person. Null when no reason to send it is left.
   */
  const render = (
    mail: Row,
    to: Row,
    now: Date,
  ): { content: Rendered; footer: Footer; bron?: Bron | undefined } | null => {
    const id = Number(mail.id);
    const persoon = Number(to.id);
    const taal = profieltaal(to);
    const footer = links(persoon, now);
    const quiet = isQuiet(to, localDay(now, timeZone));
    const rows = ligtBij(db, { mail: id }).filter((r) => !quiet || r.stap === 'toegewezen');
    if (mail.soort === 'direct') {
      // A message may have told it while this one was waiting for another try.
      const open = rows.filter(
        (r) =>
          !get(
            db,
            `SELECT 1 FROM mail_taken mt JOIN mails m ON m.id = mt.mail_id
             WHERE mt.taak_id = ? AND m.persoon_id = ? AND m.id > ? AND m.status = 'verstuurd'`,
            String(r.id),
            persoon,
            id,
          ),
      );
      if (!open.length) return null;
      const today = localDay(now, timeZone);
      const content = dringendMail(
        String(to.naam),
        mailTasks(open, persoon, taal),
        today,
        footer,
        taal,
      );
      return { content, footer };
    }
    const taken = new Set(rows.map((r) => String(r.id)));
    const asks =
      wantsNews(to) && !quiet ? aandacht(db, persoon, mailEvents(id), publicUrl, taal) : [];
    const reason = rows.some(
      ({ stap, herinneren }) =>
        stap === 'toegewezen' ||
        stap === 'terug' ||
        (stap !== 'ligt' && herinneren === 'standaard'),
    );
    if (!reason && !asks.length) return null;
    // A mention under a task in the list stands with that task, not on a line of its own.
    const vermeld = new Map(asks.map((a) => [a.taak, a.door]));
    const los = asks.filter((a) => a.taak === null || !taken.has(a.taak));
    const paginas = new Set(los.flatMap((a) => (a.pagina === null ? [] : [a.pagina])));
    for (const a of los) if (a.taak !== null) taken.add(a.taak);
    const today = String(mail.dag);
    const bron =
      opts.schrijver &&
      openingBron(db, { taken: rows, anders: los.map((a) => a.project), today }, publicUrl, taal);
    // Written for other points than there are now: they changed since, or are no longer to be seen.
    const past = bron && mail.opening && mail.opening_bron === vingerafdruk(bron);
    const content = berichtMail(
      String(to.naam),
      {
        taken: mailTasks(rows, persoon, taal, vermeld),
        aandacht: los,
        beantwoord: quiet ? { n: 0, namen: [] } : beantwoord(db, persoon, taal),
        nieuws: {
          n: wantsNews(to) && !quiet ? overigNieuws(db, persoon, id, { taken, paginas }) : 0,
          url: `${publicUrl}/meldingen`,
        },
        opening: past ? String(mail.opening) : undefined,
        today,
      },
      footer,
      taal,
    );
    return { content, footer, bron };
  };

  const links = (persoon: number, now: Date): Footer => ({
    pauzeren: `${publicUrl}/m/pauzeren?t=${signLink(linkSecret, 'pauzeren', persoon, now)}`,
    instellingen: `${publicUrl}/mailinstellingen`,
    afmelden: `${publicUrl}/m/afmelden?t=${signLink(linkSecret, 'afmelden', persoon, now)}`,
  });

  const ontvanger = (persoon: number) =>
    get(
      db,
      `SELECT id, naam, email, afgemeld_op, digest, mailniveau, snooze_tot,
              subject, profieltaal, profieltaal_subject FROM personen WHERE id = ?`,
      persoon,
    );

  /**
   * Word the opening of the messages that go for the first time. All at once and before any of
   * them goes, so that nothing changes between weighing a mail and sending it. A mail asks once:
   * its fingerprint is stored before the call. Whatever goes wrong for one mail here, it goes
   * with the fixed sentence and holds up no other.
   */
  const writeOpenings = async (now: Date) => {
    const { schrijver } = opts;
    if (!schrijver) return;
    const mails = all(
      db,
      `SELECT id, persoon_id, soort, dag FROM mails
       WHERE status = 'wachtrij' AND soort = 'herinnering' AND dag = ? AND pogingen = 0
         AND opening_bron IS NULL AND verzendclaim_tot IS NULL`,
      localDay(now, timeZone),
    );
    if (!mails.length) return;
    const signal = AbortSignal.timeout(opts.openingMs ?? OPENING_MS);
    await Promise.all(
      mails.map(async (mail) => {
        const id = Number(mail.id);
        try {
          const to = ontvanger(Number(mail.persoon_id));
          const bron = to && !to.afgemeld_op && render(mail, to, now)?.bron;
          if (!bron) return;
          const { changes } = run(
            db,
            'UPDATE mails SET opening_bron = ? WHERE id = ? AND opening_bron IS NULL',
            vingerafdruk(bron),
            id,
          );
          if (!changes) return;
          const opening = await vraagOpening(schrijver, id, bron, signal);
          if (opening) run(db, 'UPDATE mails SET opening = ? WHERE id = ?', opening, id);
        } catch (error) {
          console.error(`[opening] mail ${id}: ${soortFout(error)}`);
        }
      }),
    );
  };

  const sendQueued = async (now: Date) => {
    const started = Date.now();
    await writeOpenings(now);
    const queued = all(
      db,
      `SELECT id, persoon_id, soort, dag, pogingen, fout, aangemaakt, opening, opening_bron FROM mails
       WHERE status = 'wachtrij' AND verzendclaim_tot IS NULL
         AND (volgende_poging IS NULL OR volgende_poging <= ?)
       ORDER BY id`,
      now.toISOString(),
    );
    const today = localDay(now, timeZone);
    for (const mail of queued) {
      const id = Number(mail.id);
      const to = ontvanger(Number(mail.persoon_id));
      if (!to || to.afgemeld_op) {
        skip(id, 'afgemeld');
        continue;
      }
      // Preferences may have changed since it was queued. A mail that is skipped here has told
      // nothing, so the next message brings what it was about.
      if (mail.soort !== 'herinnering' && to.mailniveau !== 'alles') {
        skip(id, 'naar het bericht');
        continue;
      }
      if (mail.soort === 'herinnering' && isPaused(to, today))
        tx(db, () => {
          run(db, "DELETE FROM mail_taken WHERE mail_id = ? AND stap <> 'toegewezen'", id);
          if (wantsNews(to)) deferEvents(id);
        });
      // A message that did not go out on its day does not go later: today has its own (at
      // most one a day), and the series already counts this one. If it was tried and failed,
      // it failed: the transport error stays and Jaap hears of it.
      if (mail.soort === 'herinnering' && String(mail.dag) < today) {
        if (Number(mail.pogingen) > 0 && render(mail, to, now))
          giveUp(mail, Number(mail.pogingen), String(mail.fout), now);
        else
          tx(db, () => {
            skip(id, 'bericht van een eerdere dag');
            if (wantsNews(to)) deferEvents(id);
          });
        continue;
      }
      const ready = render(mail, to, now);
      if (!ready) {
        skip(
          id,
          to.digest !== 1
            ? 'digest uit'
            : isPaused(to, today)
              ? 'gepauzeerd'
              : 'niets meer te vragen',
        );
        continue;
      }
      const { content, footer } = ready;
      const isDaily = mail.soort === 'herinnering';
      const tries = Number(mail.pogingen) + 1;
      const claim = isDaily
        ? new Date(now.getTime() + (Date.now() - started) + CLAIM_MS).toISOString()
        : null;
      if (
        claim &&
        !run(
          db,
          `UPDATE mails SET verzendclaim_tot = ?, verzendclaim_aan = ?, onderwerp = ?,
             pogingen = pogingen + 1, volgende_poging = NULL, fout = NULL
           WHERE id = ? AND status = 'wachtrij' AND verzendclaim_tot IS NULL AND pogingen = ?`,
          claim,
          String(to.email),
          oneLine(content.subject),
          id,
          Number(mail.pogingen),
        ).changes
      )
        continue;
      let providerId: string;
      try {
        providerId = await transport.send({
          to: { email: String(to.email), name: String(to.naam) },
          subject: content.subject,
          text: content.text,
          html: content.html,
          headers: {
            'List-Unsubscribe': `<${footer.afmelden}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        });
      } catch (err) {
        if (isDaily && !(err instanceof MailNotAccepted)) {
          console.error(`[mail] ${id} poging ${tries}: ${UNKNOWN_DELIVERY}`);
          continue;
        }
        const fout = String(err instanceof Error ? err.message : err).slice(0, 300);
        console.error(`[mail] ${id} poging ${tries}: ${fout}`);
        const next = new Date(now.getTime() + retryDelay(tries));
        const late = isDaily
          ? localDay(next, timeZone) > String(mail.dag)
          : next.getTime() - new Date(String(mail.aangemaakt)).getTime() >
            GIVE_UP_HOURS * 3_600_000;
        if (late) giveUp(mail, tries, fout, now, claim);
        else
          run(
            db,
            `UPDATE mails SET pogingen = ?, fout = ?, volgende_poging = ?,
               verzendclaim_tot = NULL, verzendclaim_aan = NULL
             WHERE id = ? AND status = 'wachtrij' AND verzendclaim_tot IS ?`,
            tries,
            fout,
            next.toISOString(),
            id,
            claim,
          );
        continue;
      }
      // A failure to persist acceptance must keep the claim intact.
      markAccepted(mail, tries, content.subject, providerId, now, claim);
    }
  };

  const markAccepted = (
    mail: Row,
    tries: number,
    subject: string,
    providerId: string,
    accepted: Date,
    claim: string | null,
  ) =>
    tx(db, () => {
      const id = Number(mail.id);
      const { changes } = run(
        db,
        `UPDATE mails SET status = 'verstuurd', bericht_id = ?, verstuurd_op = ?,
           pogingen = ?, onderwerp = ?, fout = NULL, volgende_poging = NULL,
           verzendclaim_tot = NULL, verzendclaim_aan = NULL
         WHERE id = ? AND status = 'wachtrij' AND verzendclaim_tot IS ?`,
        providerId,
        accepted.toISOString(),
        tries,
        subject,
        id,
        claim,
      );
      if (changes)
        logEvent(
          ctxAt(accepted),
          'mail.verstuurd',
          { persoon_id: Number(mail.persoon_id) },
          { mail: id, soort: mail.soort },
        );
    });

  /** No more tries: `mislukt`, logged, and an escalation so it reaches Jaap. */
  const giveUp = (
    mail: Row,
    tries: number,
    fout: string,
    now: Date,
    claim: string | null = null,
    onzeker = false,
  ) =>
    tx(db, () => {
      const { changes } = run(
        db,
        `UPDATE mails SET status = 'mislukt', pogingen = ?, fout = ?,
           volgende_poging = NULL, verzendclaim_tot = NULL, verzendclaim_aan = NULL
         WHERE id = ? AND status = 'wachtrij' AND verzendclaim_tot IS ?`,
        tries,
        fout,
        mail.id as number,
        claim,
      );
      if (!changes) return;
      const ctx = ctxAt(now);
      const persoon_id = Number(mail.persoon_id);
      logEvent(ctx, 'mail.mislukt', { persoon_id }, { mail: Number(mail.id), fout });
      const tasks = all(
        db,
        `SELECT mt.taak_id, t.project_id FROM mail_taken mt JOIN taken t ON t.id = mt.taak_id
         WHERE mt.mail_id = ? ORDER BY mt.taak_id`,
        mail.id as number,
      );
      const projects = new Set(tasks.map((t) => Number(t.project_id)));
      escalate(
        ctx,
        'mail_mislukt',
        { persoon_id, project_id: projects.size === 1 ? [...projects][0]! : null },
        {
          taken: tasks.map((t) => String(t.taak_id)),
          mail: Number(mail.id),
          soort: String(mail.soort),
          fout,
          ...(onzeker && { onzeker }),
        },
      );
    });

  const reconcileClaims = async (now: Date) => {
    const expired = all(
      db,
      `SELECT id, persoon_id, soort, pogingen, onderwerp, verzendclaim_tot, verzendclaim_aan,
              volgende_poging
       FROM mails WHERE status = 'wachtrij' AND verzendclaim_tot <= ?
         AND (volgende_poging IS NULL OR volgende_poging <= ?)`,
      now.toISOString(),
      now.toISOString(),
    );
    for (const mail of expired) {
      const claim = String(mail.verzendclaim_tot);
      const tries = Number(mail.pogingen);
      if (transport.findAccepted && typeof mail.verzendclaim_aan === 'string') {
        let match;
        const startedAt = Date.parse(claim) - CLAIM_MS;
        try {
          match = await transport.findAccepted({
            email: mail.verzendclaim_aan,
            subject: String(mail.onderwerp),
            since: new Date(startedAt - LOOKUP_CLOCK_MARGIN_MS),
            until: new Date(startedAt + TEM_TIMEOUT_MS + LOOKUP_CLOCK_MARGIN_MS),
          });
        } catch {
          console.error(`[mail] ${mail.id} verzendlog niet bruikbaar`);
        }
        if (match?.failed) {
          giveUp(
            mail,
            tries,
            `TEM kon het geaccepteerde bericht niet afleveren (${match.id}).`,
            now,
            claim,
          );
          continue;
        }
        if (match) {
          markAccepted(
            mail,
            tries,
            String(mail.onderwerp),
            match.id,
            new Date(match.createdAt),
            claim,
          );
          continue;
        }
        if (!mail.volgende_poging) {
          run(
            db,
            `UPDATE mails SET volgende_poging = ?
             WHERE id = ? AND status = 'wachtrij' AND verzendclaim_tot = ? AND volgende_poging IS NULL`,
            new Date(now.getTime() + RECHECK_MS).toISOString(),
            Number(mail.id),
            claim,
          );
          continue;
        }
      }
      // An empty result cannot establish that the provider refused the POST.
      giveUp(
        mail,
        tries,
        `${UNKNOWN_DELIVERY}. Controleer het verzendlog van Scaleway TEM.`,
        now,
        claim,
        true,
      );
    }
  };

  return {
    /** One round: queue what is due, then send. Safe to call as often as you like. */
    async tick(now: Date) {
      if (running) return;
      running = true;
      try {
        await reconcileClaims(now);
        queueMessages(now);
        queueUrgent(now);
        await sendQueued(now);
      } finally {
        running = false;
      }
    },
  };
}
