// One instance of tubd as a person has it: a core that Compose runs, a data folder on a small disk of its own, and the
// tubs the lab deploys to it.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { fork } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BUSYBOX } from './updates.mjs';
import { docker, lines, sh, until } from './run.mjs';
import { Visitors } from './visitors.mjs';

/** Runs in the core that is there, as the updater of stage 2 will: fetches a list and its parts, and has them used. */
const UPDATER = `
import { run } from './src/run.ts';
import { download } from './src/parts/download.mjs';
import { NEEDED, PartStore } from './src/parts/install.ts';
import { KEYS, RELEASES } from './src/parts/keys.ts';
import { openList } from './src/parts/list.ts';
try {
  const signed = await download(RELEASES + 'download/v' + process.argv[1] + '/tubs.signed.json');
  const list = openList(await signed.text(), 'nightly', KEYS);
  const store = new PartStore(process.env.TUBD_DIR + '/.tubd', { docker: (args) => run('docker', args) });
  for (const part of Object.keys(NEEDED)) await store.fetchPart(part, list.parts[part]);
  await store.adopt(list);
} catch (err) {
  console.error('updater: ' + err.message);
  process.exit(1);
}`;

/** Answers with the tub's name, and under /cgi-bin/peer?HOST with what that host answers. */
const PEER = `#!/bin/sh
printf "Content-Type: text/plain\\r\\n\\r\\n"
exec wget -qO- -T 2 "http://$QUERY_STRING:8080/"
`;
const tubFiles = (name) => ({
  'compose.yaml': JSON.stringify({ services: { app: {
    image: BUSYBOX, init: true, stop_grace_period: '1s', ports: ['${APP_PORT:-8080}:8080'], volumes: ['./www:/from:ro'],
    command: ['sh', '-c', 'cp -r /from /www && chmod +x /www/cgi-bin/peer && exec httpd -f -p 8080 -h /www'],
  } } }),
  'tub.yaml': `name: ${name}\npublic:\n  service: app\n  port: 8080\n`,
  'www/index.html': name,
  'www/cgi-bin/peer': PEER,
});
const siteFiles = (name) => ({
  'wrangler.json': JSON.stringify({ name, compatibility_date: '2026-11-01', assets: { directory: './public' } }),
  'public/index.html': name,
});

export class Instance {
  /** `number` sets its networks and ports apart from the other instance's. */
  constructor(name, number, { services = false, megabytes, outages }) {
    Object.assign(this, { name, services, megabytes, visitors: new Visitors(outages) });
    this.dir = `/lab/${name}`;
    this.project = `core-${name}`;
    this.core = `${this.project}-tubd-1`;
    this.prefix = `${name}-`;
    this.network = `lab-${name}`;
    this.address = `10.200.${number}.1`;
    this.tubNetworks = `10.200.${64 * number}.0/18`;
    this.ports = 24_000 + 1000 * number;
    this.origin = `http://localhost:${this.ports + 20}`;
    this.gateway = `tubd-${createHash('sha256').update(`${this.dir}/.tubd/mesh`).digest('hex').slice(0, 12)}-gateway`;
  }

  // --- running it --------------------------------------------------------------

  /** Its disk, its network, and the stand-in for GitHub on that network. */
  async create(feed) {
    await mkdir(this.dir);
    await sh('mount', ['-t', 'tmpfs', '-o', `size=${this.megabytes}m,mode=755`, 'tmpfs', this.dir]);
    await sh('mount', ['--make-shared', this.dir]);
    await docker('network', 'create', '--subnet', this.address.replace(/1$/, '0/24'), '--gateway', this.address, this.network);
    fork(new URL('github.mjs', import.meta.url), [this.address, feed]);
    await until('the stand-in for GitHub answers', 10, () => this.github());
  }

  /** Has the core of this version run, in place of the one that did. */
  async up(version) {
    const file = `/lab/${this.name}.json`;
    await writeFile(file, JSON.stringify({
      services: { tubd: {
        image: `shebang-tubs/tubd:${version}`, stop_grace_period: '1s',
        environment: {
          TUBD_DIR: this.dir, TUBD_PROJECT_PREFIX: this.prefix, TUBD_DASHBOARD_LABEL: this.name,
          TUBD_PORT_RANGE: `${this.ports}-${this.ports + 19}`, TUBD_SUBNETS: this.tubNetworks,
          TUBD_SERVICES_URL: this.services ? `http://${this.address}` : 'off', TUBD_TELEMETRY: 'off', TUBD_LIMITS: 'off', TUBD_DISKS: 'off',
          TUBD_GITHUB_CLIENT_ID: 'off', TUBD_MOBILE_CLIENT_ID: 'off', TUBD_CLOUDFLARE_CLIENT_ID: 'off', TUBD_REMOTE_DASHBOARD: '0',
          NODE_EXTRA_CA_CERTS: '/tls.pem',
        },
        volumes: [
          '/var/run/docker.sock:/var/run/docker.sock', '/lab/tls.pem:/tls.pem:ro',
          { type: 'bind', source: this.dir, target: this.dir, bind: { propagation: 'rslave' } },
        ],
        extra_hosts: ['github.com', 'release-assets.githubusercontent.com'].map((host) => `${host}:${this.address}`),
        ports: [`127.0.0.1:${this.ports + 20}:7070`], networks: ['lab'],
      } },
      networks: { lab: { external: true, name: this.network } },
    }));
    await docker('compose', '-p', this.project, '-f', file, 'up', '-d', '--pull', 'never', '--no-build');
    await this.isUp();
  }

