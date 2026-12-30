// Checks a tub's resolved compose config before it runs. Blocks only what
// breaks moving the tub or collides with another tub; the rest is advice.
import { readlinkSync } from 'node:fs';
import path from 'node:path';
import { TubError } from './errors.ts';
import { isIconFile } from './icons.ts';
import { MESH_SERVICE } from './override.ts';
import type { TubMeta } from './meta.ts';

/** The parts of `docker compose config --format json` this module reads. */
export interface ComposeConfig {
  services: Record<string, ComposeService>;
  secrets?: Record<string, { file?: string; environment?: string }>;
  configs?: Record<string, { file?: string; content?: string }>;
}
export interface ComposeService {
  image?: string;
  build?: { context?: string; dockerfile?: string; additional_contexts?: Record<string, string>; ssh?: string[]; cache_from?: string[]; cache_to?: string[] };
  provider?: unknown;
  security_opt?: string[];
  use_api_socket?: boolean;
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

/** What is said of a file that is not in the tub's folder, after its name. */
export const OUTSIDE = 'is outside the tub folder, so it would not travel with the tub';
type Kind = 'file' | 'folder' | 'file or folder';
/** What is said of a link out of it, and what to do instead. */
const linkOut = (is: Kind) => `is a link out of the tub folder, so it would not travel with the tub. Replace the link with the ${is} itself${is === 'file' ? '' : ', or mount the other disk at that folder'}`;
/** Linux gives up on a path after as many. */
const MAX_LINKS = 40;

/**
 * Why a file would not travel with the tub, or undefined when it does: it is
 * in the folder, and so is what any link on the way leads to. That goes by
 * what the links say, not by what is there now: the tub is checked in another
 * folder than it runs in, and may make the file later. So an absolute link
 * never stays in the tub. `dataOf`: the folder of the tub whose data/ and
 * restore/ it will have, if not its own. `is`: what the file is, where that is known.
 */
export function leavesTub(tubDir: string, file: string, dataOf = tubDir, is: Kind = 'file or folder'): string | undefined {
  const rel = path.relative(tubDir, file);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return OUTSIDE;
  // This stands for bytes that are no text. Compose's output doesn't say which.
  if (rel.includes('\ufffd')) return 'can\'t be checked: the path contains bytes that aren\'t valid UTF-8, so Tubs can\'t tell which file Docker would open';
  // A name on disk need not be text, so these hold a byte in each character.
  const left = Buffer.from(rel).toString('latin1').split('/');
  const at: string[] = [];
  let links = 0;
  while (left.length) {
    const part = left.shift()!;
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!at.length) return linkOut(is);
      at.pop();
      continue;
    }
    at.push(part);
    let to: string;
    try {
      to = readlinkSync(Buffer.concat([Buffer.from(`${at[0] === 'data' || at[0] === 'restore' ? dataOf : tubDir}/`), Buffer.from(at.join('/'), 'latin1')]), 'buffer').toString('latin1');
    } catch (err) {
      // No link, or nothing there yet.
      if (['EINVAL', 'ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code!)) continue;
      return `can't be checked: ${(err as Error).message.split(',')[0]}`;
    }
    if (to.startsWith('/') || ++links > MAX_LINKS) return linkOut(is);
    at.pop();
    left.unshift(...to.split('/'));
  }
  return undefined;
}

/** Those of the tub's own that are folders. */
const FOLDERS = new Set(['data', 'restore', 'images']);

/** Which of these files of the tub in `tubDir` leave its folder. */
export function strays(tubDir: string, files: readonly string[]): LintIssue[] {
  return files.flatMap((name) => {
    const why = leavesTub(tubDir, path.join(tubDir, name), tubDir, FOLDERS.has(name) ? 'folder' : 'file');
    return why ? [{ level: 'error' as const, message: `${name} ${why}` }] : [];
  });
}

/** Refuses a tub that has errors among these. */
export function refuse(issues: readonly LintIssue[]): void {
  const errors = issues.filter((i) => i.level === 'error');
  if (errors.length) throw new TubError(422, 'the tub did not pass checks', errors);
}

/** Refuses the tub in `tubDir` when one of these files of it leaves its folder: to do before tubd opens them. */
export function checkOwn(tubDir: string, files: readonly string[]): void {
  refuse(strays(tubDir, files));
}

/** What is said of a file that leaves the tub. A link is shown by its place in the tub. */
function leaving(tubDir: string, what: string, file: string, dataOf?: string): string | undefined {
  const at = path.resolve(tubDir, file);
  const why = leavesTub(tubDir, at, dataOf);
  return why && `${what} ${why === OUTSIDE ? file : path.relative(tubDir, at)} ${why}`;
}

/**
 * The files Compose, or a build it starts, reads by itself for a service,
 * beside its mounts: what to call each, and its path. `env_file` and
 * `label_file` are not in the resolved config (see compose-files.ts).
 */
function filesOf(svc: ComposeService, tubDir: string, dataOf?: string): [what: string, file: string][] {
  const out: [string, string][] = [];
  for (const opt of svc.security_opt ?? []) {
    const profile = /^seccomp[:=](.+)$/.exec(opt)?.[1];
    if (profile && profile !== 'unconfined') out.push(['seccomp profile', profile]);
  }
  const { context = '', dockerfile, additional_contexts, ssh, cache_from, cache_to } = svc.build ?? {};
  // Compose makes the paths of folders full. The rest is an address, an image or another service.
  const local = path.isAbsolute(context);
  const leaves = local && leavesTub(tubDir, context, dataOf);
  if (leaves) out.push(['build context', context]);
  else if (dockerfile && (local || path.isAbsolute(dockerfile))) out.push(['dockerfile', path.resolve(context, dockerfile)]);
  if (local && !leaves) out.push(['ignore file', path.join(context, '.dockerignore')]);
  for (const at of Object.values(additional_contexts ?? {})) {
    const layout = /^oci-layout:\/\/(.*)$/.exec(at)?.[1];
    if (layout !== undefined || path.isAbsolute(at)) out.push(['build context', layout ?? at]);
  }
  for (const key of ssh ?? []) if (key.includes('=')) for (const file of key.slice(key.indexOf('=') + 1).split(',')) out.push(['build ssh key', file]);
  // As in type=local,src=folder. A field with a comma in it is quoted.
  for (const cache of [...(cache_from ?? []), ...(cache_to ?? [])]) {
    for (const [, quoted, field = quoted!.replaceAll('""', '"')] of cache.matchAll(/"((?:[^"]|"")*)"|([^,"]+)/g)) {
      const folder = /^\s*(?:src|dest)\s*=(.*)$/i.exec(field)?.[1];
      if (folder) out.push(['build cache', folder.trim()]);
    }
  }
  return out;
}

