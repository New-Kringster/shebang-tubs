// Controller-local shared storage. Each collection has an independent bearer
// capability. Object writes require a version match or explicit creation.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import { TUB_NAME } from './meta.ts';

const hash = (b: string | Buffer) => createHash('sha256').update(b).digest();
const etag = (b: Buffer) => '"' + hash(b).toString('hex') + '"';
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
export const MAX_OBJECT = 1024 * 1024;

export class SharedObjects {
  private root: string;
  private locks = new Set<string>();
  constructor(dir: string) { this.root = path.join(dir, 'shared-objects'); }

  private async locked<T>(name: string, fn: (dir: string) => Promise<T>) {
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid collection name');
    if (this.locks.has(name)) throw new TubError(409, 'collection busy, retry');
    this.locks.add(name);
    try { return await fn(path.join(this.root, name)); }
    finally { this.locks.delete(name); }
  }

  private async atomic(file: string, bytes: Buffer) {
    const tmp = file + '.tmp';
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, file);
  }

  key(name: string, revoke: boolean) {
    return this.locked(name, async dir => {
      const file = path.join(dir, '.credential');
      if (revoke) {
        await rm(file, { force: true });
        return { revoked: true };
      }
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const token = randomBytes(32).toString('base64url');
      await this.atomic(file, hash(token));
      return { token, path: '/v1/shared/' + name + '/' };
    });
  }

  async inventory() {
    const dirs = await readdir(this.root, { withFileTypes: true }).catch(e => { if (missing(e)) return []; throw e; });
    return Promise.all(dirs.filter(d => d.isDirectory() && TUB_NAME.test(d.name)).map(async d => ({
      name: d.name, keys: (await readdir(path.join(this.root, d.name))).filter(k => /^[a-zA-Z0-9_-]{1,100}$/.test(k)),
    })));
  }

  // Only the owner backup actions call this. Never copy access credentials.
  backup(name: string, key: string, data?: Buffer) {
    return this.locked(name, async dir => {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(key)) throw new TubError(400, 'invalid object key');
      const file = path.join(dir, key);
      if (data === undefined) return readFile(file);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const files = await readdir(dir);
      if (files.includes(key)) throw new TubError(409, 'object already exists');
      if (data.length > MAX_OBJECT || files.filter(k => !k.includes('.')).length >= 256) throw new TubError(409, 'collection limit exceeded');
      await this.atomic(file, data);
      return data;
    });
  }

  access(name: string, key: string, token: string, method: string, match?: string, create?: string, data?: Buffer) {
    return this.locked(name, async dir => {
      const saved = await readFile(path.join(dir, '.credential')).catch(() => undefined);
      if (!saved || saved.length !== 32 || !timingSafeEqual(saved, hash(token))) throw new TubError(401, 'invalid collection key');
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(key)) throw new TubError(400, 'invalid object key');
      const file = path.join(dir, key);
      const old = await readFile(file).catch(e => { if (!missing(e)) throw e; return undefined; });
      if (method === 'GET') {
        if (!old) throw new TubError(404, 'object not found');
        return { data: old, tag: etag(old) };
      }
      if (method !== 'PUT' && method !== 'DELETE') throw new TubError(405, 'use GET, PUT or DELETE');
      if (!match && !create) throw new TubError(428, 'use If-Match or If-None-Match: *');
      if (old ? create || match !== etag(old) : match || create !== '*' || method === 'DELETE')
        throw new TubError(412, 'object version changed');
      if (method === 'DELETE') {
        await rm(file);
        return {};
      }
      if (!data || data.length > MAX_OBJECT) throw new TubError(413, 'object exceeds 1 MiB');
      if (!old && (await readdir(dir)).filter(k => !k.includes('.')).length >= 256) throw new TubError(409, 'collection full');
      await this.atomic(file, data);
      return { tag: etag(data) };
    });
  }
}
