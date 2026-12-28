// The parts on this machine: fetched from what a signed list names, checked,
// and only then given to Docker or put in their folder. Installing adds. It
// never removes or renames what is here, because something may run on it.
//
//   .tubd/parts/installed.json     the list in use
//   .tubd/parts/<part>-<sha256>/   an unpacked archive of files; there means whole
//   .tubd/parts/image-<config>     the manifest of an image fetched, by its config digest
//   .tubd/parts/tmp-*              work in progress, removed at the next start
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { readImage, unpack } from './archive.ts';
import { download } from './download.mjs';
import { forArch, readList, Unusable, type Artifact, type Part, type PartEntry, type UpdateList } from './list.ts';

/** The parts a core without them inside runs on, and what each brings. */
export const NEEDED = { sites: ['image'], gateway: ['image', 'files'], head: ['image'] } as const;

export interface PartStoreDeps {
  docker: (args: string[]) => Promise<string>;
  fetch?: typeof fetch;
  arch?: string;
}

export class PartStore {
  private readonly dir: string;
  private readonly deps: PartStoreDeps;
  private readonly arch: string;
  /** Downloads under way, by their hash. */
  private readonly fetching = new Map<string, Promise<void>>();
  private begun?: Promise<void>;

  /** One per process and state folder: the first use removes what an earlier process left unfinished. */
  constructor(stateDir: string, deps: PartStoreDeps) {
    this.dir = path.join(stateDir, 'parts');
    this.deps = deps;
    const arch = deps.arch ?? process.arch;
    this.arch = arch === 'x64' ? 'amd64' : arch;
  }

