import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { decryptCookieValue } from '../src/chrome-cookies.js';

function encryptLikeChrome(
  plaintext: string,
  password = 'test-password',
  options: { dbVersion?: number; hostKey?: string; prefix?: 'v10' | 'v11' } = {},
): { encrypted: Buffer; key: Buffer } {
  const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  const iv = Buffer.alloc(16, 0x20);
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  const value = Buffer.from(plaintext, 'utf8');
  const payload = (options.dbVersion ?? 0) >= 24
    ? Buffer.concat([createHash('sha256').update(options.hostKey ?? '').digest(), value])
    : value;
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const encrypted = Buffer.concat([Buffer.from(options.prefix ?? 'v10'), ciphertext]);
  return { encrypted, key };
}

const DEFAULT_DECRYPTION_CONTEXT = { dbVersion: 0, hostKey: '' };

test('decryptCookieValue: decrypts v10-prefixed Chrome cookie', () => {
  const { encrypted, key } = encryptLikeChrome('my-secret-csrf-token');
  const result = decryptCookieValue(encrypted, key, DEFAULT_DECRYPTION_CONTEXT);
  assert.equal(result, 'my-secret-csrf-token');
});

test('decryptCookieValue: returns empty string for empty buffer', () => {
  const key = pbkdf2Sync('test', 'saltysalt', 1003, 16, 'sha1');
  const result = decryptCookieValue(Buffer.alloc(0), key, DEFAULT_DECRYPTION_CONTEXT);
  assert.equal(result, '');
});

test('decryptCookieValue: returns raw utf8 for non-v10 prefix (unencrypted)', () => {
  const key = pbkdf2Sync('test', 'saltysalt', 1003, 16, 'sha1');
  const buf = Buffer.from('plain-cookie-value', 'utf8');
  const result = decryptCookieValue(buf, key, DEFAULT_DECRYPTION_CONTEXT);
  assert.equal(result, 'plain-cookie-value');
});

test('decryptCookieValue: round-trips various cookie values', () => {
  const values = [
    'abc123',
    'a-much-longer-csrf-token-that-is-over-16-bytes-long-and-needs-multiple-blocks',
    '特殊文字',
    '{"json":"value"}',
  ];
  for (const value of values) {
    const { encrypted, key } = encryptLikeChrome(value);
    const result = decryptCookieValue(encrypted, key, DEFAULT_DECRYPTION_CONTEXT);
    assert.equal(result, value, `Round-trip failed for: ${value}`);
  }
});

test('decryptCookieValue: uses correct PBKDF2 parameters (1003 iterations, sha1, saltysalt)', () => {
  const password = 'Chrome-Safe-Storage-Password';
  const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
  const { encrypted } = encryptLikeChrome('test-value', password);
  const result = decryptCookieValue(encrypted, key, DEFAULT_DECRYPTION_CONTEXT);
  assert.equal(result, 'test-value');
});

test('decryptCookieValue: verifies and removes the Chrome DB v24 host digest', () => {
  const hostKey = '.x.com';
  const { encrypted, key } = encryptLikeChrome('csrf-token', 'test-password', {
    dbVersion: 24,
    hostKey,
    prefix: 'v11',
  });

  const result = decryptCookieValue(encrypted, key, {
    dbVersion: 24,
    hostKey,
    v11Key: key,
  });

  assert.equal(result, 'csrf-token');
});

test('decryptCookieValue: rejects a DB v24 cookie for a different host', () => {
  const { encrypted, key } = encryptLikeChrome('csrf-token', 'test-password', {
    dbVersion: 24,
    hostKey: '.chromium.invalid',
    prefix: 'v11',
  });

  assert.throws(
    () => decryptCookieValue(encrypted, key, {
      dbVersion: 24,
      hostKey: '.x.com',
      v11Key: key,
    }),
    /Chrome host digest does not match/,
  );
});

test('decryptCookieValue: converts an invalid key failure into a stable error', () => {
  const { encrypted } = encryptLikeChrome('csrf-token');
  const wrongKey = pbkdf2Sync('wrong-password', 'saltysalt', 1003, 16, 'sha1');

  assert.throws(
    () => decryptCookieValue(encrypted, wrongKey, DEFAULT_DECRYPTION_CONTEXT),
    /^Error: Cookie decryption failed:/,
  );
});
