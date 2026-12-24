import { html } from 'hono/html';
import type { Context } from 'hono';
import type { Answer, Html, Person } from './web.ts';
import type { kopijVoor } from '../taal/kopij.ts';
import {
  nieuwVerzoekFormulier,
  verzoekBevestiging,
  verzoekInvoer,
  verzoekType,
} from './verzoeken.ts';
import { formulierIds, leesPubliek, publiekFormulier } from './publiek-formulier.ts';
import type { Publiek } from '../domein/publiek.ts';

type Deps = {
  ask: (p: Person, method: string, path: string, json?: unknown) => Promise<Answer>;
  kopij: ReturnType<typeof kopijVoor>;
  field: (form: Record<string, unknown>, name: string) => string | undefined;
  scherm: (
    c: Context,
    me: Person,
    slug: string,
    titel: string,
    inhoud: () => Html | Promise<Html>,
    status?: number,
  ) => Promise<Response>;
  antwoordFout: (res: Answer) => string;
  loggedOut: (c: Context, terug: string) => Response | Promise<Response>;
  notFoundPage: (c: Context, me: Person) => Response | Promise<Response>;
};

export async function schrijfVerzoek(
  c: Context,
  r: { me: Person; value: string; form: Record<string, unknown> },
  deps: Deps,
) {
  const { ask, kopij, field, scherm, antwoordFout, loggedOut, notFoundPage } = deps;
  const tekst = kopij.tekst;
  const pad = `/p/${r.value}/verzoeken/nieuw`;
  const soort = field(r.form, 'type');
  const type = verzoekType(soort);
  const invoer = Object.fromEntries(
    [
      'type',
      'titel',
      'klaar_als',
      'doel',
      'nu',
      'wie',
      'frequentie',
      'datum',
      'reden',
      'tekst',
      'plek',
    ].map((naam) => [naam, field(r.form, naam)]),
  );
  const project = await ask(r.me, 'GET', `/projecten/${r.value}`);
  if (project.status === 401) return loggedOut(c, pad);
  if (project.status !== 200) return notFoundPage(c, r.me);
  const delen = field(r.form, 'delen');
  const nieuwScherm = (fout?: { fout: string; veld?: string }, status = 200) =>
    scherm(
      c,
      r.me,
      r.value,
      tekst('newRequest'),
      () => nieuwVerzoekFormulier(kopij, pad, soort, invoer, fout),
      status,
    );
  if (!type) return nieuwScherm({ fout: tekst('validationRefusal') }, 422);
  if (delen === 'annuleren') return nieuwScherm();
  let publiek: Publiek | undefined;
  if (project.body.gerichtDelen) {
    if (delen === 'lezers' || delen === 'bevestigd')
      publiek = leesPubliek(r.form, project.body.leden, r.me.persoon);
    if (delen !== 'bevestigd' || !publiek) {
      const keuze = delen === 'lezers' ? publiek : undefined;
      return scherm(
        c,
        r.me,
        r.value,
        tekst('newRequest'),
        () =>
          html`<h2 class="deel-titel">${tekst('shareDestination', project.body.naam)}</h2>
            <p class="hint">${tekst('editorPrivate')}</p>
            ${verzoekBevestiging(tekst, verzoekInvoer(type, invoer))}
            ${publiekFormulier({ actie: pad, invoer: { ...invoer, deelactie: field(r.form, 'deelactie') ?? crypto.randomUUID() }, leden: project.body.leden, persoon: r.me.persoon, keuze, fout: (delen === 'lezers' || delen === 'bevestigd') && !publiek }, tekst)}`,
      );
    }
  } else if (delen) return nieuwScherm({ fout: tekst('workShareUnavailable') }, 409);
  const res = await ask(r.me, 'POST', '/paginas', {
    project: r.value,
    soort: 'verzoek',
    status: 'gepubliceerd',
    ...verzoekInvoer(type, invoer),
    ...(publiek && {
      publiek,
      bericht_aan: formulierIds(r.form.bericht_aan),
      deelactie: field(r.form, 'deelactie'),
    }),
  });
  if (res.status === 201) return c.redirect(`/b/${res.body.id}`, 303);
  if (res.status === 401) return loggedOut(c, pad);
  if (res.status === 404) return notFoundPage(c, r.me);
  return nieuwScherm({ fout: antwoordFout(res), veld: res.veld }, res.status);
}
