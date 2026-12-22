import { setTimeout as delay } from 'node:timers/promises';
import { check, Unreachable } from './common.mjs';
import { FleetSessionExpired } from './fleet.mjs';
import { buildView, viewQuery } from './machine-view.mjs';

// Data for the native screens. A machine that answers on its own address is
// read there. Otherwise the same view streams through Shebang Connect, and
// the direct address is tried again in the background. The person using the
// app never picks a route. Reads only: changes go through Fleet.action once.
const directEvery = { machine: 3000, app: 3000, logs: 1500, fleet: 5000, remote: 12000 };
const recheck = 30000;
const fleetSlot = id => 'fleet/' + id;

export class LiveViews {
  constructor(fleet, push, { visible = () => true, every = directEvery, probeEvery = recheck } = {}) {
    Object.assign(this, { fleet, push, visible, every, probeEvery });
    this.slots = new Map();
    this.links = new Map(); // machine id -> web addresses its last view listed
  }

  // The fleet overview reads every machine at once, each on its own. Through
  // Connect these are single reads, which leaves its few streams to the one
  // machine or app a person has open.
  watchFleet(range) {
    const query = range && viewQuery({ view: 'machine', range });
    check(!range || query, 'Choose a time range.');
    if (query?.range !== this.fleetQuery?.range) for (const slot of this.slots.keys()) if (slot.startsWith('fleet/')) this.stop(slot);
    this.fleetQuery = query;
    this.sync();
  }
  // Machines come and go while the overview is open.
  sync() {
    const rows = this.fleetQuery ? this.fleet.view() : [];
    for (const slot of this.slots.keys()) if (slot.startsWith('fleet/') && !rows.some(m => slot === fleetSlot(m.id))) this.stop(slot);
    for (const row of rows) {
      const access = [row.remoteStatus, row.liveView, row.gateway, row.status === 'Sign in'].join();
      const active = this.slots.get(fleetSlot(row.id));
      if (!active) this.start({ slot: fleetSlot(row.id), id: row.id, query: this.fleetQuery, access });
      else if (active.access !== access) {
        // Something about reaching it changed. Don't sit out the wait.
        active.access = access;
        active.wake.abort();
      }
    }
  }
  stop(slot) {
    this.slots.get(slot)?.stop.abort();
    this.slots.delete(slot);
  }
  start(slot) {
    const active = { ...slot, stop: new AbortController(), wake: new AbortController() };
    this.slots.set(active.slot, active);
    void this.run(active);
  }

  watch({ slot, id, query }) {
    check(slot === 'main' || slot === 'logs');
    this.stop(slot);
    if (slot === 'main' && !id) this.watch({ slot: 'logs' });
    if (!id) return;
    const clean = viewQuery(query);
    check(clean && (slot === 'logs') === (clean.view === 'logs'), 'Choose a machine or app.');
    this.fleet.row(id);
    this.start({ slot, id, query: clean });
  }
  // After sleep or on another network, nothing read earlier says much.
  wake() {
    for (const active of this.slots.values()) {
      active.fresh = true;
      active.wake.abort();
    }
  }
  // Read again now, for instance after starting an app.
  kick(id) {
    for (const active of this.slots.values()) if (active.id === id) active.wake.abort();
  }
  close() {
    this.fleetQuery = undefined;
    for (const active of this.slots.values()) active.stop.abort();
    this.slots.clear();
  }
  watching(id) {
    return this.slots.get('main')?.id === id || this.slots.has(fleetSlot(id));
  }
  allows(id, url) {
    return !!this.links.get(id)?.has(url);
  }

  report(active, patch) {
    if (active.stop.signal.aborted) return;
    const { view } = patch;
    if (view && view.view !== 'logs') {
      const apps = view.app ? [view.app] : view.apps;
      const known = view.app && this.links.get(active.id) || new Set();
      for (const app of apps) for (const url of [app.url, ...(app.addresses ?? [])]) if (url) known.add(url);
      this.links.set(active.id, known);
      this.fleet.learn(active.id, apps.map(app => app.name));
    }
    this.push({ slot: active.slot.split('/')[0], id: active.id, query: active.query, ...patch });
  }
  async rest(active, ms) {
    const { wake } = active;
    await delay(ms, null, { signal: AbortSignal.any([active.stop.signal, wake.signal]) }).catch(() => {});
    if (wake.signal.aborted) active.wake = new AbortController();
  }

