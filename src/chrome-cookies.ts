import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, platform } from 'node:os';
import { createHash, pbkdf2Sync, createDecipheriv, randomUUID, timingSafeEqual } from 'node:crypto';
import type { BrowserDef } from './browsers.js';
import { getKeychainEntries } from './browsers.js';
import { getWindowsKey, decryptWindowsCookie } from './chrome-cookies-windows.js';
import { linuxV10Key, resolveLinuxV11Key } from './chrome-cookies-linux.js';

export interface ChromeCookieResult {
  csrfToken: string;
  cookieHeader: string;
}

// ── macOS Keychain ───────────────────────────────────────────────────────────

function getMacOSKey(browser: BrowserDef): Buffer {
  const candidates = getKeychainEntries(browser);

  for (const candidate of candidates) {
    try {
      const password = execFileSync(
        'security',
        ['find-generic-password', '-w', '-s', candidate.service, '-a', candidate.account],
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
      ).trim();
      if (password) {
        return pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
      }
    } catch {
      // Try the next candidate.
    }
  }

  throw new Error(
    `Could not read ${browser.displayName} Safe Storage password from macOS Keychain.\n` +
    'Open the selected browser profile, unlock its keychain, and retry.'
  );
}

// ── Cookie decryption (macOS / Linux) ────────────────────────────────────────

export interface CookieDecryptionContext {
  dbVersion: number;
  hostKey: string;
  v11Key?: Buffer | null;
}

function stripAndVerifyHostDigest(
  decrypted: Buffer,
  context: CookieDecryptionContext,
): Buffer {
  if (context.dbVersion < 24) return decrypted;

  if (decrypted.length < 32) {
    throw new Error('Cookie decryption failed: Chrome host digest is missing.');
  }

  const storedDigest = decrypted.subarray(0, 32);
  const expectedDigest = createHash('sha256').update(context.hostKey).digest();
  if (!timingSafeEqual(storedDigest, expectedDigest)) {
    throw new Error('Cookie decryption failed: Chrome host digest does not match.');
  }

  return decrypted.subarray(32);
}

function sanitizeCookieValue(name: string, value: string, browser: BrowserDef): string {
  const cleaned = value.replace(/\0+$/g, '').trim();
  if (!cleaned || !/^[\x21-\x7E]+$/.test(cleaned)) {
    throw new Error(`Could not decrypt the ${name} cookie in ${browser.displayName}. ` +
      'Close the browser and retry, or select the correct --chrome-profile-directory.');
  }
  return cleaned;
}

export function decryptCookieValue(
  encryptedValue: Buffer,
  key: Buffer,
  context: CookieDecryptionContext,
): string {
  if (encryptedValue.length === 0) return '';

  const isV10 = encryptedValue[0] === 0x76 && encryptedValue[1] === 0x31 && encryptedValue[2] === 0x30;
  const isV11 = encryptedValue[0] === 0x76 && encryptedValue[1] === 0x31 && encryptedValue[2] === 0x31;

  if (isV10 || isV11) {
    if (isV11 && context.v11Key === null) {
      throw new Error(
        'This cookie uses a Linux Safe Storage key (v11), but no validated key is available.'
      );
    }

    const decryptKey = isV11 && context.v11Key ? context.v11Key : key;
    const iv = Buffer.alloc(16, 0x20); // 16 spaces
    const ciphertext = encryptedValue.subarray(3);
    let decrypted: Buffer;
    try {
      const decipher = createDecipheriv('aes-128-cbc', decryptKey, iv);
      decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new Error('Cookie decryption failed: encrypted data does not match the selected browser key.');
    }

    return stripAndVerifyHostDigest(decrypted, context).toString('utf8');
  }

  return encryptedValue.toString('utf8');
}

// ── SQLite cookie query ──────────────────────────────────────────────────────

interface RawCookie {
  name: string;
  host_key: string;
  encrypted_value_hex: string;
  value: string;
}

function queryDbVersion(dbPath: string): number {
  const tryQuery = (p: string) =>
    execFileSync('sqlite3', [p, "SELECT value FROM meta WHERE key='version';"], {
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000,
    }).trim();

  try {
    return parseInt(tryQuery(dbPath), 10) || 0;
  } catch {
    const tmpDb = join(tmpdir(), `ft-meta-${randomUUID()}.db`);
    try {
      copyFileSync(dbPath, tmpDb);
      return parseInt(tryQuery(tmpDb), 10) || 0;
    } catch {
      return 0;
    } finally {
      try { unlinkSync(tmpDb); } catch {}
    }
  }
}

function resolveCookieDbPath(chromeUserDataDir: string, profileDirectory: string): string {
  // Chrome 96+ / Chrome 130+ moved cookies to <profile>/Network/Cookies
  const networkPath = join(chromeUserDataDir, profileDirectory, 'Network', 'Cookies');
  if (existsSync(networkPath)) return networkPath;
  return join(chromeUserDataDir, profileDirectory, 'Cookies');
}

