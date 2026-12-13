// The minute checks: memory that stays high, snapshots that stopped,
// addresses that went down, keys about to expire, and the disk clean-up.
// Real Alerts (in a temporary folder), fake sources and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Alerts } from '../src/alerts.ts';
import { snapshotOverdue, Watcher, type WatchedTub, type WatchSources } from '../src/watch.ts';

const H = 3_600_000;
const DAY = 24 * H;

async function rig(over: Partial<WatchSources> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-watch-'));
  const alerts = new Alerts(dir, { fetch: (async () => new Response('ok')) as typeof fetch });
  const clock = { now: Date.UTC(2026, 11, 7, 12) };
  const world = {
    tubs: [] as WatchedTub[],
    pressed: new Map<string, { since: number; percent: number }>(),
    latest: new Map<string, number | null>(),
    tunnels: [] as { domain: string; connector?: string; status?: string }[],
    expiries: [] as { key: string; what: string; expiresAt: string; fix: string }[],
    disk: 50 as number | undefined,
    pruned: 0,
    prune: { removed: ['abc'], bytes: 2e9 },
  };
  const w = new Watcher({
    alerts,
    now: () => clock.now,
    tubs: async () => world.tubs,
    pressed: (t) => world.pressed.get(t),
    latestPressure: (t) => world.latest.get(t),
    tunnels: async () => world.tunnels,
    expiries: async () => world.expiries,
    diskUsed: async () => world.disk,
    prune: async () => {
      world.pruned++;
      return world.prune;
    },
    ...over,
  });
  const sent = async () => (await alerts.get()).recent.map((a) => `${a.event}: ${a.title}`).reverse();
  return { w, alerts, clock, world, sent, done: () => rm(dir, { recursive: true, force: true }) };
}

test('memory: alerts once while it stays high, and says when it is back under', async () => {
  const r = await rig();
  try {
    r.world.tubs = [{ name: 'api', createdAt: new Date(r.clock.now - DAY).toISOString(), hasData: false, everyHours: 0 }];
    await r.w.tick();
    r.world.pressed.set('api', { since: r.clock.now - 5 * 60_000, percent: 94.6 });
    await r.w.tick();
    await r.w.tick();
    // The window no longer holds, but it is still high: no recovery yet.
    r.world.pressed.delete('api');
    r.world.latest.set('api', 92);
    await r.w.tick();
    r.world.latest.set('api', 60);
    await r.w.tick();
    assert.deepEqual(await r.sent(), [
      'tub.memory: api has used 95 % of its memory limit for 5 minutes',
      'tub.recovered: api\'s memory is back under 90 % of its limit',
    ]);
    // Settings move the line.
    await r.alerts.set({ memoryPercent: 80, memoryMinutes: 10 });
    let asked: [number, number] | undefined;
    const r2 = await rig({ pressed: (_t, p, m) => ((asked = [p, m]), undefined) });
    await r2.alerts.set({ memoryPercent: 80, memoryMinutes: 10 });
    r2.world.tubs = r.world.tubs;
    await r2.w.tick();
    assert.deepEqual(asked, [80, 10]);
    await r2.done();
    await assert.rejects(r.alerts.set({ memoryPercent: 30 }), /memoryPercent is 50 to 100/);
  } finally {
    await r.done();
  }
});

test('snapshots: late when twice the schedule and an hour pass without one', async () => {
  const now = Date.UTC(2026, 11, 7, 12);
  const ago = (h: number) => new Date(now - h * H).toISOString();
  assert.equal(snapshotOverdue(ago(48), 24, now), false);
  assert.equal(snapshotOverdue(ago(49.5), 24, now), true);
  assert.equal(snapshotOverdue(ago(3.5), 1, now), true);

  const r = await rig();
  try {
    r.world.tubs = [
      { name: 'notes', createdAt: ago(200), hasData: true, everyHours: 24, newestSnapshot: ago(60) },
      { name: 'fresh', createdAt: ago(10), hasData: true, everyHours: 24 },
      { name: 'never', createdAt: ago(200), hasData: true, everyHours: 0 },
      { name: 'nodata', createdAt: ago(200), hasData: false, everyHours: 24 },
      { name: 'old', createdAt: ago(100), hasData: true, everyHours: 24 },
    ];
    await r.w.tick();
    await r.w.tick();
    r.world.tubs[0]!.newestSnapshot = ago(1);
    await r.w.tick();
    assert.deepEqual(await r.sent(), [
      'snapshot.missing: notes has had no snapshot for longer than its schedule allows',
      'snapshot.missing: old has had no snapshot for longer than its schedule allows',
      'tub.recovered: notes has a recent snapshot again',
    ]);
    const detail = (await r.alerts.get()).recent.find((a) => a.tub === 'old')!.detail!;
    assert.match(detail, /every 24 h; it has none yet/);
  } finally {
    await r.done();
  }
});

