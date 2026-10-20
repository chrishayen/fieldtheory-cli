import { spawn } from 'node:child_process';
import { instagramWorkerPath } from './instagram-runtime.js';

export interface InstagramArchiveResult {
  schemaVersion: 1;
  platform: 'instagram';
  handle: string;
  profileUrl: string;
  profileId?: string;
  status: 'complete' | 'partial' | 'failed' | 'interrupted';
  startedAt: string;
  updatedAt: string;
  sections: Record<string, { status: string; errors?: string[] }>;
  error?: string;
  reuse?: { sourceDir: string; idMatchedCandidates: number; timestampCandidates: number; invalidFiles: number; reusedFiles: number };
}

/** Dedicated pipe for credentials; no shell, arguments, environment, or session files. */
export function runInstagramProcess(options: {
  python: string;
  workerPath?: string;
  outputDir: string;
  handle: string;
  cookies: Record<string, string>;
  skipProfileImages?: boolean;
  reuseFrom?: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}): Promise<InstagramArchiveResult> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(options.python, ['-u', options.workerPath ?? instagramWorkerPath], {
      cwd: options.outputDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      // The parent forwards Ctrl-C once so Instaloader can save its iterators.
      detached: process.platform !== 'win32',
    });
    let output = '';
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      child.kill('SIGINT');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 10000);
      killTimer.unref();
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    // EPIPE is expected if Python fails before reading its input. Report its
    // exit result instead of allowing an unhandled stream error to crash Node.
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      if (output.length > 1024 * 1024) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk: string) => options.onProgress?.(chunk));
    child.once('error', () => {
      reject(new Error('Could not start the Instagram downloader. Run ft install instagram.'));
    });
    child.once('close', (code) => {
      options.signal?.removeEventListener('abort', abort);
      if (killTimer) clearTimeout(killTimer);
      try {
        const result = JSON.parse(output) as InstagramArchiveResult;
        if (result.platform !== 'instagram' || result.handle !== options.handle ||
            !['complete', 'partial', 'failed', 'interrupted'].includes(result.status) ||
            (code !== 0 && result.status === 'complete')) throw new Error('Invalid result');
        resolve(result);
      } catch {
        reject(new Error(options.signal?.aborted
          ? 'Instagram download interrupted. Run the same command to resume.'
          : 'Instagram downloader exited without a valid result. Check its error output and retry; existing downloads are retained.'));
      }
    });
    child.stdin.end(JSON.stringify({ handle: options.handle, cookies: options.cookies,
      skipProfileImages: Boolean(options.skipProfileImages), reuseFrom: options.reuseFrom }));
    if (options.signal?.aborted) abort();
  });
}
