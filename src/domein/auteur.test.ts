import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kopijVoor } from '../taal/kopij.ts';
import { EIGENAAR, gedeeldeNaam, isJaap, naamVoorJaap } from './auteur.ts';

const { tekst } = kopijVoor('nl');
const leden = new Map([[7, 'De vormgever']]);
const lid = (persoon: number) => leden.get(persoon);

test('on shared content the owner token, an agent and the flagged person are Jaap', () => {
  for (const actor of ['eigenaar', 'agent:proef', 'persoon:1'])
    assert.equal(gedeeldeNaam(actor, 1, lid, tekst), EIGENAAR, actor);
  assert.equal(isJaap('persoon:1', null), false, 'without an owner, a person is a person');
});

test('a member by name, a former member by the reader’s word, anything else undefined', () => {
  assert.equal(gedeeldeNaam('persoon:7', 1, lid, tekst), 'De vormgever');
  assert.equal(gedeeldeNaam('persoon:8', 1, lid, tekst), tekst('formerMember'));
  assert.equal(gedeeldeNaam('camp', 1, lid, tekst), undefined);
});

test('where only Jaap reads, an agent keeps its name (PR planning#60)', () => {
  assert.equal(naamVoorJaap('agent:proef', EIGENAAR, tekst), 'Jaap (agent proef)');
  assert.equal(naamVoorJaap('persoon:7', 'De vormgever', tekst), 'De vormgever');
});
