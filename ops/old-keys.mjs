// Lists that were published before a channel's key was replaced. The new key can't check them, so ops/old-keys.json names
// the old key and the one list it is still good for, by its hash. Nothing that is signed or published anew is opened here.
// Review a change to that file as carefully as one to tubd/src/parts/keys.ts: it says whose lists are followed. The key in
// it can be in the wrong hands. `leaked` says so, and then nothing of the list counts but its version, because whoever has
// the key could have put anything into the rest, and into the files it names.
import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openList } from '../tubd/src/parts/list.ts';

const FILE = new URL('old-keys.json', import.meta.url);
const pem = (key) => `-----BEGIN PUBLIC KEY-----\n${key}\n-----END PUBLIC KEY-----\n`;

function isKey(key) {
  try { return createPublicKey(pem(key)).asymmetricKeyType === 'ed25519'; } catch { return false; }
}

/** By channel: the public key instances had before, as the middle line keys.ts had, the sha256 of the last tubs.signed.json signed with it, and whether it leaked. */
export function readOldKeys(file = FILE) {
  const all = JSON.parse(readFileSync(file, 'utf8'));
  if (!all || typeof all !== 'object' || Array.isArray(all)) throw Error('ops/old-keys.json is not an object');
  for (const [channel, old] of Object.entries(all)) {
    if (channel !== 'stable' && channel !== 'nightly') throw Error(`no channel named ${channel}, in ops/old-keys.json`);
    if (typeof old?.leaked !== 'boolean') throw Error(`${channel} in ops/old-keys.json has to say whether the key leaked: "leaked": true or false`);
    if (Object.keys(old).sort().join() !== 'key,leaked,sha256' || !isKey(old.key) || !/^[0-9a-f]{64}$/.test(old.sha256)) {
      throw Error(`${channel} in ops/old-keys.json needs a key, the middle line of the old public key, a sha256, of the last list signed with it, and leaked, and no more`);
    }
  }
  return all;
}

/** What a published list is to be compared with: the list, or only `{ version, leaked: true }` when its key leaked. Opened as an instance does, except that it may have expired. */
export function openCurrent(text, channel, keys, old = readOldKeys()) {
  const before = Object.hasOwn(old, channel) && createHash('sha256').update(text).digest('hex') === old[channel].sha256 ? old[channel] : undefined;
  const list = openList(text, channel, before ? { ...keys, [channel]: pem(before.key) } : keys, 0);
  return before?.leaked ? { version: list.version, leaked: true } : list;
}

/** A published list that parts can be kept from. */
export function openPublished(text, channel, keys, old) {
  const list = openCurrent(text, channel, keys, old);
  if (list.leaked) throw Error(`the ${channel} key that signed the list of ${list.version} leaked, so no part of it can be kept: build every part new, without --previous`);
  return list;
}
