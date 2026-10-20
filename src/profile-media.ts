import path from 'node:path';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { loadChromeSessionConfig } from './config.js';
import { extractChromeXCookies } from './chrome-cookies.js';
import { extractFirefoxXCookies } from './firefox-cookies.js';
import { ensureDir, pathExists, readJson, writeJson } from './fs.js';
import { profileMediaDir, profileMediaManifestPath } from './paths.js';

const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
const X_PUBLIC_BEARER =
  'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

// Read-only operations from X's official responsive-web main bundle. Verified
// 2026-07-15. Like the bookmark operation ids, X may rotate these over time.
const USER_BY_SCREEN_NAME_QUERY_ID = '2qvSHpkWTMS9i0zJAwDNiA';
const USER_BY_SCREEN_NAME_OPERATION = 'UserByScreenName';
const USER_MEDIA_QUERY_ID = 'IS3w9vvPg1SJysLErvnFGg';
const USER_MEDIA_OPERATION = 'UserMedia';

const USER_LOOKUP_FEATURES = {
  hidden_profile_subscriptions_enabled: true,
  profile_label_improvements_pcf_label_in_post_enabled: true,
  responsive_web_profile_redirect_enabled: true,
  rweb_tipjar_consumption_enabled: true,
  verified_phone_label_enabled: false,
  subscriptions_verification_info_is_identity_verified_enabled: true,
  subscriptions_verification_info_verified_since_enabled: true,
  highlights_tweets_tab_ui_enabled: true,
  responsive_web_twitter_article_notes_tab_enabled: true,
  subscriptions_feature_can_gift_premium: true,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  responsive_web_graphql_timeline_navigation_enabled: true,
};

const USER_MEDIA_FEATURES = {
  rweb_video_screen_enabled: false,
  rweb_cashtags_enabled: true,
  profile_label_improvements_pcf_label_in_post_enabled: true,
  responsive_web_profile_redirect_enabled: true,
  rweb_tipjar_consumption_enabled: true,
  verified_phone_label_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  premium_content_api_read_enabled: true,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  responsive_web_grok_analyze_button_fetch_trends_enabled: false,
  responsive_web_grok_analyze_post_followups_enabled: false,
  rweb_cashtags_composer_attachment_enabled: false,
  responsive_web_jetfuel_frame: false,
  responsive_web_grok_share_attachment_enabled: false,
  responsive_web_grok_annotations_enabled: false,
  articles_preview_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  rweb_conversational_replies_downvote_enabled: false,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  content_disclosure_indicator_enabled: true,
  content_disclosure_ai_generated_indicator_enabled: true,
  responsive_web_grok_show_grok_translated_post: false,
  responsive_web_grok_analysis_button_from_backend: false,
  post_ctas_fetch_enabled: true,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  responsive_web_grok_image_annotation_enabled: false,
  responsive_web_grok_imagine_annotation_enabled: false,
  responsive_web_grok_community_note_auto_translation_is_enabled: false,
  responsive_web_enhance_cards_enabled: false,
};

const USER_FIELD_TOGGLES = {
  withPayments: false,
  withAuxiliaryUserLabels: false,
};

const MEDIA_FIELD_TOGGLES = {
  withPayments: false,
  withAuxiliaryUserLabels: false,
  withArticleRichContentState: false,
  withArticlePlainText: false,
  withArticleSummaryText: false,
  withArticleVoiceOver: false,
  withGrokAnalyze: false,
  withDisallowedReplyControls: false,
};

export interface ProfileMediaEntry {
  tweetId: string;
  tweetUrl: string;
  sourceUrl: string;
  localPath?: string;
  contentType?: string;
  bytes?: number;
  width?: number;
  height?: number;
  altText?: string;
  status: 'pending' | 'downloaded' | 'skipped_too_large' | 'failed';
  reason?: string;
  fetchedAt?: string;
}

export interface ProfileMediaManifest {
  schemaVersion: 1;
  profileUrl: string;
  handle: string;
  userId: string;
  generatedAt: string;
  scanComplete: boolean;
  stopReason?: 'end_of_timeline' | 'stale_tail' | 'max_pages' | 'interrupted';
  nextCursor?: string;
  pagesScanned: number;
  postsSeen: number;
  imagesDiscovered: number;
  downloaded: number;
  skippedTooLarge: number;
  failed: number;
  entries: ProfileMediaEntry[];
}

