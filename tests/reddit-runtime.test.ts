import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, access, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installRedditRuntime, verifyRedditRuntime, REDDIT_GALLERY_DL_VERSION, REDDIT_YT_DLP_VERSION } from '../src/reddit-runtime.js';

test('Reddit runtime pins match the packaged installer requirements', async () => {
  const requirements = await readFile(new URL('../python/reddit-requirements.txt', import.meta.url), 'utf8');
  assert.match(requirements, new RegExp(`^gallery-dl==${REDDIT_GALLERY_DL_VERSION.replaceAll('.', '\\.')}\n`));
  assert.ok(requirements.includes(`yt-dlp==${REDDIT_YT_DLP_VERSION}\n`));
});

test('Reddit setup reports missing Python, releases its own lock, and respects another installer', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-reddit-runtime-'));
  const previous = process.env.FT_DATA_DIR;
  process.env.FT_DATA_DIR = dir;
  const lock = path.join(dir, 'tools', 'reddit.installing');
  try {
    const missing = path.join(dir, 'missing-python');
    await assert.rejects(verifyRedditRuntime(missing), /ft install reddit/);
    await assert.rejects(installRedditRuntime({ python: missing }), /Python 3.10/);
    await assert.rejects(access(lock));
    await mkdir(lock);
    await assert.rejects(installRedditRuntime({ python: missing }), /already running/);
    await access(lock);
  } finally {
    if (previous === undefined) delete process.env.FT_DATA_DIR;
    else process.env.FT_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
