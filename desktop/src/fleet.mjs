import { validLook } from '../ui/devices.js';
import { randomUUID } from 'node:crypto';
import { check, dashboardOrigin, NameTaken, Notice, post, request, Unreachable } from './common.mjs';
import { cleanView } from './machine-view.mjs';

function deviceDetails({ role, profile }) {
  return {
    ...(['leader', 'node'].includes(role) ? { role } : {}),
    ...(validLook(profile) ? { profile: { icon: profile.icon, color: profile.color } } : {}),
  };
}

function glance(m) {
  return cleanView({ view: 'machine', range: '1h' }, { view: 'machine', machine: {
    cpu: m.cpuPercent, memory: m.memory && { used: m.memory.totalBytes - m.memory.availableBytes, total: m.memory.totalBytes },
  } }).machine;
}

const tubName = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
const groupId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const machineId = /^i_[a-z2-7]{20}$/;
export const portal = 'https://dash.tubs.dev';

// Only a rejected bearer expires the Desktop login. A missing directory
// or a denied machine permission can invalidate remote controls separately.
export class FleetSessionExpired extends Notice {}

function summarize(tubs) {
  check(Array.isArray(tubs), 'Unexpected list from the machine.');
  return tubs.map((tub) => {
    check(typeof tub.name === 'string' && tubName.test(tub.name));
    const running = tub.running ?? tub.services?.some((s) => s.state === 'running');
    return {
      name: tub.name,
      state:
        typeof tub.state === 'string'
          ? tub.state.slice(0, 40)
          : running === undefined
            ? 'unknown'
            : running
              ? 'running'
              : 'stopped',
    };
  });
}

