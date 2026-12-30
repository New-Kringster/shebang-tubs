// Off-site copies of snapshots: each snapshot, once taken, is copied to an
// S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO, ...) under
// <prefix>/<tub>/<id>.zip, and the newest `keep` per tub stay there. With a
// passphrase, copies are encrypted before they leave (AES-256-GCM, the key
// from scrypt), since a snapshot holds the tub's .env. A copy can be pulled
// back as a snapshot and restored as usual.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { TubError } from 'tubd/module';

export interface OffsiteSettings {
  on: boolean;
  /** https://s3.eu-west-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com, http://minio:9000 ... */
  endpoint: string;
  region: string;
  bucket: string;
  /** Folder in the bucket, without slashes at the ends; default tubs. */
  prefix: string;
  accessKeyId: string;
  /** Secret: never in a read. */
  secretAccessKey: string;
  /** Encrypts each copy; secret. Empty: copies are plain zips. */
  passphrase: string;
  /** Copies kept per tub, newest first. */
  keep: number;
  /** How the last copy went. */
  last?: { at: string; ok: boolean; tub?: string; id?: string; error?: string };
}

export interface OffsiteCopy {
  tub: string;
  id: string;
  key: string;
  bytes: number;
  at: string;
  encrypted: boolean;
}

const MAGIC = Buffer.from('TUBSENC1');
const DEFAULTS = (): OffsiteSettings => ({ on: false, endpoint: '', region: 'auto', bucket: '', prefix: 'tubs', accessKeyId: '', secretAccessKey: '', passphrase: '', keep: 30 });

