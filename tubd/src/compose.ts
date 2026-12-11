// Docker Compose for one tub: its own compose.yaml plus tubd's override,
// under the project name tub-<name> (TUBD_PROJECT_PREFIX changes tub-).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ComposeConfig } from './lint.ts';
import { PROJECT_PREFIX } from './override.ts';
import { run } from './run.ts';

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
    return this.exec(['up', '-d', '--remove-orphans', '--no-build', ...(opts.recreate ? ['--force-recreate'] : [])], undefined, opts.onOutput);
  }
  /** `builder`: a buildx builder to build with (see Builders), instead of the engine's own. */
  build(services: string[], onOutput?: (chunk: string) => void, builder?: string): Promise<string> {
    // Plain progress: lines a log can hold, not a redrawn terminal.
    return this.exec(['--progress', 'plain', 'build', ...(builder ? ['--builder', builder] : []), ...services], undefined, onOutput);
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