export interface ProfileMediaProgress {
  phase: 'resolving' | 'scanning' | 'downloading' | 'done';
  pagesScanned: number;
  postsSeen: number;
  imagesDiscovered: number;
  processed: number;
  downloaded: number;
  failed: number;
  currentSourceUrl?: string;
}

export interface ProfileMediaOptions {
  outputDir?: string;
  maxBytes?: number;
  maxPages?: number;
  pageSize?: number;
  delayMs?: number;
  /** Stop after this many pages contain no previously unseen post ids. Default: 5. */
  stalePageLimit?: number;
  retryFailed?: boolean;
  browser?: string;
  chromeUserDataDir?: string;
  chromeProfileDirectory?: string;
  firefoxProfileDir?: string;
  csrfToken?: string;
  cookieHeader?: string;
  signal?: AbortSignal;
  onProgress?: (progress: ProfileMediaProgress) => void;
}

interface ProfileMediaTarget {
  tweetId: string;
  tweetUrl: string;
  sourceUrl: string;
  width?: number;
  height?: number;
  altText?: string;
}

interface ProfileMediaPage {
  targets: ProfileMediaTarget[];
  postIds: string[];
  nextCursor?: string;
}

export function parseProfileMediaSource(source: string): { handle: string; profileUrl: string } {
  const trimmed = source.trim();
  const directHandle = trimmed.replace(/^@/, '');
  if (/^[A-Za-z0-9_]{1,15}$/.test(directHandle)) {
    return { handle: directHandle, profileUrl: `https://x.com/${directHandle}/media` };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Invalid X profile media source: ${source}`);
  }
  if (url.hostname !== 'x.com' && url.hostname !== 'www.x.com' && url.hostname !== 'twitter.com' && url.hostname !== 'www.twitter.com') {
    throw new Error(`Expected an x.com or twitter.com profile media URL, received: ${source}`);
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 2 || parts[1].toLowerCase() !== 'media' || !/^[A-Za-z0-9_]{1,15}$/.test(parts[0])) {
    throw new Error(`Expected a profile media URL like https://x.com/handle/media, received: ${source}`);
  }
  return { handle: parts[0], profileUrl: `https://x.com/${parts[0]}/media` };
}

function buildGraphqlUrl(
  queryId: string,
  operation: string,
  variables: Record<string, unknown>,
  features: Record<string, boolean>,
  fieldToggles: Record<string, boolean>,
): string {
  const params = new URLSearchParams({
    variables: JSON.stringify(variables),
    features: JSON.stringify(features),
    fieldToggles: JSON.stringify(fieldToggles),
  });
  return `https://x.com/i/api/graphql/${queryId}/${operation}?${params}`;
}

function buildHeaders(csrfToken: string, cookieHeader?: string): Record<string, string> {
  return {
    authorization: `Bearer ${X_PUBLIC_BEARER}`,
    'x-csrf-token': csrfToken,
    'x-twitter-auth-type': 'OAuth2Session',
    'x-twitter-active-user': 'yes',
    'content-type': 'application/json',
    'user-agent': CHROME_UA,
    cookie: cookieHeader ?? `ct0=${csrfToken}`,
  };
}

function loadSession(options: ProfileMediaOptions): { csrfToken: string; cookieHeader?: string } {
  if (options.csrfToken) return { csrfToken: options.csrfToken, cookieHeader: options.cookieHeader };
  const config = loadChromeSessionConfig({ browserId: options.browser });
  if (config.browser.cookieBackend === 'firefox') {
    const cookies = extractFirefoxXCookies(options.firefoxProfileDir);
    return { csrfToken: cookies.csrfToken, cookieHeader: cookies.cookieHeader };
  }
  const cookies = extractChromeXCookies(
    options.chromeUserDataDir ?? config.chromeUserDataDir,
    options.chromeProfileDirectory ?? config.chromeProfileDirectory,
    config.browser,
  );
  return { csrfToken: cookies.csrfToken, cookieHeader: cookies.cookieHeader };
}

async function fetchGraphqlJson(url: string, headers: Record<string, string>, label: string): Promise<any> {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `${label} API returned ${response.status}.\nResponse: ${text.slice(0, 300)}\n\n` +
      (response.status === 401 || response.status === 403
        ? 'Your X session may have expired. Open your browser, log into x.com, and retry.'
        : 'X may have rotated its GraphQL operation id, or the service may be temporarily unavailable.'),
    );
  }
  const json = await response.json();
  if (Array.isArray(json?.errors) && json.errors.length > 0 && !json?.data) {
    throw new Error(`${label} API error: ${json.errors.map((error: any) => error?.message ?? String(error)).join('; ')}`);
  }
  return json;
}

