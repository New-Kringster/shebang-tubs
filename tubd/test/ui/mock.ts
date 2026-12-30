// A stand-in tubd for looking at the dashboard: the real files from web/,
// served with tubd's own headers, and canned answers from the API. The state
// comes from the `mock` cookie, so one server shows every situation:
//
//   setup       a new instance, no owner yet (the setup screen)
//   signin      an owner exists, nobody signed in
//   fresh       signed in, nothing connected, first run not finished
//   empty       signed in, set up, no tubs yet
//   no-services signed in, set up, but Shebang services declined (Sherlock blocked)
//   public      signed in, set up, the shebang account connected but not in the beta (no access code yet)
//   connecting  signed in, a domain connected and a second being connected
//   agents-new  as (none), with an agent on a new machine waiting to be allowed, one that signed in
//               without SSH, and a machine whose SSH server isn't answering
//   agents-many as (none), with agents on more machines than fit around the map
//   github-wait signed in, everything connected but GitHub, which waits for the owner's approval
//   no-github   signed in, everything connected but GitHub
//   (none)      signed in, everything connected: two domains, four tubs, GitHub
//               (notes follows a repo, beadreader's last commit failed), a Media
//               group of three, homepage in tubs core, old-blog hidden, the mesh on
//   mesh-sync   as (none), with the mesh switched on and tubs still joining
//   mesh-off    as (none), with the mesh off for the instance
//   mesh-own    as (none), with this instance as its own mesh head: codes, networks, rules
//   network-public as mesh-own, with Shebang running MQTT and TURN, opened from the public address
//   mesh-join   as (none), with the tubs on a head another instance runs
//   restarts-*  as (none), after a newer tubd started: waiting (six tubs, and other machines), one
//               (only notes), long (a long name), elsewhere (only other machines), unknown, running, failed,
//               asked (as waiting, in an agent's popup)
//   older       as (none), on Tubs 0.67.0, which has only the actions in actions-0.67.0.txt (Desktop and dash.tubs.dev
//               bring a dashboard that can be newer than the machine)
//   slow        as (none), but the lists take a long time to answer (the loading placeholders)
//   term-fail   as (none), but a terminal is refused (an image without a shell)
//   no-limits   as (none), on a host where limits can't be set (Docker's cgroupfs driver)
//   no-disks    as (none), where tubd can't see the host's mounts (no rslave): plain folders
//   btrfs       as (none), with the tubs folder on btrfs: subvolumes
//   signin-embed-down  as signin, but shebang's embedded sign-in can't start (the old button comes back)
//   analytics-off      as (none), with analytics off for the instance
//   github-off         as (none), with the GitHub feature off (Settings > Features)
//   sharing-off        as sharing-owner, with the Sharing feature off. sharing-off-guest is the friend's side of it
//   visits-off         as (none), with the whole feature off (Settings > Features)
//   analytics-empty    as (none), counting, but no visit counted yet
//   traffic-off        as (none), with traffic analytics (tubd's Caddy in front) off; analytics-off has it off too
//
// Sign in with shebang is sherlock's embedded sign-in in a frame: here a
// stand-in page at /embed/signin that sends the frame's real messages.
//
// A terminal (the console) answers with a pretend shell over a WebSocket.
//
// Changes the dashboard sends are taken and answered, never kept past the
// server. Used by test/ui/shots.ts; run it alone with `node test/ui/mock.ts`.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { action, Registry } from '../../src/actions/registry.ts';
import { TubError } from '../../src/errors.ts';
import { listDir, readText, writeText } from '../../src/files.ts';
import { suggestName } from '../../src/names.ts';
import { HOUSE_RULES } from '../../src/house-rules.ts';
import { SECURITY_HEADERS, WebAssets } from '../../src/web.ts';
import { parseLimits, parseSize } from '../../src/limits.ts';
import { acceptWebSocket, refuseUpgrade } from '../../src/terminal.ts';
import { termsVersion } from '../../web/services-terms.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '../../web');
const ICONS = path.join(HERE, '../../node_modules/lucide-static/icons');

const lan = (p: number) => `http://192.168.1.5:${p}`;
const SHA = (c: string) => c.repeat(4) + '1f3a9d2e7b6c4a5d8e9f0a1b2c3d4e5f6a7b8c'.slice(0, 36);

function history(name: string) {
  const v = (sha: string, msg: string, by: string, ms: number, files: string[], github?: string) => ({ sha, short: sha.slice(0, 7), at: ago(ms), message: msg, by, files, ...(github ? { github } : {}) });
  const list = [
    v(SHA('8'), 'Deployed braven/notes@8888c1f: Merge the login fix', 'github', 42 * 60_000, ['src/login.ts'], `braven/notes@${SHA('9')}`),
    v(SHA('a'), 'Edited config/app.json', 'owner', 7_200_000, ['config/app.json']),
    v(SHA('5'), 'Deployed braven/notes@5555c1f: Add search', 'owner', 190 * 60_000, ['src/search.ts']),
    v(SHA('6'), 'Changed the icon to notebook-pen, colour #ff9f1c', 'owner', 26 * 3_600_000, ['tub.yaml']),
    v(SHA('d'), 'Deployed the Jellyfin template', 'owner', 18 * 86_400_000, ['compose.yaml', 'tub.yaml']),
  ];
  return { versions: name === 'notes' ? list : list.slice(4), version: name === 'notes' ? SHA('8') : SHA('d') };
}

function envOf(name: string, reveal: boolean) {
  const vars = name === 'notes'
    ? [
        { key: 'DATABASE_URL', value: 'postgres://notes:7f3kq9@db:5432/notes', managed: false },
        { key: 'SECRET_KEY', value: 'b1e9c0d4a7f2e8c65d3a91b0e7c4f2a8' },
        { key: 'SMTP_HOST', value: '', needed: true, about: 'The mail server notes sends sign-in links through, such as smtp.fastmail.com.' },
        { key: 'LOG_LEVEL', value: 'info', plain: true },
        { key: 'PORT', value: '3000', plain: true },
        { key: 'TZ', value: 'Asia/Singapore', plain: true },
        { key: 'OPENAI_API_KEY', value: 'sk-proj-7Qm2xV9b0Lr4TyWn8eHj3uZa6cFd1Gk', needed: true, about: 'Summaries of long notes.', shared: true },
        { key: 'TUB_AUTH_CLIENT_ID', value: 'tubs_notes_4b1f', managed: true },
      ]
    : [{ key: 'PORT', value: '3000', plain: true }];
  const out = vars.map((v) => ({ key: v.key, set: v.value !== '', length: v.value.length, ...(reveal || 'plain' in v ? { value: v.value } : {}), ...('plain' in v ? { plain: true } : {}), ...(v.needed ? { needed: true, about: v.about } : {}), ...(v.managed ? { managed: true } : {}), ...('shared' in v && v.shared ? { shared: true } : {}) }));
  return { vars: out, missing: out.filter((v) => v.needed && !v.set).map((v) => v.key) };
}

/** What a newer tubd left to restart: six tubs in two parts, one of them in both, or one tub, or none here, or it can't be told. What waits is said only when asked. */
function restartsOf(mode: string, asked: boolean) {
  const waiting = !mode.startsWith('restarts-') ? [] :
    mode === 'restarts-one' ? [{ part: 'gateway', tubs: ['notes'] }] :
    mode === 'restarts-long' ? [{ part: 'networks', tubs: ['photographs-of-the-whole-family1', 'notes'] }] :
    mode === 'restarts-elsewhere' ? [{ part: 'head', tubs: [], elsewhere: true }] :
    mode === 'restarts-unknown' ? [{ part: 'gateway', tubs: ['notes'] }, { part: 'relay', tubs: [], elsewhere: true, unknown: true }] :
    [{ part: 'addresses', tubs: ['beadreader', 'notes', 'sonarr'], elsewhere: true }, { part: 'gateway', tubs: ['flashdeck', 'jellyfin', 'notes', 'radarr'] }];
  const restarts = mode === 'restarts-running' ? { running: true, tub: 'jellyfin' } :
    { running: false, ...(mode === 'restarts-failed' ? { failed: { tub: 'jellyfin', error: 'gateway: jellyfin: mesh sidecar not refreshed: no space left on device' } } : {}) };
  return { ...(asked ? { waiting } : {}), restarts };
}

function tasksOf(name: string) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (name !== 'notes') return { tasks: [], runs: [], zone };
  // The runs of a task until now, the newest last: its own time each, and the ones that failed.
  const past = (task: string, first: number, every: number, count: number, ms: number, output: string, failed: Record<number, string> = {}, byHand: number[] = []) =>
    Array.from({ length: count }, (_, i) => ({
      task, at: new Date(Date.now() - (first + i * every) * 60_000).toISOString(), by: byHand.includes(i) ? 'owner' : 'schedule',
      ok: !(i in failed), exitCode: i in failed ? 1 : 0, ms: Math.round(ms * (1 + 0.45 * Math.sin(i * 2.3) + 0.25 * Math.sin(i * 0.7))), output: failed[i] ?? output,
    }));
  const min = 60_000, day = 60 * 24;
  // The next time the clock reads this, on that day of the week if one is given.
  const next = (hour: number, minute: number, week?: number) => {
    const d = new Date();
    d.setHours(hour, minute, 0, 0);
    while (d.getTime() <= Date.now() || (week !== undefined && d.getDay() !== week)) d.setDate(d.getDate() + 1);
    return d;
  };
  const since = (d: Date, every: number) => every - (d.getTime() - Date.now()) / min;
  const morning = next(8, 0), sunday = next(3, 30, 0);
  const hourly = new Date();
  hourly.setMinutes(hourly.getMinutes() < 15 ? 15 : 75, 0, 0);
  const digest = past('digest', since(morning, day), day, 14, 1240, 'Sent 3 digests.\n');
  const vacuum = past('vacuum', since(sunday, day * 7), day * 7, 6, 8300, 'vacuumdb: vacuuming database "notes"\n', { 0: 'vacuumdb: vacuuming database "notes"\nvacuumdb: error: connection to server at "db" (172.18.0.3), port 5432 failed: FATAL:  password authentication failed for user "notes"\n' });
  const sync = past('sync', since(hourly, 60), 60, 20, 2600, 'Checked 214 notes, 6 changed.\n', { 7: 'Error: connect ETIMEDOUT 10.0.0.12:443\n' }, [3]);
  return {
    tasks: [
      { name: 'digest', service: 'web', command: 'node scripts/digest.js', schedule: '0 8 * * *', on: true, next: morning.toISOString(), last: digest[0], running: false },
      { name: 'sync', service: 'web', command: 'node scripts/sync.js --all', schedule: '15 * * * *', on: true, next: hourly.toISOString(), last: sync[0], running: false },
      { name: 'vacuum', service: 'db', command: ['vacuumdb', '--all', '--analyze'], schedule: '30 3 * * sun', timeout: 1800, on: true, next: sunday.toISOString(), last: vacuum[0], running: false },
      { name: 'export-csv', service: 'web', command: 'node scripts/export.js > /data/export.csv', schedule: '@monthly', on: false, running: false },
    ],
    runs: [...digest, ...vacuum, ...sync].sort((a, b) => b.at.localeCompare(a.at)),
    zone,
  };
}

function deploysOf(name: string) {
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const after = (iso: string, s: number) => new Date(new Date(iso).getTime() + s * 1000).toISOString();
  const list = [
    { id: 'd5', message: 'Deployed 4be91c2 from GitHub (Add tag filters to the sidebar)', by: 'github', startedAt: at(42), ok: true, version: '4be91c2a7d1e', built: ['web'] },
    { id: 'd4', message: 'Deployed 9a0d3f1 from GitHub (Upgrade to Postgres 17)', by: 'github', startedAt: at(60 * 5), ok: false, error: 'the build failed, so nothing changed: failed to solve: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1' },
    { id: 'd3', message: 'Reverted to 71c0e2b (Deployed an upload)', by: 'owner', startedAt: at(60 * 26), ok: true, version: '0c3e9b14f2a6', built: [] },
    { id: 'd2', message: 'Deployed an upload', by: 'agent', startedAt: at(60 * 49), ok: true, version: '71c0e2b0aa31', built: ['web'] },
  ];
  return name === 'notes' ? list.map((d, i) => ({ ...d, finishedAt: after(d.startedAt, [58, 23, 9, 71][i]!) })) : [];
}

function deployLog(ok: boolean) {
  const lines = [
    '09:12:03 Deploy of notes, by github: Deployed 4be91c2 from GitHub',
    '09:12:03 Checking notes: public on web:3000',
    '09:12:04 Building web',
    '#1 [internal] load build definition from Dockerfile',
    '#1 transferring dockerfile: 412B done',
    '#2 [internal] load metadata for docker.io/library/node:22-alpine',
    '#3 [1/5] FROM docker.io/library/node:22-alpine',
    '#4 [2/5] WORKDIR /app',
    '#5 [3/5] COPY package*.json ./',
    '#6 [4/5] RUN npm ci',
    '#6 6.214 added 212 packages in 5s',
    '#7 [5/5] COPY . .',
    '#8 exporting to image',
    '#8 naming to docker.io/library/tubs-notes-web done',
  ];
  return [...lines, ...(ok ? ['09:13:01 Taking a snapshot of the data', '09:13:01 Starting the new version', ' Container tubs-notes-web-1  Recreated', ' Container tubs-notes-web-1  Started', '09:13:02 Done in 58 s'] : ['09:12:27 The build failed: exit code 1'])].join('\n');
}

/** notes has every kind of branch; jellyfin is a tub with one deploy; flashdeck's modes are for a failure and a deploy under way. */
function graphOf(name: string, mode: string) {
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const main = { key: name, main: true, lane: 0, color: 0, state: 'main' };
  if (mode === 'deploys-none') return { branches: [main], deploys: [], keepsData: false };
  if (name !== 'notes') {
    return { live: { id: 'j1', version: SHA('d') }, branches: [main], deploys: [{ id: 'j1', tub: name, branch: name, at: at(18 * 1440), ms: 72_000, state: 'ok', title: 'Deployed the Jellyfin template', by: 'owner', version: SHA('d'), live: true }], keepsData: true };
  }
  const row = (id: string, min: number, branch: string, title: string, more: object = {}) => ({ id, tub: branch.includes('@') ? 'notes' : branch, branch, at: at(min), ms: 58_000, state: 'ok', title, by: 'github', ...more });
  const top = mode === 'deploys-failed' ? [row('m9', 5, 'notes', 'Move search to its own page', { state: 'failed', error: 'the build failed, so nothing changed: exit code 1' })]
    : mode === 'deploys-running' ? [{ ...row('m9', 0.3, 'notes', 'Move search to its own page', { state: 'running' }), ms: undefined }]
    : mode === 'deploys-published' ? [row('m9', 5, 'notes', 'Tag filters in the sidebar', { by: 'owner', did: 'published', live: true, version: SHA('9'), from: { branch: 'tag-filters', sha: SHA('7'), pr: 42, url: 'https://github.com/braven/notes/pull/42' } })] : [];
  const published = mode === 'deploys-published';
  return {
    followed: 'main', repo: 'braven/notes', live: published ? { id: 'm9', version: SHA('9') } : { id: 'm8', version: SHA('8') },
    branches: [
      { ...main, name: 'main' },
      { key: 'notes-pr42', name: 'tag-filters', lane: 2, color: 2, state: 'open', pr: 42, url: 'https://github.com/braven/notes/pull/42', tub: 'notes-pr42', openUrl: 'https://notes-pr42.tubs.dev', split: 'm8', ...(published ? {} : {}) },
      { key: 'notes-pr41@1', name: 'fix-login', lane: 1, color: 1, state: 'merged', pr: 41, split: 'm5', merge: 'm8' },
      { key: 'notes-print-dark', name: 'print-dark', lane: 3, color: 3, state: 'open', url: 'https://github.com/braven/notes/tree/print-dark', tub: 'notes-print-dark', openUrl: 'http://tubs.local:21039', byHand: true, split: 'm1' },
    ],
    deploys: [
      ...top,
      row('p3', 12, 'notes-pr42', 'Tag filters in the sidebar', { sha: SHA('7'), version: SHA('7'), ...(published ? {} : { can: 'publish' }) }),
      row('m8', 42, 'notes', 'Merge the login fix', { version: SHA('8'), ...(published ? { can: 'revert' } : { live: true }) }),
      row('p2', 130, 'notes-pr41@1', 'Handle expired sessions'),
      row('m5', 190, 'notes', 'Add search', { by: 'owner', version: SHA('5'), can: 'revert' }),
      row('p1', 300, 'notes-print-dark', 'Dark mode for printing', { state: 'failed', error: 'the build failed' }),
      row('p0', 1500, 'notes-pr41@1', 'Fix the login redirect'),
      row('m3', 2900, 'notes', 'Faster startup', { by: 'owner', ms: 44_000, version: SHA('3'), can: 'revert', did: 'reverted' }),
      row('q1', 4400, 'notes-print-dark', 'Print stylesheet'),
      row('m1', 7300, 'notes', 'Upgrade to Postgres 17', { by: 'agent', ms: 71_000, version: SHA('1'), can: 'revert' }),
    ],
    keepsData: true, previews: { on: true, seed: { service: 'web', command: 'node scripts/seed.js' } },
  };
}

function branchesOf(name: string) {
  const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  if (name !== 'notes') return { branches: [] };
  return { branches: ['offline-mode', 'shortcuts', 'try/markdown-tables', 'faster-sync', 'import-from-keep', 'colour-tags', 'widgets'].map((n, i) => ({ name: n, sha: SHA('b'), at: at(3 + i * i * 17), subject: n, color: 4 + (i % 4) })) };
}

function previewsOf(name: string) {
  if (name !== 'notes') return { settings: { on: false }, previews: [], failed: {} };
  return {
    settings: { on: true, seed: { service: 'web', command: 'node scripts/seed.js' } },
    previews: [
      { name: 'notes-pr42', of: 'notes', pr: 42, sha: '7d2e1f0c9b8a', title: 'Tag filters in the sidebar', url: 'https://github.com/braven/notes/pull/42', author: 'braven', branch: 'tag-filters', port: 21042, localUrl: 'http://tubs.local:21042', publicUrl: 'https://notes-pr42.tubs.dev' },
      { name: 'notes-pr39', of: 'notes', pr: 39, sha: '1a9c4e7b2d0f', title: 'Dark mode for printing', url: 'https://github.com/braven/notes/pull/39', author: 'mika', branch: 'print-dark', manual: true, port: 21039, localUrl: 'http://tubs.local:21039' },
    ],
    failed: { '44': { sha: 'c0ffee1', error: 'the build failed, so nothing changed: npm ci exited with code 1', at: new Date().toISOString() } },
  };
}

