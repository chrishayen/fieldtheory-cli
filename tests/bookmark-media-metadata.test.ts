import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stampBookmarkMedia, writeMediaDate } from '../src/bookmark-media-metadata.js';
import { bookmarkAssetDetails } from '../src/bookmark-asset-details.js';
import { scanAssets } from '../src/asset-browser-catalog.js';
import { MediaDateWriter } from '../src/media-date-writer.js';
import { personId } from '../src/people-curation.js';
import { bookmarkMediaDir, bookmarkMediaManifestPath } from '../src/paths.js';

const saved = '2026-10-20T02:32:06.091Z';
const bookmark = { id: 'one', tweetId: 'one', text: 'Alex Rivera', url: '', ingestedVia: 'graphql',
  sortIndex: '1879534234334959129', postedAt: '2026-09-30', syncedAt: '2026-10-20T03:00:00Z' };

const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXp/gIGCg4SFhoeIiYqSk5SVlpeYmZqio6SlpqeoqaqysrS0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFSRicoLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6e4KDhIWGh4iHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6w8TFxsfIycrS09TV1tfY2drj5OXm5+jp6vHy8/T19vf4+fr/2gAMAwEAAhEDEQA/APn+iiigD//Z';

async function fixture(fn: (dir: string, file: string, entry: any) => Promise<void>) {
  const previous = process.env.FT_DATA_DIR;
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-dates-'));
  process.env.FT_DATA_DIR = dir;
  try {
    await mkdir(bookmarkMediaDir(), { recursive: true });
    const file = path.join(bookmarkMediaDir(), 'photo.jpg');
    await writeFile(file, 'image data');
    const entry = { bookmarkId: 'one', tweetId: 'one', tweetUrl: '', localPath: file,
      sourceUrl: 'https://pbs.twimg.com/media/one.jpg', status: 'downloaded', fetchedAt: '2026-10-20T03:00:00Z' };
    await writeFile(path.join(dir, 'bookmarks.jsonl'), JSON.stringify(bookmark) + '\n');
    await writeFile(bookmarkMediaManifestPath(), JSON.stringify({ schemaVersion: 1, entries: [entry] }));
    await fn(dir, file, entry);
  } finally {
    if (previous === undefined) delete process.env.FT_DATA_DIR; else process.env.FT_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test('date backfill handles existing media and avoids repeating successful writes', async () => {
  await fixture(async (_dir, file) => {
    let writes = 0;
    const writeDate = async (target: string, iso: string) => {
      assert.equal(target, file); assert.equal(iso, saved); writes++;
      await utimes(target, new Date(iso), new Date(iso));
    };
    assert.equal((await stampBookmarkMedia({ writeDate })).updated, 1);
    assert.equal((await stampBookmarkMedia({ writeDate })).updated, 0);
    assert.equal(writes, 1);
    const manifest = JSON.parse(await readFile(bookmarkMediaManifestPath(), 'utf8'));
    assert.equal(manifest.entries[0].bookmarkedAt, saved);
    assert.equal(manifest.entries[0].dateStampedAt, saved);
    assert.equal((await stat(file)).mtime.toISOString(), saved);
  });
});

test('date backfill does not invent missing dates or stamp author avatars', async () => {
  await fixture(async (dir, _file, entry) => {
    await writeFile(path.join(dir, 'bookmarks.jsonl'), JSON.stringify({ ...bookmark, sortIndex: null }) + '\n');
    const writeDate = async () => { throw new Error('Must not write'); };
    assert.equal((await stampBookmarkMedia({ writeDate })).missingDates, 1);
    await writeFile(bookmarkMediaManifestPath(), JSON.stringify({ entries: [{ ...entry, sourceUrl: 'https://pbs.twimg.com/profile_images/a.jpg' }] }));
    assert.equal((await stampBookmarkMedia({ writeDate })).missingDates, 0);
  });
});

test('date backfill checkpoints errors without marking an unstamped file complete', async () => {
  await fixture(async () => {
    await assert.rejects(stampBookmarkMedia({ writeDate: async () => { throw new Error('write failed'); } }), /write failed/);
    const manifest = JSON.parse(await readFile(bookmarkMediaManifestPath(), 'utf8'));
    assert.equal(manifest.entries[0].dateStampedAt, undefined);
    assert.equal(manifest.entries[0].status, 'downloaded');
  });
});

test('date backfill rejects links outside the media archive', async () => {
  await fixture(async (dir, file) => {
    const external = path.join(dir, 'outside.jpg');
    await writeFile(external, 'outside archive');
    await rm(file); await symlink(external, file);
    await assert.rejects(stampBookmarkMedia({ writeDate: async () => {} }), /outside its archive/);
  });
});

test('asset catalog combines named people while exposing bookmark dates without face feature vectors', async () => {
  await fixture(async (dir, file, entry) => {
    const second = path.join(bookmarkMediaDir(), 'second.jpg');
    await writeFile(second, 'other image data');
    await writeFile(bookmarkMediaManifestPath(), JSON.stringify({ entries: [entry, { ...entry, localPath: second }] }));
    await writeFile(path.join(dir, 'people-catalog.json'), JSON.stringify({ schemaVersion: 3,
      groups: [
        { id: 'person-one', name: 'Alex Rivera', samples: [[1, 0]] },
        { id: 'person-two', name: 'Alex Rivera', samples: [[0, 1]] },
      ],
      assets: {
        [file]: { status: 'complete', groupIds: ['person-one'] },
        [second]: { status: 'complete', groupIds: ['person-two'] },
      } }));
    const details = await bookmarkAssetDetails();
    assert.equal(details.get(file)?.bookmarkedAt, saved);
    const catalog = await scanAssets([{ directory: bookmarkMediaDir(), source: 'Bookmarks' }]);
    assert.equal(catalog.assets.length, 2);
    assert.ok(catalog.assets.every(asset => asset.bookmarkedAt === saved));
    assert.equal(new Set(catalog.assets.map(asset => asset.people[0].id)).size, 1);
    assert.ok(catalog.assets.every(asset => asset.people[0].name === 'Alex Rivera' && asset.people[0].inferred));
    assert.ok(!JSON.stringify(catalog.assets).includes('samples'));
  });
});

test('caption-only candidates are visible without claiming a face match or approving a dataset image', async () => {
  await fixture(async (dir) => {
    const id = personId('Alex Rivera');
    await writeFile(path.join(dir, 'people-curation.json'), JSON.stringify({ schemaVersion: 1,
      identities: [{ id, name: 'Alex Rivera', aliases: [] }], reviews: {} }));
    const catalog = await scanAssets([{ directory: bookmarkMediaDir(), source: 'Bookmarks' }]);
    assert.equal(catalog.assets[0].people[0].name, 'Alex Rivera');
    assert.deepEqual(catalog.assets[0].captionMentions, [id]);
    assert.deepEqual(catalog.assets[0].faceMatches, []);
    assert.deepEqual(catalog.assets[0].review, {});
    assert.equal(catalog.assets[0].recognition, 'pending');
  });
});

test('Reddit stays browsable while stored matches and reviews cannot put it in person groups', async () => {
  await fixture(async (dir, file) => {
    const root = [{ directory: bookmarkMediaDir(), source: 'Reddit' }];
    const asset = (await scanAssets(root)).assets[0];
    const id = personId('Alex Rivera');
    await writeFile(path.join(dir, 'people-catalog.json'), JSON.stringify({ schemaVersion: 3,
      groups: [{ id: 'face', name: 'Alex Rivera' }], assets: { [file]: { status: 'complete', groupIds: ['face'] } } }));
    await writeFile(path.join(dir, 'people-curation.json'), JSON.stringify({ schemaVersion: 1,
      identities: [{ id, name: 'Alex Rivera', aliases: [] }],
      reviews: { [asset.id]: { [id]: { name: 'Alex Rivera', state: 'approved', caption: '' } } } }));
    const result = (await scanAssets(root)).assets[0];
    assert.equal(result.id, asset.id);
    assert.equal(result.recognition, 'excluded');
    assert.deepEqual(result.people, []);
    assert.deepEqual(result.suggestedPeople, []);
    assert.deepEqual(result.review, {});
  });
});

test('ExifTool writes a lossless JPEG date with milliseconds, timezone, and filesystem mtime', async t => {
  try { execFileSync('exiftool', ['-ver']); } catch { t.skip('ExifTool is not installed'); return; }
  // A valid 1x1 JPEG, generated independently of the metadata writer.

  await fixture(async (_dir, file) => {
    await writeFile(file, Buffer.from(jpeg, 'base64'));
    const before = execFileSync('exiftool', ['-b', '-ImageDataHash', '-api', 'RequestAll=3', file]).toString();
    await writeMediaDate(file, saved);
    const tags = JSON.parse(execFileSync('exiftool', ['-j', '-SubSecDateTimeOriginal', '-DateCreated', file]).toString())[0];
    assert.equal(tags.SubSecDateTimeOriginal, '2026:10:20 02:32:06.091+00:00');
    assert.equal(tags.DateCreated, '2026:10:20 02:32:06.091Z');
    assert.equal((await stat(file)).mtime.toISOString(), saved);
    const after = execFileSync('exiftool', ['-b', '-ImageDataHash', '-api', 'RequestAll=3', file]).toString();
    assert.ok(before); assert.equal(after, before);
  });
});

test('persistent ExifTool writer reports per-file failures and keeps subsequent writes synchronized', async t => {
  try { execFileSync('exiftool', ['-ver']); } catch { t.skip('ExifTool is not installed'); return; }
  await fixture(async (dir, file) => {
    await writeFile(file, Buffer.from(jpeg, 'base64'));
    const writer = new MediaDateWriter();
    try {
      await writer.write(file, saved);
      await assert.rejects(writer.write(path.join(dir, 'missing.jpg'), saved), /status 1/);
      const later = '2026-10-21T01:02:03.456Z';
      await writer.write(file, later);
      const tags = JSON.parse(execFileSync('exiftool', ['-j', '-SubSecDateTimeOriginal', file]).toString())[0];
      assert.equal(tags.SubSecDateTimeOriginal, '2026:10:21 01:02:03.456+00:00');
      assert.equal((await stat(file)).mtime.toISOString(), later);
    } finally { await writer.close(); }
  });
});
