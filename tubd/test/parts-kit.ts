// What the tests of the signed list and of installing from it share: lists, archives, a file server and stand-ins for Docker.
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { RELEASES } from '../src/parts/keys.ts';
import { NotHere, type Wanted, type WantedPart } from '../src/parts/wanted.ts';
import { readFileSync } from 'node:fs';

export const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const VERSION = '0.70.0';
export const DOWNLOAD = RELEASES + 'download/';

function pair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { pem: publicKey.export({ type: 'spki', format: 'pem' }) as string, key: privateKey };
}
const stable = pair(), nightly = pair();
export const KEYS = { stable: stable.pem, nightly: nightly.pem };
export const SECRETS = { stable: stable.key, nightly: nightly.key };

export function signed(list: unknown, key: KeyObject = SECRETS.stable): string {
  const body = typeof list === 'string' ? list : JSON.stringify(list);
  return JSON.stringify({ body, sig: sign(null, Buffer.from(body), key).toString('base64') });
}

/** A list as published, with nothing behind its addresses. */
export function aList(): any {
  const image = (part: string, repo: string) => (['amd64', 'arm64'] as const).map((arch) => ({
    kind: 'image', arch, url: `${DOWNLOAD}v${VERSION}/${part}-${arch}.tar.gz`, sha256: sha(part + arch), bytes: 1000,
    tag: `${repo}:${VERSION}`, id: 'sha256:' + sha('id' + part + arch),
  }));
  const files = (part: string) => ({ kind: 'files', url: `${DOWNLOAD}v${VERSION}/${part}.tar.gz`, sha256: sha(part), bytes: 1000 });
  const entry = (part: string, artifacts: unknown[] = []) => ({ version: VERSION, revision: 'a'.repeat(40), hash: sha('hash' + part), needs: {}, artifacts });
  return {
    target: 'tubs', format: 1, version: VERSION, channel: 'stable', revision: 'a'.repeat(40), expires: '2999-01-01T00:00:00.000Z',
    parts: {
      dashboard: { ...entry('dashboard', [files('dashboard')]), needs: { core: VERSION } },
      core: entry('core', image('core', 'shebang-tubs/tubd')),
      addresses: { ...entry('addresses'), images: { caddy: 'caddy:2.10-alpine', frpc: 'fatedier/frpc:v0.72.0' } },
      sites: entry('sites', image('sites', 'shebang-tubs/sites')),
      gateway: entry('gateway', [...image('gateway', 'shebang-tubs/gateway'), files('gateway-clients')]),
      head: entry('head', image('head', 'shebang-tubs/mesh-hub')),
      relay: entry('relay'),
    },
  };
}

export interface TarEntry { name: string; data?: string | Buffer; type?: string; mode?: number; link?: string; size?: number }
/** A .tar, entry by entry as given: what a tar program would refuse to write, too. */
export function tar(entries: TarEntry[], end = Buffer.alloc(1024)): Buffer {
  const out: Buffer[] = [];
  for (const { name, data = '', type = '0', mode = 0o644, link = '', size } of entries) {
    const body = Buffer.from(data), head = Buffer.alloc(512);
    const octal = (value: number, at: number, length: number) => head.write(value.toString(8).padStart(length - 1, '0') + '\0', at);
    head.write(name, 0, 100);
    octal(mode, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(size ?? body.length, 124, 12);
    octal(0, 136, 12);
    head.write(type, 156);
    head.write(link, 157, 100);
    head.write('ustar\0' + '00', 257);
    head.fill(' ', 148, 156);
    octal(head.reduce((a, b) => a + b, 0), 148, 7);
    out.push(head, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...out, end]);
}
export const tgz = (entries: TarEntry[]) => gzipSync(tar(entries));

/** An image as `docker save` of 28 writes it, and the two ids Docker may give it. */
export function anImage(tag: string | undefined, content = 'x', change: (files: Record<string, any>) => void = () => {}) {
  const layer = tar([{ name: 'app', data: content }]);
  const config = JSON.stringify({ architecture: 'amd64', os: 'linux', rootfs: { type: 'layers', diff_ids: ['sha256:' + sha(layer)] } });
  const oci = 'application/vnd.oci.image.', source = { mediaType: oci + 'layer.v1.tar', size: layer.length, digest: 'sha256:' + sha(layer) };
  const manifest = JSON.stringify({ schemaVersion: 2, mediaType: oci + 'manifest.v1+json', config: { mediaType: oci + 'config.v1+json', digest: 'sha256:' + sha(config), size: config.length }, layers: [source] });
  const blob = (data: string | Buffer) => 'blobs/sha256/' + sha(data);
  const files: Record<string, any> = {
    [blob(config)]: config, [blob(layer)]: layer, [blob(manifest)]: manifest,
    'index.json': { schemaVersion: 2, mediaType: oci + 'index.v1+json', manifests: [{ mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: 'sha256:' + sha(manifest), size: manifest.length,
      ...(tag ? { annotations: { 'io.containerd.image.name': 'docker.io/' + tag, 'org.opencontainers.image.ref.name': tag.split(':')[1] } } : {}) }] },
    'manifest.json': [{ Config: blob(config), RepoTags: tag ? [tag] : null, Layers: [blob(layer)], LayerSources: { [source.digest]: source } }],
    'oci-layout': '{"imageLayoutVersion": "1.0.0"}',
    ...(tag ? { repositories: { [tag.split(':')[0]!]: { [tag.split(':')[1]!]: sha(layer) } } } : {}),
  };
  change(files);
  const archive = tgz([{ name: 'blobs/', type: '5', mode: 0o755 }, { name: 'blobs/sha256/', type: '5', mode: 0o755 },
    ...Object.entries(files).map(([name, data]) => ({ name, data: typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data) }))]);
  return { archive, id: 'sha256:' + sha(config), manifest: 'sha256:' + sha(manifest) };
}

