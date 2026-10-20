const HOSTS = new Set(['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com']);
const SORTS = new Set(['new', 'hot', 'top', 'rising', 'controversial']);
const TIMES = new Set(['hour', 'day', 'week', 'month', 'year', 'all']);

export interface RedditSource {
  subreddit: string;
  listingUrl: string;
}

export function isRedditSource(source: string): boolean {
  if (/^\/?r\//i.test(source.trim())) return true;
  try { return HOSTS.has(new URL(source.trim()).hostname); }
  catch { return false; }
}

/** Accept one subreddit listing, never a user feed, post, or arbitrary URL. */
export function parseRedditSource(source: string): RedditSource {
  const invalid = () => new Error('Expected r/subreddit or a Reddit subreddit URL, optionally ending in /new, /hot, /top, /rising, or /controversial.');
  const input = source.trim();
  let url: URL;
  try { url = new URL(/^\/?r\//i.test(input) ? `https://www.reddit.com/${input.replace(/^\//, '')}` : input); }
  catch { throw invalid(); }
  const match = /^\/r\/([a-z0-9_]{2,21})(?:\/([a-z]+))?\/?$/i.exec(url.pathname);
  if (!HOSTS.has(url.hostname) || !['https:', 'http:'].includes(url.protocol) ||
      url.username || url.password || url.port || !match) throw invalid();
  const subreddit = match[1].toLowerCase();
  const sort = (match[2] ?? 'new').toLowerCase();
  if (!SORTS.has(sort)) throw invalid();
  const time = url.searchParams.get('t');
  if (time && (!TIMES.has(time) || !['top', 'controversial'].includes(sort))) {
    throw new Error('Reddit t= must be hour, day, week, month, year, or all and requires /top or /controversial.');
  }
  // Tracking parameters can be discarded; parameters changing the listing must
  // not silently change which content is downloaded.
  for (const key of url.searchParams.keys()) {
    if (key !== 't' && !key.startsWith('utm_') && !['share_id', 'rdt'].includes(key)) {
      throw new Error(`Unsupported Reddit listing parameter: ${key}`);
    }
  }
  const listingUrl = `https://www.reddit.com/r/${subreddit}/${sort}/${time ? `?t=${time}` : ''}`;
  return { subreddit, listingUrl };
}
