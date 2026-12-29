// What the list of an update says before anything is built: its version, the parts it brings and what they are made
// from. It follows from the commit, the list published before and what was asked for, so a list that came from another
// machine can be checked against it (check-update.mjs).
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { channelOf, isVersion } from '../tubd/src/parts/list.ts';
import { PARTS, changedParts, partHash, partImages } from './parts.mjs';
import { checkNeeds, stampOf, stampTime, versionsOf } from './updates.mjs';

const DAY = 86_400_000;
/** How long a list may be installed from. */
export const LASTS = { stable: 90 * DAY, nightly: 14 * DAY };

export function versionFor(channel, base, stamp, now) {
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
export function choose(changed, asked, previous) {
  if (!asked) return changed;
  for (const part of asked) if (!PARTS.includes(part)) throw Error('no part named ' + part);
  if (!previous && asked.length < PARTS.length) throw Error('without a previous list there is nothing to keep, so the update takes every part');
  const chosen = changed.filter((part) => asked.includes(part));
  if (!chosen.length) throw Error(`nothing changed in ${asked.join(', ')} since ${previous.version}`);
  return chosen;
}

/** The list of an update of the source in `tree`, without the artifacts of its new parts, and which parts it brings and leaves. */
export async function describe(tree, { version, channel, revision, expires, previous, asked }) {
  const changed = await changedParts(tree, previous);
  const parts = choose(changed, asked, previous), left = changed.filter((part) => !parts.includes(part));
  if (parts.includes('relay') && !parts.includes('core')) {
    throw Error('the relay runs on the image of the core: relay needs core in the same update' + (changed.includes('core') ? '' : ', and nothing changed in core, so core needs a line in ops/rebuild.json too'));
  }

  const list = { target: 'tubs', format: 1, version, channel, revision, expires, parts: { ...previous?.parts } };
  for (const part of parts) list.parts[part] = { version, revision, hash: await partHash(tree, part), needs: {}, artifacts: [], images: partImages(tree, part) };
  const needs = await readNeeds(tree), versions = versionsOf(list);
  for (const part of parts) {
    for (const [name, need] of Object.entries(needs[part] ?? {})) {
      // A nightly comes before the version it leads to, and has what that version is needed for.
      list.parts[part].needs[name] = versions[name].startsWith(need + '-nightly.') ? versions[name] : need;
    }
  }
  if (parts.includes('dashboard')) list.parts.dashboard.needs.core = versions.core;
  checkNeeds(list);
  return { list, parts, left };
}
