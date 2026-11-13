// The dashboard's files (tubd/web), served as they are: no build step. Read
// once at start; the set is small and fixed.
import { readdir, readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

interface Asset {
  body: Buffer;
  type: string;
}

export class WebAssets {
  private readonly files = new Map<string, Asset>();

  static async load(dir: string): Promise<WebAssets> {
    const web = new WebAssets();
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(entry.parentPath, entry.name);
      const type = TYPES[path.extname(entry.name)];
      if (!type) continue;
      const rel = '/' + path.relative(dir, full).split(path.sep).join('/');
      web.files.set(rel, { body: await readFile(full), type });
    }
    return web;
  }

  /** Serves the file for a GET path, or returns false. `/` is index.html. */
  serve(pathname: string, res: ServerResponse): boolean {
    const asset = this.files.get(pathname === '/' ? '/index.html' : pathname);
    if (!asset) return false;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': asset.type,
      'content-length': asset.body.length,
      // Fonts never change; everything else revalidates so updates show at once.
      'cache-control': asset.type === 'font/woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(asset.body);
    return true;
  }
}
