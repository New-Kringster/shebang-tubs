// Makes the wording tub's folder from this checkout: tubd's package, source
// and dashboard, the stand-in tubd and its screens, the editor, and the tub's
// own files from ./tub. Then deploy it like any tub:
//
//   node test/ui/wording/pack.ts /tmp/wording
//   npx shebang-tubs deploy /tmp/wording --wait
//
// Pack and deploy again after changing the dashboard; the edits in the
// tub's data/ stay.
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from '../../../src/actions/catalog/index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TUBD = path.join(HERE, '../../..');
const out = process.argv[2];
if (!out) {
  console.error('usage: node test/ui/wording/pack.ts <folder>');
  process.exit(2);
}
const to = path.resolve(out);
await rm(to, { recursive: true, force: true });
await mkdir(path.join(to, 'test/ui/wording'), { recursive: true });
const copy = (from: string, into: string) => cp(path.join(TUBD, from), path.join(to, into), { recursive: true });
await copy('package.json', 'package.json');
await copy('package-lock.json', 'package-lock.json');
await copy('src', 'src');
await copy('web', 'web');
// The mock reads the template catalogue at runtime. Include its licence and notices.
await copy('templates', 'templates');
for (const f of ['mock.ts', 'screens.ts', 'actions-0.67.0.txt']) await copy(`test/ui/${f}`, `test/ui/${f}`);
// The mock tells what an older Tubs is missing by today's actions, and their code reads the rest of the repo.
await writeFile(path.join(to, 'test/ui/actions-today.txt'), registry.actions.map((a) => `${a.method} ${a.path}\n`).join(''));
for (const f of ['server.ts', 'editor.js', 'editor.css']) await copy(`test/ui/wording/${f}`, `test/ui/wording/${f}`);
for (const f of ['tub.yaml', 'compose.yaml', 'Dockerfile']) await cp(path.join(HERE, 'tub', f), path.join(to, f));
console.log(`the wording tub is in ${to}`);
