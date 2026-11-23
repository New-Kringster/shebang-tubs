// TubStore: every operation tubd performs on tubs. One operation at a time,
// so ports and folders never race.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { extractTubZip, RUN_GUIDE, tempDir, writeTubZip } from './archive.ts';
import { TubCompose, type ServiceStatus } from './compose.ts';
import { tubAlias, type Edge, type Route, type TunnelStatus } from './edge.ts';
import { PROVIDER_ENV, sherlockRedirects, tubAuthUrls, type ProviderId, type Providers, type ProvidersStatus, type ProvidersUpdate } from './providers.ts';
import { runGuide } from './guide.ts';
import { TubError } from './errors.ts';
import { fixedHostPorts, lintTub, type LintIssue } from './lint.ts';
import { readMeta, TUB_NAME, type TubMeta } from './meta.ts';
import { builtImageName, buildOverride, type EdgeAttach } from './override.ts';
import { run } from './run.ts';
import { allocatePort, StateFile, takenPorts, type InstanceState, type TubRecord } from './state.ts';
import { SERVICES_ENV, type ShebangServices } from './shebang-services.ts';

export interface StoreConfig {
  /** Root folder; must be the same path inside and outside tubd's container. */
  dir: string;
  /** Host name or address used in tub URLs until a tub has a domain. */
  hostAddress: string;
  portRange: readonly [number, number];
  /** Public addresses through Cloudflare Tunnel; without it tubs are LAN-only. */
  edge?: Edge;
  /** Sign-in providers tubs can ask for in tub.yaml. */
  providers?: Providers;
  /** Shebang services (MQTT, TURN) tubs can ask for in tub.yaml. */
  shebang?: ShebangServices;
}

export { TubError };

export interface DeployResult {
  name: string;
  created: boolean;
  port?: number;
  url?: string;
  publicUrl?: string;
  warnings: LintIssue[];
  built: string[];
}

export interface TubInfo {
  name: string;
  port?: number;
  /** On the LAN, through the port tubd assigned. */
  url?: string;
  domain?: string;
  /** https://<domain>, when the tub has a public address. */
  publicUrl?: string;
  /** The sign-in provider tubd gave the tub credentials for. */
  authProvider?: ProviderId;
  /** The tub has a Clerk application of its own that the owner can claim into their Clerk account. */
  authClaimable?: boolean;
  /** The tub's app on shebang services (MQTT, TURN), by id. */
  shebangApp?: string;
  createdAt: string;
  services: ServiceStatus[];
  /** What tubd is doing to the tub right now, if anything (deploying, exporting, ...). */
  activity?: string;
}

/** Kept in place when a deploy replaces a tub's code. */
const KEEP_ON_UPDATE = new Set(['data', 'restore', '.env']);

export class TubStore {
  readonly tubsDir: string;
  readonly stateDir: string;
  private readonly cfg: StoreConfig;
  private readonly state: StateFile;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly activity = new Map<string, string>();

  constructor(cfg: StoreConfig) {
    this.cfg = cfg;
    this.tubsDir = path.join(cfg.dir, 'tubs');
    this.stateDir = path.join(cfg.dir, '.tubd');
    this.state = new StateFile(this.stateDir);
  }

  async init(): Promise<void> {
    for (const d of [this.tubsDir, this.stateDir, path.join(this.stateDir, 'overrides'), path.join(this.stateDir, 'staging')]) {
      await mkdir(d, { recursive: true });
    }
  }

  /**
   * Runs changes one at a time. Reads (list, get, logs) skip the queue so the
   * dashboard stays live during a long deploy or export.
   */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** `exclusive`, recording what is happening to the tub until it finishes. */
  private busy<T>(name: string, what: string, fn: () => Promise<T>): Promise<T> {
    this.activity.set(name, what);
    return this.exclusive(fn).finally(() => {
      if (this.activity.get(name) === what) this.activity.delete(name);
    });
  }

