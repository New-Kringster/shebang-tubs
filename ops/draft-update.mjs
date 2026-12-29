// Puts a stable update that nobody has signed yet into a draft on GitHub, for its owner to download, sign and publish.
// A draft is seen only by those who can write to the repository, and no instance looks at one.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { command } from './command.mjs';
import { fillDraft, gh } from './github.mjs';
import { PREVIOUS, UNSIGNED, checkList, filesOf, hashFiles } from './updates.mjs';

/** `ask` is for tests. */
export async function draftUpdate(dir, { ask = gh, say = console.log } = {}) {
  const list = checkList(JSON.parse(await readFile(path.join(dir, UNSIGNED), 'utf8')));
  if (list.channel !== 'stable') throw Error(`only a stable update waits as a draft, and this is ${list.version}`);
  await hashFiles(dir, list);
  await fillDraft(ask, list, await filesOf(dir, list, [UNSIGNED, ...(existsSync(path.join(dir, PREVIOUS)) ? [PREVIOUS] : [])]), say);
  say(`${list.version} is a draft, and waits for its signature`);
}

if (import.meta.main) await command(async ([dir, more]) => {
  if (!dir || more) throw Error('usage: node ops/draft-update.mjs FOLDER');
  await draftUpdate(dir);
});
