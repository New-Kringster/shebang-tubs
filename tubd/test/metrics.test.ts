// Usage over time: samples into SQLite, read back in buckets per range, and
// whether a tub's memory stayed high long enough to alert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Metrics, parseDockerStat, type Reading, type TubReading } from '../src/metrics.ts';
import { memoryPressure } from '../src/store.ts';

const GiB = 1024 ** 3;

function rig() {
  let now = Date.UTC(2026, 11, 7, 12);
  let next: Reading = { machine: { cpuPercent: 10, memoryBytes: 2 * GiB, memoryTotalBytes: 8 * GiB, load: 0.5, diskPercent: 40 }, tubs: {} };
  const tub = (t: Partial<TubReading>): TubReading => ({ cpuPercent: 5, memoryBytes: 100e6, memoryPressure: null, rxBytes: 0, txBytes: 0, ...t });
  return {
    async open() {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-metrics-'));
      const m = new Metrics(path.join(dir, 'metrics.db'), { read: async () => next, now: () => now });
      return { m, done: async () => { m.stop(); await rm(dir, { recursive: true, force: true }); } };
    },
    set(r: Partial<Reading['machine']>, tubs: Record<string, Partial<TubReading>> = {}) {
      next = { machine: { ...next.machine, ...r }, tubs: Object.fromEntries(Object.entries(tubs).map(([k, v]) => [k, tub(v)])) };
    },
    tick(ms = 30_000) { now += ms; },
    get now() { return now; },
  };
}

test('samples the machine and each tub, and turns network counters into rates', async () => {
  const r = rig();
  const { m, done } = await r.open();
  try {
    r.set({ cpuPercent: 20 }, { web: { rxBytes: 1000, txBytes: 0 } });
    await m.sample();
    r.tick();
    r.set({ cpuPercent: 40 }, { web: { rxBytes: 31_000, txBytes: 3000 } });
    await m.sample();
    r.tick();
    // The container restarted: its counters start again from zero, and a rate is never negative.
    r.set({ cpuPercent: 60 }, { web: { rxBytes: 500, txBytes: 100 } });
    await m.sample();

    // tubd restarted: its first reading has no CPU, and leaves no point.
    r.tick();
    r.set({ cpuPercent: null });
    await m.sample();
    const machine = m.series(null, '5m');
    assert.deepEqual(machine.cpuPercent, [20, 40, 60]);
    assert.deepEqual(machine.memoryPercent, [25, 25, 25], 'the machine\'s memory share');
    assert.equal(machine.memoryTotalBytes, 8 * GiB);
    assert.deepEqual(machine.diskPercent, [40, 40, 40]);
    assert.equal(machine.step, 30_000);

    const web = m.series('web', '5m');
    assert.deepEqual(web.rxPerSecond, [0, 1000, 0], 'no rate for the first sample, 30000 bytes over 30 s, then a restart');
    assert.deepEqual(web.txPerSecond, [0, 100, 0]);
    assert.deepEqual(web.memoryPercent, [null, null, null], 'nothing limits it');
    assert.equal(m.series('other', '5m').at.length, 0);
  } finally {
    await done();
  }
});

test('longer ranges come back in wider buckets, and samples older than a week go', async () => {
  const r = rig();
  const { m, done } = await r.open();
  try {
    // Two hours at 30 s.
    for (let i = 0; i < 240; i++) {
      r.set({ cpuPercent: i < 120 ? 10 : 30 }, { web: {} });
      await m.sample();
      r.tick();
    }
    const h12 = m.series(null, '12h');
    assert.equal(h12.step, 5 * 60_000);
    assert.ok(h12.at.length >= 24 && h12.at.length <= 25, `${h12.at.length} five-minute points for two hours`);
    assert.ok(h12.at.every((t) => t % h12.step === 0), 'points sit on bucket edges');
    assert.equal(h12.cpuPercent[0], 10);
    assert.equal(h12.cpuPercent.at(-1), 30);
    assert.equal(m.series(null, '1h').at.length, 120, 'the last hour, every sample');
    assert.throws(() => m.series(null, '2y' as never), /range is one of/);

    // A week and a day later: the next sample prunes everything from before.
    r.tick(8 * 24 * 3600_000);
    await m.sample();
    assert.equal(m.series(null, '7d').at.length, 1);
    m.forget('web');
    assert.equal(m.series('web', '7d').at.length, 0);
  } finally {
    await done();
  }
});

test('memory pressure alerts only when it lasts the whole window', async () => {
  const r = rig();
  const { m, done } = await r.open();
  try {
    const at = (p: number | null) => r.set({}, { api: { memoryPressure: p } });
    // High for 3 minutes, then a dip, then high for 6.
    for (let i = 0; i < 6; i++) { at(95); await m.sample(); r.tick(); }
    at(70); await m.sample(); r.tick();
    assert.equal(m.pressed('api', 90, 5), undefined, 'a dip in the window');
    for (let i = 0; i < 12; i++) { at(93 + (i % 3)); await m.sample(); r.tick(); }
    const hit = m.pressed('api', 90, 5);
    assert.ok(hit, 'high for the last five minutes');
    assert.equal(hit.percent, 95);
    assert.equal(m.pressed('api', 96, 5), undefined);
    assert.equal(m.pressed('other', 90, 5), undefined);

    // Samples that only cover the end of the window are not enough (tubd was just started).
    const fresh = rig();
    const f = await fresh.open();
    try {
      for (let i = 0; i < 3; i++) { fresh.set({}, { api: { memoryPressure: 99 } }); await f.m.sample(); fresh.tick(); }
      assert.equal(f.m.pressed('api', 90, 5), undefined);
    } finally {
      await f.done();
    }
  } finally {
    await done();
  }
});

test('a tub\'s memory pressure: its cap, else its containers\' own limits, else none', () => {
  const machine = 8 * GiB;
  const c = (mem: number, memLimit = machine) => ({ mem, memLimit });
  assert.equal(memoryPressure([c(256e6), c(256e6)], 1e9, machine), 51.2, 'Capped: the whole tub against the cap');
  assert.equal(memoryPressure([c(256e6), c(450e6, 512e6)], undefined, machine), 87.9, 'the container with a limit of its own');
  assert.equal(memoryPressure([c(256e6), c(400e6, machine - 100e6)], undefined, machine), null, 'Docker reports about the machine\'s memory for a container without a limit');
  assert.equal(memoryPressure([], undefined, machine), null);
});

test('docker stats lines become numbers', () => {
  assert.deepEqual(parseDockerStat({ CPUPerc: '12.50%', MemUsage: '256MiB / 1GiB', NetIO: '1.5kB / 2MB' }), { cpu: 12.5, mem: 256 * 1024 ** 2, memLimit: GiB, rx: 1500, tx: 2e6 });
  assert.deepEqual(parseDockerStat({ CPUPerc: '--', MemUsage: '0B / 0B', NetIO: '' }), { cpu: 0, mem: 0, memLimit: 0, rx: 0, tx: 0 });
});