  private tubDir(name: string): string {
    return path.join(this.tubsDir, name);
  }
  private overrideFile(name: string): string {
    return path.join(this.stateDir, 'overrides', `${name}.yaml`);
  }
  private url(port: number | undefined): string | undefined {
    return port === undefined ? undefined : `http://${this.cfg.hostAddress}:${port}`;
  }
  /** What the tub sees as TUB_PUBLIC_URL: its public address, else its LAN address. */
  private publicUrl(rec: Pick<TubRecord, 'port' | 'domain'> | undefined): string | undefined {
    return rec?.domain ? `https://${rec.domain}` : this.url(rec?.port);
  }
  private compose(name: string, dir: string, rec: Pick<TubRecord, 'port' | 'domain'> | undefined): TubCompose {
    const env: Record<string, string> = {};
    const url = this.publicUrl(rec);
    if (url) env.TUB_PUBLIC_URL = url;
    return new TubCompose(name, dir, this.overrideFile(name), env);
  }

  /** Writes tubd's compose override for the tub in `dir`. */
  private async writeOverride(name: string, dir: string, meta: TubMeta, rec: Pick<TubRecord, 'port' | 'domain'>): Promise<void> {
    let edge: EdgeAttach | undefined;
    if (rec.domain && meta.public) {
      const e = this.requireEdge();
      await e.ensureNetwork();
      edge = { network: e.network, alias: tubAlias(name), keepDefault: !(await declaresNetworks(dir, meta.public.service)) };
    }
    await writeFile(this.overrideFile(name), buildOverride(name, meta, rec.port, await buildServicesOf(dir), edge));
  }

  private edge(): Edge {
    if (!this.cfg.edge) throw new TubError(501, 'this tubd was started without tunnel support');
    return this.cfg.edge;
  }

  private requireEdge(): Edge {
    const e = this.cfg.edge;
    if (!e?.enabled) throw new TubError(409, 'public addresses are off: set up Cloudflare Tunnel in Settings first');
    return e;
  }

  /**
   * Makes the tub's sign-in credentials match its tub.yaml and its current
   * addresses, writing new values into <dir>/.env. Updates `rec` in memory.
   * Returns the client it newly created, so a failed deploy can delete it.
   */
  private async syncAuth(name: string, dir: string, meta: TubMeta, rec: TubRecord): Promise<{ provider: ProviderId; client?: string } | undefined> {
    const providers = this.cfg.providers;
    const have = rec.auth;
    if (!meta.auth) {
      if (have) {
        await providers?.release(have.provider, name, have.client).catch((e: Error) => console.error(`could not delete ${name}'s ${have.provider} client: ${e.message}`));
        delete rec.auth;
      }
      return undefined;
    }
    if (!providers) throw new TubError(501, 'this tubd was started without sign-in providers');
    const want = meta.auth.provider === 'default' ? providers.default : meta.auth.provider;
    const bases = [rec.domain ? `https://${rec.domain}` : undefined, this.url(rec.port)].filter((b): b is string => !!b);
    const { redirects, origins } = tubAuthUrls(bases, meta.auth.callbacks);
    if (have?.provider === want && have.redirects.join() === redirects.join()) return undefined;

    if (want === 'sherlock' && !sherlockRedirects(redirects).length) {
      // Nowhere sherlock will send users back to yet (it takes https, or
      // http://localhost). Credentials come when the tub gets a public address.
      await setEnv(path.join(dir, '.env'), { TUB_AUTH_PROVIDER: want });
      if (have && have.provider !== want) await providers.release(have.provider, name, have.client).catch(() => undefined);
      rec.auth = { provider: want, redirects };
      return undefined;
    }

    if (have?.provider === want) {
      const fresh = await providers.readdress(want, name, have.client, redirects, origins);
      rec.auth = { ...have, provider: want, client: fresh?.client ?? have.client, redirects };
      if (fresh) await setEnv(path.join(dir, '.env'), fresh.env);
      return fresh?.client ? { provider: want, client: fresh.client } : undefined;
    }
    const fresh = await providers.provision(want, name, redirects, origins);
    await setEnv(path.join(dir, '.env'), fresh.env);
    if (have) {
      await providers.release(have.provider, name, have.client).catch((e: Error) => console.error(`could not delete ${name}'s ${have.provider} client: ${e.message}`));
    }
    rec.auth = { provider: want, client: fresh.client, redirects, ...(fresh.claimUrl ? { claimUrl: fresh.claimUrl } : {}) };
    return { provider: want, client: fresh.client };
  }

