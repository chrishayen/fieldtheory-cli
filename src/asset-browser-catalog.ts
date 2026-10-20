import { createHash } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { bookmarkMediaDir, dataDir, profileMediaRootDir } from './paths.js';

const MEDIA_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.m4v': 'video/mp4', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
};

export interface AssetRoot { directory: string; source: string }
export interface MediaAsset {
  id: string;
  name: string;
  relativePath: string;
  source: string;
  collection: string;
  kind: 'image' | 'video' | 'audio';
  mime: string;
  bytes: number;
  modifiedAt: string;
}
export interface AssetCatalog {
  assets: MediaAsset[];
  files: Map<string, string>;
  warnings: string[];
  scannedAt: string;
}

export function assetRoots(extraDirectories: string[] = []): AssetRoot[] {
  return [
    { directory: bookmarkMediaDir(), source: 'Bookmarks' },
    { directory: profileMediaRootDir(), source: 'X' },
    { directory: path.join(dataDir(), 'subreddit-media'), source: 'Reddit' },
    ...extraDirectories.map(directory => ({ directory: path.resolve(directory), source: 'Custom' })),
  ];
}

/** Index media only. Directory symlinks are skipped; file links support Instagram reuse archives. */
export async function scanAssets(roots: AssetRoot[]): Promise<AssetCatalog> {
  const assets: MediaAsset[] = [];
  const files = new Map<string, string>();
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const pending = [path.resolve(root.directory)];
    while (pending.length) {
      const directory = pending.pop()!;
      let entries;
      try { entries = await readdir(directory, { withFileTypes: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || root.source === 'Custom') {
          warnings.push(`Could not read ${path.basename(directory)} (${root.source}).`);
        }
        continue;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) { pending.push(file); continue; }
        const mime = MEDIA_TYPES[path.extname(entry.name).toLowerCase()];
        if (!mime || (!entry.isFile() && !entry.isSymbolicLink())) continue;
        try {
          const resolved = await realpath(file);
          if (seen.has(resolved) || !MEDIA_TYPES[path.extname(resolved).toLowerCase()]) continue;
          const info = await stat(resolved);
          if (!info.isFile() || !info.size) continue;
          seen.add(resolved);
          const relativePath = path.relative(root.directory, file).split(path.sep).join('/');
          const parts = relativePath.split('/');
          const instagram = root.source === 'X' && parts[0] === 'instagram';
          const source = instagram ? 'Instagram' : root.source;
          const collection = instagram ? parts[1] || 'Instagram' :
            parts.length > 1 ? parts[0] : root.source === 'Custom' ? path.basename(root.directory) : root.source;
          const id = createHash('sha256').update(file).digest('hex').slice(0, 24);
          assets.push({ id, name: entry.name, relativePath, source, collection,
            kind: mime.split('/')[0] as MediaAsset['kind'], mime, bytes: info.size,
            modifiedAt: info.mtime.toISOString() });
          files.set(id, resolved);
        } catch {
          warnings.push(`Could not read ${entry.name}; it may be missing or still downloading.`);
        }
      }
    }
  }
  assets.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.name.localeCompare(b.name));
  return { assets, files, warnings, scannedAt: new Date().toISOString() };
}
