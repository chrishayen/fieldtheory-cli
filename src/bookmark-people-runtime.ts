import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dataDir } from './paths.js';

const exec = promisify(execFile);
export const peopleWorkerPath = fileURLToPath(new URL('../python/bookmark_faces.py', import.meta.url));
export const peopleRuntimeDir = () => path.join(dataDir(), 'tools', 'people');
const pythonAt = (dir: string) => path.join(dir, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
const MODELS = [
  { name: 'det_10g.onnx', sha256: '5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91' },
  { name: 'w600k_r50.onnx', sha256: '4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43' },
];
const MODEL_ARCHIVE = 'https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip';
const ARCHIVE_SHA256 = '80ffe37d8a5940d59a7384c201a2a38d4741f2f3c51eef46ebb28218a7b0ca2f';

export async function verifyPeopleRuntime(python: string): Promise<void> {
  await exec(python, [peopleWorkerPath, '--check', '--models', peopleRuntimeDir()], { timeout: 30000, windowsHide: true });
}

export async function installPeopleRuntime(options: { python?: string; onProgress?: (message: string) => void } = {}) {
  const dir = peopleRuntimeDir();
  await mkdir(path.dirname(dir), { recursive: true });
  const lock = `${dir}.installing`;
  try { await mkdir(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`People setup is already running. If interrupted, remove ${lock} and retry.`);
    throw error;
  }
  const python = pythonAt(dir);
  try {
    if (!existsSync(python)) {
      options.onProgress?.('Creating an isolated Python environment for face recognition…');
      await exec(options.python ?? (process.platform === 'win32' ? 'python' : 'python3'), ['-m', 'venv', dir], { timeout: 120000 });
    }
    options.onProgress?.('Installing local OpenCV and CUDA ONNX Runtime…');
    await exec(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--only-binary=:all:',
      '-r', fileURLToPath(new URL('../python/people-requirements.txt', import.meta.url))], { timeout: 300000, windowsHide: true });
    const valid = await Promise.all(MODELS.map(async model => existsSync(path.join(dir, model.name)) &&
      createHash('sha256').update(await readFile(path.join(dir, model.name))).digest('hex') === model.sha256));
    if (!valid.every(Boolean)) {
      options.onProgress?.('Downloading verified SCRFD and ArcFace models…');
      const response = await fetch(MODEL_ARCHIVE, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error(`Model download failed: HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== ARCHIVE_SHA256) throw new Error('Face model archive checksum mismatch');
      const archive = path.join(dir, 'models.zip');
      await writeFile(archive, bytes);
      try {
        await exec(python, ['-c', 'import pathlib,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); root=pathlib.Path(sys.argv[2]); [(root/name).write_bytes(z.read(name)) for name in sys.argv[3:]]', archive, dir, ...MODELS.map(model => model.name)]);
      } finally { await rm(archive, { force: true }); }
      for (const model of MODELS) if (createHash('sha256').update(await readFile(path.join(dir, model.name))).digest('hex') !== model.sha256) throw new Error(`Model checksum mismatch: ${model.name}`);
    }
    await verifyPeopleRuntime(python);
    return { python, model: 'SCRFD + ArcFace (CUDA)' };
  } finally { await rm(lock, { recursive: true, force: true }); }
}

export async function resolvePeoplePython(onProgress?: (message: string) => void): Promise<string> {
  const python = process.env.FT_PEOPLE_PYTHON || pythonAt(peopleRuntimeDir());
  if (process.env.FT_PEOPLE_PYTHON || existsSync(python)) {
    try { await verifyPeopleRuntime(python); return python; }
    catch { if (process.env.FT_PEOPLE_PYTHON) throw new Error('FT_PEOPLE_PYTHON needs OpenCV, CUDA ONNX Runtime and SCRFD/ArcFace models. Run ft install people.'); }
  }
  return (await installPeopleRuntime({ onProgress })).python;
}