  /**
   * Gives the tub its app on the owner's shebang services account when
   * tub.yaml asks for services, writing the credentials into <dir>/.env, and
   * deletes the app when it no longer does. Updates `rec` in memory. Returns
   * the tub name when it made a new app, so a failed deploy can delete it.
   */
  private async syncShebang(name: string, dir: string, meta: TubMeta, rec: TubRecord): Promise<string | undefined> {
    const svc = this.cfg.shebang;
    if (!meta.shebang?.length) {
      if (rec.shebang) {
        await svc?.release(name).catch((e: Error) => console.error(`could not delete ${name}'s shebang services app: ${e.message}`));
        delete rec.shebang;
      }
      return undefined;
    }
    if (!svc) throw new TubError(501, 'this tubd was started without shebang services');
    const env = await readText(path.join(dir, '.env'));
    const app = svc.appName(name);
    const haveSecrets = rec.shebang?.app === app && /^SHEBANG_APP_KEY=./m.test(env) && (!meta.shebang.includes('mqtt') || /^MQTT_PASSWORD=./m.test(env));
    const got = await svc.provision(name, meta.shebang, haveSecrets);
    await setEnv(path.join(dir, '.env'), got.env);
    rec.shebang = { app, id: got.id };
    return got.created ? name : undefined;
  }

  /** The tunnel route of every tub with a public address. */
  private async routes(state: InstanceState): Promise<Route[]> {
    const out: Route[] = [];
    for (const [tub, rec] of Object.entries(state.tubs)) {
      if (!rec.domain) continue;
      const meta = await readMeta(this.tubDir(tub)).catch(() => undefined);
      if (meta?.public) out.push({ tub, hostname: rec.domain, port: meta.public.port });
    }
    return out;
  }

  private async known(name: string): Promise<InstanceState> {
    if (!TUB_NAME.test(name)) throw new TubError(400, `tub names must match ${TUB_NAME}`);
    const state = await this.state.read();
    if (!state.tubs[name]) throw new TubError(404, `no tub named ${name}`);
    return state;
  }

  async list(): Promise<TubInfo[]> {
    const state = await this.state.read();
    return Promise.all(Object.keys(state.tubs).sort().map((n) => this.info(n, state)));
  }

  async get(name: string): Promise<TubInfo> {
    return this.info(name, await this.known(name));
  }

  private async info(name: string, state: InstanceState): Promise<TubInfo> {
    const rec = state.tubs[name];
    let services: ServiceStatus[] = [];
    try {
      services = await this.compose(name, this.tubDir(name), rec).ps();
    } catch {
      /* folder or compose problem: report no services */
    }
    return {
      name,
      port: rec.port,
      url: this.url(rec.port),
      domain: rec.domain,
      publicUrl: rec.domain ? `https://${rec.domain}` : undefined,
      shebangApp: rec.shebang?.id,
      authProvider: rec.auth?.provider,
      authClaimable: rec.auth?.claimUrl ? true : undefined,
      createdAt: rec.createdAt,
      services,
      activity: this.activity.get(name),
    };
  }

