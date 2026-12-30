// Private registry logins: an image from ghcr.io, a GitLab registry or a
// private Docker Hub repository needs a login before Docker can pull it. The
// owner (or an agent with the settings group) adds one per registry; tubd
// checks it with `docker login` (the password on stdin, never on a command
// line), keeps it in .tubd/registries.json (mode 600), and writes it into
// the Docker config tubd's own docker and compose commands read, again at
// every start, since that file lives in tubd's container and not in its
// state folder. Reads show the registry and the user, never the password.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from 'tubd/module';

export interface RegistryLogin {
  username: string;
  password: string;
  setAt: string;
  setBy?: string;
}

export interface RegistryView {
  host: string;
  username: string;
  setAt: string;
  setBy?: string;
}

/** Runs docker with arguments and stdin; resolves with stdout, rejects with stderr. */
export type DockerLogin = (args: string[], input: string) => Promise<string>;

const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/;
/** Docker Hub's key in a Docker config, whatever the owner calls it. */
const HUB = 'https://index.docker.io/v1/';
const HUB_NAMES = new Set(['docker.io', 'index.docker.io', 'registry-1.docker.io', 'hub.docker.com']);

/** The registry's name as Docker's config knows it: Docker Hub by its URL, any other by host[:port]. */
export function registryKey(host: string): string {
  const h = host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (HUB_NAMES.has(h)) return HUB;
  if (!HOST.test(h)) throw new TubError(400, `${host} is not a registry host (such as ghcr.io or registry.gitlab.com:5050)`);
  return h;
}

type Login = Pick<RegistryLogin, 'username' | 'password'>;
/** A login as Docker's config has it. */
const encoded = (l: Login): string => Buffer.from(`${l.username}:${l.password}`).toString('base64');

export class Registries {
  private readonly file: string;
  private readonly dockerConfig: string;
  private readonly login: DockerLogin;
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;
  /** How many logins are saved, as last read or written. */
  saved = 0;

  /** `file` keeps the logins; `dockerConfig` is the config tubd's docker commands read. */
  constructor(file: string, login: DockerLogin, dockerConfig: string) {
    this.file = file;
    this.login = login;
    this.dockerConfig = dockerConfig;
  }

  private async load(): Promise<Record<string, RegistryLogin>> {
    let all: Record<string, RegistryLogin> = {};
    try {
      const text = await readFile(this.file, 'utf8');
      if (text) all = JSON.parse(text) as typeof all;
    } catch (err) {
      // Never taken for none: the next login would be written over all of them.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new TubError(500, 'The saved logins can’t be read (.tubd/registries.json).');
    }
    this.saved = Object.keys(all).length;
    return all;
  }

  private async save(all: Record<string, RegistryLogin>): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.saved = Object.keys(all).length;
  }

  /** One change at a time: the file and Docker's config are read, changed and written whole. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  async list(): Promise<RegistryView[]> {
    const all = await this.load();
    return Object.entries(all)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([host, l]) => ({ host: host === HUB ? 'docker.io' : host, username: l.username, setAt: l.setAt, ...(l.setBy ? { setBy: l.setBy } : {}) }));
  }

  /** Checks the login with the registry, then keeps it and puts it in Docker's config. */
  async set(host: string, username: string, password: string, by?: string): Promise<RegistryView> {
    const key = registryKey(host);
    const user = username.trim();
    if (!user || user.length > 200) throw new TubError(400, 'username is required (at most 200 characters)');
    if (!password || password.length > 4096) throw new TubError(400, 'password (or token) is required (at most 4096 characters)');
    return this.serial(async () => {
      try {
        await this.login(['login', key === HUB ? 'docker.io' : key, '--username', user, '--password-stdin'], password);
      } catch (err) {
        const why = (err as Error).message.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? 'it was refused';
        throw new TubError(400, `${key === HUB ? 'Docker Hub' : key} did not accept that login: ${why}`);
      }
      if (this.closed) {
        // `docker login` put it in Docker's config itself.
        await this.writeDockerConfig({}, { [key]: { username: user, password } });
        throw new TubError(409, 'Private registry access is off. The login was not saved.');
      }
      const all = await this.load();
      all[key] = { username: user, password, setAt: new Date().toISOString(), ...(by ? { setBy: by } : {}) };
      await this.save(all);
      await this.writeDockerConfig(all);
      return { host: key === HUB ? 'docker.io' : key, username: user, setAt: all[key].setAt, ...(by ? { setBy: by } : {}) };
    });
  }

  async remove(host: string): Promise<{ removed: string }> {
    const key = registryKey(host);
    return this.serial(async () => {
      const all = await this.load();
      const gone = all[key];
      if (!gone) throw new TubError(404, `no login for ${host}`);
      delete all[key];
      await this.save(all);
      await this.writeDockerConfig(all, { [key]: gone });
      return { removed: key === HUB ? 'docker.io' : key };
    });
  }

  /** At start: Docker's config in tubd's container is new each time it is made. */
  async apply(): Promise<void> {
    await this.serial(async () => this.writeDockerConfig(await this.load()));
  }

  /** Takes every login out of Docker's config and keeps them here, once a sign-in under way is through. */
  async withdraw(): Promise<void> {
    this.closed = true;
    await this.serial(async () => this.writeDockerConfig({}, await this.load()));
  }

  /** Puts `all` in Docker's config and takes `dropped` out, keeping everything else there (builders, logins that aren't ours). */
  private async writeDockerConfig(all: Record<string, Login>, dropped: Record<string, Login> = {}): Promise<void> {
    const text = await readFile(this.dockerConfig, 'utf8').catch(() => '');
    let conf: { auths?: Record<string, { auth?: string }> } & Record<string, unknown> = {};
    try {
      conf = text ? (JSON.parse(text) as typeof conf) : {};
    } catch {
      conf = {};
    }
    const auths = { ...(conf.auths ?? {}) };
    for (const [k, l] of Object.entries(dropped)) if (auths[k]?.auth === encoded(l)) delete auths[k];
    for (const [k, l] of Object.entries(all)) auths[k] = { auth: encoded(l) };
    conf.auths = auths;
    await mkdir(path.dirname(this.dockerConfig), { recursive: true });
    const tmp = `${this.dockerConfig}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(conf, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.dockerConfig);
  }
}
