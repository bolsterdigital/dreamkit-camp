// The words of the mails (our own text in the recipient's language):
// the mail at assignment and the daily mail (the reminders, and since SAM-19 the news under
// "Sinds de vorige mail"). Plain text plus a small HTML version with
// the same content; every value from a user is escaped in the HTML, and the subject is one
// line (transport.ts). Every mail ends with the two signed links.

import type { DirecteRegel, MailProject, Regel } from '../meldingen/meldingen.ts';
import type { Step } from './rhythm.ts';

import { EIGENAAR } from '../domein/auteur.ts';
import { kopijVoor } from '../taal/kopij.ts';
import type { Taal } from '../taal/profieltaal.ts';

export type MailTask = {
  id: string;
  titel: string;
  /** What the task asks in one line, as the recipient may read it (SAM-141). */
  vraag: string | null;
  project: MailProject;
  deadline: string | null;
  url: string;
};

export type Footer = { pauzeren: string; afmelden: string; instellingen: string };

export type Rendered = { subject: string; text: string; html: string };

export const longDate = (iso: string, taal: Taal = 'nl') =>
  kopijVoor(taal).datum(iso, { weekday: 'long', day: 'numeric', month: 'long' });

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const firstName = (naam: string) => naam.trim().split(/\s+/)[0] || naam;

/** The deadline as a reminder says it, given the step and today. */
export function deadlinePhrase(
  task: MailTask,
  stap: Step | 'toegewezen',
  today: string,
  taal: Taal = 'nl',
): string {
  const { tekst } = kopijVoor(taal);
  if (!task.deadline) return tekst('noDeadline');
  if (task.deadline === today) return tekst('deadlineToday');
  if (task.deadline < today) return tekst('deadlinePast', longDate(task.deadline, taal));
  if (stap === 'deadline' && task.deadline === nextDay(today)) return tekst('deadlineTomorrow');
  return tekst('deadlineDate', longDate(task.deadline, taal));
}

