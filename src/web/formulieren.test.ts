// Every form in the app, sent the way a browser sends it (SAM-169): each field, per button and
// per choice, as a deelnemer, a beheerder and the eigenaar. No form may send a field that its API
// route does not know. That broke "Vraag aan Jaap" for three days while every test was green
// (SAM-159).
//
// The test finds the forms itself. It walks the links from the start page, and after each form
// it reads the page that comes back, so the confirmation after "Publiceren" and the edit form
// under a fresh comment count too. A new POST route that no form reaches fails the test until it
// is reachable from the fixture or stands in OVERGESLAGEN with its reason.
//
// What it leaves out, and why:
// - OVERGESLAGEN: routes that no form of ours sends;
// - the recovery button on a new page (`herstel` on /p/:slug/nieuw): it takes two windows with
//   the same unsaved page; the button itself is sent here from /b/:id/bewerken and /c/:id;
// - values a script fills in, such as the positions of mentions: the browser proofs do that;
// - a field the web route drops before it asks the API: nothing refuses it, so nothing shows.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { z } from 'zod';
import { VERZOEK_TYPES } from '../domein/verzoeken.ts';
import { signLink } from '../mail/maillinks.ts';
import { all, tx, type Db } from '../opslag/db.ts';
import { LINK_SECRET, PUBLIC_URL, webPages } from '../testing.ts';
import { sha256 } from '../toegang/project-tokens.ts';

/** POST routes no form of ours sends, with the reason. */
const OVERGESLAGEN: Record<string, string> = {
  '/oauth/token': 'Claude roept deze route zelf aan om een code in te wisselen; geen formulier',
};

const ROLLEN = ['deelnemer', 'beheerder', 'eigenaar'] as const;
type Rol = (typeof ROLLEN)[number];

// ---------------------------------------------------------------- a form, read from the HTML

type Veld = {
  naam: string;
  soort: 'tekst' | 'vink' | 'keuze' | 'bestand';
  /** As the page shows it, and with every empty field filled in. */
  leeg: string[];
  vol: string[];
  /** A radio group or a select: everything one can pick. */
  opties: string[];
};
type Knop = { naam?: string; waarde: string; actie?: string; multipart: boolean };
type Formulier = { sleutel: string; actie: string; velden: Veld[]; knoppen: Knop[] };
type Keuze = { knop: number; leeg?: true; veld?: string; waarde?: string };

const QUOTE = 'Een zin om te citeren.';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