/**
 * Docker as far as images go. `containerd`: its image store there names an image by its manifest, not by its config.
 * It reads what it is given to load, as the daemon would.
 */
export function imageDocker(o: { containerd?: boolean } = {}) {
  const calls: string[][] = [];
  const images = new Set<string>(), tags = new Map<string, string>();
  let down = '';
  const docker = async (args: string[]): Promise<string> => {
    calls.push(args);
    if (down) throw new Error(down);
    if (args[0] === 'load') {
      const files = new Map<string, string>();
      const raw = gunzipSync(readFileSync(args.at(-1)!));
      for (let at = 0; raw[at]; ) {
        const size = parseInt(raw.toString('latin1', at + 124, at + 135), 8);
        files.set(raw.toString('latin1', at, at + 100).replace(/\0.*$/s, ''), raw.toString('utf8', at + 512, at + 512 + size));
        at += 512 + Math.ceil(size / 512) * 512;
      }
      const [{ Config, RepoTags }] = JSON.parse(files.get('manifest.json')!);
      const id = o.containerd ? JSON.parse(files.get('index.json')!).manifests[0].digest : 'sha256:' + sha(files.get(Config)!);
      images.add(id);
      for (const tag of RepoTags ?? []) tags.set(tag, id);
      return '';
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      const ref = args.at(-1)!, id = images.has(ref) ? ref : tags.get(ref);
      if (!id) throw new Error(`docker image exited 1: Error response from daemon: No such image: ${ref}`);
      return id + '\n';
    }
    if (args[0] === 'tag') {
      tags.set(args[2]!, args[1]!);
      return '';
    }
    throw new Error('unexpected docker ' + args.join(' '));
  };
  return { docker, calls, images, tags, loads: () => calls.filter((c) => c[0] === 'load').length, fail: (message: string) => void (down = message) };
}

/** Installed parts that are still on their way until `come()`, and again after `go()`: one was removed. */
export function partsOnTheirWay(clients = '/nowhere') {
  const missing = new Set<WantedPart>(['sites', 'gateway', 'head']);
  const images = { sites: 'shebang-tubs/sites:0.70.0', gateway: 'shebang-tubs/gateway:0.70.0', head: 'shebang-tubs/mesh-hub:0.70.0' };
  const wanted: Wanted = {
    image: async (part) => { if (!missing.has(part)) return images[part]; throw new NotHere(part, false); },
    clients: () => { if (!missing.has('gateway')) return clients; throw new NotHere('gateway', false); },
  };
  return { wanted, images, come: () => missing.clear(), go: (part: WantedPart) => void missing.add(part) };
}

type Answer = Buffer | string | ((req: http.IncomingMessage, res: http.ServerResponse) => void);
/** A file server, and a fetch that takes GitHub's addresses there, so that `download` sees the real ones. */
export async function releases(t: TestContext, files: Record<string, Answer> = {}) {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url!);
    const file = files[req.url!];
    if (typeof file === 'function') return file(req, res);
    if (file === undefined) return void res.writeHead(404).end('no');
    res.end(file);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = ((url: string | URL, init?: RequestInit) => fetch(at + '/' + new URL(url).host + new URL(url).pathname, init)) as typeof fetch;
  return { files, asked, fetch: get, path: (url: string) => '/' + new URL(url).host + new URL(url).pathname };
}
