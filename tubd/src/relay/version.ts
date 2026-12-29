// Which version of the relay a broker runs: a hash of its sources and of Node's
// version, not the name of its image. The broker runs on tubd's own image, which
// changes with every release, also when nothing of the relay did.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** What the broker is made of, from tubd's folder. ops/parts.test.mjs keeps it the same as the relay's part of an update. */
export const RELAY_FILES = ['package-lock.json', 'src/errors.ts', 'src/relay/client.ts', 'src/relay/forward.ts',
  'src/relay/server.ts', 'src/relay/share-policy.ts', 'src/tub-name.ts'];
/** The broker's label with the hash it was made from. One from an older tubd has none. */
export const RELAY_LABEL = 'tubs.relay';

/**
 * The hash of this tubd's relay. A new broker runs on the image this runs in, so on this Node: what faces the internet
 * there is Node's TLS, and a fix in it must reach a broker too.
 */
export async function relayHash(root = path.join(import.meta.dirname, '../..'), node = process.version): Promise<string> {
  const hash = createHash('sha256').update(`node:${node}:`);
  for (const file of RELAY_FILES) {
    let text = await readFile(path.join(root, file), 'utf8');
    if (file === 'package-lock.json') {
      // tubd's own version moves with every release, whether or not a dependency did.
      const { version: _, packages: { '': own, ...packages }, ...lock } = JSON.parse(text) as { version?: string; packages: Record<string, { version?: string }> };
      text = JSON.stringify({ ...lock, own: { ...own, version: undefined }, packages });
    }
    hash.update(`${file}:${Buffer.byteLength(text)}:`).update(text);
  }
  return hash.digest('hex');
}
