import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fetchProfileMedia, parseProfileMediaSource, parseUserMediaResponse } from '../src/profile-media.js';

test('parseProfileMediaSource accepts profile media URLs and handles', () => {
  assert.deepEqual(parseProfileMediaSource('https://x.com/Toki_iro_iro/media'), {
    handle: 'Toki_iro_iro',
    profileUrl: 'https://x.com/Toki_iro_iro/media',
  });
  assert.deepEqual(parseProfileMediaSource('@alice'), {
    handle: 'alice',
    profileUrl: 'https://x.com/alice/media',
  });
  assert.throws(() => parseProfileMediaSource('https://x.com/alice/status/1'), /profile media URL/);
  assert.throws(() => parseProfileMediaSource('https://example.com/alice/media'), /x\.com or twitter\.com/);
});

function mediaResponse(tweetId: string, mediaUrl: string, cursor?: string): any {
  const entries: any[] = [{
    entryId: `tweet-${tweetId}`,
    content: {
      itemContent: {
        tweet_results: {
          result: {
            rest_id: tweetId,
            core: { user_results: { result: { core: { screen_name: 'alice' } } } },
            legacy: {
              id_str: tweetId,
              extended_entities: {
                media: [
                  { type: 'photo', media_url_https: mediaUrl, original_info: { width: 1200, height: 800 }, ext_alt_text: 'test photo' },
                  { type: 'video', media_url_https: 'https://pbs.twimg.com/video_thumb/poster.jpg' },
                ],
              },
            },
          },
        },
      },
    },
  }];
  if (cursor) entries.push({ entryId: 'cursor-bottom-1', content: { cursorType: 'Bottom', value: cursor } });
  return {
    data: {
      user: {
        result: {
          timeline_v2: {
            timeline: { instructions: [{ type: 'TimelineAddEntries', entries }] },
          },
        },
      },
    },
  };
}

test('parseUserMediaResponse extracts original-resolution photos and bottom cursor', () => {
  const result = parseUserMediaResponse(
    mediaResponse('123', 'https://pbs.twimg.com/media/example.jpg?name=small', 'next-page'),
    'alice',
  );
  assert.equal(result.nextCursor, 'next-page');
  assert.deepEqual(result.postIds, ['123']);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].sourceUrl, 'https://pbs.twimg.com/media/example.jpg?name=orig');
  assert.equal(result.targets[0].width, 1200);
  assert.equal(result.targets[0].altText, 'test photo');
});

test('fetchProfileMedia treats a changing empty cursor tail as complete', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-profile-media-stale-test-'));
  const originalFetch = globalThis.fetch;
  let page = 0;
  globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.includes('/UserByScreenName')) {
      return Response.json({ data: { user: { result: { rest_id: '42' } } } });
    }
    page += 1;
    return Response.json({
      data: {
        user: {
          result: {
            timeline_v2: {
              timeline: {
                instructions: [{
                  type: 'TimelineAddEntries',
                  entries: [{ entryId: `cursor-bottom-${page}`, content: { cursorType: 'Bottom', value: `cursor-${page}` } }],
                }],
              },
            },
          },
        },
      },
    });
  };
  try {
    const result = await fetchProfileMedia('@alice', {
      outputDir: dir,
      csrfToken: 'csrf',
      delayMs: 0,
      stalePageLimit: 3,
    });
    assert.equal(page, 3);
    assert.equal(result.scanComplete, true);
    assert.equal(result.stopReason, 'stale_tail');
    assert.equal(result.nextCursor, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchProfileMedia paginates, downloads photos, and resumes without duplicate downloads', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ft-profile-media-test-'));
  const originalFetch = globalThis.fetch;
  let imageFetches = 0;
  let mediaPages = 0;

  globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.includes('/UserByScreenName')) {
      return Response.json({ data: { user: { result: { rest_id: '42' } } } });
    }
    if (url.pathname.includes('/UserMedia')) {
      mediaPages += 1;
      const variables = JSON.parse(url.searchParams.get('variables') ?? '{}');
      return Response.json(variables.cursor
        ? mediaResponse('2', 'https://pbs.twimg.com/media/two.png')
        : mediaResponse('1', 'https://pbs.twimg.com/media/one.jpg', 'cursor-2'));
    }
    if (url.hostname === 'pbs.twimg.com') {
      imageFetches += 1;
      const png = url.pathname.endsWith('.png');
      return new Response(Uint8Array.from([1, 2, 3, 4]), {
        headers: { 'content-type': png ? 'image/png' : 'image/jpeg', 'content-length': '4' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  try {
    const first = await fetchProfileMedia('https://x.com/alice/media', {
      outputDir: dir,
      csrfToken: 'csrf',
      cookieHeader: 'ct0=csrf; auth_token=auth',
      delayMs: 0,
    });
    assert.equal(first.scanComplete, true);
    assert.equal(first.pagesScanned, 2);
    assert.equal(first.imagesDiscovered, 2);
    assert.equal(first.downloaded, 2);
    assert.equal(first.failed, 0);
    assert.equal(imageFetches, 2);

    const files = await readdir(dir);
    assert.equal(files.filter((file) => /\.(jpg|png)$/.test(file)).length, 2);
    const saved = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
    assert.equal(saved.entries.length, 2);

    const second = await fetchProfileMedia('@alice', {
      outputDir: dir,
      csrfToken: 'csrf',
      cookieHeader: 'ct0=csrf; auth_token=auth',
      delayMs: 0,
    });
    assert.equal(second.downloaded, 2);
    assert.equal(imageFetches, 2, 'already downloaded photos must not be fetched again');
    assert.equal(mediaPages, 4, 'a completed manifest is rescanned for newly published photos');
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});
