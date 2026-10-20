import { loadChromeSessionConfig } from './config.js';
import { extractChromeCookies } from './chrome-cookies.js';
import { extractFirefoxCookies } from './firefox-cookies.js';

const COOKIE_NAMES = ['sessionid', 'csrftoken', 'ds_user_id', 'mid', 'ig_did', 'rur'];

export interface InstagramSessionOptions {
  browser?: string;
  chromeUserDataDir?: string;
  chromeProfileDirectory?: string;
  firefoxProfileDir?: string;
}

export function validateInstagramCookies(input: Record<string, string>): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const name of COOKIE_NAMES) {
    if (!input[name]) continue;
    if (!/^[\x21-\x7E]+$/.test(input[name]) || /[;\r\n]/.test(input[name])) {
      throw new Error(`Invalid Instagram ${name} cookie. Log into Instagram again in your browser.`);
    }
    cookies[name] = input[name];
  }
  for (const name of ['sessionid', 'csrftoken', 'ds_user_id']) {
    if (!cookies[name]) {
      throw new Error(`No Instagram ${name} cookie found. Log into instagram.com in the selected browser and retry.`);
    }
  }
  if (!/^\d+$/.test(cookies.ds_user_id)) throw new Error('Invalid Instagram account ID cookie. Log in again.');
  return cookies;
}

export function loadInstagramSession(options: InstagramSessionOptions = {}): Record<string, string> {
  const config = loadChromeSessionConfig({ browserId: options.browser });
  const cookies = config.browser.cookieBackend === 'firefox'
    ? extractFirefoxCookies('instagram.com', COOKIE_NAMES, options.firefoxProfileDir)
    : extractChromeCookies(
      options.chromeUserDataDir ?? config.chromeUserDataDir,
      options.chromeProfileDirectory ?? config.chromeProfileDirectory,
      'instagram.com', COOKIE_NAMES, config.browser,
    );
  return validateInstagramCookies(cookies);
}
