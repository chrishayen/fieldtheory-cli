import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dataDir } from './paths.js';

const exec = promisify(execFile);
export const INSTALOADER_VERSION = '4.15.3';
export const instagramWorkerPath = fileURLToPath(new URL('../python/instagram_archive.py', import.meta.url));

export function instagramRuntimeDir(): string {
  return path.join(dataDir(), 'tools', 'instagram');
}

function venvPython(dir: string): string {
  return process.platform === 'win32' ? path.join(dir, 'Scripts', 'python.exe') : path.join(dir, 'bin', 'python');
}

export async function verifyInstagramRuntime(python: string): Promise<void> {
  try {
    await exec(python, [instagramWorkerPath, '--check'], { timeout: 15000, windowsHide: true });
  } catch {
    throw new Error(`Instagram downloads require Instaloader ${INSTALOADER_VERSION}. Run: ft install instagram\n` +
      'To use your own Python environment, set FT_INSTAGRAM_PYTHON to its Python executable.');
  }
}

export async function resolveInstagramPython(): Promise<string> {
  const python = process.env.FT_INSTAGRAM_PYTHON || venvPython(instagramRuntimeDir());
  await verifyInstagramRuntime(python);
  return python;
}

/** Install into a dedicated environment; never change system Python packages. */
export async function installInstagramRuntime(options: {
  python?: string;
  onProgress?: (message: string) => void;
} = {}): Promise<{ python: string; version: string }> {
  const dir = instagramRuntimeDir();
  const python = venvPython(dir);
  await mkdir(path.dirname(dir), { recursive: true });
  // The lock also prevents two installers from modifying the same environment.
  const lock = `${dir}.installing`;
  try {
    await mkdir(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`Instagram setup is already running. If it was interrupted, remove ${lock} and retry.`);
    }
    throw error;
  }
  try {
    if (!existsSync(python)) {
      options.onProgress?.('Creating an isolated Python environment for Instagram downloads…');
      try {
        await exec(options.python ?? (process.platform === 'win32' ? 'python' : 'python3'),
          ['-m', 'venv', dir], { timeout: 120000, windowsHide: true });
      } catch {
        throw new Error('Could not create the Instagram environment. Install Python 3.9+ with venv support, then run ft install instagram --python <python-executable>.');
      }
    }
    options.onProgress?.(`Installing Instaloader ${INSTALOADER_VERSION}…`);
    try {
      await exec(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input',
        '-r', fileURLToPath(new URL('../python/requirements.txt', import.meta.url))],
      { timeout: 300000, windowsHide: true });
    } catch {
      throw new Error('Could not install Instagram dependencies. Check your network/proxy settings and retry ft install instagram.');
    }
    await verifyInstagramRuntime(python);
    return { python, version: INSTALOADER_VERSION };
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