async function resolveUserId(handle: string, headers: Record<string, string>): Promise<string> {
  const url = buildGraphqlUrl(
    USER_BY_SCREEN_NAME_QUERY_ID,
    USER_BY_SCREEN_NAME_OPERATION,
    { screen_name: handle, withSafetyModeUserFields: true },
    USER_LOOKUP_FEATURES,
    USER_FIELD_TOGGLES,
  );
  const json = await fetchGraphqlJson(url, headers, USER_BY_SCREEN_NAME_OPERATION);
  const result = json?.data?.user?.result;
  const userId = result?.rest_id;
  if (!userId) {
    const reason = result?.reason ?? result?.message ?? 'profile not found';
    throw new Error(`Could not resolve @${handle}: ${reason}`);
  }
  return String(userId);
}

function originalPhotoUrl(sourceUrl: string): string {
  const url = new URL(sourceUrl);
  url.searchParams.set('name', 'orig');
  return url.toString();
}

function collectTweetResults(node: any, results: any[], seen: Set<any>): void {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (node.tweet_results?.result) {
    results.push(node.tweet_results.result);
    return;
  }
  if (Array.isArray(node)) {
    for (const value of node) collectTweetResults(value, results, seen);
    return;
  }
  for (const value of Object.values(node)) collectTweetResults(value, results, seen);
}

function findBottomCursor(node: any, seen = new Set<any>()): string | undefined {
  if (!node || typeof node !== 'object' || seen.has(node)) return undefined;
  seen.add(node);
  const entryId = typeof node.entryId === 'string' ? node.entryId : '';
  const cursorType = node.content?.cursorType ?? node.cursorType;
  if ((entryId.startsWith('cursor-bottom') || cursorType === 'Bottom') && typeof node.content?.value === 'string') {
    return node.content.value;
  }
  if ((entryId.startsWith('cursor-bottom') || cursorType === 'Bottom') && typeof node.value === 'string') {
    return node.value;
  }
  const values = Array.isArray(node) ? node : Object.values(node);
  for (const value of values) {
    const cursor = findBottomCursor(value, seen);
    if (cursor) return cursor;
  }
  return undefined;
}

export function parseUserMediaResponse(json: any, requestedHandle: string): ProfileMediaPage {
  const instructions =
    json?.data?.user?.result?.timeline_v2?.timeline?.instructions ??
    json?.data?.user?.result?.timeline?.timeline?.instructions ??
    [];
  const tweetResults: any[] = [];
  collectTweetResults(instructions, tweetResults, new Set());
  const targets: ProfileMediaTarget[] = [];
  const postIds: string[] = [];

  for (const result of tweetResults) {
    const tweet = result?.tweet ?? result;
    const legacy = tweet?.legacy;
    const tweetId = String(legacy?.id_str ?? tweet?.rest_id ?? '');
    if (!tweetId || !legacy) continue;
    postIds.push(tweetId);
    const author = tweet?.core?.user_results?.result;
    const authorHandle = author?.core?.screen_name ?? author?.legacy?.screen_name ?? requestedHandle;
    const media = legacy?.extended_entities?.media ?? legacy?.entities?.media ?? [];
    for (const item of media) {
      if (item?.type !== 'photo') continue;
      const sourceUrl = item.media_url_https ?? item.media_url;
      if (!sourceUrl) continue;
      targets.push({
        tweetId,
        tweetUrl: `https://x.com/${authorHandle}/status/${tweetId}`,
        sourceUrl: originalPhotoUrl(sourceUrl),
        width: item.original_info?.width,
        height: item.original_info?.height,
        altText: item.ext_alt_text,
      });
    }
  }

  return { targets, postIds, nextCursor: findBottomCursor(instructions) };
}

function buildUserMediaUrl(userId: string, cursor: string | undefined, count: number): string {
  const variables: Record<string, unknown> = {
    userId,
    count,
    includePromotedContent: false,
    withClientEventToken: false,
    withBirdwatchNotes: false,
    withVoice: true,
  };
  if (cursor) variables.cursor = cursor;
  return buildGraphqlUrl(USER_MEDIA_QUERY_ID, USER_MEDIA_OPERATION, variables, USER_MEDIA_FEATURES, MEDIA_FIELD_TOGGLES);
}

