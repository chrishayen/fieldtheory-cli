import test from 'node:test';
import assert from 'node:assert/strict';
import { combineNamedPeople } from '../src/asset-people.js';
// Browser ES module is also exercised directly by Node.
// @ts-expect-error Browser JavaScript is intentionally outside the TS build.
import { filterAssets, listPeople } from '../web/asset-browser-filters.js';

const asset = (name: string, bookmarkedAt: string | null, people: { id: string; name: string }[] = []) => ({
  name, bookmarkedAt, people, modifiedAt: '2030-01-01', source: 'Bookmarks', collection: 'Bookmarks',
  relativePath: name, kind: 'image', bytes: 10,
});

test('gallery chronology uses bookmark date, keeps unknown dates last, and never falls back to download time', () => {
  const assets = [asset('unknown.jpg', null), asset('older.jpg', '2025-01-01'), asset('newer.jpg', '2026-01-01')];
  assert.deepEqual(filterAssets(assets).map((a: any) => a.name), ['newer.jpg', 'older.jpg', 'unknown.jpg']);
  assert.deepEqual(filterAssets(assets, { order: 'oldest' }).map((a: any) => a.name), ['older.jpg', 'newer.jpg', 'unknown.jpg']);
});

test('gallery person sorting, filtering, and text search work for named and unnamed groups', () => {
  const assets = [asset('none.jpg', '2026'), asset('zoe.jpg', '2026', [{ id: 'z', name: 'Zoe Chen' }]),
    asset('alex.jpg', '2025', [{ id: 'a', name: 'Alex Rivera' }])];
  assert.deepEqual(filterAssets(assets, { order: 'person' }).map((a: any) => a.name), ['alex.jpg', 'zoe.jpg', 'none.jpg']);
  assert.deepEqual(filterAssets(assets, { search: 'rivera' }).map((a: any) => a.name), ['alex.jpg']);
  assert.deepEqual(filterAssets(assets, { person: 'z' }).map((a: any) => a.name), ['zoe.jpg']);
});

test('one global person option filters every matching face group across data sources', () => {
  const assets = combineNamedPeople([
    { ...asset('first.jpg', '2026', []), people: [{ id: 'one', name: 'Alex Rivera', inferred: true }] },
    { ...asset('second.jpg', '2025', []), source: 'Instagram', people: [{ id: 'two', name: 'Alex Rivera', inferred: true }] },
    { ...asset('third.jpg', '2024', []), source: 'Reddit', people: [{ id: 'three', name: 'Alex Rivera', inferred: true }] },
    { ...asset('other.jpg', '2023', []), people: [{ id: 'four', name: 'Taylor Chen', inferred: true }] },
  ]);
  const people = listPeople(assets);
  assert.deepEqual(people.map((person: any) => person.name), ['Alex Rivera', 'Taylor Chen']);
  const person = people[0].id;
  assert.deepEqual(filterAssets(assets, { person }).map((a: any) => a.name).sort(), ['first.jpg', 'second.jpg', 'third.jpg']);
  assert.deepEqual(filterAssets(assets, { person, source: 'Instagram' }).map((a: any) => a.name), ['second.jpg']);
  assert.deepEqual(filterAssets(assets, { person, source: 'Reddit' }).map((a: any) => a.name), ['third.jpg']);
  assert.equal(listPeople(assets).find((item: any) => item.name === 'Alex Rivera').id, person);
});

test('approved/excluded filters and unassigned view respect saved per-image review decisions', () => {
  const approved = { ...asset('approved.jpg', '2026', [{ id: 'person-alex', name: 'Alex' }]), review: { 'person-alex': { name: 'Alex', state: 'approved' } } };
  const excluded = { ...asset('excluded.jpg', '2026'), review: { 'person-alex': { name: 'Alex', state: 'excluded' } } };
  const pending = { ...asset('pending.jpg', '2026', [{ id: 'person-alex', name: 'Alex' }]), review: {} };
  const assets = [approved, excluded, pending];
  assert.deepEqual(filterAssets(assets, { person: 'person-alex', review: 'approved' }).map((a: any) => a.name), ['approved.jpg']);
  assert.deepEqual(filterAssets(assets, { person: 'person-alex', review: 'excluded' }).map((a: any) => a.name), ['excluded.jpg']);
  assert.deepEqual(filterAssets(assets, { person: 'person-alex', review: 'pending' }).map((a: any) => a.name), ['pending.jpg']);
  assert.deepEqual(filterAssets(assets, { person: '__unassigned__' }).map((a: any) => a.name), ['excluded.jpg']);
  assert.equal(listPeople([excluded])[0].name, 'Alex');
});

test('caption-only candidates are distinct from face matches and reviewed images', () => {
  const person = { id: 'person-alex', name: 'Alex' };
  const face = { ...asset('face.jpg', '2026', [person]), faceMatches: [person.id], captionMentions: [] };
  const caption = { ...asset('caption.jpg', '2026', [person]), faceMatches: [], captionMentions: [person.id] };
  assert.deepEqual(filterAssets([face, caption], { person: person.id, review: 'face' }).map((item: any) => item.name), ['face.jpg']);
  assert.deepEqual(filterAssets([face, caption], { person: person.id, review: 'caption' }).map((item: any) => item.name), ['caption.jpg']);
  assert.equal(filterAssets([face, caption], { person: person.id, review: 'approved' }).length, 0);
});
