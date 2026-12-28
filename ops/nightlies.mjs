// Removes old nightlies from GitHub. A part that didn't change is still downloaded from the nightly that brought it,
// however old, so what the current list points to stays.
import { KEYS } from '../tubd/src/parts/keys.ts';
import { channelOf, isVersion } from '../tubd/src/parts/list.ts';
import { PARTS } from './parts.mjs';
import { currentList, release } from './github.mjs';
import { placeOf, stampTime } from './updates.mjs';

const KEPT = 14 * 86_400_000;

export async function cleanNightlies(ask, { keys = KEYS, now = Date.now(), say = console.log } = {}) {
  // Throws when its signature is wrong: then nobody can tell what is still used.
  const list = await currentList(ask, 'nightly', keys);
  if (!list) throw Error('there is no current nightly list, so no nightly is removed');
  const used = new Set([`v${list.version}`, ...PARTS.flatMap((part) => list.parts[part].artifacts).map((a) => placeOf(a).release)]);
  for (const { tagName, isDraft, isPrerelease } of JSON.parse(await release(ask, 'list', '--limit', '1000', '--json', 'tagName,isDraft,isPrerelease'))) {
    const version = tagName.slice(1);
    if (tagName !== `v${version}` || !isPrerelease || !isVersion(version) || channelOf(version) !== 'nightly' || used.has(tagName)) continue;
    // NaN, for a stamp that is no time, is never old.
    if (!(now - stampTime(version.split('-nightly.')[1]) > KEPT)) continue;
    // A draft has no tag yet.
    await release(ask, 'delete', tagName, '--yes', ...(isDraft ? [] : ['--cleanup-tag']));
    say(`Removed ${tagName}`);
  }
}
