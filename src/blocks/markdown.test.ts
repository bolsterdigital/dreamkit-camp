// The one renderer: raw HTML is text, links only to safe places, no images.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quoteableMarkdown, renderMarkdown } from './markdown.ts';

const render = (s: string) => String(renderMarkdown(s));

test('raw HTML in Markdown is shown as text', () => {
  const out = render('Hallo <script>alert(1)</script> en <img src=x onerror=alert(1)>');
  assert.ok(!out.includes('<script'), out);
  assert.ok(!out.includes('<img'), out);
  assert.ok(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), out);
});

test('links: http, https, mailto and paths here; nothing else becomes a link', () => {
  for (const href of [
    'https://example.org/a',
    'http://example.org',
    'mailto:a@example.org',
    '/t/abc1234',
  ]) {
    const out = render(`[hier](${href})`);
    assert.ok(out.includes(`href="${href}"`), out);
    assert.ok(out.includes('rel="noopener noreferrer nofollow"'), out);
  }
  for (const href of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'file:///etc/passwd',
  ]) {
    const out = render(`[hier](${href})`);
    assert.ok(!out.includes('<a'), out);
  }
  // Bare addresses become links too, with the same rel.
  assert.ok(render('zie https://example.org').includes('rel="noopener noreferrer nofollow"'));
});

test('an image becomes a link, never an <img>', () => {
  const out = render('![logo](https://tracker.example.org/pixel.png)');
  assert.ok(!out.includes('<img'), out);
  assert.ok(out.includes('href="https://tracker.example.org/pixel.png"'), out);
  assert.ok(out.includes('>logo</a>') && !out.includes('!'), out);
  // Without alt text the address is the text; an unsafe address is no link at all.
  assert.ok(render('![](https://example.org/a.png)').includes('>https://example.org/a.png</a>'));
  const bad = render('![x" onerror="alert(1)](javascript:alert(1))');
  assert.ok(!bad.includes('<a') && !bad.includes('<img'), bad);
  const quoted = render('![a"b<c](https://example.org/a.png)');
  assert.ok(quoted.includes('>a&quot;b&lt;c</a>'), quoted);
});

test('an image inside a link is only its text: no link in a link', () => {
  const out = render('[![logo](https://example.org/a.png)](https://example.org)');
  assert.equal(out.match(/<a /g)?.length, 1, out);
  assert.ok(
    out.includes('<a href="https://example.org" rel="noopener noreferrer nofollow">logo</a>'),
    out,
  );
  // Without alt text, the address; escaped like any text.
  const bare = render('[![](https://example.org/a.png?x=<b>)](https://example.org)');
  assert.equal(bare.match(/<a /g)?.length, 1, bare);
  assert.ok(!bare.includes('<b>'), bare);
  // After the link closes, an image is a link again.
  const after = render('[tekst](https://example.org) ![plaatje](https://example.org/b.png)');
  assert.equal(after.match(/<a /g)?.length, 2, after);
});

test('ordinary Markdown still works', () => {
  const out = render('**vet** en *schuin*\n\n- een\n- twee');
  assert.ok(out.includes('<strong>vet</strong>'), out);
  assert.ok(out.includes('<em>schuin</em>'), out);
  assert.ok(out.includes('<li>een</li>'), out);
});

test('selectable passage text follows rendered Markdown and skips generated blocks', () => {
  const part = quoteableMarkdown(
    [
      '## Dit is **sterk**.',
      '',
      '[Bron](/verborgen-bestemming) &amp; &lt;b&gt;.',
      '',
      '~~~samen:taak',
      '1234567',
      '~~~',
      '',
      'Hier staat `\\*` en ![een logo](/logo.png).',
    ].join('\n'),
  ).map((text) => text.trim().replace(/\s+/gu, ' '));
  assert.deepEqual(part, ['Dit is sterk. Bron & <b>.', 'Hier staat \\* en een logo.']);
});

test('authored text in valid static document blocks can be quoted', () => {
  const parts = quoteableMarkdown(
    [
      '~~~samen:kanttekening',
      'titel: Kanttekening & aandacht',
      '',
      'Lees **deze** [zin](/bestemming).',
      '~~~',
      '',
      '~~~samen:details',
      'titel: Extra context',
      '',
      '> Een citaat met `code`.',
      '~~~',
      '',
      '~~~samen:staven',
      'titel: Onderzoek <2026>',
      'eenheid: deelnemers',
      'bijschrift: Een vergelijking',
      'waarden: [["Rood & geel", 2222], ["Blauw", 3333]]',
      '~~~',
      '',
      '~~~samen:details',
      'titel: Ongeldig',
      'onbekend: metadata',
      '',
      'Niet verwerkt.',
      '~~~',
      '',
      '~~~samen:inhoudsopgave',
      '~~~',
    ].join('\n'),
  )
    .map((text) => text.trim().replace(/\s+/gu, ' '))
    .filter(Boolean);
  assert.deepEqual(parts, [
    'Kanttekening & aandacht Lees deze zin. Extra context Een citaat met code.',
    'Onderzoek <2026> Een vergelijking',
    'Rood & geel',
    'Blauw',
  ]);
});
