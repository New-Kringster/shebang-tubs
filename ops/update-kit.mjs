// What the tests of making an update share: a repository of its own, updates with nothing real in them, and stand-ins
// for Docker, npm and GitHub.
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { REPOSITORIES } from '../tubd/src/parts/list.ts';
import { KEYS, SECRETS, anImage, sha, signed, tgz } from '../tubd/test/parts-kit.ts';
import { PARTS } from './parts.mjs';
import { ARCHES, PREVIOUS, SHIPS, SIGNED, UNSIGNED, fileName, sh, urlOf } from './updates.mjs';

export { KEYS, SECRETS };
const HERE = fileURLToPath(new URL('..', import.meta.url));

export async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
export const quiet = () => {};
/** Collects what a command says. */
export function listen() {
  const lines = [];
  return { say: (line) => lines.push(line), text: () => lines.join('\n') };
}

/** A repository with what parts are made of, and two tests: one of the core and one of the dashboard. */
export async function repository(t) {
  const dir = await scratch(t), git = async (...args) => (await sh('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args])).trim();
  for (const p of ['tubd/.dockerignore', 'tubd/web', 'tubd/src', 'tubd/templates', 'tubd/Dockerfile', 'tubd/package.json', 'tubd/package-lock.json', 'guide', 'starters', 'cli', 'mesh', 'compose.yaml', 'ops/rebuild.json']) {
    await cp(path.join(HERE, p), path.join(dir, p), { recursive: true, filter: (from) => !/node_modules|mesh\/dist/.test(from) });
  }
  const write = async (file, text) => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), text);
  };
  const add = async (file, text = '\n// changed\n') => write(file, await readFile(path.join(dir, file), 'utf8').catch(() => '') + text);
  const commit = async () => {
    await git('add', '-A');
    await git('commit', '-q', '-m', 'x');
    return git('rev-parse', 'HEAD');
  };
  await write('ops/needs.json', '{}');
  await write('tubd/test/core.test.ts', '// the first\n');
  await write('tubd/test/look.test.ts', "// reads '../web/app.js'\n");
  await git('init', '-q');
  return { dir, git, write, add, commit, first: await commit() };
}

/** Docker and npm as far as building goes; everything else runs. `on` is called with each of their commands, and may throw. */
export function machine({ arch = 'amd64', on = () => {} } = {}) {
  const images = new Map(), containers = new Map(), calls = [], built = [];
  const missing = (ref) => { throw Error(`docker image inspect failed: Error response from daemon: No such image: ${ref}`); };
  async function docker(args) {
    const [a, b] = args, ref = args.at(-1);
    if (a === 'version') return arch + '\n';
    if (a === 'image' && b === 'inspect') return images.has(ref) ? (args[3] === '{{.Id}}' ? 'sha256:' + sha(ref) : 'linux/' + arch) + '\n' : missing(ref);
    if (a === 'image' && b === 'rm') return images.delete(ref) ? '' : missing(ref);
    if (a === 'image' && b === 'save') return void await writeFile(args[3], gunzipSync(anImage(ref, ref + arch).archive));
    if (a === 'compose') {
      const service = JSON.parse(await readFile(args[args.indexOf('-f') + 1], 'utf8')).services[ref];
      const { version } = JSON.parse(await readFile(path.join(path.dirname(service.extends.file), 'tubd/package.json'), 'utf8'));
      built.push({ name: ref, args, ...service });
      images.set(service.image, { version });
      return '';
    }
    if (a === 'build') {
      const image = args[args.indexOf('--tag') + 1], recipe = await readFile(args[args.indexOf('--file') + 1], 'utf8');
      // What it copies has to be there.
      for (const [, from] of recipe.matchAll(/^COPY (\S+)/gm)) if (!from.includes('*')) await access(path.join(ref, from));
      built.push({ name: Object.keys(REPOSITORIES).find((part) => image.startsWith(REPOSITORIES[part] + ':')), args, image });
      images.set(image, {});
      return '';
    }
    if (a === 'create') return containers.set('c' + containers.size, ref) && 'c' + (containers.size - 1) + '\n';
    if (a === 'cp') {
      await mkdir(ref);
      const names = containers.get(b.split(':')[0]).includes('meshclient') ? ['linux-amd64', 'linux-arm64', 'darwin-arm64'].map((n) => 'shebang-mesh-' + n) : ['workerd', 'esbuild', 'LICENSE-workerd', 'LICENSE-esbuild'];
      for (const name of names) await writeFile(path.join(ref, name), name, { mode: 0o755 });
      return '';
    }
    if (a === 'rm') return containers.delete(b) ? '' : missing(b);
    if (a === 'run') {
      const { version } = images.get(args.at(-2));
      return JSON.stringify({ version, channel: version.includes('nightly') ? 'nightly' : 'stable' });
    }
    throw Error('unexpected docker ' + args.join(' '));
  }
  return {
    images, containers, calls, built,
    sh: async (cmd, args, options) => {
      if (cmd !== 'docker' && cmd !== 'npm') return sh(cmd, args, options);
      calls.push([cmd, ...args]);
      await on(cmd, args, options);
      return cmd === 'docker' ? docker(args) : '';
    },
  };
}

