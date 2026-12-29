import { morph } from './morph.js';
import { appMarks, machineMark, statusOf, whereOf } from './marks.js';
import { looks as facesOf, readable, together } from './readings.js';
import { overviewScreen } from './overview.js';

// The native screens: an overview and the tubs of the whole fleet or of one
// machine, and a page per tub. The main process picks the route and sends
// typed values. Everything shown here is drawn and labelled by Desktop.
const RANGES = { '1h': 'Hour', '24h': 'Day', '7d': 'Week' };
const spans = { '1h': 'the last hour', '24h': 'the last day', '7d': 'the last week' };
const words = { running: 'Running', stopped: 'Stopped', partial: 'Partly running', problem: 'Needs attention', busy: 'Working' };
const doing = { start: 'Starting…', stop: 'Stopping…', restart: 'Restarting…' };

export function bytes(n) {
  if (!Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  for (; n >= 1000 && i < units.length - 1; i++) n /= 1024;
  return (n >= 100 || i < 2 ? Math.round(n) : Math.round(n * 10) / 10) + ' ' + units[i];
}
export function ago(at, now = Date.now()) {
  const minutes = Math.round((now - at) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.round(minutes / 60) + ' h ago';
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
}
export function uptime(seconds) {
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds / 3600);
  return days ? days + (days === 1 ? ' day' : ' days') : hours ? hours + ' h' : Math.max(1, Math.floor(seconds / 60)) + ' min';
}
// A round top for an axis, so the line has room and the label stays readable.
export function ceiling(max, floor) {
  const top = Math.max(max, floor);
  const base = 10 ** Math.floor(Math.log10(top));
  return [1, 2, 2.5, 5, 10].map(m => m * base).find(v => v >= top);
}
const percent = n => (n < 10 ? Math.round(n * 10) / 10 : Math.round(n)) + '%';

export function liveScreens({ api, esc, icon, button, primary, getState, controlNote, connectionNote, drawings, logos, sea }) {
  // `scope` is what the switcher at the top left says: every machine or one.
  let page, scope = 'fleet', name, range = '1h', service, problem, follow = true, filter = '', sheet;
  let logs = {}, absent = false;
  const views = new Map(), charts = new Map(), working = new Map(), routes = new Map(), lastSeen = new Map();
  const $ = s => document.querySelector(s);
  const { appMark, glyph } = appMarks(drawings, logos);
  // Machines whose put-away tubs are on show.
  const unfolded = new Set();
  const overview = overviewScreen({ esc, icon, button, bytes, ago, uptime, appMark, sea });
  const machineOf = id => getState().machines.find(m => m.id === id);
  const machine = () => machineOf(scope);
  const cacheKey = (id, app = '', span = range) => [id, app, span].join('/');
  const shown = (id = scope, app = name) => views.get(cacheKey(id, app));
  const latest = (id = scope, app = name) => shown(id, app) ?? Object.keys(RANGES).map(r => views.get(cacheKey(id, app, r))).find(Boolean);
  const route = (id = scope) => routes.get(id) ?? {};
  const faces = () => facesOf(getState().machines);
  const rows = () => (scope === 'fleet' ? getState().machines : [machine()].filter(Boolean))
    .map(m => ({ m, view: latest(m.id, ''), status: route(m.id).status }));

  function watch() {
    if (scope === 'fleet') {
      void api.watch({ slot: 'main' });
      return void api.watch({ slot: 'fleet', range });
    }
    void api.watch({ slot: 'fleet' });
    if (route().status && !['live', 'limited'].includes(route().status)) routes.delete(scope);
    void api.watch({ slot: 'main', id: scope, query: name ? { view: 'app', name, range } : { view: 'machine', range } });
  }
  function watchLogs() {
    logs = {};
    follow = true;
    void api.watch({ slot: 'logs', id: scope, query: { view: 'logs', name, ...(service ? { service } : {}) } });
  }
  function open(next, id, app) {
    if (next !== page || id !== scope || app !== name) {
      filter = '';
      service = problem = undefined;
      closeSheet();
    }
    [page, scope, name] = [next, id, app];
    watch();
    if (name) watchLogs();
    else void api.watch({ slot: 'logs' });
    void api.remember({ id: scope, page, ...(name ? { name } : {}) });
  }
  function close() {
    page = name = undefined;
    closeSheet();
    void api.watch({ slot: 'fleet' });
    void api.watch({ slot: 'main' });
  }

  api.onView(message => {
    const allowed = readable(machineOf(message.id));
    if (message.slot === 'logs') {
      if (!allowed || !page || message.id !== scope || message.query.name !== name || (message.query.service ?? '') !== (service ?? '')) return;
      logs = { status: message.status, text: message.view?.text ?? logs.text };
      return patch();
    }
    if (!page || message.id !== scope && scope !== 'fleet' || (message.query.name ?? '') !== (name ?? '')) return;
    if (message.view && allowed) {
      views.set(cacheKey(message.id, name, message.query.range), message.view);
      lastSeen.set(message.id, Date.now());
      if (views.size > 120) views.delete(views.keys().next().value);
      for (const [key, op] of working) if (op.settled && key.startsWith(message.id + '/')) working.delete(key);
    }
    routes.set(message.id, { status: message.status, route: message.route ?? route(message.id).route });
    patch();
  });

  async function operate(op, id) {
    if (working.has(id)) return;
    const slash = id.lastIndexOf('/');
    problem = undefined;
    const entry = { op };
    working.set(id, entry);
    patch();
    const reply = await api.manage({ op, id: id.slice(0, slash), name: id.slice(slash + 1) }).catch(() => ({ error: 'Couldn’t reach Desktop. Try again.' }));
    entry.settled = true;
    if (reply?.error || !reply?.result) {
      working.delete(id);
      if (reply?.error) problem = reply.error;
    } else setTimeout(() => { if (working.get(id) === entry) { working.delete(id); patch(); } }, 6000);
    patch();
  }

  // A few words and a color for how a machine is doing. The switcher, the
  // overview and the list of machines all use these.
  function describe({ m, status, peak }) {
    const { computer } = getState();
    if (m.owned && ['stopped', 'error'].includes(computer?.stage)) return { text: 'Stopped', tone: 'off' };
    if (m.owned && ['checking', 'starting'].includes(computer?.stage)) return { text: 'Starting…', tone: 'off' };
    if (m.access === 'off') return { text: 'Remote control off', tone: 'off' };
    const lost = { offline: 'Offline', signin: 'Needs sign-in', expired: 'Signed out', private: 'Remote control off', failed: 'Slow to answer' }[status];
    if (lost) return { text: lost, tone: status === 'offline' ? 'off' : 'warn' };
    if (peak) return { text: peak.word, tone: peak.tone };
    if (status) return { text: 'Online', tone: 'ok' };
    return { Online: { text: 'Online', tone: 'ok' }, Offline: { text: 'Offline', tone: 'off' }, 'Sign in': { text: m.remoteStatus === 'online' ? 'Online' : 'Needs sign-in', tone: m.remoteStatus === 'online' ? 'ok' : 'warn' },
      Disabled: { text: 'Remote control off', tone: 'off' } }[m.status] ?? { text: 'Connecting…', tone: 'off' };
  }
  // Every machine with its last known reading, for the switcher.
  function machines() {
    const face = faces();
    return together(getState().machines.map(m => ({ m, view: latest(m.id, ''), status: page && (scope === 'fleet' || scope === m.id) ? route(m.id).status : undefined })))
      .machines.map(r => ({ ...r, look: face.get(r.m.id), ...describe(r) }));
  }

  const segment = () => `<div class="range" role="group" aria-label="Time range">${Object.entries(RANGES).map(([key, label]) =>
    `<button type="button" data-key="live-range" data-id="${key}" aria-pressed="${range === key}">${label}</button>`).join('')}</div>`;
  function appState(app, id = scope) {
    if (app.current === false) return '<span class="app-state" data-state="stopped">Last known · ' + esc(words[app.state]) + '</span>';
    const op = working.get(id + '/' + app.name);
    const state = op ? 'busy' : app.state, { label } = statusOf({ ...app, doing: op && doing[op.op] });
    return `<span class="app-state" data-state="${state}"><i aria-hidden="true"></i>${esc(label)}</span>`;
  }

  // One line for one machine or tub, or a line per machine in its own color.
  function chart(key, title, value, detail, lines, { floor, format }) {
    const id = 'chart-' + key;
    lines = lines.filter(l => l.at?.length > 1 && l.points?.length === l.at.length);
    const top = value !== undefined ? `<b>${format(value)}</b>${detail ? `<small>${detail}</small>` : ''}` : '';
    if (!lines.length) {
      charts.delete(id);
      return `<section class="panel chart" data-part="${id}" aria-label="${title}"><div class="chart-top"><h2>${title}</h2>${top}</div>
        <div class="plot empty">${rows().some(r => shown(r.m.id)) ? '<small>No history yet</small>' : '<span class="skeleton"></span>'}</div></section>`;
    }
    const highest = Math.max(...lines.flatMap(l => l.points)), max = Math.max(highest, floor), unit = format === bytes ? 1024 ** Math.floor(Math.log2(max) / 10) : 1;
    const ceil = ceiling(max / unit, 1) * unit;
    const from = Math.min(...lines.map(l => l.at[0])), to = Math.max(...lines.map(l => l.at.at(-1)));
    charts.set(id, { lines, top: ceil, format, from, to });
    const x = t => Math.round((t - from) / (to - from || 1) * 6000) / 10, y = v => Math.round((1 - v / ceil) * 1000) / 10;
    const draw = l => l.points.map((v, i) => (i ? 'L' : 'M') + x(l.at[i]) + ' ' + y(v)).join('');
    const time = t => new Date(t).toLocaleString([], range === '7d' ? { weekday: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit' });
    const single = lines.length === 1 && !lines[0].color;
    return `<section class="panel chart" data-part="${id}">
      <div class="chart-top"><h2>${title}</h2>${top || (single ? `<b>${format(lines[0].points.at(-1))}</b>` : '')}</div>
      <div class="plot" id="${id}" role="img" aria-label="${title} over ${spans[range]}. ${lines.map(l => (l.name ? esc(l.name) + ' now ' : 'Now ') + format(l.points.at(-1))).join(', ')}. Highest ${format(highest)}.">
        <small class="top">${format(ceil)}</small>
        <svg viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true"><path class="grid" d="M0 0H600M0 50H600M0 100H600"/>
          ${single ? `<path class="area" d="${draw(lines[0])}L${x(lines[0].at.at(-1))} 100L${x(lines[0].at[0])} 100Z"/>` : ''}${lines.map(l => `<path class="line" d="${draw(l)}"${l.color ? ` stroke="${esc(l.color)}"` : ''}/>`).join('')}</svg>
        <span class="cursor" data-keep hidden></span><span class="tip" data-keep hidden></span>
      </div>
      <div class="ends"><small>${time(from)}</small><small>Now</small></div></section>`;
  }

  const activity = (events, count, face) => events?.length ? `<ol>${events.slice(0, count).map(e =>
    `<li>${face ? machineMark(face.get(e.m.id)) : icon(e.ok === false ? 'circle-alert' : 'check')}<span>${esc(e.summary)}${name === undefined && e.app && !e.summary.includes(e.app) ? ' · ' + esc(e.app) : ''}
      <small>${[face && esc(e.m.name), e.by && esc(e.by), ago(e.at), e.ok === false && 'Failed'].filter(Boolean).join(' · ')}</small></span></li>`).join('')}</ol>` : '<small>Nothing has changed yet.</small>';

  // One line about the connection, only when it needs saying.
  function connection(m) {
    const { status } = route(m.id);
    const state = getState();
    const row = (image, title, text, actions = '') => `<section class="panel live-note" data-part="note" role="status">${icon(image)}
      <div><b>${title}</b><small>${text}</small></div>${actions}</section>`;
    const seen = lastSeen.get(m.id);
    const last = latest(m.id) && seen ? 'Showing what it reported ' + ago(seen).toLowerCase() + '. ' : '';
    if (m.access === 'off' || status === 'private') return row('lock-keyhole', 'Remote control is off on ' + esc(m.name),
      'To turn it back on, open Fleet → Connect on ' + esc(m.name) + ' itself.');
    if (status === 'offline') return m.owned && ['stopped', 'error'].includes(state.computer?.stage)
      ? row('power', 'Tubs is stopped on this computer', 'Your apps may still be running.', primary(state.computer.stage === 'error' ? 'checkHere' : 'startHere', 'Start Tubs', 'play'))
      : row('cloud-off', 'Can’t reach ' + esc(m.name), last + 'Tubs keeps trying in the background.');
    if (status === 'signin' || status !== 'expired' && m.access === 'signin') return row('key-round', 'Sign in to ' + esc(m.name), last + 'You only need to do this once.',
      primary(m.owned ? 'resumeHere' : 'dashboard', 'Sign in', 'arrow-right', m.id));
    if (status === 'expired') return row('key-round', 'Sign in to Shebang again', last + 'Your session expired.', primary('signIn', 'Sign in', 'arrow-up-right'));
    if (status === 'failed') return row('refresh-cw', 'Taking longer than usual', last + 'Trying again.');
    if (status === 'limited' || m.access === 'basic') return row('refresh-cw', 'Update Tubs on ' + esc(m.name),
      'The newer version adds its files, terminals and settings here' + (status === 'limited' ? ', with charts and logs.' : '.'));
    return '';
  }
  const failure = () => problem ? `<section class="live-error" data-part="problem" role="alert">${icon('circle-alert')}<span>${esc(problem)}</span>
    <button type="button" data-key="live-dismiss" aria-label="Dismiss message">${icon('x')}</button></section>` : '';
  const notes = () => failure() + controlNote() + (scope === 'fleet' ? connectionNote() : connection(machine()));
  const via = () => scope !== 'fleet' && route().status === 'live' ? route().route : '';
  // Placeholders promise that something is on its way.
  const waiting = () => rows().some(r => !r.view && ![...'offline signin expired private failed gone'.split(' ')].includes(r.status));

  function overviewPage() {
    if (scope !== 'fleet' && !machine()) return missing('This machine is no longer in your fleet.');
    return overview.draw({ all: together(rows()), looks: faces(), scope, describe, notes: notes(), waiting: waiting() })
      .replace('class="live overview"', 'class="live overview" data-route="' + via() + '"');
  }

  function tubsPage() {
    if (scope !== 'fleet' && !machine()) return missing('This machine is no longer in your fleet.');
    const all = together(rows()), face = faces(), many = scope === 'fleet';
    // By name, so that a tub stays under the pointer when it stops.
    const byName = (a, b) => a.name.localeCompare(b.name);
    const terms = filter.trim().toLowerCase();
    const tile = r => a => {
      const id = a.m.id + '/' + a.name, op = working.get(id), known = a.current ? { ...a, doing: op && doing[op.op] } : { ...a, state: 'stopped' };
      const status = statusOf(known), busy = status.tone === 'busy', off = a.state === 'stopped', where = whereOf(a);
      const says = !a.current ? '<span class="tile-state">Last known · ' + esc(words[a.state]) + '</span>'
        : status.tone === 'ok' ? `<span class="tile-where"${where.title ? ` title="${esc(where.title)}"` : ''}>${glyph(where.icon)}<b>${esc(where.text)}</b></span>`
        : `<span class="tile-state">${busy ? `<span class="pending" role="status">${glyph('loader-circle', 'icon-loader')}<span class="shimmer">${esc(status.label)}</span></span>` : esc(status.label)}</span>`;
      const act = (key, id, label, image) => `<button type="button" class="btn btn-icon btn-quiet" data-key="${key}" data-id="${esc(id)}" title="${label}" aria-label="${label} ${esc(a.name)}">${glyph(image)}</button>`;
      const able = a.current && !busy && ['live', 'limited'].includes(r.status);
      return `<article class="tile" data-part="${esc(id)}" data-tone="${status.tone}">${appMark(known)}
        <div class="tile-main"><button type="button" class="tile-name" data-key="open" data-id="${esc(id)}" aria-label="${esc(a.name)}, ${a.current ? esc(status.label) : 'last known ' + esc(words[a.state])}${many ? ', on ' + esc(a.m.name) : ''}">${esc(a.name)}</button>${says}</div>
        <div class="tile-actions">${able && a.url && !off ? act('live-link', a.m.id + ' ' + a.url, 'Open', 'external-link') : ''}${able ? off ? act('live-start', id, 'Start', 'play') : act('live-stop', id, 'Stop', 'stop') : ''}</div></article>`;
    };
    const tiles = (r, tubs) => `<div class="tiles fleet">${tubs.map(tile(r)).join('')}</div>`;
    const groups = all.machines.map(r => {
      const mine = a => a.m.id === r.m.id && a.name.includes(terms), now = describe(r), known = r.view?.apps || r.m.tubs;
      const found = all.tubs.filter(mine).sort(byName), aside = all.apps.filter(a => mine(a) && !all.tubs.includes(a)).sort(byName);
      if (many && terms && !found.length && !aside.length) return '';
      const grid = !known ? (['off', 'warn'].includes(now.tone) && now.text !== 'Connecting…' ? '' : `<div class="tiles fleet" aria-hidden="true">${'<div class="tile tile-skel skeleton"></div>'.repeat(3)}</div>`)
        : !all.apps.some(a => a.m.id === r.m.id) ? many ? '<small>No tubs here yet.</small>' : `<div class="panel live-empty">${icon('boxes')}<b>No tubs yet</b></div>`
        : found.length ? tiles(r, found) : aside.length ? '' : '<small role="status">No tub with that name.</small>';
      // A search looks among the ones put away too.
      const away = aside.length ? `<details class="hidden-tubs" data-machine="${esc(r.m.id)}" data-part="aside"${terms || unfolded.has(r.m.id) ? ' open' : ''}>
        <summary>${glyph('eye-off')}<span>Hidden</span><span class="fold-count">${aside.length}</span>${glyph('chevron-right', 'icon-chevron')}</summary>${tiles(r, aside)}</details>` : '';
      return `<section class="group" data-part="group-${esc(r.m.id)}" aria-label="${esc(r.m.name)}">${many ? `<button type="button" class="group-head" data-key="scope" data-id="${esc(r.m.id)}" title="View ${esc(r.m.name)}">
        ${machineMark(face.get(r.m.id))}<b>${esc(r.m.name)}</b>${r.current && known ? '' : `<small>${esc(now.text)}</small>`}${icon('chevron-right')}</button>` : ''}${grid}${away}</section>`;
    }).join('');
    // How they are doing together, the most urgent first.
    const tones = all.tubs.map(a => !a.current ? 'away' : working.has(a.m.id + '/' + a.name) ? 'busy' : statusOf(a).tone), count = tone => tones.filter(t => t === tone).length;
    const tally = [['warn', 'triangle-alert', count('warn') === 1 ? 'needs attention' : 'need attention'], ['busy', 'loader-circle', 'under way'], ['ok', 'check', 'running'],
      ['off', 'stop', 'stopped'], ['away', 'cloud-off', 'out of reach']].filter(([tone]) => count(tone))
      .map(([tone, image, word]) => `<span data-part="${tone}" data-tone="${tone === 'away' ? 'off' : tone}">${glyph(image, tone === 'busy' ? 'icon-loader' : '')}${count(tone)} ${word}</span>`).join('');
    return `<div class="live tubs-page" data-part="tubs-${esc(scope)}" data-route="${via()}">
      <header class="page-head fleet-head"><div><h1 class="fleet-logo" aria-label="Tubs">tub<span class="brand-s">s</span></h1><div class="tally">${all.listed ? tally : ''}</div></div>
        ${all.apps.length > 6 ? '<div class="row"><input type="search" id="find-app" placeholder="Find a tub" aria-label="Find a tub" autocomplete="off"></div>' : ''}</header>
      ${notes()}<div class="groups">${groups || '<small role="status">No tub with that name.</small>'}</div></div>`;
  }

  function appPage() {
    const m = machine();
    if (!m) return missing('This machine is no longer in your fleet.');
    const main = route();
    if (!readable(m) || main.status === 'private') return `<div class="live app-page" data-part="locked">
      <div>${button('go-back', 'Back', 'arrow-left', 'quiet')}</div>${notes()}</div>`;
    if (main.status === 'gone') return missing(esc(name) + ' is no longer on ' + esc(m.name) + '.', m.id);
    const known = latest(m.id, '')?.apps?.find(a => a.name === name) ??
      (readable(m) ? m.tubs : undefined)?.filter(t => t.name === name).map(t => ({ name: t.name, state: t.state === 'running' ? 'running' : 'stopped' }))[0];
    const view = latest(), a = view?.app ?? known ?? { name, state: 'stopped', unknown: true };
    const id = m.id + '/' + a.name, op = working.get(id), limited = main.status === 'limited';
    const off = op || a.state === 'busy' || !['live', 'limited'].includes(main.status) ? ' disabled' : '';
    const control = (key, label, image, style = '') => `<button type="button" class="round ${style}" data-key="live-${key}" data-id="${esc(id)}" title="${label}" aria-label="${label} ${esc(a.name)}"${off}>${icon(image)}<span>${label}</span></button>`;
    const stopped = a.state === 'stopped';
    const host = a.url && new URL(a.url).host;
    const link = u => esc(m.id + ' ' + u);
    const others = (a.addresses ?? []).filter(u => u !== a.url);
    const actions = a.unknown ? '' : stopped ? control('start', 'Start', 'play', 'main') :
      (host ? `<button type="button" class="round main" data-key="live-link" data-id="${link(a.url)}" title="Open ${esc(host)}" aria-label="Open ${esc(host)}">${icon('external-link')}<span>Open</span></button>` : '') +
      (limited ? '' : control('restart', 'Restart', 'refresh-cw')) + control('stop', 'Stop', 'square');
    const series = shown()?.series, one = points => [{ at: series?.at, points }];
    return `<div class="live app-page" data-route="${via()}" data-part="app-${esc(id)}">
      <header class="panel app-hero" data-part="hero">
        <button type="button" class="round" data-key="go-back" aria-label="Back" title="Back">${icon('arrow-left')}</button>
        ${appMark({ ...a, doing: op && doing[op.op] }, { size: 'big' })}
        <div class="live-title"><h1>${esc(a.name)}</h1><small>${a.unknown ? '<span class="app-state" data-state="busy"><i aria-hidden="true"></i>Connecting…</span>' : appState(a)}
          <button type="button" class="on-machine" data-key="scope" data-id="${esc(m.id)}" title="View ${esc(m.name)}">${machineMark(faces().get(m.id))}${esc(m.name)}</button>
          ${host ? `<button type="button" class="host-link" data-key="live-link" data-id="${link(a.url)}">${esc(host)}</button>` : ''}</small></div>
        <div class="round-controls">${actions}</div>
      </header>
      ${notes()}
      ${limited ? '' : `<div class="app-body" data-part="body"><section class="panel logs" data-part="logs" aria-label="Logs">
        <div class="section-head"><span class="disc">${icon('list')}</span><h2>Logs</h2>${a.services?.length > 1 ? `<label class="log-source"><span>Service</span><select id="log-service">
          <option value="">All services</option>${a.services.map(s => `<option value="${esc(s.name)}"${s.name === service ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
          ${follow ? '' : button('live-follow', 'Jump to latest', 'arrow-down', 'small')}</div>
        <div class="log-box"><pre id="log" data-keep tabindex="0" aria-label="Log output"></pre>
        <small id="log-empty"${logs.text ? ' hidden' : ''}>${logs.text === '' ? 'Nothing logged yet.' : logs.status === 'failed' ? 'Logs aren’t available right now. Trying again.' : 'Loading logs…'}</small></div></section>
      <div class="app-side" data-part="side"><section data-part="usage" class="usage" aria-label="Resources"><div class="section-head"><h2>Resources</h2>${segment()}</div>
        <div class="charts light">${chart('cpu', 'CPU', stopped ? undefined : a.cpu, '', one(series?.cpu), { floor: 5, format: percent })}
        ${chart('memory', 'Memory', stopped ? undefined : a.memory, '', one(series?.memory), { floor: 32 * 1048576, format: bytes })}</div></section>
      ${a.services?.length ? `<section class="panel parts" data-part="services"><h2>Services</h2><ul>${a.services.map(s =>
        `<li><span class="app-state" data-state="${s.state}"><i aria-hidden="true"></i>${esc(s.name)}</span><small>${words[s.state]}</small></li>`).join('')}</ul></section>` : ''}
      ${others.length ? `<section class="panel parts" data-part="addresses"><h2>Other addresses</h2><ul>${others.map(u =>
        `<li><button type="button" class="host-link" data-key="live-link" data-id="${link(u)}">${esc(new URL(u).host)}</button></li>`).join('')}</ul></section>` : ''}
      ${view?.activity?.length ? `<section class="panel recent" data-part="recent"><h2>Recent activity</h2>${activity(view.activity, 6)}</section>` : ''}
      </div></div>`}
    </div>`;
  }
  const missing = (text, id) => `<section class="wizard panel"><h1>Not here anymore</h1><p>${text}</p>
    <div>${id ? primary('scope', 'Back', 'arrow-left', id) : primary('scope', 'View fleet', 'server', 'fleet')}</div></section>`;

  const draw = () => page === 'app' ? appPage() : page === 'tubs' ? tubsPage() : overviewPage();

  // A closer look, over the page: usage over time, recent activity, the score.
  const dialog = $('#closer');
  function drawSheet() {
    const all = together(rows()), face = faces(), many = scope === 'fleet';
    const where = many ? 'Fleet' : esc(machine()?.name);
    if (sheet === 'stress') return `<h2>Stress-o-meter</h2>${overview.explain(many)}`;
    if (sheet === 'activity') return `<h2>Recent activity</h2><small>${where}</small><div class="recent">${activity(all.events, 30, many && face)}</div>`;
    const lines = key => all.machines.filter(r => r.current).map(r => ({ at: shown(r.m.id)?.series?.at, points: shown(r.m.id)?.series?.[key], ...(many ? { name: r.m.name, color: face.get(r.m.id).color } : {}) }));
    const now = t => t ? t.used / t.total * 100 : undefined;
    return `<div class="section-head"><h2>Usage history</h2>${segment()}</div>${many ? `<div class="legend">${all.machines.filter(r => r.current).map(r => `<span>${machineMark(face.get(r.m.id))}${esc(r.m.name)}</span>`).join('')}</div>` : `<small>${where}</small>`}
      <div class="charts">${chart('all-cpu', 'CPU', many ? undefined : all.machines[0]?.h?.cpu, '', lines('cpu'), { floor: 10, format: percent })}
        ${chart('all-memory', 'Memory', many ? undefined : now(all.memory), '', lines('memory'), { floor: 10, format: percent })}</div>`;
  }
  function openSheet(next) {
    sheet = next;
    const box = dialog.querySelector('.closer-body');
    box.innerHTML = drawSheet();
    dialog.setAttribute('aria-label', { history: 'Usage history', activity: 'Recent activity', stress: 'Stress-o-meter' }[next]);
    dialog.showModal();
    box.scrollTop = 0;
  }
  function closeSheet() {
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener('close', () => { sheet = undefined; });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });

  function patch(force) {
    if (!page || !document.body.classList.contains('native') || !$('main > .live, main > .wizard')) return;
    if (!force && $('#log-service') === document.activeElement && $('#log-service')?.matches(':open')) return;
    morph($('main'), draw());
    if (sheet) morph(dialog.querySelector('.closer-body'), drawSheet());
    settle();
  }
  // Fill in what is not part of the markup: the sea, log text, its position
  // and the search field.
  function settle() {
    if (page === 'overview') overview.paint(together(rows()));
    const box = $('#log');
    if (box && box.textContent !== (logs.text ?? '')) {
      const selection = getSelection();
      if (selection.isCollapsed || !box.contains(selection.anchorNode)) box.textContent = logs.text ?? '';
    }
    if (box && follow) box.scrollTop = box.scrollHeight;
    const find = $('#find-app');
    if (find && find.value !== filter) find.value = filter;
  }

  // Scrolling up to read pauses the tail. Returning to the end resumes it.
  document.addEventListener('scroll', (/** @type {any} */ event) => {
    if (event.target.id !== 'log') return;
    const box = event.target, end = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    if (end !== follow) { follow = end; patch(); }
  }, true);
  document.addEventListener('input', (/** @type {any} */ event) => {
    if (event.target.id === 'find-app') { filter = event.target.value; patch(); }
  });
  document.addEventListener('toggle', (/** @type {any} */ event) => {
    const id = event.target.dataset?.machine;
    // During a search everything found is on show, whatever was unfolded.
    if (id && !filter.trim()) unfolded[event.target.open ? 'add' : 'delete'](id);
  }, true);
  document.addEventListener('change', (/** @type {any} */ event) => {
    if (event.target.id !== 'log-service') return;
    service = event.target.value || undefined;
    watchLogs();
    patch();
  });
  const leave = plot => plot?.querySelectorAll('.cursor, .tip').forEach(el => { el.hidden = true; });
  let hovered;
  document.addEventListener('pointermove', (/** @type {any} */ event) => {
    const plot = event.target.closest?.('.plot[id]');
    if (hovered !== plot) leave(hovered);
    hovered = plot;
    const data = plot && charts.get(plot.id);
    if (!data) return;
    const { left, width } = plot.getBoundingClientRect();
    const across = Math.min(1, Math.max(0, (event.clientX - left) / width)), at = data.from + across * (data.to - data.from);
    // Each line has readings at its own moments. Show the nearest of each.
    const near = data.lines.map(l => {
      const i = l.at.reduce((best, t, n) => Math.abs(t - at) < Math.abs(l.at[best] - at) ? n : best, 0);
      return { name: l.name, color: l.color, at: l.at[i], value: l.points[i] };
    });
    const x = data.lines.length > 1 ? across : (near[0].at - data.from) / (data.to - data.from || 1);
    const cursor = plot.querySelector('.cursor'), tip = plot.querySelector('.tip');
    cursor.hidden = tip.hidden = false;
    cursor.style.left = x * 100 + '%';
    cursor.style.setProperty('--y', (1 - near[0].value / data.top) * 100 + '%');
    cursor.classList.toggle('plain', data.lines.length > 1);
    tip.style.left = Math.min(width - 66, Math.max(66, x * width)) + 'px';
    tip.replaceChildren(...near.map(n => {
      const row = document.createElement('b');
      if (n.color) {
        const key = document.createElement('i');
        key.style.background = n.color;
        row.append(key);
      }
      row.append((n.name ? n.name + ' ' : '') + data.format(n.value));
      return row;
    }), new Date(data.lines.length > 1 ? at : near[0].at).toLocaleString([], range === '1h' ? { timeStyle: 'short' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' }));
  });
  document.addEventListener('pointerleave', () => leave(hovered), true);

  // Returns true when the click belonged to a live screen.
  function handle(key, id) {
    if (key === 'live-dismiss') { problem = undefined; patch(); }
    else if (key === 'live-follow') { follow = true; patch(); $('#log')?.focus({ preventScroll: true }); }
    else if (key === 'live-range') { range = id; watch(); patch(); }
    else if (key === 'live-card') { overview.pick(Number(id), together(rows())); patch(); }
    else if (['live-history', 'live-activity', 'live-stress'].includes(key)) openSheet(key.slice(5));
    else if (key === 'live-link') {
      const [machine, url] = id.split(' ');
      void api.openLink({ id: machine, url }).then(reply => { if (reply?.error) { problem = reply.error; patch(); } });
    } else if (['live-start', 'live-stop', 'live-restart'].includes(key)) void operate(key.slice(5), id);
    else return false;
    return true;
  }
  // What a machine reported is not kept once it may no longer be seen here.
  // Called with every new state, whatever is on screen. Under another account
  // nothing read before counts.
  function withdraw(all) {
    for (const id of new Set([scope, ...routes.keys(), ...lastSeen.keys(), ...Array.from(views.keys(), key => key.split('/')[0])])) {
      if (!all && (id === 'fleet' || readable(machineOf(id)))) continue;
      for (const map of [views, working]) for (const key of map.keys()) if (key.startsWith(id + '/')) map.delete(key);
      lastSeen.delete(id);
      routes.delete(id);
      charts.clear();
      if (id === scope) logs = {};
    }
    if (!all || !page) return;
    problem = undefined;
    void api.watch({ slot: 'fleet' });
    watch();
    if (name) watchLogs();
  }
  // The account or the machine list changed underneath an open screen.
  function refresh(force) {
    if (!page) return;
    const gone = scope !== 'fleet' && !machine();
    if (absent && !gone) { watch(); if (name) watchLogs(); }
    absent = gone;
    if (route().status === 'gone' && machine() && !name) watch();
    patch(force);
  }
  return { open, close, draw, settle, handle, refresh, withdraw, machines, describe, faces,
    get page() { return page; }, get scope() { return scope; }, set scope(id) { scope = id; }, get name() { return name; } };
}