function snapshots(name: string) {
  const s = (id: string, ms: number, reason: string, by: string, bytes: number, code: string, note?: string) => ({ id, at: ago(ms), reason, by, bytes, code, ...(note ? { note } : {}) });
  const list = [
    s('20261124T081500000Z-a1b2', 300_000, 'deploy', 'github', 18_400_000, SHA('a'), 'Deployed braven/notes@9999c1f'),
    s('20261124T020000000Z-c3d4', 6 * 3_600_000, 'schedule', 'tubd', 18_100_000, SHA('a')),
    s('20261123T191200000Z-e5f6', 13 * 3_600_000, 'manual', 'owner', 17_900_000, SHA('7'), 'Before the tag migration'),
    s('20261122T020000000Z-0a1b', 54 * 3_600_000, 'schedule', 'tubd', 16_200_000, SHA('5')),
  ];
  const mine = name === 'notes' ? list.map((x, i) => (i > 0 ? { ...x, offsite: x.at } : x)) : [];
  return { snapshots: mine, limits: { maxCount: 10, maxBytes: 2 * 1024 ** 3, everyHours: 24, own: [] }, bytes: mine.reduce((n, x) => n + x.bytes, 0), hasData: name !== 'chiambucket-archive' };
}
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A tub's boot log: its services started 4 minutes ago, the db first, the web app waiting for it. */
function bootLog(tub: Record<string, unknown>) {
  const services = (tub.services as { service: string; state: string; health: string; exitCode: number }[]) ?? [];
  if (!services.some((x) => x.state === 'running')) return { services: services.map((x) => ({ ...x, restarts: 0 })), lines: [], truncated: false };
  const t0 = Date.now() - 240_000;
  const at = (ms: number) => new Date(t0 + ms).toISOString();
  const lines = [
    [0, 'db', 'PostgreSQL Database directory appears to contain a database; Skipping initialization'],
    [180, 'db', '2026-11-27 09:12:01.204 UTC [1] LOG:  starting PostgreSQL 17.2 on x86_64-pc-linux-musl'],
    [260, 'db', '2026-11-27 09:12:01.290 UTC [1] LOG:  listening on IPv4 address "0.0.0.0", port 5432'],
    [410, 'db', '2026-11-27 09:12:01.430 UTC [1] LOG:  database system is ready to accept connections'],
    [900, 'web', '> notes@1.4.0 start'],
    [905, 'web', '> node dist/server.js'],
    [1400, 'web', 'waiting for db:5432 …'],
    [1650, 'web', 'connected to db, 3 migrations already applied'],
    [1700, 'web', 'public url https://notes.chiambucket.com (from deployment.yaml)'],
    [1720, 'web', 'listening on :3000'],
    [61_000, 'web', 'GET / 200 4ms'],
    [61_200, 'web', 'GET /api/notes?tag=ideas 200 11ms'],
    [125_000, 'db', '2026-11-27 09:14:06.002 UTC [27] LOG:  checkpoint starting: time'],
    [125_400, 'db', '2026-11-27 09:14:06.410 UTC [27] LOG:  checkpoint complete: wrote 12 buffers (0.1%)'],
    [180_300, 'web', 'POST /api/notes 201 18ms'],
  ].map(([ms, service, text]) => ({ at: at(ms as number), service: services.some((x) => x.service === service) ? service : services[0]!.service, text }));
  return { since: at(0), services: services.map((x, i) => ({ ...x, startedAt: at(i * 900), restarts: x.state === 'restarting' ? 4 : 0 })), lines, truncated: false };
}

/** A number that looks random but is the same every time for the same seed. */
function wobble(seed: string, i: number): number {
  let x = 2166136261;
  for (const c of `${seed}:${i}`) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
  return ((x >>> 0) % 1000) / 1000;
}

/** Who collects, and which tubs are left out, for this page load (the analytics settings). */
const analyticsMode = new Map<string, string>();
const analyticsOff = new Map<string, Set<string>>();
const anModeOf = (mode: string) => analyticsMode.get(mode) ?? (mode === 'analytics-off' ? 'off' : 'local');
const anOffOf = (mode: string) => analyticsOff.get(mode) ?? analyticsOff.set(mode, new Set(['old-blog'])).get(mode)!;
const AN_BUSY: Record<string, number> = { notes: 1, 'chiambucket-archive': 2.6, flashdeck: 0.7, jellyfin: 0.15 };
/** Traffic analytics on, for this page load. */
const trafficSet = new Map<string, boolean>();
const anTrafficOf = (mode: string) => trafficSet.get(mode) ?? !(mode === 'traffic-off' || mode === 'analytics-off');
/** Tubs whose pages don't carry the tag (an app you didn't write): their visitors come from the requests. */
const UNTAGGED = new Set(['jellyfin']);
const TR_BUSY: Record<string, number> = { 'chiambucket-archive': 2.6, flashdeck: 0.7, jellyfin: 1.4 };

/** The routes a version of tubd answers, from a list of its actions. The wording tub's pack writes today's. */
async function actionsOf(version: string): Promise<Registry> {
  const lines = (await readFile(path.join(HERE, `actions-${version}.txt`), 'utf8')).trim().split('\n');
  return new Registry(lines.map((line) => {
    const [method, at] = line.split(' ') as ['GET' | 'POST' | 'PUT' | 'DELETE', string];
    return action({ id: line, method, path: at, group: 'owner', title: line, doc: '', input: {}, run: () => undefined });
  }));
}

/** A tub's traffic as src/modules/analytics/traffic.ts reports it. */
function trafficReport(name: string, hostnames: string[], range: string, mode: string) {
  const busy = mode === 'analytics-empty' || !hostnames.length ? 0 : (TR_BUSY[name] ?? 0.3);
  const hourly = range === '24h';
  const n = hourly ? 24 : range === '7d' ? 7 : range === '30d' ? 30 : 90;
  const step = hourly ? 3600_000 : 86400_000;
  const end = Math.floor(Date.now() / step) * step + step;
  const series = Array.from({ length: n }, (_, i) => {
    const t = end - (n - i) * step;
    const d = new Date(t);
    // Films in the evening; quieter in the small hours.
    const shape = hourly ? 0.15 + Math.max(0, Math.sin(((d.getHours() - 10) / 24) * Math.PI * 2)) : [1, 0.7, 0.65, 0.7, 0.75, 0.95, 1.1][d.getDay()]!;
    const visitors = Math.round(busy * (hourly ? 3 : 40) * shape * (0.75 + 0.5 * wobble(name, i + 7)));
    const requests = Math.round(visitors * (22 + 10 * wobble(name, i + 3)) + busy * (hourly ? 30 : 700));
    const errors = wobble(name, i + 41) > 0.82 ? Math.max(1, Math.round(requests * 0.012)) : 0;
    return { t: new Date(t).toISOString(), requests, views: Math.round(visitors * 2.1), visitors, errors, bytesOut: requests * 180_000 };
  });
  const sum = (k: 'requests' | 'views' | 'visitors' | 'errors' | 'bytesOut') => series.reduce((a, x) => a + x[k], 0);
  const requests = sum('requests');
  const visitors = Math.round(sum('visitors') * (hourly ? 1 : 0.7));
  const s5xx = sum('errors');
  const bots = Math.round(requests * 0.09);
  const share = (rows: [string, number][], of: number) => (of ? rows.map(([k, f]) => [k, Math.max(1, Math.round(of * f))] as const) : []);
  const film = name === 'jellyfin';
  const paths: [string, number, number, number][] = film
    ? [['/Videos/8f3c…/stream.mp4', 0.31, 0, 1480], ['/Items/8f3c…/Images/Primary', 0.22, 0, 38], ['/Sessions/Playing/Progress', 0.18, 0, 12], ['/web/index.html', 0.08, 0.08, 9], ['/System/Info/Public', 0.06, 0, 4], ['/Users/AuthenticateByName', 0.02, 0, 160]]
    : [['/', 0.3, 0.3, 14], ['/assets/app.js', 0.22, 0, 3], ['/api/decks', 0.16, 0, 42], ['/play', 0.1, 0.1, 18], ['/favicon.ico', 0.05, 0, 1]];
  return {
    range,
    from: series[0]?.t,
    to: new Date(end).toISOString(),
    tzOffset: 0,
    totals: { requests, views: sum('views'), visitors, bots, bytesIn: Math.round(requests * 900), bytesOut: sum('bytesOut'), s2xx: Math.round(requests * 0.86), s3xx: Math.round(requests * 0.09), s4xx: Math.round(requests * 0.04), s5xx, errorRate: requests ? Math.round((1000 * s5xx) / requests) / 10 : null, p50: requests ? 24 : null, p95: requests ? 310 : null, p99: requests ? 1850 : null },
    previous: { requests: Math.round(requests * 0.88), views: Math.round(sum('views') * 0.9), visitors: Math.round(visitors * 0.92) },
    series,
    paths: requests ? paths.map(([path, f, , ms]) => ({ path, requests: Math.round(requests * f), views: 0, errors: path.startsWith('/Users') ? 3 : 0, bytesOut: Math.round(sum('bytesOut') * f), avgMs: ms })) : [],
    pages: requests ? paths.filter(([, , v]) => v > 0).map(([path, , v]) => ({ path, pageviews: Math.max(1, Math.round(sum('views') * v * 3)) })) : [],
    statuses: share([['200', 0.8], ['206', 0.06], ['304', 0.09], ['404', 0.03], ['401', 0.01], ['502', 0.004]], requests).map(([status, r]) => ({ status, requests: r })),
    bots: share([['Googlebot', 0.32], ['GPTBot (OpenAI)', 0.24], ['ClaudeBot (Anthropic)', 0.14], ['Uptime monitors', 0.18], ['Scripts', 0.12]], bots).map(([b, r]) => ({ name: b, requests: r, ai: /OpenAI|Anthropic/.test(b) })),
    referrers: share([['Direct', 0.7], ['google.com', 0.14], ['reddit.com', 0.09], ['discord.com', 0.07]], visitors).map(([source, v]) => ({ source, visitors: v })),
    countries: share([['SG', 0.52], ['MY', 0.21], ['AU', 0.1], ['US', 0.08], ['Unknown', 0.09]], visitors).map(([country, v]) => ({ country, visitors: v })),
    devices: share([['desktop', 0.34], ['mobile', 0.41], ['tablet', 0.25]], visitors).map(([d, v]) => ({ name: d, visitors: v })),
    browsers: share([['Chrome', 0.38], ['Safari', 0.33], ['Other', 0.21], ['Firefox', 0.08]], visitors).map(([d, v]) => ({ name: d, visitors: v })),
    systems: share([['iOS', 0.31], ['Android', 0.24], ['macOS', 0.18], ['Windows', 0.15], ['Other', 0.12]], visitors).map(([d, v]) => ({ name: d, visitors: v })),
    live: { requests: busy ? Math.round(busy * 120) : 0, visitors: busy ? Math.round(busy * 2.2) : 0 },
  };
}

/** A tub's figures as src/modules/analytics/core.ts reports them: busy tubs have more. */
function analyticsReport(tub: { name: unknown; publics?: { addresses: string[] }[] }, range: string, mode: string) {
  const name = String(tub.name);
  const hostnames = (tub.publics ?? []).flatMap((x) => x.addresses);
  const am = anModeOf(mode);
  const off = anOffOf(mode).has(name);
  const trafficOn = anTrafficOf(mode);
  const traffic = trafficOn && !off ? trafficReport(name, hostnames, range, mode) : null;
  const base = { tub: name, mode: am, trafficOn, off, hostnames, tag: '<script defer src="/_shebang/analytics.js"></script>', traffic };
  if (am === 'off' || off) return { ...base, source: null, basis: traffic ? 'traffic' : null };
  const busy = mode === 'analytics-empty' || !hostnames.length || UNTAGGED.has(name) ? 0 : (AN_BUSY[name] ?? 0.3);
  const hourly = range === '24h';
  const n = hourly ? 24 : range === '7d' ? 7 : range === '30d' ? 30 : 90;
  const step = hourly ? 3600_000 : 86400_000;
  const end = Math.floor(Date.now() / step) * step + step;
  const series = Array.from({ length: n }, (_, i) => {
    const t = end - (n - i) * step;
    const d = new Date(t);
    // Busier in the day, quieter at weekends, a little growth over the range.
    const shape = hourly ? 0.25 + Math.max(0, Math.sin(((d.getHours() - 6) / 24) * Math.PI * 2)) : [0.6, 1, 0.95, 1, 0.9, 0.8, 0.55][d.getDay()]!;
    const visitors = Math.round(busy * (hourly ? 9 : 120) * shape * (0.75 + 0.5 * wobble(name, i)) * (0.8 + (0.4 * i) / n));
    return { t: new Date(t).toISOString(), visitors, pageviews: Math.round(visitors * (1.6 + wobble(name, i + 99))) };
  });
  const visitors = Math.round(series.reduce((a, x) => a + x.visitors, 0) * (hourly ? 1 : 0.72));
  const pageviews = series.reduce((a, x) => a + x.pageviews, 0);
  const share = (rows: [string, number][]) => rows.map(([k, f]) => [k, Math.max(1, Math.round(visitors * f))] as const).filter(() => visitors > 0);
  const live = busy ? Math.round(busy * 4.6) : 0;
  return {
    ...base,
    source: am,
    basis: busy ? 'tag' : traffic ? 'traffic' : 'tag',
    range,
    from: series[0]?.t,
    to: new Date(end).toISOString(),
    tzOffset: 0,
    totals: { visitors, pageviews, events: busy ? Math.round(visitors * 0.18) : 0, viewsPerVisitor: visitors ? Math.round((pageviews / visitors) * 100) / 100 : null },
    previous: { visitors: Math.round(visitors * 0.84), pageviews: Math.round(pageviews * 0.9) },
    series,
    pages: share(name === 'notes' ? [['/', 0.62], ['/notes', 0.41], ['/notes/2026-12-01-quiet-tools', 0.22], ['/about', 0.11], ['/notes/how-tubs-works', 0.09], ['/search', 0.05]] : [['/', 0.7], ['/play', 0.4], ['/decks', 0.21], ['/settings', 0.06]]).map(([path, v]) => ({ path, pageviews: Math.round(v * 1.8), visitors: v })),
    referrers: share([['Direct', 0.46], ['google.com', 0.24], ['news.ycombinator.com', 0.13], ['github.com', 0.08], ['bsky.app', 0.05]]).map(([source, v]) => ({ source, visitors: v })),
    countries: share([['SG', 0.38], ['US', 0.22], ['MY', 0.12], ['GB', 0.08], ['DE', 0.06], ['Unknown', 0.03]]).map(([country, v]) => ({ country, visitors: v })),
    devices: share([['desktop', 0.58], ['mobile', 0.38], ['tablet', 0.04]]).map(([d, v]) => ({ name: d, visitors: v })),
    browsers: share([['Chrome', 0.52], ['Safari', 0.31], ['Firefox', 0.1], ['Edge', 0.06]]).map(([d, v]) => ({ name: d, visitors: v })),
    systems: share([['macOS', 0.34], ['iOS', 0.27], ['Windows', 0.21], ['Android', 0.12], ['Linux', 0.06]]).map(([d, v]) => ({ name: d, visitors: v })),
    events: busy
      ? [
          { name: name === 'notes' ? 'subscribe' : 'deck_finished', count: Math.round(visitors * 0.11), visitors: Math.round(visitors * 0.09), props: [{ key: name === 'notes' ? 'from' : 'deck', values: name === 'notes' ? [{ value: 'footer', count: Math.round(visitors * 0.07) }, { value: 'post', count: Math.round(visitors * 0.04) }] : [{ value: 'japanese-n5', count: 41 }, { value: 'capitals', count: 17 }] }] },
          { name: 'search', count: Math.round(visitors * 0.07), visitors: Math.round(visitors * 0.05), props: [] },
        ]
      : [],
    live: { visitors: live, pages: live ? [{ path: '/', visitors: Math.ceil(live / 2) }, { path: name === 'notes' ? '/notes/2026-12-01-quiet-tools' : '/play', visitors: Math.floor(live / 2) }].filter((x) => x.visitors) : [] },
  };
}

function tubs() {
  const vs = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ service: `v${n}`, port: 8080, hostPort: n === 1 ? 20010 : 20000 + n, url: lan(n === 1 ? 20010 : 20000 + n), addresses: [`chiambucket-v${n}.ocrelo.com`] }));
  vs[0]!.addresses.push('chiambucket-archive.ocrelo.com');
  vs[3]!.addresses = [];
  return {
    flashdeck: { name: 'flashdeck', meshWanted: true, limits: { mode: 'capped', cpus: 1.5, memory: 1024 ** 3, memoryHigh: 768 * 1024 ** 2, pids: 500 }, port: 20011, url: lan(20011), domain: 'flashdeck.ocrelo.com', publicUrl: 'https://flashdeck.ocrelo.com', publics: [{ service: 'web', port: 3000, hostPort: 20011, url: lan(20011), addresses: ['flashdeck.ocrelo.com'] }], authProvider: 'clerk', icon: 'gamepad-2', color: '#ff9f1c', createdAt: '2026-11-18T10:00:00Z', services: [{ service: 'web', state: 'running', health: 'healthy', exitCode: 0 }, { service: 'db', state: 'restarting', health: '', exitCode: 1 }] },
    beadreader: { name: 'beadreader', version: SHA('b'), source: { repo: 'braven/beadreader', url: '', branch: 'main', dir: '', sha: SHA('4'), checkedAt: ago(20_000), failed: { sha: SHA('e'), at: ago(600_000), error: 'the tub did not pass checks: compose.yaml: service app uses a named volume (db-data); keep data under the tub folder' }, htmlUrl: 'https://github.com/braven/beadreader/tree/main', webhook: false }, port: 20012, url: lan(20012), publics: [{ service: 'app', port: 80, hostPort: 20012, url: lan(20012), addresses: [] }], createdAt: '2026-11-10T10:00:00Z', services: [{ service: 'app', state: 'exited', health: '', exitCode: 0 }] },
    'chiambucket-archive': { name: 'chiambucket-archive', port: 20010, url: lan(20010), domain: 'chiambucket-v1.ocrelo.com', publicUrl: 'https://chiambucket-v1.ocrelo.com', publics: vs, paused: ['chiambucket-v2.ocrelo.com'], gate: { user: 'guest', since: '2026-12-13T10:00:00Z' }, icon: 'archive', color: '#4d9de0', createdAt: '2026-11-23T10:00:00Z', services: [...['site-v5', 'site-v6', 'site-v7'], ...vs.map((v) => v.service)].map((s) => ({ service: s, state: 'running', health: s.startsWith('site') ? 'healthy' : '', exitCode: 0 })) },
    jellyfin: { name: 'jellyfin', tags: ['starred'], maintenance: { message: 'Moving the library to the new disk. Back by 6 pm.', since: '2026-12-13T10:00:00Z' }, limits: { mode: 'fair', priority: 'high' }, group: 'Media', app: 'jellyfin', port: 20020, url: lan(20020), domain: 'films.ocrelo.com', publicUrl: 'https://films.ocrelo.com', publics: [{ service: 'jellyfin', port: 8096, hostPort: 20020, url: lan(20020), addresses: ['films.ocrelo.com'] }], createdAt: '2026-11-25T10:00:00Z', services: [{ service: 'jellyfin', state: 'running', health: 'healthy', exitCode: 0 }] },
    sonarr: { name: 'sonarr', group: 'Media', app: 'sonarr', port: 20021, url: lan(20021), publics: [{ service: 'sonarr', port: 8989, hostPort: 20021, url: lan(20021), addresses: [] }], createdAt: '2026-11-25T10:00:00Z', services: [{ service: 'sonarr', state: 'running', health: '', exitCode: 0 }] },
    radarr: { name: 'radarr', group: 'Media', app: 'radarr', port: 20022, url: lan(20022), publics: [{ service: 'radarr', port: 7878, hostPort: 20022, url: lan(20022), addresses: [] }], createdAt: '2026-11-25T10:00:00Z', services: [{ service: 'radarr', state: 'exited', health: '', exitCode: 0 }] },
    minecraft: { name: 'minecraft', icon: 'pickaxe', color: '#4ade80', port: 20025, url: lan(20025), publics: [{ service: 'server', port: 25565, hostPort: 20025, url: lan(20025), addresses: [] }], createdAt: '2026-11-26T10:00:00Z', services: [{ service: 'server', state: 'paused', health: '', exitCode: 0 }, { service: 'backup', state: 'paused', health: '', exitCode: 0 }] },
    homepage: { name: 'homepage', tags: ['core'], icon: 'layout-dashboard', color: '#22c55e', port: 20023, url: lan(20023), publics: [{ service: 'homepage', port: 3000, hostPort: 20023, url: lan(20023), addresses: [] }], createdAt: '2026-11-21T10:00:00Z', services: [{ service: 'homepage', state: 'running', health: '', exitCode: 0 }] },
    'old-blog': { name: 'old-blog', tags: ['hidden', 'archive'], icon: 'newspaper', port: 20024, url: lan(20024), publics: [{ service: 'web', port: 80, hostPort: 20024, url: lan(20024), addresses: [] }], createdAt: '2026-10-02T10:00:00Z', services: [{ service: 'web', state: 'exited', health: '', exitCode: 0 }] },
    notes: { name: 'notes', disk: 'sparse', mesh: 'notes-tub', icon: 'notebook-pen', color: '#f5d547', project: 'notes', tags: ['writing', 'starred'], version: SHA('c'), source: { repo: 'braven/notes', url: '', branch: 'main', dir: 'apps/notes', sha: SHA('9'), checkedAt: ago(40_000), htmlUrl: 'https://github.com/braven/notes/tree/main/apps/notes', webhook: true, build: { pack: 'railpack', port: 3000, startCmd: 'node server.js' }, onFailure: 'revert' }, port: 20001, url: lan(20001), external: [{ url: 'https://notes.chiambucket.com', via: 'Nginx Proxy Manager', service: 'web' }], publics: [{ service: 'web', port: 3000, hostPort: 20001, url: lan(20001), addresses: [] }], authProvider: 'custom', createdAt: '2026-11-20T10:00:00Z', services: [{ service: 'web', state: 'running', health: '', exitCode: 0 }, { service: 'db', state: 'running', health: 'healthy', exitCode: 0 }] },
  } as Record<string, Record<string, unknown>>;
}

