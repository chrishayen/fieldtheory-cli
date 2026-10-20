import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import type { Command } from 'commander';
import { startAssetBrowser } from './asset-browser-server.js';

type SafeAction = (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => Promise<void>;

export function registerAssetBrowserCommand(program: Command, safe: SafeAction): void {
  program.command('assets')
    .description('Browse downloaded media in a dark web gallery, locally or remotely')
    .option('--host <address>', 'Interface to listen on', '0.0.0.0')
    .option('--port <number>', 'HTTP port', '4318')
    .option('--root <directories...>', 'Additional media folders (including custom download outputs)')
    .action(safe(async (options: { host: string; port: string; root?: string[] }) => {
      const port = Number(options.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be between 1 and 65535.');
      const token = process.env.FT_ASSET_TOKEN || randomBytes(24).toString('base64url');
      console.log('Indexing downloaded media…');
      const { server, count } = await startAssetBrowser({ host: options.host, port, token, roots: options.root || [] });
      const wildcard = options.host === '0.0.0.0' || options.host === '::';
      const addresses = wildcard ? ['localhost', ...Object.values(networkInterfaces()).flat()
        .filter(address => address && address.family === 'IPv4' && !address.internal).map(address => address!.address)] : [options.host];
      console.log(`\nAsset browser · ${count.toLocaleString()} files\n`);
      for (const address of addresses) {
        console.log(`  http://${address.includes(':') ? `[${address}]` : address}:${port}/#key=${encodeURIComponent(token)}`);
      }
      console.log(`\nAccess key: ${token}`);
      console.log('Keep this process running. Press Ctrl+C to stop.\n');
      await new Promise<void>(resolve => {
        const stop = () => { server.closeAllConnections(); server.close(); };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        server.once('close', () => {
          process.removeListener('SIGINT', stop);
          process.removeListener('SIGTERM', stop);
          resolve();
        });
      });
    }));
}
