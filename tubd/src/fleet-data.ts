import { randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { TubError } from './errors.ts';
import type { FleetRole } from './instance.ts';

export type Look = { icon: string; color: string };
export type Member = { id: string; name: string; role?: FleetRole; since?: number; profile?: Look };
export type Defaults = { revision: number; preferences: Record<string, string | number | boolean> | null };
export type FleetData = { members: Member[]; defaults: Defaults };
export type Offer = { mesh?: string; proxy?: string };
export type Candidate = { id: string; name: string } & Offer;
export type FleetHooks = {
  offer(): Promise<Offer>;
  route(leaders: Candidate[], self?: string): void;
  enroll(host: string, mesh: string): Promise<string>;
  proxy?(member: string, name: string, server: string): Promise<string>;
};
export const secret = () => randomBytes(32).toString('base64url');
export const token = /^[\w-]{43}$/;
export const machineId = /^i_[a-z2-7]{20}$/;
export const machineName = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const code = /^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/;
export function requireFleet(ok: unknown, message = 'Check the fleet connection.', status = 400): asserts ok {
  if (!ok) throw new TubError(status, message);
}
export function isRole(role: unknown): role is FleetRole { return role === 'leader' || role === 'node'; }
export function profile(data: unknown): Look | undefined {
  const { icon, color } = (data ?? {}) as Record<string, unknown>;
  if (typeof icon === 'string' && /^[a-z0-9-]{1,48}$/.test(icon) && typeof color === 'string' &&
      /^#[a-fA-F0-9]{6}$/.test(color)) return { icon, color };
}

// A direct invitation specifies exactly one HTTPS origin. Other components
// supply fixed paths. No credentials in URLs or cross-origin redirects.
export function origin(value: unknown): string {
  const problem = 'Use the leader’s HTTPS address, without a path or credentials.';
  requireFleet(typeof value === 'string' && value.length < 301, problem);
  let u: URL;
  try { u = new URL(value); } catch { throw new TubError(400, problem); }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  requireFleet(u.protocol === 'https:' && u.href === u.origin + '/' && !u.username && !u.password &&
    !/^(localhost(\.|$)|127\.|0\.|169\.254\.|::1?$|fe80:|::ffff:)/i.test(host) &&
    (host.includes('.') || isIP(host)), problem);
  return u.origin;
}
export function candidates(value: unknown, ids: RegExp = machineId): Candidate[] {
  requireFleet(Array.isArray(value) && value.length <= 100);
  const seen = new Set<string>();
  return value.map(v => {
    requireFleet(typeof v?.id === 'string' && ids.test(v.id) && !seen.has(v.id) &&
      typeof v.name === 'string' && v.name.length > 0 && v.name.length <= 100);
    seen.add(v.id);
    return { id: v.id, name: v.name, ...(v.mesh && { mesh: origin(v.mesh) }), ...(v.proxy && { proxy: origin(v.proxy) }) };
  });
}

// Only choices that a new dashboard can safely inherit. Never persist
// unknown keys, grants, device identity, addresses or login material.
const fields: Record<string, (string | boolean | number)[]> = {
  version: [1], view: ['cards', 'table'], overview: ['standard', 'advanced'],
  advanced: [true, false], webChoice: ['own', 'none'],
};
export function defaults(data: unknown): Defaults {
  const { revision, preferences } = (data ?? {}) as Defaults;
  requireFleet(Number.isSafeInteger(revision) && revision >= 0);
  if (preferences === null) return { revision, preferences: null };
  requireFleet(typeof preferences === 'object' && !Array.isArray(preferences) && preferences.version === 1);
  const clean: NonNullable<Defaults['preferences']> = {};
  for (const [name, value] of Object.entries(preferences)) {
    requireFleet(Object.hasOwn(fields, name) && fields[name].includes(value));
    clean[name] = value;
  }
  return { revision, preferences: clean };
}
export function snapshot(value: unknown, ids: RegExp = machineId): FleetData {
  const doc = value as FleetData;
  requireFleet(Array.isArray(doc?.members) && doc.members.length <= 100);
  const seen = new Set<string>();
  const members = doc.members.map(m => {
    requireFleet(typeof m?.id === 'string' && ids.test(m.id) && !seen.has(m.id) &&
      typeof m.name === 'string' && m.name.length > 0 && m.name.length <= 100);
    seen.add(m.id);
    const item: Member = { id: m.id, name: m.name };
    if (m.role !== undefined) {
      requireFleet(isRole(m.role) && Number.isSafeInteger(m.since) && m.since! > 0);
      item.role = m.role;
      item.since = m.since;
    }
    if (m.profile) item.profile = profile(m.profile);
    return item;
  });
  return { members, defaults: defaults(doc.defaults) };
}

export async function read<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new TubError(409, 'Check the local fleet file.');
  }
}
export async function save(file: string, data: object) {
  const tmp = file + '.' + secret();
  try {
    await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}
