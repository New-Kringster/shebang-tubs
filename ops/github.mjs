// Updates on GitHub: the releases of the public repository, asked and changed through the `gh` program.
import { KEYS, RELEASES } from '../tubd/src/parts/keys.ts';
import { channelOf, isVersion, older } from '../tubd/src/parts/list.ts';
import { openCurrent } from './old-keys.mjs';
import { SIGNED, newParts, placeOf, sh } from './updates.mjs';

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

export const listReleases = async (ask) => JSON.parse(await release(ask, 'list', '--limit', '1000', '--json', 'tagName,isDraft,isPrerelease'));
export const downloadList = (ask, tag) => release(ask, 'download', tag, '--pattern', SIGNED, '--output', '-');

/** The list of a release as openCurrent gives it, with its `text`, or undefined when it has none. */
async function listOf(ask, at, channel, { keys = KEYS, old } = {}) {
  if (!at?.assets.some((a) => a.name === SIGNED && a.state === 'uploaded')) return undefined;
  const text = await downloadList(ask, at.tagName), list = openCurrent(text, channel, keys, old);
  if (at.tagName !== NIGHTLY && at.tagName !== `v${list.version}`) throw Error(`${at.tagName} has the list of ${list.version}`);
  return { list, text };
}

async function feedOf(ask, channel, how) {
  const at = await viewRelease(ask, channel === 'nightly' ? NIGHTLY : undefined);
  if (at?.isDraft) throw Error(`the ${NIGHTLY} release is a draft: make it public or remove it`);
  return listOf(ask, at, channel, how);
}
/** The list instances of a channel get now, as openCurrent gives it. Undefined when they get none, whatever the reason. */
export const feedList = async (...args) => (await feedOf(...args))?.list;

/**
 * The list an update has to be newer than, with its `text`: the one instances get, for which `feed` is true, or else that
 * of the newest public release that has one. Undefined only when the channel has no release at all.
 */
export async function current(ask, channel, how) {
  const feed = await feedOf(ask, channel, how);
  if (feed) return { ...feed, feed: true };
  const nightly = channel === 'nightly', version = (tag) => tag.slice(1);
  const tags = (await listReleases(ask)).filter((r) => !r.isDraft && r.isPrerelease === nightly).map((r) => r.tagName);
  const versions = tags.filter((tag) => tag[0] === 'v' && isVersion(version(tag)) && channelOf(version(tag)) === channel)
    .sort((a, b) => (older(version(a), version(b)) ? 1 : -1));
  for (const tag of versions) {
    const found = await listOf(ask, await viewRelease(ask, tag), channel, how);
    if (found) return { ...found, feed: false };
  }
  if (versions.length || tags.length && (!nightly || tags.includes(NIGHTLY))) {
    throw Error(`none of the ${channel} releases has a ${SIGNED}, so nobody can tell what is published: remove the releases that are not updates, or make them drafts`);
  }
  return undefined;
}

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

/**
 * Puts `files`, by name, each with its path, size and hash, into the draft of a list's release, and nothing else. Makes the
 * draft when there is none, and goes on from it when there is.
 */
export async function fillDraft(ask, list, files, say) {
  const tag = `v${list.version}`;
  if (!await viewRelease(ask, tag)) {
    await release(ask, 'create', tag, '--draft', '--target', list.revision, '--title', list.version, '--notes', `New: ${newParts(list).join(', ') || 'nothing, only a later expiry'}.`,
      ...(list.channel === 'stable' ? [] : ['--prerelease']));
  }
  /** The draft as it is now. Only a draft is ever changed here, and another run can make it public at any time. */
  const look = async () => {
    const draft = await viewRelease(ask, tag);
    if (!draft?.isDraft) throw Error(draft ? `${tag} is public already` : `GitHub has no draft of ${tag}`);
    return draft;
  };
  // Such as the unsigned list, or a file of an earlier try.
  const strays = (await look()).assets.filter((a) => !files.has(a.name));
  for (const { name } of strays) {
    await look();
    await release(ask, 'delete-asset', tag, name, '--yes');
  }
  for (const [name, file] of files) {
    if (isUp((await look()).assets.find((a) => a.name === name), file)) continue;
    say(`Uploading ${name}`);
    await release(ask, 'upload', tag, file.path, '--clobber');
  }
  const draft = await look();
  for (const [name, file] of files) if (!isUp(draft.assets.find((a) => a.name === name), file)) throw Error(`${name} did not arrive whole, so ${tag} stays a draft`);
  if (draft.assets.length !== files.size) throw Error(`${tag} has files that are not of this update, so it stays a draft`);
}
