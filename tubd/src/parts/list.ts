// The signed list of parts: what an update is made of, where each piece is
// downloaded from and what must come out of it. Nothing in it counts before
// its signature is checked, and nothing leaves here unchecked: these values
// become paths, image names and arguments to Docker.
import { verify } from 'node:crypto';
import { RELEASES } from './keys.ts';

export type Part = 'dashboard' | 'core' | 'addresses' | 'sites' | 'gateway' | 'head' | 'relay';
export type Channel = 'stable' | 'nightly';
export interface Artifact {
  kind: 'files' | 'image';
  /** Left out when it is for every machine. */
  arch?: 'amd64' | 'arm64';
  url: string;
  sha256: string;
  bytes: number;
  /** An image's name here, in the repository of its part. */
  tag?: string;
  /** An image's config digest. Docker's containerd store names the image by another one. */
  id?: string;
}
export interface PartEntry {
  /** The version the part last changed in, which `needs` compares with. */
  version: string;
  revision: string;
  hash: string;
  /** The oldest version of other parts it works with. */
  needs: Partial<Record<Part, string>>;
  artifacts: Artifact[];
  /** Images of others it runs, by what they are for. */
  images?: Record<string, string>;
}
export interface UpdateList {
  target: 'tubs';
  format: 1;
  version: string;
  channel: Channel;
  revision: string;
  expires: string;
  parts: Record<Part, PartEntry>;
}

/** Trying again with the same list won't help: it, or something it names, is wrong or gone. */
export class Unusable extends Error {}
/** The list is good, but too old to install from. */
export class ListExpired extends Unusable {}

const PARTS: readonly Part[] = ['dashboard', 'core', 'addresses', 'sites', 'gateway', 'head', 'relay'];
/** Where each part's own images live. A container on another repository counts as another program (hold.ts), so these are the names source builds use. */
export const REPOSITORIES: Partial<Record<Part, string>> = {
  core: 'shebang-tubs/tubd', sites: 'shebang-tubs/sites', gateway: 'shebang-tubs/gateway', head: 'shebang-tubs/mesh-hub',
  // The broker runs on tubd's own image (relay/setup.ts).
  relay: 'shebang-tubs/tubd',
};
const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-nightly\.(\d{1,15}))?$/;
const HASH = /^[0-9a-f]{64}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

const wrong = (what: string): never => {
  throw new Unusable(`the list of parts has a wrong ${what}`);
};
function text(value: unknown, pattern: RegExp, what: string): string {
  return typeof value === 'string' && pattern.test(value) ? value : wrong(what);
}
function object(value: unknown, what: string): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : wrong(what);
}
const isPart = (name: string): name is Part => (PARTS as readonly string[]).includes(name);

function readArtifact(value: unknown, part: Part): Artifact {
  const a = object(value, `artifact of ${part}`);
  const { kind, arch, bytes } = a;
  if (kind !== 'files' && kind !== 'image') return wrong(`kind in ${part}`);
  if (arch !== undefined && arch !== 'amd64' && arch !== 'arm64') return wrong(`arch in ${part}`);
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) return wrong(`size in ${part}`);
  const url = text(a.url, /^/, `address in ${part}`), from = `${RELEASES}download/`;
  // One release and one file: nothing in it that could lead out of the address again.
  if (!url.startsWith(from) || !/^\w[\w.-]*\/\w[\w.-]*$/.test(url.slice(from.length))) wrong(`address in ${part}`);
  const out: Artifact = { kind, ...(arch ? { arch } : {}), url, sha256: text(a.sha256, HASH, `sha256 in ${part}`), bytes };
  if (kind === 'files') return out;
  if (!arch) wrong(`arch in ${part}`);
  const tag = text(a.tag, /^[^:]+:\w[\w.-]{0,127}$/, `image name in ${part}`);
  if (tag.split(':')[0] !== REPOSITORIES[part]) wrong(`image name in ${part}`);
  return { ...out, tag, id: text(a.id, DIGEST, `image id in ${part}`) };
}

