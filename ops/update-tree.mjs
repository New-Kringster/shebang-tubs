// The source an update is built and checked from: committed files only, in folders of their own.
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { CORE_WEB, PARTS, partFiles } from './parts.mjs';

/** The files of a commit, in the new folder `to`. */
export async function checkout(sh, repo, revision, to) {
  await mkdir(to, { recursive: true });
  await sh('git', ['-C', repo, 'archive', '--format=tar', `--output=${to}.tar`, revision]);
  await sh('tar', ['-xf', `${to}.tar`, '-C', to]);
  await rm(`${to}.tar`);
}

/** tubd's tests, and their helpers, that name no file of the dashboard's own: they are for the core they were committed with. */
async function coreTests(tree) {
  const files = [];
  for (const entry of await readdir(path.join(tree, 'tubd/test'), { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = 'tubd/test/' + entry.name, text = await readFile(path.join(tree, file), 'utf8');
    if (!/\bweb\//.test(CORE_WEB.reduce((left, name) => left.replaceAll('web/' + name, ''), text))) files.push(file);
  }
  return files;
}

/**
 * Puts the parts an update leaves out back into `tree` as they were published. `kept` names them, each with the
 * folder of its published source. A file that a part of the update is also made of stays as it is.
 */
export async function keepParts(tree, kept) {
  const staying = new Set();
  for (const part of PARTS) if (!Object.hasOwn(kept, part)) for (const file of await partFiles(tree, part)) staying.add(file);
  const filesOf = async (root, part) => [...await partFiles(root, part), ...part === 'core' ? await coreTests(root) : []].filter((f) => !staying.has(f));
  const all = Object.entries(kept);
  const gone = (await Promise.all(all.map(([part]) => filesOf(tree, part)))).flat();
  for (const file of gone) await rm(path.join(tree, file), { force: true });
  for (const [part, from] of all) for (const file of await filesOf(from, part)) await cp(path.join(from, file), path.join(tree, file));
}

/** The files both the dashboard and the core read that differ between two trees: these two parts can then only change together. */
export async function sharedChanges(a, b) {
  const changed = [];
  for (const name of CORE_WEB) {
    const file = 'tubd/web/' + name;
    const [x, y] = await Promise.all([a, b].map((root) => readFile(path.join(root, file)).catch(() => undefined)));
    if (!x || !y || !x.equals(y)) changed.push(file);
  }
  return changed;
}
