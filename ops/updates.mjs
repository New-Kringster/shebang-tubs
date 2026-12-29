// What the commands that make an update share: the files it has, what must be true of its list, and opening both with
// the code an instance uses, so that nothing is published here that is refused there.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readImage, unpack } from '../tubd/src/parts/archive.ts';
import { NEEDED } from '../tubd/src/parts/install.ts';
import { RELEASES } from '../tubd/src/parts/keys.ts';
import { channelOf, readList, unmet } from '../tubd/src/parts/list.ts';
import { PARTS } from './parts.mjs';

export const ARCHES = ['amd64', 'arm64'];
/** The files of an update's folder, beside its artifacts. The last is the published list its unchanged parts come from. */
export const UNSIGNED = 'tubs.json', SIGNED = 'tubs.signed.json', PREVIOUS = 'previous.signed.json';
/** What each part ships: an image for each kind of machine, or files, which are one archive for all. */
export const SHIPS = { dashboard: ['files'], core: ['image'], addresses: [], relay: ['image'], ...NEEDED };

/** Runs a program without a shell and returns what it printed. `show` lets it print here instead, for long work. */
export function sh(cmd, args, { cwd, env, show } = {}) {
  const options = { cwd, env: env && { ...process.env, ...env } };
  return new Promise((resolve, reject) => {
    if (show) {
      spawn(cmd, args, { ...options, stdio: ['ignore', 'inherit', 'inherit'] }).on('error', reject)
        .on('close', (code) => (code === 0 ? resolve('') : reject(Error(`${cmd} ${args[0]} failed`))));
    } else {
      execFile(cmd, args, { ...options, maxBuffer: 64 << 20 }, (err, stdout, stderr) =>
        (err ? reject(Error(`${cmd} ${args.slice(0, 2).join(' ')} failed: ${stderr.trim() || err.message}`)) : resolve(stdout)));
    }
  });
}

/** The time in a nightly's version, in UTC. */
export const stampOf = (time) => new Date(time).toISOString().replace(/\D/g, '').slice(0, 14);
/** When a stamp was made, or NaN when it is none. */
export function stampTime(stamp) {
  const time = Date.parse(String(stamp).replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z'));
  return !Number.isNaN(time) && stampOf(time) === stamp ? time : NaN;
}

/** The name of an artifact's file. The relay runs on the core's image, so it has none of its own. */
export const fileName = (part, arch) => (arch ? `${part === 'relay' ? 'core' : part}-${arch}` : part === 'gateway' ? 'gateway-clients' : part) + '.tar.gz';
export const urlOf = (version, file) => `${RELEASES}download/v${version}/${file}`;
/** The release and the file an artifact's address names. */
export function placeOf({ url }) {
  const [release, file] = url.slice(`${RELEASES}download/`.length).split('/');
  return { release, file };
}

export const versionsOf = (list) => Object.fromEntries(PARTS.map((part) => [part, list.parts[part].version]));
/** The parts this update brings. The others are as an earlier one published them. */
export const newParts = (list) => PARTS.filter((part) => list.parts[part].version === list.version);
/** The files this update brings, by name. */
export function newFiles(list) {
  return new Map(newParts(list).flatMap((part) => list.parts[part].artifacts).map((a) => [placeOf(a).file, a]));
}

/** Throws, naming both parts, when one needs a newer version of another than the list has. */
export function checkNeeds(list) {
  const versions = versionsOf(list), missing = unmet(list, versions);
  if (missing.length) throw Error(missing.map((u) => `${u.part} needs ${u.needs} ${u.version}, and this update has ${u.needs} ${versions[u.needs]}`).join('; '));
}

/** The list, read as an instance does, if it is also whole: each part has all it ships, in its own release. `arches` are those a new part has to have. */
export function checkList(value, arches = ARCHES) {
  const list = readList(value), brought = newParts(list);
  for (const part of PARTS) {
    const entry = list.parts[part];
    if (channelOf(entry.version) !== list.channel) throw Error(`${part} ${entry.version} is not from the ${list.channel} channel`);
    const wanted = SHIPS[part].flatMap((kind) => (kind === 'files' ? [undefined] : brought.includes(part) ? arches : ARCHES)).map((arch) => urlOf(entry.version, fileName(part, arch)));
    const has = entry.artifacts.map((a) => (a.url === urlOf(entry.version, fileName(part, a.arch)) ? a.url : `another address, ${a.url}`));
    for (const url of wanted) if (!has.includes(url)) throw Error(`${part} ${entry.version} lacks ${url.split('/').at(-1)}`);
    if (has.length !== wanted.length) throw Error(`${part} ${entry.version} has ${has.find((url) => !wanted.includes(url)) ?? 'an artifact twice'}`);
  }
  if (brought.includes('relay') && !isDeepStrictEqual(list.parts.relay.artifacts, list.parts.core.artifacts)) throw Error('the relay is not on the image of the core');
  checkNeeds(list);
  return list;
}

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** What a release has to hold, by name: the files the update brings, as its list has them, and `more` files of `dir` as they are. */
export async function filesOf(dir, list, more) {
  const files = new Map([...newFiles(list)].map(([name, { bytes, sha256 }]) => [name, { path: path.join(dir, name), bytes, sha256 }]));
  for (const name of more) {
    const file = path.join(dir, name);
    files.set(name, { path: file, bytes: (await stat(file)).size, sha256: await sha256(file) });
  }
  return files;
}

/** Throws unless each file the update brings is in `dir` with the size and hash its list says. */
export async function hashFiles(dir, list) {
  for (const [name, a] of newFiles(list)) {
    const file = path.join(dir, name);
    if ((await stat(file)).size !== a.bytes || (await sha256(file)) !== a.sha256) throw Error(`${name} is not the file the list names`);
  }
}

/** Throws unless an instance could install each file the update brings. */
export async function openFiles(dir, list) {
  const tmp = await mkdtemp(path.join(tmpdir(), 'tubs-open-'));
  try {
    for (const [name, a] of newFiles(list)) {
      const file = path.join(dir, name);
      if (a.kind === 'files') await unpack(file, path.join(tmp, name));
      else if ((await readImage(file, a.tag)).config !== a.id) throw Error(`${name} holds another image than the list names`);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
