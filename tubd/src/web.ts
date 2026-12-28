// The dashboard's files (tubd/web), served as they are: no build step. Read
// once at start; the set is small and fixed.
import { createHash } from 'node:crypto';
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
    "default-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com https://auth.shebang.pro/storage/v1/object/public/avatars/ https://auth.shebang.pro/oauth/avatar/ https://lh3.googleusercontent.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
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
    // Proxies can cache JS and CSS for hours despite no-cache. Version the
    // whole editor directory so relative module imports stay on the same build.
    const editor = web.files.get('/mesh/index.html');
    if (editor) {
      const paths = [...web.files.keys()].filter(p => /^\/mesh\/[^/]+\.(js|mjs|css)$/.test(p)).sort();
      const hash = createHash('sha256');
      for (const p of paths) hash.update(p).update(web.files.get(p)!.body);
      const prefix = '/mesh/' + hash.digest('hex').slice(0, 16) + '/';
      let html = editor.body.toString('utf8');
      for (const p of paths) {
        const versioned = prefix + path.basename(p);
        web.files.set(versioned, web.files.get(p)!);
        html = html.replaceAll('"' + p + '"', '"' + versioned + '"');
      }
      editor.body = Buffer.from(html);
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

  /** Shared by the HTTP server and Desktop's local renderer. */
  response(pathname: string) {
    const asset = this.files.get(pathname === '/' ? '/index.html' : pathname);
    if (!asset) return;
    // Only the local editor can be embedded by the dashboard on this origin.
    const editor = pathname === '/mesh/index.html';
    let policy = SECURITY_HEADERS['content-security-policy'];
    if (editor) policy = policy.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
    if (this.frameSrc.length) policy += `; frame-src 'self' ${this.frameSrc.join(' ')}`;
    const headers = {
      ...SECURITY_HEADERS,
      'content-security-policy': policy,
      'x-frame-options': editor ? 'SAMEORIGIN' : 'DENY',
      'content-type': asset.type,
      'content-length': asset.body.length,
      // Fonts never change; everything else revalidates so updates show at once.
      'cache-control': asset.type === 'font/woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    return { headers, body: asset.body };
  }

  serve(pathname: string, res: ServerResponse): boolean {
    const asset = this.response(pathname);
    if (!asset) return false;
    res.writeHead(200, asset.headers);
    res.end(asset.body);
    return true;
  }
}
