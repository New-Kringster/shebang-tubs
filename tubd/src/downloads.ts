// One-time download links for exports, so a browser can save a large zip
// with its own download manager instead of holding it in memory. The token
// is the permission: anyone with the link can fetch it once, within the TTL.
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';

export const DOWNLOAD_TTL_MS = 15 * 60 * 1000;

interface Pending {
  file: string;
  filename: string;
  timer: NodeJS.Timeout;
}

export class Downloads {
  private readonly pending = new Map<string, Pending>();
  private readonly ttl: number;

  constructor(ttlMs = DOWNLOAD_TTL_MS) {
    this.ttl = ttlMs;
  }

  /** Takes ownership of `file`: it is deleted once fetched or expired. */
  add(file: string, filename: string): string {
    const token = randomBytes(24).toString('base64url');
    const timer = setTimeout(() => void this.drop(token), this.ttl);
    timer.unref();
    this.pending.set(token, { file, filename, timer });
    return token;
  }

  /** Returns the file once; the caller deletes it after sending. */
  take(token: string): { file: string; filename: string } | undefined {
    const p = this.pending.get(token);
    if (!p) return undefined;
    clearTimeout(p.timer);
    this.pending.delete(token);
    return { file: p.file, filename: p.filename };
  }

  private async drop(token: string): Promise<void> {
    const p = this.pending.get(token);
    if (!p) return;
    this.pending.delete(token);
    await rm(p.file, { force: true });
  }
}
