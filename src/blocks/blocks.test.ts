// The register and the renderer of blocks (SAM-7 deel B), without a database: a fake reader
// says which tasks exist. What a reader may see is tested through the pages (web.test.ts)
// and the API (paginas.test.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { quoteableMarkdown, renderMarkdown, renderPage, samenBlokken } from './markdown.ts';
import { kopijVoor } from '../taal/kopij.ts';
import { blokNaam, leesBlok, type Lezer, type TaakView } from './index.ts';
import { opmaakVoorbeelden } from './rich-document-examples.ts';

const taak = (id: string, extra: Partial<TaakView> = {}): TaakView => ({
  id,
  project: 'a',
  titel: `Taak ${id}`,
  status: 'open',
  deadline: null,
  toegewezen_aan: { id: 1, naam: 'Deelnemer A' },
  ...extra,
});

const lezer = (taken: TaakView[] = []): Lezer => ({
  taak: async (id) => taken.find((t) => t.id === id) ?? null,
  takenVanPagina: taken,
  getoondeTaken: new Set(),
  toon: {
    kopij: kopijVoor('nl'),
    status: (s) => `[${s}]`,
    deadline: (t) => t.deadline ?? 'geen deadline',
  },
});

const page = async (source: string, l = lezer()) => String(await renderPage(source, l));
const fence = (naam: string, inhoud: string) => '```' + naam + '\n' + inhoud + '\n```\n';

test('Camp author examples reproduce the pinned rich-document/1 meanings and text order', async () => {
  const fixture = (name: string) =>
    readFile(new URL(`./fixtures/rich-document-1/${name}`, import.meta.url), 'utf8');
  const expected = JSON.parse(await fixture('expected.json'));
  const sentence = 'Zaal Noord is voorlopig {:status positive vrij}.';
  const [table, two, three] = opmaakVoorbeelden;
  const source = [three, table, sentence].join('\n\n');
  const out = await page(source);
  const statuses = Array.from(
    out.matchAll(/class="document-status status-(\w+)"><span[^>]+><\/span>([^<]+)<\/span>/g),
    ([, meaning, label]) => ({ meaning, label }),
  );
  assert.deepEqual(statuses, [
    ...expected.table.rows.map((row: { status: unknown }) => row.status),
    expected.sentence[1],
  ]);
  const plainText = (content: string) =>
    quoteableMarkdown(content).join(' ').trim().replace(/\s+/gu, ' ');
  assert.equal(plainText(source), plainText(await fixture('fallback.md')));
  const columnText = expected.columns.flatMap(
    ({ title, text }: { title: string; text: string }) => [title, text],
  );
  assert.equal(plainText(three), columnText.join(' '));
  assert.equal(plainText(two), columnText.slice(0, 4).join(' '));
  assert.match(await page(two), /class="document-kolommen-rij kolommen-2"/);
  assert.match(out, /class="document-kolommen-rij kolommen-3"/);
  assert.match(out, /aria-hidden="true"/);
});

test('status labels respect the Markdown context and only add escaped plain text', async () => {
  const label = '{:status positive Vrij}';
  const source = [
    '## ' + label,
    '`' + label + '`',
    `[${label}](https://example.test/)`,
    `![${label}](https://example.test/afbeelding)`,
    '{:status other Vrij}',
    '{:status positive }',
    '{:status negative Twee&#10;regels}',
    '{:status negative Scheiding\u2028tussen regels}',
    '{:status positive ' + 'x'.repeat(201) + '}',
  ].join('\n\n');
  assert.equal(await page(source), String(renderMarkdown(source)));
  assert.doesNotMatch(String(renderMarkdown(label)), /document-status/);

  const escaped = await page('{:status negative <img src=x>} en {:status unknown Ja &#125; nee}');
  assert.match(escaped, /&lt;img src=x&gt;<\/span>/);
  assert.match(escaped, /Ja } nee<\/span>/);
  assert.doesNotMatch(escaped, /<img/);
  const exact = 'x'.repeat(200);
  assert.equal(
    quoteableMarkdown(`voor {:status unknown ${exact}} na`)[0]?.trim(),
    `voor ${exact} na`,
  );
  assert.match(
    await page('| Zaal | Stand |\n| --- | --- |\n| West | {:status unknown Ja \\| nee} |'),
    /Ja \| nee<\/span>/,
  );
});

