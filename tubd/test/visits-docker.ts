// Counting turned off and on while somebody visits, against real Docker with a stand-in for the Cloudflare API: the
// address moves off tubd's Caddy and back, and every visit is answered. The visitor goes where the tunnel's routes
// say, and learns of new ones a second late, as cloudflared does. Run: node test/visits-docker.ts (about a minute).
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Cloudflare } from '../src/cloudflare.ts';
import { Edge } from '../src/edge.ts';
import { CADDY_IMAGE } from '../src/proxies.ts';
import { run } from '../src/run.ts';
import { Visits, type VisitCounter } from '../src/visits.ts';
import { fakeCloudflare } from './fakes.ts';

const CURL = 'curlimages/curl:8.11.1';
const docker = (...args: string[]) => run('docker', args);
const step = (s: string) => console.log(`- ${s}`);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-visits-docker-'));
const shared = path.join(root, 'visitor');
const cf = fakeCloudflare('token');
let visits: Visits;
const edge = new Edge(path.join(root, '.tubd'), { cloudflare: (t) => new Cloudflare(t, cf.fetchFn), front: () => visits.fronted, leaveMs: 4000 });
const route = { tub: 'notes', hostname: 'notes.example.com', port: 3000 };
visits = new Visits({ tubs: async () => [], clientAddress: async () => '', log: edge.trafficLog, settleMs: 200, reroute: () => edge.setRoutes([route]) });
const counter: VisitCounter = { traffic: true, route: async () => false, telemetry: async () => ({ tubs: 0, pageviews5m: 0, liveVisitors: 0, pageviews24h: 0, visitors24h: 0, requests24h: 0 }) };
const app = `visits-${process.pid}-app`, visitor = `visits-${process.pid}-visitor`;
const seen = async () => (await readFile(path.join(shared, 'seen'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => l.split(' ') as [string, string]);
const until = async (what: string, ok: () => Promise<boolean>) => {
  for (const end = Date.now() + 40_000; Date.now() < end; await pause(200)) if (await ok()) return;
  assert.fail(`waited in vain: ${what}`);
};
const where = async () => (await seen()).at(-1)?.[0];

try {
  await mkdir(shared, { recursive: true });
  await chmod(shared, 0o777);
  await mkdir(path.join(root, '.tubd'));
  await edge.init();
  await edge.enable('example.com', 'token');
  await docker('run', '-d', '--name', app, '--network', edge.network, '--network-alias', 'tub-notes', CADDY_IMAGE, 'caddy', 'respond', '--listen', ':3000', 'hello');
  const set = cf.s.ingress.set.bind(cf.s.ingress);
  cf.s.ingress.set = (id, rules) => {
    const to = rules.find((r) => r.hostname === route.hostname)?.service;
    if (to) setTimeout(() => void writeFile(path.join(shared, 'next'), to).then(() => rename(path.join(shared, 'next'), path.join(shared, 'to'))), 1000);
    return set(id, rules);
  };
  const stop = visits.attach(counter);
  visits.ready();
  await edge.setRoutes([route]);
  await docker('run', '-d', '--name', visitor, '--network', edge.network, '-v', `${shared}:/v`, '--entrypoint', 'sh', CURL, '-c',
    `while :; do t=$(cat /v/to 2>/dev/null) && echo "$t $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H 'Host: ${route.hostname}' "$t/")" >> /v/seen; sleep 0.1; done`);

  step('counting: visits go through tubd\'s Caddy');
  await until('visits through Caddy', async () => /-caddy:/.test(await where() ?? ''));
  await pause(2000);

  step('turned off: they go to the app, and Caddy is gone afterwards');
  await stop();
  await until('visits to the app', async () => await where() === 'http://tub-notes:3000');
  const caddy = `tubd-${edge.instanceId}-caddy`;
  await until('Caddy gone', async () => !(await docker('ps', '-a', '--filter', `name=${caddy}`, '--format', '{{.Names}}')).trim());
  await pause(1000);

  step('turned on: they go through Caddy again');
  visits.attach(counter);
  await until('visits through Caddy again', async () => /-caddy:/.test(await where() ?? ''));
  await pause(2000);

  const all = await seen();
  const failed = all.filter(([, code]) => code !== '200');
  console.log(`${all.length} visits, ${failed.length} failed`, failed.slice(0, 5).map((f) => f.join(' ')));
  assert.equal(failed.length, 0);
  assert.ok((await docker('run', '--rm', '--network=none', '-v', `${path.dirname(edge.trafficLog)}:/logs:ro`, '--entrypoint', 'cat', CADDY_IMAGE, '/logs/access.log')).includes(route.hostname), 'Caddy logged them');
  console.log('Every visit was answered while counting was turned off and on.');
} finally {
  await docker('rm', '-f', app, visitor).catch(() => undefined);
  await edge.disable().catch((e: Error) => console.error(e.message));
  await docker('network', 'rm', edge.network).catch(() => undefined);
  // Caddy and the visitor wrote files there as other users.
  await docker('run', '--rm', '--network=none', '-v', `${root}:/work`, '--entrypoint', 'chown', CADDY_IMAGE, '-Rh', String(process.getuid!()), '/work').catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
