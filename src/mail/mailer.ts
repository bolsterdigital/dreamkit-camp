import { publiekSql } from '../domein/publiek.ts';
import { AAN_ZET } from '../domein/aan-zet.ts';
import { zichtVan, zonderVerborgen } from '../domein/verwijzingen.ts';
import { kopijVoor } from '../taal/kopij.ts';
// The mailer (architectuur § Mail, § Herinneringsregels): every minute it looks at the
// database and does what is due. Nothing in the write paths sends mail; a task, its assignee
// and two moments on it (toegewezen_op, reeks_sinds; migration 002) say everything.
//
// Assignments and direct notifications wait for five quiet minutes per recipient.
// The working-day pass queues reminders and daily news, and escalates exhausted series.
// The outbox retries transport on the existing schedule. Direct mail that cannot go on
// its day falls back to daily news.

// Nobody who unsubscribed gets anything. Each mail sent is an event (mail.verstuurd), on the
// person, not on a task, so it does not show in a task's log.

import { all, get, run, tx, type Db, type Row } from '../opslag/db.ts';
import { profieltaal } from '../taal/profieltaal.ts';
import { escalate, seriesEscalated } from './escalations.ts';
import { logEvent, type Ctx } from '../domein/events.ts';
import { signLink } from './maillinks.ts';
import {
  assignmentMail,
  directMail,
  reminderLines,
  reminderMail,
  reminderSubject,
  type Footer,
  type MailTask,
  type Rendered,
} from './mailtext.ts';
import {
  DIRECTE_GEBEURTENISSEN,
  directeRegels,
  eventById,
  eventsBetween,
  regels,
  weeg,
  type Gebeurtenis,
} from '../meldingen/meldingen.ts';
import { wantsNews } from '../domein/people.ts';
import { due, isWorkday, type Step } from './rhythm.ts';
import { MailNotAccepted, oneLine, TEM_TIMEOUT_MS, type Transport } from './transport.ts';

export type MailerOptions = {
  db: Db;
  transport: Transport;
  publicUrl: string;
  timeZone: string;
  /** Signs the pause and unsubscribe links (MAIL_LINK_SECRET). */
  linkSecret: string;
  /** From this local hour on a working day, the reminders go (SAMEN_MAIL_UUR). */
  mailHour?: number;
  /** Quiet period for assignment and direct mail, in minutes. */
  quietMinutes?: number;
};

export const ACTOR = 'samen';
/** Minutes to wait after the 1st, 2nd, ... failed try; after the last, every hour. */
export const RETRY_MINUTES = [1, 5, 15, 30, 60];
/** A mail at assignment that has not gone out this long after it was queued is given up. */
export const GIVE_UP_HOURS = 24;
const DIRECT_PER_DAY = 3;
const CLAIM_MS = 5 * 60_000;
const RECHECK_MS = 5 * 60_000;
const LOOKUP_CLOCK_MARGIN_MS = 30_000;
const UNKNOWN_DELIVERY = 'Verzending niet bevestigd';
const isPaused = (person: Row, today: string) =>
  typeof person.snooze_tot === 'string' && person.snooze_tot >= today;

const retryDelay = (tries: number): number =>
  (RETRY_MINUTES[tries - 1] ?? RETRY_MINUTES.at(-1)!) * 60_000;

/** The SQL conditions for "this task is the assignee's to do and visible to them". */
const ACTIVE = `t.vraag_aan_eigenaar = 0 AND t.status = 'open' AND t.toegewezen_aan IS NOT NULL AND p.status = 'actief'
  AND pe.afgemeld_op IS NULL
  AND NOT EXISTS (SELECT 1 FROM paginas b WHERE b.id = t.pagina_id AND (b.status = 'concept' OR NOT ${publiekSql('b', 't.toegewezen_aan')}))
  AND EXISTS (SELECT 1 FROM lidmaatschappen l
              WHERE l.persoon_id = t.toegewezen_aan AND l.project_id = t.project_id)`;

/**
 * Reminders and the escalation leave out what is with the maker now (SAM-141): an answered task,
 * or one with an open request for more time. It starts a new series when it comes back.
 */
const BIJ_TOEGEWEZENE = `(${AAN_ZET}) = 'toegewezene'`;

