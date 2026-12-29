// How a tub looks on Fleet's pages: as on its own machine's dashboard.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paleColor, tubColor } from '../web/tub-look.js';
import { appMarks, statusOf, whereOf } from '../web/fleet/marks.js';

const drawings = { box: '<path d="box"/>', check: '<path d="check"/>', square: '<path d="stop"/>', 'loader-circle': '<path d="loader"/>', 'triangle-alert': '<path d="alert"/>', rss: '<path d="rss"/>' };
const { appMark } = appMarks(drawings, ['jellyfin', 'plex', 'sonarr']);

test('a tub’s own icon is white on its color, or dark on a pale one', () => {
  const html = appMark({ name: 'blog', state: 'running', icon: 'rss', color: '#ff6fae' });
  assert.match(html, /class="mark solid c-ff6fae"/);
  assert(html.includes('d="rss"') && !html.includes('style='), 'no inline style, which the apps do not allow');
  assert.match(appMark({ name: 'notes', state: 'running', icon: 'rss', color: '#f5d547' }), /class="mark solid pale c-f5d547"/);
  assert(paleColor('#f5d547') && !paleColor('#ff6fae'));
});

test('without an icon a known app shows its logo, and any other tub its letter', () => {
  assert.match(appMark({ name: 'films', state: 'running', logo: 'jellyfin' }), /class="mark app-logo"[^]*<img src="[^"]*template-icons\/jellyfin\.png"/);
  assert.match(appMark({ name: 'films', state: 'running', logo: 'plex' }), /class="mark app-logo full"/);
  assert.match(appMark({ name: 'films', state: 'running', logo: 'sonarr' }), /class="mark app-logo light"/);
  assert.match(appMark({ name: 'films', state: 'running', logo: 'jellyfin', icon: 'rss' }), /mark solid/, 'its own icon comes first');
  // A machine newer than this copy may name a logo it does not have.
  for (const logo of [undefined, 'unheard-of', '__proto__']) {
    const html = appMark({ name: 'recipes', state: 'running', logo });
    assert(html.includes('mark solid') && html.includes('c-' + tubColor('recipes').slice(1)) && />R<\/text>/.test(html));
  }
});

test('its state is a badge on the corner, or a dot where the dashboard has one', () => {
  assert.match(appMark({ name: 'a-tub', state: 'running' }), /<span class="badge" data-tone="ok" title="Running">[^]*d="check"/);
  assert.match(appMark({ name: 'a-tub', state: 'busy', busy: 'updating' }), /class="badge" data-tone="busy" title="Updating…"[^]*icon-loader[^]*d="loader"/);
  const dot = appMark({ name: 'a-tub', state: 'stopped' }, { dot: true });
  assert(dot.includes('<i class="dot" data-tone="off"></i>') && !dot.includes('badge'));
  assert(!appMark({ name: 'a-tub', state: 'running' }, { dot: true, look: { icon: 'server', color: '#ff6fae' } }).includes('undefined'));
});

test('states say the same and look the same as on the dashboard', () => {
  const of = (state: string, more = {}) => { const { label, tone } = statusOf({ state, ...more }); return [label, tone]; };
  assert.deepEqual(of('running'), ['Running', 'ok']);
  assert.deepEqual(of('problem'), ['Needs attention', 'warn']);
  assert.deepEqual(of('partial'), ['Partly running', 'warn']);
  assert.deepEqual(of('stopped'), ['Stopped', 'off']);
  assert.deepEqual(of('busy', { busy: 'updating' }), ['Updating…', 'busy']);
  assert.deepEqual(of('running', { doing: 'Stopping…' }), ['Stopping…', 'busy'], 'what was just asked for comes first');
});

test('a tub names its web address, or says that it has none', () => {
  assert.deepEqual(whereOf({ url: 'https://notes.example.com/' }), { icon: 'globe', text: 'notes.example.com', title: '' });
  assert.deepEqual(whereOf({ url: 'http://192.0.2.4:20001/', lan: true }), { icon: 'lock-keyhole', text: 'Private', title: 'On its own network: 192.0.2.4:20001' });
  assert.deepEqual(whereOf({}), { icon: 'lock-keyhole', text: 'Private', title: '' });
});
