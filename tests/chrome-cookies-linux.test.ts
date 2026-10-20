import test from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import type { BrowserDef } from '../src/browsers.js';
import {
  linuxKWalletLookups,
  linuxSecretToolLookups,
  resolveLinuxV11Key,
  type LinuxKeySource,
} from '../src/chrome-cookies-linux.js';

const CHROME: BrowserDef = {
  id: 'chrome',
  displayName: 'Google Chrome',
  cookieBackend: 'chromium',
  keychainEntries: [],
};

const CHROMIUM: BrowserDef = {
  id: 'chromium',
  displayName: 'Chromium',
  cookieBackend: 'chromium',
  keychainEntries: [],
};

test('Linux Secret Service lookups are scoped to the selected browser', () => {
  assert.deepEqual(
    linuxSecretToolLookups(CHROME).map((lookup) => lookup.args),
    [['application', 'chrome']],
  );
  assert.deepEqual(
    linuxSecretToolLookups(CHROMIUM).map((lookup) => lookup.args),
    [['application', 'chromium']],
  );
});

test('Linux Secret Service lookups never use the cross-browser schema alone', () => {
  const lookups = linuxSecretToolLookups(CHROME);
  assert.equal(
    lookups.some((lookup) => lookup.args[0] === 'xdg:schema'),
    false,
  );
});

test('Chrome key resolution cannot select a Chromium schema-only secret', () => {
  const chromiumPassword = 'chromium-password';
  const chromePassword = 'chrome-password';
  const chromeKey = pbkdf2Sync(chromePassword, 'saltysalt', 1, 16, 'sha1');
  const visitedArgs: string[][] = [];

  const resolved = resolveLinuxV11Key(
    CHROME,
    (candidate) => candidate.equals(chromeKey),
    {
      readSecret: (source) => {
        visitedArgs.push(source.args);
        if (source.args.includes('xdg:schema')) return chromiumPassword;
        if (source.command === 'kwallet-query' && source.args.includes('Chrome Keys')) {
          return chromePassword;
        }
        return null;
      },
    },
  );

  assert.equal(resolved.source, 'KWallet kdewallet/Chrome Keys/Chrome Safe Storage');
  assert.equal(visitedArgs.some((args) => args.includes('xdg:schema')), false);
});

test('Linux KWallet lookups are scoped to the selected browser', () => {
  assert.deepEqual(
    linuxKWalletLookups(CHROME).map(({ folder, entry }) => ({ folder, entry })),
    [
      { folder: 'Chrome Keys', entry: 'Chrome Safe Storage' },
      { folder: 'Chrome', entry: 'Chrome Safe Storage' },
    ],
  );
  assert.deepEqual(
    linuxKWalletLookups(CHROMIUM).map(({ folder, entry }) => ({ folder, entry })),
    [
      { folder: 'Chromium Keys', entry: 'Chromium Safe Storage' },
      { folder: 'Chromium', entry: 'Chromium Safe Storage' },
    ],
  );
});

test('Linux KWallet lookups honor FT_KWALLET_NAME', () => {
  const lookups = linuxKWalletLookups(
    CHROME,
    { FT_KWALLET_NAME: 'custom-wallet' } as NodeJS.ProcessEnv,
  );

  assert.equal(lookups[0]?.wallet, 'custom-wallet');
});

test('resolveLinuxV11Key rejects a readable wrong key and selects the valid KWallet key', () => {
  const wrongPassword = 'chromium-password';
  const correctPassword = 'chrome-password';
  const correctKey = pbkdf2Sync(correctPassword, 'saltysalt', 1, 16, 'sha1');
  const visited: string[] = [];

  const readSecret = (source: LinuxKeySource): string | null => {
    visited.push(source.description);
    if (source.command === 'secret-tool') return wrongPassword;
    if (source.args.includes('Chrome Keys')) return correctPassword;
    return null;
  };

  const resolved = resolveLinuxV11Key(
    CHROME,
    (candidate) => candidate.equals(correctKey),
    { readSecret },
  );

  assert.equal(resolved.source, 'KWallet kdewallet/Chrome Keys/Chrome Safe Storage');
  assert.equal(resolved.key.equals(correctKey), true);
  assert.deepEqual(visited, [
    'Secret Service application chrome',
    'KWallet kdewallet/Chrome Keys/Chrome Safe Storage',
  ]);
});

test('resolveLinuxV11Key reports checked providers without exposing their passwords', () => {
  const secretPassword = 'do-not-print-this';

  assert.throws(
    () => resolveLinuxV11Key(CHROME, () => false, {
      readSecret: () => secretPassword,
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Could not decrypt Google Chrome's X cookies/);
      assert.match(error.message, /Secret Service application chrome/);
      assert.match(error.message, /KWallet kdewallet\/Chrome Keys\/Chrome Safe Storage/);
      assert.doesNotMatch(error.message, new RegExp(secretPassword));
      return true;
    },
  );
});
