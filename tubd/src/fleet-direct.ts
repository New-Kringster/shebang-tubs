// Private fleets use the owner's HTTPS service. A one-use invitation
// registers a device, never a person or a dashboard login. Only public
// verification keys are replicated to standby leaders.
import { createHash, generateKeyPairSync, sign, verify, createPublicKey, createPrivateKey } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { TubError } from './errors.ts';
import type { InstanceSettings, FleetRole } from './instance.ts';
import {
  origin, profile, token, read, save, secret, snapshot, defaults, uuid, candidates, code, isRole, machineName, requireFleet,
  type Candidate, type Defaults, type FleetData, type Member, type FleetHooks, type Offer,
} from './fleet-data.ts';

const TTL = 30 * 60000;
// A backup takes over only when it has missed the leader for a while and most
// of the fleet came to it instead. Two halves of a split network can never
// both have most of the machines, so two machines alone never switch.
const recent = 30000;
const steady = 60000; // Longer than recent, so the leader has already lost these machines.
const missing = 90000;
const offline = 'No Tub leader is reachable right now.';
const denied = 'This device is no longer connected. Ask the leader for a new invitation.';
const expired = 'Use a new invitation from the Tub leader.';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
type Peer = { id: string; publicKey: string; address?: string };
type Data = FleetData & {
  address?: string; // Set explicitly by the owner, never inferred from Host.
  // A joined device stores only its own private key.
  parent?: { id: string; origin: string; privateKey: string; role: FleetRole };
  peers: Peer[]; // At the leader or an authorized standby only.
  routes: Candidate[];
  standbys?: { id: string; address: string }[];
  replicated?: number;
  pending?: number;
  conflict?: Defaults;
  // Goes up each time a backup takes over. The higher one is current.
  term?: number;
  // Stays the same when the leader changes, so preferences and web
  // addresses that belong to this fleet still do.
  fleet?: string;
  // The leader's own key, so it can rejoin a fleet that moved on without it.
  own?: { privateKey: string; publicKey: string };
};
type Packet = Record<string, unknown>;
type Options = FleetHooks & {
  dir: string;
  settings: Pick<InstanceSettings, 'name' | 'profile' | 'role' | 'uuid' | 'setRole'>;
  address(): string | undefined;
  request?: typeof fetch;
  now?: () => number;
};
type Sync = FleetData & { standbys: { id: string; address: string }[]; peers?: Peer[]; routes: Candidate[]; conflict?: boolean;
  term?: number; fleet?: string; primary?: { id: string; address: string } };
