// Docker Compose for one tub: its own compose.yaml plus tubd's override,
// under the project name tub-<name> (TUBD_PROJECT_PREFIX changes tub-).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ComposeConfig } from './lint.ts';
import { PROJECT_PREFIX } from './override.ts';
import { run, RunError } from './run.ts';

export interface ServiceStatus {
  service: string;
  state: string;
  health: string;
  exitCode: number;
}

export class TubCompose {
  readonly project: string;
  private readonly tubDir: string;
  private readonly overrideFile: string;
  private readonly env: Record<string, string>;
  /** Runs before every start: makes images that aren't built from the folder (a site's workerd). */
  private readonly beforeUp?: () => Promise<void>;

  constructor(name: string, tubDir: string, overrideFile: string, env: Record<string, string>, opts: { beforeUp?: () => Promise<void> } = {}) {
    this.project = `${PROJECT_PREFIX}${name}`;
    this.tubDir = tubDir;
    this.overrideFile = overrideFile;
    this.env = env;
    this.beforeUp = opts.beforeUp;
  }

  private base(): string[] {
    // compose.override.yaml is read by plain `docker compose up`, so it is read here too, before tubd's own.
    const own = path.join(this.tubDir, 'compose.override.yaml');
    return ['compose', '-p', this.project, '-f', path.join(this.tubDir, 'compose.yaml'), ...(existsSync(own) ? ['-f', own] : []), '-f', this.overrideFile];
  }

  private exec(args: string[], input?: string, onOutput?: (chunk: string) => void): Promise<string> {
    return run('docker', [...this.base(), ...args], { cwd: this.tubDir, env: this.env, input, ...(onOutput ? { onOutput } : {}) });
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
  followLogs(service: string | undefined, tail: number): ChildProcess {
    return spawn('docker', [...this.base(), 'logs', '--no-color', '--follow', '--tail', String(tail), ...(service ? [service] : [])], { cwd: this.tubDir, env: { ...process.env, ...this.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  async config(profiles: string[] = []): Promise<ComposeConfig> {
    const p = profiles.flatMap((x) => ['--profile', x]);
    return JSON.parse(await this.exec([...p, 'config', '--format', 'json'])) as ComposeConfig;
  }

  /**
   * Starts every service. Never builds: missing images are built by build() first.
   * `recreate` after a code update: the tub's files were swapped for new ones,
   * and a container compose would otherwise keep (its definition unchanged)
   * still has the old, deleted files bind-mounted.
   */
  async up(opts: { recreate?: boolean; onOutput?: (chunk: string) => void } = {}): Promise<string> {
    await this.thaw();
    await this.beforeUp?.();
    const up = () => this.exec(['up', '-d', '--remove-orphans', '--no-build', ...(opts.recreate ? ['--force-recreate'] : [])], undefined, opts.onOutput);
    try {
      return await up();
    } catch (err) {
      // Compose recreating a network (its subnet changed) under stopped containers can leave one it
      // can't reconnect. The tub's data is in its folder: remove the containers and start afresh, once.
      if (err instanceof RunError && /is not connected to the network/.test(err.stderr)) {
        await this.exec(['down', '--remove-orphans']).catch(() => undefined);
        try {
          return await up();
        } catch (again) {
          throw explainNetworkError(again);
        }
      }
      throw explainNetworkError(err);
    }
  }
  /** `builder`: a buildx builder to build with (see Builders), instead of the engine's own. */
  build(services: string[], onOutput?: (chunk: string) => void, builder?: string, fresh?: boolean): Promise<string> {
    // Plain progress: lines a log can hold, not a redrawn terminal. fresh: no layer cache, and base images pulled again.
    return this.exec(['--progress', 'plain', 'build', ...(fresh ? ['--no-cache', '--pull'] : []), ...(builder ? ['--builder', builder] : []), ...services], undefined, onOutput);
  }
  /** Pulls the images of the services that aren't built here (a newer :latest, say). */
  pull(onOutput?: (chunk: string) => void): Promise<string> {
    return this.exec(['pull', '--ignore-buildable'], undefined, onOutput);
  }
  async stop(services: string[] = []): Promise<string> {
    await this.thaw();
    return this.exec(['stop', ...services]);
  }
  start(services: string[] = []): Promise<string> {
    return this.exec(['start', ...services]);
  }
  /** `volumes`: also the named volumes (tubd keeps their data in the tub folder, which goes separately). */
  async down(opts: { volumes?: boolean } = {}): Promise<string> {
    await this.thaw();
    return this.exec(['down', '--remove-orphans', ...(opts.volumes ? ['--volumes'] : [])]);
  }
  async runOnce(profile: string, service: string): Promise<string> {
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
