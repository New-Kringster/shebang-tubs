// Host-only command. The generated Compose project is independent of the
// dashboard, so changing relay settings cannot recreate the owner's tubd.
import { relaySwitches } from './switches.ts';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createSecureContext } from 'node:tls';
import { Holds } from '../parts/hold.ts';
import { run, unlessMissing } from '../run.ts';
import { validate, type Connection } from './client.ts';
import { RELAY_LABEL, relayHash } from './version.ts';

type Route = { type: 'tcp' | 'udp'; remotePort: number; localPort: number };
interface Member extends Connection { control?: number; routes: Route[]; transport: string }
interface Config { owner: Member; ip: string; secret: string; signingKey: string; members: Member[] }
const secret = () => randomBytes(32).toString('base64url');
const validPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;
const publicPort = (n: number) => validPort(n) && n >= 1024 && ![3478, 7070, 8443, 8883, 51820].includes(n) && !(n >= 49160 && n <= 49259);

export function checkMember(m: Member) {
  validate(m);
  if (typeof m.transport !== 'string' || !/^[\w-]{43}$/.test(m.transport) || !Array.isArray(m.routes) ||
    (m.routes.length ? !publicPort(m.control!) : m.control !== undefined)) throw Error('Invalid FRP key or control port');
  for (const r of m.routes) {
    if (!['tcp','udp'].includes(r.type) || !publicPort(r.remotePort) || !validPort(r.localPort)) throw Error('Expected tcp:PUBLIC:LOCAL or udp:PUBLIC:LOCAL with valid ports');
  }
}

