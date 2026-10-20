import test from 'node:test';
import assert from 'node:assert/strict';
import type { spawnSync, SpawnSyncReturns } from 'node:child_process';
import { buildWindowsDpapiScript, runWindowsDpapi, windowsPowerShellCandidates } from '../src/chrome-cookies-windows.js';

function makeSpawnResult(overrides: Partial<SpawnSyncReturns<string>>): SpawnSyncReturns<string> {
  return {
    pid: 1,
    output: [null, '', ''],
    stdout: '',
    stderr: '',
    status: 0,
    signal: null,
    ...overrides,
  };
}

test('buildWindowsDpapiScript: probes assemblies before calling ProtectedData', () => {
  const script = buildWindowsDpapiScript('base64');
  assert.match(script, /Add-Type -AssemblyName \$assembly/);
  assert.match(script, /System\.Security\.Cryptography\.ProtectedData/);
  assert.match(script, /DPAPI types are unavailable in this PowerShell runtime/);
  assert.match(script, /ToBase64String/);
});

test('windowsPowerShellCandidates: only returns trusted absolute paths', () => {
  const candidates = windowsPowerShellCandidates({
    SystemRoot: 'C:\\Windows',
  } as NodeJS.ProcessEnv, () => true);
  assert.equal(candidates[0], 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(candidates[1], 'C:\\Windows\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(candidates.length, 2);
});

test('windowsPowerShellCandidates: returns empty when SystemRoot is missing or relative', () => {
  assert.deepEqual(windowsPowerShellCandidates({} as NodeJS.ProcessEnv), []);
  assert.deepEqual(windowsPowerShellCandidates({ SystemRoot: 'Windows' } as NodeJS.ProcessEnv), []);
});

test('runWindowsDpapi: falls back to Sysnative when the System32 path is unavailable', () => {
  const calls: string[] = [];
  const fakeSpawn = ((command: string) => {
    calls.push(command);
    if (calls.length === 1) {
      const err = Object.assign(new Error('not found'), { code: 'ENOENT' });
      return makeSpawnResult({ error: err, status: null });
    }
    return makeSpawnResult({ stdout: 'ZGVjcnlwdGVk\n' });
  }) as unknown as typeof spawnSync;

  const out = runWindowsDpapi(Buffer.from('secret'), 'base64', {
    env: { SystemRoot: 'C:\\Windows' },
    failureLabel: 'Could not decrypt encryption key via DPAPI.',
    pathExists: () => true,
    spawn: fakeSpawn,
    timeoutMs: 1000,
  });

  assert.equal(out, 'ZGVjcnlwdGVk');
  assert.equal(calls[0], 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(calls[1], 'C:\\Windows\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('runWindowsDpapi: surfaces runtime mismatch clearly', () => {
  const fakeSpawn = (() => makeSpawnResult({
    status: 1,
    stderr: 'DPAPI types are unavailable in this PowerShell runtime. Prefer Windows PowerShell (powershell.exe).',
  })) as unknown as typeof spawnSync;

  assert.throws(
    () => runWindowsDpapi(Buffer.from('secret'), 'base64', {
      env: { SystemRoot: 'C:\\Windows' },
      failureLabel: 'Could not decrypt encryption key via DPAPI.',
      pathExists: () => true,
      spawn: fakeSpawn,
      timeoutMs: 1000,
    }),
    /Could not decrypt encryption key via DPAPI\.[\s\S]*DPAPI types are unavailable in this PowerShell runtime/,
  );
});

test('runWindowsDpapi: reports when no PowerShell runtime is available', () => {
  const fakeSpawn = (() => {
    const err = Object.assign(new Error('not found'), { code: 'ENOENT' });
    return makeSpawnResult({ error: err, status: null });
  }) as unknown as typeof spawnSync;

  assert.throws(
    () => runWindowsDpapi(Buffer.from('secret'), 'base64', {
      env: { SystemRoot: 'C:\\Windows' },
      failureLabel: 'Could not decrypt encryption key via DPAPI.',
      spawn: fakeSpawn,
      timeoutMs: 1000,
    }),
    /Could not decrypt encryption key via DPAPI\.[\s\S]*Could not find a trusted Windows PowerShell binary for DPAPI decryption/,
  );
});
