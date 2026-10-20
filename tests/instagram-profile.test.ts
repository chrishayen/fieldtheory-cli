import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInstagramProfile, isInstagramSource } from '../src/instagram-profile.js';
import { buildCli } from '../src/cli.js';

test('Instagram URLs normalize a single profile without interpreting arbitrary targets or filenames', () => {
  assert.deepEqual(parseInstagramProfile('https://www.instagram.com/Some.User/?igsh=test'), {
    handle: 'some.user', profileUrl: 'https://www.instagram.com/some.user/',
  });
  for (const source of ['@alice', 'https://evilinstagram.com/alice/', 'https://instagram.com/p/post/',
    'https://instagram.com/reels/', 'https://instagram.com/stories/alice/', 'file://instagram.com/alice',
    'https://me:password@instagram.com/alice/', 'https://instagram.com/../',
    'https://instagram.com/a..b/', 'https://instagram.com/alice:command/', 'https://instagram.com:444/alice/']) {
    assert.throws(() => parseInstagramProfile(source), /profile URL/);
  }
  assert.equal(isInstagramSource('https://www.instagram.com/alice/'), true);
  assert.equal(isInstagramSource('https://x.com/alice/media'), false);
});

test('Instagram setup and shared browser/output options are exposed in the CLI', () => {
  const cli = buildCli();
  assert.ok(cli.commands.find(c => c.name() === 'install')?.commands.find(c => c.name() === 'instagram'));
  const media = cli.commands.find(c => c.name() === 'fetch-media')!;
  assert.match(media.description(), /Instagram/);
  for (const name of ['--browser', '--chrome-profile-directory', '--firefox-profile-dir', '--output', '--reuse-from', '--json']) {
    assert.ok(media.options.some(o => o.long === name));
  }
});

test('reuse is rejected for X before any media or session access', async () => {
  const original = console.error;
  const previousExit = process.exitCode;
  const errors: string[] = [];
  console.error = (...args) => errors.push(args.join(' '));
  try {
    await buildCli().parseAsync(['node', 'ft', 'fetch-media', 'https://x.com/alice/media', '--reuse-from', '/tmp/dataset']);
    assert.equal(process.exitCode, 1);
    assert.match(errors.join(''), /--reuse-from requires an Instagram profile URL/);
  } finally { console.error = original; process.exitCode = previousExit; }
});

test('Instagram rejects unsupported X options before accessing credentials or launching downloads', async () => {
  const original = console.error;
  const previousExit = process.exitCode;
  const errors: string[] = [];
  console.error = (...args) => errors.push(args.join(' '));
  try {
    await buildCli().parseAsync(['node', 'ft', 'fetch-media', 'https://instagram.com/alice/', '--max-bytes', '10']);
    assert.equal(process.exitCode, 1);
    assert.match(errors.join(''), /--max-bytes is only supported/);
  } finally { console.error = original; process.exitCode = previousExit; }
});