  /**
   * Deploy a tub zip. A new name imports it, data and all. An existing name
   * replaces its code and images but keeps its data/, restore/ and .env
   * (new keys in the zip's .env are added).
   */
  deploy(name: string, zip: string, passphrase?: string): Promise<DeployResult> {
    return this.busy(name, 'deploying', async () => {
      if (!TUB_NAME.test(name)) throw new TubError(400, `tub names must match ${TUB_NAME}`);
      const state = await this.state.read();
      const live = this.tubDir(name);
      const existing = state.tubs[name] !== undefined && existsSync(live);
      const staging = path.join(this.stateDir, 'staging', `${name}-${randomBytes(4).toString('hex')}`);
      let newClient: { provider: ProviderId; client?: string } | undefined;
      let newApp: string | undefined;
      try {
        await extractTubZip(zip, staging, passphrase);
        await rm(path.join(staging, RUN_GUIDE), { force: true });
        let meta: TubMeta;
        try {
          meta = await readMeta(staging);
        } catch (err) {
          throw new TubError(400, (err as Error).message);
        }
        const loaded = await loadImages(path.join(staging, 'images'));
        await rm(path.join(staging, 'images'), { recursive: true, force: true });

        if (existing) {
          const merged = mergeEnv(await readText(path.join(live, '.env')), await readText(path.join(staging, '.env')));
          await rm(path.join(staging, '.env'), { force: true }); // so the 0600 mode applies
          await writeFile(path.join(staging, '.env'), merged, { mode: 0o600 });
        } else if (!existsSync(path.join(staging, '.env')) && meta.init?.length) {
          await run(meta.init[0], meta.init.slice(1), { cwd: staging });
        }

        const buildServices = await buildServicesOf(staging);
        const port = meta.public
          ? (state.tubs[name]?.port ?? allocatePort(state, this.cfg.portRange))
          : undefined;
        const domain = state.tubs[name]?.domain;
        if (domain && !meta.public) {
          throw new TubError(409, `this version has no public service, but the tub is public at ${domain}: make it private first`);
        }
        await this.writeOverride(name, staging, meta, { port, domain });

        const config = await this.compose(name, staging, { port, domain }).config();
        const issues = lintTub({ tubDir: staging, config, meta, takenPorts: takenPorts(state, name) });
        const errors = issues.filter((i) => i.level === 'error');
        if (errors.length) throw new TubError(422, 'the tub did not pass checks', errors);
        if (meta.auth) issues.push(...(await authWarnings(staging, meta, this.cfg.providers)));

        const draft: TubRecord = {
          port,
          fixedPorts: fixedHostPorts(config, meta),
          createdAt: state.tubs[name]?.createdAt ?? new Date().toISOString(),
          ...(domain ? { domain } : {}),
          ...(state.tubs[name]?.auth ? { auth: state.tubs[name].auth } : {}),
          ...(state.tubs[name]?.shebang ? { shebang: state.tubs[name].shebang } : {}),
        };
        newClient = await this.syncAuth(name, staging, meta, draft);
        newApp = await this.syncShebang(name, staging, meta, draft);
        if (meta.shebang) issues.push(...(await shebangWarnings(staging, meta)));
        if (draft.auth?.provider === 'sherlock' && !draft.auth.client) {
          issues.push({ level: 'warning', message: 'sherlock sign-in starts working once the tub has a public address (sherlock only sends users back to https addresses or http://localhost)' });
        }

        if (existing) {
          for (const entry of await readdir(live)) {
            if (!KEEP_ON_UPDATE.has(entry)) await rm(path.join(live, entry), { recursive: true, force: true });
          }
          for (const entry of await readdir(staging)) {
            if (!KEEP_ON_UPDATE.has(entry) || entry === '.env') {
              await rm(path.join(live, entry), { recursive: true, force: true });
              await rename(path.join(staging, entry), path.join(live, entry));
            }
          }
          await mkdir(path.join(live, 'restore'), { recursive: true });
        } else {
          await mkdir(path.join(staging, 'restore'), { recursive: true });
          await rename(staging, live);
        }

        state.tubs[name] = draft;
        await this.state.write(state);
        newClient = undefined; // recorded: from here on it is the tub's
        newApp = undefined;

        // Images that arrived in the zip become this tub's images; the rest are built.
        const fromZip = new Set<string>();
        for (const svc of buildServices) {
          const ref = loaded.get(svc);
          if (ref) {
            await run('docker', ['tag', ref, builtImageName(name, svc)]);
            fromZip.add(svc);
          }
        }
        const compose = this.compose(name, live, { port, domain });
        const toBuild = buildServices.filter((s) => !fromZip.has(s));
        if (toBuild.length) await compose.build(toBuild);
        await compose.up({ recreate: !!existing });
        // The public service's port may have changed.
        if (domain) await this.requireEdge().setRoutes(await this.routes(state));

        return {
          name,
          created: !existing,
          port,
          url: this.url(port),
          publicUrl: domain ? `https://${domain}` : undefined,
          warnings: issues.filter((i) => i.level === 'warning'),
          built: toBuild,
        };
      } catch (err) {
        if (newClient) await this.cfg.providers?.release(newClient.provider, name, newClient.client).catch(() => undefined);
        if (newApp) await this.cfg.shebang?.release(newApp).catch(() => undefined);
        throw err;
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
  }

  /** Export a tub to a zip under .tubd/exports. The caller deletes it when done. */
  export(name: string, opts: { offline?: boolean; passphrase?: string } = {}): Promise<string> {
    return this.busy(name, 'exporting', async () => {
      const state = await this.known(name);
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      const compose = this.compose(name, dir, state.tubs[name]);
      const hasExport = 'export' in (await compose.config(['tub-export'])).services;

      const running = new Set((await compose.ps()).filter((s) => s.state === 'running').map((s) => s.service));
      const paused = meta.export.quiesce.filter((s) => running.has(s));
      const extras = await tempDir('tubd-export-');
      try {
        if (hasExport) {
          if (paused.length) await compose.stop(paused);
          await mkdir(path.join(dir, 'restore'), { recursive: true });
          await compose.runOnce('tub-export', 'export');
        }
        await mkdir(path.join(extras, 'images'));
        await saveImages(name, dir, meta, path.join(extras, 'images'), opts.offline ?? false, compose);
        await writeFile(
          path.join(extras, RUN_GUIDE),
          runGuide(meta, { encrypted: !!opts.passphrase, offline: !!opts.offline, hasExport }),
        );
        const exportsDir = path.join(this.stateDir, 'exports');
        await mkdir(exportsDir, { recursive: true });
        const out = path.join(exportsDir, `${name}-${Date.now()}.tub.zip`);
        await writeTubZip({ tubDir: dir, out, exclude: meta.export.exclude, extrasDir: extras, passphrase: opts.passphrase });
        return out;
      } finally {
        if (paused.length) await compose.start(paused);
        await rm(extras, { recursive: true, force: true });
      }
    });
  }

  start(name: string): Promise<void> {
    return this.busy(name, 'starting', async () => {
      const state = await this.known(name);
      await this.compose(name, this.tubDir(name), state.tubs[name]).up();
    });
  }

  stop(name: string): Promise<void> {
    return this.busy(name, 'stopping', async () => {
      const state = await this.known(name);
      await this.compose(name, this.tubDir(name), state.tubs[name]).stop();
    });
  }

  async logs(name: string, service: string | undefined, tail: number): Promise<string> {
    const state = await this.known(name);
    return this.compose(name, this.tubDir(name), state.tubs[name]).logs(service, tail);
  }

  /** Stops the tub and deletes its folder and data. Not reversible. */
  remove(name: string): Promise<void> {
    return this.busy(name, 'deleting', async () => {
      const state = await this.known(name);
      if (state.tubs[name].domain) {
        // Take the address down first, so it never points at nothing.
        await this.unpublish(name, state);
        await this.state.write(state);
      }
      await this.compose(name, this.tubDir(name), state.tubs[name]).down().catch(() => undefined);
      const auth = state.tubs[name].auth;
      if (auth) await this.cfg.providers?.release(auth.provider, name, auth.client).catch((e: Error) => console.error(`could not delete ${name}'s ${auth.provider} client: ${e.message}`));
      if (state.tubs[name].shebang) await this.cfg.shebang?.release(name).catch((e: Error) => console.error(`could not delete ${name}'s shebang services app: ${e.message}`));
      const built = await buildServicesOf(this.tubDir(name)).catch(() => []);
      for (const svc of built) {
        await run('docker', ['image', 'rm', builtImageName(name, svc)]).catch(() => undefined);
      }
      await rm(this.tubDir(name), { recursive: true, force: true });
      await rm(this.overrideFile(name), { force: true });
      delete state.tubs[name];
      await this.state.write(state);
    });
  }
  /**
   * Gives the tub a public address, https://<label>.<domain>, through the
   * instance's tunnel. The label defaults to the tub's name. Setting a new
   * label moves the address; the old record is deleted.
   */
  setDomain(name: string, label?: string): Promise<TubInfo> {
    return this.busy(name, 'publishing', async () => {
      const state = await this.known(name);
      const edge = this.requireEdge();
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      if (!meta.public) throw new TubError(400, 'this tub has no public service (public in tub.yaml)');
      const hostname = edge.hostname(label || name);
      const rec = state.tubs[name];
      const prev = rec.domain;
      if (prev === hostname) return this.info(name, state);
      const holder = Object.entries(state.tubs).find(([n, r]) => n !== name && r.domain === hostname);
      if (holder) throw new TubError(409, `${hostname} belongs to tub ${holder[0]}`);
      await edge.checkFree(name, hostname);

      rec.domain = hostname;
      const prevAuth = rec.auth;
      try {
        await this.syncAuth(name, dir, meta, rec);
        await this.writeOverride(name, dir, meta, rec);
        await this.compose(name, dir, rec).up();
        await edge.setRoutes(await this.routes(state));
        await edge.addRecord(name, hostname);
      } catch (err) {
        // Put the tub back the way it was; a failure here leaves at worst an
        // unused route, which the next change rewrites.
        if (prev) rec.domain = prev;
        else delete rec.domain;
        await this.syncAuth(name, dir, meta, rec).catch(() => undefined);
        if (!rec.auth && prevAuth) rec.auth = prevAuth;
        await this.writeOverride(name, dir, meta, rec).catch(() => undefined);
        await this.compose(name, dir, rec).up().catch(() => undefined);
        await edge.setRoutes(await this.routes(state)).catch(() => undefined);
        throw err;
      }
      await this.state.write(state);
      if (prev) await edge.removeRecord(name, prev).catch((e: Error) => console.error(`could not delete the record for ${prev}: ${e.message}`));
      return this.info(name, state);
    });
  }

  /** Takes the tub's public address down. It stays reachable on the LAN. */
  clearDomain(name: string): Promise<TubInfo> {
    return this.busy(name, 'unpublishing', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      if (!rec.domain) return this.info(name, state);
      await this.unpublish(name, state);
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      await this.syncAuth(name, dir, meta, rec).catch((e: Error) => console.error(`${name}: sign-in callbacks not updated: ${e.message}`));
      await this.state.write(state);
      await this.writeOverride(name, dir, meta, rec);
      await this.compose(name, dir, rec).up();
      return this.info(name, state);
    });
  }

  /** Deletes the record, then the route. Updates `state` in memory only. */
  private async unpublish(name: string, state: InstanceState): Promise<void> {
    const domain = state.tubs[name].domain;
    if (!domain) return;
    const edge = this.cfg.edge;
    if (!edge?.enabled) {
      delete state.tubs[name].domain; // the tunnel is already gone
      return;
    }
    await edge.removeRecord(name, domain);
    delete state.tubs[name].domain;
    await edge.setRoutes(await this.routes(state));
  }

  /** Sign-in providers, and which tubs use each. Never includes secrets. */
  async authProviders(): Promise<ProvidersStatus & { usedBy: Partial<Record<ProviderId, string[]>> }> {
    if (!this.cfg.providers) throw new TubError(501, 'this tubd was started without sign-in providers');
    return { ...this.cfg.providers.status(), usedBy: usedBy(await this.state.read()) };
  }

  updateAuthProviders(u: ProvidersUpdate): Promise<ProvidersStatus & { usedBy: Partial<Record<ProviderId, string[]>> }> {
    return this.exclusive(async () => {
      if (!this.cfg.providers) throw new TubError(501, 'this tubd was started without sign-in providers');
      const using = usedBy(await this.state.read());
      return { ...(await this.cfg.providers.update(u, using)), usedBy: using };
    });
  }

  /**
   * The link that takes a tub's own Clerk application into the owner's Clerk
   * account, or `claimed: true` once they have used it (then tubd forgets it).
   */
  clerkClaim(name: string): Promise<{ claimed: boolean; claimUrl?: string }> {
    return this.exclusive(async () => {
      const state = await this.known(name);
      const auth = state.tubs[name].auth;
      if (auth?.provider !== 'clerk' || !auth.claimUrl) throw new TubError(409, `${name} has no Clerk application waiting to be claimed`);
      const env = await readText(path.join(this.tubDir(name), '.env'));
      const sk = /^CLERK_SECRET_KEY=(.*)$/m.exec(env)?.[1]?.trim();
      if (sk && (await this.cfg.providers!.clerkClaimed(sk))) {
        delete auth.claimUrl;
        await this.state.write(state);
        return { claimed: true };
      }
      return { claimed: false, claimUrl: auth.claimUrl };
    });
  }

  auth0Connect() {
    return this.providers().auth0Connect();
  }

  auth0ConnectStatus() {
    return this.providers().auth0ConnectStatus();
  }

  private providers(): Providers {
    if (!this.cfg.providers) throw new TubError(501, 'this tubd was started without sign-in providers');
    return this.cfg.providers;
  }

  tunnelStatus(): Promise<TunnelStatus> {
    return this.cfg.edge?.status() ?? Promise.resolve({ enabled: false, connect: false });
  }

  /**
   * Publishes the dashboard through the tunnel when it is configured and the
   * tunnel is on, and brings the routes up to date. Run at start and after
   * the tunnel turns on.
   */
  syncDashboard(): Promise<void> {
    return this.exclusive(async () => {
      const edge = this.cfg.edge;
      if (!edge?.dashboardHost) return;
      await edge.publishDashboard();
      await edge.setRoutes(await this.routes(await this.state.read()));
      console.log(`dashboard published at https://${edge.dashboardHost}`);
    });
  }

  /**
   * Connect Cloudflare: returns at once with the link for the owner; once
   * they authorize, public addresses turn on by themselves (GET /v1/tunnel
   * shows progress).
   */
  async tunnelLogin(): Promise<TunnelStatus> {
    const edge = this.edge();
    const { done } = edge.login();
    done
      .then(async (cert) => {
        if (!cert) return;
        await this.exclusive(() => edge.enableLogin(cert));
        await this.syncDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));
      })
      .catch((err: Error) => {
        edge.loginFailed(err);
        console.error(`Connect Cloudflare failed: ${err.message}`);
      });
    return edge.status();
  }

