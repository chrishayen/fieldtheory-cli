import { createHash } from 'node:crypto';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MediaFetchEntry } from './bookmark-media.js';

interface MediaFile {
  tweetId: string;
  sourceUrl: string;
  contentType?: string;
  isProfileImage: boolean;
  bookmarkedAt: string | null;
  fetchedAt: string;
}

function extension(contentType: string | undefined, sourceUrl: string): string {
  if (contentType?.includes('jpeg')) return '.jpg';
  if (contentType?.includes('png')) return '.png';
  if (contentType?.includes('gif')) return '.gif';
  if (contentType?.includes('webp')) return '.webp';
  if (contentType?.includes('mp4')) return '.mp4';
  try {
    const ext = path.extname(new URL(sourceUrl).pathname);
    if (ext) return ext;
  } catch {}
  return '.bin';
}

function localDate(iso: string | null): string {
  if (!iso) return 'undated';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid bookmark media date: ${iso}`);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Owns archive paths and resolves files independently of their date partition. */
export class BookmarkMediaStorage {
  constructor(private readonly directory: string) {}

  async save(buffer: Buffer, media: MediaFile): Promise<string> {
    const digest = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const ext = extension(media.contentType, media.sourceUrl);
    const filename = media.isProfileImage ? `${digest}${ext}` : `${media.tweetId}-${digest}${ext}`;
    const partition = localDate(media.isProfileImage ? media.fetchedAt : media.bookmarkedAt);
    const directory = path.join(this.directory, partition);
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, filename);
    await writeFile(file, buffer);
    return file;
  }

  /** Refresh paths after files are moved; absent downloads must be fetched again. */
  async reconcile(entries: MediaFetchEntry[]): Promise<void> {
    const downloaded = entries.filter(entry => entry.status === 'downloaded' && entry.localPath);
    if (!downloaded.length) return;
    const files = new Map<string, string[]>();
    const visit = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const file = path.resolve(directory, entry.name);
        if (entry.isDirectory()) {
          await visit(file);
          continue;
        }
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          try { isFile = (await stat(file)).isFile(); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
        if (isFile) {
          const matches = files.get(entry.name) ?? [];
          matches.push(file);
          files.set(entry.name, matches);
        }
      }
    };
    await visit(this.directory);
    for (const entry of downloaded) {
      const matches = files.get(path.basename(entry.localPath!)) ?? [];
      if (matches.includes(path.resolve(entry.localPath!))) continue;
      if (matches.length > 1) throw new Error(`Ambiguous bookmark media filename: ${path.basename(entry.localPath!)}`);
      entry.localPath = matches[0];
    }
  }
}