const tekstVan = (s: string) =>
  s
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
const attribuut = (tag: string, naam: string) => {
  const waarde = tag.match(new RegExp(`\\s${naam}="([^"]*)"`))?.[1];
  return waarde === undefined ? undefined : tekstVan(waarde);
};
const heeft = (tag: string, naam: string) =>
  new RegExp(`\\s${naam}(?=[\\s=/>])`).test(tag.replace(/"[^"]*"/g, '""'));

/** `/t/1a2b3c4/reacties/7/bewerken?x=1` as `/t/:/reacties/:/bewerken`. */
const routeVan = (pad: string) =>
  pad
    .replace(/[?#].*$/, '')
    .replace(/^\/p\/[^/]+/, '/p/:')
    .replace(/\/([a-f0-9]{7}|[a-f0-9]{8}-[a-f0-9-]{27}|\d+)(?=\/|$)/g, '/:');

/** `status=open`, and `herstel=…` for a button whose value holds ids. */
const knopnaam = ({ naam = '', waarde }: Knop) =>
  `${naam}=${/^[a-z]*$/.test(waarde) ? waarde : '…'}`;

/** What a person could type in an empty field. */
function ingevuld(tag: string, naam: string): string {
  const type = attribuut(tag, 'type');
  if (naam === 'citaat') return QUOTE;
  if (type === 'date') return attribuut(tag, 'min') ?? '2026-12-22';
  return type === 'url' ? 'https://example.org/proef' : 'Proef';
}

function formulieren(html: string, pad: string): Formulier[] {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].flatMap(([heel, , binnen]) => {
    const kop = heel.slice(0, heel.indexOf('>') + 1);
    if (attribuut(kop, 'method')?.toLowerCase() !== 'post') return [];
    // A field or button elsewhere on the page can belong to this form by its id.
    const id = attribuut(kop, 'id');
    const buiten = id
      ? [...html.matchAll(/<(?:input|button)\b[^>]*>/g)]
          .map(([tag]) => tag)
          .filter((tag) => attribuut(tag, 'form') === id)
          .join('')
      : '';
    const velden = new Map<string, Veld>();
    const veld = (naam: string, soort: Veld['soort']) => {
      if (!velden.has(naam)) velden.set(naam, { naam, soort, leeg: [], vol: [], opties: [] });
      return velden.get(naam)!;
    };
    const knoppen: Knop[] = [];
    const multipart = (tag: string) => /multipart/.test(tag);
    for (const [tag, soort, inhoud = ''] of (binnen + buiten).matchAll(
      /<(input|button|textarea|select)\b[^>]*>(?:(?<=<textarea\b[^>]*>)([\s\S]*?)<\/textarea>|(?<=<select\b[^>]*>)([\s\S]*?)<\/select>)?/g,
    )) {
      const begin = tag.slice(0, tag.indexOf('>') + 1);
      const naam = attribuut(begin, 'name');
      const type = attribuut(begin, 'type') ?? (soort === 'button' ? 'submit' : 'text');
      if (heeft(begin, 'disabled')) continue;
      if (soort === 'button') {
        if (type === 'submit')
          knoppen.push({
            naam,
            waarde: attribuut(begin, 'value') ?? '',
            actie: attribuut(begin, 'formaction'),
            multipart: multipart(kop) || multipart(begin),
          });
        continue;
      }
      if (!naam) continue;
      const waarde = attribuut(begin, 'value');
      if (soort === 'select') {
        const v = veld(naam, 'keuze');
        const opties = [...tag.matchAll(/<option\b[^>]*>/g)].map(([o]) => o);
        v.opties.push(...opties.map((o) => attribuut(o, 'value') ?? ''));
        const gekozen = opties.find((o) => heeft(o, 'selected')) ?? opties[0];
        if (gekozen && !heeft(begin, 'multiple'))
          v.leeg = v.vol = [attribuut(gekozen, 'value') ?? ''];
      } else if (type === 'radio') {
        const v = veld(naam, 'keuze');
        v.opties.push(waarde ?? 'on');
        if (heeft(begin, 'checked') || !v.leeg.length) v.leeg = v.vol = [waarde ?? 'on'];
      } else if (type === 'checkbox') {
        const v = veld(naam, 'vink');
        v.vol.push(waarde ?? 'on');
        if (heeft(begin, 'checked')) v.leeg.push(waarde ?? 'on');
      } else if (type === 'file') {
        const v = veld(naam, 'bestand');
        v.vol = [naam];
        v.leeg = heeft(begin, 'required') ? [naam] : [];
      } else {
        const v = veld(naam, 'tekst');
        // The HTML parser drops the first line break in a text area.
        const nu = soort === 'textarea' ? tekstVan(inhoud).replace(/^\n/, '') : (waarde ?? '');
        const gevuld = nu || (type === 'hidden' ? '' : ingevuld(begin, naam));
        v.vol.push(gevuld);
        v.leeg.push(heeft(begin, 'required') ? gevuld : nu);
      }
    }
    if (!knoppen.length) knoppen.push({ waarde: '', multipart: multipart(kop) });
    const actie = attribuut(kop, 'action') ?? pad;
    // A word tells two forms of one route apart (`type`: nieuw or anders), an id does not.
    const sleutel = [
      routeVan(actie),
      [...velden.values()].map((v) => v.naam + (v.naam === 'type' ? `=${v.leeg}` : '')).sort(),
      knoppen.map((k) => `${knopnaam(k)}${k.actie ? '>' + routeVan(k.actie) : ''}`),
    ].join(' ');
    return [{ sleutel, actie, velden: [...velden.values()], knoppen }];
  });
}

/** Every way to send this form: each button, and with each button each other choice. */
function keuzes(f: Formulier): Keuze[] {
  return f.knoppen.flatMap((_, knop) => [
    { knop },
    { knop, leeg: true as const },
    ...f.velden.flatMap((v) =>
      v.soort === 'keuze' ? v.opties.map((waarde) => ({ knop, veld: v.naam, waarde })) : [],
    ),
  ]);
}

// ------------------------------------------------------------------ the app with something in it

/**
 * Remember what the database holds now; the function that comes back puts it there again. A few
 * milliseconds, where a new app with its keys and logins takes fifty.
 */
function beginstand(db: Db) {
  const namen = (type: string) =>
    all(db, 'SELECT name, sql FROM sqlite_master WHERE type = ?', type).map((r) => ({
      naam: String(r.name),
      sql: String(r.sql),
    }));
  const tabellen = namen('table').map(({ naam }) => `"${naam}"`);
  const triggers = namen('trigger');
  db.exec("ATTACH ':memory:' AS begin");
  for (const tabel of tabellen)
    db.exec(`CREATE TABLE begin.${kopie(tabel)} AS SELECT * FROM main.${tabel}`);
  return () => {
    db.exec('PRAGMA foreign_keys = OFF');
    // The triggers would count each row put back as a change.
    tx(db, () => {
      for (const { naam } of triggers) db.exec(`DROP TRIGGER "${naam}"`);
      for (const tabel of tabellen)
        db.exec(
          `DELETE FROM main.${tabel}; INSERT INTO main.${tabel} SELECT * FROM begin.${kopie(tabel)}`,
        );
      for (const { sql } of triggers) db.exec(sql);
    });
    db.exec('PRAGMA foreign_keys = ON');
  };
}
/** SQLite keeps names that start with `sqlite_` for itself. */
const kopie = (tabel: string) => tabel.replace('"', '"k_');

/** An app where each of the forms has something to work on, and a browser for this role. */
async function wereld(rol: Rol, gerichtDelen: boolean) {
  const t = await webPages({ gerichtDelen });
  const { ids, people } = t;
  const goed = async (antwoord: Promise<{ status: number; body: any }>) => {
    const res = await antwoord;
    assert.ok(res.status < 300, JSON.stringify(res.body));
    return res.body;
  };
  const eigenaar = rol === 'eigenaar' ? people.beheerderA : people.deelnemerB;
  await goed(t.owner('PATCH', `/v1/personen/${eigenaar.id}`, { eigenaar: true }));
  const [wie, ander, alsWie] =
    rol === 'deelnemer'
      ? [people.deelnemerA, people.beheerderA, t.asDeelnemerA]
      : [people.beheerderA, people.deelnemerA, t.asBeheerderA];

  // A page with text to quote, an earlier version and a conversation on a passage.
  const pagina = `/v1/paginas/${ids.gepubliceerdA}`;
  const { gewijzigd } = await goed(t.owner('PATCH', pagina, { tekst: QUOTE }));
  const passage = await goed(
    t.asDeelnemerA('POST', `${pagina}/passages`, {
      tekst: 'Klopt dit?',
      citaat: QUOTE,
      versie: gewijzigd,
      vermeldingen: [],
    }),
  );
  // A comment an agent prepared for the eigenaar: under a task, a page and in the conversation.
  for (const pad of [
    `/v1/taken/${ids.taakA}/reacties`,
    `${pagina}/reacties`,
    `${pagina}/passages/${passage.id}/reacties`,
  ])
    await goed(
      t.owner('POST', pad, { tekst: 'Klaargezet', concept: true }, { 'x-samen-agent': 'claude' }),
    );
  // A task with a request for more time, and one the deelnemer gave himself.
  const uitstel = await goed(
    t.owner('POST', '/v1/taken', {
      project: 'a',
      titel: 'Taak met uitstelverzoek',
      deadline: '2026-12-10',
      toegewezen_aan: people.deelnemerA.id,
    }),
  );
  await goed(
    t.asDeelnemerA('POST', `/v1/taken/${uitstel.id}/uitstel`, {
      deadline: '2026-12-20',
      tekst: 'Het onderzoek loopt nog.',
    }),
  );
  await goed(t.asDeelnemerA('POST', '/v1/taken', { project: 'a', titel: 'Eigen taak' }));
  // A request with a summary to confirm.
  const verzoek = await goed(
    t.asDeelnemerA('POST', '/v1/paginas', {
      project: 'a',
      soort: 'verzoek',
      titel: 'Hoe werkt dit?',
      verzoek: { type: 'vraag' },
    }),
  );
  await goed(
    t.asBeheerderA('POST', `/v1/paginas/${verzoek.id}/samenvatting`, { tekst: 'Uitleg nodig.' }),
  );
  // Texts that name a reader, so that sharing offers to send a message: a page in concept and two
  // private ones, of which one is shared already. And an edit that began before the page changed.
  const voorAnder = `${QUOTE} Voor [@${ander.naam}](#persoon-${ander.id}).`;
  await goed(t.owner('PATCH', `/v1/paginas/${ids.conceptA}`, { tekst: voorAnder }));
  const concept = () =>
    goed(
      alsWie('POST', '/v1/persoonlijke-concepten', {
        project: 'a',
        soort: 'notitie',
        titel: 'Persoonlijk concept',
        tekst: voorAnder,
      }),
    );
  await concept();
  const gedeeld = await concept();
  await goed(
    alsWie('POST', `/v1/persoonlijke-concepten/${gedeeld.id}/delen`, {
      revisie: 1,
      ...(gerichtDelen && { publiek: { modus: 'project' } }),
    }),
  );
  const ingehaald = await goed(
    alsWie('POST', '/v1/paginas', {
      project: 'a',
      soort: 'notitie',
      titel: 'Ingehaald',
      status: 'gepubliceerd',
    }),
  );
  await goed(
    alsWie('POST', '/v1/werkversies', {
      id: randomUUID(),
      project: 'a',
      bron: ingehaald.id,
      basis: ingehaald.gewijzigd,
      soort: 'notitie',
      titel: 'Ingehaald',
      tekst: 'Mijn versie',
      klaar_als: '',
      revisie: 0,
      verzoek: randomUUID(),
    }),
  );
  t.at('2026-12-03T09:05:00.000Z');
  await goed(alsWie('PATCH', `/v1/paginas/${ingehaald.id}`, { tekst: `${QUOTE} Andere versie.` }));
  // Mail paused and stopped, so Mailinstellingen offers to start both again; the links from a
  // mail are for the other one, who still gets it.
  await goed(
    t.owner('PATCH', `/v1/personen/${wie.id}`, { snooze_tot: '2026-12-20', afgemeld: true }),
  );

  const link = (doel: 'pauzeren' | 'afmelden') =>
    `/m/${doel}?t=${encodeURIComponent(signLink(LINK_SECRET, doel, ander.id, t.now()))}`;
  const claude = new URLSearchParams({
    resource: `${PUBLIC_URL}/mcp`,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    client_id: 'camp-claude',
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: sha256('x'.repeat(48)).toString('base64url'),
  });
  const cookie = rol === 'deelnemer' ? t.cookies.deelnemerA : t.cookies.beheerderA;
  /** One request, redirects within the app followed: the page one ends up on. */
  const ga = async (pad: string, init?: RequestInit): Promise<Scherm> => {
    const res = await t.app.request(pad, {
      ...init,
      headers: { ...init?.headers, cookie, ...(init && { origin: PUBLIC_URL }) },
    });
    const naar = res.headers.get('location');
    const html = await res.text();
    if (!naar) return { status: res.status, pad, html };
    if (naar.startsWith('/auth/')) return { status: 401, pad: naar, html };
    return naar.startsWith('/')
      ? ga(naar.replace(/#.*/, ''))
      : { status: res.status, pad: naar, html };
  };
  return {
    ga,
    terug: beginstand(t.db),
    routes: t.app.routes,
    /** Pages that no link on another page leads to. */
    ingangen: [
      // First, or another page stands for this kind of form: the order of a list hangs on random ids.
      `/b/${ids.conceptA}/bewerken`,
      '/',
      '/meldingen',
      `/c/${gedeeld.id}`,
      ...VERZOEK_TYPES.map((type) => `/p/a/verzoeken/nieuw?type=${type}`),
      link('pauzeren'),
      link('afmelden'),
      `/oauth/authorize?${claude}`,
    ],
  };
}
type Wereld = Awaited<ReturnType<typeof wereld>>;
type Scherm = { status: number; pad: string; html: string };

function verstuur(w: Wereld, f: Formulier, keuze: Keuze): Promise<Scherm> {
  const knop = f.knoppen[keuze.knop]!;
  type Deel = [string, string | File];
  const inhoud = f.velden.flatMap((v): Deel[] => {
    const waarden = keuze.veld === v.naam ? [keuze.waarde!] : keuze.leeg ? v.leeg : v.vol;
    if (v.soort !== 'bestand') return waarden.map((x) => [v.naam, x]);
    // Without multipart a browser sends only the name of a file.
    if (!knop.multipart) return [[v.naam, waarden.length ? 'proef.png' : '']];
    if (!waarden.length) return [[v.naam, new File([], '')]];
    return [
      v.naam === 'pdf'
        ? [v.naam, new File(['%PDF-1.7\n'], 'proef.pdf', { type: 'application/pdf' })]
        : [v.naam, new File([PNG], 'proef.png', { type: 'image/png' })],
    ];
  });
  if (knop.naam) inhoud.push([knop.naam, knop.waarde]);
  const body = knop.multipart ? new FormData() : new URLSearchParams();
  for (const [naam, waarde] of inhoud) body.append(naam, waarde as string);
  return w.ga(knop.actie ?? f.actie, { method: 'POST', body });
}

// ------------------------------------------------------------------------------------- the walk

/** One form to send. `actie` picks it on a page with more of the same kind. */
type Stap = { sleutel: string; actie: string; keuze: Keuze };
/** A form on the page where `stappen` end, starting at the address `ingang`. */
type Werk = { ingang: string; stappen: Stap[]; formulier: Formulier };

test('every form sends only fields its API route knows, per button and per choice', async () => {
  // Every schema reports here what it refuses, also when the page shows another reason or none.
  const onbekend = new Set<string>();
  const { customError } = z.config();
  z.config({
    customError: (issue) => {
      if (issue.code === 'unrecognized_keys') onbekend.add(issue.keys.join(', '));
      return customError?.(issue);
    },
  });
  const fouten = new Set<string>();
  const gelukt = new Set<string>();
  const geweigerd = new Map<string, string>();
  let routes: Wereld['routes'] = [];

  for (const gerichtDelen of [false, true])
    for (const rol of ROLLEN) {
      const w = await wereld(rol, gerichtDelen);
      routes = w.routes;
      const gezien = new Set<string>();
      const werk: Werk[] = [];
      const ontdek = (scherm: Scherm, ingang: string, stappen: Stap[]) => {
        for (const formulier of formulieren(scherm.html, scherm.pad)) {
          if (gezien.has(formulier.sleutel)) continue;
          gezien.add(formulier.sleutel);
          werk.push({ ingang, stappen, formulier });
        }
      };
      const paden = new Set(w.ingangen);
      // A Set hands out what is added while the loop runs.
      for (const pad of paden) {
        const scherm = await w.ga(pad);
        ontdek(scherm, pad, []);
        for (const [, href] of scherm.html.matchAll(/<a\b[^>]*\shref="(\/[^"#]*)/g))
          if (!/^\/auth\/|\/bijlagen\/|\/afbeelding/.test(href!)) paden.add(tekstVan(href!));
      }

      // `werk` grows while the loop runs: a form on the page that comes back joins the queue.
      for (const { ingang, stappen, formulier } of werk)
        for (const keuze of keuzes(formulier)) {
          const knop = formulier.knoppen[keuze.knop]!;
          const route = routeVan(knop.actie ?? formulier.actie);
          const naam = `${route} [${knopnaam(knop)}]`;
          const pad = [...stappen, { sleutel: formulier.sleutel, actie: formulier.actie, keuze }];
          // Always from the same start, so no form depends on what an earlier one left behind.
          w.terug();
          onbekend.clear();
          let scherm = await w.ga(ingang);
          for (const stap of pad) {
            const zelfde = formulieren(scherm.html, scherm.pad).filter(
              (f) => f.sleutel === stap.sleutel,
            );
            const f = zelfde.find((f) => f.actie === stap.actie) ?? zelfde[0];
            assert.ok(f, `${rol}: ${stap.sleutel} staat niet meer op ${scherm.pad}`);
            scherm = await verstuur(w, f, stap.keuze);
          }
          for (const velden of onbekend)
            fouten.add(`${rol}: ${naam} stuurt een veld dat de API niet kent: ${velden}`);
          if (scherm.status >= 400) {
            geweigerd.set(naam, `${rol}: ${scherm.status}`);
            continue;
          }
          gelukt.add(naam);
          ontdek(scherm, ingang, pad);
        }
    }

  assert.deepEqual([...fouten], []);
  // A button the app always refuses proves nothing about its fields.
  assert.deepEqual(
    [...geweigerd].filter(([naam]) => !gelukt.has(naam)),
    [],
  );
  const geraakt = new Set([...gelukt].map((naam) => naam.replace(/ \[.*/, '')));
  const posts = new Set(
    routes
      .filter(({ method, path }) => method === 'POST' && !path.startsWith('/v1/'))
      .map(({ path }) => path),
  );
  assert.deepEqual(
    [...posts].filter((path) => !geraakt.has(path.replace(/:\w+/g, ':'))).sort(),
    Object.keys(OVERGESLAGEN).sort(),
    'een route zonder formulier hoort met reden in OVERGESLAGEN, en een geraakte route niet',
  );
});
