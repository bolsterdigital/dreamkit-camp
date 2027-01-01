// What the left column, the bar and the sign-in card say, per person (SAM-163).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PUBLIC_URL, twoProjects } from '../testing.ts';

type Proef = Awaited<ReturnType<typeof twoProjects>>;

async function pagina(t: Proef, wie: keyof Proef['cookies'] | null, pad: string) {
  const headers = wie ? { cookie: t.cookies[wie] } : undefined;
  const res = await t.app.request(PUBLIC_URL + pad, { headers });
  return { status: res.status, html: await res.text() };
}

/** The rows of the column: address, label and whether you are there. */
function rijen(html: string) {
  const [, kolom = ''] = /<nav class="dreamkit-column"[^>]*>(.*?)<\/nav>/s.exec(html) ?? [];
  return [...kolom.matchAll(/<a class="dreamkit-column__row"([^>]*)>([^<]*)</g)].map((m) => ({
    pad: /href="([^"]*)"/.exec(m[1]!)![1]!,
    titel: m[2]!.trim(),
    stand: /aria-current="([^"]*)"/.exec(m[1]!)?.[1],
  }));
}
const paden = (html: string) => rijen(html).map((r) => r.pad);
const hier = (html: string) => rijen(html).filter((r) => r.stand);

test('the column lists only your own projects and marks where you are', async () => {
  const t = await twoProjects();
  const start = await pagina(t, 'deelnemerA', '/');
  assert.deepEqual(paden(start.html), ['/', '/p/a', '/instellingen']);
  assert.deepEqual(
    hier(start.html).map((r) => [r.pad, r.stand]),
    [['/', 'page']],
  );

  const { gepubliceerdA, taakA } = t.ids;
  const open = await pagina(t, 'deelnemerA', '/b/' + gepubliceerdA);
  assert.equal(open.status, 200);
  assert.deepEqual(paden(open.html), [
    '/',
    '/p/a',
    '/b/' + gepubliceerdA,
    '/p/a/verzoeken',
    '/instellingen',
  ]);
  assert.deepEqual(
    hier(open.html).map((r) => [r.pad, r.stand]),
    [['/b/' + gepubliceerdA, 'page']],
  );

  // A task has no row of its own: its project is marked as the place it is in.
  const taak = await pagina(t, 'deelnemerA', '/t/' + taakA);
  assert.deepEqual(
    hier(taak.html).map((r) => [r.pad, r.stand]),
    [['/p/a', 'location']],
  );
});

test('a refused page names no project or title in the column, the same as an unknown one', async () => {
  const t = await twoProjects();
  const { conceptA, paginaB } = t.ids;
  const zonder = async (id: string) => {
    const { status, html } = await pagina(t, 'deelnemerA', '/b/' + id);
    assert.equal(status, 404);
    return rijen(html);
  };
  const onbekend = await zonder('0000000');
  assert.deepEqual(
    onbekend.map((r) => r.pad),
    ['/', '/p/a', '/instellingen'],
  );
  assert.deepEqual(await zonder(conceptA), onbekend);
  assert.deepEqual(await zonder(paginaB), onbekend);
});

test('an archived project has a row only while you are in it', async () => {
  const t = await twoProjects();
  await t.owner('PATCH', '/v1/projecten/a', { status: 'gearchiveerd' });
  assert.ok(!paden((await pagina(t, 'deelnemerA', '/')).html).includes('/p/a'));
  assert.ok(paden((await pagina(t, 'deelnemerA', '/p/a')).html).includes('/p/a'));
});

test('without a login there is a card with one button and no column, menu or name', async () => {
  const t = await twoProjects();
  const { html } = await pagina(t, null, '/');
  assert.deepEqual(rijen(html), []);
  assert.ok(!/id="kolom-knop"|class="camp-menu"|id="meldingen-link"/.test(html));
  assert.equal([...html.matchAll(/dreamkit-login__card/g)].length, 1);
  assert.match(html, /href="\/auth\/login\?terug=/);
});

test('the stylesheet carries the shared shell after the menu and before the styles of Camp', async () => {
  const t = await twoProjects();
  const css = await (await t.app.request(PUBLIC_URL + '/stijl.css')).text();
  const [menu, schil, eigen] = ['.dreamkit-menu__panel', '.dreamkit-bar {', '.kolom-teken'].map(
    (deel) => css.indexOf(deel),
  ) as [number, number, number];
  assert.ok(menu >= 0 && menu < schil && schil < eigen);
});
