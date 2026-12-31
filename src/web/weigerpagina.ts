import { html } from 'hono/html';
import type { Context } from 'hono';
import { kaleKopbalk, weigerkaart } from './kopbalk.ts';
import { stijlVersie } from './stijl.ts';

/**
 * A refusal outside the pages (the login callback) as a page: same look and headers as the
 * pages, the API's one line as the text, and a way back.
 */
export function refusalPage(c: Context, status: number, message: string) {
  const titel = status === 403 ? 'Geen toegang' : 'Inloggen mislukt';
  const tekst = message.charAt(0).toUpperCase() + message.slice(1) + '.';
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('Cache-Control', 'no-store');
  return c.html(
    html`<!doctype html>
      <html lang="nl">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="robots" content="noindex, nofollow" />
          <title>${titel} · Camp</title>
          <link rel="stylesheet" href="/stijl.css?v=${stijlVersie()}" />
          <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        </head>
        <body>
          ${kaleKopbalk('nl')}
          <main>${weigerkaart(titel, tekst)}</main>
        </body>
      </html>`,
    status as 401 | 403,
  );
}
