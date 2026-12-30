// Docker Compose for one tub: its own compose.yaml plus tubd's override,
// under the project name tub-<name> (TUBD_PROJECT_PREFIX changes tub-).
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ComposeConfig } from './lint.ts';
import { PROJECT_PREFIX } from './override.ts';
import { LOCALE, passedOn, run, RunError } from './run.ts';

export interface ServiceStatus {
  service: string;
  state: string;
  health: string;
  exitCode: number;
}

/**
 * During a replacement Compose first creates <old-ID>_<normal-name>.
 * If interrupted, the next up can try to replace both containers and
 * leave a dependency in Created. Only discard a never-started duplicate
 * whose original container and replacement label both match this project.
 */
export function interruptedReplacements(project: string, listing: string): string[] {
  const rows = listing.trim().split('\n').map(line => line.split(' '));
  const originals = new Map(rows.map(([id, name]) => [name, id]));
  const leftovers: string[] = [];
  for (const [id, name, state, replacement] of rows) {
    if (!id || !/^[a-f0-9]{64}$/.test(id) || state !== 'created' || !replacement) continue;
    const original = `${project}-${replacement}`;
    const oldId = originals.get(original);
    if (oldId && oldId !== id && name === `${oldId.slice(0, 12)}_${original}`) leftovers.push(id);
  }
  return leftovers;
}

/** Compose writes a $ as $$, so its output can be read again. This reads it as what it stands for: a name in it is the one Compose uses. */
const plain = (_: string, v: unknown): unknown => (typeof v === 'string' ? v.replaceAll('$$', '$') : v);

/** The time zone and languages that an .env sets, by a hash of what goes into it: asked once, not before every command. */
const ownLocales = new Map<string, Promise<string[]>>();

export class TubCompose {
  readonly project: string;
  private readonly tubDir: string;
  private readonly overrideFile: string;
  private readonly env: Record<string, string>;
  /** Runs before every start: makes images that aren't built from the folder (a site's workerd). */
  private readonly beforeUp?: () => Promise<void>;
  private readonly replanSubnets?: (output: string) => Promise<boolean>;

  constructor(name: string, tubDir: string, overrideFile: string, env: Record<string, string>, opts: { beforeUp?: () => Promise<void>; replanSubnets?: (output: string) => Promise<boolean> } = {}) {
    this.project = `${PROJECT_PREFIX}${name}`;
    this.tubDir = tubDir;
    this.overrideFile = overrideFile;
    this.env = env;
    this.beforeUp = opts.beforeUp;
    this.replanSubnets = opts.replanSubnets;
  }

  /** `own` false: without the tub's compose files, for a file on stdin. */
  private base(own = true): string[] {
    if (!own) return ['compose', '-p', this.project, '--project-directory', this.tubDir, '-f', '-'];
    // compose.override.yaml is read by plain `docker compose up`, so it is read here too, before tubd's own.
    const override = path.join(this.tubDir, 'compose.override.yaml');
    return ['compose', '-p', this.project, '-f', path.join(this.tubDir, 'compose.yaml'), ...(existsSync(override) ? ['-f', override] : []), '-f', this.overrideFile];
  }

  /** The tub waits for its owner's setup (TubRecord.setup): nothing starts it, whoever asks. */
  held = false;
  /**
   * Keys the owner has yet to give, for a compose file that insists on them
   * (`${KEY:?}`): Compose refuses even to read it without. It gets a "1" for
   * those, only to look at the file; nothing starts with it (`held`).
   */
  unanswered: ReadonlySet<string> | undefined;

  /** What Compose gets beside what every command does: the tub's TUB_* variables, and what keeps the tub's own choices the tub's. */
  private async ownEnv(): Promise<Record<string, string | undefined>> {
    return {
      // A variable Compose was started with beats the one in the tub's .env. For the time zone and language the tub's wins.
      ...Object.fromEntries((await this.ownLocale()).map((key) => [key, undefined])),
      ...this.env,
      // A tub is built as the folder of files it is: Docker's build tools don't look for a git repository around it.
      BUILDX_GIT_INFO: '0',
    };
  }

