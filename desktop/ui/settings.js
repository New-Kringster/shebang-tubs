import { morph } from './morph.js';
import { machineMark } from './marks.js';
import { readable, shared } from './readings.js';

// One settings page for the whole fleet or for one machine. A switch that is
// not the same everywhere rests in the middle, and opens to show who differs.
export function settingsScreen({ api, esc, icon, button, live, getState, accept, isShown }) {
  const readings = new Map(), saved = new Map(), pending = new Map(), problems = new Map(), opened = new Set();
  let turn = 0, writes = 0, era = 0, loading = false, problem;
  const scope = () => live.scope;
  const machineOf = id => getState().machines.find(m => m.id === id);
  const names = ids => ids.map(id => machineOf(id)?.name).filter(Boolean);
  const list = words => words.length < 3 ? words.join(' and ') : words.slice(0, -1).join(', ') + ' and ' + words.at(-1);
  const inView = () => scope() === 'fleet' ? getState().machines : [machineOf(scope())].filter(Boolean);
  const allowed = id => readable(machineOf(id));
  const keep = reading => { if (reading.state !== 'ok' ? machineOf(reading.id) : allowed(reading.id)) readings.set(reading.id, reading); };
  const read = () => inView().map(m => readings.get(m.id)).filter(Boolean);

  async function load() {
    const mine = ++turn, before = writes;
    loading = true;
    problem = undefined;
    problems.clear();
    const reply = await api.shared(scope()).catch(() => undefined);
    if (mine !== turn) return;
    loading = false;
    // Something saved meanwhile is newer than what this has read.
    for (const reading of reply?.result ?? []) if (!(saved.get(reading.id) > before)) keep(reading);
    if (!reply?.result) problem = reply?.error ?? 'Couldn’t read the settings. Try again.';
    patch();
  }

  async function change(key, on, ids) {
    if (pending.has(key) || !ids.length) return;
    const mine = era;
    pending.set(key, { on, ids });
    problems.delete(key);
    patch();
    const reply = await api.changeShared({ ids, key, on }).catch(() => undefined);
    if (mine !== era) return;
    pending.delete(key);
    writes++;
    for (const id of ids) saved.set(id, writes);
    for (const reading of reply?.result?.machines ?? []) if (reading.state === 'ok') keep(reading);
    const failed = reply?.result?.failed ?? ids.map(id => ({ id, reason: reply?.error ?? 'The machine did not confirm the change.' }));
    if (failed.length) problems.set(key, failed);
    patch();
  }

  // Called with every new state, whatever is on screen: the settings of a
  // machine that may no longer be seen are dropped, and all of them under
  // another account.
  function withdraw(all) {
    for (const [id, reading] of readings) {
      if (!machineOf(id)) readings.delete(id);
      else if (reading.state === 'ok' && !allowed(id)) readings.set(id, { id, state: machineOf(id).access });
    }
    if (!all) return;
    for (const kept of [readings, saved, pending, problems]) kept.clear();
    turn++;
    era++;
    loading = false;
    if (isShown()) void load();
  }

  // While a change is on its way, the switch already shows where it is going.
  function current(item) {
    const going = pending.get(item.key);
    if (!going) return item;
    const on = going.on ? [...new Set([...item.on, ...going.ids])] : item.on.filter(id => !going.ids.includes(id));
    const off = [...item.on, ...item.off].filter(id => !on.includes(id));
    return { ...item, on, off, state: !off.length ? true : !on.length ? false : 'mixed' };
  }
  // role=switch has no in-between, so a switch for several machines is a
  // checkbox to assistive technology.
  const toggle = (key, state, label, busy, many) => `<button type="button" class="switch" role="${many ? 'checkbox' : 'switch'}" aria-checked="${state}" aria-label="${esc(label)}"
    data-key="setting" data-id="${esc(key)}"${state === 'mixed' ? ' title="Turn on for all machines shown for this setting"' : ''}${busy ? ' aria-disabled="true" data-busy' : ''}><span></span></button>`;

  function row(raw, title, text = '') {
    const item = current(raw), many = scope() === 'fleet' && item.on.length + item.off.length > 1, busy = pending.has(item.key);
    const face = live.faces(), open = many && opened.has(item.key), all = [...item.on, ...item.off];
    const order = getState().machines.map(m => m.id).filter(id => all.includes(id));
    // Only speak for all of them when all of them have answered.
    const every = all.length === inView().length;
    // One that only some machine has says whose it is.
    const alone = scope() === 'fleet' && !many && inView().length > 1 ? machineOf(all[0]) : undefined;
    const says = alone ? 'Applies to ' + alone.name : !many ? text : item.state === 'mixed' ? 'On for ' + item.on.length + ' of ' + all.length : (item.state ? 'On' : 'Off') + (every ? item.state ? ' for all ' + all.length : ' everywhere' : ' for ' + all.length + ' machines');
    return `<li class="setting" data-part="${esc(item.key)}">
      <div class="setting-main">${many ? `<button type="button" class="setting-open" data-key="setting-open" data-id="${esc(item.key)}" aria-expanded="${open}">` : '<div class="setting-open">'}
        <span><b>${esc(title)}</b>${says ? `<small>${esc(says)}</small>` : ''}</span>${many ? `${item.state === 'mixed' ? `<span class="who" aria-hidden="true">${order.slice(0, 5).map(id =>
          `<i data-on="${item.on.includes(id)}">${machineMark(face.get(id))}</i>`).join('')}</span>` : ''}${icon('chevron-down')}</button>` : '</div>'}
        ${toggle(item.key, item.state, title, busy, many)}</div>
      ${open ? `<ul class="setting-machines">${order.map(id => `<li data-part="${esc(id)}">${machineMark(face.get(id))}<span>${esc(machineOf(id).name)}</span>
        ${toggle(item.key + ' ' + id, item.on.includes(id), title + ' on ' + machineOf(id).name, busy)}</li>`).join('')}</ul>` : ''}
      ${(problems.get(item.key) ?? []).filter(f => all.includes(f.id)).map(f => `<p class="setting-problem" role="alert">${icon('circle-alert')}${esc(machineOf(f.id)?.name)}: ${esc(f.reason)}</p>`).join('')}</li>`;
  }

  // Machines whose switches cannot be shown, each with the way to fix it.
  function missing() {
    const out = read().filter(r => r.state !== 'ok' || r.partial), face = live.faces();
    if (!out.length) return '';
    const text = { signin: 'Sign in once to change its settings here.', away: 'Can’t be reached right now.',
      off: 'Remote control is off. Turn it on there to change its settings here.', old: 'Update Tubs on this machine to change its settings here.',
      ok: 'Some of its settings couldn’t be read. Open this page again to retry.' };
    return `<section class="panel setting-missing" data-part="missing">${out.map(r => `<div class="row" data-part="${esc(r.id)}">${machineMark(face.get(r.id))}
      <div><b>${esc(machineOf(r.id).name)}</b><small>${text[r.state]}</small></div>${r.state === 'signin' ? button('dashboard', 'Sign in', 'key-round', 'small', r.id, machineOf(r.id).name) : ''}</div>`).join('')}</section>`;
  }

  function leader() {
    const { machines, account, remote } = getState();
    const able = machines.filter(m => m.remoteId && m.status !== 'Disabled'), leads = machines.find(m => m.leads), chosen = machines.find(m => m.chosenLeader);
    if (scope() !== 'fleet' || !account || !remote || able.length < 2 || !leads && !chosen) return '';
    const face = live.faces(), going = pending.get('leader'), open = opened.has('leader');
    const at = going ? going.id : chosen?.id ?? '', named = machineOf(at);
    const now = named ? named.name + (going ? '' : named.leads ? ' · leading now' : leads ? ' · away, so ' + leads.name + ' leads for now' : ' · away') :
      'Automatic' + (leads && !going ? ' · ' + leads.name + ' leads now' : '');
    const option = (id, mark, name, text) => `<li data-part="leader-${esc(id)}"><button type="button" role="radio" aria-checked="${at === id}" data-key="setting-leader" data-id="${esc(id)}"${going ? ' aria-disabled="true"' : ''}>
      ${mark}<span><b>${esc(name)}</b>${text ? `<small>${esc(text)}</small>` : ''}</span></button></li>`;
    return `<section class="panel setting-group setting-leader" data-part="leader">
      <button type="button" class="setting-open" data-key="setting-open" data-id="leader" aria-expanded="${open}">
        <span><b>Tub leader</b><small>${esc(now)}</small><small>Another machine takes over if it goes offline.</small></span>
        ${leads ? machineMark(face.get(leads.id)) : ''}${icon('chevron-down')}</button>
      ${open ? `<ul role="radiogroup" aria-label="Tub leader" class="leader-choices">${option('', `<span class="badge">${icon('refresh-cw')}</span>`, 'Automatic', !at && leads ? leads.name + ' leads now' : 'Picks a machine that stays on')}
        ${able.map(m => option(m.id, machineMark(face.get(m.id)), m.name, m.leads ? 'Leading now' : m.chosenLeader ? 'Takes over when it’s back' : '')).join('')}</ul>` : ''}
      ${problems.has('leader') ? `<p class="setting-problem" role="alert">${icon('circle-alert')}${esc(problems.get('leader'))}</p>` : ''}</section>`;
  }
  async function lead(id) {
    if (pending.has('leader')) return;
    pending.set('leader', { id });
    problems.delete('leader');
    patch();
    const mine = era, reply = await api.chooseLeader(id || null).catch(() => undefined);
    if (mine !== era) return;
    pending.delete('leader');
    if (!reply || reply.error) problems.set('leader', reply?.error ?? 'The leader did not change. Try again.');
    else accept(reply.state);
    patch();
  }

  function draw() {
    const many = scope() === 'fleet', m = many ? undefined : machineOf(scope());
    const items = shared(read().filter(r => r.state === 'ok')), of = kind => items.filter(i => i.key.startsWith(kind));
    const group = (part, title, text, rows) => rows.length ? `<section class="panel setting-group" data-part="${part}"><header><h2>${title}</h2><small>${text}</small></header><ul>${rows.join('')}</ul></section>` : '';
    const waiting = loading && !read().length;
    const away = read().filter(r => r.state !== 'ok').length;
    const mixed = items.filter(i => i.state === 'mixed');
    const all = read().length > 0 && read().length === inView().length && read().every(r => r.state === 'ok' && !r.partial);
    return `<div class="live settings-page" data-part="settings-${esc(scope())}">
      <header class="page-head"><h1>Settings</h1><small>${many ? (waiting ? 'Reading your machines…' : !items.length ? 'No shared settings available' : all ? 'Changes apply to every machine' : 'Changes apply only to the machines shown for each setting') + (away ? ' · ' + away + ' unavailable' : '') : 'Only for ' + esc(m?.name)}</small>
        ${many && mixed.length ? button('setting-difference', 'Show differences (' + mixed.length + ')', 'arrow-down', 'small') : ''}</header>
      ${problem ? `<section class="live-error" data-part="problem" role="alert">${icon('circle-alert')}<span>${esc(problem)}</span></section>` : ''}
      ${missing()}
      ${waiting ? '<section class="panel setting-group" data-part="wait" aria-busy="true">' + '<div class="skeleton setting-wait"></div>'.repeat(5) + '</section>' : ''}
      ${leader()}
      ${group('alerts', 'Alerts', 'What you hear about.', of('alert:').map(i => row(i, i.text)))}
      ${group('rules', 'House rules for agents', 'What your agents may do without asking.', of('rule:').map(i => row(i, i.text)))}
      ${group('disks', 'New tubs', 'How new tubs start.', of('disks').map(i => row(i, 'Give each new tub its own disk', 'Keeps one tub from filling the machine.')))}
      <section class="setting-links" data-part="links">${m?.origin && (m.direct || getState().dashboard?.id === m.id && getState().dashboard.navigation) ? `<button type="button" class="more-link" data-key="section" data-id="${esc(m.id)}/settings">${icon('settings')}Everything else on ${esc(m.name)}${icon('chevron-right')}</button>` : ''}
        ${m?.origin?.startsWith('http:') ? `<button type="button" class="more-link" data-key="access" data-id="${esc(m.id)}">${icon('connect')}Remote control${icon('chevron-right')}</button>` : ''}
        ${many ? `<button type="button" class="more-link" data-key="defaults">${icon('settings-2')}Defaults for new machines${icon('chevron-right')}</button>` : ''}</section></div>`;
  }
  function patch() {
    if (isShown()) morph(document.querySelector('main'), draw());
  }
  function handle(key, id) {
    if (key === 'setting-difference') {
      const selector = '.setting-main:has([aria-checked="mixed"]) button.setting-open';
      for (const row of document.querySelectorAll(selector)) opened.add(row.dataset.id);
      patch();
      const first = document.querySelector(selector);
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ block: 'center' });
      return;
    }
    if (key === 'setting-open') opened[opened.has(id) ? 'delete' : 'add'](id);
    else if (key === 'setting-leader') return void lead(id);
    else if (key === 'setting') {
      const [name, machine] = id.split(' ');
      const item = shared(read().filter(r => r.state === 'ok')).find(i => i.key === name);
      if (!item) return;
      if (machine) return void change(name, !item.on.includes(machine), [machine]);
      // In between, everything goes on first. A second press turns it all off.
      const on = item.state !== true;
      return void change(name, on, on ? item.off : item.on);
    }
    patch();
  }
  return { draw, load, handle, withdraw, refresh: patch };
}
