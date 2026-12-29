// The rule that keeps modules apart: a module imports its own files, Node and tubd/module, and the core never reaches into one.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { it } from 'node:test';
import { builtIn } from '../src/modules/index.ts';

const src = path.join(import.meta.dirname, '../src');
const modules = path.join(src, 'modules');

/** Every file under src/ with what it imports, also types and imports made while running. */
async function imports(): Promise<{ file: string; from: string[] }[]> {
  const files = (await readdir(src, { recursive: true })).filter((f) => f.endsWith('.ts'));
  return Promise.all(files.map(async (f) => {
    const text = await readFile(path.join(src, f), 'utf8');
    return { file: path.join(src, f), from: [...text.matchAll(/^\s*(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm)].map((m) => (m[1] ?? m[2] ?? m[3])!) };
  }));
}
/** The module folder a file is in, if it is in one. */
const homeOf = (file: string): string | undefined => {
  const rel = path.relative(modules, file);
  return rel.startsWith('..') || !rel.includes(path.sep) ? undefined : path.join(modules, rel.split(path.sep)[0]!);
};

it('a module imports only its own files, Node and tubd/module', async () => {
  const wrong: string[] = [], seen = new Set<string>();
  for (const { file, from } of await imports()) {
    const home = homeOf(file);
    if (!home) continue;
    seen.add(path.basename(home));
    for (const f of from) {
      const own = f.startsWith('.') && path.resolve(path.dirname(file), f).startsWith(home + path.sep);
      if (!own && !f.startsWith('node:') && f !== 'tubd/module') wrong.push(`${path.relative(src, file)} imports ${f}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual([...seen].sort(), builtIn.map((m) => m.id).sort(), 'every folder is a module in the list, under its id');
});

it('the core imports modules only through the list', async () => {
  const wrong: string[] = [];
  for (const { file, from } of await imports()) {
    if (homeOf(file) || file === path.join(modules, 'index.ts')) continue;
    for (const f of from) if (f.startsWith('.') && homeOf(path.resolve(path.dirname(file), f))) wrong.push(`${path.relative(src, file)} imports ${f}`);
  }
  assert.deepEqual(wrong, []);
});
