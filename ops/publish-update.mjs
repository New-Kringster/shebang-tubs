// Publishes a signed update on GitHub. Everything goes into a draft, which nobody else can see, and becomes public
// only when all of it is there. A file that is public is never replaced. The one thing that moves is the list on the
// `nightly` release, last. Run it again after a failure and it goes on from the draft.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { KEYS } from '../tubd/src/parts/keys.ts';
import { older, openList } from '../tubd/src/parts/list.ts';
import { command } from './command.mjs';
import { PARTS } from './parts.mjs';
import { NIGHTLY, checkPublic, current, downloadList, feedList, fillDraft, gh, release, viewRelease } from './github.mjs';
import { cleanNightlies } from './nightlies.mjs';
import { SIGNED, checkList, filesOf, hashFiles, newParts, openFiles } from './updates.mjs';

const artifactsOf = (list, parts) => parts.flatMap((part) => list.parts[part].artifacts);
const size = (bytes) => (bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} kB` : `${Math.round(bytes / 1e6)} MB`);

/** Throws when the current list is no older, or has another entry for a part this one kept: publishing would then undo an update. */
function checkFollows(list, current) {
  // The same list is there when another run of this update was faster, or when only the nightly feed was lost.
  if (current && isDeepStrictEqual(list, current)) return;
  if (current && !older(current.version, list.version)) throw Error(`${list.version} is not newer than ${current.version}, which is published`);
  const kept = PARTS.filter((part) => !newParts(list).includes(part));
  if (kept.length && (!current || current.leaked)) {
    throw Error(`${kept[0]} is of ${list.parts[kept[0]].version}, but there is no current list to keep it from, or its key leaked: build every part new, without --previous`);
  }
  const stale = kept.find((part) => !isDeepStrictEqual(list.parts[part], current.parts[part]));
  if (stale) throw Error(`${stale} is not as ${current.version} published it: build this update again with that list as --previous`);
}

/** Uploads what the draft lacks and makes it public. `follow` throws when a newer update came out meanwhile. */
async function publishRelease(ask, list, files, { follow, say }) {
  await fillDraft(ask, list, files, say);
  await follow();
  // The draft can be of an earlier try, from another commit.
  await release(ask, 'edit', `v${list.version}`, '--draft=false', '--target', list.revision, ...(list.channel === 'stable' ? ['--prerelease=false', '--latest'] : ['--prerelease']));
}

/** Gives nightly instances this list. */
async function moveNightly(ask, dir, list, signed) {
  const file = path.join(dir, SIGNED), at = await viewRelease(ask, NIGHTLY);
  if (at) await release(ask, 'upload', NIGHTLY, file, '--clobber');
  else await release(ask, 'create', NIGHTLY, file, '--prerelease', '--latest=false', '--target', list.revision, '--title', 'Nightly', '--notes', 'The list of the newest nightly, which instances on that channel check.');
  if (await downloadList(ask, NIGHTLY) !== signed) throw Error('GitHub does not give the new nightly list back as it was sent');
}

/** `typed` is the version as the person publishing it wrote it. `keys`, `old` and `ask` are for tests. */
export async function publishUpdate(dir, typed, { keys = KEYS, old, ask = gh, now = Date.now(), say = console.log } = {}) {
  const signed = await readFile(path.join(dir, SIGNED), 'utf8');
  // Only to know which key to ask for. openList refuses a list of another channel than its key's.
  const { channel } = JSON.parse(JSON.parse(signed).body);
  if (channel !== 'stable' && channel !== 'nightly') throw Error('the list has a wrong channel');
  const list = checkList(openList(signed, channel, keys, now)), tag = `v${list.version}`, brought = newParts(list);
  await hashFiles(dir, list);
  await openFiles(dir, list);
  const files = await filesOf(dir, list, [SIGNED]);

  say(`This makes ${list.version} public, for every instance on the ${channel} channel:`);
  say(`  new parts: ${brought.join(', ') || 'none'}`);
  for (const [name, { bytes }] of files) say(`  ${name}, ${size(bytes)}`);
  if (typed === undefined ? channel === 'stable' : typed !== list.version) throw Error(`nothing was published: to publish it, write its version after the folder: ${list.version}`);

  const feed = await feedList(ask, channel, { keys, old });
  const there = await viewRelease(ask, tag);
  if (there && !there.isDraft) {
    // A nightly that was cut off after its release: all that is left to do is move the list. Its public files stay as they are.
    const unfinished = channel === 'nightly' && feed?.version !== list.version && there.assets.some((a) => a.name === SIGNED) && await downloadList(ask, tag) === signed;
    if (!unfinished) throw Error(`${tag} is public already, and what is public is never replaced`);
  }
  const follow = async () => checkFollows(list, (await current(ask, channel, { keys, old }))?.list);
  await follow();
  await checkPublic(ask, artifactsOf(list, PARTS.filter((part) => !brought.includes(part))));
  if (!there || there.isDraft) await publishRelease(ask, list, files, { follow, say });
  await checkPublic(ask, artifactsOf(list, PARTS));
  if (channel === 'stable' && (await viewRelease(ask))?.tagName !== tag) throw Error(`${tag} is public, but GitHub gives another release as the latest`);
  if (channel === 'nightly') {
    await follow();
    await moveNightly(ask, dir, list, signed);
  }
  say(`${list.version} is public`);
  // The update is out by now, whatever comes of this, and the next nightly tries again.
  if (channel === 'nightly') await cleanNightlies(ask, { keys, old, now, say }).catch((err) => say(`Old nightlies were left: ${err.message}`));
}

if (import.meta.main) await command(async ([dir, version, more]) => {
  if (!dir || more) throw Error('usage: node ops/publish-update.mjs FOLDER [VERSION], which a stable update needs');
  await publishUpdate(dir, version);
});
