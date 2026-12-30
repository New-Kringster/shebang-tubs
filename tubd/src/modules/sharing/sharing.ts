// Sharing with friends who run their own Tubs: what they may use here, and the addresses of tubs here at theirs.
import { TubError, addressLabel, isGuest, shareBindings, shareRules, webNames, webPort, type Forwards, type ShareDesk, type ShareNews, type SharePart, type ShareRules } from 'tubd/module';

type Member = Parameters<ShareDesk['pipe']>[0];
/** What the actions change here. The rest of the relay's settings aren't sharing. */
const KINDS = ['invite', 'claim', 'access', 'revoke', 'leave', 'forward', 'addAddress', 'deleteAddress'];

export class Sharing implements SharePart {
  private readonly relay: ShareDesk;
  /** The open channels to a friend's relay, by address, or `ports`. */
  private readonly pipes = new Map<string, { stamp: string; stop: () => void }>();
  private closed = false;
  /** Friends who may use the relay here, and tubs here that a friend's relay serves, as last seen. */
  private friends = 0;
  private lent = 0;

  constructor(relay: ShareDesk) {
    this.relay = relay;
  }

  /** How many shares there are, given and received. */
  get shares(): number {
    return this.friends + this.lent;
  }

  /** Ends the channels to a friend's relay. */
  close(): void {
    this.closed = true;
    for (const { stop } of this.pipes.values()) stop();
    this.pipes.clear();
  }

  private async json<T>(name: string, none: T): Promise<T> {
    const text = await this.relay.file(name);
    return text === undefined ? none : JSON.parse(text) as T;
  }

  private bound = () => this.json<string[]>('shared-ports.json', []);

  readonly friend: SharePart['friend'] = {
    read: async () => {
      const member = await this.json<Member | undefined>('node.json', undefined);
      if (!member || !isGuest(member.name)) return undefined;
      const shared = (await this.relay.directory?.sync())?.shared, web = shared?.rules?.web;
      if (!shared || shared.id !== member.name || !web) return undefined;
      return { domain: web.domain, peer: member.name, labels: web.labels, max: web.max ?? web.labels.length, name: shared.name, avatar: shared.avatar };
    },
    change: async (peer, domain, label, remove) => {
      if ((await this.json<Forwards>('forward.json', {}))[`web:${label}.${domain}`]) throw new TubError(409, 'Stop the existing share in Sharing first.');
      await this.relay.directory?.address(peer, domain, label, remove);
    },
    update: () => this.refresh(),
  };

  async refresh(): Promise<void> {
    const { edge } = this.relay;
    const saved = await this.json<Forwards>('forward.json', {});
    const node = await this.json<Member | undefined>('node.json', undefined);
    if (this.closed) return;
    const targets = edge.shareTargets?.() ?? [];
    const managed = new Map((edge.friendTargets?.() ?? []).map((r) => ['web:' + r.hostname, r]));
    for (const [slot, r] of managed) saved[slot] = { ...r, publicPort: 0, udp: false };
    for (const slot of new Set([...Object.keys(saved), ...this.pipes.keys()])) {
      const channel = slot === 'ports' ? 'ports' : 'web';
      const row = saved[slot], open = this.pipes.get(slot);
      const valid = (channel === 'ports' ? this.relay.switches().ports : !!row?.hostname) && node && row && node.name === row.peer && isGuest(node.name) &&
        (managed.has(slot) || targets.some((t) => t.tub === row.tub && (channel === 'ports' || t.port === row.port)));
      const stamp = JSON.stringify([row, node?.name, node?.host]);
      if (valid && open?.stamp === stamp) continue;
      open?.stop();
      this.pipes.delete(slot);
      if (valid) {
        this.pipes.set(slot, { stamp, stop: this.relay.pipe(node, channel,
          { tub: row.tub, host: managed.get(slot)?.host, port: row.port, udp: row.udp, publicPort: row.publicPort, hostname: row.hostname }) });
      }
    }
    this.lent = this.pipes.size;
  }

