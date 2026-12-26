// The server. In production a Coolify app behind camp.dreamkit.eu
// (Dockerfile); locally `npm run dev`.

import { ollamaVertaler, verwerkVertaling } from './taal/vertaling.ts';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { configErrors, loadConfig, type Config } from './config.ts';
import { open } from './opslag/db.ts';
import { createMailer } from './mail/mailer.ts';
import { claudeSchrijver } from './mail/opening.ts';
import { logTransport, temTransport, type Transport } from './mail/transport.ts';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const errors = configErrors(config);
if (errors.length) {
  for (const e of errors) console.error(e);
  console.error('zet de ontbrekende waarden uit 1Password');
  process.exit(1);
}
if (!config.oidc) console.warn('OIDC_ISSUER ontbreekt: inloggen met Dreamkit ID staat uit');

const db = open(config.dbPath);
const app = createApp({
  gerichtDelen: process.env.SAMEN_GERICHT_DELEN === '1',
  version: process.env.SAMEN_GIT_SHA ?? 'dev',
  db,
  token: config.token,
  backupToken: config.backupToken,
  projectTokens: config.projectTokens,
  oidc: config.oidc,
  authSecret: config.authSecret,
  secureCookies: config.secureCookies,
  publicUrl: config.publicUrl,
  timeZone: config.timeZone,
  linkSecret: config.mail.linkSecret,
});

// The mailer (mailer.ts): every minute, what is due. Off unless MAIL_TRANSPORT says otherwise.
const m = config.mail;
const transport: Transport | null =
  m.transport === 'tem'
    ? temTransport({
        secretKey: m.temSecretKey,
        projectId: m.temProjectId,
        region: m.temRegion,
        from: m.from,
        replyTo: m.replyTo,
      })
    : m.transport === 'log'
      ? logTransport()
      : null;
if (transport) {
  const mailer = createMailer({
    db,
    transport,
    publicUrl: config.publicUrl,
    timeZone: config.timeZone,
    linkSecret: m.linkSecret,
    mailHour: m.hour,
    schrijver: m.openingKey ? claudeSchrijver(m.openingKey) : undefined,
  });
  const tick = () => mailer.tick(new Date()).catch((err) => console.error('[mail]', err));
  setInterval(tick, 60_000).unref();
  setTimeout(tick, 5_000).unref();
  console.log(`mail via ${m.transport}, herinneringen vanaf ${m.hour}:00 (${config.timeZone})`);
} else console.warn('MAIL_TRANSPORT staat uit: er gaat geen mail weg');

const vertaal = ollamaVertaler(
  process.env.SAMEN_OLLAMA_URL ?? 'http://127.0.0.1:11434',
  process.env.SAMEN_VERTAALMODEL ?? 'qwen2.5:7b',
);
async function vertaalronde() {
  try {
    await verwerkVertaling(db, vertaal, config.publicUrl);
  } catch {
    console.error('[vertaling] wachtrij niet bereikbaar');
  } finally {
    setTimeout(vertaalronde, 2000).unref();
  }
}
setTimeout(vertaalronde, 2000).unref();

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`dreamkit-camp op http://${info.address}:${info.port} (${config.dbPath})`);
});