/** The dashboard's address, per state: taken in dash-taken, private in dash-private. */
function dashAddr(mode: string) {
  if (mode === 'fresh') return { name: 'home', public: true, state: 'waiting' };
  if (mode === 'dash-taken') return { name: 'tub', host: 'tub.ocrelo.com', public: true, state: 'taken', error: 'tub.ocrelo.com is taken: it already has a DNS record that tubd did not make. Choose another name.' };
  return { name: 'tub', host: 'tub.ocrelo.com', public: mode !== 'dash-private', state: 'reserved' };
}

/** Onboarding states of the web addresses step: no domain and LAN only, no account yet, tubs.dev taken, tubs.dev on, own domain with tubs.dev to come, an account outside the beta. */
const WEB_MODES = ['web-zones', 'web-lan', 'web-account', 'web-taken', 'web-relay', 'web-extra', 'web-extra-on', 'web-own', 'web-public'];
/** States where the connected shebang account is not in the Shebang services beta. */
const isPublic = (mode: string) => mode === 'public' || mode === 'web-public';
/**
 * An owner signed in with a shebang account, by what the account gives Tubs:
 * owner-email (a name and an email), owner-name, owner-bare (neither). With
 * -other, shebang services are connected to someone else's account.
 * owner-older is an older tubd opened from Tubs Desktop: it sends the ID as the email.
 */
function ownerState(mode: string) {
  const m = /^owner-(email|name|bare|older)(-other)?$/.exec(mode);
  if (!m) return;
  const [, gives, other] = m;
  const id = '6f1d2c0e-94b7-4c35-8a1e-52d07be3f9a8';
  const older = gives === 'older';
  const email = gives === 'email' ? 'sam@example.com' : undefined;
  return {
    session: {
      kind: 'owner', username: email ?? 'owner', methods: { password: false, sherlock: true },
      shebangEmail: older ? id : email, shebangName: gives === 'bare' || older ? undefined : 'Sam Rivers', shebangAvatar: '/v1/mock-avatar.svg',
      shebangAccount: { sub: id, clientId: 'test-client' },
    },
    // Services keep their own account's email, whatever the sign-in gives.
    services: {
      email: gives === 'bare' ? undefined : other ? 'studio@example.org' : 'sam@example.com',
      avatar: other ? '/v1/mock-avatar-other.svg' : '/v1/mock-avatar.svg', ...(other || older ? {} : { sameAccount: true }),
    },
  };
}
const fresh = (mode: string) => mode === 'fresh' || WEB_MODES.includes(mode);

function tunnel(mode: string, agreed: boolean, mobile = false) {
  const name = fresh(mode) ? 'sunny-tubs' : 'tub';
  const relay = { domain: 'tubs.dev', name, connected: false, agreed, account: agreed && mode !== 'web-account' && mode !== 'fresh', beta: !isPublic(mode), mobile };
  // tubs.dev runs on frp: frps reports healthy (or idle, with no addresses yet), one connection, no edges.
  const relayOne = { domain: 'tubs.dev', via: 'relay', tunnelName: `tubsdev-${name}`, status: 'healthy', connections: 1, edges: [], connector: 'running' };
  const dash = (host?: string) => (host ? { name, host, public: true, state: 'reserved' } : { name, public: true, state: 'waiting' });
  if (mode === 'web-relay') return { enabled: true, connect: true, ...relayOne, tunnels: [relayOne], dashboard: `${name}.tubs.dev`, dashboardAddress: dash(`${name}.tubs.dev`), relay: { ...relay, connected: true } };
  // Settings with nothing connected yet, and with Cloudflare waiting for a domain to be picked.
  if (mode === 'no-domain' || mode === 'no-domain-zones') return { enabled: false, connect: true, dashboardAddress: dash(), relay, ...(mode === 'no-domain-zones' ? { zones: ['example.com', 'example.org'] } : {}) };
  if (mode === 'web-zones') return { enabled: false, connect: true, dashboardAddress: dash(), relay, zones: ['example.com', 'example.org'] };
  if (fresh(mode) && !mode.startsWith('web-extra')) return { enabled: false, connect: true, dashboardAddress: mode === 'fresh' ? dashAddr(mode) : dash(), relay };
  const edges = [{ colo: 'sin07', since: ago(7_200_000) }, { colo: 'sin12', since: ago(7_200_000) }, { colo: 'kul01', since: ago(3_600_000) }, { colo: 'kul02', since: ago(3_600_000) }];
  const one = { domain: 'ocrelo.com', via: 'login', tunnelName: 'tubd-cb17af', status: 'healthy', connections: 4, edges, connector: 'running' };
  const two = { domain: 'shebang.pro', via: 'token', tunnelName: 'tubd-cb17af-3e9a', status: 'degraded', connections: 2, edges: edges.slice(0, 2), connector: 'running' };
  if (mode === 'web-extra') return { enabled: true, connect: true, ...one, tunnels: [one], dashboard: `${name}.ocrelo.com`, dashboardAddress: dash(`${name}.ocrelo.com`), relay };
  const also = {};
  if (mode === 'web-extra-on') return { enabled: true, connect: true, ...one, tunnels: [one, relayOne], dashboard: `${name}.ocrelo.com`, dashboardAddress: { ...dash(`${name}.ocrelo.com`), ...also }, relay: { ...relay, connected: true } };
  if (mode === 'connecting') return { enabled: true, connect: true, ...one, tunnels: [one], dashboard: 'tub.ocrelo.com', login: { state: 'setting-up' }, dashboardAddress: dashAddr(mode), relay };
  if (mode === 'public') return { enabled: true, connect: true, ...one, tunnels: [one], dashboard: 'tub.ocrelo.com', dashboardAddress: dashAddr(mode), relay: { ...relay, account: true } };
  // Settings: two domains of the owner's own, tubs.dev beside them, and two through reverse proxies.
  const proxies = [
    { domain: 'home.lan.example', kind: 'npm', reach: 'host', host: '192.168.1.20', url: 'http://192.168.1.10:81', user: 'admin@example.com', password: true, ssl: true, email: 'me@example.com', appliedAt: ago(3_600_000) },
    { domain: 'braven.dev', kind: 'direct', reach: 'network', email: 'me@example.com', connector: 'running', error: mode === 'proxy-error' ? 'direct: ports 80 and 443 on this machine are already taken, by another web server or proxy' : undefined },
  ];
  return { enabled: true, connect: true, ...one, tunnels: [one, two, relayOne], proxies,
    ...(mode==='sharing-guest'?{sharedProxy:{domain:'example.com',avatar:'/mock-avatar.svg',name:'Studio',max:3,labels:['notes']}}:{}), dashboard: 'tub.ocrelo.com', dashboardAddress: { ...dashAddr(mode), ...also }, relay: { ...relay, account: true, connected: true } };
}

/** The answer with what the switches did: when each tunnel was switched on again, or 0 while it is off. Modes: tunnel-off (one is off), tunnel-here and tunnel-stuck (the page came through one, with and without another way in). */
function switched<T extends object>(t: T, mode: string, set?: Map<string, number>) {
  const now = set ?? new Map(mode === 'tunnel-off' ? [['shebang.pro', 0]] : []);
  const { tunnels } = t as { tunnels?: { domain: string; status?: string; paused?: boolean }[] };
  for (const [i, x] of (tunnels ?? []).entries()) {
    const at = now.get(x.domain);
    if (at === undefined) continue;
    // Off, it has nothing to say about how it is doing.
    if (!at) tunnels![i] = Object.fromEntries(Object.entries({ ...x, paused: true }).filter(([k]) => !['status', 'connections', 'edges', 'connector', 'error'].includes(k))) as typeof x;
    else x.status = Date.now() - at < 1500 ? 'inactive' : 'healthy';
  }
  const ways = mode === 'tunnel-here' ? [{ kind: 'connect', url: 'https://dash.tubs.dev/#/m/i_' + 'a'.repeat(20) + '/' }] : [];
  return { ...t, ...(mode === 'tunnel-here' || mode === 'tunnel-stuck' ? { through: { domain: 'ocrelo.com', ways } } : {}) };
}

async function fixture(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-ui-files-'));
  await mkdir(path.join(dir, 'config'));
  await mkdir(path.join(dir, 'data'));
  await writeFile(path.join(dir, 'tub.yaml'), 'name: notes\npublic: { service: web, port: 3000 }\nauth: custom\n');
  await writeFile(path.join(dir, 'compose.yaml'), 'services:\n  web:\n    build: .\n    environment:\n      LOG_LEVEL: info\n  db:\n    image: postgres:17\n');
  await writeFile(path.join(dir, '.env'), 'TUB_AUTH_PROVIDER=custom\nLOG_LEVEL=info\n');
  await writeFile(path.join(dir, 'config', 'app.json'), '{\n  "theme": "dark",\n  "pageSize": 20\n}\n');
  await writeFile(path.join(dir, 'data', 'notes.db'), Buffer.from([0, 1, 2, 3]));
  return dir;
}


// ---- Widgets tubs offer (tub.yaml), their data, and the owner's grids ----------
const WIDGETS: Record<string, { widgets: { id: string; title: string; kind: string; every: number; size: { w: number; h: number }; show: string[] }[]; pages: { id: string; title: string; widgets: string[] }[] }> = {
  notes: {
    widgets: [
      { id: 'words', title: 'Words written', kind: 'number', every: 30, size: { w: 3, h: 2 }, show: ['glance', 'overview'] },
      { id: 'sync', title: 'Sync', kind: 'status', every: 30, size: { w: 3, h: 2 }, show: ['overview'] },
      { id: 'storage', title: 'Attachments', kind: 'meter', every: 60, size: { w: 3, h: 2 }, show: ['glance'] },
      { id: 'drafts', title: 'Drafts', kind: 'list', every: 30, size: { w: 6, h: 3 }, show: ['glance'] },
      { id: 'pace', title: 'Words per day', kind: 'chart', every: 300, size: { w: 6, h: 3 }, show: [] },
      { id: 'help', title: 'Handy links', kind: 'links', every: 3600, size: { w: 4, h: 2 }, show: [] },
      { id: 'backlinks', title: 'Backlinks', kind: 'number', every: 30, size: { w: 3, h: 2 }, show: [] },
    ],
    pages: [{ id: 'writing', title: 'Writing', widgets: ['words', 'pace', 'drafts', 'help', 'backlinks'] }],
  },
  flashdeck: {
    widgets: [{ id: 'due', title: 'Cards due', kind: 'number', every: 30, size: { w: 3, h: 2 }, show: ['overview'] }],
    pages: [],
  },
};
const WIDGET_DATA: Record<string, unknown> = {
  'notes/words': { kind: 'number', value: 48210, unit: 'words', change: 1204, label: 'Across 312 notes' },
  'notes/sync': { kind: 'status', state: 'Synced', detail: 'Last sync 2 minutes ago, 3 devices', tone: 'ok' },
  'notes/storage': { kind: 'meter', value: 3.2, max: 10, unit: 'GB', label: 'Images and files in notes' },
  'notes/drafts': { kind: 'list', items: [
    { title: 'Spring garden plan', detail: 'Edited 20 minutes ago', value: '1,840 words', url: 'https://notes.example/d/1' },
    { title: 'Letter to the council', detail: 'Edited yesterday', value: '620 words', tone: 'warn' },
    { title: 'Trip notes: Kyoto', detail: 'Edited 3 days ago', value: '4,112 words' },
    { title: 'Reading list', detail: 'Edited last week', value: '310 words' },
  ] },
  'notes/pace': { kind: 'chart', points: [820, 1240, 400, 1900, 2210, 1500, 980, 1320, 2650, 1780, 1204, 1610, 2020, 1890], unit: 'words', label: 'The last two weeks' },
  'notes/help': { kind: 'links', links: [{ title: 'Writing guide', url: 'https://notes.example/guide' }, { title: 'Keyboard shortcuts', url: 'https://notes.example/keys' }, { title: 'Export everything', url: 'https://notes.example/export' }] },
  'flashdeck/due': { kind: 'number', value: 37, unit: 'cards', tone: 'warn', label: '12 overdue since yesterday' },
};
/** Layouts per mock mode, so screens taken side by side don't share one. */
const layouts = new Map<string, unknown>();

/**
 * `web` serves another copy of the dashboard's files, `host` listens beyond
 * this machine, and `extra` answers a request first when it returns true (the
 * wording tub uses all three).
 */
