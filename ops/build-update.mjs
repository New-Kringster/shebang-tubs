// Builds an update from the committed revision: an artifact for each part whose source changed since the last published
// list, and the whole list, unsigned. Publishes nothing. One run builds for this machine's kind; join-update.mjs puts
// the run of an amd64 and of an arm64 machine together. `--go` is the Go image that both make the mesh's clients with:
// its name alone can give them two versions of Go, and then two archives of what has to be one.
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { KEYS } from '../tubd/src/parts/keys.ts';
import { older } from '../tubd/src/parts/list.ts';
import { command } from './command.mjs';
import { openPublished } from './old-keys.mjs';
import { goImage, partHash } from './parts.mjs';
import { buildArtifacts } from './update-artifacts.mjs';
import { LASTS, describe, versionFor } from './update-list.mjs';
import { checkout, committed, keepParts, sharedChanges } from './update-tree.mjs';
import { ARCHES, PREVIOUS, UNSIGNED, checkList, hashFiles, openFiles, sh as run } from './updates.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
/** The parts made of what is in mesh/. */
const MESH = ['core', 'gateway', 'head'];

/** npm in a folder of a copy of `tree`: what tests leave behind must not be built. */
async function npmIn(sh, tree, copy, folder) {
  await cp(tree, copy, { recursive: true });
  return (...args) => sh('npm', args, { cwd: path.join(copy, folder), show: true });
}

/** tubd's tests and types on what people will have, and the mesh's own tests on what the parts made of it are built from. */
async function check(sh, { parts, mixed, head, work }) {
  const tubd = await npmIn(sh, mixed, path.join(work, 'checked'), 'tubd');
  await tubd('ci');
  await tubd('test');
  await tubd('run', 'typecheck');
  if (!parts.some((part) => MESH.includes(part))) return;
  const mesh = await npmIn(sh, head, path.join(work, 'checked-mesh'), 'mesh');
  await mesh('test');
}

/** `keys` and what follows are for tests. */
export async function buildUpdate({ channel, base, out, parts: asked, previous: previousFile, stamp, go }, { repo = REPO, keys = KEYS, old, sh = run, now = Date.now(), say = console.log } = {}) {
  const version = versionFor(channel, base, stamp, now);
  const revision = await committed(sh, repo);
  // One that has expired still says what is published.
  const signed = previousFile && await readFile(previousFile, 'utf8');
  const previous = signed && checkList(openPublished(signed, channel, keys, old));
  if (previous && !older(previous.version, version)) throw Error(`${version} is not newer than ${previous.version}`);
  const arch = (await sh('docker', ['version', '--format', '{{.Server.Arch}}'])).trim();
  if (!ARCHES.includes(arch)) throw Error(`updates are for ${ARCHES.join(' and ')}, and this machine is ${arch}`);
  await mkdir(out, { recursive: true });
  if ((await readdir(out)).length) throw Error(out + ' is not empty');

  const work = await mkdtemp(path.join(tmpdir(), 'tubs-update-'));
  try {
    const head = path.join(work, 'head');
    await checkout(sh, repo, revision, head);
    if (go !== undefined && !(go.startsWith(goImage(head) + '@sha256:') && /@sha256:[0-9a-f]{64}$/.test(go))) throw Error(`--go takes ${goImage(head)}@sha256:..., not ${go}`);
    const { list, parts, left } = await describe(head, { version, channel, revision, previous, asked, expires: new Date(now + LASTS[channel]).toISOString() });
    say(parts.length ? `${version} for ${arch}: ${parts.join(', ')}` : `Nothing changed since ${previous.version}: ${version} only renews the list`);
    if (left.length) say(`Changed, and left as published: ${left.join(', ')}`);

    // What people will have: the source of this commit, but for the parts that changed and stay as they were.
    let mixed = head;
    if (parts.length && left.length) {
      const kept = Object.fromEntries(left.map((part) => [part, path.join(work, previous.parts[part].revision)]));
      for (const from of new Set(Object.values(kept))) await checkout(sh, repo, path.basename(from), from);
      for (const [part, other] of [['core', 'dashboard'], ['dashboard', 'core']]) {
        const shared = parts.includes(part) && kept[other] ? await sharedChanges(head, kept[other], 'dashboard') : [];
        if (shared.length) throw Error(`${part} needs ${other} in the same update, because both have ${shared.join(', ')}, which changed`);
      }
      for (const part of ['gateway', 'head']) {
        const shared = parts.includes('core') && kept[part] ? await sharedChanges(head, kept[part], part) : [];
        if (shared.length) say(`The new core has to work beside ${part} ${previous.parts[part].version}, which was built before these changed: ${shared.join(', ')}`);
      }
      let looks;
      if (kept.core && !parts.includes('dashboard')) {
        // Both stay. The dashboard's tests that ran on the two are those of whichever was published last.
        const { core, dashboard } = previous.parts, { revision } = older(core.version, dashboard.version) ? dashboard : core;
        looks = path.join(work, revision);
        await checkout(sh, repo, revision, looks);
      }
      mixed = path.join(work, 'mixed');
      await cp(head, mixed, { recursive: true });
      await keepParts(mixed, kept, looks);
      if (parts.includes('core') && await partHash(mixed, 'core') !== list.parts.core.hash) throw Error('the core would not be built from its own source');
    }
    if (parts.length) await check(sh, { parts, mixed, head, work });

    for (const tree of new Set([head, mixed])) for (const name of ['package.json', 'package-lock.json']) {
      const file = path.join(tree, 'tubd', name), json = JSON.parse(await readFile(file, 'utf8'));
      json.version = version;
      if (json.packages) json.packages[''].version = version;
      await writeFile(file, JSON.stringify(json, null, 2) + '\n');
    }
    if (parts.length) {
      const artifacts = await buildArtifacts(sh, { parts, head, core: parts.includes('core') ? mixed : head, work, out, version, channel, revision, arch, go });
      for (const part of parts) list.parts[part].artifacts = artifacts[part];
    }
    const whole = checkList(list, [arch]);
    await hashFiles(out, whole);
    await openFiles(out, whole);
    if (signed) await writeFile(path.join(out, PREVIOUS), signed);
    await writeFile(path.join(out, UNSIGNED), JSON.stringify(whole, null, 2) + '\n');
    return whole;
  } catch (err) {
    // It was empty, and half an update is of no use.
    for (const name of await readdir(out)) await rm(path.join(out, name), { recursive: true });
    throw err;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await command(async (args) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { parts: { type: 'string' }, previous: { type: 'string' }, stamp: { type: 'string' }, go: { type: 'string' } } });
  if (positionals.length !== 3) throw Error('usage: node ops/build-update.mjs stable|nightly X.Y.Z FOLDER [--parts a,b] [--previous tubs.signed.json] [--stamp YYYYMMDDHHMMSS] [--go IMAGE@DIGEST]');
  const [channel, base, out] = positionals;
  await buildUpdate({ channel, base, out, ...values, parts: values.parts?.split(',') });
});
