import { realpath } from 'node:fs/promises';
import { bookmarkAddedAt } from './bookmark-dates.js';
import type { MediaFetchManifest } from './bookmark-media.js';
import { readJson, readJsonLines } from './fs.js';
import { bookmarkMediaManifestPath, twitterBookmarksCachePath } from './paths.js';
import type { BookmarkRecord } from './types.js';
import { captionHints, type PersonHint } from './bookmark-person-names.js';
import type { PersonIdentity } from './people-curation.js';

export interface BookmarkAssetDetails { bookmarkedAt: string | null; captionHint?: PersonHint }

export async function bookmarkAssetDetails(identities: PersonIdentity[] = []): Promise<Map<string, BookmarkAssetDetails>> {
  let manifest: MediaFetchManifest;
  try { manifest = await readJson<MediaFetchManifest>(bookmarkMediaManifestPath()); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw error;
  }
  const bookmarks = await readJsonLines<BookmarkRecord>(twitterBookmarksCachePath());
  const byId = new Map(bookmarks.map(bookmark => [bookmark.id, bookmark]));
  const hints = captionHints(manifest.entries, bookmarks, identities);
  const result = new Map<string, BookmarkAssetDetails>();
  for (const entry of manifest.entries) {
    if (entry.status !== 'downloaded' || !entry.localPath || entry.sourceUrl.includes('/profile_images/')) continue;
    let file: string;
    try { file = await realpath(entry.localPath); } catch { continue; }
    const bookmark = byId.get(entry.bookmarkId);
    const date = bookmark ? bookmarkAddedAt(bookmark) : null;
    const previous = result.get(file);
    result.set(file, {
      bookmarkedAt: previous?.bookmarkedAt && (!date || previous.bookmarkedAt > date) ? previous.bookmarkedAt : date,
      captionHint: hints.get(entry.localPath),
    });
  }
  return result;
}
