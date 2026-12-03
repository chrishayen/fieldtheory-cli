import type { Command } from 'commander';
import { stampBookmarkMedia } from './bookmark-media-metadata.js';
import { indexBookmarkPeople, type PeopleOptions } from './bookmark-people.js';
import { installPeopleRuntime } from './bookmark-people-runtime.js';
import path from 'node:path';
import { assetRoots, scanAssets } from './asset-browser-catalog.js';
import { readCuration, saveIdentity, updateCuration } from './people-curation.js';
import { datasetRoot, exportDataset } from './people-dataset.js';

type SafeAction = (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => Promise<void>;

export async function processBookmarkMedia(options: PeopleOptions & { people?: boolean } = {}) {
  const dates = await stampBookmarkMedia(options);
  options.onProgress?.(`Bookmark dates: ${dates.updated} files updated; ${dates.missingDates} assets lack a reliable bookmark date.`);
  if (options.people === false || options.signal?.aborted) return { dates };
  const people = await indexBookmarkPeople(options);
  options.onProgress?.(`People: ${people.processed} files indexed; ${people.groups} face groups, ${people.named} named; ${people.failed} files failed.`);
  return { dates, people };
}

export function registerPeopleCommands(program: Command, safe: SafeAction): void {
  const people = program.command('people')
    .description('Index faces in media archives except Reddit and prepare reviewed image datasets')
    .option('--limit <n>', 'Maximum new or changed media files to recognize', value => {
      const limit = Number(value);
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
      return limit;
    })
    .option('--rebuild', 'Back up the current face index and rebuild assignments with the current matcher')
    .option('--workers <n>', 'Parallel decoding/recognition workers', value => {
      const workers = Number(value);
      if (!Number.isSafeInteger(workers) || workers < 1 || workers > 32) throw new Error('--workers must be between 1 and 32');
      return workers;
    })
    .option('--json', 'Print the result as JSON')
    .action(safe(async options => {
      const controller = new AbortController();
      const interrupt = () => controller.abort();
      process.once('SIGINT', interrupt);
      try {
        const result = await indexBookmarkPeople({ limit: options.limit, rebuild: options.rebuild, workers: options.workers,
          signal: controller.signal, onProgress: message => process.stderr.write(`${message}\n`) });
        if (options.json) console.log(JSON.stringify(result, null, 2));
        if (controller.signal.aborted) process.exitCode = 130;
        else if (result.failed) process.exitCode = 1;
      } finally { process.removeListener('SIGINT', interrupt); }
    }));
  people.command('alias')
    .description('Combine verified alternate names into one person')
    .requiredOption('--name <name>', 'Canonical display name')
    .requiredOption('--aliases <names...>', 'Verified alternate names')
    .action(safe(async options => {
      console.log(JSON.stringify(await updateCuration(store => saveIdentity(store, options.name, options.aliases)), null, 2));
    }));
  people.command('export')
    .description('Export only approved JPG/PNG/WEBP originals with captions and provenance')
    .requiredOption('--person <name>', 'Reviewed person name or ID')
    .requiredOption('--trigger <token>', 'Training trigger token written into each caption')
    .option('--output <directory>', 'New dataset directory (must not exist)')
    .action(safe(async options => {
      const catalog = await scanAssets(assetRoots());
      const output = options.output ?? path.join(datasetRoot(), `fieldtheory_${Date.now()}`);
      console.log(JSON.stringify(await exportDataset(catalog, await readCuration(), { person: options.person, trigger: options.trigger, output }), null, 2));
    }));
}

export function registerPeopleInstall(install: Command, safe: SafeAction): void {
  install.command('people')
    .description('Install the isolated SCRFD/ArcFace runtime (Python 3.11+, NVIDIA CUDA 13)')
    .option('--python <executable>', 'Python executable used to create the environment')
    .option('--json', 'JSON output')
    .action(safe(async options => {
      const result = await installPeopleRuntime({ python: options.python,
        onProgress: message => process.stderr.write(`${message}\n`) });
      console.log(options.json ? JSON.stringify(result, null, 2) : `Face recognition ready (${result.model}).`);
    }));
}
