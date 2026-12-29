import { pressure } from '../pressure.js';
import { deviceColors, validLook } from './devices.js';

// Turns what each machine reported into one picture. Nothing here reads or
// draws anything, so every rule can be checked on its own.
const HOUR = 3600000;
const lost = new Set(['offline', 'signin', 'expired', 'private', 'gone', 'failed']);
// Whether what this machine told may still be shown. Being offline is no
// reason to forget it. Remote control turned off, or no sign-in, is.
export const readable = m => !!m && !['off', 'signin'].includes(m.access);
// Whether its own dashboard can open here, also to sign in. When it can't,
// Desktop's own page says why and shows what still arrives.
export function opens(m, computer) {
  if (!m?.origin || m.owned && computer?.stage !== 'running') return false;
  return m.status === 'Sign in' ? m.access === 'signin' && !m.owned : m.access === 'full' && m.status !== 'Offline' && m.direct !== false;
}
// Some of it is up, going by its services where the machine tells.
export const isUp = app => app.parts ? app.parts[0] > 0 : app.state !== 'stopped';

// Every machine has a face. One without its own gets a color that no other
// machine uses while there are enough to go around, in a steady order.
export function looks(machines) {
  const colors = Object.keys(deviceColors);
  const used = new Set(machines.map(m => validLook(m.profile) && m.profile.color));
  const free = colors.filter(c => !used.has(c));
  const found = new Map();
  for (const m of [...machines].sort((a, b) => a.id < b.id ? -1 : 1))
    found.set(m.id, validLook(m.profile) ? m.profile : { icon: m.here ? 'laptop' : 'server', color: free.shift() ?? colors[found.size % colors.length] });
  return new Map(machines.map(m => [m.id, found.get(m.id)]));
}

const measured = h => ({
  cpus: h.cpus ?? 1,
  // A machine too old to report its load still says how busy its cores are.
  load: [0, h.load ?? (h.cpu === undefined ? NaN : h.cpu / 100 * (h.cpus ?? 1))],
  memory: h.memory ? { totalBytes: h.memory.total, availableBytes: h.memory.total - h.memory.used } : null,
  disk: h.disk ? { totalBytes: h.disk.total, freeBytes: h.disk.total - h.disk.used } : null,
});
export const stress = h => h ? pressure(measured(h)) : { gauges: [], peak: null };
const rank = { ok: 0, warn: 1, bad: 2 };
const worse = (a, b) => !b || rank[a.tone] > rank[b.tone] || a.tone === b.tone && a.value > b.value;

const sum = (rows, pick) => {
  const known = rows.map(r => r.h && pick(r.h)).filter(Boolean);
  return known.length ? { used: known.reduce((n, v) => n + v.used, 0), total: known.reduce((n, v) => n + v.total, 0) } : undefined;
};

// `rows` is one { m, view, status } for each machine in view.
export function together(rows) {
  // One that may no longer be read adds nothing, whatever it told before.
  const machines = rows.map(({ m: row, view: read, status }) => {
    const off = !readable(row), view = off ? undefined : read;
    const m = off ? { ...row, tubs: undefined, glance: undefined } : row;
    const current = !off && !lost.has(status);
    const h = current ? view?.machine ?? m.glance : undefined;
    return { m, view, status, current, h, ...stress(h) };
  });
  let worst;
  for (const row of machines) if (row.peak && worse(row.peak, worst?.peak)) worst = row;
  const cpu = sum(machines, h => h.load !== undefined && h.cpus ? { used: h.load, total: h.cpus } :
    h.cpu !== undefined ? { used: h.cpu / 100 * (h.cpus ?? 1), total: h.cpus ?? 1 } : undefined);
  const memory = sum(machines, h => h.memory), disk = sum(machines, h => h.disk);
  const apps = machines.flatMap(({ m, view, current }) =>
    (view?.apps ?? m.tubs?.map(t => ({ name: t.name, state: t.state === 'running' ? 'running' : 'stopped' })) ?? []).map(app => ({ ...app, m, current })));
  const order = { problem: 0, partial: 1, busy: 1, running: 2, stopped: 3 };
  apps.sort((a, b) => order[a.state] - order[b.state] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // Count services where a machine says how many there are, and apps otherwise.
  const parts = { up: 0, bad: 0, total: 0 };
  for (const a of apps) if (a.current) {
    const [up, bad, total] = a.parts ?? [a.state === 'running' ? 1 : 0, a.state === 'problem' ? 1 : 0, 1];
    parts.up += up; parts.bad += bad; parts.total += total;
  }
  // What the pages list. A tub its owner put away comes back when it needs
  // attention, as on its own dashboard.
  const tubs = apps.filter(a => !a.aside || ['problem', 'partial'].includes(a.state));
  const events = machines.flatMap(({ m, view }) => (view?.activity ?? []).map(e => ({ ...e, m }))).sort((a, b) => b.at - a.at);
  return { machines, peak: worst?.peak, busiest: worst?.m, cpu, memory, disk, apps, tubs, parts, events,
    listed: machines.some(r => r.view?.apps || r.m.tubs), running: tubs.filter(a => a.current && isUp(a)).length,
    reporting: machines.filter(r => r.current && (r.view || r.m.tubs)).length };
}

// Seven local calendar days with a square per hour, as on the machine's own
// dashboard. An hour nobody could report on is unknown rather than quiet.
export function calendar(views, now = Date.now()) {
  const today = new Date(now);
  const counts = new Map();
  for (const view of views) {
    const h = view?.hours;
    h?.counts.forEach((n, i) => {
      const at = h.at - (h.counts.length - 1 - i) * HOUR;
      counts.set(at, (counts.get(at) ?? 0) + n);
    });
  }
  if (!counts.size) return;
  return Array.from({ length: 168 }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + Math.floor(i / 24), i % 24).getTime();
    const n = counts.get(Math.floor(date / HOUR) * HOUR);
    return { at: date, n, level: date > now ? 'future' : n === undefined ? 'unknown' : n === 0 ? 0 : n < 2 ? 1 : n < 4 ? 2 : n < 8 ? 3 : 4 };
  });
}

// One switch for a setting on many machines: on, off, or in between.
export function shared(machines) {
  const settings = new Map();
  for (const machine of machines) for (const item of machine.items ?? []) {
    const entry = settings.get(item.key) ?? { key: item.key, text: item.text, on: [], off: [] };
    entry[item.on ? 'on' : 'off'].push(machine.id);
    settings.set(item.key, entry);
  }
  return [...settings.values()].map(s => ({ ...s, state: !s.off.length ? true : !s.on.length ? false : 'mixed' }));
}
