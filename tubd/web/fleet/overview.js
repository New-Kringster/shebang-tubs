import { drawSea } from '../tide.js';
import { pressureBands } from '../pressure.js';
import { calendar } from './readings.js';
import { machineMark, statusOf } from './marks.js';

// The dashboard: one drawing for the whole fleet or for a single machine.
const cards = [['cpu', 'CPU load', 'cpu'], ['memory', 'Memory', 'memory-stick'], ['disk', 'Disk', 'hard-drive']];
const words = { problem: 'needs attention', partial: 'is partly running' };
const percent = v => v === undefined || v === null ? '–' : Math.round(v * 100) + '%';

function tubCount({ tubs, running }) {
  const unknown = tubs.filter(a => !a.current).length;
  return unknown ? running + ' running · ' + unknown + ' unknown' : running + ' of ' + tubs.length + ' running';
}

export function overviewScreen({ esc, icon, button, bytes, ago, uptime, appMark, sea }) {
  let picked;
  const round = (key, label, image, extra = '') => `<button type="button" class="round ${extra}" data-key="${key}" title="${label}" aria-label="${label}">${icon(image)}</button>`;

  // The open card explains the reading that sets the score, until a person
  // opens another one.
  const open = all => picked ?? Math.max(0, cards.findIndex(([, name]) => name === (all.peak?.name ?? 'Memory')));
  function pick(i, all) {
    picked = open(all) === i ? undefined : i;
    if (picked === undefined && open(all) === i) picked = (i + 1) % 3;
  }
  const line = points => {
    const top = Math.max(...points, 10) * 1.1;
    const d = points.map((v, i) => (i ? 'L' : 'M') + Math.round(i / (points.length - 1) * 2000) / 10 + ' ' + Math.round((1 - v / top) * 380 + 10) / 10).join('');
    return `<svg class="glance" viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path class="area" d="${d}L200 40L0 40Z"/><path class="line" d="${d}"/></svg>`;
  };
  function resource(/** @type {string[]} */ [key, name, image], i, all, many, looks) {
    const total = all[key], on = open(all) === i;
    const says = !total ? 'No reading yet' : key === 'cpu' ? (many ? total.total + ' cores together' : '5 min · ' + total.total + (total.total === 1 ? ' core' : ' cores')) :
      bytes(total.used) + ' of ' + bytes(total.total);
    const points = !many && all.machines[0]?.view?.series?.[key];
    const reading = r => r.gauges[i]?.value;
    const detail = many ? `<span class="by-machine">${all.machines.filter(r => reading(r) != null).sort((a, b) => reading(b) - reading(a)).slice(0, 4).map(r =>
      `<span>${machineMark(looks.get(r.m.id))}<b>${esc(r.m.name)}</b><svg viewBox="0 0 100 6" preserveAspectRatio="none"><rect width="100" height="6" rx="3" fill-opacity=".14"/>
        <rect width="${Math.max(2, Math.min(100, Math.round(reading(r) * 100)))}" height="6" rx="3"/></svg><em>${percent(reading(r))}</em></span>`).join('')}</span>`
      : key === 'disk' ? total ? `<svg class="stripes" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="10" fill-opacity=".14"/><rect width="${Math.round(total.used / total.total * 1000) / 10}" height="10"/></svg>
        <span>${bytes(total.total - total.used)} free</span>` : ''
      : points?.length > 1 ? `<span class="peak">Peak ${Math.round(Math.max(...points))}%</span>${line(points)}` : '';
    return `<button type="button" class="resource" data-key="live-card" data-id="${i}" aria-expanded="${on}">
      <span class="metric"><span class="line">${icon(image)}${name}</span><b>${total ? percent(total.used / total.total) : '–'}</b></span>
      <span class="detail" aria-hidden="${!on}"><span>${says}</span>${detail}</span></button>`;
  }

  function serverCard(all, many, describe, looks) {
    if (!many) {
      const { m, h } = all.machines[0];
      return `<section class="server" data-part="server">${machineMark(looks.get(m.id), 'big')}<div><h2>${esc(m.name)}</h2>
        <p class="sub">${[h?.uptime && 'Up for ' + uptime(h.uptime), m.here && 'This computer', m.leads && 'Tub leader'].filter(Boolean).join(' · ') || describe(all.machines[0]).text}</p></div>
        <button type="button" data-key="machine-details" data-id="${esc(m.id)}">Details ${icon('external-link')}</button></section>`;
    }
    const heat = r => r.peak ? ({ ok: 0, warn: 1, bad: 2 })[r.peak.tone] + Math.min(.99, r.peak.value / 2) : r.current ? -1 : -2;
    const rows = [...all.machines].sort((a, b) => heat(b) - heat(a));
    const online = rows.filter(r => r.current && r.status).length;
    return `<section class="server members" data-part="members" aria-label="Machines"><div class="members-head"><h2>${rows.length} machines</h2>
      <small>${online === rows.length ? 'All online' : online + ' online'}</small></div>
      <div class="member-list">${rows.map(r => { const now = describe(r); return `<button type="button" class="member" data-key="scope" data-id="${esc(r.m.id)}" data-part="${esc(r.m.id)}" title="View ${esc(r.m.name)}">
        ${machineMark(looks.get(r.m.id))}<span><b>${esc(r.m.name)}</b><small data-tone="${now.tone}"><i></i>${esc(now.text)}</small></span><em>${r.peak ? percent(r.peak.value) : ''}</em></button>`; }).join('')}</div></section>`;
  }

  function draw({ all, looks, scope, describe, notes, waiting }) {
    const many = scope === 'fleet', { peak, busiest, apps, tubs, parts } = all;
    const shown = [...tubs].sort((a, b) => Number(a.state === 'stopped') - Number(b.state === 'stopped'));
    const days = calendar(all.machines.map(r => r.view));
    const latest = all.events[0];
    const trouble = apps.filter(a => a.current && ['problem', 'partial'].includes(a.state));
    const key = ['cpu', 'memory', 'disk'][open(all)];
    const top = apps.filter(a => a.current && a[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, 5);
    const size = a => key === 'cpu' ? (a.cpu < 10 ? Math.round(a.cpu * 10) / 10 : Math.round(a.cpu)) + '%' : bytes(a[key]);
    const cells = Math.min(parts.total, 36), share = n => parts.total <= 36 ? n : Math.ceil(n / parts.total * 36);
    const strip = [['ok', share(parts.up)], ['bad', share(parts.bad)]];
    strip.push(['off', Math.max(0, cells - strip[0][1] - strip[1][1])]);
    return `<div class="live overview" data-part="overview-${esc(scope)}" data-scope="${many ? 'fleet' : 'machine'}">${notes}
      <div class="board"><div class="tide"><div class="deck"><div class="center">
        ${sea.replace('<div class="tide-sea"', '<div class="tide-sea" data-part="sea" data-keep')}
        <section class="tide-hero" data-part="hero"><div class="head"><div class="wordmark"><span class="logo">tub<i>s</i></span><span>${many ? 'Fleet' : 'Overview'}</span></div>
          ${round('live-history', 'Usage history', 'history')}</div>
          <div class="reading"><h1>Stress-o-meter</h1><div id="score" class="score">${peak ? Math.round(peak.value * 100) + '<small>%</small>' : '–'}</div>
            <div class="status" data-tone="${peak?.tone ?? 'off'}"><i class="dot"></i><span class="stress-word">${peak?.word ?? (waiting ? 'Checking…' : 'No reading')}</span>${peak ? `<span class="pressure-source">${esc(peak.name)}</span>` : ''}
            ${many && busiest ? `<button type="button" class="busiest" data-key="scope" data-id="${esc(busiest.id)}" title="View ${esc(busiest.name)}">${machineMark(looks.get(busiest.id))}<span>${esc(busiest.name)}</span></button>` : ''}</div></div>
          ${round('live-stress', 'How the Stress-o-meter works', 'info', 'help')}</section>
        ${serverCard(all, many, describe, looks)}
        <section class="block tubs" data-part="tubs"><button type="button" class="between" data-key="go-tubs"><h2>Tubs</h2><span class="sub">${all.listed ? tubCount(all) : ''}</span><span class="arrow">${icon('external-link')}</span></button>
          <div class="profiles">${!all.listed ? waiting ? '' : '<p class="none">No reading yet</p>' : !tubs.length ? `<p class="none">No tubs yet.</p>` : shown.slice(0, 8).map(a =>
            `<button type="button" class="tub-link quick-tub" data-key="open" data-id="${esc(a.m.id + '/' + a.name)}" data-part="${esc(a.m.id + '/' + a.name)}" data-tone="${statusOf(a.current ? a : { state: 'stopped' }).tone}"
              title="${esc(a.name)}${many ? ' on ' + esc(a.m.name) : ''}">${appMark(a.current ? a : { ...a, state: 'stopped' }, { dot: true, look: many && looks.get(a.m.id) })}<span class="tub-name">${esc(a.name)}</span></button>`).join('')}</div></section>
      </div><div class="right"><div class="top"><div class="resources" aria-label="Resources">${cards.map((c, i) => resource(c, i, all, many, looks)).join('')}</div></div>
        <section class="block activity" data-part="activity"><button type="button" class="between" data-key="live-activity"><h2>Activity</h2><span class="sub">${days ? '7 days' : ''}</span><span class="arrow">${icon('external-link')}</span></button>
          ${days ? `<div class="signal" role="img" aria-label="Changes by hour over seven days, oldest day first">${days.map(d =>
            `<span data-level="${d.level}" title="${new Date(d.at).toLocaleString([], { weekday: 'short', hour: 'numeric' })} · ${d.n === undefined ? 'Not known' : d.n + (d.n === 1 ? ' change' : ' changes')}"></span>`).join('')}</div>` : ''}
          <div class="latest">${latest ? `<strong>${esc(latest.summary)}</strong><p class="sub">${many ? machineMark(looks.get(latest.m.id)) + esc(latest.m.name) + ' · ' : ''}${ago(latest.at)}</p>` : `<p class="sub">${waiting ? '' : all.machines.some(r => r.view?.activity) ? 'Nothing has changed yet.' : 'No reading yet'}</p>`}</div></section>
      </div></div></div>
      <div class="board-side">
        ${trouble.length ? `<section class="panel trouble" data-part="trouble"><h2>${icon('circle-alert')}Needs attention</h2><div class="rows">${trouble.slice(0, 4).map(a =>
          `<button type="button" data-key="open" data-id="${esc(a.m.id + '/' + a.name)}">${appMark(a, { size: 'small', dot: true, look: many && looks.get(a.m.id) })}<span><b>${esc(a.name)}</b><small>${words[a.state]}${many ? ' on ' + esc(a.m.name) : ''}</small></span>${icon('chevron-right')}</button>`).join('')}</div></section>` : ''}
        <section class="panel services" data-part="services"><h2>${icon('server')}Services</h2>
          <div class="service-total">${all.listed ? `<b>${parts.up}</b>of ${parts.total} running` : `<b>–</b>${waiting ? '' : 'No reading yet'}`}</div>
          <div class="service-strip" aria-hidden="true">${strip.map(([tone, n]) => `<i data-tone="${tone}"></i>`.repeat(n)).join('')}</div>
          ${!all.listed ? '' : `<div class="service-key"><span data-tone="${parts.bad ? 'bad' : all.reporting < all.machines.length ? 'off' : 'ok'}">${icon(parts.bad ? 'circle-alert' : all.reporting < all.machines.length ? 'cloud-off' : 'check')}${parts.bad ? parts.bad + (parts.bad === 1 ? ' needs' : ' need') + ' attention' : all.reporting < all.machines.length ? all.reporting + ' of ' + all.machines.length + ' machines reporting' : 'Nothing needs attention'}</span><span>${parts.total - parts.up - parts.bad} stopped</span></div>`}</section>
        ${top.length ? `<section class="panel busy-tubs" data-part="top"><h2>${icon('layers')}Top tubs by ${key === 'cpu' ? 'CPU' : key}</h2><div class="rows">${top.map(a =>
          `<button type="button" data-key="open" data-id="${esc(a.m.id + '/' + a.name)}">${appMark(a, { size: 'small', dot: true, look: many && looks.get(a.m.id) })}<span><b>${esc(a.name)}</b>
            <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="4" rx="2" fill-opacity=".1"/><rect width="${Math.max(1, Math.round(a[key] / top[0][key] * 100))}" height="4" rx="2"/></svg></span><em>${size(a)}</em></button>`).join('')}</div></section>` : ''}
      </div></div></div>`;
  }

  // The water is drawn to the size of its panel, and again only when the
  // reading or that size changes. Otherwise it would restart its movement.
  let drawn, watched, pending;
  const resize = new ResizeObserver(() => paint(pending));
  function paint(all) {
    pending = all;
    const box = document.querySelector('.overview .tide-sea');
    if (!box || !all) return;
    if (box !== watched) {
      resize.disconnect();
      resize.observe(watched = box);
      drawn = undefined;
    }
    const { width, height } = box.getBoundingClientRect(), { peak } = all;
    const members = document.querySelector('.overview .tubs').getBoundingClientRect();
    const state = [peak?.value === undefined ? '' : Math.round(peak.value * 100), peak?.tone, width, height, members.left, members.top].join();
    if (state === drawn || !width) return;
    drawn = state;
    drawSea(box.closest('.deck'), peak?.value ?? null, peak?.tone === 'bad' ? 2 : peak?.tone === 'warn' ? 1 : 0);
  }

  const explain = many => `<p>The score is the reading with the most urgent status. If readings share a status, the higher percentage wins.${many ? ' For your fleet, it follows the busiest machine and names it.' : ''}</p>
    <table class="thresholds"><thead><tr><th>Resource</th><th>Stressed</th><th>Critical</th></tr></thead><tbody>${Object.entries(pressureBands).map(([name, b]) =>
      `<tr><td>${name}</td><td data-tone="warn">${b.warning * 100}%</td><td data-tone="bad">${b.critical * 100}%</td></tr>`).join('')}</tbody></table>
    <small>CPU load compares five minutes of work and waiting tasks with the number of cores. Memory leaves out what is still available. ${many ? 'The cards add up your machines.' : ''}</small>`;
  return { draw, paint, pick, explain };
}