  /** The Cloudflare consent URL; Cloudflare's answer comes back through the dashboard at `returnTo`. */
  tunnelConnect(returnTo: string): { url: string } {
    return { url: this.edge().connectUrl(returnTo) };
  }

  /** Finishes Connect Cloudflare; the owner then picks one of the domains. */
  tunnelConnectFinish(code: string, state: string): Promise<{ zones: string[] }> {
    return this.edge().connectFinish(code, state);
  }

  /** Turns public addresses on with an API token, or with the finished Cloudflare sign-in if there is none. */
  async enableTunnel(domain: string, token?: string): Promise<TunnelStatus> {
    const st = await this.exclusive(() => {
      if (!this.cfg.edge) throw new TubError(501, 'this tubd was started without tunnel support');
      return this.cfg.edge.enable(domain, token);
    });
    await this.syncDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));
    return st;
  }

  /** Takes every public address down, deletes the tunnel and forgets the token. */
  disableTunnel(): Promise<TunnelStatus> {
    return this.exclusive(async () => {
      const edge = this.requireEdge();
      const state = await this.state.read();
      const published = Object.keys(state.tubs).filter((n) => state.tubs[n].domain);
      // Records first: they are what points the world at this instance. The
      // routes go with the tunnel.
      await edge.unpublishDashboard().catch((e: Error) => console.error(`dashboard record not removed: ${e.message}`));
      for (const name of published) {
        await edge.removeRecord(name, state.tubs[name].domain ?? '');
        delete state.tubs[name].domain;
        await this.state.write(state);
      }
      await edge.disable();
      for (const name of published) {
        const dir = this.tubDir(name);
        try {
          const meta = await readMeta(dir);
          await this.syncAuth(name, dir, meta, state.tubs[name]).catch((e: Error) => console.error(`${name}: sign-in callbacks not updated: ${e.message}`));
          await this.state.write(state);
          await this.writeOverride(name, dir, meta, state.tubs[name]);
          await this.compose(name, dir, state.tubs[name]).up();
        } catch (err) {
          console.error(`could not take tub ${name} off the edge network: ${(err as Error).message}`);
        }
      }
      await edge.removeNetwork();
      return edge.status();
    });
  }
}

