import test from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:buffer';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { peopleCatalogPath, peopleIndexPath, readPeopleCatalog } from '../src/bookmark-people-store.js';

test('gallery catalog stays readable when recognition state exceeds the JavaScript string limit', async () => {
  const previous = process.env.FT_DATA_DIR;
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-people-catalog-'));
  process.env.FT_DATA_DIR = dir;
  try {
    await writeFile(peopleIndexPath(), 'recognition state belongs to the Python worker');
    await truncate(peopleIndexPath(), constants.MAX_STRING_LENGTH + 1);
    const catalog = { schemaVersion: 3, total: 1, groups: [{ id: 'a', name: 'Alex Rivera' }],
      assets: { 'photo.jpg': { status: 'complete', groupIds: ['a'] } } };
    await writeFile(peopleCatalogPath(), JSON.stringify(catalog));
    assert.deepEqual(await readPeopleCatalog(), catalog);
    await writeFile(peopleCatalogPath(), JSON.stringify({ ...catalog, schemaVersion: 1 }));
    await assert.rejects(readPeopleCatalog, /rebuild/i);
  } finally {
    if (previous === undefined) delete process.env.FT_DATA_DIR; else process.env.FT_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
