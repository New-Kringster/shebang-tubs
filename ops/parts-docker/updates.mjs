// Builds and signs the two updates of the lab from the committed source, with the real commands of ops/ and a key made
// for the run. They build in a container of their own, as an ordinary user: tubd's tests need glibc, and no root.
import assert from 'node:assert/strict';
import { link, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SIGNED, UNSIGNED, newParts, stampOf } from '../updates.mjs';
import { docker, say, sh } from './run.mjs';

const WORK = '/lab/work', KEY = `${WORK}/nightly.key`, BUILDER = 'builder';
export const BUILDS = '/lab/builds';
export const CADDY = 'caddy:2.10-alpine', NEXT_CADDY = 'caddy:parts-lab';
export const FRPS = 'fatedier/frps:v0.72.0', BUSYBOX = 'busybox:1.36';
/** What runs beside the updates' own images. Kept with the builds, so that a later run downloads nothing. */
const OTHERS = [CADDY, FRPS, FRPS.replace('frps', 'frpc'), BUSYBOX, 'alpine:3'];

/** What the second update changes: a line in each part whose restart affects tubs, and another Caddy. */
const CHANGES = [
  ['mesh/src/gateway-agent.ts', /$/, "\nconsole.log('the second update of the parts lab');\n"],
  ['mesh/src/hub-agent.ts', /$/, "\nconsole.log('the second update of the parts lab');\n"],
  ['tubd/src/sites.ts', 'ENTRYPOINT ["/opt/sites/workerd"]\n', 'ENV PARTS_LAB=2\nENTRYPOINT ["/opt/sites/workerd"]\n'],
  ['tubd/src/proxies.ts', `CADDY_IMAGE = '${CADDY}'`, `CADDY_IMAGE = '${NEXT_CADDY}'`],
];

/** Runs a command in the builder, for half an hour at most: one that hangs must not hold up the lab for ever. */
const build = (cwd, ...command) => docker('exec', '-w', cwd, BUILDER, 'timeout', '-k', '10', '1800', ...command);
const git = (tree, ...args) => build(tree, 'git', ...args);

async function change(tree, file, from, to) {
  const text = await readFile(path.join(tree, file), 'utf8'), next = text.replace(from, () => to);
  assert.notEqual(next, text, `${file} is not what the lab changes`);
  await writeFile(path.join(tree, file), next);
}

async function startBuilder() {
  const plugins = '/usr/local/libexec/docker/cli-plugins', socket = '/var/run/docker.sock';
  const mounts = [`${WORK}:${WORK}`, `${socket}:${socket}`, '/usr/local/bin/docker:/usr/local/bin/docker:ro', `${plugins}:${plugins}:ro`];
  // Unconfined: with AppArmor, what `docker exec` starts in here may not signal what it started, and tubd's tests do.
  await docker('run', '-d', '--init', '--name', BUILDER, '--network', 'host', '--user', 'node', '--security-opt', 'apparmor=unconfined',
    ...mounts.flatMap((mount) => ['-v', mount]), 'node:22-trixie', 'sleep', 'infinity');
  const setup = `chmod 666 ${socket} && apt-get -qq update && apt-get -qq install -y 7zip >/dev/null 2>&1`;
  await docker('exec', '-u', 'root', BUILDER, 'sh', '-c', setup);
}

/** keys.ts with the lab's key as the only one, whatever keys it has: the lab can sign with no other. */
export function withLabKey(text, publicKey) {
  const next = text.replace(/^export const KEYS\b[^}]*\}/m, () => `export const KEYS = ${JSON.stringify({ stable: '', nightly: publicKey })}`);
  assert.notEqual(next, text, 'tubd/src/parts/keys.ts is not what the lab changes');
  return next;
}

/** The source as two commits: with the lab's key, and with the changes of the second update on top. */
async function makeTrees() {
  const trees = [`${WORK}/tree1`, `${WORK}/tree2`];
  await sh('cp', ['-r', '/lab/source', trees[0]]);
  await sh('chown', ['-R', '1000:1000', WORK]);
  const commit = (tree, message) => git(tree, '-c', 'user.name=parts lab', '-c', 'user.email=lab@localhost', 'commit', '-qam', message);
  await git(trees[0], 'init', '-q');
  await git(trees[0], 'add', '-A');
  await commit(trees[0], 'the source');
  const publicKey = await build(trees[0], 'node', 'ops/make-key.mjs', 'nightly', KEY);
  const keys = path.join(trees[0], 'tubd/src/parts/keys.ts');
  await writeFile(keys, withLabKey(await readFile(keys, 'utf8'), publicKey + '\n'));
  await commit(trees[0], 'the key of the parts lab');
  await git(WORK, 'clone', '-q', trees[0], trees[1]);
  for (const [file, from, to] of CHANGES) await change(trees[1], file, from, to);
  await commit(trees[1], 'the second update of the parts lab');
  return trees;
}

