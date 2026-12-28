// Updates on GitHub: the releases of the public repository, asked and changed through the `gh` program.
import { KEYS, RELEASES } from '../tubd/src/parts/keys.ts';
import { openList } from '../tubd/src/parts/list.ts';
import { SIGNED, placeOf, sh } from './updates.mjs';

const { host, pathname } = new URL(RELEASES);
// With its host, or gh would take the one its environment names.
const REPO = [host, ...pathname.split('/').slice(1, 3)].join('/');
/** The one release that changes: its list is what nightly instances ask for. */
export const NIGHTLY = 'nightly';

export const gh = (args) => sh('gh', args);
/** `gh release` something. It always names the repository: the folder it runs in can belong to another. */
export const release = (ask, action, ...args) => ask(['release', action, ...args, '--repo', REPO]);

/** The release under this tag, a draft too, or the latest stable one without a tag. Undefined when there is none. */
export async function viewRelease(ask, tag) {
  try {
    return JSON.parse(await release(ask, 'view', ...(tag ? [tag] : []), '--json', 'tagName,isDraft,isPrerelease,assets'));
  } catch (err) {
    // Any other failure doesn't mean that it isn't there.
    if (/release not found/i.test(err.message)) return undefined;
    throw err;
  }
}

/** Whether a release's asset has arrived whole and is the file with this size and hash. */
export const isUp = (asset, { bytes, sha256 }) => asset?.state === 'uploaded' && asset.size === bytes && (!asset.digest || asset.digest === 'sha256:' + sha256);

/** The list instances of a channel get now, opened as they open it, except that it may have expired. Undefined when nothing was published yet. */
export async function currentList(ask, channel, keys = KEYS) {
  const at = await viewRelease(ask, channel === 'nightly' ? NIGHTLY : undefined);
  if (!at?.assets.some((a) => a.name === SIGNED)) return undefined;
  return openList(await downloadList(ask, at.tagName), channel, keys, 0);
}
export const downloadList = (ask, tag) => release(ask, 'download', tag, '--pattern', SIGNED, '--output', '-');

/** Throws unless each of these artifacts can be downloaded by anyone. */
export async function checkPublic(ask, artifacts) {
  const releases = new Map();
  for (const a of artifacts) {
    const { release: tag, file } = placeOf(a);
    if (!releases.has(tag)) releases.set(tag, await viewRelease(ask, tag));
    const at = releases.get(tag);
    if (!at || at.isDraft || !isUp(at.assets.find((x) => x.name === file), a)) throw Error(`${file} of ${tag} is not public as the list has it`);
  }
}
