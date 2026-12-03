import test from 'node:test';
import assert from 'node:assert/strict';
import { combineNamedPeople, type AssetPerson } from '../src/asset-people.js';

const named = (id: string, name: string): AssetPerson => ({ id, name, inferred: true });
const asset = (source: string, people: AssetPerson[]) => ({ source, people });

test('matching names combine all face groups across sources, including on the same asset', () => {
  const input = [
    asset('Bookmarks', [named('first-face', 'Alex Rivera'), named('second-face', 'Alex Rivera')]),
    asset('Instagram', [named('third-face', 'Alex Rivera')]),
    asset('Reddit', [named('other-person', 'Taylor Chen')]),
  ];
  const result = combineNamedPeople(input);
  assert.equal(result[0].people.length, 1);
  assert.equal(result[0].people[0].id, result[1].people[0].id);
  assert.notEqual(result[0].people[0].id, result[2].people[0].id);
  assert.equal(input[0].people.length, 2, 'raw face assignments are preserved');
  assert.equal(input[0].people[0].id, 'first-face');
});

test('names combine across case, spacing, and equivalent Unicode without erasing accents', () => {
  const result = combineNamedPeople([
    asset('Bookmarks', [named('one', '  Alex   Rivera ')]),
    asset('X', [named('two', 'Ａｌｅｘ Rivera')]),
    asset('Custom', [named('three', 'ALEX RIVERA')]),
    asset('Instagram', [named('four', 'Álex Rivera')]),
  ]);
  assert.equal(new Set(result.slice(0, 3).map(a => a.people[0].id)).size, 1);
  assert.equal(new Set(result.slice(0, 3).map(a => a.people[0].name)).size, 1);
  assert.notEqual(result[0].people[0].id, result[3].people[0].id);
});

test('person identity is stable after rescanning, reordering, or replacing face group IDs', () => {
  const input = [asset('Bookmarks', [named('first', 'Alex Rivera')]), asset('X', [named('second', 'ALEX RIVERA')])];
  const before = combineNamedPeople(input);
  const reordered = combineNamedPeople([...input].reverse());
  assert.deepEqual(before[0].people, reordered[0].people);
  const later = combineNamedPeople([asset('Instagram', [named('new-face', 'Alex Rivera')])]);
  assert.equal(before[0].people[0].id, later[0].people[0].id);
  assert.deepEqual(combineNamedPeople(before), before);
});

test('unnamed groups keep their identities even when their placeholder labels match', () => {
  const result = combineNamedPeople([
    asset('Bookmarks', [{ id: 'unknown-one', name: 'Person abcdef12', inferred: false }]),
    asset('X', [{ id: 'unknown-two', name: 'Person abcdef12', inferred: false }]),
    asset('Custom', [named('named', 'Person abcdef12')]),
    asset('Reddit', []),
  ]);
  assert.equal(result[0].people[0].id, 'unknown-one');
  assert.equal(result[1].people[0].id, 'unknown-two');
  assert.notEqual(result[0].people[0].id, result[2].people[0].id);
  assert.deepEqual(result[3].people, []);
});
