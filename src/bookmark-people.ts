import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from './fs.js';
import { dataDir } from './paths.js';
import { resolvePeoplePython, peopleRuntimeDir, peopleWorkerPath } from './bookmark-people-runtime.js';
import { peopleIndexPath, peopleCatalogPath, readPeopleCatalog, type PeopleCatalog } from './bookmark-people-store.js';
import { readCuration } from './people-curation.js';
import { collectPeopleJobs } from './people-jobs.js';

export interface PeopleOptions {
  limit?: number; workers?: number; rebuild?: boolean;
  signal?: AbortSignal; onProgress?: (message: string) => void;
}

export async function indexBookmarkPeople(options: PeopleOptions = {}) {
  await mkdir(dataDir(), { recursive: true });
  const lock = path.join(dataDir(), '.people-indexing');
  try { await mkdir(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`People indexing is already running. If interrupted, remove ${lock} and rerun ft people.`);
    throw error;
  }
  try { return await runPeople(options); }
  finally { await rm(lock, { recursive: true, force: true }); }
}

async function runPeople(options: PeopleOptions) {
  if (options.rebuild) {
    try {
      const backup = `${peopleIndexPath()}.backup-${Date.now()}`;
      await copyFile(peopleIndexPath(), backup);
      options.onProgress?.(`Saved previous face index: ${backup}`);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const empty = { schemaVersion: 3, groups: [], assets: {} } satisfies PeopleCatalog;
    await writeJson(peopleIndexPath(), empty);
    await writeJson(peopleCatalogPath(), empty);
  }
  const store = await readCuration();
  const jobs = await collectPeopleJobs(store.identities);
  options.onProgress?.(`Face indexing: ${jobs.length} media files; ${jobs.filter(job => job.hint).length} have unambiguous caption hints. Reddit is excluded.`);
  if (!jobs.length || options.signal?.aborted) return { processed: 0, failed: 0, interrupted: Boolean(options.signal?.aborted), groups: 0, named: 0 };
  const python = await resolvePeoplePython(options.onProgress);
  const temporary = await mkdtemp(path.join(dataDir(), '.people-'));
  const input = path.join(temporary, 'input.json');
  await writeFile(input, JSON.stringify(jobs), { mode: 0o600 });
  try {
    const result = await new Promise<{ processed: number; failed: number; interrupted: boolean; groups: number }>((resolve, reject) => {
      const child = execFile(python, [peopleWorkerPath, '--models', peopleRuntimeDir(), '--input', input, '--index', peopleIndexPath(),
        ...(options.limit == null ? [] : ['--limit', String(options.limit)]), ...(options.workers == null ? [] : ['--workers', String(options.workers)])],
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' } }, (error, stdout) => {
        options.signal?.removeEventListener('abort', interrupt);
        if (error) reject(new Error(`Face worker failed (${error.code ?? error.message}). Completed files are saved; rerun ft people.`));
        else { try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Face worker returned invalid output')); } }
      });
      const interrupt = () => { child.kill('SIGINT'); };
      options.signal?.addEventListener('abort', interrupt, { once: true });
      if (options.signal?.aborted) interrupt();
      child.stderr?.on('data', chunk => { for (const line of String(chunk).trim().split('\n')) options.onProgress?.(line); });
    });
    const index = await readPeopleCatalog();
    return { ...result, named: index.groups.filter(group => group.name).length };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
