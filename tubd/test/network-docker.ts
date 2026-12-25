// Run with TUBD_TEST_IMAGE set to the freshly built tubd image. Needs Linux WireGuard and Docker.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const image = process.env.TUBD_TEST_IMAGE;
if (!image) throw Error('set TUBD_TEST_IMAGE to the tubd image under test');
const dir = mkdtempSync('/tmp/vn-');
const prefix = 'vn-' + randomUUID().slice(0, 12);
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const containers: string[] = [];
let network = '', hub = '';
async function until(label: string, fn: () => Promise<boolean>) {
  for (let i = 0; i < 40; i++) {
    if (await fn()) return;
    await wait(500);
  }
  throw Error('timed out: ' + label);
}

try {
  containers.push(docker('run', '-d', '--name', prefix, '-p', '127.0.0.1::7070',
    '-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', dir + ':' + dir,
    '-e', 'TUBD_DIR=' + dir, '-e', 'TUBD_PROJECT_PREFIX=' + prefix + '-',
    '-e', 'TUBD_SERVICES_URL=off', '-e', 'TUBD_DASHBOARD_LABEL=off', image));
  const base = 'http://' + docker('port', prefix, '7070/tcp') + '/v1/';
  await until('dashboard', () => fetch(base + 'setup').then(r => r.ok, () => false));
  let cookie = '';
  async function api(route: string, method = 'GET', body?: object) {
    const r = await fetch(base + route, { method, headers: { cookie, 'x-tubd-csrf': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) throw Error(route + ': ' + data.error);
    if (route === 'setup') cookie = r.headers.get('set-cookie')!.split(';')[0]!;
    return data;
  }
  await api('setup', 'POST', { username: 'lab', password: randomUUID() });
  const id = docker('exec', prefix, 'cat', dir + '/.tubd/instance-id');
  assert.match(id, /^[a-z0-9]+$/);
  network = 'tubd-' + id + '-head';
  hub = 'tubd-' + id + '-hub';
  const head = 'mesh/head/';
  await api('mesh/head', 'PUT', { kind: 'own', host: hub, port: 49152 + Math.floor(Math.random() * 16000), publicUrl: 'https://lab.invalid' });
  await until('hub', async () => (await api(head + 'hub')).ready);
  for (const [name, subnet] of [['api','100.96.21.0/24'], ['db','100.96.25.0/24']] as const) {
    await api(head + 'networks/' + name, 'PUT', { subnet, defaultDeny: true, enforce: true });
    const { code } = await api(head + 'codes', 'POST', { name, network: name });
    const c = prefix + '-' + name;
    containers.push(docker('run', '-d', '--name', c, '--network', network, '--cap-add', 'NET_ADMIN',
      '--device', '/dev/net/tun', '-e', 'SHEBANG_MESH_DNS=off', '-e', 'SHEBANG_MESH_HUB_ENDPOINT=' + hub + ':51820',
      image, 'sleep', '600'));
    execFileSync('docker', ['exec', '-i', c, 'sh', '-c', 'read code; echo "$code" >/tmp/join'], { input: code + '\n' });
    docker('exec', '-d', c, 'sh', '-c', 'export SHEBANG_MESH_CODE=$(cat /tmp/join); rm /tmp/join; exec /opt/mesh/dist/shebang-mesh-linux-amd64 up --state /tmp/link --server http://tubd-head-control:7070');
  }
  await until('both peers', async () => (await api(head + 'hub')).nodes.length === 2);
  docker('exec', '-d', prefix + '-db', 'node', '-e', "for(const port of [5432,5433])require('net').createServer(s=>s.end('ok')).listen(port)");
  function connect(port: number) {
    return docker('exec', prefix + '-api', 'node', '-e', `
      const c=require('net').connect(${port},'100.96.25.1');
      c.on('data',d=>{console.log(String(d));c.destroy()}).on('error',()=>{}).setTimeout(800,()=>c.destroy())`) === 'ok';
  }
  await wait(1500);
  assert.equal(connect(5432), false);
  const rule = await api(head + 'rules', 'POST', { from: 'api', to: 'db', ports: ['5432/tcp'] });
  assert.equal((await api(head + 'check?from=api&to=db&protocol=tcp&port=5432')).allowed, true);
  await until('allowed TCP', async () => connect(5432));
  assert.equal(connect(5433), false);
  // Byte counters are finalized on conntrack destroy. Expire only the lab's
  // permitted flow in its isolated hub namespace instead of waiting for TCP TIME_WAIT.
  docker('exec', hub, 'conntrack', '-D', '-p', 'tcp', '-s', '100.96.21.1', '-d', '100.96.25.1', '--dport', '5432');
  await api(head + 'rules/' + rule.id, 'DELETE');
  await until('revoke', async () => !connect(5432));
  await until('accounted traffic', async () => (await api(head + 'conversations?since=2000-01-01T00:00:00Z')).links
    .some((l: any) => l.source === 'api' && l.destination === 'db' && l.received > 0));
  console.log('PASS: WireGuard segmentation, one-port allowance, revocation and byte accounting');
} finally {
  if (containers.length) {
    if (hub && docker('ps', '-aq', '--filter', 'name=^/' + hub + '$', '--filter', 'label=tubd.mesh-head=' + hub.split('-')[1])) docker('rm', '-f', hub);
    docker('rm', '-f', ...containers);
    if (network && docker('network', 'ls', '-q', '--filter', 'name=^' + network + '$')) docker('network', 'rm', network);
    docker('run', '--rm', '-v', dir + ':/cleanup', image, 'sh', '-c', 'rm -rf /cleanup/.tubd /cleanup/tubs');
  }
  rmdirSync(dir);
}