function queryCookies(dbPath: string, domain: string, names: string[], browser: BrowserDef): { cookies: RawCookie[]; dbVersion: number } {
  if (!existsSync(dbPath)) {
    throw new Error(
      `${browser.displayName} Cookies database not found at: ${dbPath}\n` +
      'Fix: Make sure the browser is installed and has been opened at least once.\n' +
      'If you use a non-default profile, pass --chrome-profile-directory <name>.'
    );
  }

  if (!/^[a-z0-9.-]+$/.test(domain) || names.length === 0) throw new Error('Invalid cookie query.');
  const safeDomain = domain.replace(/^\./, '');
  const nameList = names.map(n => `'${n.replace(/'/g, "''")}'`).join(',');
  const sql = `SELECT name, host_key, hex(encrypted_value) as encrypted_value_hex, value FROM cookies WHERE (host_key = '${safeDomain}' OR host_key LIKE '%.${safeDomain}') AND name IN (${nameList});`;

  const tryQuery = (path: string): string =>
    execFileSync('sqlite3', ['-json', path, sql], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 10000,
    }).trim();

  let output: string;
  try {
    output = tryQuery(dbPath);
  } catch {
    const tmpDb = join(tmpdir(), `ft-cookies-${randomUUID()}.db`);
    try {
      copyFileSync(dbPath, tmpDb);
      output = tryQuery(tmpDb);
    } catch (e2: any) {
      throw new Error(
        `Could not read ${browser.displayName} Cookies database.\n` +
        `Path: ${dbPath}\n` +
        `Error: ${e2.message}\n` +
        `Fix: If ${browser.displayName} is open, close it and retry.`
      );
    } finally {
      try { unlinkSync(tmpDb); } catch {}
    }
  }

  const dbVersion = queryDbVersion(dbPath);

  if (!output || output === '[]') return { cookies: [], dbVersion };
  try {
    return { cookies: JSON.parse(output), dbVersion };
  } catch {
    return { cookies: [], dbVersion };
  }
}

// ── Main export ──────────────────────────────────────────────────────────────

export function extractChromeCookies(
  chromeUserDataDir: string,
  profileDirectory: string,
  domain: string,
  names: string[],
  br: BrowserDef,
): Record<string, string> {
  const os = platform();
  const dbPath = resolveCookieDbPath(chromeUserDataDir, profileDirectory);
  const result = queryCookies(dbPath, domain, names, br);
  if (!result.cookies.length) return {};

  let key: Buffer;
  let v11Key: Buffer | null | undefined;
  let isWindows = false;

  if (os === 'darwin') {
    key = getMacOSKey(br);
  } else if (os === 'linux') {
    key = linuxV10Key();
    const v11Probe = result.cookies.find((cookie) =>
      cookie.name === 'ct0' && cookie.encrypted_value_hex.startsWith('763131')
    ) ?? result.cookies.find((cookie) => cookie.encrypted_value_hex.startsWith('763131'));

    if (v11Probe) {
      const encryptedProbe = Buffer.from(v11Probe.encrypted_value_hex, 'hex');
      v11Key = resolveLinuxV11Key(br, (candidateKey) => {
        try {
          const value = decryptCookieValue(encryptedProbe, key, {
            dbVersion: result.dbVersion,
            hostKey: v11Probe.host_key,
            v11Key: candidateKey,
          });
          sanitizeCookieValue(v11Probe.name, value, br);
          return true;
        } catch {
          return false;
        }
      }).key;
    }
  } else if (os === 'win32') {
    key = getWindowsKey(chromeUserDataDir, br);
    isWindows = true;
  } else {
    throw new Error(
      `Automatic cookie extraction is not supported on ${os}.`
    );
  }

  const decrypted = new Map<string, string>();
  for (const cookie of result.cookies) {
    const hexVal = cookie.encrypted_value_hex;
    if (hexVal && hexVal.length > 0) {
      const buf = Buffer.from(hexVal, 'hex');
      if (isWindows) {
        decrypted.set(cookie.name, decryptWindowsCookie(buf, key));
      } else {
        decrypted.set(cookie.name, decryptCookieValue(buf, key, {
          dbVersion: result.dbVersion,
          hostKey: cookie.host_key,
          v11Key,
        }));
      }
    } else if (cookie.value) {
      decrypted.set(cookie.name, cookie.value);
    }
  }

  return Object.fromEntries([...decrypted].map(([name, value]) => [name, sanitizeCookieValue(name, value, br)]));
}

export function extractChromeXCookies(
  chromeUserDataDir: string,
  profileDirectory = 'Default',
  browser: BrowserDef | undefined = undefined,
): ChromeCookieResult {
  const br = browser ?? { id: 'chrome', displayName: 'Google Chrome', cookieBackend: 'chromium' as const, keychainEntries: [] };
  const cookies = extractChromeCookies(chromeUserDataDir, profileDirectory, 'x.com', ['ct0', 'auth_token'], br);
  const ct0 = cookies.ct0;
  const authToken = cookies.auth_token;

  if (!ct0) {
    throw new Error(
      `No ct0 CSRF cookie found for x.com in ${br.displayName}.\n` +
      'This means you are not logged into X in this browser.\n\n' +
      'Fix:\n' +
      `  1. Open ${br.displayName}\n` +
      '  2. Go to https://x.com and log in\n' +
      '  3. Re-run this command\n\n' +
      (profileDirectory !== 'Default'
        ? `Using profile: "${profileDirectory}"\n`
        : 'Using the Default profile. If your X login is in a different profile,\n' +
          'pass --chrome-profile-directory <name> (e.g., "Profile 1").\n') +
      '\nOr pass cookies manually:  ft sync --cookies <ct0> <auth_token>'
    );
  }

  const cleanCt0 = sanitizeCookieValue('ct0', ct0, br);
  const cookieParts = [`ct0=${cleanCt0}`];
  if (authToken) cookieParts.push(`auth_token=${sanitizeCookieValue('auth_token', authToken, br)}`);
  const cookieHeader = cookieParts.join('; ');

  return { csrfToken: cleanCt0, cookieHeader };
}
