import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BookmarkMediaStorage } from '../src/bookmark-media-storage.js';
import type { MediaFetchEntry } from '../src/bookmark-media.js';

async function fixture(fn: (root: string, storage: BookmarkMediaStorage) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'ft-media-storage-'));
  try { await fn(root, new BookmarkMediaStorage(root)); }
  finally { await rm(root, { recursive: true, force: true }); }
}

const media = {
  tweetId: '123', sourceUrl: 'https://pbs.twimg.com/media/photo', contentType: 'image/jpeg',
  isProfileImage: false, bookmarkedAt: '2026-10-20T02:32:06.091Z', fetchedAt: '2026-11-05T18:00:00Z',
};
function entry(localPath: string): MediaFetchEntry {
  return { bookmarkId: '123', tweetId: '123', tweetUrl: '', sourceUrl: media.sourceUrl,
    status: 'downloaded', fetchedAt: media.fetchedAt, localPath };
}

test('storage partitions by the local bookmark day, with explicit handling of avatars and unknown dates', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    await fixture(async (root, storage) => {
      const buffer = Buffer.from('image bytes');
      const file = await storage.save(buffer, media);
      assert.equal(path.dirname(file), path.join(root, '2026-10-19'));
      assert.match(path.basename(file), /^123-[a-f0-9]{16}\.jpg$/);
      assert.deepEqual(await readFile(file), buffer);

      const undated = await storage.save(buffer, { ...media, bookmarkedAt: null });
      assert.equal(path.dirname(undated), path.join(root, 'undated'));
      const avatar = await storage.save(buffer, { ...media, isProfileImage: true });
      assert.equal(path.dirname(avatar), path.join(root, '2026-11-05'));
      assert.match(path.basename(avatar), /^[a-f0-9]{16}\.jpg$/);
    });
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
});

test('storage resolves moved downloads throughout the archive and preserves existing paths', async () => {
  await fixture(async (root, storage) => {
    const dated = path.join(root, '2026-10-19');
    await mkdir(dated);
    const moved = path.join(dated, 'photo.jpg');
    const avatar = path.join(root, 'avatar.jpg');
    await writeFile(moved, 'photo');
    await writeFile(avatar, 'avatar');
    const entries = [entry(path.join(root, 'photo.jpg')), entry(avatar), entry(path.join(root, 'missing.jpg'))];
    await storage.reconcile(entries);
    assert.equal(entries[0].localPath, moved);
    assert.equal(entries[1].localPath, avatar);
    assert.equal(entries[2].localPath, undefined);
    await storage.reconcile(entries);
    assert.equal(entries[0].localPath, moved);
  });
});

test('storage refuses to guess between duplicate filenames while retaining an exact path', async () => {
  await fixture(async (root, storage) => {
    const paths = ['2026-10-19', '2026-10-20'].map(day => path.join(root, day, 'photo.jpg'));
    for (const file of paths) {
      await mkdir(path.dirname(file));
      await writeFile(file, 'photo');
    }
    const exact = entry(paths[1]);
    await storage.reconcile([exact]);
    assert.equal(exact.localPath, paths[1]);
    await assert.rejects(storage.reconcile([entry(path.join(root, 'photo.jpg'))]), /Ambiguous bookmark media filename/);
  });
});

test('storage ignores broken file links and does not follow directory links', async () => {
  await fixture(async (root, storage) => {
    await symlink(path.join(root, 'absent.jpg'), path.join(root, 'broken.jpg'));
    await symlink(root, path.join(root, 'loop'));
    const missing = entry(path.join(root, 'broken.jpg'));
    await storage.reconcile([missing]);
    assert.equal(missing.localPath, undefined);
  });
});
