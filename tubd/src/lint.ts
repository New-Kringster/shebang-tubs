// Checks a tub's resolved compose config before it runs. Blocks only what
// breaks moving the tub or collides with another tub; the rest is advice.
import { MESH_SERVICE } from './override.ts';
import path from 'node:path';
import type { TubMeta } from './meta.ts';

/** The parts of `docker compose config --format json` this module reads. */
export interface ComposeConfig {
  services: Record<string, ComposeService>;
}
export interface ComposeService {
  image?: string;
  build?: unknown;
  provider?: unknown;
  ports?: { published?: string | number; target: number; protocol?: string }[];
  volumes?: { type: string; source?: string; target: string }[];
  privileged?: boolean;
  network_mode?: string;
}

/** Host files plain compose projects bind read-only for the time zone. */
const HOST_CLOCK = new Set(['/etc/localtime', '/etc/timezone']);
const DOCKER_SOCKET = /(^|\/)docker\.sock$/;

/** What is said of a service that is no container: Compose runs the program its `provider` names. */
export const PROVIDER = 'uses provider, which starts a program on this machine instead of a container';

/** Whether a path leads out of the tub's folder. */
export function outsideTub(tubDir: string, file: string): boolean {
  const rel = path.relative(tubDir, file);
  return rel.startsWith('..') || path.isAbsolute(rel);
}
/** What is said of a file that is not in the tub's folder. */
export const staysBehind = (what: string): string => `${what} is outside the tub folder, so it would not travel with the tub`;

export interface LintIssue {
  level: 'error' | 'warning';
  service?: string;
  message: string;
}

export interface LintInput {
  tubDir: string;
  config: ComposeConfig;
  meta: TubMeta;
  /** Host ports already held, mapped to who holds them. */
  takenPorts: ReadonlyMap<number, string>;
  /** Named volumes tubd keeps in the tub folder (data/volumes/<name>), so they travel. */
  keptVolumes?: ReadonlySet<string>;
}

export function lintTub({ tubDir, config, meta, takenPorts, keptVolumes = new Set() }: LintInput): LintIssue[] {
  const issues: LintIssue[] = [];
  const services = config.services ?? {};

  for (const p of meta.publics) {
    if (!(p.service in services)) issues.push({ level: 'error', message: `tub.yaml public service "${p.service}" is not in compose.yaml` });
  }
  for (const s of meta.export.quiesce) {
    if (!(s in services)) issues.push({ level: 'error', message: `tub.yaml export.quiesce lists unknown service "${s}"` });
  }
  for (const w of meta.widgets ?? []) {
    if (w.from && !(w.from.service in services)) issues.push({ level: 'error', message: `tub.yaml widget ${w.id} takes its data from "${w.from.service}", which is not in compose.yaml` });
  }

  for (const [name, svc] of Object.entries(services)) {
    // tubd's own mesh sidecar (added by its override, not the tub's): not the tub's to check.
    if (name === MESH_SERVICE) continue;
    if (svc.provider) issues.push({ level: 'error', service: name, message: PROVIDER });
    for (const v of svc.volumes ?? []) {
      if (v.type === 'volume' && v.source && keptVolumes.has(v.source)) {
        // tubd binds it to data/volumes/<name>: it travels.
      } else if (v.type === 'volume' && !v.source) {
        // An anonymous volume (`- /app/node_modules`) is scratch space: fine to run, but it stays behind.
        issues.push({ level: 'warning', service: name, message: `anonymous volume at ${v.target} is not kept with the tub; name it if its data matters` });
      } else if (v.type === 'volume') {
        issues.push({
          level: 'error',
          service: name,
          message: `volume ${v.source} at ${v.target} is external or has its own driver, so its data lives outside the tub and would not travel; declare it as a plain named volume or bind-mount a folder under ./data`,
        });
      } else if (v.type === 'bind' && v.source && HOST_CLOCK.has(v.source)) {
        // The host's clock settings, read-only in countless compose files: harmless, and tubd sets TZ anyway.
      } else if (v.type === 'bind' && v.source && DOCKER_SOCKET.test(v.source)) {
        issues.push({ level: 'error', service: name, message: `mounts the Docker socket (${v.source}), which would give the tub control of every tub on this machine` });
      } else if (v.type === 'bind' && v.source && outsideTub(tubDir, v.source)) {
        issues.push({ level: 'error', service: name, message: staysBehind(`bind mount ${v.source}`) });
      }
    }

    // Public services' ports are replaced by tubd's own mapping.
    if (!meta.publics.some((p) => p.service === name)) {
      for (const p of svc.ports ?? []) {
        const host = Number(p.published);
        if (!host) continue;
        const holder = takenPorts.get(host);
        if (holder) {
          issues.push({ level: 'error', service: name, message: `host port ${host} is already used by ${holder}` });
        }
      }
    }

    if (svc.privileged) issues.push({ level: 'warning', service: name, message: 'runs privileged' });
    if (svc.network_mode === 'host') {
      issues.push({ level: 'warning', service: name, message: 'uses the host network, so its ports can collide with other tubs' });
    }
  }
  return issues;
}

/** Host ports a tub's non-public services publish. */
export function fixedHostPorts(config: ComposeConfig, meta: TubMeta): number[] {
  const out: number[] = [];
  for (const [name, svc] of Object.entries(config.services ?? {})) {
    // The mesh sidecar publishes the main service's port for it.
    if (name === MESH_SERVICE || meta.publics.some((p) => p.service === name)) continue;
    for (const p of svc.ports ?? []) {
      const host = Number(p.published);
      if (host) out.push(host);
    }
  }
  return out;
}