const FROM = `FROM taken t JOIN projecten p ON p.id = t.project_id
  JOIN personen pe ON pe.id = t.toegewezen_aan`;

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
  const mailTask = (r: Row, vraag: string | null = null): MailTask => ({
    id: String(r.id),
    titel: String(r.titel),
    vraag,
    project: { id: Number(r.project_id), naam: String(r.project) },
    deadline: (r.deadline as string | null) ?? null,
    url: `${publicUrl}/t/${r.id}`,
  });

  /** Queue one mail with its tasks; returns its id. */
  const queue = (
    ctx: Ctx,
    persoon: number,
    soort: 'toegewezen' | 'herinnering' | 'direct',
    dag: string,
    subject: string,
    tasks: { id: string; stap: string; deadline: string | null }[],
    status: 'wachtrij' | 'overgeslagen' = 'wachtrij',
    nieuws: number[] = [],
  ): number => {
    const { lastInsertRowid } = run(
      db,
      `INSERT INTO mails (persoon_id, soort, dag, onderwerp, status, aangemaakt)
       VALUES (?, ?, ?, ?, ?, ?)`,
      persoon,
      soort,
      dag,
      subject,
      status,
      ctx.now,
    );
    const id = Number(lastInsertRowid);
    for (const t of tasks)
      run(
        db,
        'INSERT INTO mail_taken (mail_id, taak_id, stap, deadline) VALUES (?, ?, ?, ?)',
        id,
        t.id,
        t.stap,
        t.deadline,
      );
    for (const g of nieuws)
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
          taken: tasks.map((t) => t.id),
        },
      );
    return id;
  };

  // --------------------------------------------------------------- 1. toewijzing

  const queueAssignments = (now: Date) => {
    const rows = all(
      db,
      `SELECT t.id, t.titel, t.deadline, t.toegewezen_aan AS persoon, t.toegewezen_op,
              t.project_id, p.naam AS project, pe.naam, pe.subject, pe.profieltaal, pe.profieltaal_subject
       ${FROM}
       WHERE ${ACTIVE} AND t.toegewezen_op IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM mail_taken mt JOIN mails m ON m.id = mt.mail_id
           WHERE mt.taak_id = t.id AND mt.stap = 'toegewezen'
             AND m.persoon_id = t.toegewezen_aan AND m.aangemaakt >= t.toegewezen_op)
       ORDER BY t.toegewezen_aan, t.deadline IS NULL, t.deadline, t.toegewezen_op, t.id`,
    );
    const byPerson = groupBy(rows, (r) => Number(r.persoon));
    for (const [persoon, tasks] of byPerson) {
      const newest = tasks
        .map((t) => String(t.toegewezen_op))
        .sort()
        .at(-1)!;
      if (now.getTime() - new Date(newest).getTime() < quietMs) continue;
      const mail = assignmentMail(
        String(tasks[0]!.naam),
        tasks.map((t) => mailTask(t)),
        dummyFooter,
        profieltaal(tasks[0]),
      );
      tx(db, () =>
        queue(
          ctxAt(now),
          persoon,
          'toegewezen',
          localDay(now, timeZone),
          mail.subject,
          tasks.map((t) => ({
            id: String(t.id),
            stap: 'toegewezen',
            deadline: (t.deadline as string | null) ?? null,
          })),
        ),
      );
    }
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

  const deferNews = (id: number) =>
    run(db, 'UPDATE mail_gebeurtenissen SET uitgesteld = 1 WHERE mail_id = ?', id);

  // Release direct mail that can no longer go before deciding today's batches and dagmail.
  // Count both queued and sent batches against the local day. A retry never crosses days.
  const queueDirect = (now: Date) =>
    tx(db, () => {
      const today = localDay(now, timeZone);
      const queued = all(
        db,
        `SELECT m.id AS mail, m.dag, p.* FROM mails m
      JOIN personen p ON p.id = m.persoon_id WHERE m.soort = 'direct' AND m.status = 'wachtrij'`,
      );
      for (const person of queued) {
        const id = Number(person.mail);
        if (!wantsNews(person)) skip(id, 'nieuws uit');
        else if (person.mailniveau !== 'alles' || isPaused(person, today) || person.dag !== today) {
          deferNews(id);
          skip(id, 'naar dagmail');
        }
      }

      const tot = newestEvent();
      const people = all(db, 'SELECT * FROM personen WHERE direct_tot < ?', tot);
      const weighing = new Map<number, ReturnType<typeof weeg>>();
      const ctx = ctxAt(now);
      for (const person of people) {
        const id = Number(person.id);
        const old = Math.max(Number(person.direct_tot), Number(person.nieuws_tot));
        let through = tot;
        if (wantsNews(person) && person.mailniveau === 'alles' && !isPaused(person, today)) {
          const used = Number(
            get(
              db,
              `SELECT count(*) AS n FROM mails
          WHERE persoon_id = ? AND dag = ? AND soort = 'direct' AND status <> 'overgeslagen'`,
              id,
              today,
            )!.n,
          );
          if (used < DIRECT_PER_DAY) {
            const events = eventsBetween(db, old, tot).filter((e) => {
              if (!DIRECTE_GEBEURTENISSEN.has(e.soort)) return false;
              if (!weighing.has(e.id)) weighing.set(e.id, weeg(db, e));
              return weighing
                .get(e.id)
                ?.ontvangers.some((o) => o.persoon === id && o.kanaal === 'direct');
            });
            const newest = events.at(-1);
            if (newest && now.getTime() - Date.parse(newest.tijd) < quietMs) {
              // The daily pass must leave these events available for the next direct pass.
              through = events[0]!.id - 1;
            } else if (newest) {
              const taal = profieltaal(person);
              const lines = directeRegels(db, id, events, publicUrl, taal);
              if (lines.length)
                queue(
                  ctx,
                  id,
                  'direct',
                  today,
                  directMail(String(person.naam), lines, dummyFooter, taal).subject,
                  [],
                  'wachtrij',
                  events.map((e) => e.id),
                );
            }
          }
        }
        run(db, 'UPDATE personen SET direct_tot = ? WHERE id = ?', through, id);
      }
    });

  // ------------------------------------------------------------- 2. herinneringen

  /**
   * The news for this person since their last daily mail: the events up to `tot` that reach
   * them by the daily mail. During a pause nothing moves: the news waits.
   */
  const takeNews = (
    persoon: Row,
    today: string,
    tot: number,
    weighed: Map<number, ReturnType<typeof weeg>>,
  ): number[] => {
    const id = Number(persoon.id);
    const wants = wantsNews(persoon);
    if (isPaused(persoon, today) && wants) return [];
    // Claim exactly the news held back during a retry. The caller queues the new mail in
    // this transaction; render checks visibility again. Digest off also clears the backlog.
    const deferred = all(
      db,
      `UPDATE mail_gebeurtenissen SET uitgesteld = 0
      WHERE uitgesteld = 1 AND mail_id IN (SELECT id FROM mails WHERE persoon_id = ?)
      RETURNING gebeurtenis_id`,
      id,
    );
    // Keep the cursor behind a pending direct batch so a preference change can still
    // move it to daily mail. Ordinary news beyond the cursor can already go today:
    // the outbox records those event ids so the next daily pass won't repeat them.
    const through =
      wants && persoon.mailniveau === 'alles'
        ? Math.max(Number(persoon.nieuws_tot), Number(persoon.direct_tot))
        : tot;
    const alreadyQueued = new Set(
      all(
        db,
        `SELECT mg.gebeurtenis_id FROM mail_gebeurtenissen mg
      JOIN mails m ON m.id = mg.mail_id
      WHERE m.persoon_id = ?
        AND (m.soort = 'herinnering' OR (m.soort = 'direct' AND m.status <> 'overgeslagen'))
        AND mg.gebeurtenis_id > ?`,
        id,
        Number(persoon.nieuws_tot),
      ).map((r) => Number(r.gebeurtenis_id)),
    );
    const news = wants
      ? eventsBetween(db, Number(persoon.nieuws_tot), tot)
          .filter((e) => {
            if (alreadyQueued.has(e.id)) return false;
            if (!weighed.has(e.id)) weighed.set(e.id, weeg(db, e));
            return weighed
              .get(e.id)
              ?.ontvangers.some(
                (o) =>
                  o.persoon === id &&
                  (o.kanaal === 'dagmail' || (o.kanaal === 'direct' && e.id <= through)),
              );
          })
          .map((e) => e.id)
      : [];
    run(db, 'UPDATE personen SET nieuws_tot = ?, nieuws_dag = ? WHERE id = ?', through, today, id);
    return wants ? [...new Set([...deferred.map((r) => Number(r.gebeurtenis_id)), ...news])] : [];
  };

  const runReminders = (now: Date) => {
    const today = localDay(now, timeZone);
    if (!isWorkday(today) || localHour(now, timeZone) < mailHour) return;
    const rows = all(
      db,
      `SELECT t.id, t.titel, t.deadline, t.toegewezen_aan AS persoon, t.reeks_sinds, t.project_id,
              p.naam AS project, pe.naam, pe.digest, pe.snooze_tot, pe.subject, pe.profieltaal, pe.profieltaal_subject
       ${FROM}
       WHERE ${ACTIVE} AND ${BIJ_TOEGEWEZENE} AND t.herinneren = 'standaard' AND t.deadline IS NOT NULL
         AND t.reeks_sinds IS NOT NULL
         AND (pe.snooze_tot IS NULL OR pe.snooze_tot < ?)
         AND NOT EXISTS (SELECT 1 FROM mails m WHERE m.persoon_id = t.toegewezen_aan
                         AND m.soort = 'herinnering' AND m.dag = ?)
       ORDER BY t.toegewezen_aan, t.deadline, t.id`,
      today,
      today,
    );
    const byPerson = groupBy(rows, (r) => Number(r.persoon));
    // Everyone whose news is not weighed yet today; the newest event now is where it stops.
    const unweighed = new Map(
      all(
        db,
        `SELECT id, naam, digest, mailniveau, snooze_tot, afgemeld_op, nieuws_tot, direct_tot,
                subject, profieltaal, profieltaal_subject FROM personen
         WHERE nieuws_dag IS NULL OR nieuws_dag < ? ORDER BY id`,
        today,
      ).map((r) => [Number(r.id), r]),
    );
    const tot = newestEvent();
    // Each event weighed once per pass, for everyone: who hears it does not depend on who asks.
    const weighed = new Map<number, ReturnType<typeof weeg>>();
    for (const persoon of new Set([...byPerson.keys(), ...unweighed.keys()]))
      tx(db, () => {
        // Another worker may have queued today's mail since this pass read the tasks.
        if (
          get(
            db,
            "SELECT 1 FROM mails WHERE persoon_id = ? AND soort = 'herinnering' AND dag = ?",
            persoon,
            today,
          )
        ) {
          run(
            db,
            'UPDATE personen SET nieuws_dag = ? WHERE id = ? AND (nieuws_dag IS NULL OR nieuws_dag < ?)',
            today,
            persoon,
            today,
          );
          return;
        }
        const ctx = ctxAt(now);
        const tasks = byPerson.get(persoon) ?? [];
        const items: { row: Row; stap: Step }[] = [];
        for (const t of tasks) {
          const since = String(t.reeks_sinds);
          const sent = all(
            db,
            `SELECT mt.stap, m.dag FROM mail_taken mt JOIN mails m ON m.id = mt.mail_id
             WHERE mt.taak_id = ? AND m.persoon_id = ? AND m.aangemaakt >= ?
               AND mt.stap <> 'toegewezen' AND NOT (m.status = 'overgeslagen' AND m.fout IS 'gepauzeerd')`,
            String(t.id),
            persoon,
            since,
          ).map((s) => ({ stap: String(s.stap), dag: String(s.dag) }));
          const step = due(
            {
              deadline: String(t.deadline),
              start: localDay(new Date(since), timeZone),
              sent,
              escalated: seriesEscalated(db, String(t.id), since),
            },
            today,
          );
          if (step === 'escalatie')
            escalate(
              ctx,
              'reeks_op',
              { persoon_id: persoon, project_id: Number(t.project_id) },
              { taken: [String(t.id)] },
            );
          else if (step) items.push({ row: t, stap: step });
        }
        const who = unweighed.get(persoon);
        const nieuws = who ? takeNews(who, today, tot, weighed) : [];
        if (!items.length && !nieuws.length) return;
        const digest = Number(tasks[0]?.digest ?? who!.digest);
        const taal = profieltaal(tasks[0] ?? who);
        const lines = reminderLines(
          items.map((i) => ({ task: mailTask(i.row), stap: i.stap })),
          today,
          taal,
        );
        queue(
          ctx,
          persoon,
          'herinnering',
          today,
          reminderSubject(lines, nieuws.length, taal),
          items.map((i) => ({
            id: String(i.row.id),
            stap: i.stap,
            deadline: String(i.row.deadline),
          })),
          digest === 1 ? 'wachtrij' : 'overgeslagen',
          nieuws,
        );
      });
  };

  // ------------------------------------------------------------------ 4. versturen

  /** The mail as it goes now: current titles, fresh links. */
  const render = (mail: Row, to: Row, now: Date): { content: Rendered; footer: Footer } | null => {
    const id = Number(mail.id);
    const taal = profieltaal(to);
    const footer = links(Number(to.id), now);
    if (mail.soort === 'direct') {
      const items = directeRegels(db, Number(to.id), mailEvents(id), publicUrl, taal);
      return items.length
        ? { content: directMail(String(to.naam), items, footer, taal), footer }
        : null;
    }
    // Only what is still this person's to do: a task closed or handed to someone else since
    // it was queued is left out (and a mail with nothing left does not go).
    const tasks = all(
      db,
      `SELECT t.id, t.titel, t.vraag, t.deadline, t.project_id, p.naam AS project, mt.stap
       FROM mail_taken mt JOIN taken t ON t.id = mt.taak_id JOIN projecten p ON p.id = t.project_id
       JOIN personen pe ON pe.id = t.toegewezen_aan
       WHERE mt.mail_id = ? AND t.toegewezen_aan = ? AND ${ACTIVE}
         ${mail.soort === 'herinnering' ? `AND ${BIJ_TOEGEWEZENE} AND t.herinneren = 'standaard' AND t.reeks_sinds <= ?` : ''}
       ORDER BY t.deadline IS NULL, t.deadline, t.id`,
      mail.id as number,
      mail.persoon_id as number,
      ...(mail.soort === 'herinnering' ? [String(mail.aangemaakt)] : []),
    );
    // The news, weighed again now: what this person no longer sees or hears is left out.
    const news =
      mail.soort === 'herinnering' && wantsNews(to)
        ? regels(db, Number(to.id), mailEvents(id), publicUrl, 30, taal)
        : [];
    if (!tasks.length && !news.length) return null;
    // The question as this person may read it, like every other text (SAM-124).
    const zicht = zichtVan(db, publicUrl, Number(to.id));
    const onbekend = kopijVoor(taal).tekst('referenceUnavailable');
    const metVraag = (t: Row) =>
      mailTask(t, t.vraag === null ? null : zonderVerborgen(String(t.vraag), zicht, onbekend));
    const content =
      mail.soort === 'toegewezen'
        ? assignmentMail(String(to.naam), tasks.map(metVraag), footer, taal)
        : reminderMail(
            String(to.naam),
            tasks.map((t) => ({ task: metVraag(t), stap: t.stap as Step })),
            String(mail.dag),
            footer,
            news,
            taal,
          );
    return { content, footer };
  };

  const links = (persoon: number, now: Date): Footer => ({
    pauzeren: `${publicUrl}/m/pauzeren?t=${signLink(linkSecret, 'pauzeren', persoon, now)}`,
    instellingen: `${publicUrl}/mailinstellingen`,
    afmelden: `${publicUrl}/m/afmelden?t=${signLink(linkSecret, 'afmelden', persoon, now)}`,
  });

  const sendQueued = async (now: Date) => {
    const queued = all(
      db,
      `SELECT id, persoon_id, soort, dag, pogingen, fout, aangemaakt FROM mails
       WHERE status = 'wachtrij' AND verzendclaim_tot IS NULL
         AND (volgende_poging IS NULL OR volgende_poging <= ?)
       ORDER BY id`,
      now.toISOString(),
    );
    const today = localDay(now, timeZone);
    const started = Date.now();
    for (const mail of queued) {
      const id = Number(mail.id);
      const to = get(
        db,
        `SELECT id, naam, email, afgemeld_op, digest, mailniveau, snooze_tot,
                subject, profieltaal, profieltaal_subject FROM personen WHERE id = ?`,
        Number(mail.persoon_id),
      );
      if (!to || to.afgemeld_op) {
        skip(id, 'afgemeld');
        continue;
      }
      if (mail.soort === 'direct') {
        // Preferences may have changed while sending to someone else.
        if (!wantsNews(to)) {
          skip(id, 'nieuws uit');
          continue;
        }
        if (isPaused(to, today) || to.mailniveau !== 'alles') {
          tx(db, () => {
            deferNews(id);
            skip(id, 'naar dagmail');
          });
          continue;
        }
      }
      if (mail.soort === 'herinnering') {
        if (to.digest !== 1) {
          skip(id, 'digest uit');
          continue;
        }
        if (isPaused(to, today)) {
          tx(db, () => {
            if (skip(id, 'gepauzeerd').changes && wantsNews(to)) deferNews(id);
          });
          continue;
        }
      }
      // A reminder that did not go out on its day does not go later: today has its own (at
      // most one a day), and the series already counts this one. If it was tried and failed,
      // it failed: the transport error stays and Jaap hears of it.
      if (mail.soort === 'herinnering' && String(mail.dag) < today) {
        if (Number(mail.pogingen) > 0 && render(mail, to, now))
          giveUp(mail, Number(mail.pogingen), String(mail.fout), now);
        else skip(id, 'herinnering van een eerdere dag');
        continue;
      }
      const ready = render(mail, to, now);
      if (!ready) {
        skip(id, 'geen taken en geen nieuws meer');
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
        if (late && mail.soort !== 'direct') giveUp(mail, tries, fout, now, claim);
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
        queueAssignments(now);
        queueDirect(now);
        runReminders(now);
        await sendQueued(now);
      } finally {
        running = false;
      }
    },
  };
}

/** The subject does not depend on the links; queueing renders with these. */
const dummyFooter: Footer = { pauzeren: '', afmelden: '', instellingen: '' };
