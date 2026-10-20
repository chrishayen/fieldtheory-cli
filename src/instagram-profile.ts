import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { profileMediaRootDir } from './paths.js';
import { loadInstagramSession, type InstagramSessionOptions } from './instagram-session.js';
import { resolveInstagramPython } from './instagram-runtime.js';
import { runInstagramProcess } from './instagram-process.js';
import { loadEnv } from './config.js';

export function parseInstagramProfile(source: string): { handle: string; profileUrl: string } {
  let url: URL;
  try { url = new URL(source.trim()); } catch { throw new Error('Expected an Instagram profile URL.'); }
  const parts = url.pathname.split('/').filter(Boolean);
  const handle = parts[0]?.toLowerCase();
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
      !['instagram.com', 'www.instagram.com'].includes(url.hostname) || parts.length !== 1 ||
      !handle || !/^[a-z0-9_](?:[a-z0-9._]{0,28}[a-z0-9_])?$/.test(handle) || handle.includes('..') ||
      ['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'direct', 'about', 'developer', 'legal'].includes(handle)) {
    throw new Error('Expected a profile URL like https://www.instagram.com/username/ (not a post, reel, or story URL).');
  }
  return { handle, profileUrl: `https://www.instagram.com/${handle}/` };
}

export function isInstagramSource(source: string): boolean {
  try { return ['instagram.com', 'www.instagram.com'].includes(new URL(source.trim()).hostname); }
  catch { return false; }
}

export async function fetchInstagramProfile(source: string, options: InstagramSessionOptions & {
  outputDir?: string;
  skipProfileImages?: boolean;
  reuseFrom?: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
} = {}) {
  const { handle } = parseInstagramProfile(source);
  loadEnv();
  options.signal?.throwIfAborted();
  const python = await resolveInstagramPython();
  options.signal?.throwIfAborted();
  const cookies = loadInstagramSession(options);
  const outputDir = path.resolve(options.outputDir ?? path.join(profileMediaRootDir(), 'instagram', handle));
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const reuseFrom = options.reuseFrom ? path.resolve(options.reuseFrom) : undefined;
  const result = await runInstagramProcess({ ...options, reuseFrom, python, outputDir, handle, cookies });
  return { ...result, outputDir, manifestPath: path.join(outputDir, 'manifest.json') };
}
