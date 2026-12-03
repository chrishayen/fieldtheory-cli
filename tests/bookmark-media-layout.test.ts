import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fetchBookmarkMediaBatch } from '../src/bookmark-media.js';
import { stampBookmarkMedia } from '../src/bookmark-media-metadata.js';
import { bookmarkMediaDir, bookmarkMediaManifestPath, twitterBookmarksCachePath } from '../src/paths.js';
import type { BookmarkRecord } from '../src/types.js';

const saved = '2026-10-20T02:32:06.091Z';
const photo = 'https://pbs.twimg.com/media/photo.jpg';
const bookmark: BookmarkRecord = {
  id: '123', tweetId: '123', text: '', url: '', ingestedVia: 'graphql',
  sortIndex: String(BigInt(Date.parse(saved)) << 20n),
  syncedAt: '2026-11-05T18:00:00Z', media: [photo],
};

async function fixture(fn: (gets: string[]) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'ft-media-layout-'));
  const previous = process.env.FT_DATA_DIR;
  const timezone = process.env.TZ;
  const originalFetch = globalThis.fetch;
  const gets: string[] = [];
  process.env.FT_DATA_DIR = directory;
  process.env.TZ = 'America/New_York';
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const contentType = url.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg';
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-type': contentType } });
    gets.push(url);
    return new Response(Buffer.from(url), { headers: { 'content-type': contentType } });
  };
  try {
    await writeFile(twitterBookmarksCachePath(), JSON.stringify(bookmark) + '\n');
    await fn(gets);
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) delete process.env.FT_DATA_DIR; else process.env.FT_DATA_DIR = previous;
    if (timezone === undefined) delete process.env.TZ; else process.env.TZ = timezone;
    await rm(directory, { recursive: true, force: true });
  }
}

test('downloads put post and quoted media in the bookmark date folder and reuse shared URLs', async () => {
  await fixture(async gets => {
    await writeFile(twitterBookmarksCachePath(), JSON.stringify({
      ...bookmark, authorProfileImageUrl: 'https://pbs.twimg.com/profile_images/avatar_normal.jpg',
      quotedTweet: { id: '456', url: '', text: '', media: [photo, 'https://video.twimg.com/video.mp4'] },
    }) + '\n');
    const result = await fetchBookmarkMediaBatch();
    assert.equal(result.downloaded, 4);
    assert.equal(gets.length, 3);
    const entries = result.entries.filter(entry => !entry.sourceUrl.includes('/profile_images/'));
    assert.ok(entries.every(entry => path.dirname(entry.localPath!) === path.join(bookmarkMediaDir(), '2026-10-19')));
    assert.equal(entries.find(entry => entry.tweetId === '123')?.localPath,
      entries.find(entry => entry.tweetId === '456' && entry.sourceUrl === photo)?.localPath);
    const video = entries.find(entry => entry.sourceUrl.endsWith('.mp4'))!;
    assert.match(video.localPath!, /456-[a-f0-9]{16}\.mp4$/);
    assert.deepEqual(await readFile(video.localPath!), Buffer.from(video.sourceUrl));
    const avatar = result.entries.find(entry => entry.sourceUrl.includes('/profile_images/'))!;
    const fetched = new Date(avatar.fetchedAt);
    const day = `${fetched.getFullYear()}-${String(fetched.getMonth() + 1).padStart(2, '0')}-${String(fetched.getDate()).padStart(2, '0')}`;
    assert.equal(path.dirname(avatar.localPath!), path.join(bookmarkMediaDir(), day));
  });
});

test('sync refreshes moved paths before coverage checks and downstream date processing, even with a zero limit', async () => {
  await fixture(async gets => {
    const first = await fetchBookmarkMediaBatch();
    const file = first.entries[0].localPath!;
    // The file is in a date folder, but the manifest still describes its former location.
    first.entries[0].localPath = path.join(bookmarkMediaDir(), path.basename(file));
    await writeFile(bookmarkMediaManifestPath(), JSON.stringify(first));
    const second = await fetchBookmarkMediaBatch({ limit: 0 });
    assert.equal(second.processed, 0);
    assert.equal(gets.length, 1);
    assert.equal(second.entries[0].localPath, file);
    const manifest = JSON.parse(await readFile(bookmarkMediaManifestPath(), 'utf8'));
    assert.equal(manifest.entries[0].localPath, file);
    let stamped = false;
    await stampBookmarkMedia({ writeDate: async (target, iso) => {
      assert.equal(target, file);
      assert.equal(iso, saved);
      stamped = true;
    } });
    assert.equal(stamped, true);
  });
});

test('sync downloads a missing local file again instead of treating its manifest entry as covered', async () => {
  await fixture(async gets => {
    const first = await fetchBookmarkMediaBatch();
    await rm(first.entries[0].localPath!);
    const second = await fetchBookmarkMediaBatch();
    assert.equal(second.downloaded, 1);
    assert.equal(gets.length, 2);
    assert.equal(second.entries[0].localPath, first.entries[0].localPath);
    assert.deepEqual(await readFile(second.entries[0].localPath!), Buffer.from(photo));
  });
});