test('tunnels: down two minutes in a row before it alerts, then up again', async () => {
  const r = await rig();
  try {
    r.world.tunnels = [{ domain: 'example.com', connector: 'running', status: 'healthy' }, { domain: 'tubs.dev', connector: 'running' }];
    await r.w.tick();
    // A blip: one bad minute.
    r.world.tunnels[0]!.connector = 'restarting';
    await r.w.tick();
    r.world.tunnels[0]!.connector = 'running';
    await r.w.tick();
    assert.deepEqual(await r.sent(), []);
    r.world.tunnels[0]!.connector = 'exited';
    r.world.tunnels[1]!.status = 'down';
    await r.w.tick();
    await r.w.tick();
    await r.w.tick();
    r.world.tunnels[0]!.connector = 'running';
    await r.w.tick();
    assert.deepEqual(await r.sent(), [
      'tunnel.down: example.com is down: its connector is exited',
      'tunnel.down: tubs.dev is down: Cloudflare reports its tunnel down',
      'tub.recovered: example.com is up again',
    ]);
  } finally {
    await r.done();
  }
});

test('shares: out of reach two minutes running before it alerts, naming the home, then back', async () => {
  const shares = [{ project: 'notes', home: 'home', here: false, online: true, stale: false, parts: ['notes-web'] }];
  const r = await rig({ shares: async () => shares });
  try {
    await r.w.tick();
    shares[0]!.online = false;
    await r.w.tick();
    assert.deepEqual(await r.sent(), [], 'one minute is a blip');
    await r.w.tick();
    await r.w.tick();
    shares[0]!.online = true;
    await r.w.tick();
    const sent = await r.sent();
    assert.equal(sent.length, 2);
    assert.match(sent[0]!, /^share.unreachable: notes's shared files can't be reached on home/);
    assert.match(sent[1]!, /notes's shared files can be reached again/);
  } finally {
    await r.done();
  }
});

test('expiry: a warning inside the window, once, and again after a renewal nears its new date', async () => {
  const r = await rig();
  try {
    const at = (d: number) => new Date(r.clock.now + d * DAY).toISOString();
    r.world.expiries = [
      { key: 'agent:a1', what: 'ci\'s agent key', expiresAt: at(3), fix: 'renew' },
      { key: 'agent:a2', what: 'bot\'s agent key', expiresAt: at(30), fix: 'renew' },
      { key: 'github', what: 'The GitHub token (braven)', expiresAt: at(-1), fix: 'reconnect' },
    ];
    await r.w.tick();
    await r.w.tick();
    // Renewed for a month: quiet; then the clock catches up with it.
    r.world.expiries[0]!.expiresAt = at(33);
    await r.w.tick();
    r.clock.now += 27 * DAY;
    await r.w.tick();
    assert.deepEqual(await r.sent(), [
      'expiry.soon: ci\'s agent key expires in 3 days',
      'expiry.soon: The GitHub token (braven) has expired',
      'expiry.soon: ci\'s agent key expires in 6 days',
      'expiry.soon: bot\'s agent key expires in 3 days',
    ]);
  } finally {
    await r.done();
  }
});

test('disk clean-up: above the threshold, at most once an hour, never when off', async () => {
  const r = await rig();
  try {
    await r.alerts.set({ events: { 'images.pruned': true } });
    r.world.disk = 80;
    await r.w.tick();
    assert.equal(r.world.pruned, 0, 'under 85 %');
    r.world.disk = 88;
    await r.w.tick();
    await r.w.tick();
    assert.equal(r.world.pruned, 1, 'once an hour');
    r.clock.now += H + 1;
    r.world.prune = { removed: [], bytes: 0 };
    await r.w.tick();
    assert.equal(r.world.pruned, 2);
    assert.deepEqual(await r.sent(), ['images.pruned: Removed 1 old image (2.0 GB): the disk was 88 % full'], 'nothing removed, nothing said');
    await r.alerts.set({ pruneAbovePercent: 0 });
    r.clock.now += 2 * H;
    await r.w.tick();
    assert.equal(r.world.pruned, 2, 'off');
    await assert.rejects(r.alerts.set({ pruneAbovePercent: 20 }), /0 \(never\) or 50 to 99/);
  } finally {
    await r.done();
  }
});

test('one failing check doesn\'t stop the others', async () => {
  const r = await rig({ tunnels: async () => { throw new Error('cloudflare is unreachable'); } });
  const errors: string[] = [];
  const was = console.error;
  console.error = (m: string) => errors.push(m);
  try {
    r.world.expiries = [{ key: 'github', what: 'The GitHub token', expiresAt: new Date(r.clock.now + DAY).toISOString(), fix: '' }];
    await r.w.tick();
    assert.deepEqual(await r.sent(), ['expiry.soon: The GitHub token expires in less than a day']);
    assert.deepEqual(errors, ['watch: cloudflare is unreachable']);
  } finally {
    console.error = was;
    await r.done();
  }
});
