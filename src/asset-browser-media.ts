import { open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import type { MediaAsset } from './asset-browser-catalog.js';

/** Stream originals with byte ranges so remote video playback can seek. */
export async function streamAsset(
  request: IncomingMessage, response: ServerResponse, file: string, asset: MediaAsset, download: boolean,
): Promise<void> {
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) { response.writeHead(404).end(); return; }
    const size = info.size;
    let start = 0;
    let end = size - 1;
    let partial = false;
    if (request.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
      if (match && (match[1] || match[2])) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        partial = true;
      }
      if (!partial || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
        response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        return;
      }
    }
    response.setHeader('Content-Type', asset.mime);
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Content-Length', partial ? end - start + 1 : size);
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('Last-Modified', info.mtime.toUTCString());
    if (download) {
      const filename = encodeURIComponent(asset.name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
      response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    }
    if (partial) response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    response.writeHead(partial ? 206 : 200);
    if (request.method === 'HEAD' || !size) { response.end(); return; }
    await pipeline(handle.createReadStream({ start, end, autoClose: false }), response);
  } finally {
    await handle.close();
  }
}