function usedBy(state: InstanceState): Partial<Record<ProviderId, string[]>> {
  const out: Partial<Record<ProviderId, string[]>> = {};
  for (const [name, rec] of Object.entries(state.tubs)) {
    if (rec.auth) (out[rec.auth.provider] ??= []).push(name);
  }
  return out;
}

/** Sets these keys in a .env file, replacing earlier values; keeps it private. */
export async function setEnv(file: string, values: Record<string, string>): Promise<void> {
  const lines = (await readText(file)).split('\n').filter((l, i, all) => l !== '' || i < all.length - 1);
  const left = new Map(Object.entries(values));
  const out = lines.map((l) => {
    const k = /^\s*([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1];
    if (k && left.has(k)) {
      const v = left.get(k)!;
      left.delete(k);
      return `${k}=${v}`;
    }
    return l;
  });
  for (const [k, v] of left) out.push(`${k}=${v}`);
  await rm(file, { force: true });
  await writeFile(file, out.join('\n') + '\n', { mode: 0o600 });
}

/** Warns when compose.yaml never passes the provider's credentials to a service. */
async function authWarnings(dir: string, meta: TubMeta, providers: Providers | undefined): Promise<LintIssue[]> {
  if (!meta.auth || !providers) return [];
  const provider = meta.auth.provider === 'default' ? providers.default : meta.auth.provider;
  const text = await readText(path.join(dir, 'compose.yaml'));
  const out: LintIssue[] = [];
  if (!PROVIDER_ENV[provider].some((k) => text.includes(k))) {
    out.push({ level: 'warning', message: `tub.yaml asks for ${provider} sign-in, but compose.yaml never passes ${PROVIDER_ENV[provider].join(', ')} to a service` });
  }
  return out;
}

/** Warns when compose.yaml never passes a requested service's credentials to a service. */
async function shebangWarnings(dir: string, meta: TubMeta): Promise<LintIssue[]> {
  const text = await readText(path.join(dir, 'compose.yaml'));
  return (meta.shebang ?? [])
    .filter((s) => !SERVICES_ENV[s].some((k) => text.includes(k)))
    .map((s) => ({ level: 'warning' as const, message: `tub.yaml asks for shebang ${s}, but compose.yaml never passes ${SERVICES_ENV[s].join(', ')} to a service` }));
}

/** Whether the tub's own compose.yaml lists networks (or a network mode) for this service. */
async function declaresNetworks(dir: string, service: string): Promise<boolean> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as {
    services?: Record<string, { networks?: unknown; network_mode?: unknown }>;
  };
  const svc = raw.services?.[service];
  return svc?.networks !== undefined || svc?.network_mode !== undefined;
}

