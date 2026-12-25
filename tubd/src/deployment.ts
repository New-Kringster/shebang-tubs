// deployment.yaml: where one copy of a tub runs. Everything that changes when
// a tub moves (to another instance, another domain, another port) and that
// its code must not hardcode: its public URLs, its ports, the instance, the
// sign-in callbacks. tubd writes it into the tub folder before every start,
// mounts it read-only into the tub's own services at /run/tub/deployment.yaml,
// and passes the main values as TUB_* variables to compose.yaml as well.
//
// When the place changes, the file says so: `previous` holds where the tub
// ran before and `changed_at` when it moved, and the services that read it
// are recreated, so an app that stores full URLs can rewrite them on start.
// A full export carries the file, so an import on another instance knows the
// tub moved; a template export leaves it out.
import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';

export const DEPLOYMENT_FILE = 'deployment.yaml';
/** Where the tub's services see it. */
export const DEPLOYMENT_MOUNT = '/run/tub/deployment.yaml';

export interface ServicePlace {
  /** The port the service listens on in its container. */
  port: number;
  /** The port on the host machine tubd gave it. */
  host_port?: number;
  /** Its address on the local network. */
  lan_url?: string;
  /** Its main address: public if it has one, else the LAN one. */
  url?: string;
  /** Every public address it has (tubd's own and external routes). */
  public_urls: string[];
}

/** Where the tub runs. Only these decide whether it moved. */
export interface Place {
  public_url?: string;
  lan_url?: string;
  public_urls: string[];
  services: Record<string, ServicePlace>;
}

export interface Deployment extends Place {
  tub: string;
  instance: { name: string; id?: string; version?: string; dashboard?: string };
  /** account: the app's account page as a full address (tub.yaml account on the public URL). */
  auth?: { provider: string; callbacks: string[]; account?: string };
  shebang?: string[];
  relay?: string[];
  timezone: string;
  /** When the tub last moved (or first ran here). */
  changed_at: string;
  /** Where it ran before it moved. */
  previous?: Place & { until: string };
}

/** The part of a deployment that says where the tub is. */
export function placeOf(d: Partial<Place>): Place {
  return { public_url: d.public_url, lan_url: d.lan_url, public_urls: d.public_urls ?? [], services: d.services ?? {} };
}

/** A short hash of where the tub is: the services that read the file are recreated when it changes. */
export function placeHash(p: Place): string {
  return createHash('sha256').update(JSON.stringify(placeOf(p))).digest('hex').slice(0, 12);
}

export async function readDeployment(dir: string): Promise<Partial<Deployment> | undefined> {
  try {
    const v: unknown = parse(await readFile(path.join(dir, DEPLOYMENT_FILE), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Partial<Deployment>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The new deployment, keeping `previous` and `changed_at` from the old one
 * unless the tub moved since.
 */
export function nextDeployment(now: Omit<Deployment, 'changed_at' | 'previous'>, old: Partial<Deployment> | undefined, at = new Date()): Deployment {
  const here = placeOf(now);
  if (old && placeHash(placeOf(old)) === placeHash(here)) {
    return { ...now, changed_at: old.changed_at ?? at.toISOString(), ...(old.previous ? { previous: old.previous } : {}) };
  }
  const moved = old && (old.public_url || old.lan_url);
  return { ...now, changed_at: at.toISOString(), ...(moved ? { previous: { ...placeOf(old), until: at.toISOString() } } : {}) };
}

const HEADER = `# Where this copy of the tub runs. Written by tubd before every start; edits are replaced.
# The tub's own services read it at ${DEPLOYMENT_MOUNT} (or use the TUB_* variables in
# compose.yaml) instead of hardcoding addresses, so the tub keeps working when it moves.
# "previous" is where it ran before it moved, and "changed_at" when it did.
# Running without shebang? Nothing writes this file: set TUB_PUBLIC_URL and friends yourself.
`;

export function renderDeployment(d: Deployment): string {
  const clean = JSON.parse(JSON.stringify(d)) as Deployment; // drops undefined
  return HEADER + stringify(clean, { lineWidth: 0 });
}

/**
 * Writes the file in place (same inode), so a running container that has it
 * mounted sees the new contents. Returns whether it changed.
 */
export async function writeDeployment(dir: string, text: string): Promise<boolean> {
  const file = path.join(dir, DEPLOYMENT_FILE);
  const before = await readFile(file, 'utf8').catch(() => undefined);
  if (before === text) return false;
  const fh = await open(file, 'w', 0o644);
  try {
    await fh.writeFile(text);
  } finally {
    await fh.close();
  }
  return true;
}

/** The TUB_* variables compose.yaml can pass on, beside TUB_PUBLIC_URL and friends. */
export function deploymentEnv(d: Deployment): Record<string, string> {
  const env: Record<string, string> = {
    TUB_NAME: d.tub,
    TUB_INSTANCE: d.instance.name,
    TUB_DEPLOYMENT_FILE: DEPLOYMENT_MOUNT,
    TUB_TIMEZONE: d.timezone,
  };
  if (d.lan_url) env.TUB_LAN_URL = d.lan_url;
  if (d.previous?.public_url) env.TUB_PREVIOUS_PUBLIC_URL = d.previous.public_url;
  return env;
}
