import test from 'node:test';
import assert from 'node:assert/strict';
import { createBookmarkMediaRunner } from '../src/bookmark-media-runner.js';
import type { MediaFetchManifest } from '../src/bookmark-media.js';

const manifest: MediaFetchManifest = { schemaVersion: 1, generatedAt: '', limit: 0, maxBytes: 1024,
  processed: 0, downloaded: 0, skippedTooLarge: 0, failed: 0, entries: [] };
const ui = { createSpinner: () => ({ update() {}, stop() {} }), runWithSpinner: async <T>(_spinner: unknown, fn: () => Promise<T>) => fn() };

test('media runner processes existing downloads even when there are no pending downloads', async () => {
  const calls: string[] = [];
  const runner = createBookmarkMediaRunner(ui, {
    fetch: async () => { calls.push('download'); return manifest; },
    process: async options => {
      calls.push('dates-and-people');
      assert.notEqual(options.people, false);
      assert.ok(options.signal);
      return { dates: { updated: 1, missingDates: 0 } };
    },
  });
  assert.strictEqual(await runner(), manifest);
  assert.deepEqual(calls, ['download', 'dates-and-people']);
});

test('media runner forwards the skip-people choice while retaining date processing', async () => {
  let called = false;
  const runner = createBookmarkMediaRunner(ui, {
    fetch: async () => manifest,
    process: async options => {
      called = true; assert.equal(options.people, false);
      return { dates: { updated: 1, missingDates: 0 } };
    },
  });
  await runner({ people: false });
  assert.equal(called, true);
});

test('media runner does not start new processing after download cancellation', async () => {
  let interrupt: (() => void) | undefined;
  const runner = createBookmarkMediaRunner({ ...ui, createSpinner: (_render, options) => {
    interrupt = options.onSigint;
    return { update() {}, stop() {} };
  } }, {
    fetch: async options => { interrupt!(); assert.equal(options.signal?.aborted, true); return manifest; },
    process: async () => { throw new Error('Must not process cancelled downloads'); },
  });
  await runner();
});
