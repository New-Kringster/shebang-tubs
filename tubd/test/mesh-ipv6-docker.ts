// Real Tubs head and two private IPv6 project parts. Run with TUBD_TEST_IMAGE
// pointing to the built controller on a Linux Docker host with WireGuard and 7z.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

const image = process.env.TUBD_TEST_IMAGE;
if (!image) throw new Error('Set TUBD_TEST_IMAGE to the tubd image to test');
const root = mkdtempSync('/tmp/tubs-private-');
const prefix = 'm6-' + randomUUID().slice(0, 8);
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120000 }).trim();
let base = '', cookie = '', id = '';

async function api(route: string, method = 'GET', body?: object) {
  const data = Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body);
  const response = await fetch(base + route, { method, body: data, signal: AbortSignal.timeout(120000),
    headers: { cookie, 'x-tubd-csrf': '1', 'content-type': Buffer.isBuffer(body) ? 'application/zip' : 'application/json' } });
  if (!response.ok) throw new Error(method + ' ' + route + ' returned ' + response.status);
  if (route === 'setup') cookie = response.headers.get('set-cookie')!.split(';')[0]!;
  return response.json();
}

async function until(label: string, fn: () => Promise<boolean>) {
  for (let n = 0; n < 60; n++) {
    if (await fn()) return;
    await wait(500);
  }
  throw new Error('Timed out waiting for ' + label);
}

function bundle(name: string) {
  const main = [
    "const fs = require('node:fs')",
    "require('node:http').createServer((req, res) => res.end('" + name + "')).listen(8081, '::')",
    "setInterval(() => { if (fs.existsSync('/tmp/done')) process.exit(0) }, 200)",
  ].join(';');
  const helper = "require('node:http').createServer((req,res) => res.end('local')).listen({host:'::',port:8082,ipv6Only:true})";
  const service = (code: string) => ({ image: 'node:22-alpine', command: ['node', '-e', code] });
  writeFileSync(root + '/tub.yaml', JSON.stringify({ name, network: 'ipv6', project: 'sample' }));
  writeFileSync(root + '/compose.yaml', JSON.stringify({ services: { main: service(main), helper: service(helper) } }));
  execFileSync('7z', ['a', '-tzip', name + '.zip', 'tub.yaml', 'compose.yaml'], { cwd: root });
  return readFileSync(root + '/' + name + '.zip');
}

const parts = ['private-api', 'private-client'];
try {
  docker('run', '-d', '--name', prefix, '-p', '127.0.0.1::7070', '-v', root + ':' + root,
    '-v', '/var/run/docker.sock:/var/run/docker.sock', '-e', 'TUBD_DIR=' + root, '-e', 'TUBD_PROJECT_PREFIX=' + prefix + '-',
    '-e', 'TUBD_SERVICES_URL=off', '-e', 'TUBD_DISKS=off', '-e', 'TUBD_LIMITS=off', '-e', 'TUBD_DASHBOARD_LABEL=trial', image);
  base = 'http://' + docker('port', prefix, '7070/tcp') + '/v1/';
  await until('startup', () => fetch(base + 'setup').then(r => r.ok, () => false));
  await api('setup', 'POST', { username: 'tester', password: randomUUID() });
  id = docker('exec', prefix, 'cat', root + '/.tubd/instance-id');
  assert.match(id, /^[a-z0-9]+$/);
  await api('mesh/head', 'PUT', { kind: 'own', host: 'tubd-' + id + '-hub', port: randomInt(49152, 65000),
    publicUrl: 'https://trial.invalid', enable: true });
  await until('head', async () => (await api('mesh/head/hub')).ready);

  for (const name of parts) {
    const path = 'tubs/' + name;
    const deployed = await api(path, 'PUT', bundle(name));
    assert.equal(deployed.port, undefined);
    assert.equal((await api(path)).mesh, undefined, 'a private project part must explicitly opt in');
    await api(path + '/mesh', 'PUT', { on: true });
    const tub = await api(path);
    assert.equal(tub.network, 'ipv6');
    assert.equal(tub.meshService, 'main');
    assert.deepEqual(Object.keys(tub.subnets), ['tubd-v4-main']);
    assert.match(tub.subnets['tubd-v4-main'], /\/29$/);
    const project = prefix + '-' + name;
    assert.equal(docker('port', project + '-tubd-mesh-1'), '', 'private means no published port');
    const net = JSON.parse(docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', project + '-helper-1'));
    assert.deepEqual(Object.keys(net), [project + '_default']);
    assert.equal(net[project + '_default'].IPAddress, '');
    assert.ok(net[project + '_default'].GlobalIPv6Address);
  }

  // The first part must learn a peer that did not exist when it joined.
  for (const name of parts) {
    const peer = parts.find(n => n !== name)!;
    const probe = [
      "const dns = require('node:dns').promises;",
      "(async () => {",
      "  const addr = await dns.lookup('" + peer + "')",
      "  const names = await dns.reverse(addr.address)",
      "  const get = async url => (await fetch('http://' + url, {signal: AbortSignal.timeout(2000)})).text()",
      "  console.log(JSON.stringify([addr.family, names[0], await get('helper:8082'), await get('" + peer + ":8081')]))",
      "})().catch(e => console.log(e.message))",
    ].join('\n');
    let last = '';
    await until('bidirectional mesh DNS and HTTP on ' + name, async () => {
      last = docker('exec', prefix + '-' + name + '-main-1', 'node', '-e', probe);
      return last === JSON.stringify([4, peer + '-trial.mesh.internal', 'local', peer]);
    }).catch(err => { throw new Error(err.message + '. Last response was ' + last); });
  }

  docker('exec', prefix + '-private-api-main-1', 'touch', '/tmp/done');
  const result = await api('tubs/private-api/wait?timeout=20');
  assert.equal(result.state, 'failed');
  assert.equal(result.service, 'main');
  assert.match(result.reason, /serve the mesh/);
  console.log('PASS private IPv6, per-tub mesh opt-in, peer refresh, forward and reverse DNS, bidirectional HTTP and readiness');
} finally {
  for (const name of parts) {
    if (cookie) await api('tubs/' + name + '?confirm=' + name, 'DELETE').catch(() => undefined);
    for (const kind of ['container', 'network']) {
      const ids = docker(kind, 'ls', ...(kind === 'container' ? ['-a'] : []), '-q', '--filter', 'label=com.docker.compose.project=' + prefix + '-' + name);
      if (ids) docker(kind, 'rm', ...(kind === 'container' ? ['-f'] : []), ...ids.split('\n'));
    }
  }
  const hub = id && docker('ps', '-aq', '--filter', 'label=tubd.mesh-head=' + id);
  if (hub) docker('rm', '-f', ...hub.split('\n'));
  if (docker('ps', '-aq', '--filter', 'name=^/' + prefix + '$')) docker('rm', '-f', prefix);
  if (id && docker('network', 'ls', '-q', '--filter', 'name=^tubd-' + id + '-head$')) docker('network', 'rm', 'tubd-' + id + '-head');
  docker('run', '--rm', '-v', root + ':/cleanup', image, 'sh', '-c', 'rm -rf /cleanup/.tubd /cleanup/tubs');
  rmSync(root, { recursive: true, force: true });
}
