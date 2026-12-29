// What a native client can see of a machine, defined once. tubd builds these
// views, Shebang Connect checks them in transit and Tubs Desktop draws them.
// The same file ships in all three (tubd/src is the original). Every value is
// picked by name, typed and bounded: no markup, headers, settings, secrets or
// error text from a machine can travel in a view. Logs are the one free text,
// and are only ever rendered as text.
const tub = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
const service = /^[a-zA-Z0-9][\w.-]{0,62}$/;
export const RANGES = ['1h', '24h', '7d'];
export const LOG_BYTES = 48 * 1024;
const POINTS = 90;
const HOURS = 168;
const HOUR = 3600000;

export function viewQuery(q) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return;
  const only = (...keys) => Object.keys(q).every(k => keys.includes(k));
  const range = q.range === undefined ? '1h' : q.range;
  if (q.view === 'machine' && only('view', 'range') && RANGES.includes(range)) return { view: 'machine', range };
  if (typeof q.name !== 'string' || !tub.test(q.name)) return;
  if (q.view === 'app' && only('view', 'name', 'range') && RANGES.includes(range)) return { view: 'app', name: q.name, range };
  if (q.view === 'logs' && only('view', 'name', 'service') &&
      (q.service === undefined || typeof q.service === 'string' && service.test(q.service)))
    return { view: 'logs', name: q.name, ...(q.service ? { service: q.service } : {}) };
}

const num = (v, max = Number.MAX_SAFE_INTEGER) => typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : undefined;
const text = (v, max) => typeof v === 'string' && v ? v.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, max) : undefined;
const list = (v, max) => Array.isArray(v) ? v.slice(0, max) : [];
// Drop what is missing, so two equal views are equal as JSON.
const pack = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
export function webAddress(v) {
  if (typeof v !== 'string' || v.length > 300 || !URL.canParse(v)) return;
  const u = new URL(v);
  if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password) return u.href;
}

function series(s) {
  if (!Array.isArray(s?.at)) return;
  const size = Math.min(s.at.length, 400);
  if (size < 2) return;
  const step = Math.max(1, Math.ceil(size / POINTS));
  const pick = values => {
    if (!Array.isArray(values)) return;
    const out = [];
    for (let i = 0; i < size; i += step) {
      const part = values.slice(i, Math.min(i + step, size)).map(v => num(v)).filter(v => v !== undefined);
      out.push(part.length ? Math.round(10 * part.reduce((a, b) => a + b, 0) / part.length) / 10 : 0);
    }
    return out;
  };
  return pack({ at: pick(s.at).map(Math.round), cpu: pick(s.cpu), memory: pick(s.memory) });
}

const states = ['running', 'stopped', 'partial', 'problem', 'busy'];
// How many of an app's services run, have a problem, or exist at all.
function counts(p) {
  if (!Array.isArray(p) || p.length !== 3) return;
  const [up, bad, total] = p.map(v => Math.round(num(v, 40) ?? 0));
  return total ? [Math.min(up, total), Math.min(bad, total - Math.min(up, total)), total] : undefined;
}
function app(a, full) {
  if (!a || typeof a.name !== 'string' || !tub.test(a.name) || !states.includes(a.state)) return;
  return pack({
    name: a.name, state: a.state, busy: text(a.busy, 60), url: webAddress(a.url),
    color: typeof a.color === 'string' && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color.toLowerCase() : undefined,
    // The name of a drawing the client already has, never an address.
    icon: typeof a.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(a.icon) ? a.icon : undefined,
    // The name of a logo the client already has, for an app it may know.
    logo: typeof a.logo === 'string' && /^[a-z0-9-]{1,60}$/.test(a.logo) ? a.logo : undefined,
    // Its only address is on its own network. Its owner keeps it out of the way.
    lan: a.lan === true || undefined, aside: a.aside === true || undefined,
    parts: counts(a.parts),
    cpu: num(a.cpu), memory: num(a.memory), disk: num(a.disk),
    ...(full ? {
      addresses: list(a.addresses, 12).map(webAddress).filter(Boolean),
      services: list(a.services, 40).flatMap(s => typeof s?.name === 'string' && service.test(s.name)
        ? [pack({ name: s.name, state: states.includes(s.state) ? s.state : 'stopped' })] : []),
      created: num(a.created), source: text(a.source, 120),
    } : {}),
  });
}
const events = v => list(v, 12).flatMap(e => {
  const summary = text(e?.summary, 160), at = num(e?.at);
  return summary && at ? [pack({ at, summary, by: text(e.by, 40), app: typeof e.app === 'string' && tub.test(e.app) ? e.app : undefined, ok: e.ok !== false })] : [];
});

// Changes per clock hour, oldest first, ending with the hour that began at
// `at`. Fewer than seven days means the rest is not known.
function hourly(h) {
  const at = num(h?.at);
  if (!at || !Array.isArray(h.counts) || !h.counts.length) return;
  return { at, counts: h.counts.slice(-HOURS).map(v => Math.round(num(v, 9999) ?? 0)) };
}

