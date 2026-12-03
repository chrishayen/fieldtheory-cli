import path from 'node:path';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dataDir } from './paths.js';
import { loadEnv } from './config.js';
import { writeJson } from './fs.js';
import { parseRedditSource } from './reddit-source.js';
import { loadRedditSession, type RedditSessionOptions } from './reddit-session.js';
import { resolveRedditPython } from './reddit-runtime.js';
import { runRedditProcess, type RedditProcessResult } from './reddit-process.js';

export interface RedditArchiveResult {
  schemaVersion: 1;
  platform: 'reddit';
  subreddit: string;
  listingUrl: string;
  status: 'running' | 'complete' | 'limited' | 'partial' | 'interrupted';
  outputDir: string;
  archivePath: string;
  manifestPath: string;
  startedAt: string;
  updatedAt: string;
  limit?: number;
  exitCode?: number | null;
  error?: string;
  sessionSource: 'browser-cookies' | 'none';
  failureReason?: RedditProcessResult['failureReason'];
}

export interface RedditDownloadOptions extends RedditSessionOptions {
  outputDir?: string;
  limit?: number;
  delayMs?: number;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

interface RedditDependencies {
  resolvePython: typeof resolveRedditPython;
  loadSession: typeof loadRedditSession;
  runProcess: typeof runRedditProcess;
}

export async function fetchSubredditMedia(source: string, options: RedditDownloadOptions = {},
  dependencies: RedditDependencies = { resolvePython: resolveRedditPython, loadSession: loadRedditSession, runProcess: runRedditProcess },
): Promise<RedditArchiveResult> {
  const target = parseRedditSource(source);
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) {
    throw new Error('--limit must be a positive integer for Reddit downloads.');
  }
  const delayMs = options.delayMs ?? 600;
  if (!Number.isSafeInteger(delayMs) || delayMs < 0) throw new Error('--delay-ms must be a non-negative integer.');
  loadEnv();
  options.signal?.throwIfAborted();
  const python = await dependencies.resolvePython();
  options.signal?.throwIfAborted();
  const { cookies, browser } = dependencies.loadSession(options);
  const sessionSource = Object.keys(cookies).length ? 'browser-cookies' : 'none';
  options.onProgress?.(sessionSource === 'none'
    ? 'Reddit: no browser cookies selected. Use --browser with a browser that can open the subreddit if access is blocked.\n'
    : 'Reddit: using cookies from the selected browser profile.\n');
  const outputDir = path.resolve(options.outputDir ?? path.join(dataDir(), 'subreddit-media', target.subreddit));
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const lock = path.join(outputDir, '.reddit-downloading');
  try { await mkdir(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`A Reddit download already owns ${outputDir}. If it was interrupted, remove ${lock} and retry.`);
    }
    throw error;
  }
  try {
    const manifestPath = path.join(outputDir, 'manifest.json');
    try {
      const previous = JSON.parse(await readFile(manifestPath, 'utf8')) as RedditArchiveResult;
      if (previous.schemaVersion !== 1 || previous.platform !== 'reddit' || previous.subreddit !== target.subreddit) {
        throw new Error('This output directory belongs to a different archive. Choose another --output directory.');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const result: RedditArchiveResult = {
      schemaVersion: 1, platform: 'reddit', ...target, status: 'running', outputDir, manifestPath,
      sessionSource,
      archivePath: path.join(outputDir, 'downloads.sqlite3'), limit: options.limit,
      startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    await writeJson(manifestPath, result);
    try {
      const processResult = await dependencies.runProcess({ python, ...target, outputDir,
        archivePath: result.archivePath, cookies, browser, limit: options.limit, delayMs,
        signal: options.signal, onProgress: options.onProgress });
      result.exitCode = processResult.exitCode;
      result.failureReason = processResult.failureReason;
      result.status = processResult.interrupted ? 'interrupted' : processResult.exitCode === 0
        ? (options.limit ? 'limited' : 'complete') : 'partial';
      if (result.status === 'partial') {
        result.error = processResult.failureReason === 'reddit-network-block'
          ? 'Reddit blocked this request with its network security check. ' + (sessionSource === 'none'
            ? 'No browser cookies were sent. Open the subreddit in your browser, sign in if needed, then repeat this command with --browser chrome or --browser firefox.'
            : 'Browser cookies and a matching browser request profile were sent, but Reddit still rejected the request. Open the subreddit in that same browser profile and verify it loads, then retry once to read fresh cookies. If it remains blocked, Reddit may be restricting automated access from this session or network.')
          : 'Reddit download did not finish successfully. Check the downloader output and retry; saved media is retained.';
      }
    } catch (error) {
      result.status = options.signal?.aborted ? 'interrupted' : 'partial';
      result.error = (error as Error).message;
    }
    result.updatedAt = new Date().toISOString();
    await writeJson(manifestPath, result);
    return result;
  } finally { await rm(lock, { recursive: true, force: true }); }
}