  async heard(news: ShareNews): Promise<void> {
    const { relay } = this;
    const guests = news?.guests ?? [];
    this.friends = guests.length;
    await relay.allow(guests);
    if (news?.webHosts) {
      // The directory may retire permissions, never add local DNS names.
      const entries = await this.bound();
      const kept = entries.filter((b) => !b.startsWith('web:') || news.webHosts!.includes(b.slice(4)));
      if (kept.length !== entries.length && !relay.inUse) await relay.exclusive(() => relay.bind(kept));
    }
    if (news?.address && !relay.inUse && relay.directory) {
      const task = news.address;
      await relay.exclusive(async () => {
        const host = (await this.json<{ owner: Member } | undefined>('config.json', undefined))?.owner.host;
        if (!host) return;
        const entries = await this.bound();
        let accepted = false;
        try {
          const name = addressLabel(task.label, task.domain) + '.' + task.domain;
          if (!entries.includes('domain:' + task.domain) || entries.includes('web:' + name) ||
            entries.some((b) => b === webPort(name) + '/tcp' || b.startsWith('web:') && webPort(b.slice(4)) === webPort(name))) throw new Error('taken');
          await relay.bind([...entries, 'web:' + name].sort());
          accepted = true;
        } catch { /* no DNS or local route details go to the friend */ }
        await relay.directory!.addressResult(host, task, accepted);
      });
    }
  }

  /** Makes one of the owner's changes. Resolves to the relay's settings, with the code of a new share. */
  change(b: Record<string, unknown>) {
    return this.relay.exclusive(async () => {
      const { relay } = this;
      const { kind } = b;
      if (typeof kind !== 'string' || !KINDS.includes(kind)) throw new TubError(400, 'Unknown sharing setting.');
      const state = await relay.view(false);
      if (typeof b.hostname === 'string' && relay.edge.friendAssignments?.()[b.hostname])
        throw new TubError(409, 'Manage this address in the tub’s Services tab.');
      let code: string | undefined;
      if (kind === 'addAddress' || kind === 'deleteAddress') await this.address(b, state);
      else if (kind === 'forward') await this.forward(b, state);
      else code = await this.share(b, state);
      if (['claim', 'leave', 'addAddress', 'deleteAddress'].includes(kind)) await relay.edge.refreshFriend?.().catch(() => {});
      return { ...await relay.view(), ...(code ? { code } : {}) };
    });
  }

  /** A name on a friend's domain. */
  private async address(b: Record<string, unknown>, state: View): Promise<void> {
    const { relay } = this, { member } = state;
    if (!relay.directory || !member || !isGuest(member.name) || b.peer !== member.name || typeof b.hostname !== 'string')
      throw new TubError(409, 'Refresh your shared head.');
    const [label, ...suffix] = b.hostname.split('.'), domain = suffix.join('.');
    try { addressLabel(label, domain); } catch { throw new TubError(400, 'Enter a valid subdomain.'); }
    await relay.directory.address(member.name, domain, label!, b.kind === 'deleteAddress');
    if (b.kind !== 'deleteAddress') return;
    const rows = state.forwards;
    delete rows['web:' + b.hostname];
    await relay.save('forward.json', JSON.stringify(rows));
    await this.refresh();
  }

  /** Which tub answers at an address or port a friend shares. */
  private async forward(b: Record<string, unknown>, state: View): Promise<void> {
    const { relay } = this, { member, switches } = state;
    const key = b.channel;
    if (key !== 'web' && key !== 'ports') throw new TubError(400, 'Select web or port relay.');
    if (!member || !isGuest(member.name) || b.peer !== member.name) throw new TubError(409, 'Refresh your shared head.');
    const rows = state.forwards;
    const hostname = key === 'web' && typeof b.hostname === 'string' ? b.hostname : undefined;
    const slot = key === 'ports' ? 'ports' : 'web:' + hostname;
    if (b.tub === '') delete rows[slot];
    else {
      const grant = (await relay.directory?.sync())?.shared;
      const target = state.shareTargets.find((t) => t.tub === b.tub);
      if (!grant || grant.id !== member.name || !grant.rules?.[key] || !target) throw new TubError(409, 'Choose a public tub and a shared service.');
      if (key === 'ports' && !switches.ports && state.configured.includes('ports')) throw new TubError(409, 'Turn on Port relay first.');
      if (key === 'web' && (!hostname || !webNames(grant.rules.web).includes(hostname))) throw new TubError(403, 'Choose a shared address.');
      const port = key === 'web' ? target.port : b.port;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new TubError(400, 'Choose a container port.');
      if (key === 'ports' && !switches.ports) {
        await relay.save('switches.json', JSON.stringify({ ...switches, ports: true }));
        await relay.save('configured.json', JSON.stringify([...state.configured, 'ports']));
      }
      rows[slot] = { hostname, peer: member.name, tub: target.tub, port, publicPort: key === 'ports' ? grant.rules.ports!.port : 0, udp: key === 'ports' && grant.rules.ports?.protocol === 'udp' };
    }
    await relay.save('forward.json', JSON.stringify(rows));
    await this.refresh();
  }