export class Offsite {
  private readonly file: string;
  private readonly tmpDir: string;
  private settings?: OffsiteSettings;
  /** Cuts off what is under way when it stops. */
  private readonly cut = new AbortController();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'offsite.json');
    this.tmpDir = path.join(stateDir, 'staging');
  }

  /** Reads the settings. */
  async start(): Promise<void> {
    await this.load();
  }
  /** Ends every request under way. */
  stop(): void {
    this.cut.abort(new Error('off-site copies are being turned off'));
  }
  get stopped(): boolean {
    return this.cut.signal.aborted;
  }
  /** Whether snapshots are copied, once the settings were read. */
  get active(): boolean {
    const s = this.settings;
    return !!s?.on && !!s.endpoint && !!s.bucket;
  }

  private async load(): Promise<OffsiteSettings> {
    if (this.settings) return this.settings;
    try {
      const text = await readFile(this.file, 'utf8');
      this.settings ??= { ...DEFAULTS(), ...(JSON.parse(text) as Partial<OffsiteSettings>) };
    } catch (err) {
      // Never taken for none: the next change would be written over the bucket and its keys.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new TubError(500, 'The off-site settings can’t be read (.tubd/offsite.json).');
      this.settings ??= DEFAULTS();
    }
    return this.settings;
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(`${this.file}.tmp`, JSON.stringify(this.settings, null, 2) + '\n', { mode: 0o600 });
    await rename(`${this.file}.tmp`, this.file);
  }

  /** The settings without their secrets, and whether each secret is set. */
  async get(): Promise<Omit<OffsiteSettings, 'secretAccessKey' | 'passphrase'> & { secretAccessKey: boolean; encrypted: boolean }> {
    const { secretAccessKey, passphrase, ...rest } = await this.load();
    return { ...rest, secretAccessKey: !!secretAccessKey, encrypted: !!passphrase };
  }

  /** Changes the settings; fields left out keep their value. */
  async set(want: Partial<Omit<OffsiteSettings, 'last'>>): Promise<Awaited<ReturnType<Offsite['get']>>> {
    const s = { ...(await this.load()) };
    for (const [k, v] of Object.entries(want)) if (v !== undefined) (s as Record<string, unknown>)[k] = typeof v === 'string' ? v.trim() : v;
    s.prefix = s.prefix.replace(/^\/+|\/+$/g, '');
    if (s.endpoint) {
      let u: URL;
      try {
        u = new URL(s.endpoint);
      } catch {
        throw new TubError(400, `${s.endpoint} is not a URL: give the storage's endpoint, such as https://s3.eu-west-1.amazonaws.com`);
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new TubError(400, 'the endpoint is an http(s) URL');
      s.endpoint = u.origin;
    }
    if (s.bucket && !/^[a-z0-9][a-z0-9.-]{1,62}$/.test(s.bucket)) throw new TubError(400, `${s.bucket} is not a bucket name`);
    if (!Number.isInteger(s.keep) || s.keep < 1 || s.keep > 1000) throw new TubError(400, 'keep is how many copies per tub stay, 1 to 1000');
    if (s.on && (!s.endpoint || !s.bucket || !s.accessKeyId || !s.secretAccessKey)) throw new TubError(400, 'to switch off-site copies on, give endpoint, bucket, accessKeyId and secretAccessKey');
    this.settings = s;
    await this.save();
    return this.get();
  }

  /** Writes, reads back and deletes a small object, to show the settings work. */
  async test(): Promise<{ ok: true; ms: number }> {
    const s = await this.load();
    if (!s.endpoint || !s.bucket) throw new TubError(400, 'set the endpoint and bucket first');
    const began = Date.now();
    const key = `${s.prefix ? `${s.prefix}/` : ''}.tubs-test-${randomBytes(4).toString('hex')}`;
    const body = Buffer.from(`tubs ${new Date().toISOString()}\n`);
    await this.s3('PUT', key, { body });
    const back = await this.s3('GET', key);
    if (!back.equals(body)) throw new TubError(502, 'the test object read back differently');
    await this.s3('DELETE', key);
    return { ok: true, ms: Date.now() - began };
  }

  /** Copies a snapshot's zip there (encrypted when there is a passphrase), then lets go of the oldest past `keep`. */
  async upload(tub: string, id: string, zip: string): Promise<OffsiteCopy> {
    const s = await this.load();
    const key = this.keyOf(tub, id);
    let file = zip;
    let tmp: string | undefined;
    try {
      if (s.passphrase) {
        await mkdir(this.tmpDir, { recursive: true });
        tmp = path.join(this.tmpDir, `offsite-${id}-${randomBytes(3).toString('hex')}.enc`);
        await encryptFile(zip, tmp, s.passphrase, this.cut.signal);
        file = tmp;
      }
      const bytes = (await stat(file)).size;
      await this.s3('PUT', key, { file, length: bytes, meta: { 'x-amz-meta-tubs-encrypted': s.passphrase ? '1' : '0' } });
      s.last = { at: new Date().toISOString(), ok: true, tub, id };
      await this.save();
      await this.prune(tub).catch(() => undefined);
      return { tub, id, key, bytes, at: s.last.at, encrypted: !!s.passphrase };
    } catch (err) {
      // Cut off by a stop: it goes out at the next start, so it has not failed.
      if (this.stopped) throw err;
      s.last = { at: new Date().toISOString(), ok: false, tub, id, error: (err as Error).message };
      await this.save();
      throw err;
    } finally {
      if (tmp) await rm(tmp, { force: true });
    }
  }

  /** The copies there for one tub (or every tub), newest first. */
  async list(tub?: string): Promise<OffsiteCopy[]> {
    const s = await this.load();
    const base = s.prefix ? `${s.prefix}/` : '';
    const out: OffsiteCopy[] = [];
    let token: string | undefined;
    do {
      const q: Record<string, string> = { 'list-type': '2', prefix: tub ? `${base}${tub}/` : base, ...(token ? { 'continuation-token': token } : {}) };
      const xml = (await this.s3('GET', '', { query: q })).toString('utf8');
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = tag(m[1]!, 'Key');
        const rel = key.slice(base.length).split('/');
        if (rel.length !== 2 || !rel[1]!.endsWith('.zip')) continue;
        out.push({ tub: rel[0]!, id: rel[1]!.slice(0, -4), key, bytes: Number(tag(m[1]!, 'Size')), at: tag(m[1]!, 'LastModified'), encrypted: !!s.passphrase });
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? tag(xml, 'NextContinuationToken') : undefined;
    } while (token);
    return out.sort((a, b) => (a.id < b.id ? 1 : -1));
  }

  /** Fetches a copy into `dest` as a plain zip (decrypting it). */
  async download(tub: string, id: string, dest: string): Promise<void> {
    const s = await this.load();
    const raw = `${dest}.raw`;
    try {
      await this.s3('GET', this.keyOf(tub, id), { toFile: raw });
      const fh = await open(raw, 'r');
      const head = Buffer.alloc(MAGIC.length);
      await fh.read(head, 0, MAGIC.length, 0);
      await fh.close();
      if (head.equals(MAGIC)) {
        if (!s.passphrase) throw new TubError(409, 'this copy is encrypted: set the passphrase it was made with first');
        await decryptFile(raw, dest, s.passphrase);
      } else {
        await rename(raw, dest);
      }
    } finally {
      await rm(raw, { force: true });
    }
  }

  async remove(tub: string, id: string): Promise<void> {
    await this.s3('DELETE', this.keyOf(tub, id));
  }

  private async prune(tub: string): Promise<string[]> {
    const { keep } = await this.load();
    const gone = (await this.list(tub)).slice(keep);
    for (const c of gone) await this.s3('DELETE', c.key);
    return gone.map((c) => c.id);
  }

  private keyOf(tub: string, id: string): string {
    if (!/^[0-9A-Za-z-]{1,64}$/.test(id)) throw new TubError(400, 'bad snapshot id');
    const p = this.settings?.prefix;
    return `${p ? `${p}/` : ''}${tub}/${id}.zip`;
  }

  /** One signed S3 request (path-style, Signature V4). */
  private async s3(method: 'GET' | 'PUT' | 'DELETE', key: string, o: { body?: Buffer; file?: string; length?: number; toFile?: string; query?: Record<string, string>; meta?: Record<string, string> } = {}): Promise<Buffer> {
    const s = await this.load();
    const url = new URL(`${s.endpoint}/${encodePath(s.bucket)}${key ? `/${encodePath(key)}` : ''}`);
    const query = Object.entries(o.query ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
    url.search = query.map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).join('&');
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const day = amzDate.slice(0, 8);
    const payload = o.body ? sha256(o.body) : o.file ? 'UNSIGNED-PAYLOAD' : sha256(Buffer.alloc(0));
    const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payload, 'x-amz-date': amzDate, ...(o.meta ?? {}) };
    const length = o.body ? o.body.length : o.file ? (o.length ?? (await stat(o.file)).size) : 0;
    if (method === 'PUT') headers['content-length'] = String(length);
    const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
    const canonical = [method, url.pathname, url.search.slice(1), names.map((h) => `${h}:${headers[h]!.trim()}\n`).join(''), names.join(';'), payload].join('\n');
    const scope = `${day}/${s.region || 'auto'}/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(Buffer.from(canonical))].join('\n');
    let k = hmac(`AWS4${s.secretAccessKey}`, day);
    for (const part of [s.region || 'auto', 's3', 'aws4_request']) k = hmac(k, part);
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${s.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${createHmac('sha256', k).update(toSign).digest('hex')}`;

    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, { method, headers, timeout: 60_000, signal: this.cut.signal });
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      req.on('response', resolve);
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('the storage did not answer within a minute')));
      if (o.file) pipeline(createReadStream(o.file), req).catch(reject);
      else req.end(o.body);
    });
    const status = res.statusCode ?? 0;
    if (o.toFile && status >= 200 && status < 300) {
      await pipeline(res, createWriteStream(o.toFile, { mode: 0o600 }));
      return Buffer.alloc(0);
    }
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    if (status < 200 || status >= 300) {
      const text = body.toString('utf8');
      const why = tag(text, 'Message') || tag(text, 'Code') || text.slice(0, 200);
      throw new TubError(status === 404 ? 404 : 502, `the storage answered ${status}${why ? `: ${why}` : ''}`);
    }
    return body;
  }
}

