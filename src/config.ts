// Configuration from the environment, read once at start. Secrets (SAMEN_TOKEN, SAMEN_BACKUP_TOKEN,
// OIDC_*, AUTH_SECRET, SAMEN_PROJECT_TOKENS, TEM_SECRET_KEY, MAIL_LINK_SECRET, ANTHROPIC_API_KEY) come from 1Password
// via Coolify's env, never from git.
// Anything wrong with the auth settings stops the service at start (configErrors): a
// half-configured login is worse than none, and so is a setting that quietly weakens one.

import { parseProjectTokens, sha256, type ProjectToken } from './toegang/project-tokens.ts';

export type OidcConfig = {
  issuer: string;
  clientId: string;
  /** Empty: a public client (PKCE only). */
  clientSecret: string;
};

export type Config = {
  host: string;
  port: number;
  dbPath: string;
  timeZone: string;
  token: string;
  backupToken: string;
  publicUrl: string;
  /** Login with Dreamkit ID; null when OIDC_ISSUER is not set (then nobody logs in). */
  oidc: OidcConfig | null;
  /** OIDC_* names that are set while OIDC_ISSUER is not: a login someone meant to turn on. */
  oidcWithoutIssuer: string[];
  /** Signs the session cookie and the login cookie. */
  authSecret: string;
  /** Secure on every cookie; only a local http setup turns it off. */
  secureCookies: boolean;
  projectTokens: ProjectToken[];
  mail: MailConfig;
};

export const MAIL_TRANSPORTS = ['uit', 'log', 'tem'] as const;

export type MailConfig = {
  /** uit: no mail at all (the default); log: to the log, for local work; tem: Scaleway TEM. */
  transport: string;
  temSecretKey: string;
  temProjectId: string;
  temRegion: string;
  from: { email: string; name: string };
  replyTo: string;
  /** Signs the pause and unsubscribe links; its own key, never AUTH_SECRET (maillinks.ts). */
  linkSecret: string;
  /** From this local hour on a working day the reminders go. */
  hour: number;
  /** Claude words the opening of the message; empty: the fixed sentence (opening.ts). */
  openingKey: string;
};

export const MIN_TOKEN_LENGTH = 32;

/** http on this machine itself: the only place where cookies may go without Secure. */
function isLocalHttp(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

const off = (v: string | undefined) => v !== undefined && /^(0|false|nee|uit)$/i.test(v.trim());

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const token = env.SAMEN_TOKEN ?? '';
  const issuer = (env.OIDC_ISSUER ?? '').trim().replace(/\/+$/, '');
  return {
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 8793),
    dbPath: env.SAMEN_DB ?? './data/samen.db',
    timeZone: env.SAMEN_TZ ?? 'Europe/Amsterdam',
    token,
    backupToken: env.SAMEN_BACKUP_TOKEN ?? '',
    publicUrl: (env.SAMEN_PUBLIC_URL ?? 'https://camp.dreamkit.eu').replace(/\/+$/, ''),
    oidc: issuer
      ? {
          issuer,
          clientId: (env.OIDC_CLIENT_ID ?? '').trim(),
          clientSecret: env.OIDC_CLIENT_SECRET ?? '',
        }
      : null,
    oidcWithoutIssuer: issuer
      ? []
      : ['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'].filter((name) => (env[name] ?? '').trim()),
    authSecret: env.AUTH_SECRET ?? '',
    secureCookies: !off(env.SECURE_COOKIES),
    projectTokens: parseProjectTokens(env.SAMEN_PROJECT_TOKENS ?? '', [token]),
    mail: {
      transport: (env.MAIL_TRANSPORT ?? '').trim() || 'uit',
      temSecretKey: (env.TEM_SECRET_KEY ?? '').trim(),
      temProjectId: (env.TEM_PROJECT_ID ?? '').trim(),
      temRegion: (env.TEM_REGION ?? '').trim() || 'fr-par',
      from: {
        email: (env.MAIL_FROM ?? '').trim() || 'samen@camp.dreamkit.eu',
        name: (env.MAIL_FROM_NAME ?? '').trim() || 'Jaap via Camp',
      },
      replyTo: (env.MAIL_REPLY_TO ?? '').trim(),
      linkSecret: env.MAIL_LINK_SECRET ?? '',
      hour: Number((env.SAMEN_MAIL_UUR ?? '').trim() || 8),
      openingKey: (env.ANTHROPIC_API_KEY ?? '').trim(),
    },
  };
}

const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