// Only a stable, authenticated instance ID can join two paths. Names, LAN
// discovery, the temporary pairing address and portal display labels cannot.
export class Fleet {
  constructor(rows, persist, cookie, base = portal, gateways) {
    this.gateways = gateways;
    this.rows = rows;
    this.persist = persist;
    this.cookie = cookie;
    this.base = base;
    this.remote = new Map();
    this.live = new Map();
    this.generation = 0;
    this.directoryRevision = 0;
    this.checks = new Map();
    this.operations = new Set();
    this.invalidated = new Map();
    this.known = new Map();
  }
  clearRemote() {
    this.generation++;
    this.loading = undefined;
    this.remote.clear();
    this.account = undefined;
    for (const [id, row] of this.live) if (row.path === 'Remote Dashboard') this.live.delete(id);
    void this.reach();
  }
  // Open a way into every machine this account controls. One that Connect
  // can't see right now may still answer at its own address.
  async reach() {
    if (!this.gateways) return;
    const open = this.view().filter(row => row.gateway).map(row => row.id);
    const own = new Set(this.rows.filter(row => row.owned).map(row => row.remoteId));
    const opened = this.gateways.sync([...this.remote.values()].filter(({ remoteId, remoteStatus, full }) => !own.has(remoteId) &&
      (full || remoteStatus === 'offline' && this.gateways.has(remoteId))).map(row => row.remoteId));
    const left = this.view();
    for (const id of open) if (!left.find(row => row.id === id)?.gateway) this.live.delete(id);
    await opened;
  }
  async cloud(path, data) {
    const account = this.account;
    check(account?.accessToken, 'Sign in to Shebang Connect.');
    const generation = this.generation;
    const init = data ? post(data) : {};
    let token;
    const send = async rejected => {
      token = account.authorize ? await account.authorize(rejected) : account.accessToken;
      check(generation === this.generation, 'The account changed.');
      const reply = await request(
        this.base + '/v1/fleet' + path,
        { ...init, headers: { ...init.headers, authorization: 'Bearer ' + token } },
        data ? 35000 : 8000,
      );
      check(generation === this.generation, 'The account changed.');
      return reply;
    };
    let result = await send();
    if (result.status === 401 && account.authorize) {
      // Retry only a directory read. Never run a machine command twice.
      if (!data) result = await send(token);
      else await account.authorize(token);
      check(generation === this.generation, 'The account changed.');
      if (result.status === 401) {
        // The issuer still recognizes the owner. Retire unconfirmed
        // controls until the next successful directory read.
        this.clearRemote();
        throw new Notice('Check your sign-in under Connect and try again.');
      }
    }
    if (result.status === 409) throw new Notice('This machine is offline. Tubs will keep checking for it.');
    if (result.status === 401) {
      this.clearRemote();
      throw new FleetSessionExpired('Sign in to Shebang Connect again.');
    }
    if ([403, 404].includes(result.status)) {
      if (path) {
        // Revoking one grant should not make every other machine disappear.
        this.directoryRevision++;
        const id = path.split('/')[1];
        if (result.status === 404) this.remote.delete(id);
        else if (this.remote.has(id)) Object.assign(this.remote.get(id), { remoteStatus: 'disabled', full: undefined });
        this.dropStale();
        void this.reach();
      } else {
        this.clearRemote();
        if (result.status === 404) throw new Notice('Can’t reach Shebang Connect. Tubs will keep trying.');
      }
      throw new Notice('Remote access is unavailable. Check your account under Connect and the machine’s status in Machines.');
    }
    check(result.ok, 'Shebang Connect didn’t confirm the request. Check the machine’s status before trying again.');
    return result.data;
  }
  dropStale() {
    for (const [id, live] of this.live) {
      if (live.path !== 'Remote Dashboard') continue;
      const remoteId = this.rows.find(row => row.id === id)?.remoteId ?? id.slice(7);
      if (this.remote.get(remoteId)?.remoteStatus !== 'online') this.live.delete(id);
    }
  }
  // Resolves to the list Connect gave, or to nothing when what it gave no
  // longer counts. Only a list says that a machine has gone.
  async discover(account) {
    check(account?.accessToken);
    if (this.account?.accessToken !== account.accessToken || this.account?.subject !== account.subject) {
      this.clearRemote();
      this.account = account;
    }
    if (this.loading) return this.loading;
    const generation = this.generation;
    this.loading = this.refreshRemote(generation).finally(() => {
      if (this.generation === generation) this.loading = undefined;
    });
    return this.loading;
  }
  async refreshRemote(generation) {
    const seen = new Map([...this.live].map(([id, row]) => [id, row.lastContact]));
    const revision = this.directoryRevision;
    const { instances, chosen } = await this.cloud('');
    check(this.generation === generation);
    // A response that left the server before a denial can't replace it.
    if (revision !== this.directoryRevision) return;
    check(Array.isArray(instances));
    const entries = new Map();
    for (const { id, name, status, connected, role, profile, view, full, leader } of instances) {
      if (connected === false) continue;
      check(
        typeof id === 'string' &&
          machineId.test(id) &&
          typeof name === 'string' &&
          ['online', 'offline', 'disabled'].includes(status) &&
          !entries.has(id),
      );
      entries.set(id, {
        id: 'portal-' + id,
        ...deviceDetails({ role, profile }),
        remoteId: id,
        name: name.slice(0, 80),
        remoteStatus: status,
        ...(status === 'online' && view === true ? { liveView: true } : {}),
        ...(status === 'online' && full === true ? { full: true } : {}),
        ...(leader === true ? { leads: true } : {}),
        ...(id === chosen ? { chosenLeader: true } : {}),
        lastContact: seen.get('portal-' + id) ?? this.remote.get(id)?.lastContact,
      });
    }
    this.remote = entries;
    this.dropStale();
    await this.reach();
    return entries;
  }
  view() {
    const visible = this.remoteOnly ? this.rows.filter(m => !m.owned) : this.rows;
    const rows = [
      ...visible,
      // A parked local machine must not reappear through its Connect entry.
      ...[...this.remote.values()].filter((r) => !this.rows.some((m) => m.remoteId === r.remoteId)),
    ];
    return rows.map((saved) => {
      // A linked machine is reached through its gateway, whatever address was
      // saved for it before.
      const way = !saved.owned && this.gateways?.origin(saved.remoteId);
      const { full, ...known } = saved;
      const row = way ? { ...known, origin: way, gateway: true } : known;
      const via = way && this.gateways.via(row.remoteId);
      const { remoteStatus, liveView, leads, chosenLeader } = this.remote.get(row.remoteId) ?? {};
      const live = this.live.get(row.id);
      const direct = via === 'connect' ? 'Shebang Connect' : row.origin?.startsWith('http:') && !way ? 'Loopback' : 'Direct / Mesh';
      const status = row.origin && !way
        ? 'Unchecked'
        : remoteStatus
          ? { offline: 'Offline', disabled: 'Disabled', online: 'Online' }[remoteStatus]
          : 'Sign in';
      const now = { status, ...live };
      return {
        // What can be done with it from here, whatever the route: everything,
        // the basics of an older version, or nothing until something changes.
        access: row.origin ? now.status === 'Sign in' && remoteStatus !== 'online' ? 'signin' : 'full'
          : { online: 'basic', disabled: 'off', offline: 'offline' }[remoteStatus] ?? 'signin',
        ...row,
        remoteStatus,
        liveView,
        leads: leads ?? live?.leader?.leads,
        chosenLeader,
        status,
        ...(way ? { via } : {}),
        path: way && !via ? 'Not connected' : row.origin ? direct : remoteStatus ? 'Remote Dashboard' : 'Local setup',
        ...live,
      };
    });
  }
  row(id) {
    const row = this.view().find((m) => m.id === id);
    check(row, 'Choose a machine in your fleet.');
    return row;
  }
  add(machine) {
    const row = { lastContact: Date.now(), ...machine, id: randomUUID() };
    this.rows.push(row);
    this.persist();
    return row.id;
  }
  attach(value, id, leader = false) {
    const origin = dashboardOrigin(value);
    check(!this.rows.some((m) => m.origin === origin && m.id !== id), 'This address is already in your fleet.');
    if (!id) return this.add({ origin, name: new URL(origin).host, lastContact: undefined, ...(leader ? { expectLeader: true } : {}) });
    const row = this.rows.find((m) => m.id === id);
    check(row && !row.origin);
    row.origin = origin;
    this.persist();
    return id;
  }
  async direct(row, path, options, timeout) {
    const cookie = await this.cookie(row);
    if (!cookie && !row.gateway) this.live.set(row.id, { status: 'Sign in' });
    check(cookie, 'Open the dashboard and sign in, then refresh.');
    const res = await request(
      dashboardOrigin(row.origin) + '/v1/' + path,
      {
        ...options,
        headers: { ...options?.headers, cookie, 'x-tubd-csrf': '1' },
      },
      timeout,
    );
    if ([401, 403].includes(res.status) && !row.gateway) {
      this.live.set(row.id, { status: 'Sign in' });
      throw new Notice('Access denied. Open the dashboard to sign in again.');
    }
    if (res.status === 409 && path === 'leader/defaults') return { status: 'conflict' };
    if (res.status === 412) throw new NameTaken('This name is already in use on the machine.');
    check(res.ok, 'The machine did not confirm the request. Refresh to check its status.');
    return res.data;
  }
  // One read for a native screen. Logs are text, everything else is JSON.
  read(row, path) {
    this.checkIdentity(row);
    return this.direct(row, path, path.includes('/logs') ? { text: true } : {}, 12000);
  }
  // Names the open screen has just listed, so its buttons work without a
  // separate refresh.
  learn(id, names) {
    this.known.set(id, new Set([...(names.length === 1 ? this.known.get(id) ?? [] : []), ...names]));
  }
  // One live view through Connect, for a machine that isn't open.
  async glimpse(row, query) {
    return cleanView(query, await this.cloud('/' + row.remoteId + '/actions', { op: 'view', query }));
  }
  // Connect picks the leader. The owner can name one, or hand the choice back.
  async chooseLeader(id) {
    const row = id === null ? null : this.row(id);
    check(row === null || row.remoteId, 'Choose a machine in this fleet.');
    await this.cloud('/leader', { id: row && row.remoteId });
  }
  // The names and states an earlier Connect approval covers.
  async states(row) {
    return summarize((await this.cloud('/' + row.remoteId + '/actions', { op: 'list' })).tubs);
  }
  // A live view through Connect. The login is checked when it opens. A
  // refused login is renewed once, since nothing here changes the machine.
  async stream(row, query, signal, show) {
    const account = this.account, generation = this.generation;
    check(account?.accessToken && row.remoteId, 'Sign in to Shebang Connect.');
    const open = async rejected => {
      const token = account.authorize ? await account.authorize(rejected) : account.accessToken;
      check(generation === this.generation, 'The account changed.');
      const init = post({ op: 'view', query });
      return [token, await fetch(this.base + '/v1/fleet/' + row.remoteId + '/stream', { ...init, redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(6 * 60000)]), headers: { ...init.headers, authorization: 'Bearer ' + token } })];
    };
    let [token, res] = await open();
    if (res.status === 401 && account.authorize) {
      await res.body?.cancel();
      [token, res] = await open(token);
    }
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 401) throw new FleetSessionExpired('Sign in to Shebang Connect again.');
      throw new Notice('The live view is unavailable.');
    }
    let pending = '';
    const decoder = new TextDecoder();
    for await (const part of res.body) {
      check(generation === this.generation && this.remote.get(row.remoteId)?.remoteStatus === 'online', 'The account changed.');
      pending += decoder.decode(part, { stream: true });
      check(pending.length < 512 * 1024);
      const events = pending.split('\n\n');
      pending = events.pop();
      for (const event of events) if (event.startsWith('data: ')) show(cleanView(query, JSON.parse(event.slice(6))));
    }
  }
  // Fill in Fleet's apps for machines that are only reachable through
  // Connect, so nobody has to ask for the list first.
  async refreshConnected() {
    const rows = this.view().filter(m => m.remoteStatus === 'online' && !m.direct && (!m.origin || m.path === 'Remote Dashboard') &&
      !this.operations.has(m.id) && !(m.listed > Date.now() - 30000)).slice(0, 12);
    const generation = this.generation;
    await Promise.all(rows.map(async row => {
      try {
        const query = { view: 'machine', range: '1h' };
        const reply = await this.cloud('/' + row.remoteId + '/actions', row.liveView ? { op: 'view', query } : { op: 'list' });
        if (generation !== this.generation || this.operations.has(row.id) || this.remote.get(row.remoteId)?.remoteStatus !== 'online') return;
        const view = row.liveView && cleanView(query, reply);
        this.live.set(row.id, { path: 'Remote Dashboard', direct: false, status: 'Online', lastContact: Date.now(), listed: Date.now(),
          tubs: summarize(view ? view.apps : reply.tubs), ...(view ? { glance: view.machine } : {}) });
      } catch { /* The next refresh tries again. */ }
    }));
  }
  // Only a dashboard the owner explicitly signed into can supply a group.
  // Never connect to addresses advertised by another device's directory.
  async leadership(row) {
    const result = await this.direct(row, 'leader', {}, 4500);
    const direct = result?.direct;
    if (!direct || !groupId.test(direct.group) || !Array.isArray(direct.members) ||
        direct.members.length > 100 || (row.expectLeader && result.role !== 'leader') ||
        (result.source === 'connect' && !direct.members.length)) return;
    const members = direct.members.filter(m => typeof m?.name === 'string' && groupId.test(m.id))
      .map(m => ({ name: m.name.slice(0, 80), ...deviceDetails(m) }));
    return { group: direct.group, members, ...(result.leading === true ? { leads: true } : {}), active: typeof result.active === 'string' ? result.active.slice(0, 80) : undefined };
  }
  async probe(row) {
    const info = await this.direct(row, 'instance', {}, 4500);
    check(typeof info.name === 'string');
    const saved = this.rows.find((m) => m.id === row.id);
    const remoteId = info.directoryId;
    if (row.gateway) check(remoteId === row.remoteId && this.row(row.id).origin === row.origin, 'The machine changed.');
    else check(saved && saved.origin === row.origin, 'The machine changed.');
    if (!saved) return info;
    if (remoteId !== undefined) {
      check(
        typeof remoteId === 'string' &&
          machineId.test(remoteId) &&
          (!saved.remoteId || saved.remoteId === remoteId) &&
          !this.rows.some((m) => m.remoteId === remoteId && m !== saved),
        'The machine identity changed. Check the dashboard address.',
      );
    }
    const name = info.name.slice(0, 80);
    const details = deviceDetails(info);
    const step = saved.owned && info.onboarded !== true
      ? saved.setupStep ?? (info.onboarded === false ? 2 : undefined) : undefined;
    if (saved.remoteId !== remoteId || saved.name !== name || saved.setupStep !== step || saved.role !== details.role ||
        JSON.stringify(saved.profile) !== JSON.stringify(details.profile) || !(saved.lastContact > Date.now() - 60000)) {
      delete saved.profile;
      delete saved.role;
      Object.assign(saved, details);
      if (step) saved.setupStep = step;
      else delete saved.setupStep;
      saved.remoteId = remoteId;
      saved.name = name;
      saved.lastContact = Date.now();
      this.persist();
    }
    return info;
  }
  // Whether a tub has this name right now. Undefined when that can't be told.
  async hasTub(id, name) {
    this.invalidateList(id);
    await this.inspect({ ...this.row(id) }, true).catch(() => {});
    return this.row(id).tubs?.some(tub => tub.name === name);
  }
  invalidateList(id) {
    if (!this.view().some(row => row.id === id && row.origin)) return;
    // A dashboard may have changed workloads while an older list read was
    // still in flight. Hide its controls until a fresh direct read returns.
    this.invalidated.set(id, Symbol());
    const live = this.live.get(id);
    if (live?.direct) {
      delete live.listed;
      delete live.tubs;
    }
  }
  // Read only authenticated direct routes. Never use a remote action for
  // polling. Docker listings are slower, so limit them to Fleet and cache.
  async refreshDirect(list = false) {
    const queue = this.view().filter(m => m.origin && !this.operations.has(m.id));
    const worker = async () => {
      while (queue.length) {
        const { id } = queue.shift();
        const row = this.view().find(m => m.id === id);
        if (!row?.origin || this.operations.has(id)) continue;
        if (this.checks.has(id)) {
          await this.checks.get(id);
          // A status-only probe may have begun before leaving the dashboard.
          // Let one waiting Fleet read fill the invalidated list immediately.
          if (!list || !this.invalidated.has(id) || this.operations.has(id) || !this.view().some(m => m.id === id && m.origin === row.origin)) continue;
          if (this.checks.has(id)) {
            await this.checks.get(id);
            continue;
          }
        }
        const work = this.inspect({ ...row }, list).finally(() => this.checks.delete(id));
        this.checks.set(id, work);
        await work;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  }
  async inspect(row, list = false) {
    const { id } = row;
    try {
      const info = await this.probe(row);
      const live = this.live.get(id);
      const updated = { ...(live?.direct && row.remoteId === this.row(id).remoteId ? live : {}),
        status: 'Online', direct: true };
      if (info.leaderAvailable === true && info.role && (info.role === 'leader' || !row.remoteId) &&
          (!updated.leaderChecked || updated.leaderChecked < Date.now() - 20000)) {
        updated.leader = await this.leadership(row).catch(() => undefined);
        if (this.live.get(id)?.status === 'Sign in' && this.live.get(id) !== live) return;
        updated.leaderChecked = Date.now();
      } else if (!info.leaderAvailable || !info.role) delete updated.leader;
      const revision = this.invalidated.get(id);
      if (list && !this.operations.has(id) && (revision || !(updated.listed > Date.now() - 30000))) {
        try {
          updated.tubs = summarize(await this.direct(row, 'tubs', {}, 5500));
          if (revision !== this.invalidated.get(id)) return;
          this.invalidated.delete(id);
          updated.listed = Date.now();
          const stats = await this.direct(row, 'stats?machine=1', {}, 5500).catch(() => undefined);
          if (this.live.get(id)?.status === 'Sign in' && this.live.get(id) !== live) return;
          if (stats?.machine) updated.glance = glance(stats.machine);
        } catch {
          if (this.live.get(id)?.status === 'Sign in' && this.live.get(id) !== live) return;
          delete updated.tubs;
          delete updated.listed;
        }
      }
      if (this.view().some(m => id === m.id && row.origin === m.origin)) this.live.set(id, updated);
    } catch (error) {
      if (!this.view().some(m => m.id === id && m.origin === row.origin)) return void this.live.delete(id);
      if (error instanceof Unreachable) {
        if (this.remote.get(row.remoteId)?.remoteStatus === 'online') {
          const old = this.live.get(id);
          this.live.set(id, { ...(old?.path === 'Remote Dashboard' ? old : {}), path: 'Remote Dashboard', status: 'Online', direct: false });
        } else this.live.set(id, { status: 'Offline' });
      } else this.live.set(id, { status: row.gateway ? 'Offline' : 'Sign in' });
    }
  }
  checkIdentity(previous) {
    const current = this.row(previous.id);
    check(
      current.remoteId === previous.remoteId && current.name === previous.name && current.origin === previous.origin,
      'The machine identity changed. Refresh and review the target again.',
    );
  }
  action(input) {
    return this.exclusive(input.id, () => this.perform(input));
  }
  async exclusive(id, work) {
    check(!this.operations.has(id), 'There is another action in progress.');
    this.operations.add(id);
    try {
      await this.checks.get(id);
      return await work();
    } finally {
      this.operations.delete(id);
    }
  }
  async perform({ id, op, name }) {
    const row = this.row(id);
    check(
      op === 'list' ||
        (['start', 'stop', 'restart'].includes(op) &&
          typeof name === 'string' &&
          tubName.test(name) &&
          (row.tubs?.some((t) => t.name === name) || this.known.get(id)?.has(name))),
      'Refresh and select a tub first.',
    );
    let direct = !!row.origin;
    this.live.delete(id);
    if (direct) {
      try {
        await this.probe(row);
        if (op !== 'list') this.checkIdentity(row);
      } catch (error) {
        // Decide the route using only a read. Never switch paths on a bad
        // certificate, an HTTP error, a missing session or an uncertain write.
        if (!(error instanceof Unreachable)) throw error;
        this.live.set(id, { status: 'Offline' });
        direct = false;
      }
    }
    let list;
    if (!direct)
      check(row.remoteStatus === 'online', 'Can’t reach this machine. Check its status in Machines.');
    try {
      if (direct) {
        for (const step of op === 'restart' ? ['stop', 'start'] : op === 'list' ? [] : [op])
          await this.direct(row, 'tubs/' + name + '/' + step, post({}), 60000);
        list = await this.direct(row, 'tubs');
        this.invalidated.delete(id);
      } else {
        const result = await this.cloud('/' + row.remoteId + '/actions', op === 'list' ? { op } : { op, name });
        check(this.remote.get(row.remoteId)?.remoteStatus === 'online', 'Remote access changed.');
        list = result.tubs;
      }
      this.live.set(id, {
        ...(direct && row.gateway ? {} : { path: direct ? (row.origin.startsWith('http:') ? 'Loopback' : 'Direct / Mesh') : 'Remote Dashboard' }),
        direct,
        status: 'Online',
        lastContact: Date.now(),
        tubs: summarize(list),
        listed: Date.now(),
      });
    } catch (error) {
      if (error instanceof FleetSessionExpired) throw error;
      if (op !== 'list') {
        const machine = this.view().find(m => m.id === id);
        const next = machine?.origin || machine?.remoteStatus === 'online'
          ? 'Check its status before trying again.'
          : 'Check remote control on the machine before trying again.';
        throw new Notice('Couldn’t confirm whether ' + name + ' ' + { start: 'started', stop: 'stopped', restart: 'restarted' }[op] + ' on ' + row.name + '. ' + next);
      }
      throw error;
    }
  }
  async remove(id) {
    // What was saved here, not the way in its Shebang account gives.
    const row = this.rows.find(m => m.id === id);
    check(row && (row.origin || row.preferences));
    if (row.origin && (await this.cookie(row))) {
      try {
        await this.direct(row, 'session', { method: 'DELETE' });
      } catch (error) {
        if (this.live.get(id)?.status !== 'Sign in') throw error;
      }
    }
    const index = this.rows.findIndex((m) => m.id === id);
    check(index >= 0);
    this.rows.splice(index, 1);
    this.live.delete(id);
    this.invalidated.delete(id);
    this.persist();
  }
  async upload(id, name, archive, createOnly = false) {
    const row = this.row(id);
    return this.exclusive(id, () => this.sendArchive(row, name, archive, createOnly));
  }
  async sendArchive(row, name, archive, createOnly) {
    const { id } = row;
    this.checkIdentity(row);
    check(row.direct && this.row(id).direct && tubName.test(name), 'Refresh a direct target first.');
    await this.probe(row);
    this.checkIdentity(row);
    try {
      await this.direct(
        row,
        'tubs/' + name,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/zip', ...(createOnly ? { 'if-none-match': '*' } : {}) },
          body: archive,
        },
        300000,
      );
    } catch (error) {
      if (error instanceof NameTaken) throw error;
      throw new Notice('Deployment unconfirmed. Check the dashboard log before trying again.');
    } finally {
      // A lost response can still mean the new tub exists. Read it back on
      // the next visit, without repeating the upload.
      this.invalidateList(id);
    }
  }
}
