import test from 'node:test';
import assert from 'node:assert/strict';
import { applyReviews, identityLookup, personId, saveIdentity, type PeopleCuration } from '../src/people-curation.js';
import { combineNamedPeople } from '../src/asset-people.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const store = (): PeopleCuration => ({ schemaVersion: 1, identities: [], reviews: {} });

test('explicit aliases merge languages and name order into one identity and preserve reviews', () => {
  const state = store();
  const japanese = saveIdentity(state, '今田美桜');
  const romanized = saveIdentity(state, 'imada mio');
  state.reviews.photo = { [japanese.id]: { name: japanese.name, state: 'approved', sha256: 'hash', caption: 'outdoors' } };
  const person = saveIdentity(state, 'Mio Imada', ['今田美桜', 'imada mio']);
  assert.equal(state.identities.length, 1);
  assert.equal(identityLookup(state.identities).get('imada mio')?.id, person.id);
  assert.equal(state.reviews.photo[person.id].state, 'approved');
  assert.equal(state.reviews.photo[person.id].name, 'Mio Imada');
  const assets = combineNamedPeople([{ people: [{ id: 'a', name: '今田美桜', inferred: true }] },
    { people: [{ id: 'b', name: 'IMADA MIO', inferred: true }] }], state.identities);
  assert.equal(assets[0].people[0].id, assets[1].people[0].id);
  assert.equal(assets[0].people[0].name, 'Mio Imada');
  assert.notEqual(japanese.id, romanized.id);
});

test('per-image corrections remove wrong suggestions and approve a new person independently', () => {
  const wrong = { id: personId('Wrong Person'), name: 'Wrong Person', inferred: true };
  const right = saveIdentity(store(), 'Correct Person');
  const state = store();
  state.reviews.photo = {
    [wrong.id]: { name: wrong.name, state: 'excluded', caption: '' },
    [right.id]: { name: right.name, state: 'approved', sha256: 'hash', caption: 'blue coat' },
  };
  const input = { id: 'photo', suggestedPeople: [wrong] };
  assert.deepEqual(applyReviews([input], state)[0].people, [{ id: right.id, name: right.name, inferred: false }]);
  assert.deepEqual(input.suggestedPeople, [wrong]);
  delete state.reviews.photo;
  assert.deepEqual(applyReviews([input], state)[0].people, [wrong]);
});

test('separate processes cannot overwrite each other’s saved person decisions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-curation-lock-'));
  const module = new URL('../src/people-curation.ts', import.meta.url).href;
  const script = `import { updateCuration, saveIdentity } from ${JSON.stringify(module)};
    for (let i=0;i<3;i++) await updateCuration(async store => {
      saveIdentity(store, process.argv[1] + '_' + i);
      await new Promise(resolve => setTimeout(resolve, 5));
    });`;
  try {
    await Promise.all(['one', 'two', 'three'].map(writer => promisify(execFile)(process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script, writer], { cwd: process.cwd(), env: { ...process.env, FT_DATA_DIR: dir } })));
    const { readFile } = await import('node:fs/promises');
    const saved = JSON.parse(await readFile(path.join(dir, 'people-curation.json'), 'utf8'));
    assert.equal(saved.identities.length, 9);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