function tag(xml: string, name: string): string {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? m[1]!.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'") : '';
}
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const hmac = (k: string | Buffer, v: string) => createHmac('sha256', k).update(v).digest();
const rfc3986 = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = (p: string) => p.split('/').map(rfc3986).join('/');

/** MAGIC, a 16-byte salt, a 12-byte IV, the ciphertext, then GCM's 16-byte tag. */
export async function encryptFile(src: string, dest: string, passphrase: string, signal?: AbortSignal): Promise<void> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), iv);
  const out = createWriteStream(dest, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(src), cipher, out, { end: false, signal });
  await new Promise<void>((resolve, reject) => out.end(cipher.getAuthTag(), (err?: Error | null) => (err ? reject(err) : resolve())));
}

export async function decryptFile(src: string, dest: string, passphrase: string): Promise<void> {
  const size = (await stat(src)).size;
  const fh = await open(src, 'r');
  const head = Buffer.alloc(MAGIC.length + 28);
  const tagBuf = Buffer.alloc(16);
  await fh.read(head, 0, head.length, 0);
  await fh.read(tagBuf, 0, 16, size - 16);
  await fh.close();
  const salt = head.subarray(MAGIC.length, MAGIC.length + 16);
  const iv = head.subarray(MAGIC.length + 16);
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), iv);
  decipher.setAuthTag(tagBuf);
  const tmp = `${dest}.tmp`;
  try {
    await pipeline(createReadStream(src, { start: head.length, end: size - 17 }), decipher, createWriteStream(tmp, { mode: 0o600 }));
  } catch (err) {
    await rm(tmp, { force: true });
    throw new TubError(409, `the copy could not be decrypted: the passphrase is wrong, or the copy is damaged (${(err as Error).message})`);
  }
  await rename(tmp, dest);
}

