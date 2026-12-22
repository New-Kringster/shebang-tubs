// The controller belongs to this profile. Docker owns its persistent
// volume and its lifecycle, so closing the window never stops a tub.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, hostname } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { check, Notice, request } from './common.mjs';
import { engineFor } from './docker-setup.mjs';
import { execute } from './engine-tools.mjs';

const label = 'pro.shebang.tubs.desktop';
const problem = 'This Docker installation no longer matches this computer. Check Docker before trying again.';
const unavailable = 'Open Docker Desktop or start Docker Engine. Fleet still works while Docker is offline.';
const safePort = port => Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== 7070;
const imageId = /^sha256:[a-f0-9]{64}$/;
const id = /^[a-f0-9]{64}$/;

export function localEndpoint(endpoint) {
  return /^unix:\/\/\/[a-z0-9_ .@/+-]+\.sock$/i.test(endpoint) ||
    /^npipe:\/\/\/\/\.\/pipe\/docker(?:_engine|DesktopLinuxEngine)$/i.test(endpoint);
}

function executable() {
  const candidates = process.platform === 'darwin'
    ? ['/Applications/Docker.app/Contents/Resources/bin/docker', '/usr/local/bin/docker', '/opt/homebrew/bin/docker', join(homedir(), '.docker/bin/docker')]
    : process.platform === 'win32' ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker/Docker/resources/bin/docker.exe')]
      : ['/usr/bin/docker', '/usr/local/bin/docker', '/snap/bin/docker'];
  return candidates.find(path => existsSync(path)) || (process.platform === 'win32' ? 'docker.exe' : 'docker');
}

