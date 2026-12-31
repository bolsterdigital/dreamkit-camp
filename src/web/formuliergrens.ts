import { bodyLimit } from 'hono/body-limit';
import type { Context } from 'hono';
import { html } from 'hono/html';
import type { kopijVoor, KopijSleutel } from '../taal/kopij.ts';
import type { Html, Person } from './web.ts';
import { werkUuid } from './werkidentiteit.ts';

export const MAX_FORM_BYTES = 1024 * 1024;

type Deps = {
  huidigePersoon: () => Person | null;
  layout: (
    c: Context,
    title: string,
    me: Person | null,
    body: Html,
    status: number,
  ) => Promise<Response>;
  tekstVoor: ReturnType<typeof kopijVoor>['tekst'];
  publicUrl: string;
};

// A normal URL-encoded editor form can cross the byte limit even though both
// text fields fit. Discard such a body before answering so a browser still
// sending it can receive the 422 reliably. The rejected data is never parsed
// or buffered, and the extra work is bounded by size and time.
async function wachtOpGeweigerdFormulier(c: Context, maxSize: number) {
  const body = c.req.raw.body;
  const bytes = Number(c.req.header('Content-Length'));
  if (
    !body ||
    body.locked ||
    !c.req.header('Content-Type')?.startsWith('application/x-www-form-urlencoded') ||
    !Number.isSafeInteger(bytes) ||
    bytes <= maxSize ||
    bytes > 2 * maxSize
  )
    return false;
  const reader = body.getReader();
  let gelezen = 0;
  const timer = setTimeout(() => void reader.cancel().catch(() => {}), 5000);
  try {
    while (gelezen <= bytes) {
      const { value, done } = await reader.read();
      if (done) return gelezen === bytes;
      gelezen += value.byteLength;
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

export function formuliergrens({ layout, huidigePersoon, tekstVoor, publicUrl }: Deps) {
  return (maxSize: number, bericht: KopijSleutel = 'textTooLarge') =>
    bodyLimit({
      maxSize,
      onError: async (c) => {
        const ontvangen = await wachtOpGeweigerdFormulier(c, maxSize);
        // If a rejected background request could not be drained, prevent the
        // next save from reusing that connection. Native navigation uses the
        // server adapter's regular incoming-request cleanup.
        if (!ontvangen && c.req.header('Accept') === 'application/json')
          c.header('Connection', 'close');
        const me = huidigePersoon();
        // The rejected form cannot be parsed. Offer an ordinary authorized GET
        // to the editor, with only the work ID from its URL as a hint.
        const pad = c.req.path;
        let terug = /^\/p\/[a-z0-9][a-z0-9-]{0,62}\/(nieuw|voorbeeld)$/.test(pad)
          ? pad.replace(/\/voorbeeld$/, '/nieuw')
          : /^\/b\/[a-f0-9]{7}\/(bewerken|voorbeeld)$/.test(pad)
            ? pad.replace(/\/voorbeeld$/, '/bewerken')
            : /^\/c\/[a-f0-9]{7}$/.test(pad)
              ? pad
              : undefined;
        if (terug) {
          let werk = c.req.query('werk');
          let werkbewijs = c.req.query('werkbewijs');
          try {
            const verwijzer = new URL(c.req.header('Referer') ?? publicUrl);
            if (!werk && verwijzer.pathname === terug) {
              werk = verwijzer.searchParams.get('werk') ?? undefined;
              werkbewijs = verwijzer.searchParams.get('werkbewijs') ?? undefined;
            }
          } catch {
            // An invalid Referer supplies no work ID.
          }
          if (werk && werkUuid.test(werk))
            terug +=
              '?' +
              new URLSearchParams({
                werk,
                ...(werkbewijs && /^[A-Za-z0-9_-]{43}$/.test(werkbewijs) && { werkbewijs }),
              });
        }
        return layout(
          c,
          tekstVoor('tooLarge'),
          me,
          html`<h1 class="dreamkit-title">${tekstVoor('tooLarge')}</h1>
            <p>${tekstVoor(bericht)}</p>
            ${
              terug
                ? html`<p>${tekstVoor('workFormBack')}</p>
                    <p><a href="${terug}">${tekstVoor('workFormReopen')}</a></p>`
                : ''
            }`,
          422,
        );
      },
    });
}
