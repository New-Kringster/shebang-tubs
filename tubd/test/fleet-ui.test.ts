// The files of Fleet's pages, which Tubs Desktop and dash.tubs.dev each
// serve from a copy of their own.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fleetUI } from '../scripts/fleet-ui.ts';

const files = fleetUI();
const text = (name: string) => String(files.get(name));
const beside = (from: string, to: string) => path.posix.normalize(path.posix.join(path.posix.dirname(from), to));

test('every module and picture the pages ask for comes with them', () => {
  const missing: string[] = [];
  for (const name of files.keys()) {
    const asked = name.endsWith('.js') ? [...text(name).matchAll(/^(?:import|export)[^'"]*? from '([^']+)'/gm)]
      : name.endsWith('.css') ? [...text(name).matchAll(/url\(["']?([^"')]+)["']?\)/g)] : [];
    for (const [, to] of asked) if (!files.has(beside(name, to!))) missing.push(name + ' asks for ' + to);
  }
  assert.deepEqual(missing, []);
});

test('every icon the pages draw is among them', () => {
  // bar.js stands in the dashboard, which has no such files, and draws its own.
  const missing = [...files.keys()].filter(name => /^fleet\/.*\.js$/.test(name) && name !== 'fleet/bar.js').flatMap(name =>
    [...text(name).matchAll(/icon\('([a-z0-9-]+)'\)/g)].map(m => m[1] + '.svg')).filter(icon => !files.has(icon));
  assert.deepEqual([...new Set(missing)], []);
});

test('nothing needs a looser content policy than the apps have', () => {
  for (const name of files.keys()) {
    if (name.endsWith('.css')) assert(!text(name).includes('data:'), name + ' holds a picture of its own');
    if (name.endsWith('.js')) assert(!/\beval\(|new Function/.test(text(name)), name);
  }
});

test('the scene and the drawings of apps are read from the dashboard and its icon library', async () => {
  const { sea } = await import('data:text/javascript,' + encodeURIComponent(text('scene.js')));
  assert.match(sea, /^<div class="tide-sea">.*id="water".*<\/div>$/);
  const { drawings } = await import('data:text/javascript;base64,' + Buffer.from(text('drawings.js')).toString('base64'));
  assert(Object.keys(drawings).length > 1000);
  assert.match(drawings.box, /^<path /);
});

test('tubs bring the dashboard’s own logos, tiles and switches', () => {
  const css = text('tubs.css');
  for (const part of ['.mark.solid {', '.badge {', '.tile-where {', '.fleet-head .tally {', '.workspace .fleet .tile-actions {']) assert(css.includes(part), part);
  // A switch here is a button, because one for many machines can rest in between.
  assert(!css.includes('input.switch') && css.includes('.switch:is(:checked, [aria-checked=true]) {'));
  assert(files.has('template-icons/jellyfin.png'));
  const logos = JSON.parse(text('drawings.js').match(/^export const logos = (.*);$/m)![1]!);
  assert(logos.length > 300 && logos.every((name: string) => files.has('template-icons/' + name + '.png')));
  // A stopped tub breaks up into the same dots as on the dashboard.
  assert.match(text('gone.svg'), /^<svg [^>]*viewBox="0 0 48 48"/);
});

test('every icon and color a machine can have is drawn, in the apps and over a machine’s own page', async () => {
  const { deviceColors, deviceIcons, lookClass } = await import('../web/fleet/devices.js');
  const css = text('fleet/bar.css');
  for (const icon of Object.keys(deviceIcons)) for (const color of Object.keys(deviceColors)) {
    const [look, tint] = lookClass({ icon, color }).split(' ');
    assert(css.includes(`.${look} { --mark: url("devices/${icon}.svg"); }`) && css.includes(`.${tint} { --device-color: ${color}; }`), icon + ' ' + color);
  }
});
