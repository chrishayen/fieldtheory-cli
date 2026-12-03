import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { assetRoots, scanAssets, type AssetCatalog } from './asset-browser-catalog.js';
import { streamAsset } from './asset-browser-media.js';
import { peopleApi } from './people-api.js';
import { peopleCatalogPath } from './bookmark-people-store.js';
import { curationPath } from './people-curation.js';

interface BrowserOptions { host: string; port: number; token: string; roots: string[] }
const cookieName = 'ft_asset_access';

function equalSecret(value: string, secret: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(value), digest(secret));
}

function authenticated(request: IncomingMessage, token: string): boolean {
  const cookie = request.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  return cookie !== undefined && equalSecret(cookie, encodeURIComponent(token));
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

export async function startAssetBrowser(options: BrowserOptions) {
  const roots = assetRoots(options.roots);
  const sourceRevision = async () => (await Promise.all([peopleCatalogPath(), curationPath()].map(async file => {
    try { return String((await stat(file, { bigint: true })).mtimeNs); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'; throw error; }
  }))).join(':');
  let revision = await sourceRevision();
  let catalog: AssetCatalog = await scanAssets(roots);
  let refresh: Promise<void> | undefined;
  async function refreshCatalog(force = false): Promise<void> {
    const current = await sourceRevision();
    if (force || current !== revision) {
      refresh ??= scanAssets(roots).then(next => { catalog = next; revision = current; }).finally(() => { refresh = undefined; });
      await refresh;
    }
  }
  const staticFiles = new Map(await Promise.all([
    ['/', 'asset-browser.html', 'text/html; charset=utf-8'],
    ['/app.js', 'asset-browser.js', 'text/javascript; charset=utf-8'],
    ['/asset-browser-filters.js', 'asset-browser-filters.js', 'text/javascript; charset=utf-8'],
    ['/asset-browser-review.js', 'asset-browser-review.js', 'text/javascript; charset=utf-8'],
    ['/styles.css', 'asset-browser.css', 'text/css; charset=utf-8'],
  ].map(async ([route, file, type]) => [route, { type, body: await readFile(new URL(`../web/${file}`, import.meta.url)) }] as const)));

  const server = createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    void (async () => {
      const url = new URL(request.url || '/', 'http://localhost');
      if (url.pathname === '/api/session' && request.method === 'POST') {
        const bearer = request.headers.authorization?.replace(/^Bearer /, '') || '';
        if (!equalSecret(bearer, options.token)) { json(response, 401, { error: 'That access key is incorrect.' }); return; }
        response.setHeader('Set-Cookie', `${cookieName}=${encodeURIComponent(options.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`);
        json(response, 200, { ok: true });
        return;
      }
      const staticFile = staticFiles.get(url.pathname);
      if (staticFile && (request.method === 'GET' || request.method === 'HEAD')) {
        response.writeHead(200, { 'Content-Type': staticFile.type });
        response.end(request.method === 'HEAD' ? undefined : staticFile.body);
        return;
      }
      if (!authenticated(request, options.token)) { json(response, 401, { error: 'Enter the access key printed by ft assets.' }); return; }
      if (await peopleApi(request, response, catalog, () => refreshCatalog(true))) return;
      if (url.pathname === '/api/refresh' && request.method === 'POST') {
        await refreshCatalog(true);
        json(response, 200, { assets: catalog.assets, warnings: catalog.warnings, scannedAt: catalog.scannedAt });
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return;
      }
      if (url.pathname === '/api/assets') {
        await refreshCatalog();
        json(response, 200, { assets: catalog.assets, warnings: catalog.warnings, scannedAt: catalog.scannedAt });
        return;
      }
      const match = /^\/media\/([a-f0-9]{24})$/.exec(url.pathname);
      const file = match && catalog.files.get(match[1]);
      const asset = file && catalog.assets.find(item => item.id === match![1]);
      if (file && asset) { await streamAsset(request, response, file, asset, url.searchParams.has('download')); return; }
      json(response, 404, { error: 'This asset is no longer available. Refresh the library.' });
    })().catch(error => {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(); return; }
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      json(response, missing ? 404 : 500, { error: missing ? 'This file has moved. Refresh the library.' : 'Could not read the media library.' });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => { server.removeListener('error', reject); resolve(); });
  });
  return { server, count: catalog.assets.length };
}
