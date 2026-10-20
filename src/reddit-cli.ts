import type { Command } from 'commander';
import { fetchSubredditMedia } from './reddit-subreddit.js';
import { installRedditRuntime } from './reddit-runtime.js';

export async function runRedditCommand(source: string, options: any, command: Command): Promise<void> {
  for (const name of ['maxBytes', 'maxPages', 'retryFailed', 'cookies', 'reuseFrom', 'skipProfileImages']) {
    if (command.getOptionValueSource(name) === 'cli') {
      const flag = command.options.find(option => option.attributeName() === name)?.long;
      throw new Error(`${flag} is not supported for subreddit downloads. Use --limit to bound the number of Reddit posts scanned.`);
    }
  }
  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  process.once('SIGINT', onInterrupt);
  try {
    const result = await fetchSubredditMedia(source, { ...options, outputDir: options.output,
      signal: controller.signal, onProgress: message => process.stderr.write(message) });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Reddit r/${result.subreddit}: ${result.status}`);
      console.log(`Media: ${result.outputDir}`);
      console.log(`Manifest: ${result.manifestPath}`);
      if (result.error) console.error(result.error);
    }
    if (!['complete', 'limited'].includes(result.status)) process.exitCode = result.status === 'interrupted' ? 130 : 1;
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    console.error('Reddit download interrupted. Run the same command to retry.');
    process.exitCode = 130;
  } finally { process.removeListener('SIGINT', onInterrupt); }
}

export function registerRedditInstall(install: Command,
  safe: (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => Promise<void>,
): void {
  install.command('reddit')
    .description('Set up the isolated Reddit downloader (Python 3.10+; ffmpeg needed for downloads)')
    .option('--python <executable>', 'Python executable used to create the environment')
    .option('--json', 'JSON output')
    .action(safe(async options => {
      const result = await installRedditRuntime({ python: options.python,
        onProgress: message => process.stderr.write(`${message}\n`) });
      console.log(options.json ? JSON.stringify(result, null, 2)
        : `Reddit downloader ready (gallery-dl ${result.galleryDlVersion}). Ensure ffmpeg is on PATH for video/audio merging.`);
    }));
}
