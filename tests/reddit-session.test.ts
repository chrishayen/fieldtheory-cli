import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRedditSession, validateRedditCookies } from '../src/reddit-session.js';
import { getBrowser } from '../src/browsers.js';

test('public Reddit downloads do not require a local browser session', () => {
  const keys = ['FT_BROWSER', 'FT_CHROME_USER_DATA_DIR', 'FT_CHROME_PROFILE_DIRECTORY'];
  const previous = keys.map(key => process.env[key]);
  try {
    for (const key of keys) delete process.env[key];
    assert.deepEqual(loadRedditSession(), { cookies: {}, browser: 'chrome' });
  } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
});

test('Reddit pairs cookies with the selected browser family and profile', () => {
  for (const browser of ['chrome', 'brave', 'edge', 'firefox']) {
    const expectedFamily = browser === 'firefox' ? 'firefox' : 'chrome';
    const cookies = { reddit_session: 'synthetic-session' };
    const session = loadRedditSession({ browser, chromeUserDataDir: '/fixture/chrome',
      chromeProfileDirectory: 'Profile 1', firefoxProfileDir: '/fixture/firefox' }, {
      loadConfig: options => {
        assert.equal(options?.browserId, browser);
        return { browser: getBrowser(browser), chromeUserDataDir: '/unused', chromeProfileDirectory: 'Default' };
      },
      readChrome: (dir, profile, domain, names, selected) => {
        assert.equal(expectedFamily, 'chrome');
        assert.equal(dir, '/fixture/chrome');
        assert.equal(profile, 'Profile 1');
        assert.equal(domain, 'reddit.com');
        assert.ok(names.includes('reddit_session'));
        assert.equal(selected.id, browser);
        return cookies;
      },
      readFirefox: (domain, names, profile) => {
        assert.equal(expectedFamily, 'firefox');
        assert.equal(domain, 'reddit.com');
        assert.ok(names.includes('reddit_session'));
        assert.equal(profile, '/fixture/firefox');
        return cookies;
      },
    });
    assert.deepEqual(session, { cookies, browser: expectedFamily });
  }
});

test('Reddit session validation accepts session cookies and excludes unrelated credentials', () => {
  assert.deepEqual(validateRedditCookies({ reddit_session: 'synthetic%2Bsession', token_v2: 'synthetic.jwt', unrelated: 'secret' }),
    { reddit_session: 'synthetic%2Bsession', token_v2: 'synthetic.jwt' });
  assert.deepEqual(validateRedditCookies({ token_v2: 'synthetic.jwt' }), { token_v2: 'synthetic.jwt' });
  assert.deepEqual(validateRedditCookies({ loid: 'browser-visit-token' }), { loid: 'browser-visit-token' });
  assert.throws(() => validateRedditCookies({ session_tracker: 'anonymous' }), /No Reddit browser cookies/);
  for (const value of ['bad\nvalue', 'bad;value', 'bad value', 'bad\0value']) {
    assert.throws(() => validateRedditCookies({ reddit_session: value }), /Invalid Reddit/);
  }
});

test('Reddit honors FT_BROWSER instead of silently sending anonymous requests', () => {
  const previous = process.env.FT_BROWSER;
  process.env.FT_BROWSER = 'invalid-browser-fixture';
  try {
    assert.throws(() => loadRedditSession(), /Unknown browser: "invalid-browser-fixture"/);
  } finally {
    if (previous === undefined) delete process.env.FT_BROWSER;
    else process.env.FT_BROWSER = previous;
  }
});
