// Reads the archives parts come in (.tar.gz). Only plain files and folders
// count: everything else tar can say (links, devices, long names, other sizes)
// is refused, because Docker or a later entry could take it differently.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

/** What a files archive may unpack to: the mesh clients for every system are 62 MB. */
const FILES_LIMIT = 256 << 20;
const IMAGE_LIMIT = 8 * 2 ** 30;
/** The JSON files of an image are far smaller than this, and its layers mostly larger. */
const SMALL = 1 << 20;
const SMALL_TOTAL = 64 << 20;

interface Entry { name: string; folder: boolean; mode: number; size: number; body: AsyncIterable<Buffer> }

const refuse = (why: string): never => {
  throw new Error(`the archive is refused: ${why}`);
};

/** Reads `file` entry by entry, refusing it once more than `limit` bytes came out of it. */
async function eachEntry(file: string, limit: number, take: (entry: Entry) => Promise<void>): Promise<void> {
  await pipeline(createReadStream(file), createGunzip(), async (source: AsyncIterable<Buffer>) => {
    const chunks = source[Symbol.asyncIterator]();
    let rest: Buffer = Buffer.alloc(0), total = 0;
    /** The next bytes, at most `most` of them, or none at the end. */
    const some = async (most: number): Promise<Buffer | undefined> => {
      while (!rest.length) {
        const next = await chunks.next();
        if (next.done) return undefined;
        rest = next.value;
        if ((total += rest.length) > limit) refuse('it unpacks to too much');
      }
      const out = rest.subarray(0, most);
      rest = rest.subarray(out.length);
      return out;
    };
    async function* body(left: number) {
      while (left > 0) {
        const chunk = await some(left) ?? refuse('it ends early');
        left -= chunk.length;
        yield chunk;
      }
    }
    const names = new Set<string>();
    for (;;) {
      const header = await all(body(512));
      if (header.every((b) => b === 0)) {
        for (let more; (more = await some(SMALL)); ) if (more.some((b) => b !== 0)) refuse('something follows its end');
        return;
      }
      const { type, size, mode, ...h } = parseHeader(header);
      const data = body(size);
      if (type === 'x' || type === 'g') {
        if (size > SMALL) refuse('a header is too long');
        checkPax((await all(data)).toString());
      } else {
        if (type !== '0' && type !== '\0' && type !== '5') refuse(`${h.name} is not a plain file or folder`);
        const folder = type === '5', name = cleanName(h.name, folder);
        if (folder && size) refuse(`${name} is a folder with contents`);
        if (mode & 0o6000) refuse(`${name} would run as another user`);
        if (!folder && names.has(name)) refuse(`${name} is in it twice`);
        names.add(name);
        await take({ name, folder, mode, size, body: data });
        // What `take` left unread.
        for await (const _ of data);
      }
      await all(body((512 - (size % 512)) % 512));
    }
  });
}

async function all(chunks: AsyncIterable<Buffer>): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const c of chunks) out.push(c);
  return Buffer.concat(out);
}

function parseHeader(b: Buffer): { name: string; type: string; mode: number; size: number } {
  const field = (from: number, to: number) => b.toString('utf8', from, to).replace(/\0.*$/s, '');
  const octal = (from: number, to: number) => {
    const digits = b.toString('latin1', from, to).replace(/[\0 ]+$/, '').trimStart();
    return /^[0-7]+$/.test(digits) ? parseInt(digits, 8) : refuse('a header is damaged');
  };
  const sum = b.reduce((a, x, i) => a + (i >= 148 && i < 156 ? 32 : x), 0);
  if (octal(148, 156) !== sum) refuse('a header is damaged');
  const prefix = b.toString('latin1', 257, 263) === 'ustar\0' ? field(345, 500) : '';
  return { name: (prefix && prefix + '/') + field(0, 100), type: String.fromCharCode(b[156]!), mode: octal(100, 108), size: octal(124, 136) };
}

/** Extended headers may only say what isn't used here: times and owners. */
function checkPax(text: string): void {
  for (let at = 0; at < text.length; ) {
    const [record, length, key] = /^(\d+) ([^=\n]+)=/.exec(text.slice(at, at + 300)) ?? refuse('a header is damaged');
    if (!/^([acm]time|[ug]id|[ug]name|comment)$/.test(key!)) refuse(`a header sets ${key}`);
    if (Number(length) < record!.length || Buffer.byteLength(text) !== text.length) refuse('a header is damaged');
    at += Number(length);
  }
}

function cleanName(name: string, folder: boolean): string {
  if (!name || /[\\\u0000-\u001f\ufffd]/.test(name) || path.posix.isAbsolute(name) || name.split('/').includes('..')) refuse(`${JSON.stringify(name)} is no name for a file in it`);
  if (!folder && name.endsWith('/')) refuse(`${name} is not a plain file`);
  const clean = path.posix.normalize(name).replace(/\/$/, '');
  if (!folder && clean === '.') refuse(`${name} is not a plain file`);
  return clean;
}

/** Unpacks an archive of files into `to`, which must be new. What is in it when this throws is of no use. */
export async function unpack(file: string, to: string): Promise<void> {
  await mkdir(to, { mode: 0o755 });
  await eachEntry(file, FILES_LIMIT, async (e) => {
    const at = path.join(to, e.name);
    await mkdir(e.folder ? at : path.dirname(at), { recursive: true, mode: 0o755 });
    if (e.folder) return;
    const out = await open(at, 'wx', e.mode & 0o100 ? 0o755 : 0o644);
    try {
      for await (const chunk of e.body) await out.writeFile(chunk);
      // On the disk before the folder gets its name: having the name means it is whole.
      await out.sync();
    } finally {
      await out.close();
    }
  });
}

const sha256 = (data: Buffer) => 'sha256:' + createHash('sha256').update(data).digest('hex');

/**
 * The image in an archive `docker save` wrote: its config digest, and its
 * manifest's, by which Docker's containerd store names it. Refused unless it
 * holds one image, under `tag` or no name, for each of the two ways Docker
 * reads it (manifest.json, and index.json on the containerd store).
 */
export async function readImage(file: string, tag: string): Promise<{ config: string; manifest: string }> {
  const small = new Map<string, Buffer>();
  let kept = 0;
  await eachEntry(file, IMAGE_LIMIT, async (e) => {
    if (e.folder || e.size > SMALL || (kept += e.size) > SMALL_TOTAL) return;
    small.set(e.name, await all(e.body));
  });
  const get = (name: unknown): Buffer => (typeof name === 'string' ? small.get(name) : undefined) ?? refuse(`it has no ${name}`);
  const json = (data: Buffer) => JSON.parse(data.toString()) ?? refuse('its JSON is empty');

  const [image, ...more] = [json(get('manifest.json'))].flat();
  if (!image || more.length) refuse('it doesn\'t hold one image');
  const names = image.RepoTags ?? [];
  if (!Array.isArray(names) || names.some((n) => n !== tag)) refuse('it names another image');
  const config = sha256(get(image.Config));

  const { manifests } = json(get('index.json'));
  if (!Array.isArray(manifests) || manifests.length !== 1) refuse('it doesn\'t hold one image');
  const { digest, annotations = {} } = manifests[0];
  const name = annotations['io.containerd.image.name'] || annotations['org.opencontainers.image.ref.name'];
  if (name && name !== `docker.io/${tag}`) refuse('it names another image');
  const manifest = get(`blobs/${String(digest).replace(':', '/')}`);
  if (sha256(manifest) !== digest || json(manifest).config?.digest !== config) refuse('it holds two different images');
  return { config, manifest: digest };
}
