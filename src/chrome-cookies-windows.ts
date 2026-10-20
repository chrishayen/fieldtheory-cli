import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, win32 as winPath } from 'node:path';
import { createDecipheriv } from 'node:crypto';
import type { BrowserDef } from './browsers.js';

// ── Windows DPAPI ────────────────────────────────────────────────────────────

type WindowsDpapiOutputMode = 'base64' | 'utf8';

const WINDOWS_DPAPI_RUNTIME_HINT =
  'DPAPI types are unavailable in this PowerShell runtime. Prefer Windows PowerShell (powershell.exe).';

export function windowsPowerShellCandidates(
  env: NodeJS.ProcessEnv = process.env,
  pathExists: (path: string) => boolean = existsSync,
): string[] {
  const systemRoot = env.SystemRoot || env.WINDIR;
  if (!systemRoot || !winPath.isAbsolute(systemRoot)) {
    return [];
  }

  const candidates = [
    winPath.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    winPath.join(systemRoot, 'Sysnative', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ];

  return [...new Set(candidates.filter(candidate => pathExists(candidate)))];
}

export function buildWindowsDpapiScript(outputMode: WindowsDpapiOutputMode): string {
  const outputLine = outputMode === 'base64'
    ? '    [System.Console]::WriteLine([System.Convert]::ToBase64String($dec))'
    : '    [System.Console]::WriteLine([System.Text.Encoding]::UTF8.GetString($dec))';

  return [
    "$ErrorActionPreference = 'Stop'",
    "$assemblies = @('System.Security.Cryptography.ProtectedData', 'System.Security')",
    '$dpapiReady = $false',
    'foreach ($assembly in $assemblies) {',
    '  try { Add-Type -AssemblyName $assembly -ErrorAction Stop | Out-Null } catch {}',
    '  try {',
    '    [void][System.Security.Cryptography.ProtectedData]',
    '    [void][System.Security.Cryptography.DataProtectionScope]',
    '    $dpapiReady = $true',
    '    break',
    '  } catch {}',
    '}',
    'if (-not $dpapiReady) {',
    `  throw '${WINDOWS_DPAPI_RUNTIME_HINT}'`,
    '}',
    '$input | ForEach-Object {',
    '  $line = "$_".Trim()',
    '  if ($line) {',
    '    $bytes = [System.Convert]::FromBase64String($line)',
    '    $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    outputLine,
    '  }',
    '}',
  ].join('\n');
}

interface WindowsDpapiOptions {
  env?: NodeJS.ProcessEnv;
  failureLabel: string;
  pathExists?: (path: string) => boolean;
  spawn?: typeof spawnSync;
  timeoutMs: number;
}

export function runWindowsDpapi(
  encryptedValue: Buffer,
  outputMode: WindowsDpapiOutputMode,
  options: WindowsDpapiOptions,
): string {
  const spawn = options.spawn ?? spawnSync;
  const script = buildWindowsDpapiScript(outputMode);
  const commands = windowsPowerShellCandidates(options.env, options.pathExists);
  let sawRuntime = false;
  let lastProblem = '';

  for (const command of commands) {
    const result = spawn(
      command,
      ['-NonInteractive', '-NoProfile', '-Command', script],
      {
        input: encryptedValue.toString('base64'),
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: options.timeoutMs,
        windowsHide: true,
      }
    );

    const out = typeof result.stdout === 'string' ? result.stdout.trim() : '';
    const err = typeof result.stderr === 'string' ? result.stderr.trim() : '';

    if (result.error) {
      const error = result.error as NodeJS.ErrnoException;
      if (error.code === 'ENOENT') continue;
      sawRuntime = true;
      lastProblem = `${command}: ${error.message}`;
      continue;
    }

    sawRuntime = true;
    if (result.status === 0 && out) return out;

    const detail = err || `Process exited with status ${result.status ?? 'unknown'}.`;
    if (!lastProblem || detail.includes(WINDOWS_DPAPI_RUNTIME_HINT)) {
      lastProblem = `${command}: ${detail}`;
    }
  }

  if (!sawRuntime) {
    throw new Error(
      `${options.failureLabel}\n` +
      'Could not find a trusted Windows PowerShell binary for DPAPI decryption.\n' +
      'Expected Windows PowerShell under %SystemRoot%\\System32 or %SystemRoot%\\Sysnative.\n' +
      'Or pass cookies manually:  ft sync --cookies <ct0> <auth_token>'
    );
  }

  throw new Error(
    `${options.failureLabel}\n` +
    (lastProblem ? `${lastProblem}\n` : '') +
    'Try running as the same Windows user that owns the browser profile.\n' +
    'Or pass cookies manually:  ft sync --cookies <ct0> <auth_token>'
  );
}

export function getWindowsKey(chromeUserDataDir: string, browser: BrowserDef): Buffer {
  const localStatePath = join(chromeUserDataDir, 'Local State');
  if (!existsSync(localStatePath)) {
    throw new Error(
      `${browser.displayName} "Local State" not found at: ${localStatePath}\n` +
      'Make sure the browser is installed and has been opened at least once.\n' +
      'Or pass cookies manually:  ft sync --cookies <ct0> <auth_token>'
    );
  }

  let localState: any;
  try {
    localState = JSON.parse(readFileSync(localStatePath, 'utf8'));
  } catch {
    throw new Error(`Could not read Local State at: ${localStatePath}`);
  }

  const encryptedKeyB64: string | undefined = localState?.os_crypt?.encrypted_key;
  if (!encryptedKeyB64) {
    throw new Error(
      'Could not find os_crypt.encrypted_key in Local State.\n' +
      'Pass cookies manually:  ft sync --cookies <ct0> <auth_token>'
    );
  }

  const encryptedKeyWithPrefix = Buffer.from(encryptedKeyB64, 'base64');
  if (encryptedKeyWithPrefix.subarray(0, 5).toString('ascii') !== 'DPAPI') {
    throw new Error('Encryption key does not have expected DPAPI prefix.');
  }
  const encryptedKey = encryptedKeyWithPrefix.subarray(5);

  const out = runWindowsDpapi(encryptedKey, 'base64', {
    failureLabel: 'Could not decrypt encryption key via DPAPI.',
    timeoutMs: 10000,
  });

  return Buffer.from(out, 'base64');
}

export function decryptWindowsCookie(encryptedValue: Buffer, key: Buffer): string {
  // Chrome 80+ on Windows: "v10" prefix + 12-byte nonce + ciphertext + 16-byte GCM tag
  if (encryptedValue.length > 3 && encryptedValue.subarray(0, 3).toString('ascii') === 'v10') {
    const nonce = encryptedValue.subarray(3, 15);
    const ciphertextAndTag = encryptedValue.subarray(15);
    const tag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);
    const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);

    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(ciphertext);
    decrypted = Buffer.concat([decrypted, decipher.final()]);
    return decrypted.toString('utf8');
  }

  // Older DPAPI-only cookies — pipe via stdin to PowerShell
  try {
    const out = runWindowsDpapi(encryptedValue, 'utf8', {
      failureLabel: 'Could not decrypt Windows cookie via DPAPI.',
      timeoutMs: 5000,
    });
    if (out) return out;
  } catch {
    // Fall back to raw UTF-8 to preserve older best-effort behavior.
  }

  return encryptedValue.toString('utf8');
}