test('links containing status syntax retain ordinary Markdown parsing', async () => {
  const source = [
    '[{:status positive **Vrij**}](https://example.test/)',
    '[{:status unknown *West* met `]` en &amp;}][zaal]',
    '[{:status negative Bezet](https://example.test/)}',
    '[zaal]: https://example.test/zaal',
  ].join('\n\n');
  const expected = String(renderMarkdown(source));
  assert.match(expected, /<strong>Vrij<\/strong>/);
  assert.match(expected, /<em>West<\/em> met <code>\]<\/code> en &amp;/);
  assert.equal(await page(source), expected);
});

test('column blocks require two to four titled columns and render their prose through Markdown', async () => {
  const one = 'titel: Noord\n\nKies een zaal.';
  const second = 'titel: <script>\n\n**West** is {:status unknown onbekend}.\n\n<script>';
  for (const source of [
    one,
    'rest\n' + one + '\n' + second,
    one + '\ntitel: Leeg',
    Array(5).fill(one).join('\n'),
  ]) {
    assert.equal(leesBlok('kolommen', source).ok, false);
    assert.match(await page(fence('samen:kolommen', source)), /blok-onbekend/);
  }
  const four = [one, second, one, second].join('\n');
  const out = await page(fence('samen:kolommen', four));
  assert.match(out, /kolommen-4/);
  assert.match(out, /<strong>&lt;script&gt;<\/strong>/);
  assert.match(out, /<strong>West<\/strong> is <span class="document-status status-unknown"/);
  assert.doesNotMatch(out, /<script/);
});

test('a block is a fence named samen:<naam>; any other fence is not', () => {
  assert.equal(blokNaam('samen:taak'), 'taak');
  assert.equal(blokNaam('  samen:takenlijst extra woorden'), 'takenlijst');
  assert.equal(blokNaam('ts'), undefined);
  assert.equal(blokNaam(''), undefined);
  assert.equal(blokNaam('Samen:taak'), undefined);
  assert.deepEqual(
    samenBlokken(`Tekst\n\n${fence('samen:taak', 'abc1234')}\n${fence('js', 'x()')}`),
    [{ naam: 'taak', inhoud: 'abc1234\n' }],
  );
  // A fence inside a list or a quote is still a block.
  assert.equal(samenBlokken(`- punt\n\n  ${fence('samen:taak', '  abc1234')}`).length, 1);
});

test('block content: one bare value, or key: value lines, checked by the schema', () => {
  assert.deepEqual(leesBlok('taak', 'abc1234\n'), {
    ok: true,
    blok: (leesBlok('taak', 'abc1234') as any).blok,
    input: { id: 'abc1234' },
  });
  assert.equal((leesBlok('taak', 'id: abc1234') as any).input.id, 'abc1234');
  assert.deepEqual((leesBlok('takenlijst', 'status: open\npersoon: 12') as any).input, {
    status: 'open',
    persoon: 12,
  });
  assert.deepEqual((leesBlok('takenlijst', '') as any).input, {});
  for (const [naam, inhoud] of [
    ['taak', 'ABC'],
    ['taak', 'abc1234\nabc1235'],
    ['taak', 'id: abc1234\nid: abc1235'],
    ['taak', 'id: abc1234\nkleur: rood'],
    ['takenlijst', 'status: misschien'],
    ['takenlijst', 'persoon: deel-a@example.org'],
    ['takenlijst', 'open'],
    ['grafiek', 'x: 1'],
    // Not an own key of the register: no prototype is a block.
    ['constructor', ''],
    ['__proto__', ''],
    ['toString', ''],
  ])
    assert.equal(leesBlok(naam!, inhoud!).ok, false, `${naam}: ${inhoud}`);
});

