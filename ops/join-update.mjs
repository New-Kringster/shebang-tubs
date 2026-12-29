// Puts what build-update.mjs made on an amd64 and on an arm64 machine into one new folder with one list, for
// sign-update.mjs. Both must have built the same update.
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { command } from './command.mjs';
import { PARTS } from './parts.mjs';
import { PREVIOUS, UNSIGNED, checkList, hashFiles, newFiles, newParts, openFiles, placeOf } from './updates.mjs';

const archesOf = (list) => [...new Set(newParts(list).flatMap((part) => list.parts[part].artifacts).map((a) => a.arch).filter(Boolean))];

async function readRun(dir) {
  const value = JSON.parse(await readFile(path.join(dir, UNSIGNED), 'utf8'));
  const list = checkList(value, archesOf(value));
  return { dir, list, arches: archesOf(list), previous: await readFile(path.join(dir, PREVIOUS), 'utf8').catch(() => undefined) };
}

/** Throws unless two runs differ only in what each built and when. */
function checkSame(a, b) {
  const same = (what, x, y) => { if (!isDeepStrictEqual(x, y)) throw Error(`the two runs are of different updates: they differ in ${what}`); };
  for (const key of ['version', 'channel', 'revision']) same(key, a.list[key], b.list[key]);
  same('which parts they built', newParts(a.list), newParts(b.list));
  for (const part of PARTS) {
    const [x, y] = [a, b].map(({ list }) => (newParts(list).includes(part) ? { ...list.parts[part], artifacts: undefined } : list.parts[part]));
    same(`the hash of ${part}`, x.hash, y.hash);
    same(part, x, y);
  }
  same('the previous list', a.previous, b.previous);
}

export async function joinUpdate(out, dirs, { say = console.log } = {}) {
  if (dirs.length !== 2) throw Error('expected the folders of two runs');
  const [a, b] = await Promise.all(dirs.map(readRun));
  checkSame(a, b);
  const twice = a.arches.find((arch) => b.arches.includes(arch));
  if (twice) throw Error(`both runs are for ${twice}`);
  // What is for every machine is in both runs, and only one of the two can ship.
  for (const [name, x] of newFiles(a.list)) {
    if (!x.arch && !isDeepStrictEqual(x, newFiles(b.list).get(name))) throw Error(`${name} is not the same in both runs, though it is for every machine: build the update again on both`);
  }
  // The stricter of the two.
  const list = { ...a.list, expires: [a.list.expires, b.list.expires].sort()[0], parts: { ...a.list.parts } };
  const files = new Map([...newFiles(a.list).keys()].map((name) => [name, a.dir]));
  for (const part of newParts(list)) {
    const more = b.list.parts[part].artifacts.filter((x) => x.arch);
    for (const x of more) files.set(placeOf(x).file, b.dir);
    list.parts[part] = { ...list.parts[part], artifacts: [...list.parts[part].artifacts, ...more] };
  }
  checkList(list);

  await mkdir(out, { recursive: true });
  if ((await readdir(out)).length) throw Error(out + ' is not empty');
  try {
    for (const [name, dir] of files) await copyFile(path.join(dir, name), path.join(out, name));
    await hashFiles(out, list);
    await openFiles(out, list);
    if (a.previous !== undefined) await writeFile(path.join(out, PREVIOUS), a.previous);
    await writeFile(path.join(out, UNSIGNED), JSON.stringify(list, null, 2) + '\n');
  } catch (err) {
    for (const name of await readdir(out)) await rm(path.join(out, name));
    throw err;
  }
  say(`${list.version}: ${[...files.keys()].join(', ')}`);
  return list;
}

if (import.meta.main) await command(async ([out, ...dirs]) => {
  if (dirs.length !== 2) throw Error('usage: node ops/join-update.mjs FOLDER RUN RUN');
  await joinUpdate(out, dirs);
});