type Session = { time: number; nonce: string; from: string; to: string; body: string };
const encode = (s: Session) => Buffer.from(JSON.stringify([s.time, s.nonce, s.from, s.to, s.body]));
function publicKey(encoded: string) {
  requireFleet(typeof encoded === 'string' && encoded.length < 100);
  const key = createPublicKey({ key: Buffer.from(encoded, 'base64url'), type: 'spki', format: 'der' });
  requireFleet(key.asymmetricKeyType === 'ed25519');
  return key;
}
function checkAddress(value: unknown) {
  try { return origin(value); } catch { return; }
}
function prefsAfter(doc: Defaults, update: unknown) {
  const next = defaults(update);
  requireFleet(next.revision === doc.revision && next.revision < Number.MAX_SAFE_INTEGER,
    'Your preferences changed. Reload the current choices before saving.', 409);
  return { revision: next.revision + 1, preferences: next.preferences };
}
function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url') };
}
const empty = (): Data => ({ peers: [], routes: [], members: [], defaults: { revision: 0, preferences: null } });
export class DirectFleet {
  private opts: Options;
  private file: string;
  private data = empty();
  private now: () => number;
  private invitations = new Map<string, { until: number; standby: boolean }>();
  private nonces = new Map<string, number>();
  private seen = new Map<string, { last: number; offer: Offer }>();
  private tail: Promise<unknown> = Promise.resolve();
  private synced = new Map<string, { since: number; last: number }>();
  private lost?: number;
  private doubt = true;
  private again = false;
  private using?: Candidate;
  private busy = false;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private ready = false;
  constructor(opts: Options) {
    this.opts = opts;
    this.file = join(opts.dir, 'fleet-direct.json');
    this.now = opts.now ?? Date.now;
  }
  authorized(id: string) {
    return this.leader && this.data.peers.some(p => p.id === id) &&
      (!this.joined || !!this.data.replicated && this.now() - this.data.replicated < 24 * 3600000);
  }
  get group() { return this.data.parent || this.leader ? this.data.fleet ?? this.lead : undefined; }
  get lead() { return this.data.parent?.id ?? (this.leader ? this.self : undefined); }
  get joined() { return !!this.data.parent; }
  get hasPeers() { return this.data.peers.length > 0 && !this.joined; }
  // Whether most of the fleet, this machine included, has just been in touch.
  private most(except?: string, lasting = 0) {
    const { members } = this.data;
    const now = this.now();
    const near = members.filter(m => {
      const seen = this.synced.get(m.id);
      return seen && m.id !== this.self && m.id !== except && now - seen.last < recent && now - seen.since >= lasting;
    });
    return members.length > 2 && (near.length + 1) * 2 > members.length;
  }
  private get self() { return this.opts.settings.uuid; }
  private get leader() { return this.opts.settings.role === 'leader'; }
  private get address() { return this.data.address ?? checkAddress(this.opts.address()); }
  private member(): Member {
    const { name, role, profile: look } = this.opts.settings;
    return { id: this.self, name, role, since: this.data.members.find(m => m.id === this.self)?.since ?? this.now(),
      ...(profile(look) && { profile: profile(look) }) };
  }
  private async persist(next: Data) {
    if (!isDeepStrictEqual(this.data, next)) await save(this.file, next);
    this.data = next;
  }
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.tail.then(fn, fn);
    this.tail = task.catch(() => {});
    return task;
  }
  async init() {
    const doc = await read<Data>(this.file);
    if (doc) {
      requireFleet(uuid.test(this.self) && Array.isArray(doc.peers) && doc.peers.length <= 100);
      snapshot(doc, uuid);
      candidates(doc.routes, uuid);
      if (doc.parent) {
        requireFleet(uuid.test(doc.parent.id) && isRole(doc.parent.role));
        origin(doc.parent.origin);
      }
      for (const peer of doc.peers) {
        publicKey(peer.publicKey);
        if (peer.address) origin(peer.address);
      }
      this.data = doc;
    }
    this.ready = true;
  }
  start() {
    if (!this.ready || this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick().catch(() => {}), 12000).unref();
    void this.tick().catch(() => {});
  }
  close() {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.invitations.clear();
  }
  status() {
    const d = this.data;
    const at = new Map([...d.peers, ...d.standbys ?? []].map(p => [p.id, p.address]));
    if (d.parent) at.set(d.parent.id, d.parent.origin);
    return {
      group: this.group, lead: this.lead, joined: this.joined, address: this.address, online: !this.joined || !!this.using,
      active: this.using && { name: this.using.name, id: this.using.id },
      members: d.members.filter(m => m.id !== this.self).map(m => ({ id: m.id, name: m.name, role: m.role, profile: m.profile, address: at.get(m.id) })),
      conflict: !!d.conflict, pending: d.pending !== undefined,
    };
  }
  // The dashboard exposes only the actual preferences to its owner. Do
  // not include the access table, cached provider endpoints or private key.
  preferences() { return structuredClone(this.data.defaults); }

  private prune() {
    const now = this.now();
    for (const [digest, invite] of this.invitations) if (invite.until <= now) this.invitations.delete(digest);
    for (const [nonce, until] of this.nonces) if (until <= now) this.nonces.delete(nonce);
  }
  async invite(address?: unknown, standby = false) {
    return this.lock(async () => {
      requireFleet(this.ready && this.leader && !this.joined, 'Invite devices on the primary Tub leader.', 409);
      const url = origin(address || this.address);
      await this.current();
      this.prune();
      requireFleet(this.invitations.size < 20, 'Wait for an outstanding invitation to expire.', 429);
      const addressChanged = this.data.address && url !== this.data.address;
      requireFleet(!addressChanged || !this.hasPeers, 'Disconnect the current devices before changing the leader address.', 409);
      if (addressChanged) this.invitations.clear();
      await this.persist({ ...this.data, address: url, members: [this.member(), ...this.data.members.filter(m => m.id !== this.self)] });
      const pass = secret();
      const until = this.now() + TTL;
      this.invitations.set(hash(pass), { until, standby });
      return { invitation: url + '/#tub-leader=' + pass + (standby ? '&standby=1' : ''), until };
    });
  }
  async standbyAddress(value: unknown) {
    return this.lock(async () => {
      requireFleet(this.joined && this.leader, 'Join as a backup leader first.');
      await this.persist({ ...this.data, address: value ? origin(value) : undefined });
    });
  }
  async resolveConflict(keepLocal: boolean) {
    return this.lock(async () => {
      const d = this.data;
      requireFleet(d.conflict && this.joined && this.leader, 'Check your fleet preferences.');
      await this.persist(keepLocal ? { ...d, defaults: prefsAfter(d.defaults,
        { revision: d.defaults.revision, preferences: d.conflict.preferences }), pending: d.defaults.revision,
        conflict: undefined } : { ...d, conflict: undefined });
    });
  }
  private async forget(id: unknown) {
    const d = this.data;
    await this.persist({ ...d, members: d.members.filter(m => m.id !== id), peers: d.peers.filter(p => p.id !== id) });
    this.seen.delete(String(id));
  }
  async remove(id: unknown) {
    return this.lock(async () => {
      requireFleet(this.ready && this.leader && !this.joined && id !== this.self && this.data.peers.some(p => p.id === id),
        'Choose a device connected directly to this leader.');
      await this.current();
      await this.forget(id);
    });
  }
  async clear() {
    return this.lock(async () => {
      requireFleet(this.ready, 'Check the local fleet file.', 409);
      // Ask the primary to remove this exact key. Never hold a local
      // disconnect hostage to an offline machine or give up another key.
      const parent = this.data.parent;
      if (parent) await this.sendTo({ id: parent.id, address: parent.origin }, { op: 'leave' }).catch(() => {});
      this.invitations.clear();
      this.seen.clear();
      this.using = undefined;
      await this.persist(empty());
      this.opts.route([]);
    });
  }

  // All requests go to one fixed path, with no ambient browser authority.
  private async post(base: string, packet: object, invitation?: string) {
    const res = await (this.opts.request ?? fetch)(origin(base) + '/fleet/v1', {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { 'content-type': 'application/json', ...(invitation && { authorization: 'Invite ' + invitation }) },
      signal: AbortSignal.timeout(4500), body: JSON.stringify(packet),
    }).catch(() => { throw new TubError(503, offline); });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 403) throw new TubError(403, invitation ? expired : denied);
      if (res.status === 409) throw new TubError(409, 'The fleet changed. Check the leader and try again.');
      throw new TubError(503, offline);
    }
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of res.body ?? []) {
      size += part.length;
      requireFleet(size <= 131072);
      parts.push(Buffer.from(part));
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as Packet;
  }
  private async sendTo(target: { id: string; address: string }, request: object) {
    const parent = this.data.parent ?? this.data.own;
    requireFleet(parent);
    const session = { from: this.self, to: target.id, nonce: secret(), time: this.now(), body: JSON.stringify(request) };
    const privateKey = createPrivateKey({ key: Buffer.from(parent.privateKey, 'base64url'), type: 'pkcs8', format: 'der' });
    return this.post(target.address, { ...session, signature: sign(null, encode(session), privateKey).toString('base64url') });
  }
  private authenticate(input: Packet) {
    const message = input as unknown as Session;
    const { from, to, time, nonce, body } = message;
    const peer = this.data.peers.find(p => p.id === from);
    requireFleet(peer && to === this.self && Number.isSafeInteger(time) && Math.abs(this.now() - time) <= 60000 &&
      typeof body === 'string' && body.length <= 16384 && typeof nonce === 'string' && token.test(nonce) &&
      typeof input.signature === 'string' && input.signature.length === 86 && !this.nonces.has(nonce) &&
      verify(null, encode(message), publicKey(peer.publicKey), Buffer.from(input.signature, 'base64url')), denied, 403);
    requireFleet(this.nonces.size < 8192, 'Try again later.', 429);
    this.nonces.set(nonce, time + 61000);
    const member = this.data.members.find(m => m.id === peer.id);
    requireFleet(member?.role, denied, 403);
    return { peer, member, data: JSON.parse(body) as Packet };
  }

  private async roster(member: Member, conflict = false): Promise<Sync> {
    const { members, defaults, peers } = this.data;
    const routes: Candidate[] = [{ id: this.self, name: this.opts.settings.name, ...await this.opts.offer().catch(() => ({})) }];
    if (!this.joined) {
      for (const other of members.filter(m => m.role === 'leader' && m.id !== this.self)) {
        const seen = this.seen.get(other.id);
        const peer = peers.find(p => p.id === other.id);
        if (peer?.address && seen && this.now() - seen.last < 40000)
          routes.push({ id: other.id, name: other.name, ...seen.offer });
      }
    }
    const standbys = peers.flatMap(p => p.address ? [{ id: p.id, address: p.address }] : []);
    const { own, term = 0, parent } = this.data;
    const primary = parent ? { id: parent.id, address: parent.origin } : this.address ? { id: this.self, address: this.address } : undefined;
    // Backups also learn the leader's public key. It is the only way an old
    // leader can come back as a member after one of them took over.
    const keys = own && this.address ? [...peers, { id: this.self, publicKey: own.publicKey, address: this.address }] : peers;
    return { members, defaults, routes, standbys, term, fleet: this.group, ...(primary && { primary }),
      ...(member.role === 'leader' && !this.joined ? { peers: keys } : {}),
      ...(conflict && { conflict: true }) };
  }

  async receive(input: Packet, invitation?: string) {
    return this.lock(async () => {
      requireFleet(this.ready && this.leader && !this.stopped, denied, 403);
      this.prune();
      const d = this.data;
      if (invitation) {
        const invite = token.test(invitation) && this.invitations.get(hash(invitation));
        requireFleet(invite && !this.joined, expired, 403);
        const { id, role, name, key } = input;
        requireFleet(typeof id === 'string' && uuid.test(id) && typeof name === 'string' && machineName.test(name) &&
          typeof key === 'string' && isRole(role) && (role !== 'leader' || invite.standby), expired, 403);
        publicKey(key);
        requireFleet(id !== this.self && !d.peers.some(p => p.id === id) && d.members.length < 100,
          'This device has already joined, or the fleet is full.', 409);
        const member: Member = { id, name, role, since: this.now(), ...(profile(input.profile) && { profile: profile(input.profile) }) };
        const peer: Peer = { id, publicKey: key };
        this.invitations.delete(hash(invitation));
        await this.persist({ ...d, members: [...d.members, member], peers: [...d.peers, peer] });
        return this.roster(member);
      }
      if (d.parent) requireFleet(d.replicated && this.now() - d.replicated < 24 * 3600000, offline, 503);
      const { peer, member, data } = this.authenticate(input);
      if (data.op === 'leave') {
        requireFleet(!d.parent, 'Leave through the primary leader.', 409);
        await this.forget(peer.id);
        return { left: true };
      }
      this.seen.set(peer.id, { last: this.now(), offer: this.seen.get(peer.id)?.offer ?? {} });
      if (data.op === 'proxy') {
        requireFleet(this.opts.proxy && typeof data.name === 'string' && typeof data.server === 'string');
        return { ticket: await this.opts.proxy(peer.id, data.name, origin(data.server)) };
      }
      if (data.op === 'enroll') {
        requireFleet(typeof data.name === 'string' && machineName.test(data.name) && typeof data.mesh === 'string');
        return { code: await this.opts.enroll(data.name, origin(data.mesh)) };
      }
      if (data.op === 'defaults') {
        requireFleet(!d.parent || !this.using || this.using.id === this.self, 'The primary leader is online.', 409);
        const next = prefsAfter(d.defaults, data.defaults);
        await this.persist({ ...d, defaults: next, ...(d.parent && { pending: d.pending ?? d.defaults.revision }) });
        return { defaults: next };
      }
      requireFleet(data.op === 'sync' && typeof data.name === 'string' && machineName.test(data.name));
      const before = this.synced.get(peer.id), now = this.now();
      this.synced.set(peer.id, { since: before && now - before.last < recent ? before.since : now, last: now });
      // The leader is back in reach, or this machine is no longer the leader.
      if (peer.id === d.parent?.id) this.lost = undefined;
      if (!d.parent && member.role === 'leader' && Number(data.term) > (d.term ?? 0)) this.doubt = true;
      let conflict = false;
      if (!this.joined) {
        const next = structuredClone(d);
        const current = next.members.find(m => m.id === peer.id)!;
        current.name = data.name;
        if (profile(data.profile)) current.profile = profile(data.profile);
        else delete current.profile;
        next.members[0] = this.member();
        if (member.role === 'leader') {
          const dest = next.peers.find(p => p.id === peer.id)!;
          if (data.address) dest.address = origin(data.address);
          else delete dest.address;
          const offer = candidates([{ id: member.id, name: member.name, mesh: data.mesh, proxy: data.proxy }], uuid)[0];
          this.seen.set(member.id, { last: this.now(), offer: { mesh: offer.mesh, proxy: offer.proxy } });
          if (data.pending !== undefined) {
            const update = defaults(data.defaults);
            if (data.pending === d.defaults.revision && update.revision > d.defaults.revision) next.defaults = update;
            else conflict = !isDeepStrictEqual(d.defaults, update);
          }
        }
        await this.persist(next);
      }
      return this.roster(member, conflict);
    });
  }

  private decode(value: Packet, leader: string, role: FleetRole, primary = true) {
    const doc = snapshot(value, uuid);
    const routes = candidates(value.routes, uuid);
    requireFleet(routes[0]?.id === leader && doc.members.find(m => m.id === leader)?.role === 'leader' &&
      doc.members.find(m => m.id === this.self)?.role === role);
    requireFleet(Array.isArray(value.standbys) && value.standbys.length <= doc.members.length);
    const standbys = value.standbys.map(s => {
      requireFleet(doc.members.find(m => m.id === s?.id)?.role === 'leader');
      return { id: String(s.id), address: origin(s.address) };
    });
    const peers: Peer[] = [];
    if (role === 'leader' && primary) {
      requireFleet(Array.isArray(value.peers) && value.peers.length <= doc.members.length);
      for (const p of value.peers) {
        requireFleet(doc.members.some(m => m.id === p.id));
        publicKey(p.publicKey);
        if (p.id !== this.self) peers.push({ id: p.id, publicKey: p.publicKey, ...(p.address && { address: origin(p.address) }) });
      }
    }
    const term = value.term ?? 0;
    requireFleet(Number.isSafeInteger(term) && Number(term) >= 0);
    const fleet = value.fleet ?? leader;
    requireFleet(typeof fleet === 'string' && uuid.test(fleet));
    return { ...doc, routes, standbys, peers, term: Number(term), fleet };
  }
  // Only the leader or a backup it named can point at a newer leader, and only
  // at a machine the owner already allowed to lead.
  private moved(value: Packet) {
    const next = value.primary as { id?: unknown; address?: unknown } | undefined;
    const term = Number(value.term);
    if (!next || !Number.isSafeInteger(term) || term <= (this.data.term ?? 0) || next.id === this.self) return;
    requireFleet(this.data.members.some(m => m.id === next.id && m.role === 'leader'));
    return { id: String(next.id), origin: origin(next.address) };
  }
  private hello(offer: Offer = {}) {
    const { name, profile: look } = this.opts.settings;
    return { op: 'sync', name, term: this.data.term ?? 0, profile: profile(look), ...(this.leader && { ...offer, address: this.address }) };
  }
  // A leader that has lost touch asks its backups whether one took over.
  // Returns false while that can't be ruled out.
  private async settled(): Promise<boolean> {
    const { own, peers } = this.data;
    if (this.joined || !this.leader || !own) return true;
    let certain = true;
    for (const peer of peers.filter(p => p.address)) {
      try {
        let reply = await this.sendTo({ id: peer.id, address: peer.address! }, this.hello());
        const next = this.moved(reply);
        if (!next) continue;
        // Take the full copy, keys included, so no machine is turned away here.
        if (next.id !== peer.id) reply = await this.sendTo({ id: next.id, address: next.origin }, this.hello());
        const mine = this.data.defaults, doc = this.decode(reply, next.id, 'leader');
        // Keep choices saved here while apart, for the owner to compare.
        const conflict = mine.revision >= doc.defaults.revision && !isDeepStrictEqual(mine, doc.defaults) ? mine : undefined;
        await this.persist({ ...doc, address: this.data.address, conflict,
          parent: { ...next, privateKey: own.privateKey, role: 'leader' }, replicated: this.now() });
        this.invitations.clear();
        this.synced.clear();
        return true;
      } catch { certain = false; }
    }
    if (certain) this.doubt = false;
    return certain;
  }
  // Membership may only change where most of the fleet would agree.
  private async current() {
    if (this.data.members.length < 3 || this.most()) return;
    const certain = await this.settled();
    requireFleet(!this.joined, 'Another machine leads this fleet now. Try again there.', 409);
    requireFleet(certain, 'A backup leader is out of reach. Bring it online first.', 409);
  }
  private async takeOver() {
    const d = this.data, { parent } = d;
    if (!parent || !this.leader || !this.address || !this.lost || this.now() - this.lost < missing || !this.most(parent.id, steady) ||
        !d.peers.some(p => p.id === parent.id) || !d.replicated || this.now() - d.replicated >= 24 * 3600000) return false;
    const publicKey = createPublicKey(createPrivateKey({ key: Buffer.from(parent.privateKey, 'base64url'), type: 'pkcs8', format: 'der' }))
      .export({ type: 'spki', format: 'der' }).toString('base64url');
    const peers = d.peers.map(p => p.id === parent.id ? { ...p, address: parent.origin } : p);
    const { parent: _old, pending: _pending, replicated: _at, ...rest } = d;
    await this.persist({ ...rest, address: this.address, peers, own: { privateKey: parent.privateKey, publicKey }, fleet: this.group, term: (d.term ?? 0) + 1,
      members: [this.member(), ...d.members.filter(m => m.id !== this.self)] });
    this.lost = undefined;
    return true;
  }

  async join(invitation: unknown, role: unknown) {
    await this.lock(async () => {
      requireFleet(this.ready && !this.joined && !this.hasPeers, 'Disconnect the current fleet first.', 409);
      requireFleet(typeof invitation === 'string' && invitation.length <= 512 && isRole(role), expired);
      const parts = /^([^#]+)\/#tub-leader=([\w-]{43})(&standby=1)?$/.exec(invitation);
      requireFleet(parts, expired);
      requireFleet(role !== 'leader' || parts[3], 'Use a backup leader invitation or choose Node.');
      const base = origin(parts[1]);
      const { publicKey: key, privateKey } = newKey();
      const reply = await this.post(base, { ...this.member(), role, key }, parts[2]);
      const id = (reply.routes as Candidate[])?.[0]?.id;
      requireFleet(id && id !== this.self);
      const doc = this.decode(reply, id, role);
      const parent = { id, origin: base, privateKey, role };
      this.invitations.clear();
      await this.persist({ ...doc, parent, replicated: this.now() });
      await this.opts.settings.setRole(role);
      this.use(doc.routes);
    });
  }

  private use(routes: Candidate[]) {
    this.using = routes[0];
    if (!this.stopped) this.opts.route(routes, this.self);
  }
  async tick() {
    if (this.busy || !this.ready || this.stopped || !this.data.parent && !this.hasPeers) return;
    this.busy = true;
    try {
      await this.lock(async () => {
        if (!this.data.parent && (this.doubt || this.data.members.length > 2 && !this.most())) await this.settled();
        const d = this.data;
        if (!d.parent) {
          if (!d.own && d.peers.some(p => p.address)) await this.persist({ ...d, own: newKey() });
          return;
        }
        const parent = d.parent;
        const offer = this.leader ? await this.opts.offer().catch(() => ({})) : {};
        const request = { ...this.hello(offer),
          ...(this.leader && d.pending !== undefined && { pending: d.pending, defaults: d.defaults }) };
        // Backups queue in one order, so only the first one in reach steps up.
        const standbys = d.standbys ?? [];
        const ahead = this.leader ? standbys.slice(0, Math.max(0, standbys.findIndex(s => s.id === this.self))) : standbys;
        const targets = [{ id: parent.id, address: parent.origin }, ...ahead];
        for (const target of targets) {
          try {
            const reply = await this.sendTo(target, request);
            const next = this.moved(reply);
            if (next) {
              // Same key, new leader. Ask it for the full copy straight away.
              await this.persist({ ...d, parent: { ...parent, ...next }, term: Number(reply.term) });
              this.lost = undefined;
              this.again = true;
              return;
            }
            const doc = this.decode(reply, target.id, parent.role, target.id === parent.id);
            if (target.id === parent.id) {
              this.lost = undefined;
              // Only the pinned primary may add members and standby origins.
              const conflict = reply.conflict ? d.defaults : d.conflict;
              const replicated = !d.replicated || this.now() - d.replicated > 600000 ? this.now() : d.replicated;
              await this.persist({ ...doc, parent, address: d.address, replicated, conflict });
            } else {
              if (doc.defaults.revision >= d.defaults.revision) await this.persist({ ...d, defaults: doc.defaults });
            }
            this.use(doc.routes);
            return;
          } catch (e) {
            if (target.id === parent.id) this.lost ??= this.now();
            if (target.id === parent.id && e instanceof TubError && e.status === 403) {
              // Revocation is authoritative. Never retry against a stale copy.
              await this.persist(empty());
              await this.opts.settings.setRole('node');
              this.use([]);
              return;
            }
          }
        }
        if (await this.takeOver()) return this.use([]);
        if (this.leader && d.replicated && this.now() - d.replicated < 24 * 3600000)
          this.use([{ id: this.self, name: this.opts.settings.name, ...offer }]);
        else this.use([]);
      });
    } finally { this.busy = false; }
    if (this.again) { this.again = false; await this.tick(); }
  }

  async update(input: unknown, group = this.group) {
    return this.lock(async () => {
      const d = this.data;
      requireFleet(this.ready && group && group === this.group, 'Check which fleet you are connected to.', 409);
      requireFleet(!d.conflict, 'Resolve the leader conflict before changing preferences.', 409);
      const next = prefsAfter(d.defaults, input);
      if (!d.parent || this.using?.id === this.self) {
        await this.persist({ ...d, defaults: next, ...(d.parent && { pending: d.pending ?? d.defaults.revision }) });
      } else {
        requireFleet(this.using, offline, 503);
        const target = this.target(this.using.id);
        const reply = await this.sendTo(target, { op: 'defaults', defaults: input });
        requireFleet(isDeepStrictEqual(defaults(reply.defaults), next), 'Check the saved preferences.', 409);
        await this.persist({ ...d, defaults: next });
      }
      return next;
    });
  }
  private target(id: string) {
    const parent = this.data.parent;
    requireFleet(parent);
    if (parent.id === id) return { id, address: parent.origin };
    const target = this.data.standbys?.find(t => t.id === id);
    requireFleet(target, offline, 503);
    return target;
  }
  async proxy(id: string, server: string, name: string) {
    const session = this.data.parent;
    requireFleet(session);
    const result = await this.sendTo(this.target(id), { op: 'proxy', server, name });
    requireFleet(session === this.data.parent && typeof result.ticket === 'string' && token.test(result.ticket),
      'The leader’s web proxy is unavailable.', 503);
    return result.ticket;
  }
  async enroll(id: string, mesh: string, name: string) {
    const session = this.data.parent;
    requireFleet(session && machineName.test(name));
    const res = await this.sendTo(this.target(id), { op: 'enroll', mesh, name });
    requireFleet(this.data.parent === session && typeof res.code === 'string' && code.test(res.code),
      'Cannot join the leader’s Mesh.', 503);
    return res.code;
  }
}
