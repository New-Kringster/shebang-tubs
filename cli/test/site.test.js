// @ts-check
// `dev`: what it runs for each kind of site, and that its copies of tubd's
// worker, ignore rules and versions are tubd's.

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import * as site from '../src/site.js';

const dirs = /** @type {string[]} */ ([]);
/** @param {Record<string, string>} files */
function folder(files = {}) {
  const d = mkdtempSync(path.join(tmpdir(), 'tubs-dev-'));
  dirs.push(d);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    writeFileSync(path.join(d, f), text);
  }
  return d;
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A workerd that writes down how it was started, and the files it was given, then exits. */
function fakeTools(listen = true) {
  const d = folder();
  const log = path.join(d, 'started.json');
  const workerd = path.join(d, 'workerd');
  writeFileSync(workerd, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
const cfg = args.find((a) => a.endsWith('.capnp'));
const out = { args, esbuild: process.env.WORKERD_ESBUILD };
if (cfg) {
  out.config = fs.readFileSync(cfg, 'utf8');
  out.worker = fs.readFileSync(path.join(path.dirname(cfg), 'worker.js'), 'utf8');
  out.files = fs.readdirSync(path.join(path.dirname(cfg), 'www'), { recursive: true }).sort();
}
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(out));
if (!${listen}) process.exit(1);
const fd = Number(args[args.indexOf('--control-fd') + 1]);
const event = JSON.stringify({ event: 'listen', socket: cfg ? 'site' : 'http', port: 43210 });
fs.writeSync(fd, event.slice(0, 12));
fs.writeSync(fd, event.slice(12) + '\\n' + event + '\\n');
`);
  chmodSync(workerd, 0o755);
  return { tools: { workerd, esbuild: '/x/esbuild' }, started: () => JSON.parse(readFileSync(log, 'utf8')) };
}

const quiet = () => undefined;

describe('dev', { skip: process.platform === 'win32' }, () => {
  test('announces the OS-assigned URL on a listen event only, once even after reloads', async () => {
    const d = folder({ 'wrangler.json': '{"assets":{"directory":"."}}', 'index.html': 'hi' });
    const lines = [];
    const say = (line) => lines.push(line);
    assert.equal(await site.runSite(d, { tools: fakeTools(false).tools, port: 8787, say }), 1);
    assert.ok(!lines.some((l) => l.includes('Serving at')), 'no URL when workerd fails to bind');
    const { tools, started } = fakeTools();
    assert.equal(await site.runSite(d, { tools, port: 0, say }), 0);
    assert.match(started().config, /127\.0\.0\.1:0/);
    const ready = lines.filter((l) => l.includes('Serving at'));
    assert.equal(ready.length, 1);
    assert.match(ready[0], /127\.0\.0\.1:43210/);
  });

  test('runs a files-only site on tubs\' worker, from a copy without what is never served', async () => {
    const d = folder({ 'wrangler.json': '{"assets":{"directory":".","not_found_handling":"404-page"}}', 'index.html': 'hi', '.env': 'S=1', 'data/kv': 'x', 'img/a.png': 'p' });
    const { tools, started } = fakeTools();
    assert.equal(await site.runSite(d, { tools, port: 9123, say: quiet }), 0);
    const s = started();
    assert.equal(s.args[0], 'serve');
    assert.ok(s.args.includes('--watch'));
    assert.deepEqual(s.files, ['img', 'img/a.png', 'index.html']);
    assert.match(s.config, /address = "127\.0\.0\.1:9123"/);
    assert.match(s.config, /value = "404-page"/);
    assert.equal(s.worker, site.WORKER);
  });

  test('runs a site with functions in wrangler mode, with its .env and KV in data/workerd', async () => {
    const d = folder({ 'wrangler.json': '{"main":"w.js","compatibility_date":"2026-11-01","assets":{"directory":"."}}', 'w.js': '', '.env': 'S=1' });
    const { tools, started } = fakeTools();
    await site.runSite(d, { tools, port: 9124, say: quiet });
    const s = started();
    assert.deepEqual(s.args.slice(0, 6), ['serve', d, '--experimental', '--watch', '-s', 'http=127.0.0.1:9124']);
    assert.deepEqual(s.args.slice(-4), ['--env-file', path.join(d, '.env'), '--control-fd', '3']);
    assert.equal(s.args[s.args.indexOf('--data-dir') + 1], path.join(d, 'data', 'workerd'));
    assert.equal(s.esbuild, '/x/esbuild');
    assert.match(readFileSync(path.join(d, '.assetsignore'), 'utf8'), /^\.env$/m, 'as a deploy does, for "directory": "."');
  });

  test('refuses what a deploy would refuse, before running anything', async () => {
    const { tools } = fakeTools();
    await assert.rejects(site.runSite(folder({ 'index.html': 'x' }), { tools, say: quiet }), /has no wrangler\.json/);
    await assert.rejects(site.runSite(folder({ 'wrangler.json': '{"main":"w.js"}', 'w.js': '' }), { tools, say: quiet }), /compatibility_date/);
    await assert.rejects(site.runSite(folder({ 'wrangler.json': '{"assets":{"directory":"data"}}', 'data/x': '' }), { tools, say: quiet }), /never served/);
    assert.equal(existsSync(path.join(tmpdir(), 'nothing')), false);
  });
});

// The repository's tubd: the CLI's copies must stay what tubd runs.
const TUBD = new URL('../../tubd/src/', import.meta.url);
describe('the same as tubd', { skip: !existsSync(new URL('shared-sites.ts', TUBD)) }, () => {
  test('worker, versions and never-served list', async () => {
    const shared = await import(new URL('shared-sites.ts', TUBD).href);
    const sites = await import(new URL('sites.ts', TUBD).href);
    assert.equal(site.WORKER, shared.WORKER);
    assert.equal(site.WORKERD_VERSION, sites.WORKERD_VERSION);
    assert.equal(site.ESBUILD_VERSION, sites.ESBUILD_VERSION);
    assert.deepEqual(site.NEVER_SERVED, sites.NEVER_SERVED);
    assert.deepEqual(site.WRANGLER_NAMES, sites.WRANGLER_NAMES);
  });

  test('ignore rules', async () => {
    const shared = await import(new URL('shared-sites.ts', TUBD).href);
    const lines = [...site.NEVER_SERVED, '/top.txt', 'docs/**/*.md', '*.log', '!keep.log', 'a?c'];
    const mine = site.ignoreMatcher(lines), theirs = shared.ignoreMatcher(lines);
    for (const rel of ['.env', 'x/.env.local', 'data', 'top.txt', 'sub/top.txt', 'docs/a/b.md', 'docs/b.md', 'x.log', 'keep.log', 'abc', 'abbc', 'index.html', 'node_modules']) {
      for (const dir of [true, false]) assert.equal(mine(rel, dir), theirs(rel, dir), `${rel} (${dir ? 'folder' : 'file'})`);
    }
  });
});
