import { loadChromeSessionConfig, loadEnv } from './config.js';
import { extractChromeCookies } from './chrome-cookies.js';
import { extractFirefoxCookies } from './firefox-cookies.js';

const COOKIE_NAMES = ['reddit_session', 'token_v2', 'loid', 'session_tracker', 'csrf_token'];

export interface RedditSessionOptions {
  browser?: string;
  chromeUserDataDir?: string;
  chromeProfileDirectory?: string;
  firefoxProfileDir?: string;
}

export interface RedditSession {
  cookies: Record<string, string>;
  browser: 'chrome' | 'firefox';
}

interface RedditSessionDependencies {
  loadConfig: typeof loadChromeSessionConfig;
  readChrome: typeof extractChromeCookies;
  readFirefox: typeof extractFirefoxCookies;
}

export function validateRedditCookies(input: Record<string, string>): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const name of COOKIE_NAMES) {
    if (!input[name]) continue;
    if (!/^[\x21-\x7E]+$/.test(input[name]) || /[;\r\n]/.test(input[name])) {
      throw new Error(`Invalid Reddit ${name} cookie. Log into Reddit again in your browser.`);
    }
    cookies[name] = input[name];
  }
  // Reddit also issues a loid cookie after a normal browser visit. It can be
  // needed for public listings even when the browser is not logged in.
  if (!cookies.reddit_session && !cookies.token_v2 && !cookies.loid) {
    throw new Error('No Reddit browser cookies found. Open the subreddit in the selected browser, sign in if needed, then retry.');
  }
  return cookies;
}

/** Public downloads do not inspect browser data unless a browser/profile is selected. */
export function loadRedditSession(options: RedditSessionOptions = {},
  dependencies: RedditSessionDependencies = {
    loadConfig: loadChromeSessionConfig, readChrome: extractChromeCookies, readFirefox: extractFirefoxCookies,
  },
): RedditSession {
  loadEnv();
  if (!options.browser && !options.chromeUserDataDir && !options.chromeProfileDirectory && !options.firefoxProfileDir &&
      !process.env.FT_BROWSER && !process.env.FT_CHROME_USER_DATA_DIR && !process.env.FT_CHROME_PROFILE_DIRECTORY) {
    return { cookies: {}, browser: 'chrome' };
  }
  const config = dependencies.loadConfig({ browserId: options.browser ?? (options.firefoxProfileDir ? 'firefox' : undefined) });
  const cookies = config.browser.cookieBackend === 'firefox'
    ? dependencies.readFirefox('reddit.com', COOKIE_NAMES, options.firefoxProfileDir)
    : dependencies.readChrome(options.chromeUserDataDir ?? config.chromeUserDataDir,
      options.chromeProfileDirectory ?? config.chromeProfileDirectory, 'reddit.com', COOKIE_NAMES, config.browser);
  return { cookies: validateRedditCookies(cookies),
    browser: config.browser.cookieBackend === 'firefox' ? 'firefox' : 'chrome' };
}
