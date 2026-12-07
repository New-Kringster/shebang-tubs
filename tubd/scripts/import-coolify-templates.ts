// Converts Coolify's service templates into tubd's catalogue,
// templates/coolify.json. Reads the YAML files as data; nothing in them runs.
// Run: node scripts/import-coolify-templates.ts <coolify checkout> [out]
// and keep templates/NOTICE in step with the commit it names.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from '../src/run.ts';
import { convertCoolify, type Skipped, type Template } from '../src/templates.ts';

const [repo, out = path.join(import.meta.dirname, '..', 'templates', 'coolify.json')] = process.argv.slice(2);
if (!repo) {
  console.error('usage: node scripts/import-coolify-templates.ts <coolify checkout> [out]');
  process.exit(2);
}
const commit = (await run('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'])).trim();
const dir = path.join(repo, 'templates', 'compose');
const templates: Template[] = [];
const skipped: Skipped[] = [];
for (const f of (await readdir(dir)).filter((x) => /\.ya?ml$/.test(x)).sort()) {
  const slug = f.replace(/\.ya?ml$/, '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const r = convertCoolify(slug, await readFile(path.join(dir, f), 'utf8'), `coolify@${commit}/templates/compose/${f}`);
  if ('files' in r) templates.push(r);
  else skipped.push(r);
}
await writeFile(out, JSON.stringify({ from: `https://github.com/coollabsio/coolify/tree/${commit}/templates/compose`, commit, templates, skipped }) + '\n');
console.log(`${templates.length} templates, ${skipped.length} skipped`);
const why = new Map<string, number>();
for (const s of skipped) {
  const k = s.why.replace(/^[\w-]+ (mounts|uses|writes)/, 'a service $1').replace(/, .*/, '').replace(/SERVICE_\w+/, 'SERVICE_…');
  why.set(k, (why.get(k) ?? 0) + 1);
}
for (const [k, n] of [...why].sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${k}`);