export async function docker(args, {
  input, cwd = homedir(), timeout = 8000, env = process.env, command = executable(), prefix = [], tar,
} = {}) {
  // Never inherit a remote builder, override file or inherited build target.
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
    /^(?:HOME|PATH|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|USER|LOGNAME|XDG_RUNTIME_DIR|LANG|DOCKER_CONFIG)$/i.test(key)));
  // Finder launches apps without a login shell. Docker needs the helper
  // beside its CLI (docker-credential-desktop) even for public base images.
  if (process.platform === 'darwin' && isAbsolute(command)) {
    clean.PATH = dirname(command) + delimiter + (clean.PATH || '/usr/bin:/bin:/usr/sbin:/sbin');
  }
  if (tar && args[2] === 'build' && args.at(-1) === '.') {
    // WSL has no Windows drive mounts. Only the bundled server context
    // goes over stdin. Paths and build flags come from the main process.
    input = await execute(tar, ['-cf', '-', '-C', cwd, '.'],
      { encoding: 'buffer', env: clean, maxBuffer: 64 * 1024 * 1024 });
    args = [...args.slice(0, -1), '-'];
  }
  return new Promise((resolve, reject) => {
    const child = execFile(command, [...prefix, ...args], { cwd, env: clean, encoding: 'utf8',
      timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      // The original error may contain Docker credentials or shell paths.
      reject(Object.assign(new Error('Docker operation failed'), {
        missing: /no such (?:object|container|volume|image)/i.test(stderr || ''),
        absent: error.code === 'ENOENT',
      }));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function freePort() {
  const s = createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const port = s.address().port;
  await new Promise(resolve => s.close(resolve));
  check(safePort(port));
  return port;
}

export function suggestedName(value = hostname()) {
  return value.split('.')[0].toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 63)
    .replace(/^-+|-+$/g, '') || 'my-computer';
}

export class LocalNode {
  constructor({ profile, context, cli = docker, env = process.env, progress = () => {}, engine = engineFor(profile) }) {
    this.cli = cli;
    this.env = env;
    this.context = context;
    this.engine = engine;
    this.selectionFile = join(profile, 'docker-engine.json');
    this.progress = progress;
    this.file = join(profile, 'this-computer.json');
    this.version = readFileSync(join(context, 'version'), 'utf8').trim();
    check(id.test(this.version));
    if (existsSync(this.file)) {
      try {
        const record = JSON.parse(readFileSync(this.file, 'utf8'));
        check(/^[a-f0-9]{20}$/.test(record.key) && /^[\w-]{43}$/.test(record.proof) &&
          safePort(record.port) && localEndpoint(record.endpoint) && record.engine &&
          (!record.container || id.test(record.container)) && (!record.image || imageId.test(record.image)) &&
          (!record.pending || (id.test(record.pending.container) && imageId.test(record.pending.image) &&
            record.container !== record.pending.container)), problem);
        this.record = record;
      } catch { this.invalid = true; }
    }
    try {
      // Before a controller exists, remember a completed engine setup across
      // Back and relaunch. An existing controller always takes precedence.
      const selection = this.record || (existsSync(this.selectionFile) && JSON.parse(readFileSync(this.selectionFile, 'utf8')));
      if (selection?.runtime) {
        check(engine && selection.runtime === engine.id && selection.endpoint === engine.endpoint && selection.engine, problem);
        this.managed = selection;
      }
    } catch { this.invalid = true; }
  }
  save() {
    writeFileSync(this.file + '.tmp', JSON.stringify(this.record), { mode: 0o600 });
    renameSync(this.file + '.tmp', this.file);
  }
  get origin() { return this.record && 'http://127.0.0.1:' + this.record.port; }
  get resource() { return 'tubs-desktop-' + this.record.key; }
  async connect(managed = !!this.managed) {
    check(!this.invalid, problem);
    const runtime = managed && this.engine;
    if (runtime && !runtime.installed()) throw Object.assign(
      new Notice('Restore the Docker tools to reconnect your existing apps.'), { docker: 'missing' });
    let endpoint = runtime ? runtime.endpoint : this.env.DOCKER_HOST;
    if (!runtime && (this.env.DOCKER_CONTEXT || !endpoint)) {
      const args = ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'];
      if (this.env.DOCKER_CONTEXT) {
        check(/^[a-zA-Z0-9][\w.-]*$/.test(this.env.DOCKER_CONTEXT), problem);
        args.push(this.env.DOCKER_CONTEXT);
      }
      endpoint = await this.cli(args).catch(e => {
        throw Object.assign(new Notice(e.absent ? 'Install Docker Engine to run Tubs here.' : unavailable),
          { docker: e.absent ? 'missing' : 'stopped' });
      });
    }
    if (!localEndpoint(endpoint)) throw Object.assign(
      new Notice('Switch Docker to the local Linux engine to run Tubs on this computer.'), { docker: 'local' });
    this.run = (args, options) => this.cli(['--host', endpoint, ...args], runtime ? { ...options, ...runtime.client } : options);
    const [os, engine, desktop] = (await this.run(['info', '--format', '{{.OSType}} {{.ID}} {{eq .OperatingSystem "Docker Desktop"}}'])
      .catch(e => { throw Object.assign(new Notice(runtime ? 'Tubs couldn’t reach its Docker engine. Try starting it again.' : unavailable),
        { docker: e.absent ? 'missing' : 'stopped' }); })).split(' ');
    if (os !== 'linux' || !engine)
      throw Object.assign(new Notice('Switch Docker to Linux containers to run Tubs here.'), { docker: 'local' });
    const saved = this.record || this.managed;
    if (saved) check(endpoint === saved.endpoint && engine === saved.engine, problem);
    this.dockerDesktop = desktop === 'true';
    this.virtualized = this.dockerDesktop || !!runtime?.virtualized;
    return { engine, endpoint, ...(runtime && { runtime: runtime.id }) };
  }

  async setupEngine({ signal, report }) {
    check(this.engine && !this.invalid && (!this.record || this.managed), problem);
    await this.engine.install({ signal, report });
    signal.throwIfAborted();
    try {
      await this.engine.start({ signal, report, existing: !!this.managed });
      signal.throwIfAborted();
      report('Checking Docker', 'Making sure Tubs can run here.');
      const selection = await this.connect(true);
      signal.throwIfAborted();
      writeFileSync(this.selectionFile + '.tmp', JSON.stringify(selection), { mode: 0o600 });
      renameSync(this.selectionFile + '.tmp', this.selectionFile);
      this.managed = selection;
    } finally {
      // Back can arrive while the VM is booting. Release a fresh guest
      // without stopping an existing controller or its apps.
      if (signal.aborted && !this.record && !this.managed && this.engine.stop)
        await this.engine.stop().catch(() => {});
    }
  }
  async inspect(kind, name) {
    try { return JSON.parse(await this.run([kind, 'inspect', '--format', '{{json .}}', name])); }
    catch (error) { if (error.missing) return; throw error; }
  }
  async existing() {
    // A forwarded 7070 isn't this computer. Recognize only a local tubd
    // Compose container with a matching local port, without signing in.
    const matches = await this.run(['ps', '--filter', 'label=com.docker.compose.service=tubd',
      '--filter', 'publish=7070', '--format', '{{.ID}}']);
    for (const key of matches.split('\n').slice(0, 12)) {
      if (!/^[a-f0-9]{12,64}$/.test(key)) continue;
      const c = await this.inspect('container', key);
      const bindings = c?.NetworkSettings?.Ports?.['7070/tcp'] || [];
      if (c?.State?.Running && /^shebang-tubs\/(?:tubd:|setup:[a-z0-9_]{20}$)/.test(c.Config.Image) &&
          bindings.some(b => ['127.0.0.1', '0.0.0.0'].includes(b.HostIp) && b.HostPort === '7070'))
        return 'http://127.0.0.1:7070';
    }
  }
  async check({ preview = false, signal = new AbortController().signal, report = this.progress } = {}) {
    try {
      await this.connect();
    } catch (error) {
      if (!this.managed || !this.engine.installed() || error.docker !== 'stopped' || this.startAfter > Date.now()) throw error;
      this.startAfter = Date.now() + 60000;
      await this.engine.start({ signal, report, existing: true });
      signal.throwIfAborted();
      await this.connect();
      this.startAfter = 0;
    }
    if (!this.record) return { existing: await this.existing() };
    if (this.record.pending) {
      if (preview) return { owned: true, complete: false };
      await this.rollback();
    }
    if (!this.record.ready) return { owned: true, complete: false };
    const controller = this.record.container && await this.inspect('container', this.record.container);
    if (!controller) return { owned: true, repair: true, complete: false };
    return { owned: true, stopped: !this.verify(controller).State.Running, complete: true };
  }
  async build() {
    this.progress('Building Tubs', 'The first build can take a few minutes. You can use Fleet while it finishes.');
    const image = await this.run(['build', '--quiet', '.'], {
      cwd: this.context, timeout: 30 * 60000,
    }).catch(() => { throw new Notice('Couldn’t build Tubs. Check Docker, free space and your internet connection.'); });
    check(imageId.test(image), 'Docker did not return an image for this build.');
    return image;
  }
  verify(c, r = this.record) {
    const ports = c?.HostConfig?.PortBindings?.['7070/tcp'];
    // Docker Desktop rewrites the requested socket bind inside its Linux
    // VM. Trust that exact source only on a verified Desktop engine.
    const socket = c?.Mounts?.find(m => m.Destination === '/var/run/docker.sock');
    check(c && id.test(c.Id) && (!r.container || c.Id === r.container) &&
      c.Config.Labels?.[label] === r.key && c.Image === r.image &&
      ports?.length === 1 && ports[0].HostIp === '127.0.0.1' && ports[0].HostPort === String(r.port) &&
      c.Mounts?.some(m => m.Type === 'volume' && m.Name === this.resource && m.Destination === r.directory) &&
      socket?.Type === 'bind' && (socket.Source === '/var/run/docker.sock' ||
        (this.dockerDesktop && socket.Source === '/run/host-services/docker.proxy.sock')), problem);
    return c;
  }
  async running() {
    const c = this.verify(await this.inspect('container', this.record.container));
    return c.State.Running;
  }
  async methods() {
    check(await this.running(), 'Start the dashboard on this computer first.');
    const result = await request(this.origin + '/v1/setup', {}, 3000);
    check(result.ok && !result.data.needed && result.data.methods, problem);
    return result.data.methods;
  }
  volumeArgs() {
    const r = this.record;
    // Keep the path identical inside tubd and its Linux VM, including
    // on Docker Desktop. Child Compose bind mounts use the daemon's path.
    return ['--mount', 'type=volume,src=' + this.resource + ',dst=' + r.directory + ',volume-nocopy',
      '-e', 'TUBD_DIR=' + r.directory];
  }
  async create(name, image) {
    const r = this.record;
    const container = await this.run(['create', '--name', name, '--label', label + '=' + r.key, '--restart', 'unless-stopped',
      ...this.volumeArgs(), '--mount', 'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
      '-p', '127.0.0.1:' + r.port + ':7070', '-e', 'TUBD_HOST_API_PORT=' + r.port,
      '-e', 'TUBD_DESKTOP=1', '-e', 'TUBD_REMOTE_DASHBOARD=1',
      ...(this.virtualized ? ['-e', 'TUBD_SITE_LOOPBACK=1'] : []),
      '-e', 'TUBD_PORT_RANGE=22000-22999', '-e', 'TUBD_PROJECT_PREFIX=desk-' + r.key.slice(0, 12) + '-',
      image]);
    check(id.test(container), problem);
    return this.verify(await this.inspect('container', container), { ...r, image, container });
  }
  async provision(name, device) {
    check(typeof name === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name),
      'Use a short machine name with letters, numbers or dashes.');
    const dockerHost = await this.connect();
    if (!this.record) {
      this.record = { ...dockerHost, name, ...(device && { icon: device.icon, color: device.color, role: device.role }), key: randomBytes(10).toString('hex'),
        proof: randomBytes(32).toString('base64url'), port: await freePort() };
      this.save();
    }
    const r = this.record;
    if (!r.image || !(await this.inspect('image', r.image))) {
      r.image = await this.build();
      r.version = this.version;
      this.save();
    }
    this.progress('Preparing this computer', 'Your tubs and settings stay in a private Docker volume.');
    const tag = label + '=' + r.key;
    if (!r.directory) await this.run(['volume', 'create', '--driver', 'local', '--label', tag, this.resource]);
    const v = await this.inspect('volume', this.resource);
    check(v?.Driver === 'local' && !Object.keys(v.Options || {}).length && v.Labels?.[label] === r.key &&
      /^\/[a-zA-Z0-9_./-]+\/_data$/.test(v.Mountpoint) && (!r.directory || r.directory === v.Mountpoint), problem);
    r.directory = v.Mountpoint;
    this.save();
    let c = await this.inspect('container', r.container || this.resource);
    if (!c) {
      if (!r.ready) {
        check(!r.container, problem);
        await this.run(['run', '--rm', '--network', 'none', '-i', ...this.volumeArgs(), r.image, 'node',
          'src/desktop-owner.ts', 'prepare', r.name, ...(r.icon ? [r.icon, r.color, r.role] : [])], { input: r.proof, timeout: 30000 });
      } else {
        // Explicit repair of a removed controller. Never initialize over
        // existing data, or reuse a different volume with the same name.
        delete r.container;
        this.save();
      }
      c = await this.create(this.resource, r.image);
    }
    r.container = this.verify(c).Id;
    this.save();
    return this.start();
  }
  get updateAvailable() { return !!this.record?.ready && this.record.version !== this.version; }
  // Build beside the running controller. Only an explicit update may stop
  // it. Record the candidate before downtime, so a crash can roll back.
  async update() {
    const r = this.record;
    check(r?.container && !r.pending && this.updateAvailable, problem);
    await this.connect();
    const image = await this.build();
    await this.connect();
    check(await this.running(), 'Start this dashboard before updating it.');
    if (image === r.image) {
      r.version = this.version;
      this.save();
      return this.start();
    }
    this.progress('Updating this computer', 'Your tubs keep running while the dashboard restarts.');
    const next = await this.create(this.resource + '-' + randomBytes(5).toString('hex'), image);
    r.pending = { container: next.Id, image };
    this.save();
    try {
      await this.run(['stop', r.container], { timeout: 30000 });
      const result = await this.start({ ...r, ...r.pending });
      this.record = { ...r, ...r.pending, version: this.version, pending: undefined };
      this.save();
      // Remove only the verified, now stopped controller. No volume flags.
      await this.run(['rm', r.container]).catch(() => {});
      return result;
    } catch {
      this.record = r;
      await this.rollback();
      throw new Notice('The update didn’t finish. Your previous dashboard is running again.');
    }
  }
  async rollback() {
    const r = this.record;
    const previous = this.verify(await this.inspect('container', r.container));
    const candidate = await this.inspect('container', r.pending.container);
    if (candidate) {
      this.verify(candidate, { ...r, ...r.pending });
      if (candidate.State.Running) await this.run(['stop', candidate.Id], { timeout: 30000 });
      await this.run(['rm', candidate.Id]);
    }
    if (!previous.State.Running) await this.run(['start', previous.Id], { timeout: 30000 });
    delete r.pending;
    this.save();
  }
  async start(r = this.record) {
    check(r?.container, problem);
    await this.connect();
    const c = this.verify(await this.inspect('container', r.container), r);
    this.progress('Starting Tubs', 'Opening your dashboard…');
    if (!c.State.Running) await this.run(['start', c.Id], { timeout: 30000 });
    for (let attempt = 0; attempt < 60; attempt++) {
      const reply = await request(this.origin + '/v1/setup', {}, 1200).catch(() => undefined);
      if (reply?.ok && reply.data.needed === false && reply.data.methods) {
        const active = this.verify(await this.inspect('container', r.container), r);
        check(active.State.Running, problem);
        r.ready = true;
        r.stopped = false;
        if (r === this.record) this.save();
        return { origin: this.origin, name: reply.data.name || r.name, desktop: !!reply.data.methods.desktop };
      }
      await delay(350);
    }
    throw new Notice('The dashboard is taking longer than usual. Check Docker and try again.');
  }
  async login() {
    const r = this.record;
    const c = this.verify(await this.inspect('container', r.container));
    check(c.State.Running, problem);
    const record = JSON.parse(await this.run(['exec', '-i', c.Id, 'node', 'src/desktop-owner.ts', 'session'],
      { input: r.proof }));
    check(/^[\w-]{43}$/.test(record.token) && record.seconds > 0 && record.seconds <= 30 * 86400, problem);
    return record;
  }
  async stop() {
    await this.connect();
    const c = this.verify(await this.inspect('container', this.record.container));
    await this.run(['stop', c.Id], { timeout: 30000 });
    this.record.stopped = true;
    this.save();
  }
}
