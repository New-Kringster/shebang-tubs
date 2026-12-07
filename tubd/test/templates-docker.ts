// App templates against real Docker: a few of the converted Coolify templates,
// each deployed as a new tub and waited on until healthy, then answering over
// HTTP. One plain app, one with a database and generated secrets, one with a
// config file that arrived as inline content, and one with both and a cache.
// Run: node test/templates-docker.ts (needs Docker and the network for the
// images; several minutes the first time).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setProjectPrefix } from '../src/override.ts';
import { TubStore } from '../src/store.ts';
import { Templates } from '../src/templates.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-templates-docker-'));
setProjectPrefix('tubdtest-');
await mkdir(path.join(root, '.tubd'), { recursive: true });
const templates = new Templates(path.join(import.meta.dirname, '..', 'templates', 'coolify.json'), path.join(root, '.tubd'));
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21800, 21819], templates });
const made: string[] = [];
const only = process.argv.slice(2);
const cases = [
  { slug: 'it-tools', path: '/' },
  { slug: 'miniflux', path: '/healthcheck' },
  { slug: 'glance', path: '/' },
  { slug: 'searxng', path: '/healthz' },
].filter((c) => !only.length || only.includes(c.slug));
const results: string[] = [];

try {
  await store.init();
  for (const c of cases) {
    console.log(`- ${c.slug}`);
    const r = await store.deployTemplate(c.slug, { by: 'agent', wait: true });
    made.push(r.name);
    if (r.health?.state !== 'healthy') {
      results.push(`${c.slug}: ${r.health?.state} ${r.health?.reason ?? ''} ${r.health?.logs?.slice(-600) ?? ''}`);
      continue;
    }
    let status = 0;
    for (let i = 0; i < 60 && status !== 200; i++) {
      status = await fetch(`http://localhost:${r.port}${c.path}`).then((x) => x.status, () => 0);
      if (status !== 200) await new Promise((res) => setTimeout(res, 1000));
    }
    const env = await readFile(path.join(root, 'tubs', r.name, '.env'), 'utf8');
    const listed = (await store.templateList(c.slug)).find((t) => t.slug === c.slug);
    results.push(`${c.slug}: healthy, HTTP ${status}, tested=${!!listed?.tested}, .env keys=${env.split('\n').filter(Boolean).length}`);
    assert.equal(status, 200, `${c.slug} answers`);
    assert.ok(listed?.tested, `${c.slug} is marked tested`);
  }
  console.log(results.join('\n'));
  assert.ok(results.every((r) => r.includes('healthy, HTTP 200')), results.join('\n'));
  console.log('ok');
} catch (err) {
  console.log(results.join('\n'));
  throw err;
} finally {
  for (const n of made) await store.remove(n).catch((e: Error) => console.error(`${n}: ${e.message}`));
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