  /** Which of those the tub's .env sets. Compose says so: only it knows when a value comes out empty, and then tubd's stays. */
  private async ownLocale(): Promise<string[]> {
    const dotenv = await readFile(path.join(this.tubDir, '.env'), 'utf8').catch(() => '');
    const named = new Set([...dotenv.matchAll(/^\s*(?:export\s+)?([A-Z_]+)\s*[=:]/gm)].map((m) => m[1]!).filter((key) => LOCALE.test(key)));
    if (!named.size) return [];
    const hash = createHash('sha256').update(JSON.stringify([dotenv, this.env])).digest('hex');
    let set = ownLocales.get(hash);
    if (!set) {
      const asked = { services: {}, 'x-values': Object.fromEntries([...named].map((key) => [key, `\${${key}-}`])) };
      const env = { ...Object.fromEntries([...named].map((key) => [key, undefined])), ...this.env };
      set = run('docker', [...this.base(false), 'config', '--format', 'json'], { cwd: this.tubDir, env, input: JSON.stringify(asked) })
        .then((out) => Object.entries((JSON.parse(out) as { 'x-values': Record<string, string> })['x-values']).filter(([, value]) => value).map(([key]) => key));
      ownLocales.set(hash, set);
    }
    return set.catch(() => {
      // Compose says why in answer to the command this is for.
      ownLocales.delete(hash);
      return [];
    });
  }

  private async exec(args: string[], input?: string, onOutput?: (chunk: string) => void, base = this.base()): Promise<string> {
    const env = await this.ownEnv();
    for (;;) {
      try {
        return await run('docker', [...base, ...args], { cwd: this.tubDir, env, input, ...(onOutput ? { onOutput } : {}) });
      } catch (err) {
        const key = err instanceof RunError ? /required variable ([A-Za-z_][A-Za-z0-9_]*) is missing a value/.exec(err.stderr)?.[1] : undefined;
        if (!key || env[key] !== undefined || !(this.held || this.unanswered?.has(key))) throw err;
        env[key] = '1';
      }
    }
  }

  /**
   * A paused tub's containers are frozen: Docker won't stop, remove or
   * recreate them. Anything that would is preceded by this, so a paused tub
   * can still be stopped, updated or deleted.
   */
  private async thaw(): Promise<void> {
    const paused = (await this.exec(['ps', '-q', '--status', 'paused']).catch(() => '')).trim();
    if (paused) await this.exec(['unpause']).catch(() => undefined);
  }

  /** Freezes every process of the tub, memory and all (`docker pause`). */
  pause(): Promise<string> {
    return this.exec(['pause']);
  }
  /** Lets a paused tub carry on where it was. */
  unpause(): Promise<string> {
    return this.exec(['unpause']);
  }

