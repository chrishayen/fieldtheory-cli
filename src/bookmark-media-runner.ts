import { fetchBookmarkMediaBatch, type MediaFetchManifest, type MediaFetchProgress } from './bookmark-media.js';
import { processBookmarkMedia } from './bookmark-people-cli.js';
import { bookmarkMediaDir, bookmarkMediaManifestPath } from './paths.js';

interface Spinner { update: () => void; stop: () => void }
interface MediaUI {
  createSpinner: (render: () => string, options: { onSigint?: () => void }) => Spinner;
  runWithSpinner: <T>(spinner: Spinner, fn: () => Promise<T>) => Promise<T>;
}
interface MediaOptions {
  limit?: number;
  maxBytes?: number;
  skipProfileImages?: boolean;
  retryFailed?: boolean;
  people?: boolean;
}

function printDownloads(result: MediaFetchManifest): void {
  if (result.processed === 0) console.log('  ✓ No pending media assets found');
  console.log(`  ✓ ${result.downloaded} media assets downloaded`);
  if (result.skippedTooLarge > 0) console.log(`  ${result.skippedTooLarge} media assets skipped for size`);
  if (result.failed > 0) console.log(`  ${result.failed} media assets failed`);
  console.log(`  ✓ Media: ${bookmarkMediaDir()}`);
  console.log(`  ✓ Manifest: ${bookmarkMediaManifestPath()}`);
}

/** Owns the download → timestamp → face/name pipeline and its cancellation boundary. */
export function createBookmarkMediaRunner(ui: MediaUI, dependencies = {
  fetch: fetchBookmarkMediaBatch,
  process: processBookmarkMedia,
}) {
  return async (options: MediaOptions = {}): Promise<MediaFetchManifest> => {
    const start = Date.now();
    const controller = new AbortController();
    let last: MediaFetchProgress = { candidateBookmarks: 0, processed: 0, downloaded: 0, skippedTooLarge: 0, failed: 0 };
    const spinner = ui.createSpinner(() => `Fetching media...  ${last.processed} processed  │  ${last.downloaded} downloaded  │  ${Math.round((Date.now() - start) / 1000)}s`, {
      onSigint: () => { controller.abort(); console.log('\n  Interrupted. Saving media progress...\n'); },
    });
    const result = await ui.runWithSpinner(spinner, () => dependencies.fetch({
      limit: options.limit, maxBytes: options.maxBytes, skipProfileImages: options.skipProfileImages,
      retryFailed: options.retryFailed, signal: controller.signal,
      onProgress: progress => { last = progress; spinner.update(); },
    }));
    console.log('');
    printDownloads(result);
    if (!controller.signal.aborted) {
      let status = 'Setting bookmark image dates…';
      const processing = ui.createSpinner(() => status, { onSigint: () => controller.abort() });
      const processed = await ui.runWithSpinner(processing, () => dependencies.process({
        people: options.people, signal: controller.signal,
        onProgress: message => { status = message; processing.update(); },
      }));
      console.log(`  ✓ ${processed.dates.updated} media dates updated`);
      if (processed.dates.missingDates) console.log(`  ${processed.dates.missingDates} media assets lack a reliable bookmark date`);
      if (processed.people) {
        console.log(`  People: ${processed.people.groups} groups, ${processed.people.named} named; ${processed.people.failed} files failed`);
        if (processed.people.failed) process.exitCode = 1;
      }
    }
    if (controller.signal.aborted) console.log('  Interrupted. Progress has been saved; run the same command again to continue.\n');
    return result;
  };
}
