import { spawn } from 'node:child_process';
import { redditWorkerPath } from './reddit-runtime.js';
import type { RedditSession } from './reddit-session.js';

export interface RedditDownloadRequest extends RedditSession {
  listingUrl: string;
  outputDir: string;
  archivePath: string;
  limit?: number;
  delayMs: number;
}

export interface RedditProcessResult {
  exitCode: number | null;
  interrupted: boolean;
  failureReason?: 'reddit-network-block';
}

/** Stream downloader output to progress; the exit status is the result protocol. */
export async function runRedditProcess(options: RedditDownloadRequest & {
  python: string;
  workerPath?: string;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}): Promise<RedditProcessResult> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(options.python, ['-u', options.workerPath ?? redditWorkerPath], {
      cwd: options.outputDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      detached: process.platform !== 'win32',
    });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let stderrTail = '';
    let networkBlocked = false;
    let abortSent = false;
    const kill = (signal: NodeJS.Signals) => {
      try {
        // Include ffmpeg children so cancellation cannot leave downloads running.
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
        else if (process.platform === 'win32' && child.pid) {
          const terminator = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          terminator.on('error', () => child.kill());
        } else child.kill(signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(signal);
      }
    };
    const abort = () => {
      if (abortSent) return;
      abortSent = true;
      kill('SIGINT');
      killTimer = setTimeout(() => kill('SIGKILL'), 10000);
      killTimer.unref();
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    child.stdin.on('error', () => {}); // Early worker exit can close the input pipe.
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        if (stream === child.stderr) {
          // Match across pipe chunks, retain bounded diagnostic text in memory,
          // and never store raw downloader output or cookie values in results.
          const diagnostic = stderrTail + chunk;
          if (/\[reddit\]\[error\][^\r\n]*blocked by network security/i.test(diagnostic)) networkBlocked = true;
          stderrTail = diagnostic.slice(-4096);
        }
        options.onProgress?.(chunk);
      });
    }
    child.once('error', () => reject(new Error('Could not start the Reddit downloader. Run ft install reddit.')));
    child.once('close', code => {
      options.signal?.removeEventListener('abort', abort);
      if (killTimer) clearTimeout(killTimer);
      const interrupted = Boolean(options.signal?.aborted);
      resolve({ exitCode: code, interrupted,
        ...(networkBlocked && code !== 0 && !interrupted ? { failureReason: 'reddit-network-block' as const } : {}) });
    });
    // Explicit fields prevent callbacks, credentials, or other process options
    // from accidentally becoming command arguments or a saved config file.
    child.stdin.end(JSON.stringify({ listingUrl: options.listingUrl, outputDir: options.outputDir,
      archivePath: options.archivePath, cookies: options.cookies, browser: options.browser,
      limit: options.limit, delayMs: options.delayMs }));
    if (options.signal?.aborted) abort();
  });
}