  /** `docker compose logs --follow`: the caller reads stdout and kills it when done. */
  async followLogs(service: string | undefined, tail: number): Promise<ChildProcess> {
    return spawn('docker', [...this.base(), 'logs', '--no-color', '--follow', '--tail', String(tail), ...(service ? [service] : [])], { cwd: this.tubDir, env: { ...passedOn(), ...(await this.ownEnv()) }, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  async config(profiles: string[] = [], flags: string[] = []): Promise<ComposeConfig> {
    const p = profiles.flatMap((x) => ['--profile', x]);
    return JSON.parse(await this.exec([...p, 'config', '--format', 'json', ...flags]), plain) as ComposeConfig;
  }

  /**
   * config() with the services of an export or a snapshot in it. Also when
   * they couldn't run as they are, where Compose has the flags for that: an
   * env file of theirs may be one the app has yet to make.
   */
  exportConfig(): Promise<ComposeConfig> {
    return this.config(['tub-export']).catch((err: unknown) =>
      this.config(['tub-export'], ['--no-env-resolution', '--no-consistency']).catch(() => {
        throw err;
      }));
  }

  /** The same values, with the variables in them filled in as Compose does it in the tub's compose files. */
  async fillIn<T>(values: T): Promise<T> {
    const out = await this.exec(['config', '--format', 'json'], JSON.stringify({ services: {}, 'x-values': values }), undefined, this.base(false));
    return (JSON.parse(out, plain) as { 'x-values': T })['x-values'];
  }

  /**
   * Starts every service. Never builds: missing images are built by build() first.
   * `recreate` after a code update: the tub's files were swapped for new ones,
   * and a container compose would otherwise keep (its definition unchanged)
   * still has the old, deleted files bind-mounted.
   */
  async up(opts: { recreate?: boolean; repair?: boolean; onOutput?: (chunk: string) => void } = {}): Promise<string> {
    if (this.held) return '';
    await this.thaw();
    await this.beforeUp?.();
    if (opts.recreate || opts.repair) {
      const listing = await run('docker', ['ps', '-a', '--no-trunc', '--filter', `label=com.docker.compose.project=${this.project}`,
        '--format', '{{.ID}} {{.Names}} {{.State}} {{.Label "com.docker.compose.replace"}}']);
      const leftovers = interruptedReplacements(this.project, listing);
      if (leftovers.length) {
        opts.onOutput?.('Cleaning up unstarted replacements from an interrupted deployment.\n');
        await run('docker', ['rm', ...leftovers]); // Never force or remove volumes.
      }
    }
    const up = async () => {
      const output = await this.exec(['up', '-d', '--remove-orphans', '--no-build', ...(opts.recreate ? ['--force-recreate'] : [])], undefined, opts.onOutput);
      // Compose leaves networks omitted from the new config behind on redeploy.
      // Only collect empty compatibility bridges belonging to this exact project.
      const ids = await run('docker', ['network', 'ls', '-q', '--no-trunc', '--filter', 'dangling=true',
        '--filter', `label=tubd.ipv4-compat=${this.project}`, '--filter', `label=com.docker.compose.project=${this.project}`]).catch(() => '');
      if (ids.trim()) await run('docker', ['network', 'rm', ...ids.trim().split(/\s+/)]).catch(() => undefined);
      return output;
    };
    let reconnected = false;
    let replans = 0;
    for (;;) {
      try {
        return await up();
      } catch (err) {
        // Docker creates networks before containers. Another instance may have taken a
        // planned block between inspection and creation. Retry only a changed plan,
        // without replaying the build, data hooks or the rest of the deployment.
        if (err instanceof RunError && /pool overlaps|overlaps with other one/i.test(err.stderr) &&
            replans < 3 && await this.replanSubnets?.(err.stderr)) {
          replans++;
          opts.onOutput?.('Another Docker network took a subnet. Retrying with a free block.\n');
          continue;
        }
        // A subnet change under stopped containers can leave a stale connection.
        if (!reconnected && err instanceof RunError && /is not connected to the network/.test(err.stderr)) {
          reconnected = true;
          await this.exec(['down', '--remove-orphans']).catch(() => undefined);
          continue;
        }
        throw explainNetworkError(err);
      }
    }
  }
  /** `builder`: a buildx builder to build with (see Builders), instead of the engine's own. */
  build(services: string[], onOutput?: (chunk: string) => void, builder?: string, fresh?: boolean): Promise<string> {
    // Plain progress: lines a log can hold, not a redrawn terminal. fresh: no layer cache, and base images pulled again.
    return this.exec(['--progress', 'plain', 'build', ...(fresh ? ['--no-cache', '--pull'] : []), ...(builder ? ['--builder', builder] : []), ...services], undefined, onOutput);
  }
  /** Pulls the images of these services again (a newer :latest, say). */
  pull(services: string[], onOutput?: (chunk: string) => void): Promise<string> {
    return this.exec(['pull', ...services], undefined, onOutput);
  }
  async stop(services: string[] = []): Promise<string> {
    await this.thaw();
    return this.exec(['stop', ...services]);
  }
  async start(services: string[] = []): Promise<string> {
    if (this.held) return '';
    return this.exec(['start', ...services]);
  }
  /** `volumes`: also the named volumes (tubd keeps their data in the tub folder, which goes separately). */
  async down(opts: { volumes?: boolean } = {}): Promise<string> {
    await this.thaw();
    return this.exec(['down', '--remove-orphans', ...(opts.volumes ? ['--volumes'] : [])]);
  }
  async runOnce(profile: string, service: string): Promise<string> {
    // `run` starts what the service depends on.
    if (this.held) return '';
    await this.thaw();
    return this.exec(['--profile', profile, 'run', '--rm', service]);
  }
  logs(service: string | undefined, tail: number): Promise<string> {
    return this.exec(['logs', '--no-color', '--tail', String(tail), ...(service ? [service] : [])]);
  }

  /** The container running a service now, if any. */
  async containerId(service: string): Promise<string | undefined> {
    return (await this.exec(['ps', '-q', service]).catch(() => '')).trim().split('\n')[0] || undefined;
  }

  /** Every service's lines since a time, each with Docker's timestamp: `service-1  | 2026-…Z text`. */
  logsSince(since: string, tail: number): Promise<string> {
    return this.exec(['logs', '--no-color', '--timestamps', '--since', since, '--tail', String(tail)]);
  }

  async ps(): Promise<ServiceStatus[]> {
    const out = await this.exec(['ps', '-a', '--format', 'json']);
    // Compose prints one JSON object per line (older versions: one array).
    const rows: Record<string, unknown>[] = out.trim().startsWith('[')
      ? JSON.parse(out)
      : out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return rows.map((r) => ({
      service: String(r.Service),
      state: String(r.State),
      health: String(r.Health ?? ''),
      exitCode: Number(r.ExitCode ?? 0),
    }));
  }

  /** Images this tub uses, split into the ones it builds and the public ones it pulls. */
  async images(): Promise<{ built: string[]; pulled: string[] }> {
    const cfg = await this.config();
    const built = new Set<string>();
    const pulled = new Set<string>();
    for (const [name, svc] of Object.entries(cfg.services)) {
      if (svc.build) built.add(svc.image ?? `${this.project}-${name}`);
      else if (svc.image) pulled.add(svc.image);
    }
    return { built: [...built], pulled: [...pulled] };
  }
}

/**
 * Docker's own words when a network can't be made, said in terms an agent can act on. tubd gives
 * the tub's networks subnets of its own, so this means a network it doesn't cover (one
 * compose.override.yaml adds) or one that took a tub's addresses a moment before.
 */
export function explainNetworkError(err: unknown): unknown {
  const text = err instanceof Error ? err.message : String(err);
  const tail = err instanceof RunError ? err.stderr : '';
  const all = `${text}\n${tail}`;
  // The same error, so callers still see its exit code and output, with the reason put first.
  const say = (msg: string) => {
    // Docker's own line (from its output, not the summary that quotes it).
    const line = `${tail}\n${text}`.split('\n').find((l) => /subnetted|overlap/i.test(l))?.trim() ?? text;
    if (err instanceof Error) {
      err.message = `${msg} (Docker: ${line})`;
      return err;
    }
    return new Error(`${msg} (Docker: ${line})`);
  };
  if (/fully subnetted/i.test(all)) return say("Docker has no addresses left for a network of this tub's own. tubd gives a tub's networks small subnets, but not one that compose.override.yaml declares: give it addresses (ipam) there, or remove networks nothing uses (docker network prune)");
  if (/overlaps with other one|pool overlaps/i.test(all)) return say("another network took this tub's addresses just now; start or deploy it again and tubd picks new ones");
  return err;
}
