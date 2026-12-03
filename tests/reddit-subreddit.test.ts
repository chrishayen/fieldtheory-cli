import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fetchSubredditMedia } from '../src/reddit-subreddit.js';
import type { runRedditProcess } from '../src/reddit-process.js';

async function fixture(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-reddit-archive-'));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const dependencies = (runProcess: typeof runRedditProcess) => ({
  resolvePython: async () => 'fixture-python',
  loadSession: () => ({ cookies: { reddit_session: 'synthetic-secret' }, browser: 'firefox' as const }),
  runProcess,
});

test('subreddit archive persists status, reuses history path, and never saves credentials', async () => {
  await fixture(async outputDir => {
    let count = 0;
    const deps = dependencies(async request => {
      count++;
      assert.equal(request.cookies.reddit_session, 'synthetic-secret');
      assert.equal(request.browser, 'firefox');
      assert.equal(request.archivePath, path.join(outputDir, 'downloads.sqlite3'));
      assert.equal(request.listingUrl, 'https://www.reddit.com/r/pics/new/');
      assert.equal(JSON.parse(await readFile(path.join(outputDir, 'manifest.json'), 'utf8')).status, 'running');
      if (count === 1) await writeFile(request.archivePath, 'existing history');
      else assert.equal(await readFile(request.archivePath, 'utf8'), 'existing history');
      return { exitCode: 0, interrupted: false };
    });
    assert.equal((await fetchSubredditMedia('r/pics', { outputDir }, deps)).status, 'complete');
    assert.equal((await fetchSubredditMedia('r/pics', { outputDir, limit: 5 }, deps)).status, 'limited');
    const saved = await readFile(path.join(outputDir, 'manifest.json'), 'utf8');
    assert.doesNotMatch(saved, /synthetic-secret|"cookies"\s*:|reddit_session|token_v2/);
    await assert.rejects(access(path.join(outputDir, '.reddit-downloading')));
  });
});

test('subreddit failures, worker crashes, and interruption preserve media and report incomplete runs', async () => {
  await fixture(async outputDir => {
    await writeFile(path.join(outputDir, 'saved.jpg'), 'existing media');
    for (const [status, outcome] of [
      ['partial', { exitCode: 4, interrupted: false }],
      ['partial', { exitCode: null, interrupted: false }],
      ['interrupted', { exitCode: 1, interrupted: true }],
    ] as const) {
      const result = await fetchSubredditMedia('r/pics', { outputDir }, dependencies(async () => outcome));
      assert.equal(result.status, status);
    }
    const result = await fetchSubredditMedia('r/pics', { outputDir }, dependencies(async () => { throw new Error('worker failed'); }));
    assert.equal(result.status, 'partial');
    assert.match(result.error!, /worker failed/);
    assert.equal(await readFile(path.join(outputDir, 'saved.jpg'), 'utf8'), 'existing media');
  });
});

test('network-block results explain whether browser cookies were sent and keep JSON credential-free', async () => {
  await fixture(async outputDir => {
    const deps = dependencies(async () => ({ exitCode: 4, interrupted: false, failureReason: 'reddit-network-block' }));
    const browserResult = await fetchSubredditMedia('r/pics', { outputDir }, deps);
    assert.equal(browserResult.sessionSource, 'browser-cookies');
    assert.equal(browserResult.status, 'partial');
    assert.match(browserResult.error!, /Browser cookies and a matching browser request profile were sent/);
    assert.match(browserResult.error!, /same browser profile/);
    let progress = '';
    const anonymousResult = await fetchSubredditMedia('r/pics', { outputDir, onProgress: message => { progress += message; } },
      { ...deps, loadSession: () => ({ cookies: {}, browser: 'chrome' }) });
    assert.equal(anonymousResult.sessionSource, 'none');
    assert.equal(anonymousResult.failureReason, 'reddit-network-block');
    assert.match(anonymousResult.error!, /No browser cookies were sent/);
    assert.match(anonymousResult.error!, /--browser chrome/);
    assert.match(progress, /no browser cookies selected/);
    const manifest = await readFile(anonymousResult.manifestPath, 'utf8');
    assert.deepEqual(JSON.parse(manifest), JSON.parse(JSON.stringify(anonymousResult)));
    assert.doesNotMatch(manifest, /synthetic-secret/);
  });
});

test('subreddit archive rejects invalid bounds before resolving runtime or loading a session', async () => {
  const deps = dependencies(async () => { throw new Error('Must not run'); });
  deps.resolvePython = async () => { throw new Error('Must not resolve'); };
  for (const limit of [0, -1, 1.2, NaN, Infinity]) {
    await assert.rejects(fetchSubredditMedia('r/pics', { limit }, deps), /positive integer/);
  }
  for (const delayMs of [-1, 0.5, NaN, Infinity]) {
    await assert.rejects(fetchSubredditMedia('r/pics', { delayMs }, deps), /non-negative integer/);
  }
  await assert.rejects(fetchSubredditMedia('r/pics', { signal: AbortSignal.abort() }, deps), /abort/i);
});

test('subreddit archives protect other archives and concurrent downloads', async () => {
  await fixture(async outputDir => {
    const deps = dependencies(async () => { throw new Error('Must not run'); });
    await writeFile(path.join(outputDir, 'manifest.json'), JSON.stringify({ schemaVersion: 1, platform: 'reddit', subreddit: 'aww' }));
    await assert.rejects(fetchSubredditMedia('r/pics', { outputDir }, deps), /different archive/);
    await writeFile(path.join(outputDir, 'manifest.json'), '{invalid');
    await assert.rejects(fetchSubredditMedia('r/pics', { outputDir }, deps), /JSON/);
    await mkdir(path.join(outputDir, '.reddit-downloading'));
    await assert.rejects(fetchSubredditMedia('r/pics', { outputDir }, deps), /already owns/);
    await access(path.join(outputDir, '.reddit-downloading'));
  });
});