const nextDay = (iso: string) =>
  new Date(new Date(`${iso}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);

type Line = { task: MailTask; phrase: string };

type BodyContent = { text: string[]; html: string };

const p = 'margin:0 0 16px;';

function body(
  taal: Taal,
  naam: string,
  intro: string,
  content: BodyContent,
  outro: string,
  footer: Footer,
) {
  const { tekst } = kopijVoor(taal);
  const begroeting = tekst('greeting', firstName(naam));
  const reden = tekst('mailReason', EIGENAAR);
  const text = [
    begroeting,
    '',
    intro,
    '',
    ...content.text,
    ...(outro ? [outro, ''] : []),
    '-- ',
    reden,
    `${tekst('mailSettings')}: ${footer.instellingen}`,
    `${tekst('pauseMail')}: ${footer.pauzeren}`,
    `${tekst('stopMail')}: ${footer.afmelden}`,
    '',
  ].join('\n');

  const html = `<!doctype html>
<html lang="${taal}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Camp</title></head>
<body style="margin:0;padding:24px;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:16px;line-height:1.5;overflow-wrap:break-word;overflow-wrap:anywhere;color:#1b1b1f;background:#fff;">
<div style="max-width:560px;margin:0 auto;">
<p style="${p}">${esc(begroeting)}</p>
<p style="${p}">${esc(intro)}</p>
${content.html}
${outro ? `<p style="${p}">${esc(outro)}</p>` : ''}
<p style="margin:32px 0 0;font-size:14px;color:#4a4a55;">${esc(reden)}<br>
<a href="${esc(footer.instellingen)}" style="color:#4a4a55;">${esc(tekst('mailSettings'))}</a> · <a href="${esc(footer.pauzeren)}" style="color:#4a4a55;">${esc(tekst('pauseMail'))}</a> · <a href="${esc(footer.afmelden)}" style="color:#4a4a55;">${esc(tekst('stopMail'))}</a></p>
</div></body></html>
`;
  return { text, html };
}

export function assignmentMail(
  naam: string,
  tasks: MailTask[],
  footer: Footer,
  taal: Taal = 'nl',
): Rendered {
  const { tekst } = kopijVoor(taal);
  const one = tasks.length === 1;
  const subject = one
    ? tekst('newTaskSubject', tasks[0]!.titel)
    : tekst('newTasksSubject', tasks.length);
  const intro = one
    ? tekst('newTaskIntro', EIGENAAR)
    : tekst('newTasksIntro', EIGENAAR, tasks.length);
  const lines = tasks.map((task) => ({
    task,
    phrase: task.deadline
      ? tekst('deadlineDate', longDate(task.deadline, taal))
      : tekst('noDeadline'),
  }));
  const outro = tekst('assignmentOutro');
  const content = {
    text: lines.flatMap(({ task, phrase }) => [
      task.titel,
      ...(task.vraag ? [task.vraag] : []),
      `${task.project.naam} · ${phrase}`,
      task.url,
      '',
    ]),
    html: lines
      .map(
        ({ task, phrase }) =>
          `<p style="${p}padding:12px 16px;border-left:4px solid #0b5e57;background:#f5f5f8;">
<a href="${esc(task.url)}" style="color:#0b5e57;font-weight:600;">${esc(task.titel)}</a><br>
${task.vraag ? `${esc(task.vraag)}<br>\n` : ''}<span style="color:#4a4a55;">${esc(task.project.naam)} · ${esc(phrase)}</span></p>`,
      )
      .join('\n'),
  };
  return { subject, ...body(taal, naam, intro, content, outro, footer) };
}

type DigestItem = { titel: string; vraag?: string | null; tekst: string; url: string };

function digestContent(taal: Taal, lines: Line[], nieuws: Regel[]): BodyContent {
  const { tekst } = kopijVoor(taal);
  const open = tekst('openInCamp');
  const projects = new Map<number, { naam: string; taken: DigestItem[]; nieuws: DigestItem[] }>();
  const section = ({ id, naam }: MailProject) => {
    const group = projects.get(id) ?? { naam, taken: [], nieuws: [] };
    projects.set(id, group);
    return group;
  };
  for (const { task, phrase } of lines)
    section(task.project).taken.push({
      titel: task.titel,
      vraag: task.vraag,
      tekst: phrase,
      url: task.url,
    });
  for (const item of nieuws) if (item.project) section(item.project).nieuws.push(item);
  const overflow = nieuws.find((item) => item.project === null);

  const itemsText = (items: DigestItem[]) =>
    items.flatMap((item) => [
      item.titel,
      ...(item.vraag ? [item.vraag] : []),
      item.tekst,
      `${open}: ${item.url}`,
      '',
    ]);
  const link = (url: string, title?: string) =>
    `<a href="${esc(url)}"${title ? ` aria-label="${esc(`${open}: ${title}`)}"` : ''} style="color:#0b5e57;font-size:0.875em;">${esc(open)}</a>`;
  const itemsHtml = (items: DigestItem[]) =>
    items.map(
      (item) => `<p style="${p}"><strong>${esc(item.titel)}</strong><br>
${item.vraag ? `${esc(item.vraag)}<br>\n` : ''}<span style="color:#4a4a55;">${esc(item.tekst)}</span><br>
${link(item.url, item.titel)}</p>`,
    );
  const sinds = tekst('sinceLastEmail');
  return {
    text: [
      ...[...projects.values()].flatMap((group) => [
        group.naam,
        '',
        ...itemsText(group.taken),
        ...(group.nieuws.length && group.taken.length ? [sinds, ''] : []),
        ...itemsText(group.nieuws),
      ]),
      ...(overflow ? [overflow.tekst, `${open}: ${overflow.url}`, ''] : []),
    ],
    html: [
      ...[...projects.values()].flatMap((group) => [
        `<h2 style="margin:24px 0 12px;font-size:18px;">${esc(group.naam)}</h2>`,
        ...itemsHtml(group.taken),
        ...(group.nieuws.length && group.taken.length
          ? [`<h3 style="margin:12px 0;font-size:16px;">${esc(sinds)}</h3>`]
          : []),
        ...itemsHtml(group.nieuws),
      ]),
      ...(overflow ? [`<p style="${p}">${esc(overflow.tekst)}<br>${link(overflow.url)}</p>`] : []),
    ].join('\n'),
  };
}

export function reminderSubject(lines: Line[], newsCount: number, taal: Taal): string {
  const { tekst } = kopijVoor(taal);
  const [first] = lines;
  if (!first) return newsCount === 1 ? tekst('newsSubject') : tekst('newsSubjects', newsCount);
  return lines.length === 1
    ? tekst('reminderSubject', first.task.titel, first.phrase)
    : tekst('remindersSubject', lines.length);
}

export function reminderLines(items: { task: MailTask; stap: Step }[], today: string, taal: Taal) {
  return items.map(({ task, stap }) => ({ task, phrase: deadlinePhrase(task, stap, today, taal) }));
}

export function reminderMail(
  naam: string,
  items: { task: MailTask; stap: Step }[],
  today: string,
  footer: Footer,
  nieuws: Regel[] = [],
  taal: Taal = 'nl',
): Rendered {
  const { tekst } = kopijVoor(taal);
  const lines = reminderLines(items, today, taal);
  const content = digestContent(taal, lines, nieuws);
  const subject = reminderSubject(lines, nieuws.length, taal);
  if (!items.length)
    return {
      subject,
      ...body(taal, naam, tekst('newsIntro'), content, tekst('newsOutro'), footer),
    };
  const late = items.some(({ task }) => task.deadline !== null && task.deadline < today);
  const intro =
    items.length === 1
      ? late
        ? tekst('lateTaskIntro')
        : tekst('reminderIntro')
      : tekst('remindersIntro');
  const outro = late ? tekst('lateReminderOutro', EIGENAAR) : tekst('reminderOutro');
  return { subject, ...body(taal, naam, intro, content, outro, footer) };
}

export function directMail(
  naam: string,
  items: DirecteRegel[],
  footer: Footer,
  taal: Taal = 'nl',
): Rendered {
  const { tekst } = kopijVoor(taal);
  const subject = items.length === 1 ? items[0]!.tekst : tekst('directSubject');
  const intro = tekst('directIntro');
  const cta = (r: DirecteRegel) => tekst(r.reactie === null ? 'openInCamp' : 'replyOnPage');
  const content = {
    text: items.flatMap((r) => [
      r.tekst,
      ...(r.reactie === null ? [] : ['', r.reactie, '']),
      `${cta(r)}: ${r.url}`,
      '',
    ]),
    html: items
      .map(
        (r) => `<div style="${p}">
<p style="margin:0 0 8px;font-weight:600;">${esc(r.tekst)}</p>
${r.reactie === null ? '' : `<blockquote style="margin:0 0 8px;padding:8px 12px;border-left:4px solid #0b5e57;white-space:pre-wrap;overflow-wrap:anywhere;">${esc(r.reactie)}</blockquote>`}
<a href="${esc(r.url)}" style="color:#0b5e57;font-weight:600;">${esc(cta(r))}</a>
</div>`,
      )
      .join('\n'),
  };
  return { subject, ...body(taal, naam, intro, content, '', footer) };
}
