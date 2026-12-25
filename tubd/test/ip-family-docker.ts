// Isolated end-to-end check for private IPv6, published IPv4 and changing address families.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Checks } from '../src/check.ts';
import { TubStore } from '../src/store.ts';
import { Subnets } from '../src/subnets.ts';
import { PROJECT_PREFIX } from '../src/override.ts';
import { run } from '../src/run.ts';

const root = await mkdtemp(path.join(tmpdir(), 'tub-ip-'));
const name = 'iptest' + randomBytes(4).toString('hex');
const project = PROJECT_PREFIX + name;
const docker = (args: string[]) => run('docker', args);
const subnets = new Subnets({ stateDir: path.join(root, '.tubd'), docker, hostRoutes: async () => [] });
const store = new TubStore({ dir: root, hostAddress: '127.0.0.1', portRange: [24200, 24299], subnets });
async function deploy(mode: string) {
  await writeFile(path.join(root, 'tub.yaml'), `name: ${name}\nnetwork: ${mode}\npublic: {service: web, port: 80}\n`);
  await writeFile(path.join(root, 'compose.yaml'), `services:
  web:
    image: nginx:alpine
    pull_policy: never
    # Deliberately serve the LAN port on IPv4 only.
    entrypoint: ["nginx", "-g", "daemon off;", "-c", "/etc/nginx/test.conf"]
    volumes: ["./test.conf:/etc/nginx/test.conf:ro"]
  worker:
    image: nginx:alpine
    pull_policy: never
    ${mode === 'ipv6' ? 'x-tubs: { network: dual }' : ''}
  backend:
    image: nginx:alpine
    pull_policy: never
`);
  await writeFile(path.join(root, 'test.conf'), 'events {} http { server { listen 0.0.0.0:80; location / { default_type text/html; return 200 "<html lang=en>ok</html>"; } } }');
  const zip = path.join(root, mode + '.zip');
  await run('7z', ['a', '-tzip', zip, 'compose.yaml', 'tub.yaml', 'test.conf'], { cwd: root });
  const result = await store.deploy(name, zip);
  const net = async (svc: string): Promise<Record<string, { IPAddress: string; GlobalIPv6Address: string }>> => JSON.parse(await docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', project + '-' + svc + '-1']));
  const backend = await net('backend');
  const addresses = backend[project + '_default'];
  assert.equal(!!addresses.IPAddress, mode !== 'ipv6');
  assert.equal(!!addresses.GlobalIPv6Address, mode !== 'ipv4');
  assert.equal(Object.keys(backend).length, 1);
  const bridges = await docker(['network', 'ls', '--filter', 'label=tubd.ipv4-compat=' + project, '-q']);
  const worker = await net('worker');
  assert.equal(Object.keys(worker).length, mode === 'ipv6' ? 2 : 1);
  assert.ok(Object.values(worker).some(n => n.IPAddress));
  const ids = bridges.trim().split(/\s+/).filter(Boolean);
  assert.equal(ids.length, mode === 'ipv6' ? 2 : 0);
  for (const id of ids) assert.match(await docker(['network', 'inspect', '-f', '{{(index .IPAM.Config 0).Subnet}}', id]), /\/29/);
  assert.ok(Object.values(await net('web')).some(n => n.IPAddress));
  assert.equal((await fetch(result.url!)).status, 200);
  const target = await store.checkTarget(name);
  if (mode === 'ipv6') {
    const address = (await net('web'))[project + '_tubd-v4-web']!.IPAddress;
    assert.equal(target.base, `http://${address}:80`);
    assert.equal(target.network, project + '_tubd-v4-web');
    const info = await store.get(name);
    assert.equal(info.network, mode);
    assert.match(info.subnets!['tubd-v4-web']!, /\/29$/);
    const checks = new Checks({ instance: 'ip-family', docker, target: n => store.checkTarget(n), testLogin: async () => { throw Error('unexpected login'); } });
    const report = await checks.run(name, { paths: ['/'] });
    assert.equal(report.pages[0]?.status, 200, JSON.stringify(report.problems));
  }
  assert.equal((await fetch(target.base)).status, 200);
  assert.match(await docker(['exec', project + '-web-1', 'wget', '-T4', '-qO-', 'http://backend/']), /Welcome to nginx/);
  console.log(mode, 'passed');
}
try {
  await store.init();
  for (const mode of ['ipv4', 'ipv6', 'dual', 'ipv4']) await deploy(mode);
} finally {
  await store.remove(name).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