  async run(active) {
    const { signal } = active.stop;
    let avoidDirect = 0, failures = 0, why = 'offline';
    while (!signal.aborted) {
      if (!this.visible()) { await this.rest(active, 700); continue; }
      let row;
      try { row = this.fleet.row(active.id); } catch { return this.report(active, { status: 'gone' }); }
      // While its address is left alone, what was wrong with it still holds. A
      // sign-in since then is a reason to go back at once.
      if (why === 'signin' && row.status !== 'Sign in') avoidDirect = 0;
      if (active.fresh) { avoidDirect = failures = 0; active.fresh = false; }
      let reason = Date.now() < avoidDirect ? why : 'offline';
      if (row.origin && Date.now() >= avoidDirect) {
        try {
          const view = await buildView(active.query, path => this.fleet.read(row, path));
          const route = row.gateway && this.fleet.row(row.id).via === 'connect' ? 'connect' : 'direct';
          this.report(active, { view, route, status: 'live' });
          failures = 0;
          await this.rest(active, this.every[!active.slot.startsWith('fleet/') ? active.query.view : route === 'direct' ? 'fleet' : 'remote']);
          continue;
        } catch (error) {
          if (signal.aborted) return;
          const asked = this.fleet.live.get(row.id)?.status === 'Sign in';
          if (!(error instanceof Unreachable) && !asked) {
            // The machine answered, just not with this. An app may be gone,
            // or one reading slow. A single miss is not worth a message.
            if (++failures > 1) this.report(active, { status: 'failed' });
            await this.rest(active, Math.min(15000, 2000 * failures));
            continue;
          }
          reason = why = asked ? 'signin' : 'offline';
          // A gateway paces itself.
          avoidDirect = Date.now() + (row.gateway ? Math.min(5000, this.probeEvery) : this.probeEvery);
        }
      }
      if (row.remoteStatus === 'online') {
        try {
          if (row.liveView && active.slot.startsWith('fleet/')) {
            this.report(active, { view: await this.fleet.glimpse(row, active.query), route: 'connect', status: 'live' });
            await this.rest(active, this.every.remote);
          } else if (row.liveView) await this.stream(active, row);
          else {
            // Approved before live views existed. Show what that covers.
            if (active.query.view === 'logs') { this.report(active, { status: 'limited' }); return; }
            const tubs = await this.fleet.states(row);
            const apps = tubs.map(t => ({ name: t.name, state: t.state === 'running' ? 'running' : 'stopped' }));
            const app = apps.find(a => a.name === active.query.name);
            if (active.query.view === 'app' && !app) return this.report(active, { status: 'gone' });
            this.report(active, { route: 'connect', status: 'limited', view: active.query.view === 'app'
              ? { view: 'app', range: active.query.range, app: { ...app, addresses: [], services: [] }, activity: [] }
              : { view: 'machine', range: active.query.range, machine: {}, apps, activity: [] } });
            await this.rest(active, 15000);
          }
          failures = 0;
          continue;
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof FleetSessionExpired) reason = 'expired';
        }
      } else if (row.remoteStatus === 'disabled' && reason !== 'signin') reason = 'private';
      if (++failures > 1 || reason !== 'offline') this.report(active, { status: reason });
      await this.rest(active, Math.min(20000, 1500 * failures));
    }
  }

  // Stay on Connect until it drops, the user moves on or the machine's own
  // address starts answering again.
  async stream(active, row) {
    const { wake } = active;
    const direct = new AbortController();
    const signal = AbortSignal.any([active.stop.signal, wake.signal, direct.signal]);
    const probe = row.origin && setInterval(() => {
      void this.fleet.probe(row).then(() => direct.abort(), () => {});
    }, this.probeEvery);
    try {
      await this.fleet.stream(row, active.query, signal, view => {
        this.report(active, { view, route: 'connect', status: 'live' });
        if (!this.visible()) direct.abort();
      });
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      clearInterval(probe);
      if (wake.signal.aborted && active.wake === wake) active.wake = new AbortController();
    }
  }
}