  async isUp() {
    await until(`${this.core} answers`, 60, async () => (await fetch(`${this.origin}/health`)).ok);
    if (this.cookie) return;
    const session = await this.ask('POST', '/v1/setup', { username: 'lab', password: randomBytes(12).toString('hex') });
    assert.equal(session.status, 200, await session.text());
    this.cookie = session.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    this.id = (await readFile(`${this.dir}/.tubd/instance-id`, 'utf8')).trim();
  }

  ask(method, at, body) {
    const isFile = Buffer.isBuffer(body), headers = { 'x-tubd-csrf': '1' };
    if (this.cookie) headers.cookie = this.cookie;
    if (body && !isFile) headers['content-type'] = 'application/json';
    return fetch(this.origin + at, {
      method, headers, redirect: 'manual', signal: AbortSignal.timeout(180_000),
      ...(body ? { body: isFile ? body : JSON.stringify(body) } : {}),
    });
  }

  /** Asks the API, and throws unless it answers with `status`. */
  async api(method, at, body, status = 200) {
    const res = await this.ask(method, at, body), text = await res.text();
    assert.equal(res.status, status, `${method} ${at}: ${res.status} ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : undefined;
  }

  /** What the stand-in for GitHub has seen, after it did what `path` says. */
  async github(path = '') {
    return (await fetch(`http://${this.address}:9000/${path}`)).json();
  }

  updater(version) {
    return docker('exec', this.core, 'node', '--input-type=module', '-e', UPDATER, version);
  }

  async installed() {
    return JSON.parse(await readFile(`${this.dir}/.tubd/parts/installed.json`, 'utf8')).version;
  }

  startOfCore() {
    return docker('inspect', '--format', '{{.Id}} {{.State.StartedAt}}', this.core);
  }

  logs(since) {
    return sh('sh', ['-c', 'docker logs --since "$2" "$1" 2>&1', 'sh', this.core, since]);
  }

  // --- its tubs ----------------------------------------------------------------

  async zip(files) {
    const from = await mkdtemp('/lab/tub-');
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(from, file)), { recursive: true });
      await writeFile(path.join(from, file), text);
    }
    await sh('7z', ['a', '-tzip', '-bso0', '-bsp0', `${from}.zip`, '.'], { cwd: from });
    return readFile(`${from}.zip`);
  }

  async deploy(name, files = tubFiles(name), needs = [`${this.prefix}${name}-`]) {
    await this.api('PUT', `/v1/tubs/${name}?wait=true`, await this.zip(files));
    this.visitors.add(name, { port: await this.portOf(name), body: name, needs });
    await this.visitors.answer([name], 60);
  }

  deploySite(name) {
    return this.deploy(name, siteFiles(name), this.siteContainers());
  }

  async portOf(tub) {
    return (await this.api('GET', `/v1/tubs/${tub}`)).port;
  }

  helper(name) {
    return `tubd-${this.id}-${name}`;
  }

  siteContainers() {
    return ['sites', 'sites-edge'].map((name) => this.helper(name));
  }

  /** Two tubs on the mesh, of which this instance is the head. They also fetch each other's page over it. */
  async deployPeers(names) {
    const host = '127.0.0.1', port = this.ports + 21;
    await this.api('PUT', '/v1/mesh/head', { kind: 'own', host, port, publicUrl: `http://${host}:${this.ports + 20}`, enable: true });
    await until('the mesh head is ready', 60, async () => (await this.api('GET', '/v1/mesh/head')).own.ready);
    for (const name of names) await this.deploy(name);
    for (const name of names) await this.joinMesh(name);
    const { nodes } = await this.api('GET', '/v1/mesh');
    // A gateway that starts has no routes until the core gives it some.
    const needs = [...names.map((name) => `${this.prefix}${name}-`), this.gateway];
    for (const [from, to] of [names, [...names].reverse()]) {
      const { dnsName } = nodes.find((node) => node.name.startsWith(to));
      this.visitors.add(`${from} to ${to}`, {
        port: await this.portOf(from), path: `/cgi-bin/peer?${dnsName}`, body: to, needs, taught: [this.gateway], by: this.core,
      });
    }
  }

  /** With the mesh on, tubs join by themselves. */
  async joinMesh(tub) {
    await until(`${tub} is on the mesh`, 120, async () => {
      const now = await this.api('GET', `/v1/tubs/${tub}/mesh`);
      if (now.on && now.online) return true;
      if (!now.on) await this.api('PUT', `/v1/tubs/${tub}/mesh`, { on: true });
    });
  }

  // --- what runs, and what waits -----------------------------------------------

  /** Its containers but the core, by name, with when each started. */
  async containers() {
    const ids = lines(await docker('ps', '-aq'));
    const all = lines(await docker('inspect', '--format', '{{.Name}} {{.Id}} {{.State.StartedAt}}', ...ids));
    const isOurs = ([name]) => name.startsWith(this.prefix) || name.startsWith(this.helper('')) || name === this.gateway;
    return new Map(all.map((l) => l.slice(1).split(/ (.*)/)).filter(isOurs));
  }

  /** Until exactly these restarts wait. */
  async waits(expected) {
    let waiting;
    await until('the right restarts wait', 60, async () => {
      ({ waiting } = await this.api('GET', '/v1/updates?waiting=true'));
      return JSON.stringify(waiting) === JSON.stringify(expected);
    }).catch((err) => { throw Error(`${err.message}: got ${JSON.stringify(waiting)}, not ${JSON.stringify(expected)}`); });
  }

  finished() {
    return until('the restarts are finished', 180, async () => {
      const { restarts } = await this.api('GET', '/v1/updates');
      return !restarts.running && restarts;
    }).then(({ failed }) => assert.ok(!failed, JSON.stringify(failed)));
  }
}
