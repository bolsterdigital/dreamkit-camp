// The words of the mails (our own text in the recipient's language): the one message per working
// day with what lies with someone, and the mail about a task that cannot wait for it (SAM-143,
// bericht.ts). Plain text plus a small HTML version with the same content; every value from a
// user is escaped in the HTML, and the subject is one line (transport.ts). Every mail ends with
// the two signed links.

import type { Aandacht } from './bericht.ts';

import { EIGENAAR } from '../domein/auteur.ts';
import { kopijVoor } from '../taal/kopij.ts';
import type { Taal } from '../taal/profieltaal.ts';

export type MailTask = {
  titel: string;
  /** What the task asks in one line, as the recipient may read it (SAM-141). */
  vraag: string | null;
  /** For a task back with its maker: what the assignee did. */
  terug: string | null;
  /** Who mentioned the recipient under this task since the last message. */
  vermeldDoor: string | null;
  project: string;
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

/** The deadline as a mail of `today` says it. */
export function deadlinePhrase(deadline: string | null, today: string, taal: Taal): string {
  const { tekst } = kopijVoor(taal);
  if (!deadline) return tekst('noDeadline');
  if (deadline === today) return tekst('deadlineToday');
  if (deadline < today) return tekst('deadlinePast', longDate(deadline, taal));
  if (deadline === nextDay(today)) return tekst('deadlineTomorrow');
  return tekst('deadlineDate', longDate(deadline, taal));
}

const nextDay = (iso: string) =>
  new Date(new Date(`${iso}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);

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

/** Everything one mail says; `today` is the day it is of. */
export type Bericht = {
  taken: MailTask[];
  /** Mentions and pages shared with this person. */
  aandacht: Aandacht[];
  /** What they answered and who has it now. */
  beantwoord: { n: number; namen: string[] };
  /** How many other meldingen there are, and where they are. */
  nieuws: { n: number; url: string };
  /** What the model wrote for these points (opening.ts), instead of the fixed sentence. */
  opening?: string | undefined;
  today: string;
};

const block = `${p}padding:12px 16px;border-left:4px solid #0b5e57;background:#f5f5f8;`;
const link = (url: string, words: string, about?: string) =>
  `<a href="${esc(url)}"${about ? ` aria-label="${esc(`${words}: ${about}`)}"` : ''} style="color:#0b5e57;font-weight:600;">${esc(words)}</a>`;

/** One task: what it asks (or its title), what it is about, and one link. */
function taskBlock(task: MailTask, today: string, taal: Taal): BodyContent {
  const { tekst } = kopijVoor(taal);
  const kop = task.vraag ?? task.titel;
  const over = [
    ...(task.vraag ? [task.titel] : []),
    ...(task.terug ? [task.terug] : []),
    ...(task.vermeldDoor ? [tekst('mentionedYou', task.vermeldDoor)] : []),
  ];
  const wanneer = deadlinePhrase(task.deadline, today, taal);
  const haast = task.deadline !== null && task.deadline <= nextDay(today);
  const words = tekst(task.vraag ? 'giveAnswer' : 'openInCamp');
  return {
    text: [kop, [...over, task.project, wanneer].join(' · '), `${words}: ${task.url}`, ''],
    html: `<div style="${block}">
<p style="margin:0 0 4px;font-weight:600;">${esc(kop)}</p>
<p style="margin:0 0 8px;color:#4a4a55;">${esc([...over, task.project].join(' · '))} · <span${haast ? ' style="color:#a11212;"' : ''}>${esc(wanneer)}</span></p>
${link(task.url, words, kop)}
</div>`,
  };
}

/** The mail with all that lies with this person. The code picks all of it but the opening. */
export function berichtMail(
  naam: string,
  bericht: Bericht,
  footer: Footer,
  taal: Taal = 'nl',
): Rendered {
  const { taken, aandacht, beantwoord, nieuws, today } = bericht;
  const { tekst, tag } = kopijVoor(taal);
  const n = taken.length + aandacht.length;
  const [eerste] = taken;
  const subject =
    n > 1
      ? tekst('messageSubjectMany', n)
      : eerste
        ? tekst('messageSubjectOne', eerste.vraag ?? eerste.titel)
        : (aandacht[0]?.tekst ?? 'Camp');
  const blocks = taken.map((task) => taskBlock(task, today, taal));
  const open = tekst('openInCamp');
  const bij = new Intl.ListFormat(tag, { style: 'long', type: 'conjunction' }).format(
    beantwoord.namen,
  );
  const klaar =
    beantwoord.n > 1
      ? tekst('answeredMany', beantwoord.n, bij)
      : beantwoord.n && tekst('answeredOne', bij);
  const meldingen = tekst(nieuws.n === 1 ? 'updateCountOne' : 'updateCountMany', nieuws.n);
  const content = {
    text: [
      ...blocks.flatMap((b) => b.text),
      ...aandacht.flatMap((a) => [a.tekst, `${open}: ${a.url}`, '']),
      ...(klaar ? [klaar, ''] : []),
      ...(nieuws.n ? [tekst('alsoNew', meldingen), nieuws.url, ''] : []),
    ],
    html: [
      ...blocks.map((b) => b.html),
      ...aandacht.map(
        (a) => `<div style="${block}">
<p style="margin:0 0 8px;font-weight:600;">${esc(a.tekst)}</p>
${link(a.url, open, a.tekst)}
</div>`,
      ),
      ...(klaar ? [`<p style="${p}">${esc(klaar)}</p>`] : []),
      ...(nieuws.n
        ? [
            // The words around the link are ours; the link stands where {0} is.
            `<p style="${p}">${esc(tekst('alsoNew', '\u0000')).replace('\u0000', () => link(nieuws.url, meldingen))}</p>`,
          ]
        : []),
    ].join('\n'),
  };
  const intro =
    bericht.opening ?? (n === 1 ? tekst('messageIntroOne') : tekst('messageIntroMany', n));
  const late = taken.some((task) => task.deadline !== null && task.deadline < today);
  const outro = late ? tekst('lateReminderOutro', EIGENAAR) : tekst('signInHint');
  return { subject, ...body(taal, naam, intro, content, outro, footer) };
}

/** The mail about tasks that are needed before the next message can bring them. */
export function dringendMail(
  naam: string,
  taken: MailTask[],
  today: string,
  footer: Footer,
  taal: Taal = 'nl',
): Rendered {
  const { tekst } = kopijVoor(taal);
  const [eerste] = taken;
  const subject =
    taken.length === 1
      ? tekst('urgentSubjectOne', eerste!.vraag ?? eerste!.titel)
      : tekst('urgentSubjectMany', taken.length);
  const blocks = taken.map((task) => taskBlock(task, today, taal));
  const content = {
    text: blocks.flatMap((b) => b.text),
    html: blocks.map((b) => b.html).join('\n'),
  };
  return {
    subject,
    ...body(taal, naam, tekst('urgentIntro'), content, tekst('signInHint'), footer),
  };
}
