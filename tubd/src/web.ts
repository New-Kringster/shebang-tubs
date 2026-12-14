// The dashboard's files (tubd/web), served as they are: no build step. Read
// once at start; the set is small and fixed.
import { readdir, readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com https://auth.shebang.pro/storage/v1/object/public/avatars/ https://lh3.googleusercontent.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

interface Asset {
  body: Buffer;
  type: string;
}

/**
 * A beta build serves the beta marks under the usual names (blue Tubbie, the
 * cap with blue ribbons, the beta app icon) and tags the page, so the
 * wordmark shows its Beta tag.
 */
const BETA_FILES: Record<string, string> = {
  '/favicon.svg': '/favicon-beta.svg',
  '/app-icon.png': '/app-icon-beta.png',
  '/brands/sailor-hat.svg': '/brands/sailor-hat-beta.svg',
  '/brands/instance-hat.svg': '/brands/instance-hat-beta.svg',
};

/** Whether a version is a prerelease (0.25.0-beta.1): those get the beta marks. */
export const isBeta = (version: string): boolean => /^\d+\.\d+\.\d+-/.test(version);

export class WebAssets {
  private readonly files = new Map<string, Asset>();
  /** Origins the dashboard may frame besides its own: sherlock's embedded sign-in. */
  private frameSrc: string[] = [];

  static async load(dir: string, opts: { beta?: boolean; frameSrc?: string[] } = {}): Promise<WebAssets> {
    const web = new WebAssets();
    web.frameSrc = (opts.frameSrc ?? []).map((o) => new URL(o).origin);
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(entry.parentPath, entry.name);
      const type = TYPES[path.extname(entry.name)];
      if (!type) continue;
      const rel = '/' + path.relative(dir, full).split(path.sep).join('/');
      web.files.set(rel, { body: await readFile(full), type });
    }
    if (opts.beta) {
      for (const [name, beta] of Object.entries(BETA_FILES)) {
        const asset = web.files.get(beta);
        if (asset) web.files.set(name, asset);
      }
      const index = web.files.get('/index.html');
      if (index) web.files.set('/index.html', { ...index, body: Buffer.from(index.body.toString('utf8').replace('<html lang="en">', '<html lang="en" data-channel="beta">')) });
    }
    return web;
  }

  /** Serves the file for a GET path, or returns false. `/` is index.html. */
  serve(pathname: string, res: ServerResponse): boolean {
    const asset = this.files.get(pathname === '/' ? '/index.html' : pathname);
    if (!asset) return false;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      ...(this.frameSrc.length ? { 'content-security-policy': `${SECURITY_HEADERS['content-security-policy']}; frame-src 'self' ${this.frameSrc.join(' ')}` } : {}),
      'content-type': asset.type,
      'content-length': asset.body.length,
      // Fonts never change; everything else revalidates so updates show at once.
      'cache-control': asset.type === 'font/woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(asset.body);
    return true;
  }
}
