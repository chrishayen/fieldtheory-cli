import test from 'node:test';
import assert from 'node:assert/strict';
import { bookmarkAddedAt, sanitizeBookmarkedAt } from '../src/bookmark-dates.js';
import type { BookmarkRecord } from '../src/types.js';

const saved = '2026-10-20T02:32:06.091Z';
const record: BookmarkRecord = { id: '1', tweetId: '1', url: '', text: '', ingestedVia: 'graphql',
  postedAt: '2026-09-30T21:27:13Z', syncedAt: '2026-10-20T03:00:00Z', sortIndex: '1879534234334959129' };

test('bookmark dates use Unix milliseconds above bit 20, preserving millisecond precision', () => {
  assert.equal(bookmarkAddedAt(record), saved);
  assert.equal(sanitizeBookmarkedAt(record).bookmarkedAt, saved);
  assert.strictEqual(sanitizeBookmarkedAt({ ...record, bookmarkedAt: saved }).bookmarkedAt, saved);
});

test('bookmark dates reject malformed, future, and pre-post keys without substituting other dates', () => {
  for (const sortIndex of [null, '', 'not-a-key', '-1', '1', '9'.repeat(100),
    String(BigInt(Date.parse('2026-09-01')) << 20n), String(BigInt(Date.parse('2026-11-01')) << 20n)]) {
    assert.equal(bookmarkAddedAt({ ...record, sortIndex }), null, String(sortIndex));
  }
  assert.equal(bookmarkAddedAt({ ...record, syncedAt: 'bad' }), null);
});

test('API dates retain their supplied value and never use tweet or download timestamps', () => {
  assert.equal(bookmarkAddedAt({ ...record, ingestedVia: 'api', bookmarkedAt: saved }), saved);
  assert.equal(bookmarkAddedAt({ ...record, ingestedVia: 'api', bookmarkedAt: null }), null);
});
