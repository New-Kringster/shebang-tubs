// Fetching parts (src/parts/install.ts) from a file server, with a stand-in for Docker: what isn't exactly
// what the list says never reaches Docker or the folder it is used from.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { PartStore } from '../src/parts/install.ts';
import type { PartEntry } from '../src/parts/list.ts';
import { aList, anImage, DOWNLOAD, imageDocker, releases, sha, tar, tgz, type TarEntry } from './parts-kit.ts';

const TAG = 'shebang-tubs/sites:0.70.0';
const URL_ = `${DOWNLOAD}v0.70.0/sites-amd64.tar.gz`;
const FILES = `${DOWNLOAD}v0.70.0/gateway-clients.tar.gz`;

async function setup(t: TestContext, o: { containerd?: boolean } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-parts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const docker = imageDocker(o), server = await releases(t);
  const make = () => new PartStore(dir, { docker: docker.docker, fetch: server.fetch, arch: 'amd64' });
  /** Everything in the parts folder. */
  const left = async () => (await readdir(path.join(dir, 'parts'), { recursive: true }).catch(() => [])).sort();
  const entry = (archive: Buffer, over: object = {}): PartEntry => ({
    version: '0.70.0', revision: 'a'.repeat(40), hash: sha('hash'), needs: {},
    artifacts: [{ kind: 'image', arch: 'amd64', url: URL_, sha256: sha(archive), bytes: archive.length, tag: TAG, id: anImage(TAG).id, ...over },
      { kind: 'image', arch: 'arm64', url: URL_.replace('amd64', 'arm64'), sha256: sha('arm'), bytes: 9, tag: TAG, id: 'sha256:' + sha('arm') }],
  });
  /** The gateway's clients, without its image: only the archive is looked at. */
  const files = (archive: Buffer): PartEntry => ({ ...entry(archive), artifacts: [{ kind: 'files', url: FILES, sha256: sha(archive), bytes: archive.length }] });
  return { dir, docker, server, store: make(), make, left, entry, files };
}

test('a good image is loaded, checked and named, on either of Docker\'s stores', async (t) => {
  for (const containerd of [false, true]) for (const named of [TAG, undefined]) {
    const { docker, server, store, make, left, entry } = await setup(t, { containerd });
    const image = anImage(named);
    server.files[server.path(URL_)] = image.archive;
    assert.equal(await store.image('sites', entry(image.archive)), undefined);
    await store.fetchPart('sites', entry(image.archive));
    assert.equal(docker.tags.get(TAG), containerd ? image.manifest : image.id);
    assert.equal(docker.loads(), 1);
    assert.deepEqual((await left()).filter((f) => f.startsWith('tmp-')), []);
    assert.equal(await store.image('sites', entry(image.archive)), TAG);
    // Another process, later.
    await make().fetchPart('sites', entry(image.archive));
    assert.equal(server.asked.length, 1);
  }
});

test('two callers at once download once', async (t) => {
  const { docker, server, store, entry } = await setup(t);
  const { archive } = anImage(TAG);
  server.files[server.path(URL_)] = archive;
  await Promise.all([store.fetchPart('sites', entry(archive)), store.fetchPart('sites', entry(archive))]);
  assert.deepEqual([server.asked.length, docker.loads()], [1, 1]);
});

