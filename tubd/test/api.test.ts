// The HTTP layer with a stub store: who may call what, the CSRF header,
// cookies, dashboard files and one-time downloads. tubd's real store is
// covered by test/e2e.sh.
import { IconLibrary } from '../src/icons.ts';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHandler, createUpgradeHandler, type Store } from '../src/api.ts';
import { Duplex } from 'node:stream';
import { decodeFrames, encodeFrame, type ExecSession } from '../src/terminal.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { AgentKeys } from '../src/agents.ts';
import { InstanceSettings } from '../src/instance.ts';
import { TubError } from '../src/store.ts';
import { WebAssets } from '../src/web.ts';
import { DatabaseSync } from 'node:sqlite';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { termsVersion } from '../web/services-terms.js';

const PW = 'owner password 1';
const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

describe('api', () => {
  let dir: string;
  let base: string;
  let server: http.Server;
  let auth: Auth;
  let cookie = '';
  const calls: string[] = [];
let consentAnswer: boolean | undefined;
let dashAnswer: import("../src/store.ts").DashboardAddress = { name: "tub", public: true, state: "waiting" };

  const store: Store = {
    setup: async () => ({ hold: false, update: false, steps: [] }), setups: async () => [], answerSetup: async () => ({ state: 'done' as const }), setupLater: async () => undefined,
    relayApps: async()=>[], revokeRelayApp:async()=>({removed:true}),
    list: async () => [{ name: 'notes', port: 20000, createdAt: '2026-11-13T00:00:00Z', services: [] }],
    get: async (name) => {
      if (name !== 'notes') throw new TubError(404, `no tub named ${name}`);
      return { name, createdAt: '', services: [] };
    },
    deploy: async (name) => (calls.push(`deploy ${name}`), { name, created: true, warnings: [], built: [] }),
    export: async (name, o = {}) => {
      if (o.template) calls.push(`export ${name} template`);
      const f = path.join(dir, `${name}-${Date.now()}.zip`);
      await writeFile(f, 'PK fake zip');
      return f;
    },
    start: async (name) => void calls.push(`start ${name}`),
    stop: async (name) => void calls.push(`stop ${name}`),
    logs: async () => 'log line\n',
    remove: async (name) => void calls.push(`remove ${name}`),
    setDomain: async (name, label) => (calls.push(`domain ${name} ${label ?? '-'}`), { name, createdAt: '', services: [], domain: `${label ?? name}.example.com` }),
    clearDomain: async (name) => (calls.push(`private ${name}`), { name, createdAt: '', services: [] }),
    addAddress: async (name, label) => (calls.push(`address ${name} ${label}`), { name, createdAt: '', services: [], domain: `${name}.example.com`, publics: [{ service: 'app', port: 3000, addresses: [`${name}.example.com`, `${label}.example.com`] }] }),
    removeAddress: async (name, label) => (calls.push(`unaddress ${name} ${label}`), { name, createdAt: '', services: [], domain: `${name}.example.com` }),
    moveAddress: async (name, label, to, service) => (calls.push(`move ${name} ${label} ${to} ${service ?? '-'}`), { from: { name, createdAt: '', services: [] }, to: { name: to, createdAt: '', services: [], domain: `${label}.example.com` } }),
    pauseAddress: async (name, label, paused) => (calls.push(`${paused ? 'pause' : 'resume'} ${name} ${label}`), { name, createdAt: '', services: [], ...(paused ? { paused: [`${label}.example.com`] } : {}) }),
    pauseTub: async (name, paused) => (calls.push(`${paused ? 'pause' : 'resume'} tub ${name}`), { name, createdAt: '', services: [] }),
    setRedirect: async (name) => ({ name, createdAt: '', services: [] }),
    setGate: async (name, o) => (calls.push(`gate ${name} ${o?.user ?? 'guest'}`), { name, createdAt: '', services: [], gate: { user: o?.user ?? 'guest', since: '' }, ...(o?.password ? {} : { password: 'made-one' }) }),
    clearGate: async (name) => (calls.push(`ungate ${name}`), { name, createdAt: '', services: [] }),
    redeploy: async (name, o) => (calls.push(`redeploy ${name} ${o?.noCache ? 'nocache' : ''}`.trim()), { name, sha: 'abc', version: 'abc', createdAt: '', services: [] } as never),
    createHook: async (name) => (calls.push(`hook ${name}`), { token: 'tubh_x', path: `/v1/hooks/deploy/${name}` }),
    deleteHook: async (name) => (calls.push(`unhook ${name}`), { name, createdAt: '', services: [] }),
    runHook: async (name, token) => {
      if (token !== 'tubh_good') throw new TubError(401, 'no such hook, or the token is wrong');
      calls.push(`run hook ${name}`);
      return { accepted: true as const };
    },
    setMaintenance: async (name, on, message) => (calls.push(`maintenance ${name} ${on} ${message ?? ''}`.trim()), { name, createdAt: '', services: [] }),
    setExternal: async (name, e) => (calls.push(`external ${name} ${e.url} ${e.via ?? '-'} ${e.service ?? '-'}`), { name, createdAt: '', services: [], external: [{ url: e.url, service: e.service ?? 'app' }] }),
    clearExternal: async (name, which) => (calls.push(`unexternal ${name} ${which}`), { name, createdAt: '', services: [] }),
    files: async (name, rel) => ({ path: rel, entries: [{ name: 'compose.yaml', kind: 'file' as const, size: 3, editable: true }] }),
    file: async (name, rel) => ({ path: rel, size: 3, mtime: 'm1', text: 'a: 1', editable: true, lasts: 'update' as const }),
    env: async () => ({ vars: [], missing: [] }),
    offsiteSync: async () => ({ copied: [] }),
    offsiteList: async () => [],
    offsitePull: async (_n, id) => ({ id, at: 'x', reason: 'manual' as const, bytes: 1 }),
    tasks: async () => ({ tasks: [], runs: [], zone: 'UTC' }),
    runTask: async (name, task, by) => (calls.push(`task ${name} ${task} ${by}`), { task, at: 'now', by: by ?? 'tubd', ok: true, exitCode: 0, ms: 1, output: 'done' }),
    setTask: async (name, task, on) => (calls.push(`task ${name} ${task} ${on ? 'on' : 'off'}`), { task, on }),
    sharedKeys: async () => ({ keys: [{ key: 'OPENAI_API_KEY', length: 51, setAt: '2026-12-12T00:00:00Z', tubs: ['notes'] }], wanted: [] }),
    setSharedKey: async (key, value, o) => (calls.push(`key ${key} ${value.length} ${o?.about ?? '-'}`), { key, length: value.length, setAt: '2026-12-12T00:00:00Z', replaced: false, tubs: [] }),
    removeSharedKey: async (key) => (calls.push(`unkey ${key}`), { removed: key, keptBy: [] }),
    setEnvKeys: async (name, change, o) => (calls.push(`env ${name} ${JSON.stringify(change)} ${o?.apply ? 'apply' : '-'}`), { vars: [], missing: [], applied: !!o?.apply, changed: Object.keys(change) }),
    saveFile: async (name, rel, text, mtime) => (calls.push(`save ${name} ${rel} ${text} ${mtime ?? '-'}`), { path: rel, size: text.length, mtime: 'm2', text, editable: true, lasts: 'update' as const }),
    servicesConsent: () => (consentAnswer === undefined ? {} : { agreed: consentAnswer }),
    setHostedService: async (service, enabled) => ({agreed:true,disabled:enabled?[]:[service]}),
    setServicesConsent: async (agreed, terms) => (calls.push(`consent ${agreed}${terms ? ` ${terms}` : ''}`), (consentAnswer = agreed), { agreed }),
    iconFile: async (name) => {
      const f = path.join(dir, `${name}-icon.svg`);
      await writeFile(f, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      return { file: f, type: 'image/svg+xml' };
    },
    setLook: async (name, look) => (calls.push(`look ${name} ${look.icon} ${look.color} ${look.image ? `${look.image.type}:${look.image.data.length}` : '-'}`), { name, createdAt: '', services: [] }),
    tunnelStatus: async () => ({ enabled: false, connect: true, dashboardAddress: { name: 'tub', public: true, state: 'waiting' as const } }),
    dashboardAddress: () => dashAnswer,
    relayCheck: async () => ({ name: 'tub', hostname: 'tub.tubs.dev', available: true }),
    enableRelay: async () => ({ enabled: true, connect: true }),
    renameInstance: async (n) => (calls.push(`rename ${n}`), (dashAnswer = { ...dashAnswer, name: n })),
    setDashboardPublic: async (on) => (calls.push(`dashboard public ${on}`), (dashAnswer = { ...dashAnswer, public: on })),
    setMesh: async (n, on) => (calls.push(`mesh ${n} ${on}`), { name: n, mesh: on ? `${n}-tub` : undefined } as never),
    meshInfo: async (n) => ({ on: false, hostname: `${n}-tub` }),
    managedMesh: async (method, path, data) => {
      calls.push('hosted ' + method + ' ' + path + ' ' + JSON.stringify(data));
      return path ? { ok: true } : { sshKeys: ['private'], nodes: [{ kind: 'device', hostname: 'notes-tub' }] };
    },
    meshTubs: async () => new Map([['notes-tub', { tub: 'notes', look: { icon: 'book' } }]]),
    meshList: async () => ({ loginServer: 'https://mesh.example', limit: 10, nodes: [{ id: '7', name: 'notes-tub', hostname: 'notes-tub', addresses: ['100.64.0.7'], online: true, tub: 'notes' }] }),
    meshRemove: async (id) => (calls.push(`mesh remove ${id}`), { deleted: id }),
    meshHeadView: async () => ({ choice: { kind: 'shebang' as const, via: 'hub' as const }, own: { on: false, ready: false, machines: 0, available: true }, defaults: { port: 51820, maxDevices: 250, capacity: 3810 } }),
    setMeshHead: async (i) => (calls.push(`mesh head ${i.kind}`), { choice: { kind: i.kind }, sync: { running: true, done: 0, total: 0, errors: {} } }),
    meshStatus: () => ({ on: false, sync: { running: false, done: 0, total: 0, errors: {} } }),
    setInstanceMesh: async (on) => (calls.push(`instance mesh ${on}`), { on, sync: { running: true, done: 0, total: 2, errors: {} } }),
    organize: async (n, o) => (calls.push(`organize ${n} ${JSON.stringify(o)}`), { name: n, createdAt: '', services: [], ...(o.tags ? { tags: o.tags as string[] } : {}) }),
    groups: async () => [{ name: 'media', tubs: ['notes'] }],
    makeGroup: async (tubs, name) => (calls.push(`make group ${JSON.stringify(tubs)} ${String(name)}`), { name: 'New folder', tubs: tubs as string[] }),
    keepGroupOpen: async (g, on) => (calls.push(`group ${g} open ${on}`), { name: g, open: on }),
    paintGroup: async (g, color) => (calls.push(`group ${g} color ${color}`), { name: g, color: color ?? null }),
    pageOrder: () => ({ order: { main: ['folder:media', 'films'] }, open: [] }),
    setPageOrder: async (scope, order) => (calls.push(`order ${scope} ${JSON.stringify(order)}`), { order: { [scope]: order as string[] }, open: [] }),
    renameGroup: async (from, to) => (calls.push(`group ${from} -> ${String(to)}`), { name: String(to) }),
    ungroup: async (g) => (calls.push(`ungroup ${g}`), { deleted: g }),
    core: async () => [{ id: 'tubd-edge-x', kind: 'frpc' as const, label: 'tubs.dev relay connector', image: 'fatedier/frpc:v0.72.0', state: 'running', status: 'Up 2 hours' }],
    coreLogs: async (id) => `logs of ${id}\n`,
    restartsView: async (o) => ({ ...(o?.waiting ? { waiting: [{ part: 'gateway' as const, tubs: ['notes'] }] } : {}), restarts: { running: false } }),
    finishRestarts: async (o) => void calls.push(`finish restarts ${JSON.stringify(o)}`),
    coreRestart: async (id) => (calls.push(`core restart ${id}`), { id, kind: 'frpc' as const, label: '', image: '', state: 'running', status: 'Up 1 second' }),
    bootLog: async (n) => ({ since: '2026-11-27T09:00:00.000Z', services: [{ service: 'web', state: 'running', health: '', exitCode: 0, startedAt: '2026-11-27T09:00:00.000Z', restarts: 0 }], lines: [{ at: '2026-11-27T09:00:01.000Z', service: 'web', text: `${n} listening` }], truncated: false }),
    scanInfo: async () => ({ nightly: false, running: false }),
    setScan: async (_name, nightly) => ({ nightly }),
    scanImages: async () => ({ at: '', images: [] }),
    database: async (name, service, engine, file, restore) => {
      calls.push([name, service, engine, restore ? 'restore' : 'export'].join(' '));
      if (restore) assert.deepEqual(await readFile(file), Buffer.from([1, 0, 255]));
      else await writeFile(file, Buffer.from([1, 0, 255]));
    },
    openTerminal: async (n, svc, size) => {
      if (svc === 'db') throw new TubError(409, 'db is not running: start the tub first');
      calls.push(`terminal ${n} ${svc} ${size.cols}x${size.rows}`);
      // A shell that answers in capitals, and ends on "exit".
      const stream = new Duplex({
        read() {},
        write(chunk: Buffer, _enc, cb) {
          const t = chunk.toString();
          if (t === 'exit' || t === '\x04') this.push(null);
          else this.push(Buffer.from(t.toUpperCase()));
          cb();
        },
        final(cb) {
          this.push(null);
          cb();
        },
      });
      return { stream, resize: async (c, r) => void calls.push(`resize ${c}x${r}`), exitCode: async () => 0 } satisfies ExecSession;
    },
    followLogs: async (n) => {
      const { PassThrough } = await import('node:stream');
      const stream = new PassThrough();
      stream.write(`${n} line 1\n`);
      const t = setInterval(() => stream.write('tick\n'), 20);
      return { stream, stop: () => (clearInterval(t), calls.push(`unfollow ${n}`), stream.end()) };
    },
    power: async (n, want) => (calls.push(`power ${n} ${want}`), { name: n, createdAt: '', services: [{ service: 'web', state: want === 'paused' ? 'paused' : 'running', health: '', exitCode: 0 }] }),
    waitHealthy: async (n, o) => (calls.push(`wait ${n} ${o?.timeoutMs}`), n === 'broken' ? { state: 'failed' as const, service: 'web', reason: 'web keeps restarting', services: [], logs: 'boom\n', ms: 10 } : { state: 'healthy' as const, services: [], ms: 10 }),
    machineStats: async () => ({ machine: { cpus: 8, cpuPercent: null, load: [0, 1, 2], memory: null, disk: null, uptimeSeconds: 10 }, history: { at: [1], cpuPercent: [20], memoryPercent: [35] } }),
    usage: async (name, range = '1h') => ({ range: range as '1h', step: 30_000, at: [1, 2], cpuPercent: [5, 6], memoryBytes: [1e8, 1.1e8], memoryPercent: [null, null], ...(name ? { rxPerSecond: [0, 10], txPerSecond: [0, 5] } : { load: [0.1, 0.2], diskPercent: [40, 40] }) }),
    stats: async (only) => ({ machine: { cpus: 4, cpuPercent: 12.5, load: [0.5, 0.4, 0.3], memory: { totalBytes: 8e9, availableBytes: 4e9 }, disk: { totalBytes: 1e11, freeBytes: 5e10 }, uptimeSeconds: 100 }, tubs: [{ name: only ?? 'notes', containers: 2, cpuPercent: 3.2, memoryBytes: 1.2e8, diskBytes: 5e7 }] }),
    images: async () => ({ images: [{ id: 'abc123def456', bytes: 1000, created: '', why: 'an old build of notes' }], bytes: 1000 }),
    pruneImages: async () => (calls.push('prune'), { removed: ['abc123def456'], bytes: 1000, failed: [] }),
    machineDisks: async () => ({ kind: 'sparse' as const, on: true }),
    setMachineDisks: async (on) => (calls.push(`disks ${on}`), { kind: 'sparse' as const, on }),
    diskInfo: async () => ({ kind: 'sparse' as const, usedBytes: 1000, allocatedBytes: 4096, sizeBytes: 1e11, maxBytes: 1e11, mounted: true, machine: { kind: 'sparse' as const, on: true } }),
    setDisk: async (n, o) => (calls.push(`disk ${n} ${JSON.stringify(o)}`), { kind: o.disk === false ? ('folder' as const) : ('sparse' as const), usedBytes: 1000, machine: { kind: 'sparse' as const, on: true } }),
    limitsInfo: async () => ({ mode: 'off' as const, supported: true, inSlice: false, machine: { cpus: 4, memoryBytes: 8e9 } }),
    setLimits: async (n, input) => {
      calls.push(`limits ${n} ${JSON.stringify(input)}`);
      const b = input as { mode?: string };
      if (b.mode !== 'off' && b.mode !== 'fair' && b.mode !== 'capped') throw new TubError(400, 'mode is off, fair or capped');
      return { mode: b.mode, supported: true, inSlice: b.mode !== 'off', machine: { cpus: 4, memoryBytes: 8e9 }, restarted: false };
    },
    exec: async (n, svc, cmd, o) => {
      calls.push(`exec ${n} ${svc} ${JSON.stringify(cmd)} ${o?.timeoutMs}${o?.stdin ? ` stdin=${o.stdin}` : ''}`);
      return { exitCode: 0, stdout: 'hi\n', stderr: '', ms: 1 };
    },
    addProxy: async (i) => (calls.push(`proxy add ${i.domain} ${i.kind}`), { enabled: true, connect: false, domain: i.domain }),
    updateProxy: async (domain) => ({ enabled: true, connect: false, domain }),
    removeProxy: async (domain) => (calls.push(`proxy remove ${domain}`), { enabled: false, connect: false }),
    proxyConfig: async (domain) => ({ domain, format: 'Caddyfile', text: '' }),
    checkProxy: async (domain) => ({ domain, addresses: [] }),
    terminalCheck: async (_n, svc) => (svc === 'db' ? { ok: false, reason: 'db is not running: start the tub first' } : { ok: true }),
    servicesUsage: async () => ({ tier: 'free', unlimited: false, items: [{ id: 'mesh', label: 'Mesh machines', used: 1, limit: 100 }], source: 'tubd' as const }),
    setMobileConnect: async (on) => (calls.push(`mobile ${on}`), { on, host: 'm-0123456789abcdef0123456789abcdef.tubs.dev', state: on ? ('connecting' as const) : ('off' as const) }),
    mobileStatus: async () => ({ on: false, state: 'off' as const }),
    deployment: async (name) => ({ tub: name, instance: { name: 'tub' }, public_urls: [], services: {}, timezone: 'UTC', changed_at: '2026-11-25T00:00:00Z' }),
    enableTunnel: async (domain, token) => (calls.push(`tunnel on ${domain} ${token ?? 'sign-in'}`), { enabled: true, connect: true, domain }),
    disableTunnel: async () => (calls.push('tunnel off'), { enabled: false, connect: true }),
    pauseTunnel: async (domain, paused) => (calls.push(`tunnel ${domain} ${paused ? 'paused' : 'resumed'}`), { enabled: true, connect: true, domain, dashboardAddress: { name: 'tub', public: true, state: 'waiting' as const } }),
    setMainDomain: async (domain) => (calls.push(`main ${domain}`), { enabled: true, connect: true, domain, dashboardAddress: { name: 'tub', host: `tub.${domain}`, public: true, state: 'reserved' as const } }),
    tunnelLogin: async () => (calls.push('login'), { enabled: false, connect: false, login: { state: 'waiting', url: 'https://dash.cloudflare.com/argotunnel?x' } }),
    tunnelConnect: (returnTo) => (calls.push(`connect ${returnTo}`), { url: 'https://dash.cloudflare.com/oauth2/auth?x' }),
    tunnelConnectFinish: async (code, state) => (calls.push(`finish ${code} ${state}`), { zones: ['example.com'] }),
    testLogin: async (name, o) => (calls.push(`test-login ${name} ${o?.start ?? '-'} ${o?.fresh ?? false}`), { url: 'https://auth.shebang.pro/oauth/test-login?ticket=t', linkExpiresAt: '2026-12-11T00:05:00Z', user: { id: 'u1', email: 'test-1@test-users.shebang.invalid', name: 'Test user', expiresAt: '2026-12-12T00:00:00Z' }, start: `https://notes.example.com${o?.start ?? '/'}` }),
    clerkClaim: async (name) => (calls.push(`claim ${name}`), { claimed: false, claimUrl: 'https://dashboard.clerk.com/apps/claim?token=t' }),
    authProviders: async () => ({ default: 'sherlock', providers: [], usedBy: {} }),
    updateAuthProviders: async (u) => (calls.push(`providers ${u.enabled?.join(',')} default ${u.default} clerk ${u.clerk?.secretKey ?? '-'}`), { default: 'sherlock', providers: [], usedBy: {} }),
    versions: async () => ({ versions: [{ sha: 'a'.repeat(40), short: 'aaaaaaa', at: '2026-11-24T00:00:00Z', message: 'Deployed an upload', by: 'agent', files: ['tub.yaml'] }], version: 'a'.repeat(40) }),
    revert: async (name, ref, by) => (calls.push(`revert ${name} ${ref} ${by}`), { name, created: false, warnings: [], built: [], version: 'b'.repeat(40) }),
    snapshotList: async () => ({ snapshots: [], limits: { maxCount: 10, maxBytes: 2 ** 31, everyHours: 24, own: [] }, bytes: 0, hasData: true }),
    snapshot: async (name, o = {}) => (calls.push(`snapshot ${name} ${o.by} ${o.note ?? '-'}`), { id: 's1', at: '2026-11-24T00:00:00Z', reason: 'manual' as const, bytes: 10 }),
    restoreSnapshot: async (name, id, o = {}) => (calls.push(`restore ${name} ${id} ${o.code ? 'code' : 'data'} ${o.by}`), { restored: id, info: { name, createdAt: '', services: [] } }),
    deleteSnapshot: async (name, id) => void calls.push(`unsnapshot ${name} ${id}`),
    snapshotFile: async (name, id) => {
      const f = path.join(dir, `${id}.zip`);
      await writeFile(f, 'PK snapshot');
      return { file: f, filename: `${name}-${id}.snapshot.zip` };
    },
    setSnapshotLimits: async (name, l) => (calls.push(`limits ${name} ${JSON.stringify(l)}`), { maxCount: 3, maxBytes: 2 ** 31, everyHours: 24, own: ['maxCount' as const] }),
    snapshotDefaults: () => ({ maxCount: 10, maxBytes: 2 ** 31, everyHours: 24 }),
    setSnapshotDefaults: async (l) => (calls.push(`defaults ${JSON.stringify(l)}`), { maxCount: 10, maxBytes: 2 ** 31, everyHours: 24, ...l }),
    setSource: async (name, w, by) => (calls.push(`source ${name} ${w.repo} ${w.branch ?? '-'} ${w.dir || '/'} ${w.publish ?? false} ${by}`), { info: { name, createdAt: '', services: [] } }),
    clearSource: async (name) => (calls.push(`unsource ${name}`), { name, createdAt: '', services: [] }),
    checkSource: async (name, o = {}) => (calls.push(`check ${name} ${o.force ?? false}`), { deployed: false, info: { name, createdAt: '', services: [] } }),
    githubPushed: async (repo, branch) => (calls.push(`pushed ${repo} ${branch}`), ['notes']),
    templateList: async (q) => (calls.push(`templates ${q}`), []),
    template: async (slug) => {
      throw new TubError(404, `there is no template ${slug}`);
    },
    deployTemplate: async (slug, o) => (calls.push(`template ${slug} ${JSON.stringify(o)}`), { name: o?.name ?? slug, created: true, warnings: [], built: [], template: slug }),
    setSourceSettings: async (n) => (calls.push(`source settings ${n}`), { name: n, createdAt: '', services: [] } as never),
    settle: async (_n, r) => r,
    githubPull: async (repo, base) => (calls.push(`pull ${repo} ${base}`), ['notes']),
    previews: async () => ({ settings: { on: true }, previews: [], failed: {} }),
    setPreviews: async (_n, want) => (calls.push(`previews ${JSON.stringify(want)}`), { on: want.on }),
    syncPreviews: async () => ({ deployed: [], removed: [], failed: {} }),
    previewPull: async (n, pr) => (calls.push(`preview ${n} ${pr}`), { name: `${n}-pr${pr}`, deploy: { name: `${n}-pr${pr}`, created: true, warnings: [], built: [] }, warnings: [] }),
    chosenSettle: async (_n, r) => r,
    deployGraph: async (n) => ({ followed: 'main', branches: [{ key: n, name: 'main', main: true, lane: 0, color: 0, state: 'main' }], deploys: [], keepsData: true }),
    branches: async () => ({ branches: [{ name: 'dark', sha: 'c'.repeat(40), at: '2026-12-20T00:00:00Z', subject: 'Dark mode', color: 2 }] }),
    previewBranch: async (n, b, by) => (calls.push(`preview branch ${n} ${b} ${by}`), { name: `${n}-${b}`, deploy: { name: `${n}-${b}`, created: true, warnings: [], built: [] }, warnings: [] }),
    stopBranchPreview: async (n, b) => (calls.push(`stop ${n} ${b}`), { stopped: `${n}-${b}` }),
    publishBuild: async (n, id, o) => (calls.push(`publish ${n} ${id} ${o?.live} ${o?.by}`), { name: n, created: false, warnings: [], built: [] }),
  };
  const gh = {
    hookSecret: 'hook-secret',
    projectStar: async () => ({ connected: false }),
    connected: false,
    status: () => ({ connected: gh.connected, device: true, ...(gh.connected ? { login: 'braven' } : {}) }),
    check: async () => undefined,
    startDevice: async () => (calls.push('gh connect'), { connected: false, device: true, pending: { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: '' } }),
    cancel: () => void calls.push('gh cancel'),
    useToken: async (t: string) => (calls.push(`gh token ${t}`), (gh.connected = true), gh.status()),
    disconnect: async () => (calls.push('gh disconnect'), (gh.connected = false), gh.status()),
    repos: async (q: string) => (calls.push(`gh repos ${q}`), []),
    createRepo: async (name: string, o: { private?: boolean }) => (calls.push(`gh create ${name} ${o.private}`), { fullName: `braven/${name}`, private: o.private ?? true, defaultBranch: 'main', cloneUrl: '', htmlUrl: '', empty: true }),
    branches: async (repo: string) => (calls.push(`gh branches ${repo}`), ['main']),
    verifyHook: (body: Buffer, sig: string | undefined) => sig === `sha256=${createHmac('sha256', gh.hookSecret).update(body).digest('hex')}`,
  };
  let onboarded = false;
  let agents: AgentKeys;
  let settings: InstanceSettings;
  let narrowed = '';
  const db = new DatabaseSync(':memory:');
  const hub = new Hub(new JsonHubHost(), db, { ...HUB_DEFAULTS, publicUrl: 'https://head.test', endpoint: 'hub.test:51820' });

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-api-'));
    auth = new Auth(dir);
    await auth.init();
    agents = new AgentKeys(dir);
    await agents.init();
    settings = new InstanceSettings(dir);
    await settings.init();
    // Most checks below use an agent the owner narrowed to apps and builds (secrets included): what agents could do before 0.36.
    const login = agents.start('narrowed', 'http://localhost');
    await agents.approve(login.userCode, 'narrowed', { groups: ['apps', 'builds'], secrets: true });
    const t = await agents.token(login.deviceCode);
    narrowed = t.ok ? t.key : '';
    assert.ok(narrowed, JSON.stringify(t));
    await hub.agentHello(Buffer.alloc(32, 200).toString('base64'));
    const handler = createHandler({
      meshHead: { hub, machines: async () => false },
      agents,
      settings,
      store,
      registries: {
        list: async () => [{ host: 'ghcr.io', username: 'braven', setAt: '' }],
        set: async (host, username, password) => (calls.push(`registry ${host} ${username} ${password.length}`), { host, username, setAt: '' }),
        remove: async (host) => (calls.push(`unregistry ${host}`), { removed: host }),
      },
      auth,
      web: await WebAssets.load(webDir),
      downloads: new Downloads(),
      instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
      onboarding: { get done() { return onboarded; }, finish: async () => void (onboarded = true) },
      icons: await IconLibrary.load(),
      github: gh,
    });
    server = http.createServer(handler);
    const upgrade = createUpgradeHandler({ store, auth, agents, settings });
    server.on('upgrade', (rq, sock, head) => void upgrade(rq, sock, head));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const req = (method: string, p: string, opts: { body?: unknown; headers?: Record<string, string>; redirect?: RequestRedirect } = {}) =>
    fetch(base + p, {
      method,
      redirect: opts.redirect,
      headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  const key = () => ({ authorization: `Bearer ${narrowed}` });
  /** The instance API key: the default grant, everything but access. */
  const instanceKey = () => ({ authorization: `Bearer ${auth.apiKey}` });
  const owner = (csrf = true) => ({ cookie, ...(csrf ? { 'x-tubd-csrf': '1' } : {}) });

  it('serves the dashboard with a strict content security policy', async () => {
    const r = await req('GET', '/');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /text\/html/);
    assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(await r.text(), /<script type="module" src="\/app.js">/);
    assert.equal((await req('GET', '/app.js')).status, 200);
    assert.equal((await req('GET', '/tsconfig.json')).status, 401, 'only dashboard file types are served');
  });

  it('every form pattern compiles the way browsers compile it (v flag)', async () => {
    const src = await readFile(path.join(webDir, 'app.js'), 'utf8');
    const patterns = [...src.matchAll(/pattern: '((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\\\/g, '\\'));
    assert.ok(patterns.length >= 3);
    for (const p of patterns) assert.doesNotThrow(() => new RegExp(`^(?:${p})$`, 'v'), p);
  });

  it('refuses anonymous and wrong-key calls', async () => {
    assert.equal((await req('GET', '/v1/tubs')).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: { authorization: 'Bearer tubd_wrong' } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: key() })).status, 200);
  });

  it('agents need no CSRF header, but cannot use owner-only routes', async () => {
    assert.equal((await req('POST', '/v1/tubs/notes/start', { headers: key() })).status, 200);
    assert.deepEqual(calls.splice(0), ['start notes']);
    assert.equal((await req('GET', '/v1/api-key', { headers: key() })).status, 403);
    assert.equal((await req('POST', '/v1/api-key/rotate', { headers: key() })).status, 403);
  });

  it('by default agents do everything but access: no asking for settings, builds or keys', async () => {
    assert.equal((await req('GET', '/v1/api-key', { headers: instanceKey() })).status, 200, 'the API key is a setting now');
    assert.equal((await req('PUT', '/v1/snapshots/defaults', { headers: instanceKey(), body: { maxCount: 5 } })).status, 200);
    assert.equal((await req('PUT', '/v1/auth-providers', { headers: instanceKey(), body: { enabled: ['shebang'], default: 'shebang' } })).status, 200);
    assert.equal((await req('GET', '/v1/agent-login/pending', { headers: instanceKey() })).status, 403, 'approving agents is access');
    assert.equal((await req('PUT', '/v1/access', { headers: instanceKey(), body: { mode: 'full' } })).status, 403, 'so is the access mode');
    assert.equal((await req('POST', '/v1/owner/password', { headers: instanceKey(), body: { current: 'x', next: 'y' } })).status, 403, "and the owner's own sign-in");
    assert.deepEqual(calls.splice(0), ['defaults {"maxCount":5}', 'providers shebang default shebang clerk -']);
  });

  it('setup needs the CSRF header, then signs the owner in', async () => {
    assert.deepEqual(await (await req('GET', '/v1/setup')).json(), { needed: true, methods: { password: false, sherlock: false }, shebang: false });
    const body = { username: 'braven', password: PW };
    assert.equal((await req('POST', '/v1/setup', { body })).status, 403, 'no CSRF header');
    const r = await req('POST', '/v1/setup', { body, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(r.status, 200);
    const set = r.headers.get('set-cookie') ?? '';
    assert.match(set, /^tubd_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    cookie = set.split(';')[0];
    // Once set up, the sign-in page shows the instance's name.
    assert.deepEqual(await (await req('GET', '/v1/setup')).json(), { needed: false, methods: { password: true, sherlock: false }, shebang: false, name: settings.name });
    assert.equal((await req('POST', '/v1/setup', { body, headers: { 'x-tubd-csrf': '1' } })).status, 409);
  });

  it('a native renewal needs the owner cookie and CSRF header and never returns the credential', async () => {
    const renew = (headers: Record<string, string>) => req('POST', '/v1/session/renew', { headers });
    assert.equal((await renew({ 'x-tubd-csrf': '1' })).status, 401);
    assert.equal((await renew(owner(false))).status, 403);
    assert.equal((await renew(key())).status, 403);
    assert.equal((await renew(instanceKey())).status, 403);
    assert.equal((await renew({ ...owner(), origin: base })).status, 403);
    const response = await renew(owner());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    const result = await response.json() as { seconds: number };
    assert.deepEqual(Object.keys(result), ['seconds']);
    assert(result.seconds <= 30 * 86400 && result.seconds > 29 * 86400);
  });

  it('accepts only a host-bound session on tubs.dev dashboards', async () => {
    const relay = (method: string, session = '') => new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.request(base + '/v1/session', { method, headers: {
        host: 'home.tubs.dev', 'x-forwarded-proto': 'https', 'x-tubd-csrf': '1', cookie: session, 'content-type': 'application/json',
      } }, res => { res.resume(); resolve(res); });
      request.on('error', reject);
      request.end(method === 'POST' ? JSON.stringify({ username: 'braven', password: PW }) : undefined);
    });
    const fresh = await relay('POST');
    const set = fresh.headers['set-cookie']![0];
    assert.match(set, /^__Host-tubd_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
    assert.equal((await relay('GET', set.split(';')[0])).statusCode, 200);
    assert.equal((await relay('GET', cookie)).statusCode, 401);
  });

  it('the owner session works, and changes need the CSRF header', async () => {
    assert.deepEqual(await (await req('GET', '/v1/session', { headers: owner(false) })).json(), { kind: 'owner', username: 'braven', methods: { password: true, sherlock: false }, access: 'scoped' });
    assert.equal((await req('GET', '/v1/tubs', { headers: owner(false) })).status, 200, 'reads need no header');
    assert.equal((await req('POST', '/v1/tubs/notes/stop', { headers: owner(false) })).status, 403);
    assert.equal((await req('DELETE', '/v1/tubs/notes?confirm=notes', { headers: owner(false) })).status, 403);
    assert.deepEqual(calls, []);
    assert.equal((await req('POST', '/v1/tubs/notes/stop', { headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['stop notes']);
  });

  it('the owner sees which restarts wait and finishes them with one call; agents may not', async () => {
    const r = await req('GET', '/v1/updates?waiting=true', { headers: owner(false) });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { version: 'test', online: false, waiting: [{ part: 'gateway', tubs: ['notes'] }], restarts: { running: false } });
    assert.deepEqual(await (await req('GET', '/v1/updates', { headers: owner(false) })).json(), { version: 'test', online: false, restarts: { running: false } });
    calls.length = 0;
    for (const headers of [key(), instanceKey(), owner(false)]) assert.equal((await req('POST', '/v1/updates/finish', { headers })).status, 403);
    assert.deepEqual(calls.splice(0), []);
    const done = await req('POST', '/v1/updates/finish', { headers: owner() });
    assert.equal(done.status, 200);
    assert.deepEqual(await done.json(), { started: true });
    assert.deepEqual(calls.splice(0), ['finish restarts {"wait":false}']);
    assert.equal((await req('POST', '/v1/updates/finish', { headers: owner(), body: { tubs: ['notes'] } })).status, 200);
    assert.equal((await req('POST', '/v1/updates/finish', { headers: owner(), body: { tubs: 'notes' } })).status, 400);
    assert.deepEqual(calls.splice(0), ['finish restarts {"wait":false,"shown":["notes"]}']);
  });

  it('routes hosted network edits through the same owner and CSRF checks', async () => {
    const base = '/v1/mesh/hosted';
    const get = await req('GET', base + '/hub', { headers: owner() });
    assert.equal(get.status, 200);
    assert.deepEqual(await get.json(), { nodes: [{ kind: 'device', hostname: 'notes-tub', deviceType: 'tub', localTub: 'notes', look: { icon: 'book' } }] });
    const body = { network: 'studio' };
    for (const headers of [owner(false), key()]) assert.equal((await req('PUT', base + '/nodes/n1', { headers, body })).status, 403);
    assert.equal((await req('PUT', base + '/nodes/n1', { headers: owner(), body })).status, 200);
    assert.equal((await req('GET', base + '/flows?limit=3', { headers: owner() })).status, 200);
    assert.equal((await req('GET', base + '/keys', { headers: owner() })).status, 404);
    assert.deepEqual(calls.splice(0), ['hosted GET  undefined', 'hosted PATCH /nodes/n1 {"network":"studio"}', 'hosted GET /flows?limit=3 undefined']);
  });

  it('the network center on an own head uses settings permissions and owner CSRF', async () => {
    const path = '/v1/mesh/head';
    assert.match(await (await req('GET', '/mesh/index.html')).text(), /data-tubd/);
    const change = (method: string, p: string, body?: unknown) => req(method, path + p, { headers: owner(), body });
    assert.equal((await change('PUT', '/networks/tubs', {})).status, 200);
    const paint = (color: string | null) => change('PUT', '/networks/tubs', { color });
    assert.equal((await paint('invalid')).status, 400);
    assert.equal((await (await paint('#aabbcc')).json() as { color: string }).color, '#aabbcc');
    assert.equal((await (await paint(null)).json() as { color?: string }).color, undefined);
    const body = { from: 'default', to: 'tubs', bothWays: true, viaHub: true, ports: ['443/tcp'] };
    for (const headers of [owner(false), key()]) {
      assert.equal((await req('POST', path + '/rules', { headers, body })).status, 403);
    }
    assert.equal((await change('POST', '/rules', body)).status, 200);
    const positions = { 'net:tubs': { x: 120, y: 120 } };
    assert.deepEqual(await (await change('PUT', '/layout', { positions })).json(), { positions });
    const view = await (await change('GET', '/hub')).json() as { rules: { id: string; from: string }[] };
    assert.deepEqual(view.rules.map(r => r.from), ['default', 'tubs']);
    assert.deepEqual(view.rules.map((r: { id: string; viaHub?: boolean }) => r.viaHub), [true, true]);
    const route = '/rules/' + view.rules[0]!.id + '/route';
    assert.equal((await change('PUT', route, { viaHub: true })).status, 200);
    const routed = await (await change('GET', '/hub')).json() as { rules: { viaHub?: boolean }[] };
    assert.deepEqual(routed.rules.map(r => r.viaHub), [true, true]);
    assert.equal((await change('PUT', route, { viaHub: false })).status, 200);
    const pair = { ports: ['53/udp'], previousPorts: body.ports, reverseId: view.rules[1]!.id,
      previousReversePorts: body.ports, reversePorts: ['53/udp'] };
    const first = '/rules/' + view.rules[0]!.id;
    assert.equal((await change('PUT', first, { ...pair, previousReversePorts: ['1'] })).status, 409);
    assert.equal((await change('PUT', first, { ...pair, reversePorts: ['bad'] })).status, 400);
    assert.equal((await change('PUT', first, pair)).status, 200);
    const edited = await (await change('GET', '/hub')).json() as { rules: { ports: string[] }[] };
    assert.deepEqual(edited.rules.map(r => r.ports), [['53/udp'], ['53/udp']]);
    const update = { ports: ['22/tcp'], previousPorts: pair.ports };
    assert.equal((await change('PUT', '/rules/' + view.rules[0]!.id, update)).status, 200);
    assert.equal((await change('PUT', '/rules/' + view.rules[0]!.id, update)).status, 409);
    assert.equal((await change('DELETE', '/rules/' + view.rules[0]!.id)).status, 200);
    const c = await (await change('POST', '/codes', { deviceType: 'external', name: 'laptop' })).json() as { code: string };
    await hub.join({ code: c.code, publicKey: Buffer.alloc(32, 1).toString('base64') }, '127.0.0.1');
    const result = await change('PUT', '/nodes/laptop', { network: 'tubs' });
    assert.equal((await result.json() as { deviceType: string }).deviceType, 'external');
    const legacy = await (await change('POST', '/codes', { name: 'notes-tub' })).json() as { code: string };
    await hub.join({ code: legacy.code, hostname: 'notes-tub', publicKey: Buffer.alloc(32, 2).toString('base64') }, '127.0.0.1');
    const inventory = await (await change('GET', '/hub')).json() as { nodes: { name: string; deviceType?: string; look?: { icon?: string } }[] };
    assert.equal(inventory.nodes.find(n => n.name === 'notes-tub')?.deviceType, 'tub');
    assert.equal(inventory.nodes.find(n => n.name === 'notes-tub')?.look?.icon, 'book');
    assert.equal(inventory.nodes.find(n => n.name === 'laptop')?.deviceType, 'external');
    assert.equal((await change('PUT', '/nodes/laptop', { deviceType: null })).status, 200);
  });

  it('the owner can read and rotate the API key', async () => {
    const { key: k1 } = await (await req('GET', '/v1/api-key', { headers: owner() })).json();
    assert.equal(k1, auth.apiKey);
    const { key: k2 } = await (await req('POST', '/v1/api-key/rotate', { headers: owner() })).json();
    assert.notEqual(k2, k1);
    assert.equal((await req('GET', '/v1/tubs', { headers: { authorization: `Bearer ${k1}` } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: { authorization: `Bearer ${k2}` } })).status, 200);
  });

  it('export with download gives a one-time link that needs no auth', async () => {
    const r = await req('POST', '/v1/tubs/notes/export', { body: { download: true }, headers: owner() });
    const { url, filename } = await r.json();
    assert.equal(filename, 'notes.tub.zip');
    assert.match(url, /^\/v1\/downloads\/[A-Za-z0-9_-]+$/);
    const d = await req('GET', url);
    assert.equal(d.status, 200);
    assert.match(d.headers.get('content-disposition') ?? '', /attachment; filename="notes.tub.zip"/);
    assert.equal(await d.text(), 'PK fake zip');
    assert.equal((await req('GET', url)).status, 404, 'a link works once');
  });

  it('a one-time download file is deleted after it is fetched', async () => {
    const downloads = new Downloads();
    const f = path.join(dir, 'x.zip');
    await writeFile(f, 'x');
    const token = downloads.add(f, 'x.zip');
    assert.equal(downloads.take(token)?.file, f);
    assert.equal(downloads.take(token), undefined);
    await stat(f); // the caller deletes it, not take()
  });

  it('expired download links delete their file', { timeout: 60_000 }, async () => {
    const downloads = new Downloads(20);
    const f = path.join(dir, 'y.zip');
    await writeFile(f, 'y');
    const token = downloads.add(f, 'y.zip');
    while (await stat(f).then(() => true, () => false)) await new Promise((r) => setTimeout(r, 10));
    assert.equal(downloads.take(token), undefined);
  });

  it('wrong passwords are refused and signing out ends the session', async () => {
    const bad = await req('POST', '/v1/session', { body: { username: 'braven', password: 'nope nope nope' }, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(bad.status, 401);
    const ok = await req('POST', '/v1/session', { body: { username: 'braven', password: PW }, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(ok.status, 200);
    const second = (ok.headers.get('set-cookie') ?? '').split(';')[0];
    const out = await req('DELETE', '/v1/session', { headers: { cookie: second, 'x-tubd-csrf': '1' } });
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal((await req('POST', '/v1/session/renew', { headers: { ...owner(), cookie: second } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: { cookie: second } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: { cookie } })).status, 200, 'the first session is unaffected');
  });

  it('external addresses are recorded and forgotten; files are listed, read and saved', async () => {
    const r = await req('POST', '/v1/tubs/notes/external', { headers: key(), body: { url: 'https://notes.example.org', via: 'Nginx Proxy Manager' } });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).external, [{ url: 'https://notes.example.org', service: 'app' }]);
    assert.equal((await req('POST', '/v1/tubs/notes/external', { headers: key(), body: {} })).status, 400);
    assert.equal((await req('DELETE', '/v1/tubs/notes/external', { headers: key() })).status, 400);
    assert.equal((await req('DELETE', '/v1/tubs/notes/external?url=notes.example.org', { headers: key() })).status, 200);
    assert.equal((await (await req('GET', '/v1/tubs/notes/files?path=', { headers: key() })).json()).entries[0].name, 'compose.yaml');
    assert.equal((await (await req('GET', '/v1/tubs/notes/file?path=compose.yaml', { headers: key() })).json()).text, 'a: 1');
    assert.equal((await req('PUT', '/v1/tubs/notes/file?path=compose.yaml', { headers: key(), body: {} })).status, 400);
    const saved = await req('PUT', '/v1/tubs/notes/file?path=conf/app.yaml', { headers: owner(), body: { text: 'a: 2', mtime: 'm1' } });
    assert.equal((await saved.json()).mtime, 'm2');
    assert.equal((await req('PUT', '/v1/tubs/notes/file?path=conf/app.yaml', { headers: owner(false), body: { text: 'a: 2' } })).status, 403, 'a page elsewhere cannot edit files');
    assert.equal((await req('PUT', '/v1/tubs/notes/env', { headers: key(), body: { values: { SMTP_HOST: 'mail', OLD: null, PORT: 25 }, apply: true } })).status, 200);
    assert.equal((await req('PUT', '/v1/tubs/notes/env', { headers: key(), body: { values: {} } })).status, 400);
    assert.equal((await (await req('POST', '/v1/tubs/notes/tasks/digest/run', { headers: key() })).json()).output, 'done');
    assert.equal((await req('PUT', '/v1/tubs/notes/tasks/digest', { headers: key(), body: { on: false } })).status, 200);
    assert.equal((await req('PUT', '/v1/tubs/notes/env', { headers: key(), body: { values: { A: { b: 1 } } } })).status, 400);
    assert.deepEqual(calls.splice(0), ['external notes https://notes.example.org Nginx Proxy Manager -', 'unexternal notes notes.example.org', 'save notes conf/app.yaml a: 2 m1', 'env notes {"SMTP_HOST":"mail","OLD":null,"PORT":"25"} apply', 'task notes digest agent', 'task notes digest off']);
  });

  it('only the owner answers the Shebang services agreement; the instance reports it', async () => {
    assert.equal((await req('PUT','/v1/services/toggle',{headers:key(),body:{service:'email',enabled:false}})).status,403);
    assert.equal((await req('PUT','/v1/services/toggle',{headers:owner(),body:{service:'bogus',enabled:false}})).status,400);
    assert.equal((await req('PUT','/v1/services/toggle',{headers:owner(),body:{service:'email',enabled:false}})).status,200);
    assert.equal((await req('PUT', '/v1/services/consent', { headers: key(), body: { agreed: true } })).status, 403);
    assert.equal((await req('PUT', '/v1/services/consent', { headers: owner(false), body: { agreed: true } })).status, 403);
    assert.equal((await req('PUT', '/v1/services/consent', { headers: owner(), body: { agreed: 'yes' } })).status, 400);
    assert.deepEqual((await (await req('GET', '/v1/instance', { headers: key() })).json()).services, {});
    assert.equal((await req('PUT', '/v1/services/consent', { headers: owner(), body: { agreed: true } })).status, 200);
    assert.deepEqual((await (await req('GET', '/v1/instance', { headers: key() })).json()).services, { agreed: true });
    const stale = await req('PUT', '/v1/services/consent', { headers: owner(), body: { agreed: true, terms: '2026-01-01' } });
    assert.equal(stale.status, 409, 'a page from before the terms changed');
    assert.match((await stale.json()).error, /Reload/);
    assert.equal((await req('PUT', '/v1/services/consent', { headers: owner(), body: { agreed: true, terms: termsVersion } })).status, 200);
    assert.deepEqual(calls.splice(0), ['consent true', `consent true ${termsVersion}`]);
  });

  it('an address can be paused and resumed', async () => {
    const r = await req('POST', '/v1/tubs/notes/addresses/notes-v2/pause', { headers: key() });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).paused, ['notes-v2.example.com']);
    assert.equal((await req('POST', '/v1/tubs/notes/addresses/notes-v2/resume', { headers: key() })).status, 200);
    const moved = await req('POST', '/v1/tubs/notes/addresses/notes-v2/move', { body: { to: 'photos' }, headers: key() });
    assert.equal(moved.status, 200);
    assert.equal((await moved.json()).to.name, 'photos');
    assert.equal(calls.at(-1), 'move notes notes-v2 photos -');
    assert.equal((await req('POST', '/v1/tubs/notes/addresses/notes-v2/move', { body: {}, headers: key() })).status, 400, 'to is required');
    assert.ok(calls.includes('pause notes notes-v2') && calls.includes('resume notes notes-v2'));
    assert.equal((await req('POST', '/v1/tubs/notes/pause', { headers: key() })).status, 200);
    assert.equal((await req('POST', '/v1/tubs/notes/resume', { headers: key() })).status, 200);
    assert.ok(calls.includes('pause tub notes') && calls.includes('resume tub notes'));
    calls.length = 0;
  });

  it('shares the instance icon across sessions, with a protected image and a reset to the hat', async () => {
    const path = '/v1/instance/icon';
    const profile = async () => (await (await req('GET', '/v1/instance', { headers: key() })).json()).profile;
    assert.equal(await profile(), undefined);
    const body = { icon: 'rocket', color: '#3ddc97' };
    assert.equal((await req('PUT', path, { headers: key(), body })).status, 403);
    assert.equal((await req('PUT', path, { headers: owner(), body })).status, 200);
    assert.deepEqual(await profile(), body);
    for (const invalid of [{ icon: '../file' }, { icon: 'rocket', color: 'no' }]) {
      assert.equal((await req('PUT', path, { headers: owner(), body: invalid })).status, 400);
    }
    const image = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    const upload = (data: string, type = 'image/svg+xml') => fetch(base + path, {
      method: 'PUT', body: data, headers: { ...owner(), 'content-type': type },
    });
    assert.equal((await upload(image, 'image/gif')).status, 415);
    assert.equal((await upload('')).status, 400);
    assert.equal((await upload('a'.repeat(512 * 1024 + 1))).status, 413);
    assert.deepEqual(await profile(), body);
    assert.equal((await upload(image)).status, 200);
    const info = await profile();
    assert.deepEqual(Object.keys(info), ['iconUrl']);
    assert.match(info.iconUrl, /^\/v1\/instance\/icon\?v=/);
    assert.equal((await req('GET', info.iconUrl)).status, 401);
    const res = await req('GET', info.iconUrl, { headers: owner(false) });
    assert.match(res.headers.get('content-security-policy')!, /sandbox/);
    assert.equal(await res.text(), image);
    const again = new InstanceSettings(dir);
    await again.init();
    assert.deepEqual(again.profile, settings.profile);
    assert.equal((await req('DELETE', path, { headers: owner() })).status, 200);
    assert.equal(await profile(), undefined);
    assert.equal((await req('GET', path, { headers: owner(false) })).status, 404);
  });

  it('serves the icon library, and takes a tub\'s icon as a name, a colour or an image', async () => {
    assert.equal((await req('GET', '/v1/icons')).status, 401, 'the library is for signed-in callers');
    const lib = await (await req('GET', '/v1/icons', { headers: key() })).json();
    assert.equal(lib.library, 'lucide');
    assert.ok(lib.names.includes('rocket') && lib.names.length > 1000);
    const svg = await req('GET', '/v1/icons/rocket.svg', { headers: key() });
    assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
    assert.match(await svg.text(), /<svg/);
    assert.equal((await req('GET', '/v1/icons/no-such-icon.svg', { headers: key() })).status, 404);

    assert.equal((await req('PUT', '/v1/tubs/notes/icon', { body: { icon: 'rocket', color: '#FF5A36' }, headers: key() })).status, 200);
    assert.ok(calls.includes('look notes rocket #FF5A36 -'));
    const up = await fetch(base + '/v1/tubs/notes/icon', { method: 'PUT', headers: { ...key(), 'content-type': 'image/png' }, body: Buffer.from('fakepng') });
    assert.equal(up.status, 200);
    assert.ok(calls.includes('look notes undefined undefined image/png:7'));
    const big = await fetch(base + '/v1/tubs/notes/icon', { method: 'PUT', headers: { ...key(), 'content-type': 'image/png' }, body: Buffer.alloc(600 * 1024) });
    assert.equal(big.status, 413);
    assert.equal((await req('DELETE', '/v1/tubs/notes/icon', { headers: key() })).status, 200);
    assert.ok(calls.includes('look notes null null -'));

    // A tub's own SVG can carry script: it is served so that it can never run.
    const own = await req('GET', '/v1/tubs/notes/icon', { headers: key() });
    assert.equal(own.status, 200);
    assert.match(own.headers.get('content-security-policy') ?? '', /default-src 'none'.*sandbox/);
    assert.equal(own.headers.get('x-content-type-options'), 'nosniff');
    calls.length = 0;
  });

  it('agents can publish tubs, but only the owner can set up the tunnel', async () => {
    assert.deepEqual(await (await req('GET', '/v1/tunnel', { headers: key() })).json(), { enabled: false, connect: true, dashboardAddress: { name: 'tub', public: true, state: 'waiting' } });
    const r = await req('PUT', '/v1/tubs/notes/domain', { body: { label: 'my-notes' }, headers: key() });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).domain, 'my-notes.example.com');
    const more = await req('POST', '/v1/tubs/notes/addresses', { body: { label: 'notes-v2' }, headers: key() });
    assert.equal(more.status, 200);
    assert.deepEqual((await more.json()).publics[0].addresses, ['notes.example.com', 'notes-v2.example.com']);
    assert.equal((await req('DELETE', '/v1/tubs/notes/addresses/notes-v2', { headers: key() })).status, 200);
    assert.equal((await req('POST', '/v1/tubs/notes/addresses', { body: {}, headers: key() })).status, 400, 'a label is required');
    assert.equal((await req('DELETE', '/v1/tubs/notes/domain', { headers: key() })).status, 200);
    const body = { domain: 'example.com', token: 'cf-token' };
    assert.equal((await req('PUT', '/v1/tunnel', { body, headers: key() })).status, 403);
    assert.equal((await req('DELETE', '/v1/tunnel', { headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/tunnel', { body, headers: owner(false) })).status, 403, 'no CSRF header');
    assert.equal((await req('PUT', '/v1/tunnel', { body, headers: owner() })).status, 200);
    assert.equal((await req('DELETE', '/v1/tunnel', { headers: owner() })).status, 200);
    assert.equal((await req('PUT', '/v1/tunnel/main', { body: { domain: 'example.org' }, headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/tunnel/pause', { body: { domain: 'example.org', paused: true }, headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/tunnel/pause', { body: { domain: 'example.org', paused: true }, headers: owner() })).status, 200);
    const main = await req('PUT', '/v1/tunnel/main', { body: { domain: 'example.org' }, headers: owner() });
    assert.equal(main.status, 200);
    assert.equal((await main.json()).dashboardAddress.host, 'tub.example.org', 'the answer says where the dashboard moved');
    assert.deepEqual(calls.splice(0), ['domain notes my-notes', 'address notes notes-v2', 'unaddress notes notes-v2', 'private notes', 'tunnel on example.com cf-token', 'tunnel off', 'tunnel example.org paused', 'main example.org']);
  });

  it('only the owner signs in to Cloudflare, or claims a Clerk app', async () => {
    const routes: [string, string, unknown?][] = [
      ['POST', '/v1/tunnel/login'],
      ['POST', '/v1/tunnel/connect', { returnTo: 'http://192.168.1.5:7070' }],
      ['POST', '/v1/tunnel/connect/finish', { code: 'c', state: 's' }],
      ['POST', '/v1/tubs/notes/clerk-claim'],
    ];
    for (const [method, p, body] of routes) {
      assert.equal((await req(method, p, { body, headers: key() })).status, 403, `${method} ${p} with the API key`);
      if (method !== 'GET') assert.equal((await req(method, p, { body, headers: owner(false) })).status, 403, `${method} ${p} without CSRF`);
    }
    assert.equal(calls.length, 0);
    const res = await Promise.all(routes.map(([method, p, body]) => req(method, p, { body, headers: owner() }).then((r) => r.json())));
    assert.equal(res[0].login.url, 'https://dash.cloudflare.com/argotunnel?x');
    assert.deepEqual(res[2], { zones: ['example.com'] });
    assert.equal(res[3].claimUrl, 'https://dashboard.clerk.com/apps/claim?token=t');
    assert.equal((await req('PUT', '/v1/tunnel', { body: { domain: 'example.com' }, headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0).sort(), ['claim notes', 'connect http://192.168.1.5:7070', 'finish c s', 'login', 'tunnel on example.com sign-in']);
  });

  it('agents read sign-in providers; only the owner connects them and finishes onboarding', async () => {
    assert.equal((await req('GET', '/v1/auth-providers', { headers: key() })).status, 200);
    const body = { enabled: ['sherlock', 'clerk'], default: 'clerk', clerk: { publishableKey: 'pk', secretKey: 'sk_test_x' } };
    assert.equal((await req('PUT', '/v1/auth-providers', { body, headers: key() })).status, 403);
    assert.equal((await req('POST', '/v1/onboarding', { headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/auth-providers', { body, headers: owner(false) })).status, 403, 'no CSRF header');
    assert.equal((await (await req('GET', '/v1/instance', { headers: owner() })).json()).onboarded, false);
    assert.equal((await req('PUT', '/v1/auth-providers', { body, headers: owner() })).status, 200);
    assert.equal((await req('POST', '/v1/onboarding', { headers: owner() })).status, 200);
    assert.equal((await (await req('GET', '/v1/instance', { headers: owner() })).json()).onboarded, true);
    assert.deepEqual(calls.splice(0), ['providers sherlock,clerk default clerk clerk sk_test_x']);
  });

  it('counts sign-in failures per visitor behind cloudflared, and only trusts its header from cloudflared', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-proxy-'));
    const a = new Auth(d);
    await a.init();
    await a.setup('owner', PW);
    let proxy = '127.0.0.1';
    const srv = http.createServer(
      createHandler({
        store,
        auth: a,
        web: await WebAssets.load(webDir),
        downloads: new Downloads(),
        instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
        onboarding: { done: true, finish: async () => undefined },
        trustedProxy: async () => proxy,
      }),
    );
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/session`;
    const login = (from: string, password = 'wrong password') =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1', 'cf-connecting-ip': from },
        body: JSON.stringify({ username: 'owner', password }),
      }).then((r) => r.status);
    try {
      for (let i = 0; i < 10; i++) assert.equal(await login('203.0.113.7'), 401);
      assert.equal(await login('203.0.113.7'), 429, 'the attacker is locked out');
      assert.equal(await login('198.51.100.2', PW), 200, 'the owner, elsewhere, is not');
      proxy = '10.9.9.9'; // requests no longer come from the trusted proxy: the header means nothing
      assert.equal(await login('198.51.100.3'), 401);
      for (let i = 0; i < 10; i++) await login(`198.51.100.${10 + i}`);
      assert.equal(await login('198.51.100.99', PW), 429, 'spoofed addresses all count as the one real sender');
    } finally {
      srv.close();
      await rm(d, { recursive: true, force: true });
    }
  });

  it('agents read history and revert; snapshots are taken, listed, restored, downloaded and limited', async () => {
    const h = await (await req('GET', '/v1/tubs/notes/history', { headers: key() })).json();
    assert.equal(h.versions[0].message, 'Deployed an upload');
    assert.equal((await req('POST', '/v1/tubs/notes/revert', { headers: key(), body: {} })).status, 400);
    assert.equal((await req('POST', '/v1/tubs/notes/revert', { headers: key(), body: { version: 'abc1234' } })).status, 200);
    assert.equal((await req('POST', '/v1/tubs/notes/snapshots', { headers: owner(), body: { note: 'before the upgrade' } })).status, 200);
    assert.equal((await req('GET', '/v1/tubs/notes/snapshots', { headers: key() })).status, 200);
    assert.equal((await req('POST', '/v1/tubs/notes/snapshots/s1/restore', { headers: key(), body: { code: true } })).status, 200);
    assert.equal((await req('PUT', '/v1/tubs/notes/snapshots/limits', { headers: key(), body: { maxCount: 3, maxBytes: null } })).status, 200);
    const dl = await req('GET', '/v1/tubs/notes/snapshots/s1/download', { headers: key() });
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-disposition') ?? '', /notes-s1\.snapshot\.zip/);
    assert.equal(await dl.text(), 'PK snapshot');
    assert.equal((await req('DELETE', '/v1/tubs/notes/snapshots/s1', { headers: key() })).status, 200);
    assert.deepEqual(calls.splice(0), [
      'revert notes abc1234 agent',
      'snapshot notes owner before the upgrade',
      'restore notes s1 code agent',
      'limits notes {"maxCount":3,"maxBytes":null}',
      'unsnapshot notes s1',
    ]);
    assert.equal((await req('PUT', '/v1/snapshots/defaults', { headers: key(), body: { maxCount: 5 } })).status, 403, 'instance defaults are the owner\'s');
    assert.equal((await req('PUT', '/v1/snapshots/defaults', { headers: owner(), body: { maxCount: 5 } })).status, 200);
    assert.deepEqual(calls.splice(0), ['defaults {"maxCount":5}']);
  });

  it('agents create repos and connect tubs to GitHub; only the owner connects the account', async () => {
    assert.equal((await req('POST', '/v1/github/connect', { headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/github/token', { headers: key(), body: { token: 't' } })).status, 403);
    assert.equal((await (await req('POST', '/v1/github/connect', { headers: owner() })).json()).pending.userCode, 'ABCD-1234');
    assert.equal((await req('DELETE', '/v1/github/connect', { headers: owner() })).status, 200);
    assert.equal((await (await req('PUT', '/v1/github/token', { headers: owner(), body: { token: 'ghp_x' } })).json()).login, 'braven');
    assert.equal((await (await req('GET', '/v1/github', { headers: key() })).json()).connected, true);
    assert.equal((await req('POST', '/v1/github/repos', { headers: key(), body: { name: 'notes' } })).status, 200);
    assert.equal((await req('GET', '/v1/github/repos/braven/notes/branches', { headers: key() })).status, 200);
    assert.equal((await req('PUT', '/v1/tubs/notes/source', { headers: key(), body: { repo: 'braven/notes', dir: 'apps/notes' } })).status, 200);
    assert.equal((await req('POST', '/v1/tubs/notes/source/check', { headers: key(), body: { force: true } })).status, 200);
    assert.equal((await req('DELETE', '/v1/tubs/notes/source', { headers: key() })).status, 200);
    assert.equal((await req('DELETE', '/v1/github', { headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), [
      'gh connect', 'gh cancel', 'gh token ghp_x', 'gh create notes true', 'gh branches braven/notes',
      'source notes braven/notes - apps/notes false agent', 'check notes true', 'unsource notes', 'gh disconnect',
    ]);
  });

  it('deploys from a hook only with its token, without a session or CSRF header', async () => {
    calls.splice(0);
    const post = (p: string, headers: Record<string, string> = {}) => fetch(base + p, { method: 'POST', headers });
    assert.equal((await post('/v1/hooks/deploy/notes')).status, 401, 'no token');
    assert.equal((await post('/v1/hooks/deploy/notes', { authorization: 'Bearer tubh_bad' })).status, 401, 'wrong token');
    assert.equal((await post('/v1/hooks/deploy/notes?token=tubh_bad')).status, 401);
    assert.deepEqual(calls.splice(0), []);
    const r = await post('/v1/hooks/deploy/notes', { authorization: 'Bearer tubh_good' });
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { accepted: true });
    assert.equal((await post('/v1/hooks/deploy/notes?token=tubh_good&wait=1')).status, 200, 'the token in the query, waiting');
    assert.deepEqual(calls.splice(0), ['run hook notes', 'run hook notes']);
    assert.equal((await fetch(base + '/v1/hooks/deploy/notes', { headers: { authorization: 'Bearer tubh_good' } })).status, 401, 'only POST: a GET is an ordinary API call with a wrong key');
  });

  it('redeploys, makes deploy hooks and keeps registry logins through the API', async () => {
    calls.splice(0);
    assert.equal((await req('POST', '/v1/tubs/notes/redeploy', { headers: key(), body: { noCache: true } })).status, 200);
    const hook = await req('POST', '/v1/tubs/notes/hook', { headers: key() });
    assert.equal(hook.status, 200);
    assert.equal(((await hook.json()) as { path: string }).path, '/v1/hooks/deploy/notes');
    assert.equal((await req('DELETE', '/v1/tubs/notes/hook', { headers: key() })).status, 200);
    assert.deepEqual(((await (await req('GET', '/v1/registries', { headers: key() })).json()) as { registries: unknown[] }).registries, [{ host: 'ghcr.io', username: 'braven', setAt: '' }]);
    assert.equal((await req('PUT', '/v1/registries', { headers: owner(), body: { host: 'ghcr.io', username: 'braven', password: 'ghp_secret' } })).status, 200);
    assert.equal((await req('DELETE', '/v1/registries/ghcr.io', { headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['redeploy notes nocache', 'hook notes', 'unhook notes', 'registry ghcr.io braven 10', 'unregistry ghcr.io']);
  });

  it('takes GitHub pushes only when signed with the webhook secret, without a session or CSRF header', async () => {
    const body = JSON.stringify({ ref: 'refs/heads/main', repository: { full_name: 'braven/notes' } });
    const sig = `sha256=${createHmac('sha256', gh.hookSecret).update(body).digest('hex')}`;
    const post = (signature: string, event = 'push') =>
      fetch(base + '/v1/github/webhook', { method: 'POST', headers: { 'x-github-event': event, 'x-hub-signature-256': signature, 'content-type': 'application/json' }, body });
    assert.equal((await post('sha256=00')).status, 401);
    assert.deepEqual(calls.splice(0), []);
    const r = await post(sig);
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { checking: ['notes'] });
    assert.equal((await post(sig, 'ping')).status, 200);
    assert.deepEqual(calls.splice(0), ['pushed braven/notes main']);
  });

  it('takes pull request events for previews, and preview actions with a number in the path', async () => {
    const body = JSON.stringify({ action: 'opened', number: 7, pull_request: { base: { ref: 'main' } }, repository: { full_name: 'braven/notes' } });
    const sig = `sha256=${createHmac('sha256', gh.hookSecret).update(body).digest('hex')}`;
    calls.splice(0);
    const r = await fetch(base + '/v1/github/webhook', { method: 'POST', headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': sig, 'content-type': 'application/json' }, body });
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { previews: ['notes'] });
    const p = await req('POST', '/v1/tubs/notes/previews/12', { headers: key() });
    assert.equal(p.status, 200);
    assert.equal(((await p.json()) as { name: string }).name, 'notes-pr12');
    assert.equal((await req('POST', '/v1/tubs/notes/previews/twelve', { headers: key() })).status, 400);
    const set = await req('PUT', '/v1/tubs/notes/previews', { headers: key(), body: { on: true, seedService: 'db', seedCommand: 'psql -f seed.sql' } });
    assert.equal(set.status, 200);
    assert.deepEqual(calls.splice(0), ['pull braven/notes main', 'preview notes 12', 'previews {"on":true,"seed":{"service":"db","command":"psql -f seed.sql"}}']);
    assert.equal((await req('PUT', '/v1/tubs/notes/previews', { headers: key(), body: { on: true, seedCommand: 'x' } })).status, 400, 'a seed command needs its service');
  });

  it('tub errors keep their status', async () => {
    const r = await req('GET', '/v1/tubs/missing', { headers: key() });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'no tub named missing' });
  });

  it('agents sign in with a code the owner approves, and get keys of their own', async () => {
    const start = await req('POST', '/v1/agent-login/device', { body: { name: 'claude@box', url: base } });
    assert.equal(start.status, 200);
    const d = (await start.json()) as { device_code: string; user_code: string; verification_uri_complete: string; interval: number };
    assert.match(d.user_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(d.verification_uri_complete, `${base}/#/approve/${d.user_code}`);
    const poll = async () => (await req('POST', '/v1/agent-login/token', { body: { device_code: d.device_code } })).json() as Promise<{ error?: string; access_token?: string }>;
    assert.equal((await poll()).error, 'authorization_pending');
    assert.equal((await poll()).error, 'slow_down', 'polling faster than the interval');
    // Only the owner sees and approves it.
    assert.equal((await req('GET', '/v1/agent-login/pending', { headers: key() })).status, 403);
    const pending = (await (await req('GET', '/v1/agent-login/pending', { headers: owner(false) })).json()) as { userCode: string; name: string }[];
    assert.deepEqual(pending.map((x) => [x.userCode, x.name]), [[d.user_code, 'claude@box']]);
    assert.equal((await req('POST', '/v1/agent-login/approve', { body: { code: d.user_code.toLowerCase().replace('-', '') }, headers: owner() })).status, 200, 'codes are typed loosely');
    const got = await poll();
    assert.match(got.access_token ?? '', /^tubs_/);
    assert.equal((await poll()).error, 'invalid_grant', 'a key is handed out once');
    const mine = { authorization: `Bearer ${got.access_token}` };
    const who = (await (await req('GET', '/v1/session', { headers: mine })).json()) as { kind: string; agent?: { name: string } };
    assert.deepEqual([who.kind, who.agent?.name], ['key', 'claude@box']);
    assert.equal((await req('POST', '/v1/tubs/notes/start', { headers: mine })).status, 200);
    calls.splice(0);
    const listed = ((await (await req('GET', '/v1/agents', { headers: owner(false) })).json()) as { id: string; name: string; prefix: string }[]).filter((a) => a.name !== 'narrowed');
    assert.equal(listed.length, 1);
    assert.ok(!JSON.stringify(listed).includes(got.access_token!), 'keys are never listed');
    // The agent signs itself out; its key stops working.
    assert.equal((await req('DELETE', '/v1/agents/self', { headers: mine })).status, 200);
    assert.equal((await req('GET', '/v1/tubs', { headers: mine })).status, 401);

    // A denied sign-in tells the agent so.
    const d2 = (await (await req('POST', '/v1/agent-login/device', { body: { name: 'x', url: base } })).json()) as { device_code: string; user_code: string };
    assert.equal((await req('POST', '/v1/agent-login/deny', { body: { code: d2.user_code }, headers: owner() })).status, 200);
    assert.equal(((await (await req('POST', '/v1/agent-login/token', { body: { device_code: d2.device_code } })).json()) as { error: string }).error, 'access_denied');
    // A url the request did not come to is not used for the approval link.
    const d3 = (await (await req('POST', '/v1/agent-login/device', { body: { name: 'x', url: 'https://evil.example' } })).json()) as { verification_uri: string };
    assert.equal(d3.verification_uri, `${base}/#/approve`);
  });

  it('agents sign in with the connect code at once, until the owner makes a new one', async () => {
    // Only the owner (or an agent allowed to manage agents) sees the code.
    assert.equal((await req('GET', '/v1/agents/connect', { headers: key() })).status, 403);
    const c = (await (await req('GET', '/v1/agents/connect', { headers: owner(false) })).json()) as { code: string; createdAt: string };
    assert.match(c.code, /^tubc_[A-Za-z0-9_-]{32}$/);
    assert.equal(((await (await req('GET', '/v1/agents/connect', { headers: owner(false) })).json()) as { code: string }).code, c.code, 'the same code until a new one is made');
    // No session, key or approval: the code is enough.
    const r = await req('POST', '/v1/agent-login/code', { body: { code: c.code, name: 'claude@laptop' } });
    assert.equal(r.status, 200);
    const t = (await r.json()) as { access_token: string; name: string };
    assert.match(t.access_token, /^tubs_/);
    assert.equal(t.name, 'claude@laptop');
    const mine = { authorization: `Bearer ${t.access_token}` };
    assert.equal((await req('GET', '/v1/tubs', { headers: mine })).status, 200);
    assert.equal((await req('POST', '/v1/agent-login/code', { body: { code: `${c.code}x`, name: 'x' } })).status, 401);
    assert.equal((await req('POST', '/v1/agent-login/code', { body: { name: 'x' } })).status, 401);
    // A new code: the old one stops working, keys already given keep working.
    assert.equal((await req('POST', '/v1/agents/connect', { headers: key() })).status, 403);
    const n = (await (await req('POST', '/v1/agents/connect', { headers: owner() })).json()) as { code: string };
    assert.notEqual(n.code, c.code);
    assert.equal((await req('POST', '/v1/agent-login/code', { body: { code: c.code, name: 'late' } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: mine })).status, 200);
    assert.equal((await req('DELETE', '/v1/agents/self', { headers: mine })).status, 200);
  });

  it('gives agents a test sign-in link for a tub', async () => {
    const r = await req('POST', '/v1/tubs/notes/test-login', { body: { start: '/login', fresh: true }, headers: key() });
    assert.equal(r.status, 200);
    const b = (await r.json()) as { url: string; user: { email: string } };
    assert.match(b.url, /oauth\/test-login/);
    assert.match(b.user.email, /shebang\.invalid$/);
    assert.deepEqual(calls.splice(0), ['test-login notes /login true']);
  });

  it('keeps the owner\'s house rules, and every agent reads them first', async () => {
    const first = (await (await req('GET', '/v1/rules', { headers: key() })).json()) as { rules: string[]; on: string[]; own: string[]; chosen: boolean; common: { id: string }[] };
    assert.equal(first.chosen, false);
    assert.ok(first.on.includes('online') && first.on.includes('money'), 'the common rules start checked');
    assert.match(await (await req('GET', '/v1/guide', { headers: key() })).text(), /## The owner's house rules[\s\S]*Put an app online as soon as I ask/);
    // An agent does not write the rules it works under.
    assert.equal((await req('PUT', '/v1/rules', { body: { on: [] }, headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/rules', { body: { on: ['nope'] }, headers: owner() })).status, 400);
    assert.equal((await req('PUT', '/v1/rules', { body: { on: ['money'], own: ['x'.repeat(301)] }, headers: owner() })).status, 400);
    const set = await req('PUT', '/v1/rules', { body: { on: ['money', 'online'], own: ['  Use  Postgres for databases. ', 'Use Postgres for databases.', ''] }, headers: owner() });
    assert.equal(set.status, 200);
    const r = (await set.json()) as { rules: string[]; on: string[]; own: string[] };
    assert.deepEqual(r.on, ['online', 'money'], 'in their own order');
    assert.deepEqual(r.own, ['Use Postgres for databases.'], 'tidied, without repeats or empties');
    const guide = await (await req('GET', '/v1/guide', { headers: key() })).text();
    assert.match(guide, /- Never spend money[^\n]*\n- Use Postgres for databases\./);
    assert.ok(!guide.includes('Choose names and addresses yourself'), 'an unchecked rule is not there');
    assert.equal(((await (await req('GET', '/v1/instance', { headers: owner(false) })).json()) as { rulesChosen: boolean }).rulesChosen, true);
    assert.equal((await req('PUT', '/v1/rules', { body: { on: [], own: [] }, headers: owner() })).status, 200);
    assert.match(await (await req('GET', '/v1/guide', { headers: key() })).text(), /## The owner's house rules\n\nNone set\./);
  });

  it('has no shared design system: the guide gives each app a look of its own', async () => {
    for (const method of ['GET', 'PUT', 'DELETE']) {
      assert.equal((await req(method, '/v1/design', { ...(method === 'PUT' ? { body: {} } : {}), headers: owner(method !== 'GET') })).status, 404, method);
    }
    const ui = await (await req('GET', '/v1/guide/ui', { headers: key() })).text();
    assert.match(ui, /Give each app a look that suits it/);
    assert.match(ui, /change that app only/);
    for (const topic of ['', '/ui', '/commands']) {
      assert.doesNotMatch(await (await req('GET', '/v1/guide' + topic, { headers: key() })).text(), /\{\{design|design system|design set|--ds-/i, topic);
    }
  });

  it('names the instance, and keeps a private dashboard off its public address', async () => {
    assert.equal((await req('PUT', '/v1/instance', { body: { name: 'home' }, headers: key() })).status, 403, 'owner only');
    assert.equal((await req('PUT', '/v1/instance', { body: { name: 'home', dashboardPublic: false }, headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['rename home', 'dashboard public false']);
    assert.equal((await req('PUT', '/v1/instance', { body: { mobileConnect: 'yes' }, headers: owner() })).status, 400);
    assert.equal((await req('PUT', '/v1/instance', { body: { mobileConnect: true }, headers: key() })).status, 403, 'Mobile connect is the owner\'s');
    const mob = (await (await req('PUT', '/v1/instance', { body: { mobileConnect: true }, headers: owner() })).json()) as { host: string };
    assert.match(mob.host, /^m-[0-9a-f]{32}\.tubs\.dev$/);
    assert.equal(((await (await req('GET', '/v1/mobile', { headers: owner() })).json()) as { state: string }).state, 'off');
    assert.deepEqual(calls.splice(0), ['mobile true']);
    // Mobile connect's address is one of the dashboard's: a private dashboard is private there too.
    dashAnswer = { name: 'home', host: 'home.example.com', also: 'm-0123456789abcdef0123456789abcdef.tubs.dev', public: false, state: 'reserved' };
    // fetch cannot set Host, so these go through node:http.
    const at = (method: string, p: string, headers: Record<string, string> = {}, body?: string) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const r = http.request(base + p, { method, headers: { host: 'home.example.com', ...headers } }, (res) => {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        });
        r.on('error', reject);
        r.end(body);
      });
    const page = await at('GET', '/');
    assert.equal(page.status, 403);
    assert.match(page.text, /This dashboard is private/);
    assert.equal((await at('POST', '/v1/session', { 'x-tubd-csrf': '1', 'content-type': 'application/json' }, '{}')).status, 403, 'no signing in from the internet');
    assert.equal((await at('GET', '/v1/tubs', key())).status, 200, 'agents with a key still work');
    assert.equal((await at('POST', '/v1/agent-login/device', { 'content-type': 'application/json' }, '{"name":"a"}')).status, 200, 'and can sign in');
    assert.equal((await at('POST', '/v1/hooks/deploy/notes', { authorization: 'Bearer tubh_good' })).status, 202, 'CI\'s deploy hook still works');
    assert.deepEqual(calls.splice(0), ['run hook notes']);
    assert.equal((await req('GET', '/')).status, 200, 'the dashboard still opens on the local address');
    const second = await new Promise<number>((resolve, reject) => {
      http.request(base + '/', { headers: { host: 'm-0123456789abcdef0123456789abcdef.tubs.dev' } }, (res) => (res.resume(), resolve(res.statusCode ?? 0))).on('error', reject).end();
    });
    assert.equal(second, 403, 'the second address on tubs.dev is private too');
    dashAnswer = { name: 'tub', public: true, state: 'waiting' };
  });

  it('puts a tub on the mesh for agents and the owner; only the owner removes machines', async () => {
    assert.equal((await req('PUT', '/v1/tubs/notes/mesh', { body: { on: 'yes' }, headers: key() })).status, 400);
    assert.equal((await req('PUT', '/v1/tubs/notes/mesh', { body: { on: true }, headers: key() })).status, 200);
    assert.equal(((await (await req('GET', '/v1/tubs/notes/mesh', { headers: key() })).json()) as { hostname: string }).hostname, 'notes-tub');
    const list = (await (await req('GET', '/v1/mesh', { headers: key() })).json()) as { nodes: { tub?: string }[] };
    assert.equal(list.nodes[0]?.tub, 'notes');
    assert.equal((await req('DELETE', '/v1/mesh/nodes/7', { headers: key() })).status, 403, 'agents can\'t remove machines');
    assert.equal((await req('DELETE', '/v1/mesh/nodes/7', { headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['mesh notes true', 'mesh remove 7']);
  });

  it('switches the mesh on for every tub (owner only) and reports it in the instance', async () => {
    assert.equal((await req('PUT', '/v1/instance', { body: { mesh: true }, headers: key() })).status, 403, 'agents can\'t switch the mesh for everyone');
    assert.equal((await req('PUT', '/v1/instance', { body: { mesh: 'on' }, headers: owner() })).status, 400);
    const r = (await (await req('PUT', '/v1/instance', { body: { mesh: true }, headers: owner() })).json()) as { on: boolean; sync: { total: number } };
    assert.deepEqual([r.on, r.sync.total], [true, 2]);
    const inst = (await (await req('GET', '/v1/instance', { headers: owner() })).json()) as { mesh?: { on: boolean } };
    assert.equal(inst.mesh?.on, false, 'GET /v1/instance carries meshStatus()');
    assert.deepEqual(calls.splice(0), ['instance mesh true']);
  });

  it('tags and groups tubs, lists tubd\'s core containers and the services usage', async () => {
    const t = (await (await req('PUT', '/v1/tubs/notes/organize', { body: { tags: ['core'], group: 'media' }, headers: key() })).json()) as { tags?: string[] };
    assert.deepEqual(t.tags, ['core']);
    assert.deepEqual(await (await req('GET', '/v1/groups', { headers: key() })).json(), [{ name: 'media', tubs: ['notes'] }]);
    assert.equal((await req('PUT', '/v1/groups/media', { body: { name: 'films' }, headers: key() })).status, 200);
    assert.equal((await req('DELETE', '/v1/groups/films', { headers: key() })).status, 200);
    assert.equal((await req('POST', '/v1/groups', { body: { tubs: ['notes'] }, headers: key() })).status, 200);
    assert.equal((await req('PUT', '/v1/tubs/notes/organize', { body: { group: null }, headers: key() })).status, 200, 'null takes it out of its folder');
    assert.equal((await req('PUT', '/v1/groups/media/open', { body: { on: true }, headers: key() })).status, 200);
    assert.equal((await req('PUT', '/v1/groups/media/color', { body: { color: '#4d9de0' }, headers: key() })).status, 200);
    assert.equal((await req('PUT', '/v1/tubs-order', { body: { scope: 'main', order: ['films'] }, headers: key() })).status, 200);
    assert.deepEqual(await (await req('GET', '/v1/tubs-order', { headers: key() })).json(), { order: { main: ['folder:media', 'films'] }, open: [] });
    const core = (await (await req('GET', '/v1/core', { headers: key() })).json()) as { kind: string }[];
    assert.equal(core[0]?.kind, 'frpc');
    assert.equal(await (await req('GET', '/v1/core/tubd-edge-x/logs', { headers: key() })).text(), 'logs of tubd-edge-x\n');
    assert.equal((await req('POST', '/v1/core/tubd-edge-x/restart', { headers: key() })).status, 403, 'only the owner restarts core containers');
    assert.equal((await req('POST', '/v1/core/tubd-edge-x/restart', { headers: owner() })).status, 200);
    const usage = (await (await req('GET', '/v1/services/usage', { headers: owner() })).json()) as { items: { id: string }[] };
    assert.equal(usage.items[0]?.id, 'mesh');
    assert.deepEqual(calls.splice(0), ['organize notes {"tags":["core"],"group":"media"}', 'group media -> films', 'ungroup films', 'make group ["notes"] undefined', 'organize notes {"group":null}', 'group media open true', 'group media color #4d9de0', 'order main ["films"]', 'core restart tubd-edge-x']);
  });

  it('restricts binary database transfers and checks confirmation before restoring', async () => {
    const route = '/v1/tubs/notes/database/db/postgres';
    assert.equal((await req('GET', route, { headers: key() })).status, 403);
    const exported = await req('GET', route, { headers: owner() });
    assert.equal(exported.status, 200);
    const body = Buffer.from(await exported.arrayBuffer());
    assert.deepEqual(body, Buffer.from([1, 0, 255]));
    const restore = (name: string) => fetch(base + route + '?confirm=' + name, {
      method: 'POST', headers: owner(), body,
    });
    assert.equal((await restore('wrong')).status, 400);
    assert.equal((await restore('notes')).status, 200);
    assert.deepEqual(calls.splice(0), ['notes db postgres export', 'notes db postgres restore']);
  });

  it('lets another owner administer the team and revokes only the removed owner', async () => {
    const body = { username: 'second', password: 'a new owner password' };
    assert.equal((await req('POST', '/v1/owners', { headers: key(), body })).status, 403);
    const added = await req('POST', '/v1/owners', { headers: owner(), body });
    assert.equal(added.status, 200);
    assert.doesNotMatch(await added.text(), /password|scrypt/);
    const login = await req('POST', '/v1/session', { headers: { 'x-tubd-csrf': '1' }, body });
    assert.deepEqual(await login.json(), { username: 'second' });
    const headers = { ...owner(), cookie: login.headers.get('set-cookie')!.split(';')[0]! };
    assert.equal((await req('GET', '/v1/owners', { headers })).status, 200);
    assert.equal((await req('DELETE', '/v1/owners/second?confirm=second', { headers: owner() })).status, 200);
    assert.equal((await req('GET', '/v1/session', { headers })).status, 401);
    assert.equal((await req('GET', '/v1/session', { headers: owner() })).status, 200);
  });

  it('opens a terminal over a WebSocket: owner only, from the dashboard\'s own origin', async () => {
    const port = (server.address() as AddressInfo).port;
    /** Opens the WebSocket; resolves with the status, and the socket once switched. */
    const open = (headers: Record<string, string>, q = '?service=web&cols=100&rows=30') =>
      new Promise<{ status: number; sock?: import('node:net').Socket; head?: Buffer }>((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port, path: `/v1/tubs/notes/terminal${q}`, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } });
        r.on('upgrade', (res, sock, head) => resolve({ status: res.statusCode ?? 0, sock: sock as import('node:net').Socket, head }));
        r.on('response', (res) => (res.resume(), resolve({ status: res.statusCode ?? 0 })));
        r.on('error', reject);
        r.end();
      });
    const origin = `http://127.0.0.1:${port}`;
    assert.equal((await open({ cookie })).status, 403, 'no origin');
    assert.equal((await open({ cookie, origin: 'https://evil.example' })).status, 403, 'another origin');
    assert.equal((await open({ origin, ...key() })).status, 403, 'agents get no shell unless their access covers terminals');
    assert.equal((await open({ cookie, origin }, '?service=db')).status, 409, 'a stopped service');
    await settings.setTerminalLimits({ concurrent: 1, idleMinutes: 5 });
    const ok = await open({ cookie, origin });
    assert.equal((await open({ cookie, origin })).status, 429);
    assert.equal(ok.status, 101);
    const sock = ok.sock!;
    let got = ok.head ?? Buffer.alloc(0);
    const next = () =>
      new Promise<{ opcode: number; payload: Buffer }>((resolve) => {
        const tryRead = () => {
          const { frames, rest } = decodeFrames(got);
          const f = frames.find((x) => x.opcode !== 0x9);
          if (f) {
            got = Buffer.from(rest);
            return resolve(f);
          }
          sock.once('data', (d: Buffer) => ((got = Buffer.concat([got, d])), tryRead()));
        };
        tryRead();
      });
    sock.write(encodeFrame(0x2, Buffer.from('ls -la\r'), true));
    assert.equal((await next()).payload.toString(), 'LS -LA\r');
    sock.write(encodeFrame(0x1, Buffer.from(JSON.stringify({ type: 'resize', cols: 120, rows: 40 })), true));
    sock.write(encodeFrame(0x2, Buffer.from('exit'), true));
    const end = await next();
    assert.equal(end.opcode, 0x1);
    assert.deepEqual(JSON.parse(end.payload.toString()), { type: 'exit', code: 0 });
    sock.destroy();
    assert.deepEqual(calls.splice(0), ['terminal notes web 100x30', 'resize 120x40']);
    assert.equal((await req('GET', '/v1/tubs/notes/terminal?service=web', { headers: key() })).status, 403, 'the check is the owner\'s too');
    assert.equal((await req('GET', '/v1/tubs/notes/terminal?service=web', { headers: owner() })).status, 200);
    assert.deepEqual(await (await req('GET', '/v1/tubs/notes/terminal?service=db', { headers: owner() })).json(), { ok: false, reason: 'db is not running: start the tub first' });
    // One command without a terminal: the terminal group too.
    assert.equal((await req('POST', '/v1/tubs/notes/exec', { headers: key(), body: { service: 'web', command: 'echo hi' } })).status, 403);
    const ran = await req('POST', '/v1/tubs/notes/exec', { headers: owner(), body: { service: 'web', command: 'echo hi', stdin: 'x', timeout: 5 } });
    assert.equal(ran.status, 200);
    assert.deepEqual(await ran.json(), { exitCode: 0, stdout: 'hi\n', stderr: '', ms: 1 });
    assert.equal((await req('POST', '/v1/tubs/notes/exec', { headers: owner(), body: { service: 'web' } })).status, 400, 'command or argv');
    assert.equal((await req('POST', '/v1/tubs/notes/exec', { headers: owner(), body: { service: 'web', command: 'a', argv: ['b'] } })).status, 400, 'not both');
    assert.deepEqual(calls.splice(0), ['exec notes web "echo hi" 5000 stdin=x']);
    const boot = (await (await req('GET', '/v1/tubs/notes/boot', { headers: key() })).json()) as { lines: { text: string }[] };
    assert.equal(boot.lines[0]?.text, 'notes listening', 'agents may read the boot log');
  });

  it('host tools for agents: follow logs, wait for health, stats, image clean-up, pause and resume', async () => {
    const ctl = new AbortController();
    const r = await fetch(`${base}/v1/tubs/notes/logs?follow=1`, { headers: key(), signal: ctl.signal });
    assert.equal(r.status, 200);
    const reader = r.body!.getReader();
    let text = '';
    while (!text.includes('tick')) text += new TextDecoder().decode((await reader.read()).value);
    assert.match(text, /^notes line 1\n/);
    ctl.abort();
    await new Promise((res) => setTimeout(res, 50));
    assert.equal((await (await req('GET', '/v1/tubs/notes/wait?timeout=60', { headers: key() })).json() as { state: string }).state, 'healthy');
    const bad = (await (await req('GET', '/v1/tubs/broken/wait', { headers: key() })).json()) as { state: string; logs: string };
    assert.deepEqual([bad.state, bad.logs], ['failed', 'boom\n']);
    assert.deepEqual(await (await req('GET', '/v1/stats?machine=1', { headers: key() })).json(), {
      machine: { cpus: 8, cpuPercent: null, load: [0, 1, 2], memory: null, disk: null, uptimeSeconds: 10 }, history: { at: [1], cpuPercent: [20], memoryPercent: [35] },
    });
    assert.equal(((await (await req('GET', '/v1/stats', { headers: key() })).json()) as { machine: { cpus: number } }).machine.cpus, 4);
    assert.equal(((await (await req('GET', '/v1/tubs/films/stats', { headers: key() })).json()) as { tubs: { name: string }[] }).tubs[0]?.name, 'films');
    assert.equal(((await (await req('GET', '/v1/images', { headers: key() })).json()) as { bytes: number }).bytes, 1000);
    assert.equal((await req('POST', '/v1/images/prune', { headers: key() })).status, 200);
    const paused = (await (await req('POST', '/v1/tubs/notes/power/pause', { headers: key() })).json()) as { services: { state: string }[] };
    assert.equal(paused.services[0]?.state, 'paused');
    assert.equal((await req('POST', '/v1/tubs/notes/power/resume', { headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['unfollow notes', 'wait notes 60000', 'wait broken 300000', 'prune', 'power notes paused', 'power notes running']);
  });

  it('disks: agents read and change a tub\'s; only the owner switches them for the machine', async () => {
    assert.equal(((await (await req('GET', '/v1/tubs/notes/disk', { headers: key() })).json()) as { kind: string }).kind, 'sparse');
    assert.equal((await req('PUT', '/v1/tubs/notes/disk', { body: { maxBytes: '200G' }, headers: key() })).status, 200);
    assert.equal(((await (await req('PUT', '/v1/tubs/notes/disk', { body: { disk: false }, headers: key() })).json()) as { kind: string }).kind, 'folder');
    assert.equal(((await (await req('GET', '/v1/disks', { headers: key() })).json()) as { on: boolean }).on, true);
    assert.equal((await req('PUT', '/v1/instance', { body: { disks: false }, headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/instance', { body: { disks: 'no' }, headers: owner() })).status, 400);
    assert.equal((await req('PUT', '/v1/instance', { body: { disks: false }, headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['disk notes {"maxBytes":"200G"}', 'disk notes {"disk":false}', 'disks false']);
  });

  it('limits: agents read and set them; a bad mode is refused', async () => {
    assert.equal(((await (await req('GET', '/v1/tubs/notes/limits', { headers: key() })).json()) as { mode: string }).mode, 'off');
    const r = await req('PUT', '/v1/tubs/notes/limits', { body: { mode: 'capped', cpus: 1.5, memory: '512M' }, headers: key() });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { inSlice: boolean }).inSlice, true);
    assert.equal((await req('PUT', '/v1/tubs/notes/limits', { body: { mode: 'unlimited' }, headers: key() })).status, 400);
    assert.deepEqual(calls.splice(0), ['limits notes {"mode":"capped","cpus":1.5,"memory":"512M"}', 'limits notes {"mode":"unlimited"}']);
  });

  it('exports a template or the whole tub, and serves the agent guide', async () => {
    const t = await req('POST', '/v1/tubs/notes/export', { body: { kind: 'template' }, headers: key() });
    assert.equal(t.status, 200);
    assert.match(t.headers.get('content-disposition') ?? '', /notes-template\.tub\.zip/);
    await t.arrayBuffer();
    assert.equal((await req('POST', '/v1/tubs/notes/export', { body: { kind: 'bogus' }, headers: key() })).status, 400);
    assert.deepEqual(calls.splice(0), ['export notes template']);
    const g = await req('GET', '/v1/guide', { headers: key() });
    assert.match(g.headers.get('content-type') ?? '', /markdown/);
    const entry = await g.text();
    assert.match(entry, /deployment\.yaml/);
    assert.match(entry, /Read a topic file before you work on that area\.$/m);
    assert.ok(!entry.includes('{{'), 'the instance is filled in');
    const withoutRules = entry.replace(/\n## The owner's house rules[\s\S]*?(?=\n## )/, '');
    assert.ok(withoutRules.split('\n').length <= 60, "the entry file stays short, besides the owner's own rules");
    for (const t of ['sites', 'accounts', 'services', 'relay', 'data', 'ui', 'commands', 'format']) {
      const r = await req('GET', `/v1/guide/${t}`, { headers: key() });
      assert.equal(r.status, 200, t);
      assert.ok(entry.includes(`\`${t}\``), `the entry file lists ${t}`);
      assert.ok(!(await r.text()).includes('{{'), t);
    }
    assert.match(await (await req('GET', '/v1/guide/accounts', { headers: key() })).text(), /account: \/settings\/account/);
    assert.equal((await req('GET', '/v1/guide/nope', { headers: key() })).status, 404);
    assert.equal(((await (await req('GET', '/v1/tubs/notes/deployment', { headers: key() })).json()) as { tub: string }).tub, 'notes');
  });

  it('serves its own command line tool, without a key, and the guide and instance name it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-cli-'));
    process.env.TUBD_CLI_DIR = dir;
    try {
      // A build without the tool: the npm package, and a 404 that says so.
      assert.equal((await req('GET', '/cli.tgz')).status, 404);
      assert.match(await (await req('GET', '/v1/guide', { headers: key() })).text(), /npx -y shebang-tubs@latest login/);
      await writeFile(path.join(dir, 'shebang-tubs-1.2.3.tgz'), 'tarball bytes');
      const latest = await req('GET', '/cli.tgz', { redirect: 'manual' });
      assert.equal(latest.status, 302);
      assert.equal(latest.headers.get('location'), '/cli/1.2.3.tgz');
      const tgz = await req('GET', '/cli/1.2.3.tgz');
      assert.equal(tgz.status, 200);
      assert.equal(tgz.headers.get('content-type'), 'application/gzip');
      assert.match(tgz.headers.get('cache-control') ?? '', /immutable/);
      assert.equal(await tgz.text(), 'tarball bytes');
      assert.equal((await req('GET', '/cli/1.2.2.tgz')).status, 404);
      const guide = await (await req('GET', '/v1/guide', { headers: key() })).text();
      assert.match(guide, /npx -y http:\/\/[^/\s]+\/cli\/1\.2\.3\.tgz login /);
      assert.ok(!guide.includes('@latest'), 'the guide names the instance\'s copy only');
      assert.equal(((await (await req('GET', '/v1/instance', { headers: key() })).json()) as { cli: string | null }).cli, '1.2.3');
    } finally {
      delete process.env.TUBD_CLI_DIR;
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Last: it replaces the owner and signs every session out.
  it('forgot password: the code goes only to the console, and sets up a local account', async () => {
    assert.equal((await req('POST', '/v1/recovery')).status, 403, 'needs the CSRF header');
    const printed: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void printed.push(a.join(' '));
    let r: Response;
    try {
      r = await req('POST', '/v1/recovery', { headers: { 'x-tubd-csrf': '1' } });
    } finally {
      console.log = log;
    }
    assert.equal(r.status, 200);
    const body = await r.text();
    const code = /Recovery code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(printed.join('\n'))?.[1];
    assert.ok(code, 'the code is printed');
    assert.ok(!body.includes(code!), 'and never sent to the browser');
    assert.equal((await req('POST', '/v1/recovery', { headers: { 'x-tubd-csrf': '1' } })).status, 429);
    const wrong = await req('POST', '/v1/recovery/finish', { body: { code: 'ZZZZ-ZZZZ', username: 'braven2', password: 'a new password 1' }, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(wrong.status, 403);
    const ok = await req('POST', '/v1/recovery/finish', { body: { code, username: 'braven2', password: 'a new password 1' }, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(ok.status, 200);
    const fresh = (ok.headers.get('set-cookie') ?? '').split(';')[0];
    assert.match(fresh, /^tubd_session=/);
    assert.equal((await req('GET', '/v1/session', { headers: owner(false) })).status, 401, 'the old session is signed out');
    assert.equal((await req('GET', '/v1/session', { headers: { cookie: fresh } })).status, 200);
    assert.equal(auth.username, 'braven2');
  });
});
