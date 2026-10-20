import { execFileSync } from 'node:child_process';
import { pbkdf2Sync } from 'node:crypto';
import type { BrowserDef } from './browsers.js';

export interface LinuxSecretToolLookup {
  args: string[];
  description: string;
}

export interface LinuxKWalletLookup {
  wallet: string;
  folder: string;
  entry: string;
  description: string;
}

export interface LinuxKeySource {
  command: 'secret-tool' | 'kwallet-query';
  args: string[];
  description: string;
}

export interface ResolvedLinuxKey {
  key: Buffer;
  source: string;
}

export type LinuxSecretReader = (source: LinuxKeySource) => string | null;

export function linuxV10Key(): Buffer {
  return pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
}

export function linuxSecretToolLookups(browser: BrowserDef): LinuxSecretToolLookup[] {
  const appNames: Record<string, string[]> = {
    chrome: ['chrome'],
    chromium: ['chromium'],
    brave: ['brave'],
    edge: ['microsoft-edge', 'edge'],
    helium: ['chrome'],
    comet: ['chrome'],
  };

  return (appNames[browser.id] ?? []).map((app) => ({
    args: ['application', app],
    description: `Secret Service application ${app}`,
  }));
}

export function linuxKWalletLookups(
  browser: BrowserDef,
  env: NodeJS.ProcessEnv = process.env,
): LinuxKWalletLookup[] {
  const wallet = env.FT_KWALLET_NAME || 'kdewallet';
  const entries: Record<string, Array<{ folder: string; entry: string }>> = {
    chrome: [
      { folder: 'Chrome Keys', entry: 'Chrome Safe Storage' },
      { folder: 'Chrome', entry: 'Chrome Safe Storage' },
    ],
    chromium: [
      { folder: 'Chromium Keys', entry: 'Chromium Safe Storage' },
      { folder: 'Chromium', entry: 'Chromium Safe Storage' },
    ],
    brave: [
      { folder: 'Brave Keys', entry: 'Brave Safe Storage' },
      { folder: 'Brave', entry: 'Brave Safe Storage' },
    ],
    edge: [
      { folder: 'Microsoft Edge Keys', entry: 'Microsoft Edge Safe Storage' },
      { folder: 'Microsoft Edge', entry: 'Microsoft Edge Safe Storage' },
    ],
  };

  return (entries[browser.id] ?? []).map((item) => ({
    wallet,
    ...item,
    description: `KWallet ${wallet}/${item.folder}/${item.entry}`,
  }));
}

export function linuxKeySources(
  browser: BrowserDef,
  env: NodeJS.ProcessEnv = process.env,
): LinuxKeySource[] {
  const secretService = linuxSecretToolLookups(browser).map((lookup) => ({
    command: 'secret-tool' as const,
    args: ['lookup', ...lookup.args],
    description: lookup.description,
  }));
  const kwallet = linuxKWalletLookups(browser, env).map((lookup) => ({
    command: 'kwallet-query' as const,
    args: [lookup.wallet, '-f', lookup.folder, '--read-password', lookup.entry],
    description: lookup.description,
  }));

  return [...secretService, ...kwallet];
}

function readLinuxSecret(source: LinuxKeySource): string | null {
  try {
    const password = execFileSync(source.command, source.args, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim();
    return password || null;
  } catch {
    return null;
  }
}

export function resolveLinuxV11Key(
  browser: BrowserDef,
  acceptsKey: (key: Buffer) => boolean,
  options: {
    env?: NodeJS.ProcessEnv;
    readSecret?: LinuxSecretReader;
  } = {},
): ResolvedLinuxKey {
  const sources = linuxKeySources(browser, options.env);
  const readSecret = options.readSecret ?? readLinuxSecret;
  const checked: string[] = [];
  const seenKeys = new Set<string>();

  for (const source of sources) {
    checked.push(source.description);
    const password = readSecret(source);
    if (!password) continue;

    const key = pbkdf2Sync(password, 'saltysalt', 1, 16, 'sha1');
    const fingerprint = key.toString('hex');
    if (seenKeys.has(fingerprint)) continue;
    seenKeys.add(fingerprint);

    try {
      if (acceptsKey(key)) {
        return { key, source: source.description };
      }
    } catch {
      // A candidate that cannot decrypt the probe is not the browser's key.
    }
  }

  const checkedSources = checked.length > 0
    ? checked.map((description) => `  - ${description}`).join('\n')
    : '  - no Linux key sources are configured for this browser';

  throw new Error(
    `Could not decrypt ${browser.displayName}'s X cookies with any browser-scoped Linux Safe Storage key.\n\n` +
    `Checked:\n${checkedSources}\n\n` +
    `Make sure ${browser.displayName} is logged into X and its password store is unlocked.\n` +
    'Or pass cookies manually:  ft sync --cookies <ct0> <auth_token>'
  );
}
