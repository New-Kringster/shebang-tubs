// Makes the key that signs a channel's updates. The private half goes into a new file that only you can read, and the
// public half, which belongs in tubd/src/parts/keys.ts, is all that is printed.
import { generateKeyPairSync } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { command } from './command.mjs';

export async function makeKey(channel, file) {
  if (channel !== 'stable' && channel !== 'nightly') throw Error('expected stable or nightly, not ' + channel);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  // wx: a key that is lost can't be made again, so nothing is overwritten.
  await writeFile(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  return publicKey.export({ type: 'spki', format: 'pem' });
}

if (import.meta.main) await command(async ([channel, file, more]) => {
  if (!file || more) throw Error('usage: node ops/make-key.mjs stable|nightly FILE');
  process.stdout.write(await makeKey(channel, file));
});
