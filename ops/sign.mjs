// Run in release CI, never on the controller. Read a private signing key from a protected file.
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { sign, createHash, createPrivateKey } from 'node:crypto';
import { read, releaseChannel, channelLabel } from './releases.mjs';
const [spec,keyFile,output,artifact] = process.argv.slice(2);
const data = await read(spec);
data.channel ??= 'stable';
data.label = channelLabel(releaseChannel(data));
const key = createPrivateKey(await readFile(keyFile));
if (key.asymmetricKeyType !== 'ed25519') throw Error('expected Ed25519');
if (!data.target || !data.version || !(Date.parse(data.expires)>Date.now())) throw Error('missing target, version or expiry');
if (data.target === 'tubd') {
  if (!data.image) throw Error('missing daemon image digest');
  if (artifact) {
    if (!/^sha256:[a-f0-9]{64}$/.test(data.image)) throw Error('archive requires image ID');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(artifact)) hash.update(chunk);
    data.archiveSha256 = hash.digest('hex');
  }
} else {
  if (!data.bundle || !artifact) throw Error('missing bundle location or artifact');
  data.sha256 = createHash('sha256').update(await readFile(artifact)).digest('hex');
}
const body = Buffer.from(JSON.stringify(data));
await writeFile(output,body);
await writeFile(output+'.sig',sign(null,body,key));
