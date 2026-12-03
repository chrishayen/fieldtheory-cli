import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportDataset, imageDigest } from '../src/people-dataset.js';
import { saveIdentity, type PeopleCuration } from '../src/people-curation.js';
import type { AssetCatalog, MediaAsset } from '../src/asset-browser-catalog.js';

async function fixture(run: (dir: string, catalog: AssetCatalog, store: PeopleCuration, id: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-dataset-'));
  const store: PeopleCuration = { schemaVersion: 1, identities: [], reviews: {} };
  const person = saveIdentity(store, 'Alex Rivera');
  const catalog: AssetCatalog = { assets: [], files: new Map(), warnings: [], scannedAt: '' };
  try {
    for (const [id, contents] of [['one', 'approved image'], ['duplicate', 'approved image'], ['unreviewed', 'other image'], ['excluded', 'excluded image']]) {
      const filename = path.join(dir, id + '.jpg');
      await writeFile(filename, contents);
      catalog.files.set(id, filename);
      catalog.assets.push({ id, name: id + '.jpg', relativePath: id + '.jpg', source: 'Bookmarks', collection: 'bookmarks',
        kind: 'image', mime: 'image/jpeg', bytes: contents.length, modifiedAt: '', bookmarkedAt: null,
        recognition: 'complete', people: [], suggestedPeople: [], review: {}, faceMatches: [], captionMentions: [] } satisfies MediaAsset);
      if (id !== 'unreviewed') store.reviews[id] = { [person.id]: { name: person.name,
        state: id === 'excluded' ? 'excluded' : 'approved', sha256: await imageDigest(filename), caption: 'wearing a blue jacket' } };
    }
    await run(dir, catalog, store, person.id);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('dataset export includes only approved originals, exact-deduplicates, and writes captions and provenance', async () => {
  await fixture(async (dir, catalog, store, person) => {
    const output = path.join(dir, 'dataset');
    const result = await exportDataset(catalog, store, { person, trigger: 'alex_person', output });
    assert.equal(result.count, 1); assert.equal(result.duplicates, 1);
    assert.deepEqual((await readdir(output)).sort(), ['alex_person_00001.jpg', 'alex_person_00001.txt', 'provenance.jsonl']);
    assert.equal(await readFile(path.join(output, 'alex_person_00001.txt'), 'utf8'), 'alex_person, wearing a blue jacket\n');
    assert.equal(await imageDigest(path.join(output, 'alex_person_00001.jpg')), store.reviews.one[person].sha256);
    const provenance = JSON.parse((await readFile(path.join(output, 'provenance.jsonl'), 'utf8')).trim());
    assert.equal(provenance.person, 'Alex Rivera'); assert.equal(provenance.source, catalog.files.get('one'));
  });
});

test('changed images require renewed approval and existing dataset directories are never overwritten', async () => {
  await fixture(async (dir, catalog, store, person) => {
    const existing = path.join(dir, 'existing'); await mkdir(existing); await writeFile(path.join(existing, 'keep.txt'), 'keep');
    await assert.rejects(exportDataset(catalog, store, { person, trigger: 'alex', output: existing }), /EEXIST/);
    assert.equal(await readFile(path.join(existing, 'keep.txt'), 'utf8'), 'keep');
    await writeFile(catalog.files.get('one')!, 'changed after review');
    await assert.rejects(exportDataset(catalog, store, { person, trigger: 'alex', output: path.join(dir, 'changed') }), /changed after approval/);
    assert.ok(!(await readdir(dir)).some(name => name.includes('.building-')));
  });
});

test('empty approvals and path-like triggers cannot create datasets', async () => {
  await fixture(async (dir, catalog, store, person) => {
    await assert.rejects(exportDataset(catalog, store, { person, trigger: '../escape', output: path.join(dir, 'bad') }), /trigger/);
    store.reviews = {};
    await assert.rejects(exportDataset(catalog, store, { person, trigger: 'alex', output: path.join(dir, 'empty') }), /Approve images/);
  });
});

test('Reddit media cannot enter person datasets even if it has a saved approval', async () => {
  await fixture(async (dir, catalog, store, person) => {
    for (const asset of catalog.assets) asset.source = 'Reddit';
    await assert.rejects(exportDataset(catalog, store, { person, trigger: 'alex', output: path.join(dir, 'reddit') }), /Approve images/);
  });
});
