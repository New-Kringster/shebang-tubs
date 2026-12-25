// Real data paths, isolated Docker network, no host ports. Run with
// TUBD_TEST_IMAGE=<locally built image> node test/relay-docker.ts
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { run } from '../src/run.ts';
import { frp, turnConfig } from '../src/relay/setup.ts';

const image = process.env.TUBD_TEST_IMAGE;
if (!image) throw Error('Set TUBD_TEST_IMAGE to the tubd image under test');
const dir = await mkdtemp(path.join(tmpdir(), 'tubs-relay-'));
const net = 'relay-' + randomBytes(6).toString('hex');
const name = (service: string) => net + '-' + service;
const docker = (...args: string[]) => run('docker', args);
const containers: string[] = [];
const mount = (file: string) => ['-v', dir + '/' + file + ':/' + file + ':ro'];
async function start(service: string, ip: number, ...args: string[]) {
  containers.push(name(service));
  await docker('run', '-d', '--network', net, '--ip', '192.0.2.' + ip, '--name', name(service), ...args);
}
const key = () => randomBytes(32).toString('base64url');
const host = 'relay.example.com';
const node = { host, name: 'home', key: key(), transport: key(), control: 7001,
  routes: (['udp','tcp'] as const).map(type => ({ type, localPort: 31999, remotePort: 31888 })) };
const secret = key();
try {
  await docker('network', 'create', '--internal', '--subnet', '192.0.2.0/28', net);
  await run('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=' + host,
    '-addext','subjectAltName=DNS:' + host,'-keyout','privkey.pem','-out','fullchain.pem'], { cwd: dir });
  await writeFile(dir + '/turn.conf', turnConfig(host, '203.0.113.12', secret), { mode: 0o644 });
  await writeFile(dir + '/head.json', JSON.stringify({ host, secret, signingKey: key(), nodes: [node] }));
  await writeFile(dir + '/connection.json', JSON.stringify({ host, name: node.name, key: node.key }));
  await start('turn', 2, ...mount('turn.conf'), 'coturn/coturn:4.7', '-c', '/turn.conf');
  await start('peer', 3, '--entrypoint', 'turnutils_peer', 'coturn/coturn:4.7', '-L', '192.0.2.3');
  await start('broker', 4, '-v', dir + ':/relay:ro', '--tmpfs', '/data', image, 'node', 'src/relay/server.ts');
  await start('node', 5, '--add-host', host + ':192.0.2.4', ...mount('fullchain.pem'), '-v', dir + '/connection.json:/relay/connection.json:ro',
    '-e', 'NODE_EXTRA_CA_CERTS=/fullchain.pem', image, 'node', '-e', `
      require('net').createServer(s => s.pipe(s)).listen(31999);
      const u = require('dgram').createSocket('udp4');
      u.on('message', (m,i) => u.send(m,i.port,i.address)); u.bind(31999);
    `);
  const client = frp(node, false);
  client.serverAddr = '192.0.2.6';
  client.transport.tls.trustedCaFile = '/fullchain.pem';
  await writeFile(dir + '/frps.json', JSON.stringify(frp(node, true)));
  await writeFile(dir + '/frpc.json', JSON.stringify(client));
  await start('frps', 6, ...mount('frps.json'), ...mount('fullchain.pem'), ...mount('privkey.pem'),
    'fatedier/frps:v0.72.0', '-c', '/frps.json');
  await docker('run', '-d', '--network', 'container:' + name('node'), '--name', name('frpc'),
    ...mount('frpc.json'), ...mount('fullchain.pem'), 'fatedier/frpc:v0.72.0', '-c', '/frpc.json');
  containers.push(name('frpc'));
  await wait(1000);
  const exec = (code: string) => docker('exec', name('node'), 'node', '--input-type=module', '-e', code);
  await exec(`
    import net from 'node:net';
    import dgram from 'node:dgram';
    import assert from 'node:assert/strict';
    const tcp = net.connect(31888, '192.0.2.6', () => tcp.write('tcp'));
    tcp.on('data', m => { assert.equal(m.toString(), 'tcp'); tcp.destroy() });
    const udp = dgram.createSocket('udp4');
    udp.on('message', m => { assert.equal(m.toString(), 'udp'); udp.close() });
    udp.send('udp',31888,'192.0.2.6');
    setTimeout(() => process.exit(1), 5000).unref();
  `);
  console.log('TCP and UDP forwarded through authenticated FRP');
  const credentials = await exec(`
    import { relayClient } from './src/relay/client.ts';
    const client = await relayClient('/');
    const {env} = await client.provision('chat',['turn']);
    const res = await fetch(env.SHEBANG_TURN_URL,{ method:'POST', headers:{authorization:'Bearer ' + env.SHEBANG_APP_KEY} });
    console.log(JSON.stringify((await res.json()).iceServers[1]));
  `);
  const { username, credential } = JSON.parse(credentials);
  for (const protocol of [[], ['-t']]) {
    const output = await run('timeout', ['15', 'docker', 'exec', name('peer'), 'turnutils_uclient', ...protocol,
      '-n', '5', '-c', '-u', username, '-w', credential, '-e', '192.0.2.3', '192.0.2.2'], { mergeStderr: true });
    assert.match(output, /tot_send_msgs=5, tot_recv_msgs=5/);
    console.log('TURN with credentials issued by the head over ' + (protocol.length ? 'TCP' : 'UDP') + ' passed');
  }
} finally {
  await Promise.all(containers.map(c => docker('rm', '-f', c).catch(() => {})));
  await docker('network','rm',net).catch(() => {});
  await rm(dir, { recursive: true, force: true });
}
