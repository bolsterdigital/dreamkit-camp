// How a mail leaves: Scaleway TEM over its REST API (sending domain camp.dreamkit.eu, its own
// subdomain), the log for local work, or a list for tests.
// The mailer (mailer.ts) does not know which; it hands over one finished message.

export type Message = {
  to: { email: string; name: string };
  subject: string;
  text: string;
  html: string;
  /** Extra headers: List-Unsubscribe and List-Unsubscribe-Post. */
  headers: Record<string, string>;
};

type AcceptedMail = { id: string; createdAt: string; failed?: boolean };

export type Transport = {
  /** Resolves with the provider's id; rejects with a line for the log. */
  send(message: Message): Promise<string>;
  findAccepted?(message: {
    email: string;
    subject: string;
    since: Date;
    until: Date;
  }): Promise<AcceptedMail | null>;
};

// The POST must have been refused or failed before it could be sent.
export class MailNotAccepted extends Error {}

const REFUSED = new Set([400, 401, 403, 404, 405, 413, 415, 422, 429]);
const BEFORE_CONNECT = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function failedBeforeConnect(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof AggregateError)
    return error.errors.length > 0 && error.errors.every(failedBeforeConnect);
  return 'code' in error && BEFORE_CONNECT.has(String(error.code));
}

export type TemConfig = {
  secretKey: string;
  projectId: string;
  region: string;
  from: { email: string; name: string };
  replyTo: string;
};

export const TEM_TIMEOUT_MS = 10_000;

/** No line breaks in a header, whatever a title contains. */
export const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim();

export function temTransport(cfg: TemConfig): Transport {
  const url = `https://api.scaleway.com/transactional-email/v1alpha1/regions/${cfg.region}/emails`;
  return {
    async findAccepted({ email, subject, since, until }) {
      const lookup = new URL(url);
      const pageSize = 100;
      lookup.search = new URLSearchParams({
        project_id: cfg.projectId,
        mail_from: cfg.from.email,
        mail_rcpt: email,
        subject: oneLine(subject),
        since: since.toISOString(),
        until: until.toISOString(),
        page_size: String(pageSize),
      }).toString();
      const signal = AbortSignal.timeout(TEM_TIMEOUT_MS);
      let match: AcceptedMail | null = null;
      for (let page = 1; page <= 10; page++) {
        lookup.searchParams.set('page', String(page));
        const res = await fetch(lookup, {
          redirect: 'error',
          signal,
          headers: { 'X-Auth-Token': cfg.secretKey },
        });
        if (!res.ok) throw new Error(`TEM verzendlog: HTTP ${res.status}`);
        const body = (await res.json()) as {
          total_count?: number;
          emails?: {
            id?: string;
            project_id?: string;
            mail_from?: string;
            mail_rcpt?: string;
            rcpt_to?: string;
            subject?: string;
            created_at?: string;
            status?: string;
          }[];
        };
        const total = body?.total_count;
        if (
          !Array.isArray(body?.emails) ||
          typeof total !== 'number' ||
          !Number.isSafeInteger(total) ||
          total < 0
        )
          throw new Error('TEM verzendlog: onverwacht antwoord');
        for (const mail of body.emails) {
          const createdAt = Date.parse(mail.created_at ?? '');
          if (
            mail.project_id !== cfg.projectId ||
            mail.mail_from !== cfg.from.email ||
            (mail.mail_rcpt || mail.rcpt_to) !== email ||
            mail.subject !== oneLine(subject) ||
            !(createdAt >= since.getTime() && createdAt <= until.getTime()) ||
            !mail.id
          )
            continue;
          if (match && match.id !== mail.id)
            throw new Error('TEM verzendlog: meerdere overeenkomende berichten');
          match = {
            id: mail.id,
            createdAt: new Date(createdAt).toISOString(),
            ...((mail.status === 'failed' || mail.status === 'canceled') && { failed: true }),
          };
        }
        if (page * pageSize >= total) return match;
      }
      throw new Error('TEM verzendlog: te veel resultaten');
    },
    async send(m) {
      const headers = Object.entries({
        ...m.headers,
        ...(cfg.replyTo && { 'Reply-To': cfg.replyTo }),
      }).map(([key, value]) => ({ key, value: oneLine(value) }));
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(TEM_TIMEOUT_MS),
        headers: { 'X-Auth-Token': cfg.secretKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          project_id: cfg.projectId,
          from: cfg.from,
          to: [{ email: m.to.email, name: oneLine(m.to.name) }],
          subject: oneLine(m.subject),
          text: m.text,
          html: m.html,
          additional_headers: headers,
        }),
      }).catch((error: unknown) => {
        if (error instanceof Error && failedBeforeConnect(error.cause))
          throw new MailNotAccepted('TEM: verbinding kon niet worden opgezet');
        throw error;
      });
      // TEM's error body names the field it objects to; it carries no key.
      const body = (await res.json().catch(() => ({}))) as {
        emails?: { id?: string }[];
        message?: string;
      };
      if (!res.ok) {
        const Failure = REFUSED.has(res.status) ? MailNotAccepted : Error;
        throw new Failure(`TEM ${res.status}: ${oneLine(String(body?.message ?? ''))}`);
      }
      const id = body?.emails?.[0]?.id;
      if (typeof id !== 'string' || !id.trim()) throw new Error('TEM: bericht-ID ontbreekt');
      return id;
    },
  };
}

/** For local work: the mail goes to the log, not to anyone. */
export function logTransport(): Transport {
  let n = 0;
  return {
    async send(m) {
      console.log(`[mail] aan ${m.to.email}: ${m.subject}`);
      return `log-${++n}`;
    },
  };
}

/** For tests: keeps every message; `fail` makes the next sends reject. */
export function memoryTransport() {
  const sent: Message[] = [];
  const state = { fail: false };
  const transport: Transport = {
    async send(m) {
      if (state.fail) throw new MailNotAccepted('proeffout');
      sent.push(m);
      return `mem-${sent.length}`;
    },
  };
  return { transport, sent, state };
}