test('a download that isn\'t what the list says is refused before Docker sees it, and removed', async (t) => {
  const { archive } = anImage(TAG);
  const half = archive.subarray(0, archive.length >> 1);
  const cases: [string, RegExp, (s: Awaited<ReturnType<typeof setup>>) => PartEntry][] = [
    ['cut short', /bytes/, ({ server, entry }) => { server.files[server.path(URL_)] = (_q, r) => void r.writeHead(200).end(half); return entry(archive); }],
    ['stopped halfway', /./, ({ server, entry }) => { server.files[server.path(URL_)] = (_q, r) => { r.writeHead(200, { 'content-length': archive.length }); r.write(half, () => r.destroy()); }; return entry(archive); }],
    ['a Content-Length that is wrong', /bytes/, ({ server, entry }) => { server.files[server.path(URL_)] = (_q, r) => { r.writeHead(200, { 'content-length': archive.length + 5 }); r.write(archive); }; return entry(archive); }],
    ['a wrong hash', /sha256/, ({ server, entry }) => { server.files[server.path(URL_)] = archive; return entry(archive, { sha256: sha('other') }); }],
    ['more bytes than it says', /bytes/, ({ server, entry }) => { server.files[server.path(URL_)] = (_q, r) => void r.writeHead(200).end(Buffer.concat([archive, Buffer.alloc(1 << 20)])); return entry(archive); }],
    ['nothing there', /download/, ({ entry }) => entry(archive)],
    ['a redirect elsewhere', /download/, ({ server, entry }) => {
      server.files['/example.com/x'] = archive;
      server.files[server.path(URL_)] = (_q, r) => void r.writeHead(302, { location: 'https://example.com/x' }).end();
      return entry(archive);
    }],
  ];
  for (const [what, message, prepare] of cases) {
    const s = await setup(t);
    await assert.rejects(s.store.fetchPart('sites', prepare(s)), message, what);
    assert.equal(s.docker.loads(), 0, what);
    assert.deepEqual(await s.left(), [], what);
    assert.ok(!s.server.asked.includes('/example.com/x'), what);
  }
});

test('GitHub may send a download on to its own storage', async (t) => {
  const { server, store, entry, docker } = await setup(t);
  const { archive } = anImage(TAG);
  server.files['/release-assets.githubusercontent.com/x'] = archive;
  server.files[server.path(URL_)] = (_q, r) => void r.writeHead(302, { location: 'https://release-assets.githubusercontent.com/x' }).end();
  await store.fetchPart('sites', entry(archive));
  assert.equal(docker.loads(), 1);
});

test('without room for twice its size nothing is downloaded', async (t) => {
  const { server, store, entry, left } = await setup(t);
  await assert.rejects(store.fetchPart('sites', entry(Buffer.from('x'), { bytes: Number.MAX_SAFE_INTEGER })), /disk/);
  assert.deepEqual(server.asked, []);
  assert.deepEqual(await left(), []);
});

test('an image archive holds that one image, under that one name', async (t) => {
  const other = 'shebang-tubs/tubd:0.55.3';
  const named = (tag: string) => ({ 'io.containerd.image.name': 'docker.io/' + tag });
  const cases: [string, Parameters<typeof anImage>[2]][] = [
    ['another image', (f) => { const config = '{"other":1}'; f['blobs/sha256/' + sha(config)] = config; f['manifest.json'][0].Config = 'blobs/sha256/' + sha(config); }],
    ['a config that isn\'t what its name says', (f) => { f[f['manifest.json'][0].Config] += ' '; }],
    ['a second image', (f) => { f['manifest.json'].push(f['manifest.json'][0]); }],
    ['no image', (f) => { f['manifest.json'] = []; }],
    ['no manifest.json', (f) => { delete f['manifest.json']; }],
    ['a second name', (f) => { f['manifest.json'][0].RepoTags.push(other); }],
    ['another name', (f) => { f['manifest.json'][0].RepoTags = [other]; }],
    // What Docker's containerd store reads instead.
    ['no index.json', (f) => { delete f['index.json']; }],
    ['a second image in the index', (f) => { f['index.json'].manifests.push(f['index.json'].manifests[0]); }],
    ['another name in the index', (f) => { f['index.json'].manifests[0].annotations = named(other); }],
    ['a bare name in the index', (f) => { f['index.json'].manifests[0].annotations = { 'org.opencontainers.image.ref.name': '0.70.0' }; }],
    ['another image in the index', (f) => { const m = '{"config":{"digest":"sha256:0"}}'; f['blobs/sha256/' + sha(m)] = m; f['index.json'].manifests[0].digest = 'sha256:' + sha(m); }],
    ['an index of a manifest that isn\'t there', (f) => { f['index.json'].manifests[0].digest = 'sha256:' + sha('gone'); }],
  ];
  for (const [what, change] of cases) {
    const { docker, server, store, entry, left } = await setup(t);
    const { archive } = anImage(TAG, 'x', change);
    server.files[server.path(URL_)] = archive;
    await assert.rejects(store.fetchPart('sites', entry(archive)), /archive is refused|archive holds another image/, what);
    assert.equal(docker.loads(), 0, what);
    assert.deepEqual(await left(), [], what);
  }
});