/** Joining takes a run of each architecture. There is one here, so its files stand in for the other's. */
async function otherArch(from, to) {
  const list = JSON.parse(await readFile(path.join(from, UNSIGNED), 'utf8'));
  const artifacts = new Set(newParts(list).flatMap((part) => list.parts[part].artifacts).filter((a) => a.arch));
  const [{ arch }] = artifacts, other = { amd64: 'arm64', arm64: 'amd64' }[arch];
  const renamed = (name) => name.replace(`-${arch}.tar.gz`, `-${other}.tar.gz`);
  await mkdir(to);
  for (const name of await readdir(from)) if (name !== UNSIGNED) await link(path.join(from, name), path.join(to, renamed(name)));
  for (const a of artifacts) [a.arch, a.url] = [other, renamed(a.url)];
  await writeFile(path.join(to, UNSIGNED), JSON.stringify(list));
}

async function buildUpdate(tree, base, version, ...more) {
  const since = Date.now(), at = (name) => `${tree}-${name}`;
  await build(tree, 'node', 'ops/build-update.mjs', 'nightly', base, at('run'), '--stamp', version.split('.').at(-1), ...more);
  await otherArch(at('run'), at('other'));
  await build(tree, 'node', 'ops/join-update.mjs', at('joined'), at('run'), at('other'));
  await build(tree, 'node', 'ops/sign-update.mjs', at('joined'), KEY);
  // Linked, not copied: they are large.
  await sh('cp', ['-rl', at('joined'), path.join(BUILDS, version)]);
  for (const name of ['run', 'other', 'joined']) await rm(at(name), { recursive: true });
  say(`built and signed ${version} in ${Math.round((Date.now() - since) / 1000)} s`);
}

async function keepOthers() {
  for (const ref of OTHERS) await docker('pull', '-q', ref);
  // Another image under another tag, as a newer Caddy would be.
  await mkdir(`${WORK}/caddy`);
  await writeFile(`${WORK}/caddy/Dockerfile`, `FROM ${CADDY}\nLABEL pro.shebang.tubs.lab=2\n`);
  await docker('build', '-q', '--provenance=false', '-t', NEXT_CADDY, `${WORK}/caddy`);
  await docker('save', '-o', `${BUILDS}/others.tar`, ...OTHERS, NEXT_CADDY);
}

/** Both updates by their versions, under BUILDS. The second may still be under way: `next`. */
export async function updates(recipe) {
  const note = path.join(BUILDS, 'made.json');
  const kept = await readFile(note, 'utf8').then(JSON.parse, () => undefined);
  if (kept) {
    say(`using ${kept.first} and ${kept.second} from an earlier run`);
    await docker('load', '-q', '-i', `${BUILDS}/others.tar`);
    return { ...kept, next: Promise.resolve() };
  }
  await mkdir(WORK);
  await startBuilder();
  const trees = await makeTrees();
  const base = JSON.parse(await readFile('/lab/source/tubd/package.json', 'utf8')).version;
  const [first, second] = [60_000, 0].map((ago) => `${base}-nightly.${stampOf(Date.now() - ago)}`);
  say(`building ${first}`);
  await Promise.all([buildUpdate(trees[0], base, first), keepOthers()]);
  // The builder sees only its own folder.
  await sh('cp', [path.join(BUILDS, first, SIGNED), `${WORK}/previous.json`]);
  const next = buildUpdate(trees[1], base, second, '--previous', `${WORK}/previous.json`).then(async () => {
    await docker('rm', '-f', '-v', BUILDER);
    await rm(WORK, { recursive: true });
    await writeFile(note, JSON.stringify({ recipe, first, second }));
  });
  return { first, second, next };
}

export async function loadCore(version, arch) {
  await docker('load', '-q', '-i', path.join(BUILDS, version, `core-${arch}.tar.gz`));
}
