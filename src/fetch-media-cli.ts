import type { Command } from 'commander';
import path from 'node:path';
import { DEFAULT_MEDIA_MAX_BYTES } from './bookmark-media.js';
import { fetchProfileMedia, type ProfileMediaProgress } from './profile-media.js';
import { profileMediaManifestPath } from './paths.js';
import { fetchInstagramProfile, isInstagramSource } from './instagram-profile.js';
import { installInstagramRuntime } from './instagram-runtime.js';
import { isRedditSource } from './reddit-source.js';
import { runRedditCommand } from './reddit-cli.js';

type SafeAction = (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => Promise<void>;
type Spinner = { update: () => void; stop: () => void };
interface MediaCommandContext {
  safe: SafeAction;
  requireData: () => boolean;
  printJson: (value: unknown) => void;
  parseCookieOption: (cookies: unknown) => { csrfToken?: string; cookieHeader?: string };
  createSpinner: (render: () => string, options: { onSigint?: () => void }) => Spinner;
  runWithSpinner: <T>(spinner: Spinner, fn: () => Promise<T>) => Promise<T>;
  runMediaFetchWithProgress: (options: { limit?: number; maxBytes?: number; skipProfileImages?: boolean; retryFailed?: boolean; people?: boolean; engine?: string }) => Promise<unknown>;
}

async function runInstagramCommand(source: string, options: any, command: Command): Promise<void> {
  for (const name of ['limit', 'maxBytes', 'maxPages', 'delayMs', 'retryFailed', 'cookies']) {
    if (command.getOptionValueSource(name) === 'cli') {
      const flag = command.options.find(option => option.attributeName() === name)?.long;
      throw new Error(`${flag} is only supported for X/bookmark downloads. Instagram archives all available media without a size or page cap.`);
    }
  }
  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  process.once('SIGINT', onInterrupt);
  try {
    const result = await fetchInstagramProfile(source, {
      outputDir: options.output, browser: options.browser, reuseFrom: options.reuseFrom,
      chromeUserDataDir: options.chromeUserDataDir, chromeProfileDirectory: options.chromeProfileDirectory,
      firefoxProfileDir: options.firefoxProfileDir, skipProfileImages: options.skipProfileImages,
      signal: controller.signal, onProgress: message => process.stderr.write(message),
    });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Instagram archive: ${result.status}`);
      for (const [name, section] of Object.entries(result.sections)) console.log(`  ${name}: ${section.status}`);
      if (result.error) console.error(result.error);
      if (result.reuse) console.log(`Reused media: ${result.reuse.reusedFiles} files from ${result.reuse.sourceDir}`);
      console.log(`Media: ${result.outputDir}`);
      console.log(`Manifest: ${result.manifestPath}`);
    }
    if (result.status !== 'complete') process.exitCode = result.status === 'interrupted' ? 130 : 1;
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }
}

export function registerInstagramInstall(install: Command, safe: SafeAction): void {
  install.command('instagram')
    .description('Set up the isolated Instagram downloader (requires Python 3.9+)')
    .option('--python <executable>', 'Python executable used to create the environment')
    .option('--json', 'JSON output')
    .action(safe(async options => {
      const result = await installInstagramRuntime({ python: options.python,
        onProgress: message => process.stderr.write(`${message}\n`) });
      console.log(options.json ? JSON.stringify(result, null, 2) : `Instagram downloader ready (Instaloader ${result.version}).`);
    }));
}

export function registerFetchMediaCommand(program: Command, context: MediaCommandContext): void {
  const { safe, requireData, printJson, parseCookieOption, createSpinner, runWithSpinner, runMediaFetchWithProgress } = context;
  // ── fetch-media ─────────────────────────────────────────────────────────

  program
    .command('fetch-media')
    .description('Download bookmark media, X profile photos, Instagram profiles, or Reddit subreddit media')
    .argument('[source]', 'Subreddit URL or r/name, Instagram profile URL, X profile media URL or @handle; omit for bookmarks')
    .option('--limit <n>', 'Max pending bookmarks or Reddit posts scanned (default: all available)', (v: string) => Number(v))
    .option('--max-bytes <n>', 'X only: per-asset byte limit (default: 200 MB)', (v: string) => Number(v), DEFAULT_MEDIA_MAX_BYTES)
    .option('--skip-profile-images', 'Skip downloading author profile images')
    .option('--no-people', 'Bookmarks: skip face recognition and caption-based person naming')
    .option('--engine <name>', 'Bookmarks: LLM CLI for person names (claude or codex)')
    .option('--retry-failed', 'X only: retry failed entries without waiting for backoff')
    .option('--output <dir>', 'Profile or subreddit media output directory')
    .option('--reuse-from <dir>', 'Instagram: reuse original media from an existing dataset without modifying it')
    .option('--max-pages <n>', 'X only: max profile timeline pages in this run', (v: string) => Number(v))
    .option('--delay-ms <n>', 'X/Reddit: interval between listing requests in ms', (v: string) => Number(v), 600)
    .option('--browser <name>', 'Browser with an active session (chrome, chromium, brave, firefox, ...)')
    .option('--cookies <values...>', 'X only: pass ct0 and auth_token directly')
    .option('--chrome-user-data-dir <path>', 'Chrome-family user-data directory')
    .option('--chrome-profile-directory <name>', 'Chrome-family profile name')
    .option('--firefox-profile-dir <path>', 'Firefox profile directory')
    .option('--json', 'Print profile or subreddit media result as JSON')
    .action(safe(async (source: string | undefined, options, command: Command) => {
      if (source && isRedditSource(source)) {
        await runRedditCommand(source, options, command);
        return;
      }
      if (source && isInstagramSource(source)) {
        await runInstagramCommand(source, options, command);
        return;
      }
      if (options.reuseFrom) throw new Error('--reuse-from requires an Instagram profile URL.');
      if (source) {
        const startTime = Date.now();
        const controller = new AbortController();
        let last: ProfileMediaProgress = {
          phase: 'resolving',
          pagesScanned: 0,
          postsSeen: 0,
          imagesDiscovered: 0,
          processed: 0,
          downloaded: 0,
          failed: 0,
        };
        const spinner = createSpinner(() => {
          const elapsed = Math.round((Date.now() - startTime) / 1000);
          return `Profile media: ${last.phase}  │  page ${last.pagesScanned}  │  ${last.imagesDiscovered} found  │  ${last.downloaded} downloaded  │  ${elapsed}s`;
        }, {
          onSigint: () => {
            controller.abort();
            console.log('\n  Interrupted. Saving profile media progress...\n');
          },
        });
        const { csrfToken, cookieHeader } = parseCookieOption(options.cookies);
        const result = await runWithSpinner(spinner, () => fetchProfileMedia(source, {
          outputDir: options.output ? String(options.output) : undefined,
          maxBytes: typeof options.maxBytes === 'number' && !Number.isNaN(options.maxBytes)
            ? options.maxBytes
            : DEFAULT_MEDIA_MAX_BYTES,
          maxPages: typeof options.maxPages === 'number' && !Number.isNaN(options.maxPages) ? options.maxPages : undefined,
          delayMs: typeof options.delayMs === 'number' && !Number.isNaN(options.delayMs) ? options.delayMs : 600,
          retryFailed: Boolean(options.retryFailed),
          browser: options.browser ? String(options.browser) : undefined,
          csrfToken,
          cookieHeader,
          chromeUserDataDir: options.chromeUserDataDir ? String(options.chromeUserDataDir) : undefined,
          chromeProfileDirectory: options.chromeProfileDirectory ? String(options.chromeProfileDirectory) : undefined,
          firefoxProfileDir: options.firefoxProfileDir ? String(options.firefoxProfileDir) : undefined,
          signal: controller.signal,
          onProgress: (progress) => {
            last = progress;
            spinner.update();
          },
        }));
        if (options.json) {
          printJson(result);
          return;
        }
        console.log(`  ✓ ${result.downloaded} profile photos downloaded`);
        if (result.skippedTooLarge > 0) console.log(`  ${result.skippedTooLarge} photos skipped for size`);
        if (result.failed > 0) console.log(`  ${result.failed} photos failed`);
        console.log(`  ✓ Timeline pages: ${result.pagesScanned}${result.scanComplete ? ' (complete)' : ' (resume available)'}`);
        console.log(`  ✓ Media: ${options.output ? path.resolve(String(options.output)) : path.dirname(profileMediaManifestPath(result.handle))}`);
        console.log(`  ✓ Manifest: ${options.output ? path.join(path.resolve(String(options.output)), 'manifest.json') : profileMediaManifestPath(result.handle)}`);
        return;
      }
      if (!requireData()) return;
      await runMediaFetchWithProgress({
        limit: typeof options.limit === 'number' && !Number.isNaN(options.limit) ? options.limit : undefined,
        maxBytes: typeof options.maxBytes === 'number' && !Number.isNaN(options.maxBytes)
          ? options.maxBytes
          : DEFAULT_MEDIA_MAX_BYTES,
        skipProfileImages: Boolean(options.skipProfileImages),
        retryFailed: Boolean(options.retryFailed),
        people: options.people,
        engine: options.engine,
      });
    }));

}
