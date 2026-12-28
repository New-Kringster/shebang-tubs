// Builds an update from the committed revision: an artifact for each part whose source changed since the last published
// list, and the whole list, unsigned. Publishes nothing. One run builds for this machine's kind; join-update.mjs puts
// the run of an amd64 and of an arm64 machine together.
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { KEYS } from '../tubd/src/parts/keys.ts';
import { channelOf, isVersion, older } from '../tubd/src/parts/list.ts';
import { command } from './command.mjs';
import { openPublished } from './old-keys.mjs';
import { PARTS, changedParts, partHash, partImages } from './parts.mjs';
import { buildArtifacts } from './update-artifacts.mjs';
import { checkout, keepParts, sharedChanges } from './update-tree.mjs';
import { ARCHES, PREVIOUS, UNSIGNED, checkList, checkNeeds, hashFiles, openFiles, sh as run, stampOf, stampTime, versionsOf } from './updates.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
/** The parts made of what is in mesh/. */
const MESH = ['core', 'gateway', 'head'];
const DAY = 86_400_000;
/** How long a list may be installed from. */
const LASTS = { stable: 90 * DAY, nightly: 14 * DAY };

function versionFor(channel, base, stamp, now) {
  if (!Object.hasOwn(LASTS, channel)) throw Error('expected stable or nightly, not ' + channel);
  if (!isVersion(base) || channelOf(base) !== 'stable') throw Error(`expected a version such as 0.69.0, not ${base}`);
  if (channel === 'stable') {
    if (stamp !== undefined) throw Error('only a nightly has a stamp');
    return base;
  }
  // One from the future would keep every nightly until then from being newer.
  if (stamp !== undefined && !(stampTime(stamp) <= now + 3_600_000)) throw Error(`--stamp takes a time that has been, as YYYYMMDDHHMMSS in UTC, not ${stamp}`);
  return `${base}-nightly.${stamp ?? stampOf(now)}`;
}

/** What each part needs of others, from needs.json, which names plain versions. */
async function readNeeds(tree) {
  const needs = JSON.parse(await readFile(path.join(tree, 'ops/needs.json'), 'utf8'));
  for (const [part, of] of Object.entries(needs)) {
    for (const name of [part, ...Object.keys(of)]) if (!PARTS.includes(name)) throw Error(`no part named ${name}, in ops/needs.json`);
    for (const version of Object.values(of)) if (!isVersion(version) || channelOf(version) !== 'stable') throw Error(`${part} needs a version such as 0.69.0 in ops/needs.json, not ${version}`);
  }
  return needs;
}

/** Which parts to build: those that changed, or the ones of them that were asked for. */
function choose(changed, asked, previous) {
  if (!asked) return changed;
  for (const part of asked) if (!PARTS.includes(part)) throw Error('no part named ' + part);
  if (!previous && asked.length < PARTS.length) throw Error('without a previous list there is nothing to keep, so the update takes every part');
  const chosen = changed.filter((part) => asked.includes(part));
  if (!chosen.length) throw Error(`nothing changed in ${asked.join(', ')} since ${previous.version}`);
  return chosen;
}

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
export async function buildUpdate({ channel, base, out, parts: asked, previous: previousFile, stamp }, { repo = REPO, keys = KEYS, old, sh = run, now = Date.now(), say = console.log } = {}) {
  const version = versionFor(channel, base, stamp, now);
  if ((await sh('git', ['-C', repo, 'status', '--porcelain'])).trim()) throw Error('the checkout has changes that are not committed');
  const revision = (await sh('git', ['-C', repo, 'rev-parse', 'HEAD'])).trim();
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
    const changed = await changedParts(head, previous);
    const parts = choose(changed, asked, previous), left = changed.filter((part) => !parts.includes(part));
    if (parts.includes('relay') && !parts.includes('core')) {
      throw Error('the relay runs on the image of the core: relay needs core in the same update' + (changed.includes('core') ? '' : ', and nothing changed in core, so core needs a line in ops/rebuild.json too'));
    }

    const list = { target: 'tubs', format: 1, version, channel, revision, expires: new Date(now + LASTS[channel]).toISOString(), parts: { ...previous?.parts } };
    for (const part of parts) list.parts[part] = { version, revision, hash: await partHash(head, part), needs: {}, artifacts: [], images: partImages(head, part) };
    const needs = await readNeeds(head), versions = versionsOf(list);
    for (const part of parts) {
      for (const [name, need] of Object.entries(needs[part] ?? {})) {
        // A nightly comes before the version it leads to, and has what that version is needed for.
        list.parts[part].needs[name] = versions[name].startsWith(need + '-nightly.') ? versions[name] : need;
      }
    }
    if (parts.includes('dashboard')) list.parts.dashboard.needs.core = versions.core;
    checkNeeds(list);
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
      const artifacts = await buildArtifacts(sh, { parts, head, core: parts.includes('core') ? mixed : head, work, out, version, channel, revision, arch });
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
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { parts: { type: 'string' }, previous: { type: 'string' }, stamp: { type: 'string' } } });
  if (positionals.length !== 3) throw Error('usage: node ops/build-update.mjs stable|nightly X.Y.Z FOLDER [--parts a,b] [--previous tubs.signed.json] [--stamp YYYYMMDDHHMMSS]');
  const [channel, base, out] = positionals;
  await buildUpdate({ channel, base, out, ...values, parts: values.parts?.split(',') });
});
