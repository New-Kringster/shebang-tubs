// Signs the list of an update, after checking again every file it brings. The private key is read here only, from a
// file nobody else can read, and is never printed or handed to another program.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { open, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { KEYS } from '../tubd/src/parts/keys.ts';
import { openList } from '../tubd/src/parts/list.ts';
import { command } from './command.mjs';
import { openPublished } from './old-keys.mjs';
import { PARTS } from './parts.mjs';
import { PREVIOUS, SIGNED, UNSIGNED, checkList, hashFiles, newParts, openFiles } from './updates.mjs';

async function readKey(file) {
  // Without its name: whoever gives the key itself by mistake must not see it in a log.
  const handle = await open(file, 'r').catch((err) => { throw Error(`the key file can't be opened (${err.code})`); });
  try {
    const { mode, uid } = await handle.stat();
    if (mode & 0o077 || uid !== process.getuid()) throw Error(`others can read ${file}: make it yours alone with chmod 600`);
    let key;
    try { key = createPrivateKey(await handle.readFile()); } catch { throw Error(`${file} holds no private key`); }
    if (key.asymmetricKeyType !== 'ed25519') throw Error(`${file} is not an Ed25519 key`);
    return key;
  } finally {
    await handle.close();
  }
}

/** Parts kept from an earlier update aren't here to be hashed, so they must be as a list signed for this channel has them. */
async function checkKept(dir, list, keys, old) {
  const kept = PARTS.filter((part) => !newParts(list).includes(part));
  if (!kept.length) return;
  const previous = openPublished(await readFile(path.join(dir, PREVIOUS), 'utf8'), list.channel, keys, old);
  for (const part of kept) if (!isDeepStrictEqual(list.parts[part], previous.parts[part])) throw Error(`${part} is not as ${previous.version} published it`);
}

/** `keys` and `old` are for tests. */
export async function signUpdate(dir, keyFile, { keys = KEYS, old, now = Date.now(), say = console.log } = {}) {
  // Without its name, like the key file's: the two are easily swapped.
  if (!(await stat(dir).catch(() => undefined))?.isDirectory()) throw Error('the first argument is not a folder: it takes the folder of the update, and then the key file');
  const list = checkList(JSON.parse(await readFile(path.join(dir, UNSIGNED), 'utf8')));
  await checkKept(dir, list, keys, old);
  await hashFiles(dir, list);
  const key = await readKey(keyFile);
  const own = createPublicKey(key), pem = own.export({ type: 'spki', format: 'pem' });
  if (!keys[list.channel]) say(`tubd/src/parts/keys.ts has no ${list.channel} key, so no instance can open this list yet`);
  else if (!createPublicKey(keys[list.channel]).equals(own)) throw Error(`this is not the ${list.channel} key that instances have`);
  const body = JSON.stringify(list);
  const signed = JSON.stringify({ body, sig: sign(null, Buffer.from(body), key).toString('base64') });
  const opened = openList(signed, list.channel, { [list.channel]: pem }, now);
  if (!isDeepStrictEqual(opened, list)) throw Error('the signed list says something else');
  await openFiles(dir, opened);
  const file = path.join(dir, SIGNED);
  await writeFile(file + '.next', signed);
  await rename(file + '.next', file);
  say(`Signed ${list.version}, good until ${list.expires}`);
  return opened;
}

if (import.meta.main) await command(async ([dir, keyFile, more]) => {
  if (!keyFile || more) throw Error('usage: node ops/sign-update.mjs FOLDER KEY_FILE');
  await signUpdate(dir, keyFile);
});
