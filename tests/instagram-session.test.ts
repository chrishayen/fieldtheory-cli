import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDb, saveDb } from '../src/db.js';
import { getBrowser } from '../src/browsers.js';
import { extractChromeCookies, extractChromeXCookies } from '../src/chrome-cookies.js';
import { linuxV10Key } from '../src/chrome-cookies-linux.js';
import { loadInstagramSession, validateInstagramCookies } from '../src/instagram-session.js';

const cookies = { sessionid: '123%3Atest-session', csrftoken: 'csrf-test', ds_user_id: '123' };

test('Instagram accepts only the session cookie allowlist and rejects missing/invalid credentials without exposing them', () => {
  assert.deepEqual(validateInstagramCookies({ ...cookies, unrelated: 'ignore' }), cookies);
  for (const name of Object.keys(cookies)) {
    const bad = { ...cookies, [name]: '' };
    assert.throws(() => validateInstagramCookies(bad), /No Instagram .* cookie/);
  }
  assert.throws(() => validateInstagramCookies({ ...cookies, sessionid: 'secret\r\ninjection' }), error => {
    assert.doesNotMatch(String(error), /secret|injection/);
    return true;
  });
  assert.throws(() => validateInstagramCookies({ ...cookies, ds_user_id: 'not-an-id' }), /account ID/);
});

test('Instagram reuses the selected Firefox profile and isolates cookies by exact domain', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ft-ig-firefox-'));
  const db = await createDb();
  try {
    db.run('CREATE TABLE moz_cookies (host TEXT, name TEXT, value TEXT)');
    for (const [name, value] of Object.entries(cookies)) {
      db.run('INSERT INTO moz_cookies VALUES (?, ?, ?)', ['.instagram.com', name, value]);
      db.run('INSERT INTO moz_cookies VALUES (?, ?, ?)', ['evilinstagram.com', name, 'wrong-session']);
      db.run('INSERT INTO moz_cookies VALUES (?, ?, ?)', ['.x.com', name, 'x-session']);
    }
    saveDb(db, path.join(dir, 'cookies.sqlite'));
    assert.deepEqual(loadInstagramSession({ browser: 'firefox', firefoxProfileDir: dir }), cookies);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Chromium decrypts Instagram cookies with the same Linux key and host-digest verification as X',
  { skip: process.platform !== 'linux' }, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ft-ig-chrome-'));
    const db = await createDb();
    try {
      mkdirSync(path.join(dir, 'Profile 1', 'Network'), { recursive: true });
      db.run('CREATE TABLE meta (key TEXT, value TEXT)');
      db.run("INSERT INTO meta VALUES ('version', '24')");
      db.run('CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB, value TEXT)');
      for (const [name, value] of Object.entries(cookies)) {
        const host = name === 'csrftoken' ? 'instagram.com' : '.instagram.com';
        const cipher = createCipheriv('aes-128-cbc', linuxV10Key(), Buffer.alloc(16, 0x20));
        const plaintext = Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from(value)]);
        const encrypted = Buffer.concat([Buffer.from('v10'), cipher.update(plaintext), cipher.final()]);
        db.run('INSERT INTO cookies VALUES (?, ?, ?, ?)', [host, name, encrypted, '']);
        db.run('INSERT INTO cookies VALUES (?, ?, ?, ?)', ['evilinstagram.com', name, Buffer.alloc(0), 'wrong']);
      }
      db.run('INSERT INTO cookies VALUES (?, ?, ?, ?)', ['.x.com', 'ct0', Buffer.alloc(0), 'x-csrf']);
      saveDb(db, path.join(dir, 'Profile 1', 'Network', 'Cookies'));
      assert.deepEqual(extractChromeCookies(dir, 'Profile 1', 'instagram.com', Object.keys(cookies), getBrowser('chrome')), cookies);
      assert.deepEqual(loadInstagramSession({ browser: 'chrome', chromeUserDataDir: dir, chromeProfileDirectory: 'Profile 1' }), cookies);
      assert.equal(extractChromeXCookies(dir, 'Profile 1', getBrowser('chrome')).csrfToken, 'x-csrf');
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
