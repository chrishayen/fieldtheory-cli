import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dataDir } from './paths.js';

const exec = promisify(execFile);
export const REDDIT_GALLERY_DL_VERSION = '1.32.12';
export const REDDIT_YT_DLP_VERSION = '2026.8.19';
export const redditWorkerPath = fileURLToPath(new URL('../python/reddit_archive.py', import.meta.url));
const runtimeDir = () => path.join(dataDir(), 'tools', 'reddit');
const venvPython = (dir: string) => path.join(dir, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));

export async function verifyRedditRuntime(python: string): Promise<void> {
  try {
    const { stdout } = await exec(python, ['-c',
      'from importlib.metadata import version; print(version("gallery-dl")); print(version("yt-dlp"))'],
    { timeout: 15000, windowsHide: true });
    if (stdout.trim().split(/\r?\n/).join('\n') !== `${REDDIT_GALLERY_DL_VERSION}\n${REDDIT_YT_DLP_VERSION}`) throw new Error('Version mismatch');
  } catch {
    throw new Error(`Reddit downloads require gallery-dl ${REDDIT_GALLERY_DL_VERSION} and yt-dlp ${REDDIT_YT_DLP_VERSION}. Run: ft install reddit\n` +
      'To use your own Python environment, set FT_REDDIT_PYTHON to its Python executable.');
  }
}

export async function resolveRedditPython(): Promise<string> {
  const python = process.env.FT_REDDIT_PYTHON || venvPython(runtimeDir());
  await verifyRedditRuntime(python);
  try { await exec('ffmpeg', ['-version'], { timeout: 15000, windowsHide: true }); }
  catch { throw new Error('Reddit video downloads require ffmpeg to merge video and audio. Install ffmpeg and make it available on PATH.'); }
  return python;
}

export async function installRedditRuntime(options: { python?: string; onProgress?: (message: string) => void } = {}) {
  const dir = runtimeDir();
  const python = venvPython(dir);
  await mkdir(path.dirname(dir), { recursive: true });
  const lock = `${dir}.installing`;
  try { await mkdir(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`Reddit setup is already running. If it was interrupted, remove ${lock} and retry.`);
    }
    throw error;
  }
  try {
    if (!existsSync(python)) {
      options.onProgress?.('Creating an isolated Python environment for Reddit downloads…');
      try {
        await exec(options.python ?? (process.platform === 'win32' ? 'python' : 'python3'), ['-m', 'venv', dir],
          { timeout: 120000, windowsHide: true });
      } catch { throw new Error('Could not create the Reddit environment. Install Python 3.10+ with venv support, then run ft install reddit --python <executable>.'); }
    }
    options.onProgress?.(`Installing gallery-dl ${REDDIT_GALLERY_DL_VERSION} and yt-dlp ${REDDIT_YT_DLP_VERSION}…`);
    try {
      await exec(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input',
        '-r', fileURLToPath(new URL('../python/reddit-requirements.txt', import.meta.url))],
      { timeout: 300000, windowsHide: true });
    } catch { throw new Error('Could not install Reddit dependencies. Check your Python version and network/proxy settings and retry ft install reddit.'); }
    await verifyRedditRuntime(python);
    return { python, galleryDlVersion: REDDIT_GALLERY_DL_VERSION, ytDlpVersion: REDDIT_YT_DLP_VERSION };
  } finally { await rm(lock, { recursive: true, force: true }); }
}