function extensionFromContentType(contentType: string | undefined, sourceUrl: string): string {
  if (contentType?.includes('jpeg')) return '.jpg';
  if (contentType?.includes('png')) return '.png';
  if (contentType?.includes('webp')) return '.webp';
  if (contentType?.includes('gif')) return '.gif';
  const ext = path.extname(new URL(sourceUrl).pathname).toLowerCase();
  return /^\.(jpe?g|png|webp|gif)$/.test(ext) ? ext.replace('.jpeg', '.jpg') : '.jpg';
}

function manifestCounts(entries: ProfileMediaEntry[]): Pick<ProfileMediaManifest, 'imagesDiscovered' | 'downloaded' | 'skippedTooLarge' | 'failed'> {
  return {
    imagesDiscovered: entries.length,
    downloaded: entries.filter((entry) => entry.status === 'downloaded').length,
    skippedTooLarge: entries.filter((entry) => entry.status === 'skipped_too_large').length,
    failed: entries.filter((entry) => entry.status === 'failed').length,
  };
}

function progressFromManifest(
  manifest: ProfileMediaManifest,
  phase: ProfileMediaProgress['phase'],
  currentSourceUrl?: string,
): ProfileMediaProgress {
  const processed = manifest.entries.filter((entry) => entry.status !== 'pending').length;
  return {
    phase,
    pagesScanned: manifest.pagesScanned,
    postsSeen: manifest.postsSeen,
    imagesDiscovered: manifest.imagesDiscovered,
    processed,
    downloaded: manifest.downloaded,
    failed: manifest.failed,
    currentSourceUrl,
  };
}

async function saveManifest(manifestPath: string, manifest: ProfileMediaManifest): Promise<void> {
  Object.assign(manifest, manifestCounts(manifest.entries), { generatedAt: new Date().toISOString() });
  await writeJson(manifestPath, manifest);
}

async function downloadPendingEntries(
  manifest: ProfileMediaManifest,
  manifestPath: string,
  outputDir: string,
  options: ProfileMediaOptions,
): Promise<void> {
  const maxBytes = options.maxBytes ?? 200 * 1024 * 1024;
  for (const entry of manifest.entries) {
    if (options.signal?.aborted) return;
    if (entry.status === 'downloaded' && entry.localPath && await pathExists(entry.localPath)) continue;
    if (entry.status === 'skipped_too_large' && typeof entry.bytes === 'number' && entry.bytes > maxBytes) continue;
    if (entry.status === 'failed' && !options.retryFailed) continue;
    entry.status = 'pending';
    options.onProgress?.(progressFromManifest(manifest, 'downloading', entry.sourceUrl));

    try {
      const response = await fetch(entry.sourceUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentType = response.headers.get('content-type') ?? undefined;
      if (!contentType?.startsWith('image/')) throw new Error(`unexpected content type ${contentType ?? 'unknown'}`);
      const declaredBytes = Number(response.headers.get('content-length'));
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        entry.status = 'skipped_too_large';
        entry.bytes = declaredBytes;
        entry.reason = `content-length ${declaredBytes} exceeds max ${maxBytes}`;
      } else {
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.byteLength > maxBytes) {
          entry.status = 'skipped_too_large';
          entry.bytes = buffer.byteLength;
          entry.reason = `downloaded size ${buffer.byteLength} exceeds max ${maxBytes}`;
        } else {
          const digest = createHash('sha256').update(entry.sourceUrl).digest('hex').slice(0, 12);
          const ext = extensionFromContentType(contentType, entry.sourceUrl);
          const localPath = path.join(outputDir, `${entry.tweetId}-${digest}${ext}`);
          await writeFile(localPath, buffer);
          entry.localPath = localPath;
          entry.contentType = contentType;
          entry.bytes = buffer.byteLength;
          entry.status = 'downloaded';
          entry.reason = undefined;
        }
      }
    } catch (error) {
      entry.status = 'failed';
      entry.reason = error instanceof Error ? error.message : String(error);
    }
    entry.fetchedAt = new Date().toISOString();
    await saveManifest(manifestPath, manifest);
    options.onProgress?.(progressFromManifest(manifest, 'downloading', entry.sourceUrl));
  }
}