export function turnConfig(host: string, ip: string, key: string) {
  if (!isIPv4(ip)) throw Error('TURN needs the public IPv4 address');
  const denied = ['0.0.0.0-0.255.255.255', '10.0.0.0-10.255.255.255', '100.64.0.0-100.127.255.255',
    '127.0.0.0-127.255.255.255', '169.254.0.0-169.254.255.255', '172.16.0.0-172.31.255.255',
    '192.0.0.0-192.0.0.255', '192.168.0.0-192.168.255.255', '198.18.0.0-198.19.255.255', '224.0.0.0-255.255.255.255',
    'fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '64:ff9b::-64:ff9b::ffff:ffff'];
  return [
    'realm=' + host, 'listening-ip=0.0.0.0', 'external-ip=' + ip, 'listening-port=3478',
    'min-port=49160', 'max-port=49259', 'use-auth-secret', 'static-auth-secret=' + key,
    'fingerprint', 'cli-ip=127.0.0.1', 'cli-password='+createHash('sha256').update('sessions:'+key).digest('hex'), 'no-tls', 'no-dtls', 'no-multicast-peers', 'no-tcp-relay',
    'no-software-attribute', 'user-quota=20', 'total-quota=100',
    'log-file=stdout', 'pidfile=/tmp/turn.pid', ...denied.map(range => 'denied-peer-ip=' + range), '',
  ].join('\n');
}

export function frp(m: Member, server: boolean) {
  checkMember(m);
  const auth = { method: 'token', token: m.transport, additionalScopes: ['HeartBeats', 'NewWorkConns'] };
  return server ? {
    bindPort: m.control, auth, transport: { tls: { force: true, certFile: '/fullchain.pem', keyFile: '/privkey.pem' } },
    allowPorts: m.routes.map(r => ({ single: r.remotePort })),
  } : {
    serverAddr: m.host, serverPort: m.control, loginFailExit: false, auth,
    transport: { tls: { enable: true, serverName: m.host, trustedCaFile: '/etc/ssl/certs/ca-certificates.crt' } },
    proxies: m.routes.map(({ type, remotePort, localPort }) => ({ type, remotePort, localPort, name: type + '-' + remotePort, localIP: '127.0.0.1' })),
  };
}

/** The Compose project of the relay in this folder. */
export const relayProject = (root: string) => 'relay-' + createHash('sha256').update(root).digest('hex').slice(0,12);

/** Starts the line that says why a container moved, which the dashboard passes on to tubd's log. */
export const RELAY_NOTE = 'relay ';

/**
 * A relay service's container and what it runs, and the image a new one gets. The broker's is tubd's own, so there
 * `hash` tells the versions apart (version.ts). `id` and `config` are what Compose made the container from.
 */
export async function relayImage(root: string, service: string, docker: (args: string[]) => Promise<string>) {
  const container = relayProject(root) + '-' + service + '-1';
  const broker = service === 'broker';
  const wanted = broker ? (await docker(['inspect', '--format', '{{.Config.Image}}', os.hostname()])).trim()
    : service === 'turn' ? 'coturn/coturn:4.7'
    : service === 'ports' ? 'fatedier/frpc:v0.72.0' : 'fatedier/frps:v0.72.0';
  // Docker prints a label that isn't there as <no value>.
  const label = (name: string) => `{{with index .Config.Labels "${name}"}}{{.}}{{end}}`;
  const format = `{{.State.Running}} {{.Config.Image}} {{.Image}} ${label('com.docker.compose.config-hash')} ${label(RELAY_LABEL)}`;
  const [running, image, id, config, hash] = (await docker(['inspect', '--format', format, container]).catch(unlessMissing)).trim().split(' ');
  return { container, wanted, hash: broker ? await relayHash() : undefined, found: image ? { running: running === 'true', image, id, config, hash } : undefined };
}

async function main() {
  const root = path.join(process.env.TUBD_DIR!, '.tubd', 'relay');
  const flags=relaySwitches(root);
  const file = (name: string) => path.join(root, name);
  const read = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'));
  async function save(name: string, data: unknown, mode = 0o600) {
    const tmp = file(name + '.' + secret());
    await writeFile(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 2), { mode });
    await rename(tmp, file(name));
  }
  const [cmd, name, arg, ...routes] = process.argv.slice(2);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const project = relayProject(root);
  const compose = (...args: string[]) => run('docker', ['compose', '-p', project, '-f', file('compose.json'), ...args]);
  // Compose only sees a bind mount's path. Force recreation for a changed
  // file, without disconnecting other port relays or active TURN calls.
  const revision = (data: unknown) => ({ 'tubs.config': createHash('sha256').update(JSON.stringify(data)).digest('hex') });
  let cfg: Config | undefined = existsSync(file('config.json')) ? read('config.json') : undefined;
  let node: Member | undefined = existsSync(file('node.json')) ? read('node.json') : undefined;
  if (cmd === 'down' || cmd === 'ps') {
    console.log(await compose(cmd, ...(cmd === 'down' ? ['--remove-orphans'] : [])));
    return;
  }
  if (cmd === 'head') {
    if (cfg || node) throw Error('Already configured. Use apply.');
    const owner = { host: name, name: 'head', key: secret(), transport: secret(), routes: [] };
    checkMember(owner);
    if (!isIPv4(arg)) throw Error('Expected head DNS_NAME PUBLIC_IPV4');
    cfg = { owner, ip: arg, secret: secret(), signingKey: secret(), members: [] };
  } else if (cmd === 'join') {
    if (cfg) throw Error('Already a head');
    const incoming: Member = JSON.parse(readFileSync(0, 'utf8'));
    checkMember(incoming);
    const approved = process.argv.slice(3).sort();
    const requested = incoming.routes.map(r => [r.type, r.remotePort, r.localPort].join(':')).sort();
    if (JSON.stringify(approved) !== JSON.stringify(requested)) throw Error('List the approved protocol:public:local mappings after join');
    if (node && (incoming.host !== node.host || incoming.name !== node.name)) throw Error('Already joined another relay');
    node = incoming;
  } else if (cmd === 'export' && cfg) {
    const member = cfg.members.find(m => m.name === name);
    if (!member || process.stdout.isTTY) throw Error('Select an existing member and pipe directly to join using exec -T');
    process.stdout.write(JSON.stringify(member));
    return;
  } else if ((cmd === 'add' || cmd === 'remove') && cfg) {
    const old = cfg.members.find(m => m.name === name);
    if (name === 'head' || (!old && cmd === 'remove')) throw Error('Invalid member');
    cfg.members = cfg.members.filter(m => m !== old);
    if (cmd === 'add') {
      const member: Member = { name, host: cfg.owner.host, key: old?.key ?? secret(), transport: old?.transport ?? secret(),
        control: arg === undefined ? undefined : Number(arg), routes: routes.map(spec => {
          const [type, remote, local, extra] = spec.split(':');
          if (extra !== undefined || !['tcp','udp'].includes(type)) throw Error('Use tcp:PUBLIC:LOCAL or udp:PUBLIC:LOCAL');
          return { type: type as Route['type'], remotePort: Number(remote), localPort: Number(local) };
        }) };
      checkMember(member);
      cfg.members.push(member);
    }
  } else if (cmd !== 'apply' && cmd !== 'refresh') throw Error('Use head, add, export, join, remove, apply, refresh [--update], ps or down. See /opt/tubd/guide/relay.md');

  const docker = (args: string[]) => run('docker', args);
  // Only apply and refresh --update move a running container to a newer version. After --update come the versions the
  // owner agreed to, as the holds name them. By hand, without any, that is every newer one.
  const update = cmd === 'refresh' && name === '--update', agreed = process.argv.slice(4);
  // Not initialised, so it knows no approvals.
  const holds = new Holds(path.dirname(root));
  const restart = 'unless-stopped';
  const services: Record<string, object> = {};
  /** Containers that keep running an image whose name is another image by now, as after a build. */
  const renamed: { service: string; config?: string; move: () => void }[] = [];
  /** Adds a service on the image its container gets: the one it runs, unless it may move. */
  async function add(service: string, config: unknown, rest: object) {
    const { container, wanted, hash, found } = await relayImage(root, service, docker);
    const current = hash ? found?.hash === hash : found?.image === wanted;
    const moves = cmd === 'apply' || (update && !current && (!agreed.length || agreed.includes(hash ?? wanted)));
    const image = moves ? wanted : holds.pick('relay', container, found, wanted, hash);
    const kept = !moves && found?.running && image === found.image;
    const on = (image: string, hash?: string) => ({ ...rest, image, restart, labels: { ...revision(config), ...(hash ? { [RELAY_LABEL]: hash } : {}) } });
    // A kept one has the label it was made with, or none: another label alone would make Compose replace it.
    services[service] = on(image, kept ? found.hash : hash);
    if (!kept || (!hash && image === wanted)) return;
    const move = (why: string) => {
      console.error(`${RELAY_NOTE}${service}: ${image} ${why}, so it moves to ${wanted}`);
      services[service] = on(wanted, hash);
    };
    // Compose can't use an image that was pruned since the container started. Any other error is no reason to move it.
    const id = await docker(['image', 'inspect', '--format', '{{.Id}}', image]).then((out) => out.trim(), (err: Error) => (/no such image/i.test(err.message) ? undefined : found.id));
    if (!id) move('is no longer on this machine');
    else if (id !== found.id) renamed.push({ service, config: found.config, move: () => move('is another image now') });
  }

  let network:string|undefined;
  if (cfg) {
    const { owner, members, ip, secret: key } = cfg;
    const { host } = owner;
    const cert = readFileSync(file('fullchain.pem'));
    createSecureContext({ cert, key: readFileSync(file('privkey.pem')) });
    if (!new X509Certificate(cert).checkHost(host)) throw Error('Relay certificate does not match ' + host);
    // Without a clear answer about the broker this ends here, before a file it reads changes.
    await relayImage(root, 'broker', docker);
    const used = new Set<string>();
    for (const m of members) {
      checkMember(m);
      if (!m.control || !flags.ports) continue;
      const ports = [m.control + '/tcp', ...m.routes.map(r => r.remotePort + '/' + r.type)];
      for (const port of ports) {
        if (used.has(port)) throw Error('Duplicate relay port ' + port);
        used.add(port);
      }
      const config = 'frps-' + m.name + '.json';
      await add('ports-' + m.name, frp(m, true), { command: ['-c', '/frps.json'],
        ports: ports.map(p => p.split('/')[0] + ':' + p),
        volumes: [file(config) + ':/frps.json:ro', file('fullchain.pem') + ':/fullchain.pem:ro', file('privkey.pem') + ':/privkey.pem:ro'] });
    }
    for (const m of members) if (m.control) await save('frps-' + m.name + '.json', frp(m, true));
    await mkdir(file('data'), { recursive: true, mode: 0o700 });
    const bindings:string[]=existsSync(file('shared-ports.json'))?JSON.parse(readFileSync(file('shared-ports.json'),'utf8')):[];
    const published=bindings.filter(b=>!b.includes(':'));
    if(published.length!==bindings.length){
      const id=readFileSync(path.join(root,'..','instance-id'),'utf8').trim();
      if(!/^[a-f0-9]{6}$/.test(id)) throw Error('Invalid instance network.');
      network='tubd-'+id+'-edge';
    }
    for (const name of published) {
      if(!/^\d{4,5}\/(tcp|udp)$/.test(name)||!publicPort(Number(name.split('/')[0]))||used.has(name)) throw Error('Invalid or reserved share port.');
      used.add(name);
    }
    const sharePorts=flags.ports || !(existsSync(file('configured.json')) ?
      JSON.parse(readFileSync(file('configured.json'),'utf8')).includes('ports') : members.some(m=>m.routes.length));
    const head = { sharing:4, bindings, sharePorts, host, mqtt:flags.mqtt, turn:flags.turn, secret: key, signingKey: cfg.signingKey, nodes: [owner, ...members].map(({ name, key }) => ({ host, name, key })) };
    await save('head.json', head);
    await save('turn.conf', turnConfig(host, ip, key), 0o644); // nobody inside coturn, private parent on host
    await add('broker', head, { ...(network?{networks:{edge:{aliases:['tubd-share-proxy']}}}:{}),
      healthcheck: { test: ['CMD', 'node', '-e', "require('net').connect(8443,'127.0.0.1',()=>process.exit(0))"], interval: '5s', timeout: '3s', retries: 5 }, command: ['node', 'src/relay/server.ts'], ports: ['8443:8443', ...(flags.mqtt?['8883:8883']:[]), ...published.map(p=>p.split('/')[0]+':'+p)],
      volumes: [file('data') + ':/data', ...['fullchain.pem','privkey.pem','head.json'].map(f => file(f) + ':/relay/' + f + ':ro')] });
    if (flags.turn) await add('turn', turnConfig(host,ip,key), { command: ['-c', '/turn.conf'],
      ports: ['3478:3478/tcp','3478:3478/udp','49160-49259:49160-49259/udp'], volumes: [file('turn.conf') + ':/turn.conf:ro'] });
    await save('config.json', cfg);
  } else if (node) {
    checkMember(node);
    if (node.control && flags.ports) {
      await save('frpc.json', frp(node, false));
      await add('ports', frp(node, false), { network_mode: 'host',
        command: ['-c', '/frpc.json'], volumes: [file('frpc.json') + ':/frpc.json:ro', '/etc/ssl/certs/ca-certificates.crt:/etc/ssl/certs/ca-certificates.crt:ro'] });
    }
    await save('node.json', node);
  } else throw Error('Configure the head or join a relay first');
  const { host, name: member, key } = (cfg?.owner ?? node)!;
  await save('connection.json', { host, name: member, key });
  if (!Object.keys(services).length && existsSync(file('compose.json'))) await compose('down', '--remove-orphans');
  const saveCompose = () => save('compose.json', { services,...(network?{networks:{edge:{external:true,name:network}}}:{}) });
  await saveCompose();
  if (Object.keys(services).length) {
    // Compose would replace these for their image alone. One that nothing else changes for is left out, and stays.
    const left: string[] = [];
    for (const { service, config, move } of renamed) {
      if (config && (await compose('config', '--hash', service)).trim() === service + ' ' + config) left.push(service);
      else move();
    }
    if (left.length < renamed.length) await saveCompose();
    const others = Object.keys(services).filter(s => !left.includes(s));
    await compose('up', '-d', ...(cmd === 'apply' ? ['--force-recreate'] : []), '--remove-orphans', '--wait', '--wait-timeout', '60',
      ...(!left.length ? [] : others.length ? others : ['--no-recreate']));
    console.log(await compose('ps'));
  }
  if (cmd === 'remove' || (cmd === 'add' && !routes.length)) await rm(file('frps-' + name + '.json'), { force: true });
  if (node && !node.control) await rm(file('frpc.json'), { force: true });
}

if (import.meta.main) await main();
