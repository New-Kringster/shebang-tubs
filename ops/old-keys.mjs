// Lists that were published before a channel's key was replaced. The new key can't check them, so ops/old-keys.json names
// the old key and the one list it is still good for, by its hash. Nothing that is signed or published anew is opened here.
import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openList } from '../tubd/src/parts/list.ts';

const FILE = new URL('old-keys.json', import.meta.url);
const pem = (key) => `-----BEGIN PUBLIC KEY-----\n${key}\n-----END PUBLIC KEY-----\n`;

function isKey(key) {
  try { return createPublicKey(pem(key)).asymmetricKeyType === 'ed25519'; } catch { return false; }
}

/** By channel, the public key instances had before, as keys.ts had its middle line, and the sha256 of the last tubs.signed.json signed with it. */
export function readOldKeys(file = FILE) {
  const all = JSON.parse(readFileSync(file, 'utf8'));
  if (!all || typeof all !== 'object' || Array.isArray(all)) throw Error('ops/old-keys.json is not an object');
  for (const [channel, old] of Object.entries(all)) {
    if (channel !== 'stable' && channel !== 'nightly') throw Error(`no channel named ${channel}, in ops/old-keys.json`);
    if (Object.keys(old ?? {}).sort().join() !== 'key,sha256' || !isKey(old.key) || !/^[0-9a-f]{64}$/.test(old.sha256)) {
      throw Error(`${channel} in ops/old-keys.json needs a key, the middle line of the old public key, and a sha256, of the last list signed with it`);
    }
  }
  return all;
}

/** A list that is published already, opened as an instance does, except that it may have expired. */
export function openPublished(text, channel, keys, old = readOldKeys()) {
  const before = Object.hasOwn(old, channel) && createHash('sha256').update(text).digest('hex') === old[channel].sha256;
  return openList(text, channel, before ? { ...keys, [channel]: pem(old[channel].key) } : keys, 0);
}
