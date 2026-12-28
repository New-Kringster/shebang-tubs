// Small helpers the catalogue's handlers share.
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { TubError } from '../errors.ts';
import type { HandlerDeps } from '../api.ts';
import type { CallCtx, Reply } from './registry.ts';

/** The most a tub upload can be. */
export const MAX_UPLOAD = 4 * 1024 ** 3;

/** Writes a raw body to a file, refusing more than `max` bytes. */
export async function saveRaw(body: AsyncIterable<Buffer>, file: string, max = MAX_UPLOAD): Promise<void> {
  let size = 0;
  async function* capped() {
    for await (const chunk of body) {
      size += chunk.length;
      if (size > max) throw new TubError(413, 'upload too large');
      yield chunk;
    }
  }
  await pipeline(Readable.from(capped()), createWriteStream(file, { mode: 0o600 }));
}

/** A raw body in memory, refusing more than `max` bytes. */
export async function readAll(body: AsyncIterable<Buffer>, max: number, what = 'body'): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > max) throw new TubError(413, `${what} too large`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** An answer about an app that still has something for its owner, with the link that opens it for them. */
export function setupLink<T extends { name?: string; setup?: object; steps?: unknown[] }>(r: T, c: CallCtx, d: HandlerDeps, name = r.name): T & { link?: string } {
  if (!r.setup && !r.steps?.length) return r;
  return { ...r, link: `${d.settings?.ownerOrigin ?? c.origin ?? ''}/#/ask/setup-${name}` };
}

/** A 501 for a part this tubd was started without. */
export function need<T>(dep: T | undefined, what: string): T {
  if (dep === undefined || dep === null) throw new TubError(501, what);
  return dep;
}

export const json = (body: unknown, status = 200, cookies?: string[]): Reply => ({ reply: 'json', body, status, ...(cookies ? { cookies } : {}) });
export const text = (t: string, type = 'text/plain; charset=utf-8'): Reply => ({ reply: 'text', text: t, type });

/** For images tubs or the library supply: never run as a page, even an SVG opened on its own. */
export const ICON_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'x-content-type-options': 'nosniff',
};

/** Files whose text is likely to hold secrets. */
export const SECRET_FILE = /(^|\/)(\.env(\..+)?|[^/]*\.env|[^/]*secret[^/]*|[^/]*\.pem|[^/]*\.key|id_[a-z0-9]+)$/i;

/** A Sign in with shebang / Shebang services flow cookie, tying it to the browser that started it; Lax so it survives the redirect back. */
export function flowCookie(name: string, path: string, value: string, maxAge: number, https: boolean): string {
  const parts = [`${name}=${value}`, `Path=${path}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (https) parts.push('Secure');
  return parts.join('; ');
}
