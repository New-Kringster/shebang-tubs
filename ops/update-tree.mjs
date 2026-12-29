// The source an update is built and checked from: committed files only, in folders of their own.
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { CORE_WEB, content, partFiles } from './parts.mjs';

/** The commit a checkout is at. Throws when it has changes beside it. */
export async function committed(sh, repo) {
  if ((await sh('git', ['-C', repo, 'status', '--porcelain'])).trim()) throw Error('the checkout has changes that are not committed');
  return (await sh('git', ['-C', repo, 'rev-parse', 'HEAD'])).trim();
}

/** The files of a commit, in the new folder `to`. */
export async function checkout(sh, repo, revision, to) {
  await mkdir(to, { recursive: true });
  // The modes git has, whatever the umask here: they go into what is built.
  await sh('git', ['-C', repo, '-c', 'tar.umask=0022', 'archive', '--format=tar', `--output=${to}.tar`, revision]);
  await sh('tar', ['-xpf', `${to}.tar`, '-C', to]);
  await rm(`${to}.tar`);
}

/** tubd's tests, and their helpers: those that name a file of the dashboard's own, or the others, which are for the core they were committed with. */
async function testFiles(tree, web) {
  const files = [];
  for (const entry of await readdir(path.join(tree, 'tubd/test'), { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = 'tubd/test/' + entry.name, text = await readFile(path.join(tree, file), 'utf8');
    if (/\bweb\//.test(CORE_WEB.reduce((left, name) => left.replaceAll('web/' + name, ''), text)) === web) files.push(file);
  }
  return files;
}

/**
 * Puts the parts an update leaves out back into `tree` as they were published. `kept` names them, each with the folder of
 * its published source. The core comes whole from one source, new or published: the gateway and the head are made of some
 * of its files too, and can be newer or older than the core they run beside, but tubd's tests are of the core.
 * `looks` is the source to take the dashboard's tests from, when the update has neither that nor the core.
 */
export async function keepParts(tree, kept, looks) {
  const core = new Set(await partFiles(kept.core ?? tree, 'core'));
  const filesOf = async (root, part) => (await partFiles(root, part)).filter((f) => part === 'core' || !core.has(f));
  const from = Object.entries(kept).map(([part, root]) => [root, (at) => filesOf(at, part)]);
  if (kept.core) from.push([kept.core, (at) => testFiles(at, false)]);
  if (looks) from.push([looks, (at) => testFiles(at, true)]);
  const gone = (await Promise.all(from.map(([, files]) => files(tree)))).flat();
  for (const file of gone) await rm(path.join(tree, file), { force: true });
  for (const [root, files] of from) for (const file of await files(root)) await cp(path.join(root, file), path.join(tree, file));
}

/** The files the core and another part are both made of that differ between two trees. */
export async function sharedChanges(a, b, part) {
  const [x, y] = await Promise.all([a, b].map(async (root) => {
    const core = new Set(await partFiles(root, 'core'));
    return new Map((await partFiles(root, part)).filter((f) => core.has(f)).map((f) => [f, content(root, f)]));
  }));
  return [...new Set([...x.keys(), ...y.keys()])].filter((f) => !x.has(f) || !y.has(f) || !x.get(f).equals(y.get(f))).sort();
}