export async function fetchProfileMedia(source: string, options: ProfileMediaOptions = {}): Promise<ProfileMediaManifest> {
  const { handle, profileUrl } = parseProfileMediaSource(source);
  const outputDir = options.outputDir ? path.resolve(options.outputDir) : profileMediaDir(handle);
  const manifestPath = options.outputDir ? path.join(outputDir, 'manifest.json') : profileMediaManifestPath(handle);
  const maxPages = Math.max(1, options.maxPages ?? 1000);
  const pageSize = Math.max(1, Math.min(options.pageSize ?? 40, 100));
  const delayMs = Math.max(0, options.delayMs ?? 600);
  const stalePageLimit = Math.max(1, options.stalePageLimit ?? 5);
  await ensureDir(outputDir);

  options.onProgress?.({ phase: 'resolving', pagesScanned: 0, postsSeen: 0, imagesDiscovered: 0, processed: 0, downloaded: 0, failed: 0 });
  const session = loadSession(options);
  const headers = buildHeaders(session.csrfToken, session.cookieHeader);
  const userId = await resolveUserId(handle, headers);
  const previous = await pathExists(manifestPath) ? await readJson<ProfileMediaManifest>(manifestPath) : undefined;
  const entriesByUrl = new Map<string, ProfileMediaEntry>((previous?.entries ?? []).map((entry) => [entry.sourceUrl, entry]));
  const postIds = new Set<string>();
  let cursor = previous && !previous.scanComplete ? previous.nextCursor : undefined;
  let pagesScanned = previous && !previous.scanComplete ? previous.pagesScanned : 0;
  let scanComplete = false;

  const manifest: ProfileMediaManifest = {
    schemaVersion: 1,
    profileUrl,
    handle,
    userId,
    generatedAt: new Date().toISOString(),
    scanComplete: false,
    nextCursor: cursor,
    pagesScanned,
    postsSeen: previous && !previous.scanComplete ? previous.postsSeen : 0,
    imagesDiscovered: entriesByUrl.size,
    downloaded: 0,
    skippedTooLarge: 0,
    failed: 0,
    entries: Array.from(entriesByUrl.values()),
  };
  Object.assign(manifest, manifestCounts(manifest.entries));

  // Finish assets discovered by an interrupted earlier scan before requesting
  // more timeline pages.
  await downloadPendingEntries(manifest, manifestPath, outputDir, options);

  const seenCursors = new Set<string>();
  let pagesThisRun = 0;
  let stalePages = 0;
  while (!options.signal?.aborted && pagesThisRun < maxPages) {
    if (cursor && seenCursors.has(cursor)) break;
    if (cursor) seenCursors.add(cursor);
    options.onProgress?.(progressFromManifest(manifest, 'scanning'));
    const json = await fetchGraphqlJson(buildUserMediaUrl(userId, cursor, pageSize), headers, USER_MEDIA_OPERATION);
    const page = parseUserMediaResponse(json, handle);
    pagesThisRun += 1;
    pagesScanned += 1;
    let newPostIds = 0;
    for (const postId of page.postIds) {
      if (!postIds.has(postId)) newPostIds += 1;
      postIds.add(postId);
    }
    let newTargets = 0;
    for (const target of page.targets) {
      if (!entriesByUrl.has(target.sourceUrl)) {
        entriesByUrl.set(target.sourceUrl, { ...target, status: 'pending' });
        newTargets += 1;
      }
    }
    stalePages = newPostIds === 0 && newTargets === 0 ? stalePages + 1 : 0;
    const staleTail = stalePages >= stalePageLimit;
    cursor = staleTail ? undefined : page.nextCursor;
    scanComplete = !cursor;
    manifest.pagesScanned = pagesScanned;
    manifest.postsSeen = (previous && !previous.scanComplete ? previous.postsSeen : 0) + postIds.size;
    manifest.scanComplete = scanComplete;
    manifest.stopReason = staleTail ? 'stale_tail' : scanComplete ? 'end_of_timeline' : undefined;
    manifest.nextCursor = cursor;
    manifest.entries = Array.from(entriesByUrl.values());
    await saveManifest(manifestPath, manifest);
    await downloadPendingEntries(manifest, manifestPath, outputDir, options);
    if (scanComplete) break;
    if (pagesThisRun < maxPages && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  manifest.scanComplete = scanComplete;
  manifest.nextCursor = cursor;
  if (!scanComplete) {
    manifest.stopReason = options.signal?.aborted ? 'interrupted' : 'max_pages';
  }
  await saveManifest(manifestPath, manifest);
  options.onProgress?.(progressFromManifest(manifest, 'done'));
  return manifest;
}
