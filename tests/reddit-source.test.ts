import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRedditSource, isRedditSource } from '../src/reddit-source.js';

test('subreddit inputs normalize to one listing and preserve explicit sort/time', () => {
  for (const source of ['r/EarthPorn', '/r/EarthPorn/', 'https://reddit.com/r/EarthPorn', 'https://old.reddit.com/r/EarthPorn/?utm_source=share']) {
    assert.deepEqual(parseRedditSource(source), { subreddit: 'earthporn', listingUrl: 'https://www.reddit.com/r/earthporn/new/' });
    assert.equal(isRedditSource(source), true);
  }
  assert.equal(parseRedditSource('https://www.reddit.com/r/pics/top/?t=all').listingUrl, 'https://www.reddit.com/r/pics/top/?t=all');
  assert.equal(parseRedditSource('r/pics/hot').listingUrl, 'https://www.reddit.com/r/pics/hot/');
  assert.equal(isRedditSource('@someone'), false);
  assert.equal(isRedditSource('https://instagram.com/someone/'), false);
});

test('subreddit parser rejects posts, feeds, multiple communities, credentials and ambiguous queries', () => {
  for (const source of ['pics', '@pics', 'https://evilreddit.com/r/pics/', 'file://reddit.com/r/pics/',
    'https://secret:password@reddit.com/r/pics/', 'https://reddit.com:8080/r/pics/',
    'https://reddit.com/user/pics/', 'https://reddit.com/', 'r/pics/comments/abc/title',
    'r/pics/search?q=images', 'r/pics+aww', 'r/../', 'r/pics/new?t=all', 'r/pics/top?t=unknown',
    'r/pics?after=t3_abc', 'r/pics?limit=1', 'r/pics?sort=top']) {
    assert.throws(() => parseRedditSource(source), /Reddit|subreddit/);
  }
});