  /** The list in use, whether or not it has expired since. */
  async installed(): Promise<UpdateList | undefined> {
    await this.begin();
    const file = path.join(this.dir, 'installed.json');
    try {
      return readList(JSON.parse(await readFile(file, 'utf8')));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`${file} is unreadable, so no parts count as installed: ${(err as Error).message}`);
      return undefined;
    }
  }

  /** Makes `list` the one in use. What this machine needs of it must be here already. */
  async adopt(list: UpdateList): Promise<void> {
    await this.begin();
    for (const [part, kinds] of Object.entries(NEEDED) as [keyof typeof NEEDED, readonly string[]][]) {
      const mine = forArch(list.parts[part].artifacts, this.arch);
      if (kinds.some((kind) => !mine.some((a) => a.kind === kind))) throw new Unusable(`the list has not all of ${part} for ${this.arch}`);
      for (const a of mine) if (!(await this.has(part, a))) throw new Error(`${part} ${list.parts[part].version} is not here yet`);
    }
    await this.save('installed.json', JSON.stringify(list, null, 2) + '\n');
  }

  /** Downloads what this machine takes of a part, unless it is here. */
  async fetchPart(part: Part, entry: PartEntry): Promise<void> {
    const mine = forArch(entry.artifacts, this.arch);
    if (entry.artifacts.length && !mine.length) throw new Unusable(`there is no ${part} for ${this.arch}`);
    if (!mine.length) return;
    await this.begin();
    for (const a of mine) {
      let job = this.fetching.get(a.sha256);
      if (!job) {
        job = this.fetchArtifact(part, a).finally(() => this.fetching.delete(a.sha256));
        this.fetching.set(a.sha256, job);
      }
      await job;
    }
  }

  /** Where a part's files are, once fetched. */
  folder(part: Part, entry: PartEntry): string {
    const files = forArch(entry.artifacts, this.arch).find((a) => a.kind === 'files');
    if (!files) throw new Error(`${part} has no files`);
    return this.unpacked(part, files);
  }

  /** The name of a part's image, or undefined while it isn't here. */
  async image(part: Part, entry: PartEntry): Promise<string | undefined> {
    const image = forArch(entry.artifacts, this.arch).find((a) => a.kind === 'image');
    return image && (await this.has(part, image)) ? image.tag : undefined;
  }

  private unpacked(part: Part, a: Artifact): string {
    return path.join(this.dir, `${part}-${a.sha256}`);
  }

  private async has(part: Part, a: Artifact): Promise<boolean> {
    if (a.kind === 'files') return existsSync(this.unpacked(part, a));
    return this.isImage(a, await this.imageId(a.tag!));
  }

  /** The id Docker has an image under, or undefined when it has none of that name. */
  private async imageId(ref: string): Promise<string | undefined> {
    try {
      return (await this.deps.docker(['image', 'inspect', '--format', '{{.Id}}', ref])).trim();
    } catch (err) {
      // Any other failure doesn't mean that it isn't there.
      if (!/no such image/i.test((err as Error).message)) throw err;
      return undefined;
    }
  }

  /** Whether Docker's id is that of this artifact: its config digest or, on the containerd store, the manifest noted before it was loaded. */
  private async isImage(a: Artifact, id: string | undefined): Promise<boolean> {
    return !!id && (id === a.id || id === (await readFile(path.join(this.dir, noteOf(a.id!)), 'utf8').catch(() => undefined)));
  }

  private async fetchArtifact(part: Part, a: Artifact): Promise<void> {
    if (await this.has(part, a)) return;
    if (a.kind === 'image' && (await this.imageId(a.tag!))) throw new Unusable(`${a.tag} is another image on this machine, which is left alone`);
    const { bavail, bsize } = await statfs(this.dir);
    if (bavail * bsize < 2 * a.bytes) throw new Error(`the disk has no room for ${part}: it takes ${Math.ceil((2 * a.bytes) / 1e6)} MB while it is installed`);
    const tmp = await mkdtemp(path.join(this.dir, 'tmp-'));
    try {
      const file = path.join(tmp, 'archive.tar.gz');
      await this.download(a, file).catch((err: Error) => {
        throw new (isGone(err) ? Unusable : Error)(`${part} was not downloaded: ${err.message}`);
      });
      if (a.kind === 'image') return await this.load(a, file);
      await unpack(file, path.join(tmp, 'files'));
      await rename(path.join(tmp, 'files'), this.unpacked(part, a));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  private async download(a: Artifact, file: string): Promise<void> {
    // At least 50 kB a second. One that stops altogether ends sooner, by fetch's own limit.
    const response = await download(a.url, 60_000 + Math.ceil(a.bytes / 50), this.deps.fetch);
    const says = response.headers.get('content-length');
    if (!response.body || (says !== null && Number(says) !== a.bytes)) {
      await response.body?.cancel();
      throw new Error(`it has ${says ?? 0} bytes, not ${a.bytes}`);
    }
    const hash = createHash('sha256');
    let size = 0;
    await pipeline(response.body, async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) {
        if ((size += chunk.length) > a.bytes) throw new Error(`it has more than ${a.bytes} bytes`);
        hash.update(chunk);
        yield chunk;
      }
    }, createWriteStream(file, { mode: 0o600, flags: 'wx' }));
    if (size !== a.bytes) throw new Error(`it has ${size} bytes, not ${a.bytes}`);
    if (hash.digest('hex') !== a.sha256) throw new Error('its sha256 is wrong');
  }

  private async load(a: Artifact, file: string): Promise<void> {
    const { config, manifest } = await readImage(file, a.tag!);
    if (config !== a.id) throw new Unusable(`the archive holds another image than ${a.tag}`);
    // Before Docker has it, so that a tubd that stops here knows the image again.
    await this.save(noteOf(config), manifest);
    await this.deps.docker(['load', '--input', file]);
    const id = (await this.imageId(config)) ?? (await this.imageId(manifest));
    if (!(await this.isImage(a, id))) throw new Error(`Docker did not load ${a.tag}`);
    await this.deps.docker(['tag', id!, a.tag!]);
    if (!(await this.isImage(a, await this.imageId(a.tag!)))) throw new Error(`Docker did not name ${a.tag}`);
  }

  /** Written whole, then renamed. */
  private async save(name: string, text: string): Promise<void> {
    const tmp = path.join(this.dir, `tmp-${name}`);
    try {
      const file = await open(tmp, 'w', 0o600);
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, path.join(this.dir, name));
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  private begin(): Promise<void> {
    return (this.begun ??= (async () => {
      await mkdir(this.dir, { recursive: true });
      for (const name of await readdir(this.dir)) if (name.startsWith('tmp-')) await rm(path.join(this.dir, name), { recursive: true, force: true });
    })().catch((err: Error) => {
      this.begun = undefined;
      throw err;
    }));
  }
}

/** Whether a failed download says that the file isn't there, not only that it can't be had now. */
export const isGone = (err: unknown) => [404, 410].includes((err as { status?: number }).status ?? 0);

const noteOf = (config: string) => `image-${config.slice('sha256:'.length)}`;