test('samen:taak shows the task as the reader sees it now, with a link to it', async () => {
  const out = await page(
    fence('samen:taak', 'abc1234'),
    lezer([taak('abc1234', { status: 'klaar_gemeld', deadline: '2026-12-10' })]),
  );
  assert.ok(out.includes('href="/t/abc1234"'), out);
  assert.ok(out.includes('Taak abc1234'), out);
  assert.ok(out.includes('[klaar_gemeld]'), out);
  assert.ok(out.includes('voor Deelnemer A'), out);
  assert.ok(out.includes('2026-12-10'), out);
  assert.ok(!out.includes('<pre'), out);
});

test('samen:taak the reader may not see: one line, the same for every reason, without the id', async () => {
  const a = await page(fence('samen:taak', 'abc1234'));
  const b = await page(fence('samen:taak', 'fffffff'));
  assert.equal(a, b);
  assert.ok(a.includes('Onbekende taak'), a);
  assert.ok(!a.includes('abc1234'), a);
});

test('samen:takenlijst: the tasks under the page, by status or person', async () => {
  const taken = [
    taak('aaaaaaa'),
    taak('bbbbbbb', { status: 'afgerond' }),
    taak('ccccccc', { toegewezen_aan: { id: 2, naam: 'Ander' } }),
    taak('ddddddd', { toegewezen_aan: null }),
  ];
  const render = (inhoud: string) => page(fence('samen:takenlijst', inhoud), lezer(taken));
  const ids = (out: string) => [...out.matchAll(/href="\/t\/([0-9a-f]{7})"/g)].map((m) => m[1]);
  assert.deepEqual(ids(await render('')), ['aaaaaaa', 'bbbbbbb', 'ccccccc', 'ddddddd']);
  assert.deepEqual(ids(await render('status: open')), ['aaaaaaa', 'ccccccc', 'ddddddd']);
  assert.deepEqual(ids(await render('status: open\npersoon: 2')), ['ccccccc']);
  const none = await render('persoon: 99');
  assert.ok(none.includes('Geen taken die hierbij passen.'), none);
});

test('an unknown block or bad content: a visible code block with a line above, never run', async () => {
  const out = await page(fence('samen:grafiek', '<script>alert(1)</script>'));
  assert.ok(out.includes('Blok samen:grafiek niet herkend (onbekend blok)'), out);
  assert.ok(out.includes('<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;'), out);
  assert.ok(!out.includes('<script'), out);
  const bad = await page(fence('samen:takenlijst', 'status: misschien'));
  assert.ok(bad.includes('Blok samen:takenlijst niet herkend (status:'), bad);
  assert.ok(bad.includes('status: misschien'), bad);
  // The name itself is user text too.
  const name = await page(fence('samen:<img/src=x/onerror=alert(1)>', ''));
  assert.ok(!name.includes('<img'), name);
});

test('outside a page a samen: fence is an ordinary code block', () => {
  const out = String(renderMarkdown(fence('samen:taak', 'abc1234')));
  assert.ok(out.includes('<pre><code class="language-samen:taak">abc1234'), out);
  assert.ok(!out.includes('href="/t/'), out);
});

test('a page is the same Markdown as everywhere: raw HTML is text, no script links, no images', async () => {
  const out = await page(
    '<script>alert(1)</script> <img src=x onerror=alert(1)> [klik](javascript:alert(1)) ' +
      '![beeld](https://example.org/a.png) [mail](mailto:a@example.org)',
  );
  assert.ok(!out.includes('<script'), out);
  assert.ok(!out.includes('<img'), out);
  assert.ok(!out.includes('href="javascript:'), out);
  assert.ok(out.includes('&lt;script&gt;'), out);
  assert.ok(out.includes('onerror=alert(1)&gt;'), out);
  assert.ok(out.includes('href="https://example.org/a.png"'), 'an image is a link');
  assert.ok(out.includes('href="mailto:a@example.org" rel="noopener noreferrer nofollow"'), out);
});