test('nothing in an image archive can be read another way by Docker, which takes keys in any case and merges what is there twice', async (t) => {
  const TAGS = '["caddy:2","shebang-tubs/gateway:0.69.0"]', DIGEST = `"sha256:${sha('other')}"`;
  /** Changes a file's text: \`JSON.parse\` shows none of these. */
  const text = (name: string, from: string | RegExp, to: string) => (f: Record<string, any>) => {
    const was = typeof f[name] === 'string' ? f[name] : JSON.stringify(f[name]);
    f[name] = was.replace(from, to);
    assert.notEqual(f[name], was);
  };
  /** The same for the image's manifest, with everything that names it. */
  const inManifest = (from: string | RegExp, to: string) => (f: Record<string, any>) => {
    const entry = f['index.json'].manifests[0], old = 'blobs/' + entry.digest.replace(':', '/');
    const now = f[old].replace(from, to);
    assert.notEqual(now, f[old]);
    delete f[old];
    f['blobs/sha256/' + sha(now)] = now;
    Object.assign(entry, { digest: 'sha256:' + sha(now), size: now.length });
  };
  const cases: [string, Parameters<typeof anImage>[2]][] = [
    ['tags in another case', text('manifest.json', '}]', `,"repotags":${TAGS}}]`)],
    ['tags twice', text('manifest.json', '[{', `[{"RepoTags":${TAGS},`)],
    ['tags with a long s, which Go folds', text('manifest.json', '}]', `,"RepoTag\u017f":${TAGS}}]`)],
    ['the same, escaped', text('manifest.json', '}]', `,"RepoTag\\u017f":${TAGS}}]`)],
    ['tags twice, once escaped', text('manifest.json', '[{', `[{"\\u0052epoTags":${TAGS},`)],
    ['a config in another case', text('manifest.json', '}]', ',"config":"other"}]')],
    ['a parent', text('manifest.json', '}]', `,"Parent":${DIGEST}}]`)],
    ['a layer from elsewhere', text('manifest.json', '"mediaType"', '"urls":["https://example.com/x"],"mediaType"')],
    ['a layer in another case', text('manifest.json', '"mediaType"', `"Digest":${DIGEST},"mediaType"`)],
    ['text after it, which Go leaves unread', text('manifest.json', /$/, '[]')],
    ['annotations in another case', text('index.json', '"annotations"', '"Annotations":{"io.containerd.image.name":"docker.io/library/caddy:2"},"annotations"')],
    ['annotations twice', text('index.json', '"annotations"', '"annotations":{"io.containerd.image.name":"docker.io/library/caddy:2"},"annotations"')],
    ['a name twice', text('index.json', '"io.containerd.image.name"', '"io.containerd.image.name":"docker.io/library/caddy:2","io.containerd.image.name"')],
    ['manifests in another case', text('index.json', /}$/, `,"Manifests":[{"digest":${DIGEST}}]}`)],
    ['manifests twice', text('index.json', '"manifests"', `"manifests":[{"digest":${DIGEST}}],"manifests"`)],
    ['a digest in another case', text('index.json', '"digest"', `"Digest":${DIGEST},"digest"`)],
    ['an index in the index', text('index.json', 'image.manifest', 'image.index')],
    ['a config in another case in the manifest', inManifest('"config"', `"Config":{"digest":${DIGEST}},"config"`)],
    ['a config twice in the manifest', inManifest('"config"', `"config":{"digest":${DIGEST}},"config"`)],
    ['manifests in the manifest', inManifest('"config"', `"manifests":[{"digest":${DIGEST}}],"config"`)],
    ['a config digest in another case', inManifest('"digest"', `"DIGEST":${DIGEST},"digest"`)],
    // Without it, or with an empty version, the containerd store reads manifest.json instead of the index.
    ['no oci-layout', (f) => { delete f['oci-layout']; }],
    ['another oci-layout', text('oci-layout', '1.0.0', '2.0.0')],
    ['a layout version in another case', text('oci-layout', '}', ',"ImageLayoutVersion":""}')],
    // What a Docker that finds no manifest.json reads.
    ['another name in repositories', text('repositories', 'shebang-tubs/sites', 'caddy')],
    ['a second name in repositories', text('repositories', '}}', `},"caddy":{"2":"${sha('x')}"}}`)],
    ['a second tag in repositories', text('repositories', '}}', `,"0.69.0":"${sha('x')}"}}`)],
  ];
  for (const [what, change] of cases) {
    const { docker, server, store, entry, left } = await setup(t);
    const { archive } = anImage(TAG, 'x', change);
    server.files[server.path(URL_)] = archive;
    await assert.rejects(store.fetchPart('sites', entry(archive)), /archive is refused/, what);
    assert.equal(docker.loads(), 0, what);
    assert.deepEqual(await left(), [], what);
  }
  // What buildx writes besides, and Docker's containerd store.
  for (const change of [
    (f: Record<string, any>) => { delete f.repositories; delete f['manifest.json'][0].LayerSources; delete f['index.json'].mediaType; },
    (f: Record<string, any>) => { Object.assign(f['index.json'].manifests[0], { platform: { architecture: 'amd64', os: 'linux' } }).annotations['org.opencontainers.image.created'] = '2026-12-28T00:00:00Z'; },
  ]) {
    const { docker, server, store, entry } = await setup(t);
    const { archive } = anImage(TAG, 'x', change);
    server.files[server.path(URL_)] = archive;
    await store.fetchPart('sites', entry(archive));
    assert.equal(docker.loads(), 1);
  }
});

