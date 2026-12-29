// Checks an update that another machine built, before it is signed: apart from its artifacts, its list has to be what the
// commit of this checkout makes. What is inside the artifacts it can't tell.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { KEYS } from '../tubd/src/parts/keys.ts';
import { command } from './command.mjs';
import { openPublished } from './old-keys.mjs';
import { PARTS } from './parts.mjs';
import { LASTS, describe } from './update-list.mjs';
import { checkout, committed } from './update-tree.mjs';
import { PREVIOUS, UNSIGNED, checkList, newParts, sh as run } from './updates.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));

/** `version` and `asked`, the parts as they are typed, are what was asked for. The rest is for tests. */
export async function checkUpdate(dir, version, asked, { repo = REPO, keys = KEYS, old, sh = run, now = Date.now(), say = console.log } = {}) {
  const list = checkList(JSON.parse(await readFile(path.join(dir, UNSIGNED), 'utf8')));
  const { channel, revision, expires } = list;
  if (list.version !== version) throw Error(`this update is ${list.version}. Expected ${version}`);
  const here = await committed(sh, repo);
  if (revision !== here) throw Error(`this update was built from ${revision}. The checkout is at ${here}`);
  if (!(Date.parse(expires) > now && Date.parse(expires) <= now + LASTS[channel])) throw Error(`a ${channel} list created now can't remain valid until ${expires}`);
  const signed = await readFile(path.join(dir, PREVIOUS), 'utf8').catch((err) => { if (err.code !== 'ENOENT') throw err; });
  const previous = signed && checkList(openPublished(signed, channel, keys, old));

  const work = await mkdtemp(path.join(tmpdir(), 'tubs-check-'));
  try {
    const tree = path.join(work, 'head');
    await checkout(sh, repo, revision, tree);
    const own = await describe(tree, { version, channel, revision, expires, previous, asked: asked?.split(',') });
    const brings = newParts(list).join(', ') || 'nothing', wanted = own.parts.join(', ') || 'nothing';
    if (brings !== wanted) throw Error(`this update includes ${brings}. Expected ${wanted}`);
    for (const part of PARTS) {
      const [is, be] = [list, own.list].map(({ parts }) => (own.parts.includes(part) ? { ...parts[part], artifacts: undefined } : parts[part]));
      const wrong = Object.keys({ ...be, ...is }).filter((key) => !isDeepStrictEqual(is[key], be[key]));
      if (wrong.length) throw Error(`${part} differs from what this commit builds in these fields: ${wrong.join(', ')}`);
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  say(`The list for ${version} matches what ${revision} builds`);
  return list;
}

if (import.meta.main) await command(async (args) => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { parts: { type: 'string' } } });
  if (positionals.length !== 2) throw Error('usage: node ops/check-update.mjs FOLDER VERSION [--parts a,b]');
  await checkUpdate(...positionals, values.parts);
});
