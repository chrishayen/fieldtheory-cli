import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { collectPeopleJobs } from '../src/people-jobs.js';
import { assetRoots, scanMediaArchive } from '../src/media-archive.js';

test('recognition excludes Reddit, avatars/audio, and reuses real-file identities across eligible sources', async () => {
  const previous = process.env.FT_DATA_DIR;
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-people-sources-')); process.env.FT_DATA_DIR = dir;
  try {
    for (const relative of ['media/bookmark.jpg', 'media/avatar.jpg', 'profile-media/profile/picture.jpg',
      'profile-media/instagram/account/picture.jpg', 'subreddit-media/community/picture.jpg', 'media/audio.mp3']) {
      const file = path.join(dir, relative); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'media');
    }
    await symlink(path.join(dir, 'media/bookmark.jpg'), path.join(dir, 'profile-media/profile/reuse.jpg'));
    await writeFile(path.join(dir, 'shared.jpg'), 'shared dataset photo');
    await symlink(path.join(dir, 'shared.jpg'), path.join(dir, 'profile-media/profile/shared.jpg'));
    await writeFile(path.join(dir, 'media-manifest.json'), JSON.stringify({ entries: [{ bookmarkId: 'one', status: 'downloaded',
      sourceUrl: 'https://pbs.twimg.com/profile_images/x.jpg', localPath: path.join(dir, 'media/avatar.jpg') }] }));
    const jobs = await collectPeopleJobs([]);
    assert.equal(jobs.length, 4);
    assert.ok(jobs.some(job => job.path === path.join(dir, 'shared.jpg')));
    assert.ok(jobs.every(job => !job.path.endsWith('avatar.jpg') && !job.path.endsWith('.mp3')));
    assert.ok(jobs.every(job => !job.path.includes('subreddit-media')));
    const archive = await scanMediaArchive(assetRoots());
    assert.deepEqual([...new Set(archive.assets.map(asset => asset.source))].sort(), ['Bookmarks', 'Instagram', 'Reddit', 'X']);
    assert.equal(archive.assets.filter(asset => asset.name === 'reuse.jpg').length, 0);
  } finally {
    if (previous === undefined) delete process.env.FT_DATA_DIR; else process.env.FT_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
