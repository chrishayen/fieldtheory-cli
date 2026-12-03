import type { BookmarkRecord } from './types.js';

/** X bookmark ordering keys encode Unix milliseconds in their upper bits.
 * https://github.com/mikf/gallery-dl/blob/master/gallery_dl/extractor/twitter.py
 * Tweet snowflakes use a different shift and epoch; never decode these as tweets.
 */
export function bookmarkAddedAt(record: Pick<BookmarkRecord, 'sortIndex' | 'bookmarkedAt' | 'postedAt' | 'syncedAt' | 'ingestedVia'>): string | null {
  let milliseconds: number;
  if (record.ingestedVia === 'graphql') {
    if (!record.sortIndex || !/^\d{1,20}$/.test(record.sortIndex)) return null;
    milliseconds = Number(BigInt(record.sortIndex) >> 20n);
  } else {
    milliseconds = Date.parse(record.bookmarkedAt ?? '');
  }
  const posted = Date.parse(record.postedAt ?? '');
  const synced = Date.parse(record.syncedAt);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < Date.UTC(2006, 0, 1) ||
      !Number.isFinite(synced) || milliseconds > synced + 5 * 60_000 ||
      (Number.isFinite(posted) && milliseconds < posted)) return null;
  return new Date(milliseconds).toISOString();
}

export function sanitizeBookmarkedAt(record: BookmarkRecord): BookmarkRecord {
  const bookmarkedAt = bookmarkAddedAt(record);
  return (record.bookmarkedAt ?? null) === bookmarkedAt ? record : { ...record, bookmarkedAt };
}