export function cleanView(query, v) {
  if (!v || typeof v !== 'object' || v.view !== query.view) throw new Error('Unexpected view.');
  if (query.view === 'logs') {
    if (typeof v.text !== 'string') throw new Error('Unexpected view.');
    // Colour codes and other terminal controls mean nothing outside one.
    const lines = v.text.slice(-LOG_BYTES).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    return { view: 'logs', name: query.name, ...(query.service ? { service: query.service } : {}), text: lines };
  }
  if (query.view === 'app') {
    const a = app(v.app, true);
    if (!a || a.name !== query.name) throw new Error('Unexpected view.');
    return pack({ view: 'app', range: query.range, app: a, series: series(v.series), activity: events(v.activity) });
  }
  const m = v.machine ?? {};
  const pair = p => num(p?.total) ? { used: Math.min(num(p.used) ?? 0, num(p.total)), total: num(p.total) } : undefined;
  return pack({
    view: 'machine', range: query.range,
    machine: pack({ cpus: num(m.cpus, 4096), cpu: num(m.cpu, 100), load: num(m.load, 100000), memory: pair(m.memory), disk: pair(m.disk), uptime: num(m.uptime) }),
    apps: list(v.apps, 300).map(a => app(a)).filter(Boolean),
    series: series(v.series), activity: events(v.activity), hours: hourly(v.hours),
  });
}

function serviceState(s) {
  if (s.state === 'running') return s.health === 'unhealthy' ? 'problem' : 'running';
  if (s.state === 'restarting' || s.state === 'dead') return 'problem';
  // A finished one-shot job is not a fault.
  return s.state === 'exited' && s.exitCode ? 'problem' : 'stopped';
}
function appOf(t, usage) {
  const services = list(t.services, 40).map(s => ({ name: s.service, state: serviceState(s) }));
  const up = services.filter(s => s.state === 'running').length;
  // Being told to stop ends a process with one of these. Any other error means
  // it fell over by itself, also when nothing of the app is left running.
  const told = [0, 130, 137, 143];
  const fell = list(t.services, 40).some(s => s.state === 'dead' || s.state === 'exited' && s.exitCode && !told.includes(s.exitCode));
  const live = list(t.services, 40).some(s => ['running', 'restarting'].includes(s.state));
  const state = t.activity ? 'busy' : !live ? fell ? 'problem' : 'stopped' : services.some(s => s.state === 'problem') ? 'problem' : up ? 'running' : 'partial';
  const addresses = [...new Set([t.publicUrl, t.leaderUrl, ...list(t.publics, 12).flatMap(p => list(p?.addresses, 12)),
    ...list(t.external, 6).map(e => e?.url), t.url].filter(Boolean).map(a => typeof a === 'string' && !a.includes('://') ? 'https://' + a : a))];
  return { name: t.name, state, busy: t.activity, url: addresses[0], addresses, color: t.color, icon: t.icon, logo: t.app, services,
    lan: addresses.length > 0 && addresses[0] === t.url, aside: list(t.tags, 40).some(tag => ['hidden', 'core'].includes(tag)),
    parts: [up, live || fell ? services.filter(s => s.state === 'problem').length : 0, services.length],
    cpu: usage?.cpuPercent, memory: usage?.memoryBytes, disk: usage?.diskBytes ?? undefined,
    created: Date.parse(t.createdAt) || undefined, source: t.source?.repo ?? t.source?.htmlUrl };
}

function perHour(rows, now) {
  if (!Array.isArray(rows)) return;
  const at = Math.floor(now / HOUR) * HOUR;
  const times = rows.map(r => Date.parse(r?.at)).filter(Number.isFinite);
  // The log is cut at 500 entries. Hours before the oldest one are unknown.
  const known = rows.length >= 500 && times.length ? Math.max(1, Math.min(HOURS, Math.floor((at - Math.min(...times)) / HOUR) + 1)) : HOURS;
  const counts = Array(known).fill(0);
  for (const time of times) {
    const i = Math.min(known - 1, known - 1 - Math.floor((at + HOUR - 1 - time) / HOUR));
    if (i >= 0) counts[i]++;
  }
  return { at, counts };
}

// `read` answers one of tubd's read-only API paths (without /v1/). Only the app itself
// is essential. A machine too old or too busy for the rest still shows.
export async function buildView(query, read) {
  const maybe = path => read(path).catch(() => undefined);
  if (query.view === 'logs')
    return cleanView(query, { view: 'logs', text: await read('tubs/' + query.name + '/logs?tail=300' + (query.service ? '&service=' + encodeURIComponent(query.service) : '')) });
  const receipts = rows => list(rows, 500).slice(0, 12).map(r => ({ at: Date.parse(r?.at), summary: r?.summary, by: r?.agent ?? r?.actor, app: r?.tub, ok: r?.ok }));
  if (query.view === 'app') {
    const [t, stats, m, log] = await Promise.all([read('tubs/' + query.name), maybe('tubs/' + query.name + '/stats'),
      maybe('tubs/' + query.name + '/metrics?range=' + query.range), maybe('activity?tub=' + query.name)]);
    return cleanView(query, { view: 'app', app: appOf(t, stats?.tubs?.[0]),
      series: m && { at: m.at, cpu: m.cpuPercent, memory: m.memoryBytes }, activity: receipts(log) });
  }
  const [tubs, stats, m, log] = await Promise.all([read('tubs'), maybe('stats'), maybe('metrics?range=' + query.range), maybe('activity')]);
  if (!Array.isArray(tubs)) throw new Error('Unexpected list.');
  const h = stats?.machine ?? {};
  return cleanView(query, { view: 'machine',
    machine: { cpus: h.cpus, cpu: h.cpuPercent, load: Array.isArray(h.load) ? h.load[1] : undefined, uptime: h.uptimeSeconds,
      memory: h.memory && { used: h.memory.totalBytes - h.memory.availableBytes, total: h.memory.totalBytes },
      disk: h.disk && { used: h.disk.totalBytes - h.disk.freeBytes, total: h.disk.totalBytes } },
    apps: tubs.map(t => appOf(t, stats?.tubs?.find(s => s.name === t.name))),
    series: m && { at: m.at, cpu: m.cpuPercent, memory: m.memoryPercent }, activity: receipts(log), hours: perHour(log, Date.now()) });
}
