import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInstagramProcess } from '../src/instagram-process.js';

const cookies = { sessionid: 'synthetic-secret', csrftoken: 'synthetic-csrf', ds_user_id: '987' };
const python = process.platform === 'win32' ? 'python' : 'python3';

async function fixture(body: string, fn: (dir: string, workerPath: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-ig-process-'));
  const workerPath = path.join(dir, 'worker.py');
  await writeFile(workerPath, `import json, sys, signal, time, os
request = json.load(sys.stdin)
result = {"platform": "instagram", "handle": request["handle"], "status": "complete", "sections": {}}
${body}
`);
  try { await fn(dir, workerPath); } finally { await rm(dir, { recursive: true, force: true }); }
}

test('Instagram worker receives cookies over stdin and returns a machine-readable result', async () => {
  await fixture(`with open("observed.json", "w") as output:
    json.dump({"received": request["cookies"]["sessionid"] == "synthetic-secret",
               "reuseFrom": request["reuseFrom"],
               "inArguments": "synthetic-secret" in " ".join(sys.argv),
               "inEnvironment": "synthetic-secret" in str(dict(os.environ))}, output)
print("downloading posts", file=sys.stderr, flush=True)
print(json.dumps(result))`, async (dir, workerPath) => {
    let progress = '';
    const result = await runInstagramProcess({ python, workerPath, outputDir: dir, handle: 'alice', cookies, reuseFrom: '/mnt/existing',
      onProgress: message => { progress += message; } });
    assert.equal(result.status, 'complete');
    assert.match(progress, /downloading posts/);
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'observed.json'), 'utf8')),
      { received: true, reuseFrom: '/mnt/existing', inArguments: false, inEnvironment: false });
  });
});

test('Instagram partial failures propagate, and a crashed worker cannot report success', async () => {
  await fixture('result["status"] = "partial"\nprint(json.dumps(result))\nsys.exit(1)', async (dir, workerPath) => {
    assert.equal((await runInstagramProcess({ python, workerPath, outputDir: dir, handle: 'alice', cookies })).status, 'partial');
  });
  await fixture('print(json.dumps(result))\nsys.exit(1)', async (dir, workerPath) => {
    await assert.rejects(runInstagramProcess({ python, workerPath, outputDir: dir, handle: 'alice', cookies }), /without a valid result/);
  });
  await fixture('sys.exit(1)', async (dir, workerPath) => {
    await assert.rejects(runInstagramProcess({ python, workerPath, outputDir: dir, handle: 'alice', cookies }), /without a valid result/);
    await assert.rejects(runInstagramProcess({ python: path.join(dir, 'missing'), workerPath, outputDir: dir,
      handle: 'alice', cookies }), /Could not start/);
  });
});

test('Instagram cancellation lets the worker save state and exit', { skip: process.platform === 'win32' }, async () => {
  await fixture(`def stop(signum, frame):
    result["status"] = "interrupted"
    print(json.dumps(result), flush=True)
    sys.exit(130)
signal.signal(signal.SIGINT, stop)
print("ready", file=sys.stderr, flush=True)
time.sleep(30)`, async (dir, workerPath) => {
    const controller = new AbortController();
    const result = await runInstagramProcess({ python, workerPath, outputDir: dir, handle: 'alice', cookies,
      signal: controller.signal, onProgress: () => controller.abort() });
    assert.equal(result.status, 'interrupted');
  });
});