/** Services in a tub's own compose.yaml that build an image from source. */
async function buildServicesOf(dir: string): Promise<string[]> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as { services?: Record<string, { build?: unknown }> };
  return Object.entries(raw.services ?? {})
    .filter(([, s]) => s && s.build !== undefined)
    .map(([n]) => n);
}

/** The name an image has in the tub's own compose.yaml, used outside tubd. */
async function baseImageName(dir: string, meta: TubMeta, service: string): Promise<string> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as {
    name?: string;
    services?: Record<string, { image?: string }>;
  };
  return raw.services?.[service]?.image ?? `${raw.name ?? meta.name}-${service}`;
}

/**
 * images/<service>.tar for every built service, tagged with the tub's own
 * compose name so `docker compose up` finds it outside tubd. Offline exports
 * also carry every public image as images/pulled-<n>.tar.
 */
async function saveImages(tub: string, dir: string, meta: TubMeta, out: string, offline: boolean, compose: TubCompose) {
  for (const svc of await buildServicesOf(dir)) {
    const base = await baseImageName(dir, meta, svc);
    await run('docker', ['tag', builtImageName(tub, svc), base]);
    await run('docker', ['save', '-o', path.join(out, `${svc}.tar`), base]);
  }
  if (offline) {
    const { pulled } = await compose.images();
    let i = 0;
    for (const img of pulled) await run('docker', ['save', '-o', path.join(out, `pulled-${i++}.tar`), img]);
  }
}

/** Loads images/*.tar; returns service name -> loaded image for <service>.tar files. */
async function loadImages(dir: string): Promise<Map<string, string>> {
  const loaded = new Map<string, string>();
  if (!existsSync(dir)) return loaded;
  for (const f of (await readdir(dir)).filter((f) => f.endsWith('.tar')).sort()) {
    const out = await run('docker', ['load', '-i', path.join(dir, f)]);
    const ref = /Loaded image(?: ID)?: (\S+)/.exec(out)?.[1];
    if (ref && !f.startsWith('pulled-')) loaded.set(f.slice(0, -4), ref);
  }
  return loaded;
}

async function readText(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

/** Live values win; keys only the incoming file has are appended. */
export function mergeEnv(live: string, incoming: string): string {
  const key = (l: string) => /^\s*([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1];
  const have = new Set(live.split('\n').map(key).filter(Boolean));
  const added = incoming.split('\n').filter((l) => {
    const k = key(l);
    return k !== undefined && !have.has(k);
  });
  const base = live.endsWith('\n') || live === '' ? live : live + '\n';
  return added.length ? base + added.join('\n') + '\n' : base;
}
