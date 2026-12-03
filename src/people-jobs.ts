import { scanMediaArchive, assetRoots, type AssetRoot } from './media-archive.js';
import { readJson, readJsonLines } from './fs.js';
import { bookmarkMediaManifestPath, twitterBookmarksCachePath } from './paths.js';
import { captionHints, type PersonHint } from './bookmark-person-names.js';
import type { PersonIdentity } from './people-curation.js';
import type { MediaFetchManifest } from './bookmark-media.js';
import type { BookmarkRecord } from './types.js';
import { supportsPeople } from './asset-people.js';

export interface PeopleJob { path: string; hint?: PersonHint }
export async function collectPeopleJobs(identities: PersonIdentity[], roots: AssetRoot[] = assetRoots()): Promise<PeopleJob[]> {
  const archive = await scanMediaArchive(roots);
  let manifest: MediaFetchManifest;
  try { manifest = await readJson<MediaFetchManifest>(bookmarkMediaManifestPath()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; manifest = { entries: [] } as unknown as MediaFetchManifest; }
  const hints = captionHints(manifest.entries, await readJsonLines<BookmarkRecord>(twitterBookmarksCachePath()), identities);
  const ignored = new Set(manifest.entries.filter(entry => entry.sourceUrl.includes('/profile_images/')).map(entry => entry.localPath));
  const jobs: (PeopleJob & { priority: number })[] = [];
  for (const asset of archive.assets) {
    const file = archive.files.get(asset.id)!;
    if (!supportsPeople(asset.source) || asset.kind === 'audio' || ignored.has(file)) continue;
    // The shared archive scanner authorizes file links and supplies their real targets.
    jobs.push({ path: file, hint: hints.get(file), priority: hints.has(file) ? 0 : asset.source === 'Bookmarks' ? 1 : 2 });
  }
  jobs.sort((a, b) => a.priority - b.priority || a.path.localeCompare(b.path));
  return jobs.map(({ path, hint }) => ({ path, hint }));
}