export interface MockOptions {
  /** Takes every change unchecked. The wording tub has only tubd's folder, and the checks read the rest of the repo. */
  unchecked?: boolean;
  mode?: string;
  web?: string;
  host?: string;
  extra?: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean> | boolean;
  /** Takes a WebSocket request before the pretend shell does. */
  upgrade?: (req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => boolean;
}

/** What an agent brought to the owner, in each ask-… state. */
const ASKS: Record<string, { title: string; why: string; quiet?: boolean; steps: Record<string, unknown>[] }> = {
  'restarts-asked': { title: 'Updates', why: 'Two of your tubs lost their mesh connection.', steps: [{ type: 'card', card: 'updates', title: 'Updates' }] },
  'ask-github': { title: 'GitHub', why: 'GitHub signed out, so notes can’t deploy.', steps: [{ type: 'card', card: 'github', title: 'GitHub' }] },
  // Closed a moment ago, so it waits to be opened.
  'ask-quiet': { title: 'GitHub', why: 'GitHub signed out, so notes can’t deploy.', quiet: true, steps: [{ type: 'card', card: 'github', title: 'GitHub' }] },
  'ask-settings': { title: 'Off-site copies', why: 'Snapshots of notes only exist on this machine.', steps: [{ type: 'card', card: 'offsite', title: 'Off-site copies' }] },
  'ask-tub': { title: 'Environment', why: 'flashdeck can’t start without its missing settings.', steps: [{ type: 'card', card: 'tub-environment', tub: 'flashdeck', title: 'Environment' }] },
  'ask-flow': {
    title: 'Set up payments', why: 'flashdeck’s shop needs two keys only you have.', steps: [
      { type: 'secret', key: 'STRIPE_SECRET_KEY', title: 'Your Stripe key', about: 'Copy the secret key from Stripe.', url: 'https://dashboard.stripe.com/apikeys' },
      { type: 'secret', key: 'SMTP_PASSWORD', title: 'Your mail password' },
    ],
  },
};

/** The machines agents run on in each state, and what each agent may open on the others. */
function sshFleet(mode: string) {
  const mid = (n: number) => n.toString(16).padStart(16, '0');
  type M = { id: string; name: string; user: string; os: string; kind: string; root: boolean; docker: boolean; sshd: boolean; seenAt: string; waiting: boolean; instance?: string };
  type A = { id: string; name: string; machine?: string; off?: string; was?: string; state: string; access: Record<string, { ssh: boolean; sudo: boolean }> };
  const machine = (n: number, name: string, more: Partial<M> = {}): M => ({ id: mid(n), name, user: 'braven', os: 'linux', kind: 'server', root: false, docker: false, sshd: true, seenAt: new Date().toISOString(), waiting: false, ...more });
  if (mode === 'fresh' || mode === 'fleet-none') return { machines: [] as M[], agents: [] as A[], removed: [] as M[] };
  const machines = [
    machine(1, 'braven-agents', { docker: true, instance: 'here' }), machine(2, 'macbook', { os: 'macos', kind: 'laptop' }),
    machine(3, 'vault', { user: 'root', root: true }), machine(4, 'workshop', mode === 'agents-looks' ? { instance: 'w' } : {}),
    ...(mode === 'agents-new' ? [machine(5, 'thinkpad', { kind: 'laptop', waiting: true })] : []),
    ...(mode === 'agents-many' ? ['attic', 'garage', 'jetson', 'mini', 'rack'].map((n, i) => machine(6 + i, n)) : []),
  ];
  if (mode === 'agents-new') machines[3]!.sshd = false;
  const agent = (id: string, name: string, on?: number, state = on ? 'on' : 'unknown'): A => ({ id, name, ...(on ? { machine: mid(on) } : {}), state,
    access: state === 'on' ? Object.fromEntries(machines.filter((m) => m.id !== mid(on!) && !m.waiting).map((m) => [m.id, { ssh: !m.root, sudo: false }])) : {} });
  const agents = [
    agent('a1b2c3d4', 'claude@braven-agents', 1), agent('e5f6a7b8', 'codex@macbook', 2),
    agent('c0ffee01', 'claude@macbook', 2), agent('c0ffee02', 'hatch@workshop', 4),
    ...(mode === 'agents-new' ? [agent('c0ffee03', 'claude@thinkpad', 5, 'waiting'), agent('c0ffee04', 'deploy-bot')] : []),
    ...(mode === 'agents-many' ? ['attic', 'garage', 'jetson', 'mini', 'rack'].map((n, i) => agent(`c0ffee1${i}`, `${['gemini', 'cursor', 'copilot', 'opencode', 'claude'][i]}@${n}`, 6 + i)) : []),
  ];
  // One line of each kind: sudo on the workshop, nothing to the MacBook for hatch.
  agents[0]!.access[mid(4)] = { ssh: true, sudo: true };
  agents[3]!.access[mid(2)] = { ssh: false, sudo: false };
  return { machines, agents, removed: [] as M[] };
}

/** What flashdeck asks before it first starts, in each setup… state. */
const SETUPS: Record<string, { steps: Record<string, unknown>[]; saved?: string[]; hold?: boolean; update?: boolean; later?: boolean; failed?: string }> = {
  'setup-app': {
    hold: true, saved: ['STRIPE_SECRET_KEY'], steps: [
      { id: 'PLAN', type: 'choice', key: 'PLAN', title: 'How should people pay?', required: true, options: [
        { id: 'once', label: 'Once', about: 'They keep it for good.' },
        { id: 'monthly', label: 'Every month', about: 'They can stop at any time.' },
      ] },
      { id: 'SHOP_NAME', type: 'text', key: 'SHOP_NAME', title: 'What should receipts say?', about: 'The name people see on their card statement.', placeholder: 'Flashdeck' },
      { id: 'STRIPE_SECRET_KEY', type: 'secret', key: 'STRIPE_SECRET_KEY', title: 'Your Stripe key', about: 'Flashdeck takes payments with it.', url: 'https://dashboard.stripe.com/apikeys', required: true },
      { id: 'todo-1', type: 'todo', title: 'Turn on payouts', about: 'Stripe asks for your bank account.', url: 'https://dashboard.stripe.com/settings/payouts' },
      { id: 'values', type: 'values', title: 'More settings', fields: [{ key: 'SMTP_HOST', about: 'Your mail server' }, { key: 'SMTP_PASSWORD', hidden: true }] },
    ],
  },
  'setup-values': { hold: true, saved: ['OPENAI_API_KEY'], steps: [{ id: 'values', type: 'values', title: 'Settings', required: true, fields: [{ key: 'OPENAI_API_KEY', hidden: true, required: true }, { key: 'SMTP_HOST', about: 'Your mail server' }, { key: 'SMTP_PASSWORD', hidden: true }] }] },
  'setup-update': { update: true, steps: [{ id: 'values', type: 'values', title: 'Settings', required: true, fields: [{ key: 'MAPS_API_KEY', about: 'From Google Cloud', hidden: true, required: true }] }] },
  // Put aside: it waits on the app's own page.
  // Answered, but it would not build: Start tries again.
  'setup-failed': { hold: true, failed: 'the build failed, so nothing changed: npm ci exited 1', steps: [] },
  'setup-later': { hold: true, later: true, steps: [{ id: 'todo-1', type: 'todo', title: 'Turn on payouts', required: true }] },
};

/**
 * The machine's CPU, in percent, some minutes ago. Every range reads this one
 * history, so a longer range holds what a shorter one shows, as a real one does:
 * two quiet hours with a busy spell (a jellyfin transcode) forty minutes ago,
 * at the end of a week of quiet nights, busy evenings and a few long transcodes.
 */
function machineCpu(minutes: number) {
  const i = 239 - minutes * 2, day = 7 - minutes / 1440, before = Math.min(1, Math.max(0, (minutes - 120) / 600));
  const evening = Math.max(0, Math.sin(((((day % 1) + 1) % 1) - 0.3) * Math.PI * 1.5));
  const spells = [[1.55, 0.06, 34], [3.42, 0.1, 42], [4.8, 0.06, 22], [6.3, 0.1, 18]].reduce((x, [when, wide, high]) => x + high! * Math.exp(-(((day - when!) / wide!) ** 2)), 0);
  return 6 + 3 * Math.sin(i / 7) + 2 * Math.sin(i / 2.3) + (i > 140 && i < 165 ? 38 * Math.sin(((i - 140) / 25) * Math.PI) : 0) + before * (11 * evening + spells);
}
/** Its memory, in percent, over that same week. */
function machineMemory(minutes: number) {
  const i = 239 - minutes * 2;
  return 52 + 4 * Math.sin(i / 40) + (i > 140 && i < 170 ? 9 : 0) + (i > 200 ? 3 : 0) + Math.min(1, Math.max(0, (minutes - 120) / 600)) * 7 * Math.sin(minutes / 700);
}
/** What tubd keeps for a range: the average of each step. */
function averaged(read: (minutes: number) => number, minutes: number, step: number) {
  const parts = Math.max(1, Math.round(step / 2));
  return Math.round(Array.from({ length: parts }, (_, k) => read(minutes + (k * step) / parts)).reduce((x, v) => x + v, 0) / parts * 10) / 10;
}

export async function startMock(port = 0, opts: MockOptions = {}): Promise<{ url: string; server: http.Server; close: () => Promise<void> }> {
  const web = await WebAssets.load(opts.web ?? WEB);
  // The beta build's files (blue marks, the page tagged beta), for the beta screens.
  const webBeta = await WebAssets.load(opts.web ?? WEB, { beta: true });
  const registry = opts.unchecked ? undefined : (await import('../../src/actions/catalog/index.ts')).registry;
  const files = await fixture();
  const all = tubs();
  const providers = {
    default: 'sherlock',
    providers: [
      { id: 'sherlock', enabled: true, detail: 'https://auth.shebang.pro/auth/v1', env: [], guide: '' },
      { id: 'clerk', enabled: true, detail: 'a new Clerk application for each tub', shared: false, env: [], guide: '' },
      { id: 'custom', enabled: true, detail: 'built into each tub', env: [], guide: '' },
    ],
    usedBy: { clerk: ['flashdeck'], custom: ['notes'] },
  };
  const activity: { id: number; at: string; actor: string; agent?: string; summary: string; tub?: string; feature?: string; ok: boolean; error?: string; ms: number }[] = [
    { id: 4, at: ago(60_000), actor: 'agent', agent: 'claude@braven-agents', summary: 'Exported notes', tub: 'notes', ok: true, ms: 2_210 },
    { id: 3, at: ago(120_000), actor: 'agent', summary: 'Deployed flashdeck', tub: 'flashdeck', ok: true, ms: 48_211 },
    { id: 2, at: ago(3_600_000), actor: 'owner', summary: 'Gave chiambucket-archive another address', tub: 'chiambucket-archive', ok: false, error: 'that address is taken', ms: 310 },
    { id: 1, at: ago(86_000_000), actor: 'owner', summary: 'Created the owner account', ok: true, ms: 95 },
  ];
  /** The Shebang services agreement, per state: not answered on a first run, declined in no-services. */
  const agreed: Record<string, boolean | undefined> = { fresh: undefined, 'no-services': false, 'web-lan': false };
  /** Owners of the terms-changed state who agreed again, until the page is opened again. */
  const termsAgreed = new Set<string>();
  const oldTerms = (mode: string) => mode === 'terms-changed' && !termsAgreed.has(mode);
  const consent = (mode: string) => (mode in agreed ? agreed[mode] : true);
  /** tubs.dev switched on or off on this page, per state; forgotten on every page load. */
  const usageChoice = new Map<string, boolean>();
  const relayNow = new Map<string, boolean>();
  /** The folders on the tubs page, per state; what a page changes stays. */
  const foldersBy = new Map<string, { of: Map<string, string | null>; order: Record<string, string[]>; open: string[]; colors: Record<string, string> }>();
  const foldersOf = (mode: string) => {
    if (!foldersBy.has(mode)) foldersBy.set(mode, { of: new Map(Object.values(all).filter((t) => t.group).map((t) => [String(t.name), String(t.group)])), order: {}, open: mode === 'folder-open' ? ['Media'] : [], colors: {} });
    if (mode === 'folders' && !foldersBy.get(mode)!.of.has('flashdeck')) {
      const f = foldersBy.get(mode)!;
      for (const [t, g] of [['flashdeck', 'Play'], ['chiambucket-archive', 'Play'], ['beadreader', 'Asleep'], ['minecraft', 'Asleep']] as const) f.of.set(t, g);
      f.colors = { Play: '#9b7bff', Asleep: '#2ec4b6' };
    }
    return foldersBy.get(mode)!;
  };
  /** Tubs switched on or off the mesh on this page, forgotten on every page load. */
  const meshOn = new Map<string, boolean>();
  // How a tub deploys, changed on its page and back as it was when the page loads again.
  const sourceWas = new Map<string, unknown>();
  /** The dashboard at <name>.tubs.dev as a second address, switched on, until the page is opened again. */
  const relayDash = new Map<string, boolean>();
  const tunnelsNow = new Map<string, Map<string, number>>();
  /** The addresses that were moved to another tub, until the page is opened again. */
  const moved = new Map<string, { host: string; to: string; service: string }[]>();
  const withMoves = (list: Record<string, unknown>[], mode: string) => (moved.get(mode) ?? []).reduce((now, { host, to, service }) => now.map((t) => ({
    ...t, publics: (t.publics as { service: string; addresses: string[] }[] | undefined)?.map((p) => ({ ...p, addresses: [...p.addresses.filter((a) => a !== host), ...(t.name === to && p.service === service ? [host] : [])] })),
  })), list);
  /** Which features are on, once a test has changed them. The CDN is off in the cdn-off… states and can't start in cdn-failed. */
  const featureOn = new Map<string, boolean>();
  const features = (mode: string) => [
    { id: 'cdn', title: 'CDN & Functions', about: 'Public links for files, pages and small functions', losing: '6 links', without: 'will stop working, even in apps, but you’ll keep your files.' },
    { id: 'github', title: 'GitHub', about: 'Deploy apps when you push code to GitHub', losing: '2 apps', without: 'will keep running, but pushes won’t deploy them. GitHub will stay connected.' },
    { id: 'analytics', title: 'Visitor analytics', about: 'Track visitors, popular pages and events on your own machine', losing: '5 apps', without: 'will stop collecting new data, but you’ll keep past results.' },
    { id: 'alerts', title: 'Alerts', about: 'Get notified when something goes wrong with your apps or server', losing: '2 channels', without: 'and your settings will stay saved, but you’ll stop getting alerts, even in the phone app.' },
    { id: 'registries', title: 'Private registry access', about: 'Use saved logins to download private images for your apps', losing: '2 logins', without: 'will stay saved, but apps that need to download private images won’t deploy or update.' },
    { id: 'sharing', title: 'Sharing', about: 'Share addresses and services with other Tubs owners', losing: mode.startsWith('sharing-') ? '1 share' : undefined, without: 'will stop working but stay saved.' },
    { id: 'ssh', title: 'SSH for agents', about: 'Let agents use SSH on machines you approve', losing: '4 agents', without: 'won’t be able to open new SSH connections after about 5 minutes, but you’ll keep their permissions.' },
    { id: 'offsite', title: 'Off-site copies', about: 'Save a copy of every snapshot in your own S3 bucket', ownSwitch: true, losing: undefined, without: undefined },
  ].map(({ losing, without, ...f }) => {
    const on = featureOn.get(`${mode} ${f.id}`) ?? !mode.startsWith(f.id === 'analytics' ? 'visits-off' : f.id + '-off');
    const reason = !on ? undefined : f.id === 'cdn' && mode === 'cdn-failed' ? 'Port 7072 is already in use.' : f.id === 'offsite' && mode === 'offsite-failed' ? 'The off-site settings can’t be read (.tubd/offsite.json).'
      : f.id === 'ssh' && mode === 'ssh-failed' ? 'The SSH permissions can’t be read (.tubd/ssh/access.json).' : undefined;
    return { ...f, on, state: reason ? 'failed' : on ? 'on' : 'off', ...(reason ? { reason } : {}), ...(on && !reason && losing && mode !== 'empty' ? { losing, without } : {}) };
  });
  /** What an agent asked the owner for, per ask-… state, until the page is opened again. */
  const asks = new Map<string, Record<string, unknown> & { results: unknown[] }>();
  const askOf = (mode: string) => {
    const made = ASKS[mode];
    if (made && !asks.has(mode)) asks.set(mode, { id: 'a5c0ffee1234', agent: 'claude@braven-agents', state: 'waiting', settled: made.steps.map(() => false), ...made, results: made.steps.map(() => null) });
    return asks.get(mode);
  };
  /** The mesh switch for every tub, per state, until the page is opened again. */
  const leftFleet = new Set<string>();
  const fleetLinks = new Map<string, { connected: boolean, enabled: boolean, agreed: boolean }>();
  const meshAll = new Map<string, boolean>();
  const heads = new Map<string, Record<string, unknown>>();
  const meshStatus = (mode: string) => {
    const on = meshAll.get(mode) ?? (mode !== 'mesh-off' && consent(mode) === true && !fresh(mode) && !isPublic(mode));
    const running = mode === 'mesh-sync';
    return { on, sync: { running, done: running ? 2 : 0, total: running ? 5 : 0, ...(running ? { current: 'jellyfin' } : {}), errors: running ? {} : on && mode === '' ? { 'old-blog': 'its web service sets network_mode: host, so it can\'t share a mesh sidecar' } : {} } };
  };
  const core = [
    { id: 'tubd', kind: 'tubd', label: 'The tubs daemon: dashboard, API and every tub', image: 'ghcr.io/new-kringster/tubd:0.25.0', state: 'running', status: 'Up 3 days' },
    { id: 'tubd-edge-cb17af', kind: 'cloudflared', label: 'Cloudflare Tunnel connector: your own domain', image: 'cloudflare/cloudflared:2025.11.1', state: 'running', status: 'Up 3 days' },
    { id: 'tubd-edge-relay-tub', kind: 'frpc', label: 'tubs.dev relay connector', image: 'fatedier/frpc:v0.72.0', state: 'running', status: 'Up 5 hours' },
  ];
  const sshNow = new Map<string, ReturnType<typeof sshFleet>>();
  let older: Registry | undefined, today: Registry | undefined;
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://mock');
    const mode = opts.mode ?? /(?:^|;\s*)mock=([a-z-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    let sent: string | undefined;
    const body = async () => {
      if (sent === undefined) {
        sent = '';
        for await (const c of req) sent += c;
      }
      return sent ? (JSON.parse(sent) as Record<string, unknown>) : {};
    };
    const p = u.pathname.replace('/v1/mesh/hosted/', '/v1/mesh/head/');
    if (opts.extra && (await opts.extra(req, res, u))) return;
    if (mode === 'older') {
      older ??= await actionsOf('0.67.0');
      today ??= registry ?? await actionsOf('today');
      const there = older.match(req.method ?? 'GET', p);
      // What tubd answers for a path it doesn't know (src/api.ts), when today's tubd does.
      if ((!there || there === 'method') && typeof today.match(req.method ?? 'GET', p) === 'object') return json(there ? 405 : 404, { error: there ? 'method_not_allowed' : 'not_found' });
      if (p === '/v1/session') return json(200, { kind: 'owner', username: 'braven', methods: { password: true, sherlock: false } });
    }
    // A change is checked as tubd checks it, so the dashboard can't send here what tubd would refuse.
    if (registry && req.method !== 'GET' && (!req.headers['content-type'] || req.headers['content-type'].includes('json'))) {
      const hit = registry.match(req.method ?? '', u.pathname);
      if (hit && hit !== 'method' && !hit.action.body) {
        try {
          registry.input(hit.action, req.method ?? '', { path: hit.path, query: u.searchParams, body: await body() });
        } catch (err) {
          if (err instanceof TubError) return json(err.status, { error: err.message });
          throw err;
        }
      }
    }
    // Preview the labels exposed by the Electron host. This test-only page
    // has no preload, local files, machine list or Desktop privileges.
    if (req.method === 'GET' && p === '/' && (mode === 'workspace' || mode === 'workspace-linked')) {
      const html = await readFile(path.join(opts.web ?? WEB, 'index.html'), 'utf8');
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/html; charset=utf-8' });
      return res.end(html.replace('<html lang="en"', '<html lang="en" data-tubs-desktop="true" data-tubs-workspace="true"'));
    }
    if (opts.host === undefined && p === '/_setup' && mode === 'installer') {
      const { browserLink } = await import('../../src/bootstrap.ts');
      return browserLink(res);
    }
    if (p === '/v1/remote-dashboard' && req.method === 'GET' && mode.startsWith('remote-')) {
      const { remotePage } = await import('../../src/remote-page.ts');
      return remotePage(res, { enabled: mode !== 'remote-off', online: mode === 'remote-online' }, 'Studio');
    }
    if (p === '/mock-avatar.svg' || p === '/v1/mock-avatar.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
        <path fill="#9badcf" d="M0 0h64v64H0z"/><path fill="#263450" d="M3 64q4-21 29-21t29 21"/>
        <path fill="#ebac84" d="M25 38h14v9q-7 9-14 0z"/><ellipse cx="32" cy="28" rx="16" ry="18" fill="#ffd2ad"/>
        <path fill="#31242e" d="M16 30Q7 8 25 8q23-10 25 12l-2 11-5-11q-12 7-22 3l-5 9Z"/>
        <g stroke="#322831" fill="none" stroke-width="1.8"><circle cx="25" cy="30" r="5"/><circle cx="39" cy="30" r="5"/><path d="M30 30h4m-6 8q4 4 8 0"/></g></svg>`);
    }
    if (p === '/v1/mock-avatar-other.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
        <path fill="#d9a441" d="M0 0h64v64H0z"/><path fill="#5b2f1d" d="M3 64q4-21 29-21t29 21"/><circle cx="32" cy="27" r="16" fill="#8f5a3c"/>
        <path fill="#1f1512" d="M15 27Q14 7 32 7t17 20q-8-10-17-10t-17 10Z"/></svg>`);
    }
    if (p === '/embed/account') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><meta name="viewport" content="width=device-width"><style>
        html{color-scheme:dark;background:#323335}body{margin:0;font:14px system-ui;color:#f6f6f2}section,header{background:#242527;border-radius:16px;padding:16px;margin-bottom:12px}
        header,div{display:flex;align-items:center;gap:12px}div+div{border-top:1px solid #ffffff18;padding-top:13px;margin-top:13px}
        img{width:46px;border-radius:50%}small{display:block;color:#ccc;margin-top:4px}span{margin-left:auto;color:#ddd;font-size:13px}
        h3{font-size:14px;margin:19px 0 8px}button{border:none;border-radius:24px;background:#444;color:white;padding:9px 14px;margin-left:auto}a{color:#ff948c}
        </style><header><img src="/mock-avatar.svg"><strong>Sam<small>@sam</small></strong><span>Edit</span></header>
        <h3>Sign-in and security</h3><section><div>Email<span>sam@example.com</span></div><div>Password<span>Change</span></div>
        <div>Two-factor authentication<span>Off</span></div></section><section><div>Sign-in methods<span>Google</span></div>
        <div>Connected apps<span>Tubs</span></div></section>
        <section><div>Sessions<button>Sign out</button></div></section><section><a href="#delete-account">Delete account</a></section>
        <script>const send = (type) => parent.postMessage({source:'shebang-account',type,height:document.body.scrollHeight},location.origin);
        document.querySelector('button').onclick=()=>send('signed-out');send('resize');send('ready')</script>`);
    }
    if (p === '/embed/signin') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      // shebang's page is on another address; this one is on the dashboard's own, where the dashboard takes a
      // page that loads before it says "ready" for tubd's error. So it finishes loading after its messages.
      res.write(fakeEmbed(u.searchParams));
      return void setTimeout(() => res.end(), 250);
    }
    if (!p.startsWith('/v1/')) {
      // Each page load starts over.
      if (req.method === 'GET' && p === '/') {
        for (const [name, source] of sourceWas) all[name]!.source = source;
        sourceWas.clear();
      }
      if (req.method === 'GET' && p === '/') (usageChoice.delete(mode), relayNow.delete(mode), relayDash.delete(mode), tunnelsNow.delete(mode), moved.delete(mode), meshOn.clear(), meshAll.delete(mode), analyticsMode.delete(mode), analyticsOff.delete(mode), trafficSet.delete(mode), termsAgreed.delete(mode), asks.delete(mode), sshNow.delete(mode));
      if (req.method === 'GET' && (mode.endsWith('beta') ? webBeta : web).serve(p, res)) return;
      res.writeHead(404);
      return res.end();
    }
    try {
      if (mode === 'slow' && ['/v1/tubs', '/v1/core', '/v1/services/usage', '/v1/tunnel', '/v1/mesh'].includes(p)) await new Promise((r) => setTimeout(r, 20_000));
      // Behind an HTTPS proxy (the wording tub on the tailnet) the frame must be HTTPS too, or the browser blocks it.
      if (p === '/v1/setup' && (mode === 'signin-desktop' || mode === 'signin-desktop-password'))
        return json(200, { needed: false, desktopHost: true, controller: 'bc4422180dd1',
          methods: { desktop: mode === 'signin-desktop', password: mode !== 'signin-desktop', sherlock: false }, name: 'studio' });
      if (p === '/v1/setup') return json(200, { needed: mode === 'setup', methods: { password: true, sherlock: true }, shebang: true, embed: `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`, ...(mode === 'setup' ? {} : { name: 'tub' }) });
      if (p === '/v1/owner/shebang/embed') {
        if (mode === 'signin-embed-down') {
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-tubd-status': '502' });
          return res.end('sherlock did not answer: fetch failed');
        }
        res.writeHead(302, { location: `/embed/signin?${u.searchParams}` });
        return res.end();
      }
      if (p === '/v1/recovery') return json(200, { expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() });
      if (p === '/v1/recovery/finish') return json(403, { error: 'wrong code' });
      if (mode === 'setup' || mode === 'signin' || mode === 'signin-desktop' || mode === 'signin-desktop-password' || mode === 'signin-beta' || mode === 'signin-embed-down') return json(401, { error: 'sign in first' });
      if (p === '/v1/session' && mode === 'desktop-owner') return json(200, { kind: 'owner', username: 'owner', methods: { desktop: true, password: false, sherlock: false } });
      if (p === '/v1/leader') {
        if (req.method === 'POST') {
          const input = await body();
          if (input.action === 'remove') leftFleet.add(mode + input.id);
          if (input.action === 'invite') return json(200, { invitation: 'https://studio.example.com/#tub-leader=example' });
        }
        const host = mode === 'fleet-host' || mode === 'fleet-all';
        const standby = mode === 'fleet-backup' || mode === 'fleet-conflict';
        const joined = standby || mode === 'fleet-joined' || mode === 'fleet-proxy';
        const connected = ['connect-show', 'connect-manage', 'connect-starting', 'workspace-linked'].includes(mode);
        const source = joined ? 'direct' : connected ? 'connect' : 'local';
        const role = host || standby || connected ? 'leader' : joined ? 'node' : undefined;
        return json(200, { role, source, online: true, active: source === 'local' ? undefined : 'studio',
          offered: { mesh: mode === 'fleet-host' || mode === 'fleet-all', proxy: mode === 'fleet-host' || mode === 'fleet-all' },
          mesh: joined ? 'studio' : undefined,
          proxy: mode === 'fleet-proxy' ? 'studio' : undefined,
          web: host ? { domain: 'studio.example.com', apps: [] } : mode === 'fleet-proxy' ? { apps: [
            { name: 'notes', enabled: true, available: true, url: 'https://fleet-notes-0123456789abcdef.example.com' },
            { name: 'garden', enabled: false, available: true },
            { name: 'archive', enabled: true, available: true },
          ] } : undefined,
          direct: { joined, pending: mode === 'fleet-backup', conflict: mode === 'fleet-conflict',
            address: host ? 'https://studio.example.com' : undefined, members: host ? [
              { name: 'workshop', id: 'one', role: 'leader', address: 'https://workshop.example.com' }, { name: 'kitchen', id: 'two', role: 'node' }].filter(({ id }) => !leftFleet.has(mode + id)) : [] } });
      }
      if (p === '/v1/connect' || p === '/v1/connect/sign-in') {
        const link = fleetLinks.get(mode) ?? { connected: ['connect-show', 'connect-manage', 'connect-starting', 'workspace-linked'].includes(mode),
          enabled: mode === 'connect-manage' || mode === 'connect-starting', agreed: mode !== 'connect-off' && !fresh(mode) };
        if (req.method === 'POST') {
          const input = await body();
          if (input.scope === 'hide' || input.scope === 'revoke') {
            link.connected = input.scope === 'revoke';
            link.enabled = false;
          } else if (input.scope === 'show' || input.scope === 'manage') {
            link.connected = link.agreed = true;
            link.enabled = input.scope === 'manage';
          }
          fleetLinks.set(mode, link);
          if (p === '/v1/connect/sign-in') return json(200, { url: '/?mock-connected=1' + (input.back ?? '#/fleet/connect') });
        }
        return json(200, { ...link, fullAvailable: true, online: link.enabled && mode !== 'connect-starting', retiring: mode === 'connect-retiring' });
      }
      if (p === '/v1/session' && (mode.startsWith('shebang-owner') || mode==='relay-unregistered' || mode==='relay-connect' || mode==='relay-directory')) return json(200, {
        shebangAvatar: mode === 'shebang-owner' ? '/v1/mock-avatar.svg' : undefined,
        shebangAccount: { sub: 'sam', clientId: mode === 'shebang-owner' ? 'test-client' : undefined },
        kind: 'owner', username: 'sam@example.com', shebangEmail: 'sam@example.com', methods: { password: false, sherlock: true },
      });
      if (p === '/v1/session' && ownerState(mode)) return json(200, ownerState(mode)!.session);
      if (p === '/v1/session') return json(200, { kind: 'owner', username: 'braven', methods: { password: true, sherlock: false }, modules: Object.fromEntries(features(mode).filter((f) => !f.ownSwitch || f.state !== 'on').map((f) => [f.id, f.state])) });
      if (p === '/v1/instance' && req.method === 'PUT') {
        const b = await body();
        if (b.name === 'www') return json(409, { error: 'www is reserved; choose another name' });
        if (typeof b.mobileConnect === 'boolean') {
          relayDash.set(mode, b.mobileConnect);
          return json(200, b.mobileConnect ? { on: true, host: 'm-3f2a9c1e0b4d4e8a9c7b1234567890ab.tubs.dev', state: 'connecting' } : { on: false, state: 'off' });
        }
        if (typeof b.mesh === 'boolean') {
          meshAll.set(mode, b.mesh);
          return json(200, { on: b.mesh, sync: { running: false, done: 5, total: 5, errors: {} } });
        }
        return json(200, { ...dashAddr(mode), ...(typeof b.name === 'string' ? { name: b.name } : {}), ...(typeof b.dashboardPublic === 'boolean' ? { public: b.dashboardPublic } : {}) });
      }
      if (p === '/v1/modules') {
        if (mode === 'cdn-off-late' || mode === 'features-late') await new Promise((r) => setTimeout(r, 1200));
        return json(200, features(mode));
      }
      if (p.startsWith('/v1/modules/')) {
        const id = p.slice('/v1/modules/'.length);
        // Long enough to see it happen.
        if (mode === 'cdn-off-slow') await new Promise((r) => setTimeout(r, 20_000));
        const { on } = await body();
        if (mode.endsWith('-unsaved')) return json(500, { error: 'No space left on the disk.' });
        if (on && mode === 'cdn-failed' && id === 'cdn') return json(500, { error: 'CDN & Functions didn’t start. Port 7072 is already in use.' });
        featureOn.set(`${mode} ${id}`, !!on);
        if (mode.endsWith('-shared')) activity.unshift({ id: activity[0]!.id + 1, at: new Date().toISOString(), actor: 'owner', summary: `Turned ${on ? 'on' : 'off'} ${id}`, feature: id, ok: true, ms: 12 });
        return json(200, features(mode).find((f) => f.id === id));
      }
      if (p === '/v1/cdn' && features(mode)[0]!.state !== 'on') return json(409, { error: 'CDN & Functions is off. Turn it on in Settings or with module.set.' });
      if (p === '/v1/cdn') return json(200, mode === 'empty' ? { origin: 'https://cdn-demo.example.com', folders: [], colors: {}, items: [] } : { origin: 'https://cdn-demo.example.com', folders: ['guide', 'guide/images', 'press', 'press/2026', 'press/2026/logos', 'press/drafts'], colors: { press: '#4d9de0', 'press/2026': '#ff6fae', 'press/drafts': '#3ddc97' }, items: [
        { id:'1', kind:'page', path:'guide/index.html', folder:'guide', bytes:14230, refs:['guide/images/cover.webp','guide/layout.css','api/greeting'] },
        { id:'2', kind:'function', path:'api/greeting', folder:'guide', bytes:116, refs:[] },
        { id:'3', kind:'file', path:'guide/images/cover.webp', folder:'guide/images', bytes:208312, refs:[] },
        { id:'4', kind:'file', path:'guide/layout.css', folder:'guide', bytes:2113, refs:[] },
        { id:'5', kind:'file', path:'press-kit.zip', folder:'press/2026', bytes:3312981, expires:Date.now()+86400000, refs:[] },
        { id:'6', kind:'file', path:'press/2026/logos/wordmark.svg', folder:'press/2026/logos', bytes:4120, refs:[] },
        { id:'7', kind:'page', path:'index.html', folder:'', bytes:5310, refs:['guide/index.html'] },
        { id:'8', kind:'file', path:'robots.txt', folder:'', bytes:64, refs:[] },
      ].map(item => ({ ...item, url:'https://cdn-demo.example.com/' + item.path })) });
      if (/^\/v1\/github(\/|$)/.test(p) && features(mode).find((f) => f.id === 'github')!.state !== 'on') return json(409, { error: 'GitHub is off. Turn it on in Settings or with module.set.' });
      if (p === '/v1/github/star') return json(200, { connected: true, login: 'braven', starred: mode === 'starred' });
      if (p === '/v1/telemetry') {
        if (req.method === 'PUT') usageChoice.set(mode, (await body()).enabled === true);
        const enabled = usageChoice.get(mode) !== false;
        const news = mode === 'healthy' ? { received: Date.now(), feed: {latest:null,items:[]} } : mode === 'empty' ? {} : { received: Date.now(), feed: { latest: '0.68.0', items: [{ id:'news', published:2, title:'Scheduled maintenance', body:'The dashboard may briefly disconnect on Sunday.' }, { id:'release', published:1, title: 'Tubs 0.68.0', body: 'Publish pages and Workers together in CDN & Functions.' }] } };
        return json(200, { ...news, enabled, blocked: false, reporting: enabled });
      }
      if (p === '/v1/updates') return json(200, {
        version:'0.67.0', online:mode!=='updates-offline', policy:{channel:mode==='nightly'?'nightly':'stable',automatic:true,start:18,end:20},
        pending:mode==='updates-queued'?{command:'update'}:undefined,
        report:mode==='updates-offline'?undefined:{channel:'stable',configured:true,available:mode==='healthy'||mode.startsWith('restarts-')?undefined:'0.68.0',previous:'0.66.0',
          projects:{notes:'Stable Beta'},history:[{at:Date.now()-3600000,text:'Controller updated to 0.67.0'}]},
        ...restartsOf(mode, u.searchParams.get('waiting') === 'true'),
      });
      if (p === '/v1/instance') {
        const a = consent(mode);
        const d = dashAddr(mode);
        const name = fresh(mode) ? 'sunny-tubs' : mode === 'project-profiles' ? 'tubs' : mode === 'fleet-all' ? 'braven-agents' : d.name;
        const profile = mode === 'instance-image' ? { iconUrl: '/favicon.svg' } : mode === 'agents-looks' ? { icon: 'anchor', color: '#22a7e3' } :
          mode === 'project-profiles' ? { iconUrl: '/brands/nightly.svg' } : undefined;
        return json(200, { version: '0.67.0', uptimeSeconds:900000, leaderAvailable: /^(connect-|fleet-|workspace|fresh$|network-)/.test(mode), canManageFleet: mode === 'connect-older' ? false : /^(connect-|fleet-|workspace|fresh$|network-)/.test(mode) || undefined, connectAvailable: !mode.startsWith('relay-'),
          directoryId: (fleetLinks.get(mode)?.connected ?? mode === 'connect-show') ? 'i_aaaaaaaaaaaaaaaaaaaa' : undefined, profile, name, named: !fresh(mode), dashboard: { ...d, name }, hostAddress: '192.168.1.5', portRange: [20000, 20999], networks: { used: 8, free: 1016, total: 1024, range: '10.123.0.0/16' }, onboarded: !fresh(mode), services: a === undefined ? {} : { agreed: a, ...(oldTerms(mode) ? { outdated: true } : {}) }, mesh: meshStatus(mode) });
      }
      const savedHead = heads.get(mode);
      const ownHead = meshStatus(mode).on && (savedHead ? savedHead.kind === 'own' : ['network-public', 'fleet-all', 'mesh-enforced', 'mesh-private', 'mesh-own', 'mesh-placed', 'mesh-routed', 'mesh-matching'].includes(mode));
      if (p === '/v1/core') return json(200, fresh(mode) || mode === 'empty' ? [] : ownHead ? [...core,
        { id: 'tubd-abc123-hub', kind: 'mesh', label: 'WireGuard agent for this mesh head', image: 'shebang-tubs/mesh-hub:local', state: 'running', status: 'Up 3 days' },
      ] : core);
      const coreLog = /^\/v1\/core\/([^/]+)\/logs$/.exec(p);
      if (coreLog) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('2026-11-27T09:12:01Z INF Starting tunnel tunnelID=cb17af\n2026-11-27T09:12:02Z INF Registered tunnel connection connIndex=0 location=sin07 protocol=quic\n2026-11-27T09:12:02Z INF Registered tunnel connection connIndex=1 location=sin12 protocol=quic\n');
      }
      const machineDisks = () => mode === 'no-disks' ? { kind: 'folder', reason: "tubd can't see mounts the host makes under the tubs folder: its bind mount needs propagation: rslave (see compose.yaml)", on: true } : { kind: mode === 'btrfs' ? 'btrfs' : 'sparse', on: true };
      if (p === '/v1/disks') return json(200, machineDisks());
      if (p === '/v1/mobile') return json(200, relayDash.get(mode) ? { on: true, host: 'm-3f2a9c1e0b4d4e8a9c7b1234567890ab.tubs.dev', state: 'healthy' } : { on: false, state: 'off' });
      // Usage over time: the machine, or a tub (flashdeck runs near its memory limit; notes has none).
      const metricsOf = /^\/v1\/(?:tubs\/([^/]+)\/)?metrics$/.exec(p);
      if (metricsOf) {
        const tub = metricsOf[1] ? decodeURIComponent(metricsOf[1]) : undefined;
        const range = u.searchParams.get('range') ?? '1h';
        const span = ({ '5m': 5, '30m': 30, '1h': 60, '2h': 120, '12h': 720, '24h': 1440, '7d': 10080 } as Record<string, number>)[range] ?? 60;
        const step = span <= 120 ? 30_000 : span <= 720 ? 300_000 : span <= 1440 ? 600_000 : 3_600_000;
        const now = Math.floor(Date.now() / step) * step;
        const n = Math.round((span * 60_000) / step);
        const at = Array.from({ length: n }, (_, i) => now - (n - 1 - i) * step);
        const wave = (i: number, base: number, amp: number) => Math.round((base + amp * Math.sin(i / 6) + (amp / 2) * Math.sin(i / 1.7)) * 10) / 10;
        const machine = (read: (minutes: number) => number) => at.map((_, i) => averaged(read, (n - 1 - i) * (step / 60_000), step / 60_000));
        if (!tub) return json(200, { range, step, at, cpuPercent: machine(machineCpu), memoryBytes: machine((m) => machineMemory(m) * 24e7), memoryPercent: machine(machineMemory), load: machine((m) => machineCpu(m) / 6), diskPercent: machine((m) => 71 - m / 5040), memoryTotalBytes: 24e9 });
        const limited = tub !== 'notes';
        return json(200, { range, step, at, cpuPercent: at.map((_, i) => wave(i, tub === 'jellyfin' ? 120 : 35, 15)), memoryBytes: at.map((_, i) => (850 + 60 * Math.sin(i / 8)) * 1024 ** 2), memoryPercent: at.map((_, i) => (limited ? wave(i, 82, 6) : null)), rxPerSecond: at.map((_, i) => Math.round(42_000 + 30_000 * Math.abs(Math.sin(i / 5)))), txPerSecond: at.map((_, i) => Math.round(180_000 + 120_000 * Math.abs(Math.sin(i / 4)))) });
      }
      if (mode === 'view-loading' && p === '/v1/projects') await new Promise(resolve=>setTimeout(resolve,2000));
      if (p === '/v1/stats') {
        if (mode === 'no-stats') return json(200, { machine: { cpus: 0, cpuPercent: null, load: [], memory: null, disk: null, uptimeSeconds: null }, tubs: [] });
        const now = Date.now();
        const n = 240;
        const at = Array.from({ length: n }, (_, i) => now - (n - 1 - i) * 30_000);
        const cpuPercent = at.map((_, i) => averaged(machineCpu, (n - 1 - i) / 2, 0.5));
        const memoryPercent = at.map((_, i) => averaged(machineMemory, (n - 1 - i) / 2, 0.5));
        return json(200, { machine: { cpus: 24, cpuPercent: 7.5, cores: [92, 50, 22, 80, 10, 5, 30, 4, 12, 3, 5, 40, 2, 10, 3, 5, 20, 2, 2, 7, 4, 12, 2, 5], load: [1.2, 1.1, 0.9], memory: { totalBytes: 24e9, availableBytes: 10e9 }, disk: { totalBytes: 2e11, freeBytes: mode === 'critical' ? 1e10 : mode === 'sweating' ? 1.6e10 : 6e10 }, uptimeSeconds: 900_000 }, history: { at, cpuPercent, memoryPercent }, tubs: [
          { name: 'flashdeck', containers: 2, cpuPercent: 61, memoryBytes: 905 * 1024 ** 2, diskBytes: 4e8 },
          { name: 'jellyfin', containers: 1, cpuPercent: 140, memoryBytes: 1.4 * 1024 ** 3, diskBytes: 9e9 },
          { name: 'notes', containers: 2, cpuPercent: 0.4, memoryBytes: 180 * 1024 ** 2, diskBytes: 6e7 },
        ], docker: [{ type: 'Images', bytes: 22e9, reclaimableBytes: 9e9 }, { type: 'Containers', bytes: 4e8, reclaimableBytes: 0 }, { type: 'Local Volumes', bytes: 6e9, reclaimableBytes: 1e9 }, { type: 'Build Cache', bytes: 3e9, reclaimableBytes: 3e9 }] });
      }
      const folders = foldersOf(mode);
      if (p === '/v1/groups' && req.method === 'GET') {
        const names = [...new Set([...folders.of.values()])].filter((x): x is string => !!x).sort();
        return json(200, names.map((name) => ({ name, tubs: [...folders.of].filter(([, g]) => g === name).map(([t]) => t), color: folders.colors[name] })));
      }
      if (p === '/v1/groups') {
        const b = (await body()) as { tubs: string[] };
        const used = new Set(folders.of.values());
        let name = 'New folder';
        for (let n = 2; used.has(name); n++) name = `New folder ${n}`;
        for (const t of b.tubs) folders.of.set(t, name);
        return json(200, { name, tubs: b.tubs });
      }
      const folder = /^\/v1\/groups\/([^/]+)(\/open|\/color)?$/.exec(p);
      if (folder) {
        const was = decodeURIComponent(folder[1]!);
        const b = req.method === 'DELETE' ? {} : await body();
        if (folder[2] === '/color') {
          delete folders.colors[was];
          if (b.color) folders.colors[was] = String(b.color);
        } else if (folder[2]) folders.open = [...folders.open.filter((x) => x !== was), ...(b.on ? [was] : [])];
        else for (const [t, g] of folders.of) if (g === was) folders.of.set(t, typeof b.name === 'string' ? b.name : null);
        if (!folder[2]) folders.open = folders.open.map((x) => (x === was ? String(b.name) : x));
        if (!folder[2] && folders.colors[was]) {
          if (b.name) folders.colors[String(b.name)] = folders.colors[was]!;
          delete folders.colors[was];
        }
        return json(200, {});
      }
      if (p === '/v1/tubs-order') {
        if (req.method === 'PUT') {
          const b = (await body()) as { scope: string; order: string[] };
          if (b.scope === 'open') folders.open = b.order;
          else folders.order[b.scope] = b.order;
        }
        return json(200, { order: folders.order, open: folders.open, colors: folders.colors });
      }
      if (p === '/v1/services/usage' && isPublic(mode)) return json(403, { error: 'Shebang services are in beta: enter your access code in Settings > Shebang services' });
      if (p === '/v1/services/usage') {
        return json(200, { tier: 'free', unlimited: false, source: 'services', items: [
          { id: 'mesh', label: 'Mesh machines', used: 7, limit: 100, note: 'A safety cap on every account' },
          { id: 'relay-addresses', label: 'tubs.dev addresses', used: 238, limit: 300, local: true, note: 'Across up to 10 instances' },
          { id: 'relay-ports', label: 'tubs.dev ports', used: 2, limit: 2, local: true, note: 'TCP and UDP ports on edge.tubs.dev' },
          { id: 'apps', label: 'Apps', used: 4, limit: 50, note: 'Tubs using MQTT, TURN, email or webhooks' },
          { id: 'relay-speed', label: 'Relay speed', note: '10 Mbit/s per tubs.dev address' },
          { id: 'mesh-relay', label: 'Mesh relay speed', note: "10 Mbit/s per machine, only when it can't connect directly" },
          { id: 'turn', label: 'TURN', note: '3 relayed sessions per app at once, 500 kbit/s each' },
          { id: 'mqtt', label: 'MQTT', note: 'No traffic limit; 1,000 logins per app' },
          { id: 'mqtt-logins', label: 'MQTT logins', used: 8 },
          { id: 'turn-bytes', label: 'TURN traffic', used: 156892170 },
          { id: 'email-sends', label: 'Email sends', used: 16 },
          { id: 'email', label: 'Recipients', used: 23, limit: 100 },
        ] });
      }
      // What agents need from the owner, brought up as a popup.
      if (p === '/v1/ui/requests' && req.method === 'GET') {
        const r = askOf(mode);
        const s = SETUPS[mode];
        if (s) return json(200, !s.steps.length ? [] : [{ id: 'setup-flashdeck', tub: 'flashdeck', agent: 'flashdeck', title: 'Set up', why: '', state: 'waiting', saved: [], ...s, results: s.steps.map(() => null), settled: s.steps.map(() => false) }]);
        return json(200, r && !['done', 'closed'].includes(String(r.state)) ? [r] : []);
      }
      if (/^\/v1\/ui\/requests\/[a-f0-9]{12}\/answer$/.test(p) && req.method === 'POST') {
        const r = askOf(mode);
        if (!r) return json(404, { error: 'that request is over' });
        return json(200, Object.assign(r, await body()));
      }
      if (p === '/v1/tubs/flashdeck/setup' && req.method === 'PUT') return json(200, { state: 'open' });
      // Agents: one waiting in agent-wait, two signed in unless it is a first run.
      if (p === '/v1/agent-login/pending') {
        return json(200, mode === 'agent-wait' ? [{ userCode: 'KTRW-7XQM', name: 'claude@braven-agents', url: 'https://tub.ocrelo.com', createdAt: ago(40_000), expiresAt: new Date(Date.now() + 560_000).toISOString() }] : []);
      }
      if (p === '/v1/agents' && req.method === 'GET') {
        return json(200, mode === 'fresh' ? [] : [
          { id: 'a1b2c3d4', name: 'claude@braven-agents', prefix: 'tubs_Qm3xA', createdAt: ago(3 * 86_400_000), lastUsedAt: ago(60_000), grant: { groups: ['apps', 'builds'], secrets: false }, ...(mode === 'agent-ask' ? { asked: { groups: ['terminal'], secrets: false, why: 'to read why the worker crashes', at: ago(120_000) } } : {}) },
          { id: 'e5f6a7b8', name: 'codex@macbook', prefix: 'tubs_9fKe2', createdAt: ago(9 * 86_400_000), lastUsedAt: ago(2 * 86_400_000) },
          ...sshFleet(mode).agents.filter((a) => a.id !== 'a1b2c3d4' && a.id !== 'e5f6a7b8')
            .map((a, i) => ({ id: a.id, name: a.name, prefix: 'tubs_7hTr5', createdAt: ago(86_400_000), lastUsedAt: ago((i + 2) * 3_600_000), ...(a.name === 'hatch@workshop' ? { tools: { claude: ago(3_600_000), codex: ago(7_200_000) } } : {}), grant: { groups: ['apps', 'builds'], secrets: false } })),
        ]);
      }
      // SSH between the machines agents run on, kept until the page loads again.
      if (p === '/v1/ssh' || p.startsWith('/v1/ssh/')) {
        if (features(mode).find((f) => f.id === 'ssh')!.state !== 'on') return json(409, { error: 'SSH for agents is off. Only the owner can turn it on, in Settings.' });
        const fleet = sshNow.get(mode) ?? sshFleet(mode);
        sshNow.set(mode, fleet);
        if (p === '/v1/ssh') return json(200, fleet);
        const allow = /^\/v1\/ssh\/agents\/([a-f0-9]{8})\/allow$/.exec(p);
        const set = /^\/v1\/ssh\/agents\/([a-f0-9]{8})\/machines\/([a-f0-9]{16})$/.exec(p);
        const a = fleet.agents.find((x) => x.id === (allow ?? set)?.[1]);
        if (a && allow) {
          const back = fleet.removed.find((m) => m.id === a.off);
          if (back) { a.machine = back.id; if (!fleet.machines.includes(back)) fleet.machines.push(back); }
          const on = fleet.machines.find((m) => m.id === a.machine)!;
          on.waiting = false;
          a.state = 'on';
          for (const m of fleet.machines) if (m !== on && !m.waiting) a.access[m.id] = { ssh: !m.root, sudo: false };
          for (const x of fleet.agents) if (x.state === 'on' && x.machine !== on.id) x.access[on.id] ??= { ssh: !on.root, sudo: false };
          return json(200, {});
        }
        if (a && set) {
          const b = await body();
          const m = fleet.machines.find((x) => x.id === set[2])!;
          const now = { ...a.access[m.id]!, ...b };
          if (b.sudo) now.ssh = true;
          if (!now.ssh) now.sudo = false;
          if (m.root) now.sudo = now.ssh;
          return json(200, a.access[m.id] = now);
        }
        const gone = /^\/v1\/ssh\/machines\/([a-f0-9]{16})$/.exec(p)?.[1];
        const name = fleet.machines.find((m) => m.id === gone)?.name;
        for (const m of fleet.machines) if (m.id === gone) fleet.removed.push(m);
        fleet.machines = fleet.machines.filter((m) => m.id !== gone);
        for (const x of fleet.agents) { delete x.access[gone!]; if (x.machine === gone) Object.assign(x, { machine: undefined, off: gone, was: name, state: 'off', access: {} }); }
        return json(200, {});
      }
      const revoked = req.method === 'DELETE' && /^\/v1\/agents\/([a-f0-9]{8})$/.exec(p)?.[1];
      if (revoked) {
        const fleet = sshNow.get(mode) ?? sshFleet(mode);
        sshNow.set(mode, fleet);
        fleet.agents = fleet.agents.filter((a) => a.id !== revoked);
        return json(200, {});
      }
      // The connect code the Connect an agent text carries (made up), and a new one.
      if (p === '/v1/agents/connect') return json(200, { code: req.method === 'POST' ? 'tubc_N3wC0deN3wC0deN3wC0deN3wC0deN3wC' : 'tubc_xK9pQ2mVb7sLr4TyWn8eHj3uZa6cFd1G', createdAt: ago(86_400_000) });
      // Shared keys: one kept and used, one kept and unused, one a tub waits for.
      if (p === '/v1/keys' && req.method === 'GET') {
        return json(200, mode === 'fresh' || mode === 'keys-empty' ? { keys: [], wanted: [] } : {
          keys: [
            { key: 'OPENAI_API_KEY', about: 'OpenAI, my account', length: 51, setAt: ago(5 * 86_400_000), setBy: 'owner', tubs: ['notes', 'wiki'] },
            { key: 'RESEND_API_KEY', about: 'Resend, for mail from the apps', length: 36, setAt: ago(26 * 3_600_000), setBy: 'claude@braven-agents', tubs: [] },
          ],
          wanted: [{ key: 'STRIPE_SECRET_KEY', about: 'Stripe secret key, from the Stripe dashboard (Developers > API keys)', tubs: ['shop'] }],
        });
      }
      if (/^\/v1\/keys\/[A-Za-z0-9_]+$/.test(p) && (req.method === 'PUT' || req.method === 'DELETE')) {
        const key = p.split('/').pop()!;
        if (req.method === 'DELETE') return json(200, { removed: key, keptBy: [] });
        const b = (await body()) as { value: string; about?: string };
        return json(200, { key, ...(b.about ? { about: b.about } : {}), length: b.value.length, setAt: new Date().toISOString(), replaced: false, tubs: key === 'STRIPE_SECRET_KEY' ? [{ name: 'shop', applied: true }] : [] });
      }
      // House rules: the common ones as they start, plus one of the owner's own once chosen.
      if (p === '/v1/rules') {
        const common = HOUSE_RULES;
        const r = req.method === 'PUT' ? ((await body()) as { on: string[]; own?: string[] }) : { on: common.filter((c) => c.on && c.id !== 'redo').map((c) => c.id), own: mode === 'fresh' ? [] : ['Use Postgres for databases.'] };
        return json(200, { rules: [...common.filter((c) => r.on.includes(c.id)).map((c) => c.text), ...(r.own ?? [])], on: r.on, own: r.own ?? [], chosen: mode !== 'fresh' || req.method === 'PUT', common });
      }
      // Agent access: scoped, with one agent asking for more in agent-ask.
      if (p === '/v1/access' && req.method === 'GET') {
        return json(200, { mode: mode === 'access-full' ? 'full' : 'scoped', chosen: mode !== 'fresh', groups: [
          { id: 'apps', words: 'Apps: deploy, start, stop, delete and configure tubs' },
          { id: 'builds', words: 'Builds and previews: build from Git, previews, templates' },
          { id: 'settings', words: 'Instance settings: domains, sign-in, GitHub, the API key' },
          { id: 'terminal', words: 'Terminal: run commands inside tubs' },
          { id: 'agents', words: 'Other agents: approve, change and revoke agents' },
        ], defaultGrant: { groups: ['apps', 'builds', 'settings', 'terminal'], secrets: true } });
      }
      if (p === '/v1/access' && req.method === 'PUT') return json(200, await body());
      // Reverse proxies: what each would be given, and a check from here.
      const px = /^\/v1\/proxies\/([^/]+)\/(config|check)$/.exec(p);
      if (px?.[2] === 'config') return json(200, { domain: px[1], format: 'Nginx Proxy Manager proxy hosts', text: 'notes.home.lan.example -> http 192.168.1.20 port 20001, websockets on, SSL: request a new certificate, force SSL\n  custom location /_shebang/ -> http 192.168.1.20 port 7070' });
      if (px?.[2] === 'check') return json(200, { domain: px[1], addresses: [{ tub: 'notes', hostname: `notes.${px[1]}`, dns: ['203.0.113.7'], status: 200 }, { tub: 'shop', hostname: `shop.${px[1]}`, problem: `shop.${px[1]} has no DNS record yet: point it (or *.${px[1]}) at the proxy` }] });
      if (p === '/v1/services/consent') {
        const b = await body();
        if (!b.agreed && (fleetLinks.get(mode)?.connected ?? mode === 'connect-show'))
          return json(409, { error: 'Disconnect from Fleet in Settings → Shebang Connect first.' });
        agreed[mode || 'all'] = b.agreed === true;
        if (b.agreed && b.terms === termsVersion) termsAgreed.add(mode);
        return json(200, { agreed: b.agreed === true });
      }
      // Where the mesh lives: shebang's hub, this instance's own head, or another instance's.
      if (p === '/v1/relay/apps') return json(200,[{name:'jellyfin',hosted:false,provider:'SMTP',services:['email']},{name:'beadreader',hosted:false,provider:'Resend',services:['email']},{name:'notes',hosted:false,grant:'abc',services:['mqtt','turn'],usage:{clients:3,published:1284,issued:8}},{name:'flashdeck',hosted:true,grant:'def',services:['mqtt','turn','email'],usage:{logins:2,sessions:3,kbps:500,emails24h:16,inboxes:2}}]);
      if (p === '/v1/relay/sharing' || (p==='/v1/relay/settings' && (mode.startsWith('sharing-') || mode === 'fleet-all'))) {
        const b=req.method==='POST'?await body():{};
        const host='relay.example.com';
        const sharing=features(mode).find((f)=>f.id==='sharing')!.state==='on';
        if(p==='/v1/relay/sharing'&&!sharing)return json(409,{error:'Sharing is off. Turn it on in Settings or with module.set.'});
        const guest=mode==='sharing-guest'||mode==='sharing-off-guest'||b.kind==='claim';
        const shares=[{id:'guest-abcdefghijklmnopqrst',rules:b.kind==='access'?b.rules:{web:{domain:'example.com',max:3,labels:['notes','photos']},mqtt:10,turn:60,ports:{protocol:'tcp',port:25565,limit:10}},access:'custom',avatar:'/mock-avatar.svg',name:'Riley’s studio',connected:Date.now()-300000,online:true,expires:0},
          {id:'guest-zyxwvutsrqponmlkjihg',access:'mqtt',expires:Date.now()+900000}].filter(g=>b.kind!=='revoke'||b.peer!==g.id);
        return json(200,{sharing,configured:['mqtt','turn'],switches:{mqtt:true,turn:true,ports:false},members:[],targets:[],shareDomains:['example.com','example.org'],shareTargets:[{tub:'notes',port:80}],beta:false,
          usage:{'guest-abcdefghijklmnopqrst':{web:6,clients:4,published:1248,turn:2,issued:9,ports:3}},
          ...(b.kind==='invite'?{code:'abcdefghijklmnopqrstuvwxyz'}:{}),
          ...(b.kind==='leave'?{}:{privateKind:guest?'join':'own',member:{name:guest?'guest-abcdefghijklmnopqrst':'head',host,routes:[]}}),
          directory:{connect:true,instances:[],shares:guest?[]:shares,shared:guest?{name:'Studio',avatar:'/mock-avatar.svg',access:'custom',rules:{web:{domain:'example.com',max:3,labels:b.kind==='deleteAddress'?[]:b.kind==='addAddress'?['notes',String(b.hostname).split('.')[0]]:['notes']},mqtt:10},host}:undefined}});
      }
      if (p === '/v1/relay/settings' && mode === 'network-public') return json(200,{configured:['mqtt','turn'],kind:'shebang',beta:true,switches:{mqtt:true,turn:false,ports:false},members:[],targets:[],directory:{connect:true,instances:[],shares:[],heads:[],requests:[]}});
      if (p === '/v1/relay/settings' && ['relay-hosted','no-services'].includes(mode)) return json(200,{configured:['mqtt','turn','ports'],kind:'shebang',hostedPorts:true,relayName:'demo',beta:mode!=='no-services',switches:{mqtt:true,turn:true,ports:true},members:[],targets:[]});
      if (p === '/v1/relay/settings') return json(200,{configured:mode==='relay-host'?['mqtt','turn','ports']:mode==='relay-beta'?['ports']:[],switches:{mqtt:mode==='relay-host',turn:mode==='relay-host',ports:mode==='relay-beta'||mode==='relay-host'||!mode},beta:mode!=='public',tls:false,members:[],targets:['notes'],relayName:'demo',
        ...(mode==='relay-connect'?{directory:{connect:true,instances:[{name:'Studio',host:'relay.example.com',profile:{iconUrl:'/brands/instance-hat.svg'}},{name:'Home',profile:{icon:'house',color:'#3eb9a6'}}],heads:[{id:'east',direct:true,name:'Studio',host:'relay.example.com',profile:{iconUrl:'/brands/instance-hat.svg'}}]}}:{}),
        ...(mode==='relay-directory'||mode==='mesh-off' ? {directory:{heads:[{id:'east',name:'Studio',host:'relay.example.com',profile:{iconUrl:'/brands/instance-hat.svg'}},{id:'west',name:'Home',host:'home.example.com',profile:{icon:'house',color:'#3eb9a6'}}],meshHeads:[{id:'studio',name:'Studio',host:'https://studio.example.com',profile:{iconUrl:'/brands/instance-hat.svg'}}]}} : {}),
        ...(mode==='relay-wait' ? {directory:{pending:{id:'r_f4hmks',host:'relay.example.com',ready:false,service:'broker'}}} : {}),
        ...(mode==='relay-host' ? {kind:'own',privateKind:'own',member:{host:'relay.example.com',name:'head',routes:[]},ip:'203.0.113.12',members:[{name:'studio',routes:[{type:'tcp',remotePort:30001,localPort:20001}],control:7001}]} : {}),
        ...(mode==='relay-join' ? {invitation:{name:'studio',host:'relay.example.com',approval:'example',routes:[{type:'udp',remotePort:30002,localPort:20002}]}} : {})});
      if (p === '/v1/relay/ports') return json(200,[]);
      if (p === '/v1/mesh/head' && req.method === 'PUT') {
        const { kind, host, port, publicUrl, server, maxDevices, enable } = await body();
        const choice = { kind, host, port, publicUrl, server, maxDevices, ...(kind === 'shebang' && { via: 'hub' }) };
        heads.set(mode, choice);
        if (enable) meshAll.set(mode, true);
        return json(200, { choice, sync: meshStatus(mode).sync });
      }
      if (p === '/v1/mesh/head') {
        if (mode === 'mesh-fleet') return json(200, {
          choice: { kind: 'join', server: 'https://studio.example.com', headName: 'studio', automatic: true },
          own: { available: true, on: false, ready: false, machines: 0 },
          defaults: { port: 51820, maxDevices: 250, capacity: 3810, fleet: 'studio' },
        });
        const choice = savedHead ?? (ownHead ? { kind: 'own', host: 'home.example.net', port: 51820, publicUrl: 'https://tub.example.net', maxDevices: 250 } : mode === 'mesh-join' ? { kind: 'join', server: 'https://tub.friend.example', headName: 'Workshop' } : { kind: 'shebang', via: 'hub' });
        return json(200, { choice, own: ownHead ? { on: true, ready: true, settings: { endpoint: 'home.example.net:51820', port: 51820, publicUrl: 'https://tub.example.net' }, agent: 'running', machines: 6, available: true } : { on: false, ready: false, machines: 0, available: true }, defaults: { port: 51820, publicUrl: 'https://tub.example.net', maxDevices: 250, capacity: 3810 } });
      }
      if (p === '/v1/mesh/head/codes' && req.method === 'POST') {
        const code = 'K7QX-9MPA-R2TD';
        const { network } = (await body()) as { network?: string };
        return json(201, { id: 'c9', code, network: network ?? 'default', usesLeft: 1, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), commands: { unix: `curl -fsSL https://tub.example.net/j/${code} | sudo sh`, join: `shebang-mesh join ${code} --server https://tub.example.net`, container: `shebang-mesh up --code ${code} --server https://tub.example.net --state /var/lib/shebang-mesh` } });
      }
      if (p === '/v1/mesh/head/codes') return json(200, { codes: ownHead ? [
        { id: 'c1', name: 'laptop', network: 'default', usesLeft: 1, expiresAt: '2026-12-10T18:00:00Z' },
        { id: 'c2', network: 'tubs', usesLeft: 8, expiresAt: '2026-12-16T12:00:00Z' },
      ] : [] });
      if (p.startsWith('/v1/mesh/head/codes/')) return json(200, { deleted: p.split('/').pop() });
      // One project across instances: the app here, its database and a print relay at the office, a backup at a friend's.
      const notesProject = {
        name: 'notes',
        parts: [
          { part: 'notes', place: 'tubs', here: true, state: 'running', machine: 'notes-tubs', address: '100.96.0.4', online: true },
          { part: 'notes-db', place: 'office', here: false, machine: 'notes-db-office', address: '100.96.1.9', online: true, lastHandshakeAt: ago(20_000) },
          { part: 'notes-print', place: 'office', here: false, machine: 'notes-print-office', address: '100.96.1.10', online: true, lastHandshakeAt: ago(35_000) },
          { part: 'notes-backup', place: 'cabin', here: false, machine: 'notes-backup-cabin', address: '100.96.0.14', online: false, lastHandshakeAt: ago(3 * 3600_000) },
        ],
        clashes: [],
      };
      if (mode === 'project-profiles' && p === '/v1/mesh/head/hub') return json(200, {
        ready: true, block: '100.96.0.0/20', limits: { machines: 10 },
        networks: [
          { name: 'home', subnet: '100.96.0.0/24', isolated: false, machines: 3 },
          { name: 'studio', subnet: '100.96.1.0/24', isolated: false, machines: 2 },
        ],
        rules: [{ id: 'r1', from: 'home', to: 'studio', ports: ['any'] }],
        nodes: [...notesProject.parts.map((part, i) => ({
          id: 'n' + (i + 1), name: part.machine, kind: 'device', deviceType: 'tub', os: 'linux',
          network: part.place === 'office' ? 'studio' : 'home', address: part.address, online: part.online,
          localTub: part.here ? part.part : undefined, tubInstance: part.place,
          project: { name: 'notes', part: part.part, place: part.place },
          createdAt: ago(86400000), lastHandshakeAt: part.lastHandshakeAt, rxBytes: 0, txBytes: 0,
        })), { id: 'n5', name: 'laptop', kind: 'device', deviceType: 'external', os: 'darwin',
          address: '100.96.0.5', network: 'home', online: true, createdAt: ago(86400000), rxBytes: 0, txBytes: 0 }],
      });
      if (p === '/v1/mesh/head/hub') return json(200, {
        ...(['mesh-private','mesh-hosted','fleet-all'].includes(mode)?{connect:true,tunnels:[{id:'t-studio',instructions:'# Notes\nUse HTTPS on port 443.',peerInstructions:'# Studio workstation\nSSH is available on port 22.',name:'Studio link',photo:'/brands/shebang.svg',online:true,
          links:[{key:'node:n3',name:'notes-tub'}],inbound:['443/tcp'],outbound:['22/tcp'],remote:[{type:'Device',name:'workstation',devices:[{name:'workstation',address:'100.96.32.9'}]}]}]}:{}),
        limits: { machines: 10, ...(mode === 'mesh-hosted' ? { rateKbps: 10000 } : {}) },
        ...(mode === 'mesh-placed' ? { layout: { 'net:tubs': { x: 0, y: 0 }, 'net:default': { x: 456, y: 0 },
          'net:cameras': { x: 888, y: 0 }, 'node:n3': { x: -12, y: 132 }, 'node:n4': { x: 96, y: 228 },
          'node:n5': { x: 372, y: 324 }, 'node:n6': { x: 48, y: 372 } } } : {}),
        endpoint: 'home.example.net:51820', block: '100.96.16.0/20', ready: true,
        networks: [
          { name: 'default', subnet: '100.96.16.0/24', isolated: false, machines: 2 },
          { name: 'tubs', subnet: '100.96.17.0/24', enforce: mode === 'mesh-enforced', isolated: false, machines: 4 },
          { name: 'cameras', subnet: '100.96.18.0/24', isolated: true, machines: 0 },
        ],
        rules: [{ id: 'r3', viaHub: mode === 'mesh-routed', from: 'node:notes-tub', to: 'node:laptop', ports: ['80/tcp', '443/tcp'] },
          { id: 'r4', viaHub: mode === 'mesh-routed', from: 'node:laptop', to: 'node:notes-tub', ports: mode === 'mesh-matching' ? ['443/tcp', '80/tcp'] : ['22/tcp'] },
          { id: 'r1', from: 'default', to: 'tubs', ports: ['any'] }, { id: 'r2', from: 'node:laptop', to: 'cameras', ports: ['554/tcp', '80/tcp'] }],
        // fleet-all: the MacBook an agent runs on is on the network too.
        nodes: ['laptop', 'nas', 'notes-tub', 'jellyfin-tub', 'photos-friend', 'homepage-tub', ...(mode === 'fleet-all' ? ['macbook'] : [])].map((name, i) => ({
          id: 'n' + (i + 1), name, localTub: i === 2 ? 'notes' : undefined, tubInstance: i === 4 ? 'studio' : undefined, kind: 'device', network: i < 2 ? 'default' : 'tubs',
          address: i < 2 ? '100.96.16.' + (i + 1) : '100.96.17.' + (i - 1),
          look: i === 2 ? { icon: 'notebook-pen', color: '#f5d547' } : i === 3 ? { iconUrl: '/favicon.svg' } : i === 5 ? { icon: 'house', color: '#60e6b2' } : undefined,
          disabled: mode === 'mesh-placed' && i === 1, deviceType: i < 2 || i === 6 ? 'external' : 'tub', os: i % 6 ? 'linux' : 'darwin', online: i !== 1,
          createdAt: ago(86400000), rxBytes: 0, txBytes: 0,
        })),
      });
      if (p === '/v1/mesh/head/traffic') return json(200, { totals: {}, nodes: [], links: [] });
      if (p === '/v1/mesh/head/flows') return json(200, { flows: [] });
      if (p.startsWith('/v1/mesh/head/')) return json(200, { ok: true });
      if (p === '/v1/mesh' && (ownHead || mode === 'mesh-hosted' || mode === 'mesh-join')) {
        return json(200, { domain: 'mesh.internal', limit: 250, nodes: [
          { id: 'n3', name: 'notes-tub', hostname: 'notes-tub', addresses: ['100.96.17.1'], online: true, tub: 'notes', dnsName: 'notes-tub.mesh.internal' },
          { id: 'n4', name: 'jellyfin-tub', hostname: 'jellyfin-tub', addresses: ['100.96.17.2'], online: true, tub: 'jellyfin', dnsName: 'jellyfin-tub.mesh.internal' },
          ...(ownHead ? [
            { id: 'n1', name: 'laptop', hostname: 'braven-mbp', addresses: ['100.96.16.1'], online: true, dnsName: 'laptop.mesh.internal' },
            { id: 'n2', name: 'nas', hostname: 'nas', addresses: ['100.96.16.2'], online: false, dnsName: 'nas.mesh.internal' },
            { id: 'n5', name: 'photos-friend', hostname: 'photos-friend', addresses: ['100.96.17.3'], online: true, dnsName: 'photos-friend.mesh.internal' },
          ] : []),
        ] });
      }
      if (p === '/v1/mesh' && mode === 'infra') {
        const names = ['notes', 'jellyfin', 'sonarr', 'office-mac', 'desktop', 'nas', 'homepage', 'phone'];
        return json(200, { limit: 100, networks: [{ name: 'tubs', isolated: false }, { name: 'office', isolated: false }],
          rules: [{ from: 'office', to: 'tubs', ports: ['443/tcp'] }], nodes: names.map((name, i) => ({
          network: i === 3 || i === 4 || i === 7 ? 'office' : 'tubs',
          id: String(i), name, hostname: name, online: name !== 'nas', addresses: ['100.64.0.' + (i + 1)],
          tub: all[name] ? name : undefined,
        })) });
      }
      if (p === '/v1/mesh') {
        if (consent(mode) !== true) return json(409, { error: 'tubs mesh is a Shebang service' });
        return json(200, { loginServer: 'https://mesh.shebang.pro', limit: 100, relay: { capKbps: 10000 }, nodes: [
          { id: '7', name: 'notes-tub', hostname: 'notes-tub', addresses: ['100.64.0.7'], online: true, tub: 'notes' },
          { id: '9', name: 'chat-homelab', hostname: 'chat-homelab', addresses: ['100.64.0.9'], online: false },
        ] });
      }
      if (p === '/v1/activity/days') {
        // Half a year that picks up, with quiet weekends and a break.
        const days: Record<string, number> = {};
        if (!fresh(mode)) for (let i = 0; i < 180; i++) {
          const date = new Date(Date.now() - i * 86_400_000), roll = (i * 7919 + 31) % 97 / 97;
          if (i > 70 && i < 84 || [0, 6].includes(date.getDay()) && roll < 0.6 || roll < 0.18) continue;
          days[date.toLocaleDateString('en-CA')] = 1 + Math.floor(roll ** 2 * (i < 60 ? 24 : 11));
        }
        return json(200, { days });
      }
      if (p === '/v1/activity' && mode === 'infra') {
        const changes = Array.from({ length: 224 }, (_, i) => ({
          id: 224 - i, at: ago(60_000 + Math.floor(i ** 1.21 % 165) * 3600_000), actor: 'tubd',
          summary: 'Took the scheduled snapshot of notes', ok: true,
        }));
        return json(200, changes.filter(r => r.id > Number(u.searchParams.get('after') || 0)));
      }
      if (p === '/v1/activity') return json(200, activity.filter((r) => r.id > Number(u.searchParams.get('after') || 0)));
      // tubs.dev taken away (choosing a domain of one's own, or its switch) or added back, until the page is opened again.
      if (p === '/v1/tunnel' && req.method === 'DELETE') {
        if (u.searchParams.get('domain') === 'tubs.dev') relayNow.set(mode, false);
        return json(200, { ok: true });
      }
      // Another domain made the main one: the dashboard moves there.
      if (p === '/v1/tunnel/main' && req.method === 'PUT') {
        const { domain } = await body();
        const t = tunnel(mode, consent(mode) === true);
        return json(200, { ...t, dashboardAddress: { ...t.dashboardAddress, host: `${t.dashboardAddress.name}.${String(domain)}` } });
      }
      // An address that opens another tub from now on. In move-fails the other tub refuses it.
      const mv = /^\/v1\/tubs\/([^/]+)\/addresses\/([^/]+)\/move$/.exec(p);
      if (mv && req.method === 'POST') {
        const { to, service } = await body();
        if (mode === 'move-fails') return json(409, { error: `${String(to)} is paused. Resume it first.` });
        await new Promise((r) => setTimeout(r, 300));
        moved.set(mode, [...(moved.get(mode) ?? []), { host: decodeURIComponent(mv[2]!), to: String(to), service: String(service) }]);
        return json(200, { from: all[mv[1]!], to: all[String(to)] });
      }
      // A tunnel switched off or on. The mock remembers it until the page is opened again; one that comes back takes a moment.
      if (p === '/v1/tunnel/pause' && req.method === 'PUT') {
        const { domain, paused } = await body();
        const now = tunnelsNow.get(mode) ?? new Map<string, number>();
        now.set(String(domain), paused ? 0 : Date.now());
        tunnelsNow.set(mode, now);
        return json(200, switched(tunnel(mode, consent(mode) === true), mode, now));
      }
      if (mode === 'fleet-none' && p === '/v1/tunnel') return json(200, { enabled: false, connect: true });
      if (p === '/v1/tunnel') {
        const on = relayNow.get(mode);
        const shown = mode === 'web-relay' && on === false ? 'web-own' : mode === 'web-extra' && on ? 'web-extra-on' : mode;
        return json(200, switched(tunnel(shown, consent(mode) === true, relayDash.get(mode) ?? false), mode, tunnelsNow.get(mode)));
      }
      if (p === '/v1/tunnel/relay' && req.method === 'GET') {
        return json(200, mode === 'web-taken' ? { name: 'sunny-tubs', hostname: 'sunny-tubs.tubs.dev', available: false, reason: 'taken', message: 'sunny-tubs.tubs.dev is taken. Choose another name.' } : { name: 'sunny-tubs', hostname: 'sunny-tubs.tubs.dev', available: true });
      }
      if (p === '/v1/tunnel/relay') {
        relayNow.set(mode, true);
        return json(200, tunnel('web-relay', true));
      }
      if (p === '/v1/instance/suggestion') return json(200, { name: suggestName() });
      if (p === '/v1/auth-providers') {
        if (req.method === 'PUT') {
          const b = await body();
          providers.default = String(b.default ?? providers.default);
          if (Array.isArray(b.enabled)) for (const x of providers.providers) x.enabled = b.enabled.includes(x.id);
          const clerk = b.clerk as { shared?: boolean } | undefined;
          if (clerk) for (const x of providers.providers) if (x.id === 'clerk') x.shared = !!clerk.shared;
        }
        // Sherlock is one of the Shebang services: blocked without the agreement.
        const blocked = !consent(mode);
        const list = providers.providers.map((x) => (x.id === 'sherlock' && blocked ? { ...x, enabled: false, blocked: true } : x));
        const on = list.filter((x) => x.enabled).map((x) => x.id);
        return json(200, { ...providers, providers: list, default: on.includes(providers.default) ? providers.default : on[0] });
      }
      if (p === '/v1/services') return json(200, { avatar: u.searchParams.has('profile') ? '/mock-avatar.svg' : undefined, connected: mode !== 'fresh' && mode !== 'web-account' && mode !== 'services-unlinked', email: 'braven@example.com', tier: 'free', access: isPublic(mode) ? 'public' : 'beta', url: 'https://services.shebang.pro', services: [], appEnv: [], ...ownerState(mode)?.services });
      // The access code: GOOD-CODE-1234 lets the account in (for this answer only); anything else is wrong.
      if (p === '/v1/services/access-code' && req.method === 'POST') {
        const b = await body();
        if (String(b.code).toUpperCase().replace(/[^A-Z0-9]/g, '') !== 'GOODCODE1234') return json(400, { error: 'shebang services: that access code is not valid, or has been used up' });
        return json(200, { connected: true, email: 'braven@example.com', tier: 'free', access: 'beta', url: 'https://services.shebang.pro', services: [], appEnv: [] });
      }
      if (p === '/v1/api-key') return json(200, { key: 'tubd_mock_key' });
      if (p === '/v1/github' || p.startsWith('/v1/github/connect')) {
        // Starting it leaves a code waiting for this browser, until Cancel.
        const started = /(?:^|;\s*)githubCode=1/.test(req.headers.cookie ?? '');
        const connect = p === '/v1/github/connect';
        const refused = mode === 'github-rejected' ? { connected: true, login: 'braven', via: 'device', refused: true } : { connected: false };
        if (connect) res.setHeader('set-cookie', `githubCode=${req.method === 'POST' ? '1; Path=/' : '; Path=/; Max-Age=0'}`);
        if (connect ? req.method === 'POST' : started || mode === 'github-wait') {
          return json(200, { ...refused, device: true, pending: { userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: new Date(Date.now() + 900_000).toISOString() } });
        }
        const off = ['fresh', 'empty', 'no-github', 'ask-github', 'ask-quiet'].includes(mode);
        if (mode === 'github-rejected') return json(200, { ...refused, device: true });
        return json(200, off ? { connected: false, device: true } : { connected: true, login: ownerState(mode) ? 'sam-rivers' : 'braven', via: 'device', device: true });
      }
      if (p === '/v1/github/repos' && req.method === 'GET') {
        if (mode === 'github-rejected') return json(424,{error:'GitHub refused the token: connect GitHub again'});
        return json(200, ['notes', 'beadreader', 'flashdeck', 'chiambucket', 'stackchan-lidar'].map((n, i) => ({ fullName: `braven/${n}`, private: i !== 3, defaultBranch: 'main', htmlUrl: `https://github.com/braven/${n}` })));
      }
      if (p === '/v1/snapshots/defaults') return json(200, { maxCount: 10, maxBytes: 2 * 1024 ** 3, everyHours: 24 });
      if (p === '/v1/alerts' && req.method === 'GET') {
        const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
        const words: Record<string, [boolean, string]> = { 'deploy.failed': [true, 'A deploy failed'], 'deploy.done': [false, 'A deploy finished'], 'tub.unhealthy': [true, 'A service is down, restarting or unhealthy'], 'tub.recovered': [true, 'A service that was down is back'], 'snapshot.failed': [true, 'A scheduled snapshot failed'], 'source.failed': [true, 'GitHub could not be reached, or its branch is gone'], 'preview.failed': [true, "A pull request's preview would not deploy"], 'disk.full': [true, 'The disk is nearly full'], 'task.failed': [true, 'A scheduled task failed'], 'offsite.failed': [true, 'A snapshot could not be copied off-site'], test: [true, 'A test from Settings'] };
        return json(200, {
          settings: { quietMinutes: 60, diskPercent: 90, channels: [
            { id: 'c1', url: 'https://ntfy.sh/braven-tubs-7f3k', format: 'ntfy', secret: '', name: 'Phone (ntfy)', last: { at: ago(300), ok: true, status: 200 } },
            { id: 'c2', url: 'https://hooks.example.com/tubs', format: 'json', secret: '', events: ['deploy.failed', 'task.failed'], last: { at: ago(1300), ok: false, status: 502, error: 'answered 502' } },
          ] },
          events: Object.fromEntries(Object.entries(words).map(([e, [on, w]]) => [e, { on, words: w }])),
          recent: [
            { id: 'a3', event: 'task.failed', level: 'error', title: "notes's task vacuum failed", detail: 'exit code 1: password authentication failed for user "notes"', tub: 'notes', at: ago(60 * 20), sent: ['phone', 'c1', 'c2'] },
            { id: 'a2', event: 'tub.recovered', level: 'info', title: 'flashdeck: web is running again', tub: 'flashdeck', at: ago(60 * 30), sent: ['phone', 'c1'] },
            { id: 'a1', event: 'deploy.failed', level: 'error', title: 'notes would not deploy', detail: 'the build failed, so nothing changed', tub: 'notes', at: ago(60 * 5), sent: ['phone', 'c1', 'c2'] },
          ],
        });
      }
      if (p === '/v1/templates' && req.method === 'GET') {
        const b = JSON.parse(await readFile(path.join(import.meta.dirname, '..', '..', 'templates', 'coolify.json'), 'utf8')) as { templates: { slug: string; files?: unknown; secrets?: unknown }[] };
        const ran: Record<string, { at: string; tub: string }> = { 'it-tools': { at: new Date(Date.now() - 2 * 86400_000).toISOString(), tub: 'it-tools' }, miniflux: { at: new Date(Date.now() - 5 * 3600_000).toISOString(), tub: 'reader' } };
        return json(200, b.templates.map(({ files: _f, secrets: _s, ...t }) => ({ ...t, ...(ran[t.slug] ? { tested: ran[t.slug] } : {}) })));
      }
      const tplOne = /^\/v1\/templates\/([a-z0-9-]+)$/.exec(p);
      if (tplOne && req.method === 'GET') {
        const b = JSON.parse(await readFile(path.join(import.meta.dirname, '..', '..', 'templates', 'coolify.json'), 'utf8')) as { templates: { slug: string }[] };
        const t = b.templates.find((x) => x.slug === tplOne[1]);
        return t ? json(200, t) : json(404, { error: `no template ${tplOne[1]}` });
      }
      if (p.startsWith('/v1/offsite') && features(mode).at(-1)!.state !== 'on') return json(409, { error: mode === 'offsite-failed' ? 'Off-site copies isn’t running. The off-site settings can’t be read (.tubd/offsite.json).' : 'Off-site copies is off. Turn it on in Settings or with module.set.' });
      if (p === '/v1/offsite/copies' && req.method === 'GET') {
        const mine = snapshots(u.searchParams.get('tub') ?? 'notes').snapshots.slice(1).map((x) => ({ tub: 'notes', id: x.id, key: `tubs/notes/${x.id}.zip.enc`, bytes: x.bytes, at: x.at, encrypted: true }));
        return json(200, [...mine, { tub: 'notes', id: '20261101T020000000Z-77aa', key: 'tubs/notes/20261101T020000000Z-77aa.zip.enc', bytes: 14_800_000, at: ago(26 * 86_400_000), encrypted: true }]);
      }
      if (p === '/v1/devices' && req.method === 'GET') return json(200, mode === 'fresh' ? [] : [
        { id: 'd1', name: "Braven's iPhone", via: 'shebang', createdAt: ago(9 * 86_400_000), lastUsedAt: ago(20 * 60_000) },
        { id: 'd2', name: 'Pixel 8', via: 'password', createdAt: ago(40 * 86_400_000), lastUsedAt: ago(12 * 86_400_000) },
      ]);
      if (p === '/v1/images' && req.method === 'GET') return json(200, { images: [
        { id: '3f9a1c2b7d10', bytes: 412_000_000, created: ago(3 * 86_400_000), why: 'an old build of notes' },
        { id: 'a01e77c45b9f', tags: ['tubs-flashcards-web:latest'], bytes: 288_000_000, created: ago(30 * 86_400_000), why: 'built for a tub that no longer exists' },
      ], bytes: 700_000_000 });
      if (p === '/v1/offsite' && mode === 'offsite-empty') return json(200, {
        on: false, bucket: '', endpoint: '', prefix: 'tubs', region: 'auto', accessKeyId: '', secretAccessKey: false, encrypted: false, keep: 30,
      });
      if (p === '/v1/offsite' && req.method === 'GET') return json(200, { on: true, endpoint: 'https://4f1c0a.r2.cloudflarestorage.com', region: 'auto', bucket: 'tubs-backups', prefix: 'tubs', accessKeyId: 'a71b3c09e2f44d5e', secretAccessKey: true, encrypted: true, keep: 30, last: { at: new Date(Date.now() - 42 * 60_000).toISOString(), ok: true, tub: 'notes', id: 'x' } });
      if (p === '/v1/icons') return json(200, { library: 'lucide', names: (await readdir(ICONS)).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4)) });
      const ic = /^\/v1\/icons\/([a-z0-9-]+)\.svg$/.exec(p);
      if (ic) {
        res.writeHead(200, { 'content-type': 'image/svg+xml' });
        return res.end(await readFile(path.join(ICONS, `${ic[1]}.svg`)));
      }
      if (p === '/v1/widgets') return json(200, mode === 'fresh' || mode === 'empty' ? [] : Object.entries(WIDGETS).map(([tub, w]) => ({ tub, ...w })));
      if (p.startsWith('/v1/layouts/')) {
        const key = `${mode}:${decodeURIComponent(p.slice('/v1/layouts/'.length))}`;
        if (req.method === 'PUT') return json(200, (layouts.set(key, await body()), layouts.get(key)));
        if (req.method === 'DELETE') return json(200, (layouts.delete(key), null));
        return json(200, layouts.get(key) ?? null);
      }
      if (SETUPS[mode] && req.method === 'GET' && (p === '/v1/tubs' || p === '/v1/tubs/flashdeck')) {
        const { hold, update, failed } = SETUPS[mode]!;
        const flash = { ...all.flashdeck, setup: { hold: !!hold, ...(update ? { update } : {}), ...(failed ? { failed } : {}) }, ...(hold ? { services: [] } : {}) };
        return json(200, p === '/v1/tubs' ? Object.values(all).map((t) => (t.name === 'flashdeck' ? flash : t)) : flash);
      }
      if (p === '/v1/tubs' && mode === 'infra') {
        return json(200, Object.values(all).map(t => {
          if (t.name === 'homepage') return { ...t, meshOff: true };
          if (t.name === 'beadreader') return { ...t, mesh: 'beadreader-tub' };
          if (t.name === 'sonarr') return { ...t, mesh: 'sonarr-tub', iconUrl: '/favicon.svg' };
          if (t.name === 'radarr') return { ...t, services: [...t.services as unknown[], { service: 'worker', state: 'running' }] };
          if (t.name === 'jellyfin') return { ...t, mesh: 'jellyfin-tub', paused: [t.domain], external: [{ service: 'jellyfin', url: 'https://media.example.net' }] };
          return t;
        }));
      }
      if (p === '/v1/tubs' && mode === 'healthy') return json(200, [all.jellyfin, all.sonarr]);
      // A new instance, set up and linked to nothing.
      if (mode === 'fleet-none' && p === '/v1/fleet') return json(200, { workers: [], instances: [] });
      if (mode === 'fleet-none' && p === '/v1/tubs') return json(200, []);
      // Most screens are of a machine that is the only one.
      if (p === '/v1/fleet' && !/^(fleet|agents|project|nearby)/.test(mode)) return json(200, { workers: [], instances: [] });
      if (p === '/v1/fleet') return json(200, {
        workers: [{ name: 'office', online: true, url: 'https://office.example.com', id: 'w', version: '0.67.0', profile: { icon: 'building-2', color: '#62b2ff' },
          tubs: [{ name: 'notes-db', mesh: 'notes-db-office' }, { name: 'notes-print', mesh: 'notes-print-office', ...(mode === 'fleet-all' ? { publicUrl: 'https://print.office.example', services: [{ service: 'web', state: 'running', health: '', exitCode: 0 }] } : {}) }] }],
        instances: [{ id: 'i_' + 'c'.repeat(20), name: mode === 'agents-looks' ? 'vault' : 'cabin', profile: { icon: 'trees', color: '#c5a0ff' } }],
      });
      if (p === '/v1/projects') return json(200, mode === 'fresh' || mode === 'empty' ? [] : [notesProject]);
      if (p === '/v1/projects/notes') return json(200, notesProject);
      if (p.startsWith('/v1/projects/')) return json(404, { error: `no tub here is part of a project named ${decodeURIComponent(p.slice(13))}` });
      if (p === '/v1/tubs') return json(200, mode === 'fresh' || mode === 'empty' || mode === 'core-only' ? [] : mode === 'busy' ? Object.values(all).map((t) => (t.name === 'notes' ? { ...t, activity: 'deploying' } : t)) : withMoves(Object.values(all).map((t) => ({ ...t, group: foldersOf(mode).of.get(String(t.name)) ?? undefined })), mode));
      if (/^\/v1\/(tubs\/[^/]+\/)?analytics(\/|$)/.test(p) && features(mode).find((f) => f.id === 'analytics')!.state !== 'on') return json(409, { error: 'Visitor analytics is off. Turn it on in Settings or with module.set.' });
      if (p === '/v1/analytics') {
        if (req.method === 'PUT') {
          const b = (await body()) as { mode?: string; traffic?: boolean };
          if (b.mode !== undefined) analyticsMode.set(mode, String(b.mode));
          if (b.traffic !== undefined) trafficSet.set(mode, b.traffic);
        }
        const am = anModeOf(mode);
        const list = mode === 'fresh' || mode === 'empty' ? [] : Object.values(all);
        return json(200, {
          mode: am,
          tag: '<script defer src="/_shebang/analytics.js"></script>',
          traffic: anTrafficOf(mode),
          tubs: list.map((t) => {
            const r = analyticsReport(t as { name: unknown; publics?: { addresses: string[] }[] }, '24h', mode) as { off: boolean; source: string | null; totals?: { visitors: number; pageviews: number }; live?: { visitors: number }; traffic: ReturnType<typeof trafficReport> | null };
            const hostnames = ((t.publics ?? []) as { addresses: string[] }[]).flatMap((x) => x.addresses);
            const tr = r.traffic && hostnames.length ? { requests24h: r.traffic.totals.requests, trafficVisitors24h: r.traffic.totals.visitors } : {};
            return { name: t.name, hostnames, off: r.off, ...(r.source && r.totals ? { visitors24h: r.totals.visitors, pageviews24h: r.totals.pageviews, live: r.live?.visitors ?? 0 } : {}), ...tr };
          }),
        });
      }
      if (p === '/v1/analytics/totals') {
        if (mode === 'no-stats') return json(200, { since: null, bytesOut: null, visitors: null, days: [] });
        if (fresh(mode)) return json(200, { since: null, bytesOut: 0, visitors: 0, days: [] });
        const days = Array.from({ length: 30 }, (_, i) => {
          const at = Date.now() - (29 - i) * 86_400_000, wave = (1.2 + Math.sin(i / 4.5)) * ([0, 6].includes(new Date(at).getUTCDay()) ? 0.6 : 1) * (0.75 + ((i * 7919) % 97) / 194);
          return { day: new Date(at).toISOString().slice(0, 10), bytesOut: Math.round(wave * 6.1e9), visitors: Math.round(wave * 210 + ((i * 31) % 17) * 9) };
        });
        return json(200, { since: '2026-08-14', bytesOut: 1.32e12, visitors: 48_213, days });
      }
      if (p === '/v1/analytics/traffic') {
        if (!anTrafficOf(mode) || mode === 'fresh' || mode === 'empty') return json(200, { traffic: anTrafficOf(mode), series: [], tubs: [] });
        const rows = Object.values(all)
          .map((t) => ({ t, tr: trafficReport(String(t.name), ((t.publics ?? []) as { addresses: string[] }[]).flatMap((x) => x.addresses), '24h', mode) }))
          .filter((x) => x.tr.totals.requests > 0)
          .sort((a, b) => b.tr.totals.requests - a.tr.totals.requests);
        const series = rows[0]?.tr.series.map((pt, i) => ({ t: pt.t, requests: rows.reduce((n, x) => n + x.tr.series[i]!.requests, 0), errors: rows.reduce((n, x) => n + x.tr.series[i]!.errors, 0) })) ?? [];
        return json(200, { traffic: true, series, tubs: rows.map((x) => ({ tub: String(x.t.name), requests: x.tr.totals.requests, visitors: x.tr.totals.visitors, bytesOut: x.tr.totals.bytesOut, s5xx: x.tr.totals.s5xx, bots: x.tr.totals.bots })) });
      }
      const t = /^\/v1\/tubs\/([^/]+)(?:\/(.+))?$/.exec(p);
      if (t) {
        const log = /^deploys\/([^/]+)$/.exec(t[2] ?? '');
        const logged = log && graphOf(t[1]!.startsWith('notes') ? 'notes' : t[1]!, mode).deploys.find((d) => d.id === log[1]);
        if (logged) return json(200, { id: logged.id, message: logged.title, by: logged.by, startedAt: logged.at, finishedAt: new Date(Date.parse(logged.at) + (logged.ms ?? 0)).toISOString(), ok: logged.state === 'ok', ...('error' in logged ? { error: logged.error } : {}), log: deployLog(logged.state === 'ok') });
        const tub = all[decodeURIComponent(t[1]!)];
        if (!tub) return json(404, { error: `no tub named ${t[1]}` });
        const rest = t[2];
        if (!rest) return json(200, { ...tub, group: foldersOf(mode).of.get(String(tub.name)) ?? undefined });
        if (rest === 'widgets') return json(200, WIDGETS[String(tub.name)] ?? { widgets: [], pages: [] });
        const wd = /^widgets\/([a-z0-9-]+)$/.exec(rest);
        if (wd) {
          const key = `${String(tub.name)}/${wd[1]}`;
          const decl = WIDGETS[String(tub.name)]?.widgets.find((x) => x.id === wd[1]);
          if (!decl) return json(404, { error: `${String(tub.name)} has no widget ${wd[1]}` });
          const value = WIDGET_DATA[key];
          return json(200, value ? { kind: decl.kind, value, at: new Date().toISOString() } : { kind: decl.kind, error: 'web answered /tubs/backlinks.json with HTTP 404', at: new Date().toISOString() });
        }
        if (rest === 'files') return json(200, await listDir(files, u.searchParams.get('path') ?? ''));
        if (rest === 'boot') return json(200, bootLog(tub));
        if (rest === 'analytics' && req.method === 'PUT') {
          const off = (await body()).off === true;
          const set = anOffOf(mode);
          if (off) set.add(String(tub.name));
          else {
            set.delete(String(tub.name));
            if (anModeOf(mode) === 'off' && !anTrafficOf(mode)) (analyticsMode.set(mode, 'local'), trafficSet.set(mode, true));
          }
          return json(200, { name: tub.name, off });
        }
        if (rest === 'analytics') return json(200, analyticsReport(tub as { name: unknown; publics?: { addresses: string[] }[] }, u.searchParams.get('range') ?? '7d', mode));
        if (rest === 'disk') {
          const b = req.method === 'PUT' ? await body() : {};
          const has = b.disk === false ? false : b.disk === true || (tub.disk !== undefined && mode !== 'no-disks');
          const kind = !has ? 'folder' : mode === 'btrfs' ? 'btrfs' : 'sparse';
          const max = typeof b.maxBytes === 'string' ? parseSize(b.maxBytes, 'maxBytes')! : 256 * 1024 ** 3;
          return json(200, kind === 'sparse' ? { kind, usedBytes: 1.84 * 1024 ** 3, allocatedBytes: 1.9 * 1024 ** 3, sizeBytes: max * 0.985, maxBytes: max, mounted: true, machine: machineDisks() } : { kind, usedBytes: 1.84 * 1024 ** 3, machine: machineDisks() });
        }
        if (rest === 'limits') {
          const l = (req.method === 'PUT' ? parseLimits(await body(), 24) : (tub.limits as Record<string, unknown> | undefined)) ?? { mode: 'off' };
          const supported = mode !== 'no-limits';
          const usage = tub.name === 'flashdeck' && !SETUPS[mode]?.hold ? { cpuPercent: 61, memoryBytes: 905 * 1024 ** 2, pids: 187, memoryHighEvents: 14, memoryMaxEvents: 0, oomKills: 0, cpuThrottled: 3200 } : tub.name === 'jellyfin' ? { cpuPercent: 140, memoryBytes: 1.4 * 1024 ** 3, pids: 61, memoryHighEvents: 0, memoryMaxEvents: 0, oomKills: 0, cpuThrottled: 0 } : { cpuPercent: 0.4, memoryBytes: 180 * 1024 ** 2 };
          return json(200, { ...l, supported, ...(supported ? {} : { reason: "limits need Docker's systemd cgroup driver; this Docker uses cgroupfs (on Docker Desktop, not yet supported)" }), inSlice: l.mode !== 'off', machine: { cpus: 24, memoryBytes: 24 * 1024 ** 3 }, usage, ...(req.method === 'PUT' ? { restarted: false } : {}) });
        }
        if (rest === 'terminal') return json(200, mode === 'term-fail' ? { ok: false, reason: "There is no shell (/bin/sh) in web's image, so it can't open a terminal. Its output is in the boot log and Logs." } : { ok: true });
        if (rest === 'organize') {
          const b = await body();
          if (b.group !== undefined) foldersOf(mode).of.set(String(tub.name), (b.group as string | null) || null);
          return json(200, { ...tub, ...(Array.isArray(b.tags) ? { tags: b.tags } : {}), ...(b.group !== undefined ? { group: b.group ?? undefined } : {}) });
        }
        // Environment: notes needs SMTP_HOST, which is empty; DATABASE_URL and SECRET_KEY are set.
        if (rest === 'env' && req.method === 'PUT') {
          const b = await body();
          const values = (b.values ?? {}) as Record<string, string | null>;
          return json(200, { ...envOf(String(tub.name), false), applied: b.apply === true, changed: Object.keys(values) });
        }
        if (rest === 'env') return json(200, envOf(String(tub.name), u.searchParams.get('reveal') === 'true'));
        if (rest === 'tasks') return json(200, tasksOf(String(tub.name)));
        const taskRun = /^tasks\/([^/]+)\/run$/.exec(rest);
        if (taskRun) return json(200, { task: decodeURIComponent(taskRun[1]!), at: new Date().toISOString(), by: 'owner', ok: true, exitCode: 0, ms: 840, output: 'Sent 3 digests.\n' });
        if (/^tasks\/[^/]+$/.test(rest)) return json(200, { task: rest.slice(6), on: (await body()).on === true });
        if (rest === 'deploys') return json(200, deploysOf(String(tub.name)));
        if (rest.startsWith('deploys/')) {
          const d = deploysOf(String(tub.name)).find((x) => x.id === rest.slice(8)) ?? deploysOf(String(tub.name))[0];
          return json(200, { ...d, log: deployLog(d?.ok !== false) });
        }
        if (rest === 'deploy-graph') return json(200, graphOf(String(tub.name), mode));
        if (rest === 'branches') return mode === 'deploys-offline' ? json(502, { error: 'could not reach GitHub' }) : json(200, branchesOf(String(tub.name)));
        if ((rest === 'publish' || rest === 'revert') && mode === 'deploys-stale') return json(409, { error: 'The live version changed. Check it before publishing.' });
        if (rest === 'branches/preview' || rest === 'branches/preview/stop' || rest === 'publish' || rest === 'previews/sync') return json(200, { name: String(tub.name), warnings: [] });
        if (rest === 'source/settings' && req.method === 'PUT') {
          if (!sourceWas.has(String(tub.name))) sourceWas.set(String(tub.name), tub.source);
          tub.source = { ...(tub.source as object), ...(await body()) };
          return json(200, tub);
        }
        if (rest === 'previews' && req.method === 'PUT') return json(200, { on: (await body()).on === true });
        if (rest === 'previews') return json(200, previewsOf(String(tub.name)));
        if (rest === 'history') return json(200, history(String(tub.name)));
        if (rest === 'snapshots/limits' && req.method === 'PUT') return json(200, await body());
        if (rest === 'snapshots') return json(200, snapshots(String(tub.name)));
        // tubs mesh: notes is on it (online); the others are off until switched on on this page.
        if (rest === 'mesh' && req.method === 'PUT') {
          const b = await body();
          meshOn.set(String(tub.name), b.on === true);
          return json(200, { ...tub, mesh: b.on === true ? `${tub.name}-tub` : undefined });
        }
        if (rest === 'mesh') {
          if (!meshStatus(mode).on && !meshOn.get(String(tub.name))) return json(200, { on: false });
          if (mode === 'mesh-sync' && tub.name === 'flashdeck') return json(200, { on: true, hostname: 'flashdeck-tub', address: 'flashdeck-tub.tubs.internal', online: false, error: 'not on the mesh yet: its sidecar has not joined' });
          const on = meshOn.get(String(tub.name)) ?? tub.name === 'notes';
          return json(200, on ? { on: true, ...((ownHead || mode === 'mesh-hosted' || mode === 'mesh-join') && tub.name === 'notes' ? { nodeId: 'n3', network: 'tubs' } : {}), hostname: `${tub.name}-tub`, address: `${tub.name}-tub.tubs.internal`, addresses: ['100.64.0.7', 'fd7a:115c:a1e0::7'], online: true } : { on: false });
        }
        if (rest === 'file' && req.method === 'PUT') {
          const b = await body();
          return json(200, await writeText(files, u.searchParams.get('path') ?? '', String(b.text), b.mtime as string | undefined));
        }
        if (rest === 'file') return json(200, await readText(files, u.searchParams.get('path') ?? ''));
        if (rest === 'logs') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          return res.end('web-1  | listening on :3000\nweb-1  | GET / 200 4ms\n');
        }
        return json(200, tub);
      }
      if (req.method !== 'GET') return json(200, {});
      return json(404, { error: `the mock has no ${p}` });
    } catch (err) {
      return json((err as { status?: number }).status ?? 500, { error: (err as Error).message });
    }
  });
  // The console: a pretend shell that knows a few commands.
  server.on('upgrade', (req, socket, head) => {
    if (opts.upgrade?.(req, socket, head)) return;
    const mode = opts.mode ?? /(?:^|;\s*)mock=([a-z-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
    const u = new URL(req.url ?? '/', 'http://mock');
    const m = /^\/v1\/tubs\/([^/]+)\/terminal$/.exec(u.pathname);
    if (!m) return refuseUpgrade(socket, 404, 'not found');
    if (mode === 'term-fail') return refuseUpgrade(socket, 409, "this service's image has no shell (/bin/sh), so it can't open a terminal");
    const ws = acceptWebSocket(req, socket, head);
    if (!ws) return;
    const svc = u.searchParams.get('service') ?? 'web';
    const prompt = `\x1b[1;32mroot@${svc}\x1b[0m:\x1b[1;34m/app\x1b[0m# `;
    const out = (t: string) => ws.send(Buffer.from(t));
    out(prompt);
    let line = '';
    const answers: Record<string, string> = {
      'ls -la': ['total 48', 'drwxr-xr-x 1 node node 4096 Nov 27 09:12 \x1b[1;34m.\x1b[0m', 'drwxr-xr-x 1 root root 4096 Nov 27 09:12 \x1b[1;34m..\x1b[0m', '-rw-r--r-- 1 node node  412 Nov 20 10:00 package.json', 'drwxr-xr-x 3 node node 4096 Nov 20 10:00 \x1b[1;34mdist\x1b[0m', 'drwxr-xr-x 2 node node 4096 Nov 27 09:12 \x1b[1;34mdata\x1b[0m', '-rw-r--r-- 1 node node 1180 Nov 20 10:00 server.js'].join('\r\n'),
      ls: 'package.json  \x1b[1;34mdist\x1b[0m  \x1b[1;34mdata\x1b[0m  server.js',
      'uname -a': 'Linux 6e3213d3bd4e 6.14.0-37-generic #37 SMP x86_64 GNU/Linux',
      'node -v': 'v22.23.2',
    };
    ws.onMessage = (data, text) => {
      if (text) return;
      for (const ch of data.toString()) {
        if (ch === '\r') {
          const cmd = line.trim();
          line = '';
          if (cmd === 'exit') {
            out('\r\nexit\r\n');
            ws.send(JSON.stringify({ type: 'exit', code: 0 }));
            return ws.close();
          }
          out(`\r\n${cmd ? (answers[cmd] ?? `sh: ${cmd.split(' ')[0]}: not found`) + '\r\n' : ''}${prompt}`);
        } else if (ch === '\x7f') {
          if (line) (line = line.slice(0, -1), out('\b \b'));
        } else {
          line += ch;
          out(ch);
        }
      }
    };
  });
  await new Promise<void>((r) => server.listen(port, opts.host ?? '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    server,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url, close } = await startMock(Number(process.env.PORT ?? 7099));
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  console.log(`mock tubd at ${url} (set the mock cookie to setup, signin, fresh or connecting)`);
}

/** A stand-in for sherlock's embedded sign-in: its layout in the theme it was given, and the messages the real one sends. */
function fakeEmbed(q: URLSearchParams): string {
  const t = (k: string, d: string) => (q.get(k) ?? d).replace(/[<>"]/g, '');
  const mode = q.get('mode');
  return `<!doctype html><meta charset="utf-8"><style>
  html,body{margin:0;background:${t('bg', 'transparent')};color:${t('text', '#f7f3f1')};font:15px/1.5 Archivo,system-ui,sans-serif;color-scheme:dark}
  form{display:grid;gap:10px;padding:2px}
  .btn{display:flex;align-items:center;justify-content:center;gap:9px;height:44px;border:0;border-radius:999px;background:${t('accent', '#fff')};color:${t('accentText', '#111')};font:650 15px Archivo,system-ui;cursor:pointer}
  .btn i{width:18px;height:18px;border-radius:5px;background:#ec3013;display:inline-block}
  label{display:grid;gap:5px;min-width:0;font-size:13px;font-weight:650;color:${t('label', '#f7f3f1')}} input{min-width:0;height:40px;border-radius:${t('fieldRadius', '8')}px;border:1px solid rgba(255,255,255,.2);background:${t('field', '#0f0d0d')};color:inherit;padding:0 12px;font:400 16px system-ui}
  .row{display:flex;gap:8px}.row .alt{flex:1;height:40px;border-radius:999px;border:1px solid rgba(255,255,255,.2);background:transparent;color:inherit;font:600 13.5px Archivo,system-ui}
  .muted{color:${t('muted', '#c6bebb')};font-size:13px;text-align:center}.foot{display:flex;justify-content:center;gap:6px;align-items:center;margin-top:8px;color:${t('muted', '#c6bebb')};font-size:12px}
  .foot i{width:12px;height:12px;border-radius:3px;background:#ec3013;display:inline-block}
  ${q.get('purpose') === 'setup' ? `
  @font-face{font-family:Archivo;src:url('/fonts/Archivo-latin.woff2') format('woff2');font-weight:400 800}
  form{gap:17px;padding:3px;font:16px/1.4 Archivo,system-ui}
  label{font-size:15px;font-weight:600;gap:8px}input,.btn,.row .alt{box-sizing:border-box;height:50px;font:inherit;font-size:16px}
  .btn,.row .alt{font-weight:600}input{font-weight:400;padding:0 14px;border-color:${t('border','#55585c')}}
  input:focus-visible{outline:2px solid ${t('accent','#fff')};outline-offset:1px}
  input::placeholder{color:${t('muted','#bec1c6')};opacity:.65}
  ` : ''}
  </style><form><label>Email<input type="email" value="" placeholder="you@example.com"></label><label>Password<input type="password"></label>
  <button class="btn" type="button"><i></i>${t('buttonText', 'Sign in with shebang!')}</button>
  <p class="muted" style="margin:0">or <u>email me a code</u> · <u>forgot?</u></p>
  <div class="row"><button class="alt" type="button">Google</button><button class="alt" type="button">GitHub</button></div>
  <div class="foot"><i></i>sherlock</div></form>
  <script>parent.postMessage({source:'sherlock',type:'ready'},'*');parent.postMessage({source:'sherlock',type:'resize',height:document.documentElement.scrollHeight},'*');${mode === 'never' ? '' : ''}</script>`;
}