function readEntry(value: unknown, part: Part): PartEntry {
  const e = object(value, `entry for ${part}`);
  const needs: PartEntry['needs'] = {};
  for (const [name, version] of Object.entries(object(e.needs, `needs in ${part}`))) {
    // One this tubd doesn't know can't be met by it either.
    if (!isPart(name)) return wrong(`needs in ${part}`);
    needs[name] = text(version, VERSION, `needs in ${part}`);
  }
  if (!Array.isArray(e.artifacts)) return wrong(`artifacts in ${part}`);
  const artifacts = e.artifacts.map((a) => readArtifact(a, part));
  for (const arch of ['amd64', 'arm64']) {
    const kinds = forArch(artifacts, arch).map((a) => a.kind);
    if (new Set(kinds).size !== kinds.length) wrong(`artifacts in ${part}`);
  }
  const images: [string, string][] = e.images === undefined ? [] : Object.entries(object(e.images, `images in ${part}`))
    .map(([name, image]) => [text(name, /^[a-z][a-z0-9-]*$/, `images in ${part}`), text(image, /^[a-z0-9][a-z0-9._/:-]*(@sha256:[0-9a-f]{64})?$/, `images in ${part}`)]);
  return {
    version: text(e.version, VERSION, `version of ${part}`),
    revision: text(e.revision, /^[0-9a-f]{40}$/, `revision of ${part}`),
    hash: text(e.hash, HASH, `hash of ${part}`),
    needs, artifacts, ...(e.images === undefined ? {} : { images: Object.fromEntries(images) }),
  };
}

/** What of these a machine of this kind takes. */
export function forArch(artifacts: readonly Artifact[], arch: string): Artifact[] {
  return artifacts.filter((a) => !a.arch || a.arch === arch);
}

/** A list with every field checked. Fields it doesn't know are left out, so that a later version can add some. */
export function readList(value: unknown): UpdateList {
  const l = object(value, 'form');
  if (l.target !== 'tubs') wrong('target');
  if (l.format !== 1) wrong('format');
  const { channel } = l;
  if (channel !== 'stable' && channel !== 'nightly') return wrong('channel');
  const version = text(l.version, VERSION, 'version');
  if (channelOf(version) !== channel) wrong('version for its channel');
  const expires = text(l.expires, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/, 'expiry');
  if (Number.isNaN(Date.parse(expires))) wrong('expiry');
  const given = object(l.parts, 'set of parts');
  const parts = Object.fromEntries(PARTS.map((part) => [part, readEntry(given[part], part)])) as Record<Part, PartEntry>;
  return { target: 'tubs', format: 1, version, channel, revision: text(l.revision, /^[0-9a-f]{40}$/, 'revision'), expires, parts };
}

/** Opens a published list (tubs.signed.json) asked for on `channel`: its signature first, then what it says. */
export function openList(signed: string, channel: Channel, keys: Record<Channel, string>, now = Date.now()): UpdateList {
  const key = keys[channel];
  if (!key) throw new Error(`this tubd has no ${channel} key, so it can't trust a list of parts`);
  const { body, sig } = object(JSON.parse(signed), 'form');
  if (typeof body !== 'string' || typeof sig !== 'string') return wrong('form');
  const bytes = Buffer.from(body);
  if (!verify(null, bytes, key, Buffer.from(sig, 'base64'))) throw new Error('the signature of the list of parts is wrong');
  // From the bytes that were signed, not from the text they came in.
  const list = readList(JSON.parse(bytes.toString()));
  if (list.channel !== channel) wrong('channel');
  if (now > Date.parse(list.expires)) throw new ListExpired(`the list of parts for ${list.version} expired on ${list.expires}`);
  return list;
}

export const isVersion = (version: unknown): version is string => typeof version === 'string' && VERSION.test(version);
export const channelOf = (version: string): Channel => (version.includes('-nightly.') ? 'nightly' : 'stable');

/** Whether version `a` comes before `b`. A nightly comes before the version it leads to. */
export function older(a: string, b: string): boolean {
  const numbers = (version: string) => VERSION.exec(version)!.slice(1).map((n) => (n === undefined ? Infinity : Number(n)));
  const x = numbers(a), y = numbers(b);
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at]! < y[at]!;
}

/** The parts of `next` that aren't the installed ones, by hash; all of them when nothing is installed. */
export function differing(installed: UpdateList | undefined, next: UpdateList): Part[] {
  return PARTS.filter((part) => installed?.parts[part].hash !== next.parts[part].hash);
}

/** What parts of `next` need that won't be there, given the version `will` be there of each part. */
export function unmet(next: UpdateList, will: Partial<Record<Part, string>>): { part: Part; needs: Part; version: string }[] {
  return PARTS.flatMap((part) => (Object.entries(next.parts[part].needs) as [Part, string][])
    .filter(([needs, version]) => !will[needs] || older(will[needs], version))
    .map(([needs, version]) => ({ part, needs, version })));
}
