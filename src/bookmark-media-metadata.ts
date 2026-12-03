import { execFile } from 'node:child_process';
import { realpath, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { bookmarkAddedAt } from './bookmark-dates.js';
import type { MediaFetchManifest } from './bookmark-media.js';
import { readJson, readJsonLines, writeJson } from './fs.js';
import { bookmarkMediaDir, bookmarkMediaManifestPath, twitterBookmarksCachePath } from './paths.js';
import type { BookmarkRecord } from './types.js';
import { MediaDateWriter, mediaDateArguments } from './media-date-writer.js';

const exec = promisify(execFile);

/** ExifTool changes tags without re-encoding image pixels. All times are UTC. */
export async function writeMediaDate(file: string, iso: string): Promise<void> {
  try {
    await exec('exiftool', mediaDateArguments(file, iso),
    { timeout: 60000, windowsHide: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Bookmark image dates require ExifTool. Install exiftool and make it available on PATH, then rerun ft people.');
    throw error;
  }
  const date = new Date(iso);
  await utimes(file, date, date);
}

/** Backfill saved files too, without downloading them again. */
export async function stampBookmarkMedia(options: {
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  writeDate?: typeof writeMediaDate;
} = {}): Promise<{ updated: number; missingDates: number }> {
  const manifest = await readJson<MediaFetchManifest>(bookmarkMediaManifestPath());
  const bookmarks = new Map((await readJsonLines<BookmarkRecord>(twitterBookmarksCachePath())).map(b => [b.id, b]));
  const files = new Map<string, { date: string; entries: MediaFetchManifest['entries'] }>();
  let missingDates = 0;
  for (const entry of manifest.entries) {
    if (entry.status !== 'downloaded' || !entry.localPath || entry.sourceUrl.includes('/profile_images/')) continue;
    const bookmark = bookmarks.get(entry.bookmarkId);
    entry.bookmarkedAt = bookmark ? bookmarkAddedAt(bookmark) : null;
    if (!entry.bookmarkedAt) { missingDates++; continue; }
    const file = path.resolve(entry.localPath);
    const group = files.get(file) ?? { date: entry.bookmarkedAt, entries: [] };
    if (entry.bookmarkedAt > group.date) group.date = entry.bookmarkedAt;
    group.entries.push(entry);
    files.set(file, group);
  }
  let updated = 0;
  const root = await realpath(bookmarkMediaDir());
  const writer = options.writeDate ? undefined : new MediaDateWriter();
  try {
    for (const [file, group] of files) {
      if (options.signal?.aborted) break;
      let resolved: string;
      try { resolved = await realpath(file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        options.onProgress?.(`Skipping missing bookmark media: ${path.basename(file)}`);
        continue;
      }
      if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error(`Bookmark media is outside its archive: ${file}`);
      const info = await stat(resolved);
      if (group.entries.every(e => e.dateStampedAt === group.date) && Math.abs(info.mtimeMs - Date.parse(group.date)) < 1) continue;
      options.onProgress?.(`Setting bookmark date: ${path.basename(file)}`);
      await (options.writeDate ?? ((file, date) => writer!.write(file, date)))(resolved, group.date);
      for (const entry of group.entries) entry.dateStampedAt = group.date;
      updated++;
      if (updated % 25 === 0) await writeJson(bookmarkMediaManifestPath(), manifest);
    }
  } finally {
    await writer?.close();
    await writeJson(bookmarkMediaManifestPath(), manifest);
  }
  return { updated, missingDates };
}
