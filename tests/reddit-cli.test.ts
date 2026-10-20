import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCli } from '../src/cli.js';

test('Reddit setup and download routing are registered', () => {
  const cli = buildCli();
  assert.ok(cli.commands.find(c => c.name() === 'install')?.commands.find(c => c.name() === 'reddit'));
  assert.match(cli.commands.find(c => c.name() === 'fetch-media')!.description(), /Reddit/);
});

test('subreddit routing rejects incompatible options and invalid limits before runtime or browser access', async () => {
  const previousExit = process.exitCode;
  const previousError = console.error;
  const errors: string[] = [];
  console.error = (...args) => errors.push(args.join(' '));
  try {
    for (const flags of [['--max-bytes', '10'], ['--max-pages', '2'], ['--reuse-from', '/tmp/data'], ['--retry-failed'], ['--skip-profile-images']]) {
      errors.length = 0;
      await buildCli().parseAsync(['node', 'ft', 'fetch-media', 'r/pics', ...flags]);
      assert.equal(process.exitCode, 1);
      assert.match(errors.join(''), /not supported for subreddit downloads/);
    }
    errors.length = 0;
    await buildCli().parseAsync(['node', 'ft', 'fetch-media', 'https://reddit.com/r/pics/', '--limit', 'NaN']);
    assert.match(errors.join(''), /positive integer/);
  } finally { console.error = previousError; process.exitCode = previousExit; }
});