test('a save that fails leaves nothing of itself', async (t) => {
  const { dir, server, store, left, entry } = await setup(t);
  const { archive, id } = anImage(TAG);
  server.files[server.path(URL_)] = archive;
  const note = `image-${id.slice('sha256:'.length)}`;
  // A folder in its place, which a file can't replace.
  await mkdir(path.join(dir, 'parts', note), { recursive: true });
  await assert.rejects(store.fetchPart('sites', entry(archive)), /EISDIR|ENOTEMPTY|EEXIST/);
  assert.deepEqual(await left(), [note]);
});

test('an image that has the name already keeps it', async (t) => {
  const { docker, server, store, entry } = await setup(t);
  const { archive } = anImage(TAG);
  server.files[server.path(URL_)] = archive;
  docker.images.add('sha256:mine');
  docker.tags.set(TAG, 'sha256:mine');
  await assert.rejects(store.fetchPart('sites', entry(archive)), /another image/);
  assert.equal(docker.tags.get(TAG), 'sha256:mine');
  assert.deepEqual([docker.loads(), server.asked.length], [0, 0]);
  assert.equal(await store.image('sites', entry(archive)), undefined);
});

test('a Docker that doesn\'t answer isn\'t one without the image', async (t) => {
  const { docker, server, store, entry } = await setup(t);
  docker.fail('Cannot connect to the Docker daemon');
  await assert.rejects(store.fetchPart('sites', entry(anImage(TAG).archive)), /Cannot connect/);
  await assert.rejects(store.image('sites', entry(anImage(TAG).archive)), /Cannot connect/);
  assert.deepEqual(server.asked, []);
});

