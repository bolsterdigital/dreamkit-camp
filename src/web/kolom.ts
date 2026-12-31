// The left column (SAM-163): the start page, the person's projects and the settings. Under the
// project of the page that is open come only Verzoeken and that page itself; the full list of
// pages is on the project page.
//
// Everything is read through the access layer, as the person. So the column never names a
// project, page or draft that this person would not get to see.
import { html } from 'hono/html';
import type { Context } from 'hono';
import type { kopijVoor } from '../taal/kopij.ts';
import type { Answer, Html, Person } from './web.ts';

type Json = any;
type Ask = (p: Person, method: string, path: string, json?: unknown) => Promise<Answer>;

/** Where the open page is: its project, and what is open there. */
type Plek = { project?: string; open?: { href: string; titel: string } };

/** The API's read route per kind of page address, and whether the page itself gets a row. */
const BRON: Record<string, [pad: string, eigenRij: boolean]> = {
  b: ['/paginas/', true],
  c: ['/persoonlijke-concepten/', true],
  t: ['/taken/', false],
  w: ['/werkversies/', false],
};

async function plekVan(ask: Ask, me: Person, path: string): Promise<Plek> {
  const [, soort = '', id = ''] = /^\/([bcptw])\/([^/]+)/.exec(path) ?? [];
  if (soort === 'p') return { project: id };
  const bron = BRON[soort];
  if (!bron) return {};
  const antwoord = await ask(me, 'GET', bron[0] + encodeURIComponent(id));
  if (antwoord.status !== 200) return {};
  const { project, titel } = antwoord.body as Json;
  return { project, ...(bron[1] && { open: { href: `/${soort}/${id}`, titel } }) };
}

type Rij = 'page' | 'location' | undefined;
export type Instellingen = { pad: string; stand: Rij };

export async function linkerkolom(
  c: Context,
  me: Person,
  {
    ask,
    tekstVoor,
    instellingen,
  }: {
    ask: Ask;
    tekstVoor: ReturnType<typeof kopijVoor>['tekst'];
    instellingen: Instellingen;
  },
): Promise<Html> {
  const { path } = c.req;
  // The active projects of the start page, and an archived one only while you are in it.
  const [antwoord, plek] = await Promise.all([
    ask(me, 'GET', '/projecten?alle=1'),
    plekVan(ask, me, path),
  ]);
  const projecten = ((antwoord.status === 200 ? antwoord.body : []) as Json[]).filter(
    (p) => p.status === 'actief' || p.slug === plek.project,
  );
  const rij = (href: string, titel: string, stand?: Rij) =>
    html`<li>
      <a class="dreamkit-column__row" href="${href}" ${stand ? html`aria-current="${stand}"` : ''}
        >${titel}</a
      >
    </li>`;
  const projectRij = (p: Json) => {
    const pad = `/p/${p.slug}`;
    if (p.slug !== plek.project) return rij(pad, p.naam);
    const verzoeken = `${pad}/verzoeken`;
    const inVerzoeken = path === verzoeken || path.startsWith(verzoeken + '/');
    return html`${rij(pad, p.naam, path === pad ? 'page' : plek.open || inVerzoeken ? undefined : 'location')}
      <li>
        <div class="dreamkit-column__sub">
          <ul role="list" aria-label="${p.naam}">
            ${
              plek.open
                ? rij(
                    plek.open.href,
                    plek.open.titel || tekstVoor('workUntitled'),
                    path === plek.open.href ? 'page' : 'location',
                  )
                : ''
            }
            ${rij(verzoeken, tekstVoor('requests'), path === verzoeken ? 'page' : inVerzoeken ? 'location' : undefined)}
          </ul>
        </div>
      </li>`;
  };
  const groep = (id: string, titel: string, rijen: Html | Html[]) =>
    html`<div class="dreamkit-column__group">
      <p class="dreamkit-column__title" id="${id}">${titel}</p>
      <ul role="list" aria-labelledby="${id}">
        ${rijen}
      </ul>
    </div>`;
  return html`<nav class="dreamkit-column" id="kolom" aria-label="${tekstVoor('campMenu')}">
    <div class="dreamkit-column__group">
      <ul role="list">
        ${rij('/', tekstVoor('dashboard'), path === '/' ? 'page' : undefined)}
      </ul>
    </div>
    ${projecten.length ? groep('kolom-projecten', tekstVoor('columnProjects'), projecten.map(projectRij)) : ''}
    ${groep(
      'kolom-account',
      tekstVoor('account'),
      rij(instellingen.pad, tekstVoor('settings'), instellingen.stand),
    )}
  </nav>`;
}
