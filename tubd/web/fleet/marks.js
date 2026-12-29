import { logoTile, paleColor, tubColor } from '../tub-look.js';
import { lookClass } from './devices.js';

// The two faces used everywhere: a tub's own icon, drawn as on its machine's
// dashboard, and the machine it runs on. Colors are checked values from a
// machine view.
const states = { running: ['Running', 'ok', 'check'], problem: ['Needs attention', 'warn', 'triangle-alert'], partial: ['Partly running', 'warn', 'triangle-alert'],
  busy: ['Working…', 'busy', 'loader-circle'], stopped: ['Stopped', 'off', 'stop'] };
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const own = (all, name) => Object.hasOwn(all, name ?? '') ? all[name] : undefined;

/** @typedef {{ name: string, state: string, busy?: string, doing?: string, icon?: string, logo?: string, color?: string }} App */
// What a tub is doing. `doing` is what was just asked for from here.
/** @param {Omit<App, 'name'>} app */
export function statusOf({ state, busy, doing }) {
  const [label, tone, icon] = states[doing ? 'busy' : state] ?? states.stopped;
  return { label: doing || (state === 'busy' && busy ? busy[0].toUpperCase() + busy.slice(1) + '…' : label), tone, icon };
}
// Where a tub answers: its web address, or only its own network.
/** @param {{ url?: string, lan?: boolean }} app */
export function whereOf({ url, lan }) {
  const host = url && new URL(url).host;
  return host && !lan ? { icon: 'globe', text: host, title: '' } : { icon: 'lock-keyhole', text: 'Private', title: host ? 'On its own network: ' + host : '' };
}

// A color as a class. The apps allow no inline styles, so each color becomes
// a rule in a sheet of its own.
const tinted = new Set();
let sheet;
function tint(color) {
  const name = 'c-' + color.slice(1);
  if (!tinted.has(name) && typeof document !== 'undefined') {
    if (!sheet) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet = new CSSStyleSheet()];
    sheet.insertRule('.' + name + ' { --c: ' + color + '; }');
  }
  tinted.add(name);
  return name;
}

// The dashboard's two shapes that its icon library draws larger.
const shapes = { stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>', play: '<path d="M7 4.5v15l12-7.5z"/>' };
const logoFolder = new URL('../template-icons/', import.meta.url).href;

export function appMarks(drawings, logos) {
  const known = new Set(logos);
  const glyph = (name, more = '') => `<svg class="glyph ${more}" viewBox="0 0 24 24" aria-hidden="true">${own(shapes, name) ?? own(drawings, name) ?? drawings.box}</svg>`;
  /** @param {App} app @param {{ size?: string, dot?: boolean, look?: { icon: string, color: string } | false }} [o] */
  function appMark(app, { size = '', dot = false, look } = {}) {
    const status = statusOf(app), icon = own(drawings, app.icon) && app.icon;
    const state = dot ? `<i class="dot" data-tone="${status.tone}"></i>`
      : `<span class="badge" data-tone="${status.tone}" title="${esc(status.label)}">${glyph(status.icon, status.tone === 'busy' ? 'icon-loader' : '')}</span>`;
    const color = /^#[0-9a-f]{6}$/.test(app.color) ? app.color : tubColor(app.name);
    const [kind, face] = !icon && known.has(app.logo) ? [['app-logo', logoTile(app.logo)], `<img src="${logoFolder + app.logo}.png" alt="">`]
      : [['solid', paleColor(color) ? 'pale' : '', tint(color)], icon ? glyph(icon)
        : `<svg class="letter" viewBox="0 0 24 24"><text x="12" y="12" text-anchor="middle" dominant-baseline="central">${esc([...app.name][0].toUpperCase())}</text></svg>`];
    return `<span class="${['mark', size, ...kind].filter(Boolean).join(' ')}" aria-hidden="true">${face}${look ? machineMark(look, 'corner') : ''}${state}</span>`;
  }
  return { appMark, glyph };
}
export const machineMark = (look, size = '') => `<span class="device-look ${lookClass(look)} ${size}" aria-hidden="true"></span>`;
// All machines at once: their colors side by side.
export const fleetMark = (looks, size = '') => {
  const some = [...looks.values()].slice(0, 4);
  return `<span class="fleet-look ${size}" data-count="${some.length}" aria-hidden="true">${some.map(l => `<i class="${lookClass(l).split(' ')[1]}"></i>`).join('')}</span>`;
};
