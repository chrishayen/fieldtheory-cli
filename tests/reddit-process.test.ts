import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runRedditProcess } from '../src/reddit-process.js';

const python = process.platform === 'win32' ? 'python' : 'python3';
async function fixture(body: string, fn: (options: Parameters<typeof runRedditProcess>[0]) => Promise<void>) {
  const outputDir = await mkdtemp(path.join(tmpdir(), 'ft-reddit-process-'));
  const workerPath = path.join(outputDir, 'worker.py');
  await writeFile(workerPath, `import json, sys, os, signal, time\nrequest = json.load(sys.stdin)\n${body}\n`);
  try {
    await fn({ python, workerPath, outputDir, listingUrl: 'https://www.reddit.com/r/pics/new/',
      archivePath: path.join(outputDir, 'downloads.sqlite3'), cookies: { reddit_session: 'synthetic-secret' },
      browser: 'firefox', delayMs: 600 });
  } finally { await rm(outputDir, { recursive: true, force: true }); }
}

test('Reddit worker receives credentials through stdin while stdout and stderr become progress', async () => {
  await fixture(`assert request["cookies"]["reddit_session"] == "synthetic-secret"
assert request["browser"] == "firefox"
assert "synthetic-secret" not in str(sys.argv) + str(dict(os.environ))
print("saved image", flush=True)
print("scanning listing", file=sys.stderr, flush=True)`, async options => {
    let progress = '';
    assert.deepEqual(await runRedditProcess({ ...options, onProgress: message => { progress += message; } }), { exitCode: 0, interrupted: false });
    assert.match(progress, /saved image/);
    assert.match(progress, /scanning listing/);
  });
});

test('Reddit worker failures and launch errors cannot report success', async () => {
  await fixture('sys.exit(4)', async options => {
    assert.equal((await runRedditProcess(options)).exitCode, 4);
    await assert.rejects(runRedditProcess({ ...options, python: path.join(options.outputDir, 'missing') }), /Could not start/);
    await assert.rejects(runRedditProcess({ ...options, signal: AbortSignal.abort() }), /abort/i);
  });
});

test('Reddit network blocks survive split stderr chunks without retaining raw output', async () => {
  await fixture(`sys.stderr.write('[reddit][error] "You have been blocked by net')
sys.stderr.flush()
time.sleep(0.05)
sys.stderr.write('work security."\\n')
sys.stderr.write('synthetic-secret\\n')
sys.exit(4)`, async options => {
    const result = await runRedditProcess(options);
    assert.deepEqual(result, { exitCode: 4, interrupted: false, failureReason: 'reddit-network-block' });
    assert.doesNotMatch(JSON.stringify(result), /synthetic-secret/);
  });
});

test('media output and unrelated failures are not classified as Reddit network blocks', async () => {
  await fixture(`print('[reddit][error] "You have been blocked by network security."')
print('[reddit][error] AuthorizationError: private subreddit', file=sys.stderr)
sys.exit(4)`, async options => {
    assert.deepEqual(await runRedditProcess(options), { exitCode: 4, interrupted: false });
  });
});

test('Reddit interruption reaches the worker and allows cleanup', { skip: process.platform === 'win32' }, async () => {
  await fixture(`def stop(signum, frame):
    with open("checkpoint", "w") as output:
        output.write("saved")
    sys.exit(130)
signal.signal(signal.SIGINT, stop)
print("ready", file=sys.stderr, flush=True)
time.sleep(30)`, async options => {
    const controller = new AbortController();
    const result = await runRedditProcess({ ...options, signal: controller.signal, onProgress: () => controller.abort() });
    assert.equal(result.interrupted, true);
    assert.equal(result.exitCode, 130);
    assert.equal(await readFile(path.join(options.outputDir, 'checkpoint'), 'utf8'), 'saved');
  });
});
