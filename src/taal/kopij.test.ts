import assert from 'node:assert/strict';
import { test } from 'node:test';
import { campKopij, kopijVoor } from './kopij.ts';

test('each Camp message has four complete translations with the same parameters', () => {
  const parameters = (message: string) =>
    [...message.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])).sort();
  for (const [key, translations] of Object.entries(campKopij)) {
    const expected = parameters(translations[0]);
    assert.deepEqual(
      expected,
      expected.map((_, i) => i),
      key,
    );
    assert.equal(translations.length, 4, key);
    for (const translation of translations) {
      assert.ok(translation.trim(), key);
      assert.deepEqual(parameters(translation), expected, key);
    }
  }
});

test('Camp interpolation preserves the source text and escapes it in HTML', () => {
  const de = kopijVoor('de');
  assert.equal(de.tekst('messageSubjectOne', '<Titel {1}>'), 'Für dich in Camp: <Titel {1}>');
  assert.equal(String(de.html('editTitle', '<Titel {1}>')), '&lt;Titel {1}&gt; bearbeiten');
  assert.equal(
    String(de.html('reportedAt', kopijVoor('en').html('editTitle', '<Titel>'))),
    'Am Edit &lt;Titel&gt; als erledigt gemeldet. Die Projektleitung schließt die Aufgabe ab.',
  );
});