test('a load that was cut off is picked up again', async (t) => {
  for (const containerd of [false, true]) {
    const { dir, docker, server, store, make, entry } = await setup(t, { containerd });
    const { archive } = anImage(TAG);
    server.files[server.path(URL_)] = archive;
    // Docker has it and named it, but tubd was killed before it heard.
    const cut = new PartStore(dir, { fetch: server.fetch, arch: 'amd64', docker: async (args) => {
      const out = await docker.docker(args);
      if (args[0] === 'load') throw new Error('killed');
      return out;
    } });
    await assert.rejects(cut.fetchPart('sites', entry(archive)), /killed/);
    await make().fetchPart('sites', entry(archive));
    assert.equal(await store.image('sites', entry(archive)), TAG);
    assert.equal(docker.loads(), 1);
  }
});

test('an archive of files is unpacked whole, once', async (t) => {
  // tubd's own, in its container. The modes below are what it leaves of an archive's.
  const umask = process.umask(0o022);
  t.after(() => process.umask(umask));
  const { server, store, make, files, left } = await setup(t);
  const archive = tgz([{ name: './', type: '5', mode: 0o755 }, { name: './run', data: 'binary', mode: 0o755 }, { name: 'sub/a.txt', data: 'a'.repeat(700) },
    { name: 'PaxHeader', type: 'x', data: '30 mtime=1766880000.123456789\n' }, { name: 'empty', data: '' }]);
  server.files[server.path(FILES)] = archive;
  const entry = files(archive), at = store.folder('gateway', entry);
  await store.fetchPart('gateway', entry);
  assert.deepEqual((await readdir(at, { recursive: true })).sort(), ['empty', 'run', 'sub', 'sub/a.txt']);
  assert.equal(await readFile(path.join(at, 'sub/a.txt'), 'utf8'), 'a'.repeat(700));
  assert.deepEqual([(await stat(path.join(at, 'run'))).mode & 0o7777, (await stat(path.join(at, 'sub/a.txt'))).mode & 0o7777], [0o755, 0o644]);
  await make().fetchPart('gateway', entry);
  assert.equal(server.asked.length, 1);
  assert.deepEqual((await left()).filter((f) => f.startsWith('tmp-')), []);
});

test('an archive that reaches out of its folder, or isn\'t plain files, is refused', async (t) => {
  const outside = path.join(os.tmpdir(), `tubd-parts-outside-${process.pid}`);
  const ok: TarEntry = { name: 'ok', data: 'ok' };
  const cases: [string, Buffer][] = [
    ...([
      ['a way up', [{ name: '../x', data: 'x' }]],
      ['a way up in the middle', [{ name: 'a/../../x', data: 'x' }]],
      ['a folder above', [{ name: '../x/', type: '5' }]],
      ['an absolute path', [{ name: outside, data: 'x' }]],
      ['a backslash', [{ name: '..\\x', data: 'x' }]],
      ['no name', [{ name: '', data: 'x' }]],
      ['a symbolic link', [{ name: 'l', type: '2', link: '/etc/passwd' }]],
      ['a file through a link', [{ name: 'l', type: '2', link: os.tmpdir() }, { name: `l/${path.basename(outside)}`, data: 'x' }]],
      ['a hard link', [{ name: 'l', type: '1', link: '/etc/passwd' }]],
      ['a device', [{ name: 'd', type: '3' }]],
      ['a pipe', [{ name: 'p', type: '6' }]],
      ['a long name by GNU', [{ name: '././@LongLink', type: 'L', data: '../x' }, ok]],
      ['a name in a pax header', [{ name: 'h', type: 'x', data: '13 path=../x\n' }, ok]],
      ['set-user-id', [{ name: 'su', data: 'x', mode: 0o4755 }]],
      ['set-group-id', [{ name: 'sg', data: 'x', mode: 0o2755 }]],
      ['a file twice', [ok, ok]],
      ['a folder with a size', [{ name: 'd/', type: '5', data: 'x' }]],
      ['more than fits', [{ name: 'big', data: Buffer.alloc((256 << 20) + 1) }]],
    ] as [string, TarEntry[]][]).map(([what, entries]): [string, Buffer] => [what, tgz([{ name: 'first', data: 'x' }, ...entries])]),
    ['a wrong checksum', gzipSync(tar([ok]).fill(0x41, 0, 1))],
    ['a cut tar', gzipSync(tar([ok]).subarray(0, 600))],
    ['no end', gzipSync(tar([ok], Buffer.alloc(0)))],
    ['something after the end', gzipSync(Buffer.concat([tar([ok]), tar([{ name: 'more', data: 'x' }])]))],
    ['a cut gzip', tgz([ok]).subarray(0, 40)],
    ['no archive', Buffer.from('hello')],
  ];
  for (const [what, archive] of cases) {
    const { server, store, files, left } = await setup(t);
    server.files[server.path(FILES)] = archive;
    await assert.rejects(store.fetchPart('gateway', files(archive)), /archive is refused|unexpected end of file|incorrect header check/, what);
    assert.deepEqual(await left(), [], what);
    await assert.rejects(stat(outside), what);
  }
});