function mailErrors(config: Config): string[] {
  const m = config.mail;
  const errors: string[] = [];
  if (!(MAIL_TRANSPORTS as readonly string[]).includes(m.transport))
    return [`MAIL_TRANSPORT is ${MAIL_TRANSPORTS.join(', ')} of leeg`];
  // /m/* checks links with this key whether mail is on or not (old links keep working while
  // mail is off), so a key that is set is always a full one of its own; only sending needs it.
  // A link secret that is also a cookie or token secret would let one pass for the other.
  if (!m.linkSecret) {
    if (m.transport !== 'uit')
      errors.push(`MAIL_LINK_SECRET ontbreekt of is korter dan ${MIN_TOKEN_LENGTH} tekens`);
  } else if (m.linkSecret.length < MIN_TOKEN_LENGTH)
    errors.push(`MAIL_LINK_SECRET ontbreekt of is korter dan ${MIN_TOKEN_LENGTH} tekens`);
  else if (
    m.linkSecret === config.authSecret ||
    m.linkSecret === config.token ||
    config.projectTokens.some((t) => t.hash.equals(sha256(m.linkSecret)))
  )
    errors.push(
      'MAIL_LINK_SECRET moet een eigen waarde zijn, niet die van AUTH_SECRET, SAMEN_TOKEN of een projecttoken',
    );
  if (m.transport === 'uit') return errors;
  if (!ADDRESS.test(m.from.email)) errors.push('MAIL_FROM is geen mailadres');
  if (/[\r\n]/.test(m.from.name)) errors.push('MAIL_FROM_NAME mag geen regeleinde bevatten');
  if (m.replyTo && !ADDRESS.test(m.replyTo)) errors.push('MAIL_REPLY_TO is geen mailadres');
  if (!Number.isInteger(m.hour) || m.hour < 0 || m.hour > 23)
    errors.push('SAMEN_MAIL_UUR is een heel uur van 0 tot 23');
  if (m.transport === 'tem') {
    if (!m.temSecretKey) errors.push('MAIL_TRANSPORT=tem, maar TEM_SECRET_KEY ontbreekt');
    if (!m.temProjectId) errors.push('MAIL_TRANSPORT=tem, maar TEM_PROJECT_ID ontbreekt');
    if (!/^[a-z]{2}-[a-z]{3}$/.test(m.temRegion)) errors.push('TEM_REGION is bijvoorbeeld fr-par');
    // The links in a mail point here; a real mail never points at http.
    if (!config.publicUrl.startsWith('https://'))
      errors.push('MAIL_TRANSPORT=tem vraagt een https SAMEN_PUBLIC_URL');
  }
  return errors;
}

/** The backup bearer has its own secret, in the hex format of `openssl rand -hex 32`.
 * That format also separates it from the issued Dash and MCP grants. */
export function backupTokenError(
  token: string | undefined,
  otherSecrets: (string | undefined)[],
  projectTokens: ProjectToken[],
): string | undefined {
  if (!token) return;
  if (token.length !== 64 || !/^[0-9a-f]{64}$/.test(token))
    return 'SAMEN_BACKUP_TOKEN moet uit 64 kleine hex-tekens bestaan';
  if (otherSecrets.includes(token) || projectTokens.some((t) => t.hash.equals(sha256(token))))
    return 'SAMEN_BACKUP_TOKEN moet een eigen waarde zijn';
}

/** What stops the service from starting; empty when the configuration holds. */
export function configErrors(config: Config): string[] {
  const errors: string[] = [];
  if (config.token.length < MIN_TOKEN_LENGTH)
    errors.push(`SAMEN_TOKEN ontbreekt of is korter dan ${MIN_TOKEN_LENGTH} tekens`);
  const backupError = backupTokenError(
    config.backupToken,
    [
      config.token,
      config.authSecret,
      config.mail.linkSecret,
      config.oidc?.clientSecret,
      config.mail.temSecretKey,
    ],
    config.projectTokens,
  );
  if (backupError) errors.push(backupError);
  // A session cookie signed with AUTH_SECRET is accepted whether or not login is on, so a
  // secret that is set is always a full one; with login on it must be set.
  if (config.authSecret.length < MIN_TOKEN_LENGTH && (config.oidc || config.authSecret))
    errors.push(`AUTH_SECRET ontbreekt of is korter dan ${MIN_TOKEN_LENGTH} tekens`);
  // Without Secure the __Host- prefix goes too: never on a real domain.
  if (!config.secureCookies && !isLocalHttp(config.publicUrl))
    errors.push(
      'SECURE_COOKIES=false kan alleen als SAMEN_PUBLIC_URL http op localhost of 127.0.0.1 is',
    );
  if (config.oidcWithoutIssuer.length)
    errors.push(`${config.oidcWithoutIssuer.join(' en ')} staat, maar OIDC_ISSUER ontbreekt`);
  if (config.oidc) {
    if (!config.oidc.clientId) errors.push('OIDC_ISSUER staat, maar OIDC_CLIENT_ID ontbreekt');
    let issuer: URL | null = null;
    try {
      issuer = new URL(config.oidc.issuer);
    } catch {
      errors.push('OIDC_ISSUER is geen URL');
    }
    if (issuer && issuer.protocol !== 'https:') errors.push('OIDC_ISSUER moet https zijn');
    if (config.secureCookies && !config.publicUrl.startsWith('https://'))
      errors.push('SAMEN_PUBLIC_URL is geen https; zet SECURE_COOKIES=false alleen lokaal');
  }
  errors.push(...mailErrors(config));
  return errors;
}