export interface LintIssue {
  level: 'error' | 'warning';
  service?: string;
  message: string;
}

export interface LintInput {
  tubDir: string;
  /** The folder of the tub whose data/ and restore/ it will run with, if not its own. */
  dataOf?: string;
  config: ComposeConfig;
  meta: TubMeta;
  /** The same with the tub-export profile on: services tubd runs by itself, for an export or a snapshot. */
  exporting?: ComposeConfig;
  /** Host ports already held, mapped to who holds them. */
  takenPorts: ReadonlyMap<number, string>;
  /** Named volumes tubd keeps in the tub folder (data/volumes/<name>), so they travel. */
  keptVolumes?: ReadonlySet<string>;
}

export function lintTub({ tubDir, dataOf, config, exporting, meta, takenPorts, keptVolumes = new Set() }: LintInput): LintIssue[] {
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

  const inTub = (what: string, file: string, service?: string) => {
    const message = leaving(tubDir, what, file, dataOf);
    if (message) issues.push({ level: 'error', ...(service ? { service } : {}), message });
  };
  if (meta.icon && isIconFile(meta.icon)) inTub('tub.yaml icon', meta.icon);
  for (const [what, all] of [['secret', { ...exporting?.secrets, ...config.secrets }], ['config', { ...exporting?.configs, ...config.configs }]] as const) {
    for (const [name, { file }] of Object.entries(all)) if (file) inTub(`${what} ${name} from`, file);
  }
  // tubd makes these folders, also for a volume no service uses now.
  for (const name of keptVolumes) inTub(`volume ${name} at`, `data/volumes/${name}`);

  /** What a service may not be or reach, however it is started. */
  const reach = (name: string, svc: ComposeService) => {
    if (svc.provider) issues.push({ level: 'error', service: name, message: PROVIDER });
    if (svc.use_api_socket) issues.push({ level: 'error', service: name, message: 'mounts the Docker socket (use_api_socket), which would give the tub control of every tub on this machine' });
    for (const [what, file] of filesOf(svc, tubDir, dataOf)) inTub(what, file, name);
    for (const v of svc.volumes ?? []) {
      if (v.type === 'volume' && v.source && keptVolumes.has(v.source)) {
        // tubd binds it to data/volumes/<name>: it travels.
      } else if (v.type === 'volume' && v.source) {
        issues.push({
          level: 'error',
          service: name,
          message: `volume ${v.source} at ${v.target} is external or has its own driver, so its data lives outside the tub and would not travel; declare it as a plain named volume or bind-mount a folder under ./data`,
        });
      } else if (v.type === 'bind' && v.source && HOST_CLOCK.has(v.source)) {
        // The host's clock settings, read-only in countless compose files: harmless, and tubd sets TZ anyway.
      } else if (v.type === 'bind' && v.source && DOCKER_SOCKET.test(v.source)) {
        issues.push({ level: 'error', service: name, message: `mounts the Docker socket (${v.source}), which would give the tub control of every tub on this machine` });
      } else if (v.type === 'bind' && v.source) {
        inTub('bind mount', v.source, name);
      }
    }
  };
  for (const [name, svc] of Object.entries(exporting?.services ?? {})) if (!Object.hasOwn(services, name)) reach(name, svc);

  for (const [name, svc] of Object.entries(services)) {
    // tubd's own mesh sidecar (added by its override, not the tub's): not the tub's to check.
    if (name === MESH_SERVICE) continue;
    reach(name, svc);
    for (const v of svc.volumes ?? []) {
      // An anonymous volume (`- /app/node_modules`) is scratch space: fine to run, but it stays behind.
      if (v.type === 'volume' && !v.source) issues.push({ level: 'warning', service: name, message: `anonymous volume at ${v.target} is not kept with the tub; name it if its data matters` });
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