test('what a crash left behind is gone at the next start', async (t) => {
  const { dir, make, left } = await setup(t);
  await mkdir(path.join(dir, 'parts/tmp-abc/files'), { recursive: true });
  await writeFile(path.join(dir, 'parts/tmp-abc/archive'), 'half');
  await writeFile(path.join(dir, 'parts/tmp-list'), 'half');
  assert.equal(await make().installed(), undefined);
  assert.deepEqual(await left(), []);
});

test('a list is installed once what it names for this machine is there', async (t) => {
  const { dir, docker, server, store, make } = await setup(t);
  const list = aList();
  const put = (part: string, at: number, archive: Buffer, over: object) => {
    const a = Object.assign(list.parts[part].artifacts[at], { sha256: sha(archive), bytes: archive.length }, over);
    server.files[server.path(a.url)] = archive;
  };
  for (const part of ['sites', 'gateway', 'head']) {
    const { archive, id } = anImage(list.parts[part].artifacts[0].tag, part);
    put(part, 0, archive, { id });
  }
  put('gateway', 2, tgz([{ name: 'shebang-mesh-linux-amd64', data: 'client' }]), {});
  await store.fetchPart('sites', list.parts.sites);
  await store.fetchPart('head', list.parts.head);
  await assert.rejects(store.adopt(list), /gateway/);
  assert.equal(await store.installed(), undefined);
  await store.fetchPart('gateway', list.parts.gateway);
  await store.adopt(list);
  assert.deepEqual(await make().installed(), list);
  // Neither the clock nor its size matters to what is installed.
  list.expires = '2020-01-01T00:00:00.000Z';
  await store.adopt(list);
  assert.equal((await make().installed())!.expires, list.expires);
  assert.equal(docker.loads(), 3);

  const logged = t.mock.method(console, 'error', () => {});
  for (const broken of ['{', '{}', JSON.stringify({ ...list, parts: {} })]) {
    await writeFile(path.join(dir, 'parts/installed.json'), broken);
    assert.equal(await make().installed(), undefined);
  }
  assert.equal(logged.mock.callCount(), 3);
});

test('a part with nothing for this machine says so', async (t) => {
  const { docker, server } = await setup(t);
  const store = new PartStore('/nonexistent', { docker: docker.docker, fetch: server.fetch, arch: 'riscv64' });
  await assert.rejects(store.fetchPart('sites', aList().parts.sites), /sites.*riscv64/);
  // Whose images come from elsewhere.
  await store.fetchPart('addresses', aList().parts.addresses);
  assert.throws(() => store.folder('sites', aList().parts.sites), /files/);
});