  /** What a friend may use here, or a friend's relay to use from here. */
  private async share(b: Record<string, unknown>, state: View): Promise<string | undefined> {
    const { relay } = this, { kind } = b, { member } = state;
    const { directory } = relay;
    if (!directory) throw new TubError(409, 'Instance discovery is unavailable.');
    if (kind === 'claim' && state.privateKind) throw new TubError(409, 'Retire the current relay first.');
    if (kind === 'leave' && (state.privateKind !== 'join' || !member || !isGuest(member.name) || b.peer !== member.name || member.routes.length))
      throw new TubError(409, 'Check the shared relay first.');
    const host = state.privateKind === 'own' ? member?.host : undefined;
    let undo: (() => Promise<void>) | undefined;
    if (kind === 'invite' || kind === 'access' || kind === 'revoke') {
      if (state.privateKind !== 'own') throw new TubError(409, 'Set up a private relay head first.');
      const list = await directory.sync(host);
      if (!list?.connect) throw new TubError(409, 'Enable Shebang Connect first.');
      const policies = (list.shares ?? []).filter((g) => kind === 'invite' || g.id !== b.peer).map((g) => g.rules);
      let entries: string[];
      try {
        if (b.rules && kind !== 'revoke') {
          const rules: ShareRules = shareRules(b.rules, kind === 'access' ? list.shares?.find((g) => g.id === b.peer)?.rules : undefined);
          if (rules.web && !state.shareDomains.includes(rules.web.domain)) throw new Error('Choose a connected domain.');
          policies.push(rules);
        }
        entries = shareBindings(policies);
      } catch (e) { throw new TubError(400, (e as Error).message); }
      if (kind !== 'revoke') undo = await relay.bind(entries, (await this.json<{ sharing?: number }>('head.json', {})).sharing !== 4);
    }
    let code: string | undefined;
    try {
      code = await directory.change(b, host, async () => { throw new TubError(409, 'Check the existing node on this head first.'); }, (raw) => relay.join(raw));
    } catch (err) {
      await undo?.();
      throw err;
    }
    if (kind === 'claim') {
      const got = (await directory.sync())?.shared, rules = got?.rules;
      const may = (service: 'mqtt' | 'turn') => !!rules?.[service] || got?.access === 'both' || got?.access === service;
      const ports = state.configured.includes('ports') ? state.switches.ports : !!rules?.ports;
      await relay.save('switches.json', JSON.stringify({ mqtt: may('mqtt'), turn: may('turn'), ports }));
      await relay.save('configured.json', JSON.stringify(['mqtt', 'turn', ...(ports || state.configured.includes('ports') ? ['ports'] : [])]));
    }
    if (kind === 'leave') {
      await relay.forget('connection.json', 'node.json', 'forward.json');
      await this.refresh();
    }
    if (kind === 'access' || kind === 'revoke') {
      await relay.allow((await directory.nextPair())?.guests ?? []);
      if (kind === 'revoke') {
        const list = await directory.sync(host);
        if (list) await relay.bind(shareBindings((list.shares ?? []).map((g) => g.rules)));
      }
    }
    return code;
  }
}

type View = Awaited<ReturnType<ShareDesk['view']>>;