/** What build-update.mjs writes for `parts` (all by default), without building it. The rest is from `previous`, a list. */
export async function writeRun(dir, { version = '0.70.0', arches = ARCHES, parts = PARTS, previous, change = (list) => list, content = '', shared = '' } = {}) {
  await mkdir(dir, { recursive: true });
  const channel = version.includes('nightly') ? 'nightly' : 'stable', revision = 'a'.repeat(40);
  const list = { target: 'tubs', format: 1, version, channel, revision, expires: new Date(Date.now() + 86_400_000).toISOString(), parts: { ...previous?.parts } };
  for (const part of parts) {
    const artifacts = [];
    for (const kind of part === 'relay' ? [] : SHIPS[part]) for (const arch of kind === 'files' ? [undefined] : arches) {
      const tag = `${REPOSITORIES[part]}:${version}`, name = fileName(part, arch);
      const image = arch && anImage(tag, part + arch + content), archive = image ? image.archive : tgz([{ name: 'file', data: part + version + shared }]);
      await writeFile(path.join(dir, name), archive);
      artifacts.push({ kind, ...(arch ? { arch } : {}), url: urlOf(version, name), sha256: sha(archive), bytes: archive.length, ...(image ? { tag, id: image.id } : {}) });
    }
    list.parts[part] = { version, revision, hash: sha(part + version), needs: {}, artifacts: part === 'relay' ? list.parts.core.artifacts : artifacts };
  }
  const done = change(list) ?? list;
  await writeFile(path.join(dir, UNSIGNED), JSON.stringify(done));
  if (previous) await writeFile(path.join(dir, PREVIOUS), signed(previous, SECRETS[channel]));
  return done;
}
/** The same, signed. */
export async function writeUpdate(dir, options) {
  const list = await writeRun(dir, options);
  await writeFile(path.join(dir, SIGNED), signed(list, SECRETS[list.channel]));
  return list;
}

/** GitHub's releases as `gh release` shows and changes them. `on` is called before each command, and may throw. */
export function fakeGithub() {
  const releases = new Map(), calls = [];
  const it = { releases, calls, on: () => {}, latest: undefined };
  const NONE = () => { throw Error('gh release view failed: release not found'); };
  const put = async (r, file) => r.assets.set(path.basename(file), { data: await readFile(file), state: 'uploaded' });
  it.ask = async (args) => {
    const [, action, ...rest] = args.slice(0, -2);
    if (args[0] !== 'release' || args.at(-2) !== '--repo' || args.at(-1) !== 'github.com/New-Kringster/shebang-tubs') throw Error('unexpected gh ' + args.join(' '));
    calls.push([action, ...rest].join(' '));
    await it.on(action, rest);
    const tag = rest[0]?.startsWith('--') ? undefined : rest[0], r = releases.get(tag ?? it.latest);
    const shown = (x) => ({ tagName: x.tagName, isDraft: x.isDraft, isPrerelease: x.isPrerelease,
      assets: [...x.assets].map(([name, { data, state }]) => ({ name, state, size: data.length, digest: 'sha256:' + sha(data) })) });
    if (action === 'list') return JSON.stringify([...releases.values()].map(shown).map(({ assets, ...x }) => x));
    if (action === 'create') {
      if (r) throw Error('gh release create failed: a release with the same tag name already exists: ' + tag);
      const made = { tagName: tag, isDraft: rest.includes('--draft'), isPrerelease: rest.includes('--prerelease'), target: rest[rest.indexOf('--target') + 1], assets: new Map() };
      if (rest[1] && !rest[1].startsWith('--')) await put(made, rest[1]);
      releases.set(tag, made);
      return '';
    }
    if (!r) return NONE();
    if (action === 'view') return JSON.stringify(shown(r));
    if (action === 'upload') return r.assets.has(path.basename(rest[1])) && !rest.includes('--clobber') ? NONE() : void await put(r, rest[1]);
    if (action === 'download') return r.assets.get(rest[2])?.data.toString() ?? NONE();
    if (action === 'delete-asset') return void r.assets.delete(rest[1]);
    if (action === 'delete') return void releases.delete(tag);
    if (action === 'edit') {
      Object.assign(r, { isDraft: false, isPrerelease: rest.includes('--prerelease'), target: rest[rest.indexOf('--target') + 1] });
      if (rest.includes('--latest')) it.latest = tag;
      return '';
    }
    throw Error('unexpected gh ' + args.join(' '));
  };
  /** The commands that change something. */
  it.writes = () => calls.filter((c) => !/^(view|download|list)\b/.test(c));
  return it;
}