test('a line `__proto__: x` is an unknown field: refused, and shown as not recognised', async () => {
  for (const inhoud of ['__proto__: x', 'status: open\n__proto__: x', 'constructor: x']) {
    const gelezen = leesBlok('takenlijst', inhoud);
    assert.equal(gelezen.ok, false, inhoud);
    assert.match((gelezen as any).reden, /^onbekend veld /, inhoud);
  }
  const out = await page(fence('samen:takenlijst', '__proto__: x'));
  assert.ok(out.includes('niet herkend (onbekend veld __proto__)'), out);
});

test('document blocks validate their input and do not look up other content', async () => {
  const staven = (data: string) =>
    'titel: <script>\neenheid: <min>\nbijschrift: <bron>\nwaarden: ' + data;
  for (const input of [
    'geen JSON',
    '[]',
    '[["Een", -1]]',
    '[["Een", "2"]]',
    '[["Een", 1e100]]',
    '[["Een", 0.0001]]',
    '[["Een", 1, 2]]',
    '[[" ", 1]]',
    JSON.stringify(Array.from({ length: 21 }, () => ['Een', 1])),
  ])
    assert.equal(leesBlok('staven', staven(input)).ok, false, input);
  assert.equal(leesBlok('staven', staven('[["Een", 0]]') + '\nbron: x').ok, false);
  assert.equal(leesBlok('staven', staven('[["Een", 0]]') + '\ntitel: x').ok, false);
  for (const name of ['kanttekening', 'details']) {
    assert.equal(leesBlok(name, 'titel: Leeg').ok, false);
    assert.equal(leesBlok(name, 'titel: Invoer\ntekst: omweg').ok, false);
  }

  const reader = lezer();
  reader.taak = async () => assert.fail('a text block cannot do a lookup');
  const graph = await page(fence('samen:staven', staven('[["<img>", 0]]')), reader);
  assert.match(graph, /&lt;script&gt;/);
  assert.match(graph, /&lt;bron&gt;/);
  assert.match(graph, /&lt;img&gt;/);
  assert.match(graph, /<strong>0 &lt;min&gt;<\/strong>/);
  assert.match(graph, /<meter min="0" max="1" value="0" aria-hidden="true"/);
  assert.doesNotMatch(graph, /<script|<img|<min>/);
  for (const name of ['kanttekening', 'details']) {
    const source =
      '~~~~samen:' +
      name +
      '\ntitel: <script>\n\n<script>\n\n' +
      '[klik](javascript:alert(1))\n\n' +
      fence('samen:taak', 'abc1234') +
      '~~~~';
    const out = await page(source, reader);
    assert.match(out, /&lt;script&gt;/);
    assert.match(out, /<code class="language-samen:taak">abc1234/);
    assert.doesNotMatch(out, /<script|href="javascript:|href="\/t\//);
  }
});

test('the optional contents links distinct headings and escapes their labels', async () => {
  const bron = '## Dubbel\n\n### *Uitleg* <img>\n\n> ## Citaat\n\n## Dubbel';
  const marker = fence('samen:inhoudsopgave', '');
  const output = await page(marker + bron);
  assert.match(output, /href="#document-tekst-kop-1">Dubbel<\/a>/);
  assert.match(output, /href="#document-tekst-kop-2">Uitleg &lt;img&gt;<\/a>/);
  assert.match(output, /href="#document-tekst-kop-3">Dubbel<\/a>/);
  assert.doesNotMatch(output, /href="#document-tekst-kop-4"/);
  assert.match(output, /id="document-tekst-kop-3"/);
  assert.doesNotMatch(output, /<img>/);
  assert.doesNotMatch(await page(bron), /document-tekst-kop/);
  assert.equal(await page(marker), '');
  assert.equal(leesBlok('inhoudsopgave', 'titel: Inhoud').ok, false);
  assert.match(
    String(await renderPage(marker + bron, lezer(), { veld: 'klaar-als' })),
    /href="#document-klaar-als-kop-1"/,
  );
});
