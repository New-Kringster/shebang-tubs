// Actions on one tub: deploying, running, watching, addresses, files,
// history, snapshots, limits and the rest of what a tub's page offers.
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { engines } from '../../database.ts';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tempDir } from '../../archive.ts';
import { FILE_MAX_BYTES } from '../../files.ts';
import { ICON_MAX_BYTES } from '../../icons.ts';
import { TubError } from '../../errors.ts';
import { RANGE_NAMES } from '../../metrics.ts';
import { PACKS, type BuildChoice } from '../../buildpacks.ts';
import { CHECK_SECONDS, DESKTOP, MAX_PAGES, PHONE } from '../../check.ts';
import { action, type Action } from '../registry.ts';
import { s } from '../schema.ts';
import { ICON_HEADERS, json, need, readAll, saveRaw, SECRET_FILE, setupLink, text } from '../util.ts';

const name = s.str('the tub');
const sizeOrNull = (doc: string) => s.opt({ ...s.any(doc), nullable: true as const });

/** How to build a folder with no compose file (a build pack); each is a default an agent may override. */
const buildFields = (where?: 'query') => {
  const w = where ? { in: where } : {};
  return {
    pack: s.opt(s.str('build pack for a folder with no compose file: auto (default), dockerfile, site (wrangler.json: files and functions on workerd), static or railpack', { enum: ['auto', ...PACKS] as const, ...w })),
    port: s.opt(s.int('the port the app listens on (default: EXPOSE, 80 for static, else 8080 given as PORT)', { min: 1, max: 65535, ...w })),
    root: s.opt(s.str('static: the folder to serve', w)),
    buildCmd: s.opt(s.str('railpack: the build command', w)),
    startCmd: s.opt(s.str('railpack: the start command', w)),
    dockerfile: s.opt(s.str('dockerfile: its path, default Dockerfile', w)),
  };
};
type BuildInput = { pack?: 'auto' | BuildChoice['pack']; port?: number; root?: string; buildCmd?: string; startCmd?: string; dockerfile?: string };
/** The build settings given, or undefined when none were. */
function buildOf(i: BuildInput): BuildChoice | undefined {
  const out: BuildChoice = {};
  if (i.pack) out.pack = i.pack;
  for (const k of ['port', 'root', 'buildCmd', 'startCmd', 'dockerfile'] as const) if (i[k] !== undefined && i[k] !== '') (out as Record<string, unknown>)[k] = i[k];
  return Object.keys(out).length ? out : undefined;
}

export const tubActions: Action[] = [
  action({
    id: 'tubs.list', method: 'GET', path: '/v1/tubs', group: 'read',
    title: 'List tubs', doc: 'Every tub with its services and their states.',
    input: {},
    run: (_i, _c, d) => d.store.list(),
  }),
  action({
    id: 'projects.list', method: 'GET', path: '/v1/projects', group: 'read',
    title: 'List projects',
    doc: 'Projects the tubs here are part of (tub.yaml project:), each with every part wherever it runs: [{name, parts: [{part, place, here, state?, machine?, address?, online?}], clashes, note?}]. Parts reach each other by tub name over the mesh.',
    input: {},
    run: async (_i, _c, d) => (d.store.projects ? d.store.projects.list() : []),
  }),
  action({
    id: 'project.get', method: 'GET', path: '/v1/projects/:project', group: 'read',
    title: 'Show project {project}',
    doc: 'One project: its parts on this instance and on others on the same mesh head, which instance each runs on, whether the head hears from it, and part names two machines share (clashes).',
    input: { project: s.str('the project, as tub.yaml names it') },
    run: (i, _c, d) => {
      if (!d.store.projects) throw new TubError(404, `no tub here is part of a project named ${i.project}`);
      return d.store.projects.get(i.project);
    },
  }),
  action({
    id: 'tub.get', method: 'GET', path: '/v1/tubs/:name', group: 'read',
    title: 'Show {name}', doc: 'One tub: services, addresses, source, size.',
    input: { name },
    run: (i, _c, d) => d.store.get(i.name),
  }),
  action({
    id: 'tub.deploy', method: 'PUT', path: '/v1/tubs/:name', group: 'apps', body: 'raw',
    title: 'Deploy {name}', done: 'Deployed {name}',
    doc: 'Deploys a tub zip, or one plain compose file, as the body (a new tub, or a new version of this one; its data stays). A zip with no compose file is built with a build pack (a Dockerfile, plain files, or Railpack), which writes compose.yaml into the tub. Header x-tub-passphrase opens an encrypted zip. Header If-None-Match: * adds a new tub only, and answers 412 if the name is taken. Over MCP, give the body as `body` (base64 for a zip, with bodyBase64: true).',
    input: {
      name,
      wait: s.opt(s.bool('wait until it is up or has failed (at most 5 minutes) and say how it went', { in: 'query' })),
      onFailure: s.opt(s.str('keep (default) or revert: if it fails once up, go back to the version before (waits)', { enum: ['keep', 'revert'] as const, in: 'query' })),
      noCache: s.opt(s.bool('build every image from scratch, without Docker\'s build cache, pulling newer base images', { in: 'query' })),
      ...buildFields('query'),
    },
    run: async (i, c, d) => {
      const n = i.name;
      const dir = await tempDir('tubd-upload-');
      try {
        const zip = path.join(dir, 'upload.zip');
        await saveRaw(c.raw(), zip);
        const r = await d.store.deploy(n, zip, c.header('x-tub-passphrase'), c.by, buildOf(i),
          { ...(i.noCache ? { noCache: true } : {}), ...(c.header('if-none-match') === '*' ? { createOnly: true } : {}) });
        return setupLink(await d.store.settle(n, r, { ...(i.wait ? { wait: true } : {}), ...(i.onFailure ? { onFailure: i.onFailure } : {}), by: c.by }), c, d);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  }),
  action({
    id: 'tub.redeploy', method: 'POST', path: '/v1/tubs/:name/redeploy', group: 'apps',
    title: 'Redeploy {name}', done: 'Redeployed {name}',
    doc: 'Deploys the tub\'s current version again: pulls newer images for every service that is not built, and rebuilds the ones that are (noCache: from scratch). For a new image of the same tag, or a fresh build. Its data stays; a new version is recorded.',
    input: {
      name,
      noCache: s.opt(s.bool('build without Docker\'s build cache, pulling newer base images')),
      wait: s.opt(s.bool('wait until it is up or has failed (at most 5 minutes) and say how it went')),
      onFailure: s.opt(s.str('keep (default) or revert: if it fails once up, go back to the version before (waits)', { enum: ['keep', 'revert'] as const })),
    },
    run: async (i, c, d) => d.store.settle(i.name, await d.store.redeploy(i.name, { ...(i.noCache ? { noCache: true } : {}), by: c.by }), { ...(i.wait ? { wait: true } : {}), ...(i.onFailure ? { onFailure: i.onFailure } : {}), by: c.by }),
  }),
  action({
    id: 'tub.hook.create', method: 'POST', path: '/v1/tubs/:name/hook', group: 'apps', sensitive: true,
    title: 'Make a deploy hook for {name}', done: 'Made a deploy hook for {name}',
    doc: 'A URL CI can POST to, to deploy the tub: a tub that follows GitHub deploys its branch\'s newest commit, any other deploys its current version again with newer images. Send the token as Authorization: Bearer <token>; add ?wait=1 to answer when it is up. The token is shown this once; again makes a new one and stops the old.',
    input: { name },
    run: (i, _c, d) => d.store.createHook(i.name),
  }),
  action({
    id: 'tub.hook.delete', method: 'DELETE', path: '/v1/tubs/:name/hook', group: 'apps',
    title: 'Stop the deploy hook of {name}', done: 'Stopped the deploy hook of {name}', doc: 'The hook\'s token stops working.',
    input: { name },
    run: (i, _c, d) => d.store.deleteHook(i.name),
  }),
  action({
    id: 'tub.delete', method: 'DELETE', path: '/v1/tubs/:name', group: 'apps', destructive: true,
    title: 'Delete {name}', done: 'Deleted {name}',
    doc: 'Deletes the tub with all its data and snapshots. confirm must repeat the name.',
    input: { name, confirm: s.opt(s.str('the tub\'s name again, to confirm')) },
    run: async (i, _c, d) => {
      if (i.confirm !== i.name) return json({ error: 'confirm_required', message: `add ?confirm=${i.name} to delete this tub and all its data` }, 400);
      await d.store.remove(i.name);
      return { removed: i.name };
    },
  }),
  action({
    id: 'tub.start', method: 'POST', path: '/v1/tubs/:name/start', group: 'apps',
    title: 'Start {name}', done: 'Started {name}', doc: 'Starts every service of the tub.',
    input: { name },
    run: async (i, _c, d) => (await d.store.start(i.name), { started: i.name }),
  }),
  action({
    id: 'tub.stop', method: 'POST', path: '/v1/tubs/:name/stop', group: 'apps',
    title: 'Stop {name}', done: 'Stopped {name}', doc: 'Stops every service of the tub; its data stays.',
    input: { name },
    run: async (i, _c, d) => (await d.store.stop(i.name), { stopped: i.name }),
  }),
  action({
    id: 'tub.power.pause', method: 'POST', path: '/v1/tubs/:name/power/pause', group: 'apps',
    title: 'Freeze {name}', done: 'Paused {name}', doc: 'Freezes every process of the tub with its memory (docker pause).',
    input: { name },
    run: (i, _c, d) => d.store.power(i.name, 'paused'),
  }),
  action({
    id: 'tub.power.resume', method: 'POST', path: '/v1/tubs/:name/power/resume', group: 'apps',
    title: 'Unfreeze {name}', done: 'Resumed {name}', doc: 'Carries on after a freeze.',
    input: { name },
    run: (i, _c, d) => d.store.power(i.name, 'running'),
  }),
  action({
    id: 'tub.wait', method: 'GET', path: '/v1/tubs/:name/wait', group: 'read',
    title: 'Wait for {name}',
    doc: 'Waits until the tub is up or has failed: {state: healthy|failed|timeout, reason?, service?, logs?, services}.',
    input: { name, timeout: s.opt(s.int('seconds to wait, default 300', { min: 1, max: 3600 })) },
    run: async (i, _c, d) => {
      const waiting = d.store.waitHealthy(i.name, { timeoutMs: (i.timeout ?? 300) * 1000 });
      // A missing tub answers at once with its error.
      const early = await Promise.race([waiting.then(() => 'done' as const, () => 'done' as const), new Promise<'later'>((r) => setTimeout(() => r('later'), 300))]);
      if (early === 'done') return await waiting;
      return { reply: 'slow', result: waiting, failed: (err: Error) => ({ state: 'failed', reason: err.message, services: [], ms: 0 }) };
    },
  }),
  action({
    id: 'tub.logs', method: 'GET', path: '/v1/tubs/:name/logs', group: 'apps',
    title: 'Read {name}\'s logs',
    doc: 'The last lines of the tub\'s logs (text). follow streams new lines until the caller hangs up (HTTP only).',
    input: { name, service: s.opt(s.str('one service; default all')), tail: s.opt(s.int('lines, at most 5000', { min: 1 })), follow: s.opt(s.bool('keep streaming new lines')) },
    run: async (i, _c, d) => {
      if (i.follow) {
        const f = await d.store.followLogs(i.name, i.service || undefined, Math.min(i.tail ?? 50, 5000));
        return { reply: 'stream', stream: f.stream, stop: f.stop };
      }
      return text(await d.store.logs(i.name, i.service || undefined, Math.min(i.tail ?? 200, 5000)));
    },
  }),
  action({
    id: 'tub.boot', method: 'GET', path: '/v1/tubs/:name/boot', group: 'apps',
    title: 'Read {name}\'s boot log',
    doc: 'Every service\'s lines since the tub last started: {since?, services, lines: [{at, service, text}], truncated}.',
    input: { name, tail: s.opt(s.int('lines', { min: 1 })) },
    run: (i, _c, d) => d.store.bootLog(i.name, i.tail ?? 2000),
  }),
  action({
    id: 'tub.export', method: 'POST', path: '/v1/tubs/:name/export', group: 'apps',
    sensitive: (i) => i.kind !== 'template',
    title: 'Export {name}', done: 'Exported {name}',
    doc: 'The tub as a zip: full (code, data and secrets) or template (the code only). download: true answers {url} for a one-time link instead of the zip.',
    input: {
      name,
      kind: s.opt(s.str('full or template', { enum: ['full', 'template'] as const })),
      offline: s.opt(s.bool('include the images, to deploy without internet')),
      passphrase: s.opt(s.str('encrypt the zip with this')),
      download: s.opt(s.bool('answer with a one-time download link')),
    },
    run: async (i, _c, d) => {
      const template = i.kind === 'template';
      const file = await d.store.export(i.name, { offline: i.offline === true, passphrase: i.passphrase || undefined, template });
      const filename = template ? `${i.name}-template.tub.zip` : `${i.name}.tub.zip`;
      if (i.download === true) return { url: `/v1/downloads/${d.downloads.add(file, filename)}`, filename };
      return { reply: 'file', file, filename, type: 'application/zip', remove: true };
    },
  }),
  action({
    id: 'tub.deployment', method: 'GET', path: '/v1/tubs/:name/deployment', group: 'read',
    title: 'Show where {name} runs', doc: 'The contents of the tub\'s deployment.yaml.',
    input: { name },
    run: (i, _c, d) => d.store.deployment(i.name),
  }),
  action({
    id: 'tub.stats', method: 'GET', path: '/v1/tubs/:name/stats', group: 'read',
    title: 'Show {name}\'s usage', doc: 'The machine and the tub: CPU, memory, disk.',
    input: { name },
    run: (i, _c, d) => d.store.stats(i.name),
  }),
  action({
    id: 'tub.metrics', method: 'GET', path: '/v1/tubs/:name/metrics', group: 'read',
    title: 'Show {name}\'s usage over time',
    doc: 'CPU (100 is one core), memory, memory pressure (how close to its limit, when it has one) and network per second, oldest first; kept 7 days. range: 5m, 10m, 30m, 1h, 2h (every 30 s), 12h, 24h or 7d (averaged).',
    input: { name, range: s.opt(s.str('5m, 10m, 30m, 1h, 2h, 12h, 24h or 7d; default 1h', { enum: RANGE_NAMES })) },
    run: (i, _c, d) => d.store.usage(i.name, i.range),
  }),
  action({
    id: 'tub.redirect.set', method: 'PUT', path: '/v1/tubs/:name/redirect', group: 'apps',
    title: 'Change the redirect for {name}', done: 'Changed the redirect for {name}',
    doc: 'One 308 redirect per tub. First add @ and www as addresses of the same service with an explicit connected Cloudflare domain. The target keeps the original path and query.',
    input: { name, domain: s.str('connected domain'), target: s.str('destination or off', { enum: ['apex', 'www', 'off'] as const }) },
    run: (i, _c, d) => d.store.setRedirect(i.name, i.domain, i.target),
  }),
  action({
    id: 'tub.domain.set', method: 'PUT', path: '/v1/tubs/:name/domain', group: 'apps',
    title: 'Make {name} public', done: 'Made {name} public',
    doc: 'Gives the tub its public address https://<label>.<domain> (domain: one of the connected ones; default the main one).',
    input: { name, label: s.opt(s.str('the first part of the address; default the tub\'s name')), domain: s.opt(s.str('a connected domain')) },
    run: (i, _c, d) => d.store.setDomain(i.name, i.label || undefined, i.domain || undefined),
  }),
  action({
    id: 'tub.domain.clear', method: 'DELETE', path: '/v1/tubs/:name/domain', group: 'apps',
    title: 'Make {name} private', done: 'Made {name} private', doc: 'Takes every public address of the tub down.',
    input: { name },
    run: (i, _c, d) => d.store.clearDomain(i.name),
  }),
  action({
    id: 'tub.address.add', method: 'POST', path: '/v1/tubs/:name/addresses', group: 'apps',
    title: 'Add an address to {name}', done: 'Gave {name} another address',
    doc: 'One more address for a public service. With an explicit Cloudflare zone, @ selects its apex and www selects its www host.',
    input: { name, label: s.str('the first part of the address'), service: s.opt(s.str('which public service; default the first')), domain: s.opt(s.str('a connected domain')) },
    run: (i, _c, d) => {
      const label = i.label.trim().toLowerCase();
      if (!label) throw new TubError(400, 'label is required: the address is https://<label>.<domain>');
      return d.store.addAddress(i.name, label, i.service || undefined, i.domain || undefined);
    },
  }),
  action({
    id: 'tub.address.remove', method: 'DELETE', path: '/v1/tubs/:name/addresses/:label', group: 'apps',
    title: 'Take {label} off {name}', done: 'Took {label} off {name}', doc: 'Takes that one address down.',
    input: { name, label: s.str('the address\'s label') },
    run: (i, _c, d) => d.store.removeAddress(i.name, i.label),
  }),
  action({
    id: 'tub.address.move', method: 'POST', path: '/v1/tubs/:name/addresses/:label/move', group: 'apps',
    title: 'Make {label} open {to}', done: 'Made {label} open {to} instead of {name}',
    doc: 'The address opens another tub (or another public service of the same one) from then on. It keeps its DNS record and its pause, and visitors never find it gone. Nothing changes if any step fails.',
    input: { name, label: s.str('the address\'s label'), to: s.str('the tub it opens from now on'), service: s.opt(s.str('which of its public services; default the first')) },
    run: (i, _c, d) => d.store.moveAddress(i.name, i.label, i.to, i.service || undefined),
  }),
  action({
    id: 'tub.address.pause', method: 'POST', path: '/v1/tubs/:name/addresses/:label/pause', group: 'apps',
    title: 'Pause {label}', done: 'Paused {label} on {name}', doc: 'Takes the address offline but keeps it.',
    input: { name, label: s.str('the address\'s label') },
    run: (i, _c, d) => d.store.pauseAddress(i.name, i.label, true),
  }),
  action({
    id: 'tub.address.resume', method: 'POST', path: '/v1/tubs/:name/addresses/:label/resume', group: 'apps',
    title: 'Resume {label}', done: 'Resumed {label} on {name}', doc: 'Puts a paused address back.',
    input: { name, label: s.str('the address\'s label') },
    run: (i, _c, d) => d.store.pauseAddress(i.name, i.label, false),
  }),
  action({
    id: 'tub.web.pause', method: 'POST', path: '/v1/tubs/:name/pause', group: 'apps',
    title: 'Pause {name} on the web', done: 'Paused {name} on the web', doc: 'Every address of the tub offline at once; it keeps running.',
    input: { name },
    run: (i, _c, d) => d.store.pauseTub(i.name, true),
  }),
  action({
    id: 'tub.web.resume', method: 'POST', path: '/v1/tubs/:name/resume', group: 'apps',
    title: 'Resume {name} on the web', done: 'Resumed {name} on the web', doc: 'Brings every paused address back.',
    input: { name },
    run: (i, _c, d) => d.store.pauseTub(i.name, false),
  }),
  action({
    id: 'tub.gate.set', method: 'PUT', path: '/v1/tubs/:name/gate', group: 'apps',
    sensitive: (i) => !i.password,
    title: 'Put a password on {name}', done: 'Put a password on {name}',
    doc: 'A password in front of every public address of the tub (HTTP basic auth in tubd\'s Caddy); the LAN port stays open. Without password one is made and returned this once; only its hash is kept. Again to change it.',
    input: { name, user: s.opt(s.str('who signs in; default guest')), password: s.opt(s.str('8 to 72 characters; default one is made')) },
    run: (i, _c, d) => d.store.setGate(i.name, { ...(i.user ? { user: i.user } : {}), ...(i.password ? { password: i.password } : {}) }),
  }),
  action({
    id: 'tub.gate.clear', method: 'DELETE', path: '/v1/tubs/:name/gate', group: 'apps',
    title: 'Take the password off {name}', done: 'Took the password off {name}', doc: 'Anyone can open the tub\'s public addresses again.',
    input: { name },
    run: (i, _c, d) => d.store.clearGate(i.name),
  }),
  action({
    id: 'tub.maintenance.on', method: 'POST', path: '/v1/tubs/:name/maintenance', group: 'apps',
    title: 'Put {name} into maintenance', done: 'Put {name} into maintenance',
    doc: 'Every public address shows a "down for maintenance" page (HTTP 503) with the message, instead of the tub; it keeps running and the LAN port still reaches it. Again to change the message.',
    input: { name, message: s.opt(s.str('what visitors read, up to 500 characters')) },
    run: (i, _c, d) => d.store.setMaintenance(i.name, true, i.message),
  }),
  action({
    id: 'tub.maintenance.off', method: 'DELETE', path: '/v1/tubs/:name/maintenance', group: 'apps',
    title: 'Bring {name} out of maintenance', done: 'Brought {name} out of maintenance', doc: 'The public addresses reach the tub again.',
    input: { name },
    run: (i, _c, d) => d.store.setMaintenance(i.name, false),
  }),
  action({
    id: 'tub.external.add', method: 'POST', path: '/v1/tubs/:name/external', group: 'apps',
    title: 'Record an external route for {name}', done: 'Recorded an external address for {name}',
    doc: 'Records a way in set up outside tubd (a reverse proxy, a port forward), so it shows with the tub.',
    input: { name, url: s.str('where people reach it, such as https://notes.example.com'), via: s.opt(s.str('what serves it: npm, caddy, traefik, a router…')), service: s.opt(s.str('the service it reaches')) },
    run: (i, _c, d) => {
      if (!i.url.trim()) throw new TubError(400, 'url is required: where people reach the service, such as https://notes.example.com');
      return d.store.setExternal(i.name, { url: i.url.trim(), via: i.via || undefined, service: i.service || undefined });
    },
  }),
  action({
    id: 'tub.external.remove', method: 'DELETE', path: '/v1/tubs/:name/external', group: 'apps',
    title: 'Forget an external route of {name}', done: 'Forgot an external address of {name}', doc: 'Forgets a recorded external address (its URL or hostname).',
    input: { name, url: s.str('the external address to forget') },
    run: (i, _c, d) => d.store.clearExternal(i.name, i.url),
  }),
  action({
    id: 'tub.files', method: 'GET', path: '/v1/tubs/:name/files', group: 'apps',
    title: 'List {name}\'s files', doc: 'One folder of the tub: {path, entries: [{name, kind, size?, mtime?, editable?}]}.',
    input: { name, path: s.opt(s.str('the folder, relative to the tub; default the top')) },
    run: (i, _c, d) => d.store.files(i.name, i.path ?? ''),
  }),
  action({
    id: 'tub.file.read', method: 'GET', path: '/v1/tubs/:name/file', group: 'apps',
    sensitive: (i) => SECRET_FILE.test(i.path),
    title: 'Read a file in {name}', doc: 'One file: {path, size, mtime, text?, editable, reason?, lasts}.',
    input: { name, path: s.str('the file, relative to the tub') },
    run: (i, _c, d) => d.store.file(i.name, i.path),
  }),
  action({
    id: 'tub.env', method: 'GET', path: '/v1/tubs/:name/env', group: 'apps',
    sensitive: (i) => i.reveal === true,
    title: 'Show {name}\'s environment',
    doc: 'The tub\'s .env key by key: {vars: [{key, set, length, value?, needed?, about?, managed?}], missing}. Values only with reveal. needed: tub.yaml needs it; missing: the needed keys with no value; managed: tubd writes it (sign-in, shebang services). The owner also gets the values of plain settings, such as a port (plain: true).',
    input: { name, reveal: s.opt(s.bool('include the values', { in: 'query' })) },
    // The owner reads plain settings at once. Only they do: an agent asks for values, and that is on record.
    run: (i, c, d) => d.store.env(i.name, { reveal: i.reveal === true, plain: c.by === 'owner' }),
  }),
  action({
    id: 'tub.env.set', method: 'PUT', path: '/v1/tubs/:name/env', group: 'apps',
    title: 'Change {name}\'s environment', done: 'Changed {name}\'s environment',
    doc: 'Sets .env keys ({"KEY": "value"}; null removes one), leaving the rest of the file as it is. apply recreates the services whose settings changed so they read the new values now (a stopped tub reads them when it starts); otherwise the next start or deploy does. Answers the new view without values, applied and changed.',
    input: { name, values: s.obj('{"KEY": "value" or null}'), apply: s.opt(s.bool('recreate the running services now')) },
    run: (i, c, d) => {
      const change: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(i.values)) {
        if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') throw new TubError(400, `${k} must be a string, or null to remove it`);
        change[k] = v === null ? null : String(v);
      }
      if (!Object.keys(change).length) throw new TubError(400, 'values names no keys');
      return d.store.setEnvKeys(i.name, change, { ...(i.apply ? { apply: true } : {}), by: c.by });
    },
  }),
  action({
    id: 'tub.setup', method: 'GET', path: '/v1/tubs/:name/setup', group: 'read',
    title: 'Show what {name} needs set up',
    doc: 'What the app still asks its owner (tub.yaml setup and needs): {hold, update, steps: [{type, title, keys?, required?}], link?}. hold: it is not running yet and starts after the last answer. update: a new version was refused until then, and the one before still runs. Set the keys you know with tub.env.set; the owner answers the rest in a popup in the dashboard. Give them the link if it doesn\'t open by itself.',
    input: { name },
    run: async (i, c, d) => setupLink(await d.store.setup(i.name), c, d, i.name),
  }),
  action({
    id: 'tub.setup.answer', method: 'PUT', path: '/v1/tubs/:name/setup', group: 'owner',
    title: 'Set up {name}', done: 'Set up {name}',
    doc: 'For the dashboard: the owner\'s answer to one step. state: done, skipped, or later (put the rest aside). answer: a choice\'s value (a list with many), the text or secret, or {"KEY": "value"} for a values step. saved: keys to take from Shared keys instead. -> {state: open or done, starts?, updates?}. Only the signed-in owner can; an agent uses tub.env.set.',
    input: {
      name,
      state: s.str('done, skipped or later', { enum: ['done', 'skipped', 'later'] as const }),
      step: s.opt(s.str('the step\'s id', { max: 100 })),
      answer: s.opt(s.any('the answer')),
      saved: s.opt(s.strs('keys to take from Shared keys')),
    },
    run: async (i, c, d) => {
      if (c.caller.kind !== 'owner') throw new TubError(403, 'only the owner can answer setup questions, in the dashboard. Use tub.env.set for keys you know');
      if (i.state === 'later') return (await d.store.setupLater(i.name), { state: 'later' });
      if (!i.step) throw new TubError(400, 'step is required');
      return d.store.answerSetup(i.name, { step: i.step, state: i.state, answer: i.answer, ...(i.saved ? { saved: i.saved } : {}) });
    },
  }),
  action({
    id: 'tub.tasks', method: 'GET', path: '/v1/tubs/:name/tasks', group: 'read',
    title: 'Show {name}\'s scheduled tasks',
    doc: 'The tasks in the tub\'s tub.yaml (tasks: [{name, service, command, schedule, timeout?}], cron in the instance\'s time zone), each with on, next, last and running, and zone, the time zone the schedules are in, and every run kept, newest first and at most 20 per task: {task, at, by, ok, exitCode?, timedOut?, ms, output (the last 4 KB), error?}. Add or change tasks by editing tub.yaml.',
    input: { name },
    run: (i, _c, d) => d.store.tasks(i.name),
  }),
  action({
    id: 'tub.task.run', method: 'POST', path: '/v1/tubs/:name/tasks/:task/run', group: 'apps',
    title: 'Run {name}\'s task {task}', done: 'Ran {name}\'s task {task}',
    doc: 'Runs one of the tub\'s tasks now, even one switched off, and waits for it: the run, as in tub.tasks.',
    input: { name, task: s.str('the task\'s name in tub.yaml') },
    run: (i, c, d) => d.store.runTask(i.name, i.task, c.by),
  }),
  action({
    id: 'tub.task.set', method: 'PUT', path: '/v1/tubs/:name/tasks/:task', group: 'apps',
    title: '{on?Switch on:Switch off} {name}\'s task {task}', done: '{on?Switched on:Switched off} {name}\'s task {task}',
    doc: 'Switches a task\'s schedule off (it then runs only when asked) or back on. Lasts across deploys.',
    input: { name, task: s.str('the task\'s name in tub.yaml'), on: s.bool('run it on its schedule') },
    run: (i, _c, d) => d.store.setTask(i.name, i.task, i.on),
  }),
  action({
    id: 'tub.file.save', method: 'PUT', path: '/v1/tubs/:name/file', group: 'apps', maxBody: FILE_MAX_BYTES * 2 + 4096,
    title: 'Save a file in {name}', done: 'Edited a file in {name}',
    doc: 'Saves a config file that exists (YAML, JSON, .env, …). mtime from the read refuses the save if it changed meanwhile.',
    input: { name, path: s.str('the file, relative to the tub', { in: 'query' }), text: s.str('the file\'s new contents'), mtime: s.opt(s.str('the mtime the read gave')) },
    run: (i, c, d) => d.store.saveFile(i.name, i.path, i.text, i.mtime || undefined, c.by),
  }),
  action({
    id: 'tub.icon.get', method: 'GET', path: '/v1/tubs/:name/icon', group: 'read',
    title: 'Show {name}\'s icon', doc: 'The tub\'s own icon image, when it has one.',
    input: { name },
    run: async (i, _c, d) => {
      const { file, type } = await d.store.iconFile(i.name);
      return { reply: 'bytes', body: await readFile(file), type, cache: 'private, max-age=31536000, immutable', headers: ICON_HEADERS };
    },
  }),
  action({
    id: 'tub.icon.set', method: 'PUT', path: '/v1/tubs/:name/icon', group: 'apps', body: 'raw',
    title: 'Change {name}\'s icon', done: 'Changed {name}\'s icon',
    doc: 'JSON {icon?, color?}: a library icon name and a hex colour (null clears), or an image as the body.',
    input: { name, icon: s.opt({ ...s.str('a library icon name'), nullable: true as const }), color: s.opt({ ...s.str('a hex colour'), nullable: true as const }) },
    run: async (i, c, d) => {
      const type = (c.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (type.startsWith('image/')) {
        const data = await readAll(c.raw(), ICON_MAX_BYTES, `an icon image can be at most ${ICON_MAX_BYTES / 1024} KB; this`);
        return d.store.setLook(i.name, { image: { data, type } }, c.by);
      }
      const pick = (v: string | null | undefined): string | null | undefined => (v === null || v === '' ? null : typeof v === 'string' ? v.trim() : undefined);
      return d.store.setLook(i.name, { icon: pick(i.icon), color: pick(i.color) }, c.by);
    },
  }),
  action({
    id: 'tub.icon.reset', method: 'DELETE', path: '/v1/tubs/:name/icon', group: 'apps',
    title: 'Reset {name}\'s icon', done: 'Changed {name}\'s icon', doc: 'Back to the default icon and colour.',
    input: { name },
    run: (i, c, d) => d.store.setLook(i.name, { icon: null, color: null }, c.by),
  }),
  action({
    id: 'tub.history', method: 'GET', path: '/v1/tubs/:name/history', group: 'read',
    title: 'Show {name}\'s history', doc: 'The tub\'s code versions, newest first: {versions: [{sha, at, message, by, files}], version}.',
    input: { name, limit: s.opt(s.int('at most this many, up to 500', { min: 1 })) },
    run: (i, _c, d) => d.store.versions(i.name, Math.min(i.limit ?? 50, 500)),
  }),
  action({
    id: 'tub.revert', method: 'POST', path: '/v1/tubs/:name/revert', group: 'apps',
    title: 'Revert {name}', done: 'Reverted {name} to an earlier version',
    doc: 'Puts that version of the code back; the data stays (a snapshot is taken first).',
    input: { name, version: s.str('a commit id from tub.history') },
    run: async (i, c, d) => {
      if (!i.version) throw new TubError(400, 'version is required: a commit id from GET /v1/tubs/<name>/history');
      return d.store.chosenSettle(i.name, await d.store.revert(i.name, i.version, c.by), c.by);
    },
  }),
  action({
    id: 'tub.publish', method: 'POST', path: '/v1/tubs/:name/publish', group: 'apps',
    title: 'Publish a build of {name}', done: 'Published a build of {name}',
    doc: 'Puts a branch\'s newest build live in the tub, with the tub\'s own .env, data and addresses (a snapshot is taken first), or a build of the followed branch that a revert left behind. deploy is one that tub.deploy.graph gives can: "publish". GitHub is not changed: the next push to the followed branch deploys as usual.',
    input: { name, deploy: s.str('the build\'s deploy id, from tub.deploy.graph'), live: s.opt(s.str('the version you saw live (live.version): refused when another is live by now')) },
    run: (i, c, d) => d.store.publishBuild(i.name, i.deploy, { ...(i.live ? { live: i.live } : {}), by: c.by }),
  }),
  action({
    id: 'tub.source.set', method: 'PUT', path: '/v1/tubs/:name/source', group: 'builds',
    title: 'Connect {name} to GitHub', done: 'Connected {name} to GitHub',
    doc: 'Follows a GitHub repository: a new commit on the branch deploys. A new tub is deployed from it. A folder with no compose file is built with a build pack; give pack and the rest to choose, pack auto alone to go back to guessing, nothing to keep what was set.',
    input: { name, repo: s.str('owner/name on GitHub'), branch: s.opt(s.str('default the repository\'s default branch')), dir: s.opt(s.str('the folder holding the tub, default the top')), publish: s.opt(s.bool('push the tub\'s current code to the repository first')), autoDeploy: s.opt(s.bool('deploy each new commit (default); off, commits wait until source.check with force')), ...buildFields() },
    run: async (i, c, d) => {
      if (!i.repo.trim()) throw new TubError(400, 'repo is required: owner/name on GitHub');
      const b = buildOf(i);
      const build = b && b.pack === 'auto' && Object.keys(b).length === 1 ? null : b;
      const r = await d.store.setSource(i.name, { repo: i.repo.trim(), branch: i.branch || undefined, dir: i.dir ?? '', publish: i.publish === true, ...(build !== undefined ? { build } : {}), ...(i.autoDeploy !== undefined ? { autoDeploy: i.autoDeploy } : {}) }, c.by);
      return r.deploy ? { ...r, deploy: setupLink(r.deploy, c, d) } : r;
    },
  }),
  action({
    id: 'tub.source.settings', method: 'PUT', path: '/v1/tubs/:name/source/settings', group: 'builds',
    title: 'Change how {name} follows GitHub', done: 'Changed how {name} follows GitHub',
    doc: 'Without deploying: autoDeploy on or off, and the build pack settings used from the next deploy (pack auto alone forgets them). A commit with [skip cd] in its message, or one that leaves the tub\'s folder as it was, is never deployed by itself; source.check with force deploys it.',
    input: { name, autoDeploy: s.opt(s.bool('deploy each new commit')), onFailure: s.opt(s.str('keep (default) or revert: a commit whose tub then fails goes back to the version before', { enum: ['keep', 'revert'] as const })), ...buildFields() },
    run: (i, _c, d) => {
      const b = buildOf(i);
      const build = b && b.pack === 'auto' && Object.keys(b).length === 1 ? null : b;
      return d.store.setSourceSettings(i.name, { ...(i.autoDeploy !== undefined ? { autoDeploy: i.autoDeploy } : {}), ...(build !== undefined ? { build } : {}), ...(i.onFailure ? { onFailure: i.onFailure } : {}) });
    },
  }),
  action({
    id: 'tub.source.clear', method: 'DELETE', path: '/v1/tubs/:name/source', group: 'builds',
    title: 'Stop {name} following GitHub', done: 'Stopped {name} following GitHub', doc: 'Stops following the repository; the tub keeps its code.',
    input: { name },
    run: (i, _c, d) => d.store.clearSource(i.name),
  }),
  action({
    id: 'tub.source.check', method: 'POST', path: '/v1/tubs/:name/source/check', group: 'builds',
    title: 'Check GitHub for {name}', done: 'Checked GitHub for {name}', doc: 'Asks GitHub now, and deploys a new commit. force deploys even an unchanged or failed one.',
    input: { name, force: s.opt(s.bool('deploy even if nothing changed')) },
    run: (i, c, d) => d.store.checkSource(i.name, { force: i.force === true, by: c.by }),
  }),
  action({
    id: 'tub.deploy.graph', method: 'GET', path: '/v1/tubs/:name/deploy-graph', group: 'read',
    title: 'Show {name}\'s deploy graph',
    doc: 'The tub\'s deploys and its previews\' as one tree: {followed?, repo?, live?: {id, version}, branches: [{key, name?, main?, state: main|open|merged|closed|stopped, lane, color, pr?, url?, tub?, openUrl?, split?, merge?}], deploys: [{id, tub (whose log), branch (key), at, ms?, state: ok|failed|running, title, did?, error?, version?, sha?, live?, can?: revert|publish, from?}], keepsData, previews?}. Newest first. can says what may be done with it: tub.revert with its version, or tub.publish with its id.',
    input: { name },
    run: (i, _c, d) => d.store.deployGraph(i.name),
  }),
  action({
    id: 'tub.branches', method: 'GET', path: '/v1/tubs/:name/branches', group: 'read',
    title: 'List {name}\'s undeployed branches', doc: 'Branches of the followed repository with commits the followed branch lacks and no preview, the last changed first: {branches: [{name, sha, at, subject, color}]}. GitHub is asked at most once a minute.',
    input: { name },
    run: (i, _c, d) => d.store.branches(i.name),
  }),
  action({
    id: 'tub.branch.preview', method: 'POST', path: '/v1/tubs/:name/branches/preview', group: 'builds',
    title: 'Preview {branch} of {name}', done: 'Deployed a preview of {branch} for {name}',
    doc: 'A preview tub of a branch without a pull request, with empty data and .env.preview laid over .env. It follows the branch\'s commits until it is stopped, or the branch is merged or deleted; a pull request\'s preview takes over from it. Waits for the deploy.',
    input: { name, branch: s.str('a branch of the repository the tub follows') },
    run: (i, c, d) => d.store.previewBranch(i.name, i.branch, c.by),
  }),
  action({
    id: 'tub.branch.preview.stop', method: 'POST', path: '/v1/tubs/:name/branches/preview/stop', group: 'builds', destructive: true,
    title: 'Stop the preview of {branch} for {name}', done: 'Stopped the preview of {branch} for {name}',
    doc: 'Removes that branch\'s preview tub and its data. The branch itself stays.',
    input: { name, branch: s.str('the branch') },
    run: (i, _c, d) => d.store.stopBranchPreview(i.name, i.branch),
  }),
  action({
    id: 'tub.previews', method: 'GET', path: '/v1/tubs/:name/previews', group: 'read',
    title: 'Show {name}\'s previews', doc: 'Previews of pull requests and branches: {settings, previews: [{name, pr?, sha, title, url (the pull request), author, branch, manual?, port, localUrl, publicUrl?, seeded}], failed: {<pr or branch:name>: {sha, error}}}.',
    input: { name },
    run: (i, _c, d) => d.store.previews(i.name),
  }),
  action({
    id: 'tub.previews.set', method: 'PUT', path: '/v1/tubs/:name/previews', group: 'builds',
    title: '{on?Turn on previews for {name}:Turn off previews for {name}}', done: '{on?Turned on previews for {name}:Turned off previews for {name}}',
    doc: 'A preview tub <name>-pr<N> for each open pull request into the branch the tub follows, with empty data and .env.preview laid over .env; removed when the pull request closes. Fields left out keep their value. seedService and seedCommand run once in each new preview to fill it with data; seedCommand null removes it. Applied in the background; tub.previews.sync waits.',
    input: {
      name,
      on: s.bool('previews on or off'),
      forks: s.opt(s.bool('also pull requests from forks (a stranger\'s code runs here); default off')),
      drafts: s.opt(s.bool('also draft pull requests; default on')),
      max: s.opt(s.int('at most this many at once, newest first; default 5', { min: 1, max: 20 })),
      address: s.opt(s.bool('a public address <label>-pr<N> when the tub has one; default on')),
      seedService: s.opt(s.str('the service the seed command runs in')),
      seedCommand: s.opt({ ...s.str('a shell command run once in a new preview, to fill it with data'), nullable: true as const }),
      seedTimeout: s.opt(s.int('seconds the seed command may take; default 300', { min: 1, max: 3600 })),
    },
    run: async (i, _c, d) => {
      const { name: n, seedService, seedCommand, seedTimeout, ...rest } = i;
      const seed = seedCommand === null ? null : seedCommand ? { service: seedService ?? '', command: seedCommand, ...(seedTimeout ? { timeout: seedTimeout } : {}) } : undefined;
      if (seed && !seed.service) throw new TubError(400, 'seedService is required with seedCommand');
      const settings = await d.store.setPreviews(n, { ...rest, ...(seed !== undefined ? { seed } : {}) });
      void d.store.syncPreviews(n).catch((e: Error) => console.error(`${n} previews: ${e.message}`));
      return { settings };
    },
  }),
  action({
    id: 'tub.previews.sync', method: 'POST', path: '/v1/tubs/:name/previews/sync', group: 'builds',
    title: 'Update {name}\'s previews', done: 'Updated {name}\'s previews',
    doc: 'Asks GitHub for open pull requests now and waits while previews are deployed or removed. force deploys each again, even an unchanged or failed one.',
    input: { name, force: s.opt(s.bool('deploy every preview again')) },
    run: (i, c, d) => d.store.syncPreviews(i.name, { force: i.force === true, by: c.by }),
  }),
  action({
    id: 'tub.preview.deploy', method: 'POST', path: '/v1/tubs/:name/previews/:pr', group: 'builds',
    title: 'Preview #{pr} of {name}', done: 'Deployed a preview of #{pr} for {name}',
    doc: 'Deploys one pull request\'s preview now, whatever the settings say: a fork\'s pull request you have read, with previews off. It stays, updated with each new commit, until the pull request closes.',
    input: { name, pr: s.int('the pull request number', { min: 1 }) },
    run: (i, c, d) => d.store.previewPull(i.name, i.pr, c.by),
  }),
  action({
    id: 'tub.scan.get', method: 'GET', path: '/v1/tubs/:name/scan', group: 'read',
    title: 'Show the latest image scan for {name}', doc: 'Last successful report, last attempt and error, running and nightly flags.',
    input: { name }, run: (i, _c, d) => d.store.scanInfo(i.name),
  }),
  action({
    id: 'tub.scan.run', method: 'POST', path: '/v1/tubs/:name/scan', group: 'apps',
    title: 'Scan images for {name}', done: 'Scanned images for {name}', doc: 'Trivy checks installed packages in each distinct container image. All severity totals and the first 500 findings per image, most severe first.',
    input: { name }, run: (i, _c, d) => d.store.scanImages(i.name),
  }),
  action({
    id: 'tub.scan.schedule', method: 'PUT', path: '/v1/tubs/:name/scan', group: 'apps',
    title: 'Set nightly image scans for {name}', done: 'Set nightly scans for {name}', doc: 'Once daily from 02:00 UTC, with catch-up later that day.',
    input: { name, nightly: s.bool('scan every night') }, run: (i, _c, d) => d.store.setScan(i.name, i.nightly),
  }),
  action({
    id: 'tub.database.export', method: 'GET', path: '/v1/tubs/:name/database/:service/:engine', group: 'terminal', sensitive: true,
    title: 'Export {name} database', doc: 'Native dump of the configured database, or all databases for Mongo. Requires database tools in the running service.',
    input: { name, service: s.str('compose service'), engine: s.str('database engine', { enum: engines }) },
    run: async (i, _c, d) => {
      const file = path.join(tmpdir(), randomUUID());
      await d.store.database(i.name, i.service, i.engine, file, false);
      return { reply: 'file', file, filename: i.name + '.dump', type: 'application/octet-stream', remove: true };
    },
  }),
  action({
    id: 'tub.database.restore', method: 'POST', path: '/v1/tubs/:name/database/:service/:engine', group: 'terminal', sensitive: true, destructive: true, body: 'raw',
    title: 'Restore {name} database', done: 'Restored {name} database',
    doc: 'Send a trusted native dump as the body. Replaces matching objects. MySQL and Mongo may partially apply on failure. Back up first. confirm must repeat the tub name.',
    input: { name, service: s.str('compose service'), engine: s.str('database engine', { enum: engines }), confirm: s.str('repeat the tub name', { in: 'query' }) },
    run: async (i, c, d) => {
      if (i.confirm !== i.name) throw new TubError(400, 'confirm must repeat the tub name');
      const dir = await tempDir('tubd-restore-');
      try {
        const file = path.join(dir, 'dump');
        await saveRaw(c.raw(), file);
        await d.store.database(i.name, i.service, i.engine, file, true);
        return { restored: true };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  }),
  action({
    id: 'tub.snapshots', method: 'GET', path: '/v1/tubs/:name/snapshots', group: 'read',
    title: 'List {name}\'s snapshots', doc: '{snapshots: [{id, at, reason, bytes, code?}], limits, bytes, hasData}.',
    input: { name },
    run: (i, _c, d) => d.store.snapshotList(i.name),
  }),
  action({
    id: 'tub.snapshot.take', method: 'POST', path: '/v1/tubs/:name/snapshots', group: 'apps',
    title: 'Take a snapshot of {name}', done: 'Took a snapshot of {name}', doc: 'Takes a snapshot of data/, restore/ and .env now.',
    input: { name, note: s.opt(s.str('a note to keep with it')) },
    run: (i, c, d) => d.store.snapshot(i.name, { by: c.by, note: i.note || undefined }),
  }),
  action({
    id: 'tub.snapshot.restore', method: 'POST', path: '/v1/tubs/:name/snapshots/:id/restore', group: 'apps', destructive: true,
    title: 'Restore a snapshot of {name}', done: 'Restored a snapshot of {name}', doc: 'Puts that data back (a safety snapshot first). code: true puts back the code it ran too.',
    input: { name, id: s.str('the snapshot'), code: s.opt(s.bool('the code it ran too')) },
    run: (i, c, d) => d.store.restoreSnapshot(i.name, i.id, { code: i.code === true, by: c.by }),
  }),
  action({
    id: 'tub.offsite.pull', method: 'POST', path: '/v1/tubs/:name/offsite/:id/pull', group: 'apps',
    title: 'Fetch snapshot {id} of {name} from off-site', done: 'Fetched snapshot {id} of {name} from off-site',
    doc: 'Copies an off-site copy (offsite.list) back as one of the tub\'s snapshots; restore it with tub.snapshot.restore. Decrypts it with the passphrase set now.',
    input: { name, id: s.str('the copy\'s id') },
    run: (i, c, d) => d.store.offsitePull(i.name, i.id, c.by),
  }),
  action({
    id: 'tub.snapshot.download', method: 'GET', path: '/v1/tubs/:name/snapshots/:id/download', group: 'apps', sensitive: true,
    title: 'Download a snapshot of {name}', doc: 'The snapshot\'s zip (data and .env).',
    input: { name, id: s.str('the snapshot') },
    run: async (i, _c, d) => {
      const { file, filename } = await d.store.snapshotFile(i.name, i.id);
      return { reply: 'file', file, filename, type: 'application/zip' };
    },
  }),
  action({
    id: 'tub.snapshot.delete', method: 'DELETE', path: '/v1/tubs/:name/snapshots/:id', group: 'apps', destructive: true,
    title: 'Delete a snapshot of {name}', done: 'Deleted a snapshot of {name}', doc: 'Deletes that snapshot.',
    input: { name, id: s.str('the snapshot') },
    run: async (i, _c, d) => (await d.store.deleteSnapshot(i.name, i.id), { deleted: i.id }),
  }),
  action({
    id: 'tub.snapshot.limits', method: 'PUT', path: '/v1/tubs/:name/snapshots/limits', group: 'apps',
    title: 'Change how many snapshots {name} keeps', done: 'Changed how many snapshots {name} keeps',
    doc: 'The tub\'s own snapshot limits; null for the instance\'s.',
    input: { name, maxAgeDays: s.opt({ ...s.int('expire after days, 0 disables expiry', { min: 0 }), nullable: true as const }), maxCount: s.opt({ ...s.int('keep at most this many', { min: 1 }), nullable: true as const }), maxBytes: s.opt({ ...s.num('keep at most this many bytes', { min: 0 }), nullable: true as const }), everyHours: s.opt({ ...s.num('take one every so many hours; 0 never', { min: 0 }), nullable: true as const }) },
    run: (i, _c, d) => d.store.setSnapshotLimits(i.name, { maxAgeDays: i.maxAgeDays, maxCount: i.maxCount, maxBytes: i.maxBytes, everyHours: i.everyHours }),
  }),
  action({
    id: 'tub.mesh.get', method: 'GET', path: '/v1/tubs/:name/mesh', group: 'read',
    title: 'Show {name} on the mesh', doc: 'The tub on the owner\'s tubs mesh: {on, hostname?, address?, addresses?, online?, error?}.',
    input: { name },
    run: (i, _c, d) => d.store.meshInfo(i.name),
  }),
  action({
    id: 'tub.mesh.set', method: 'PUT', path: '/v1/tubs/:name/mesh', group: 'apps',
    title: '{on?Put {name} on:Take {name} off} the mesh', done: '{on?Put {name} on:Took {name} off} the mesh',
    doc: 'Puts the tub on the mesh (its own sidecar) or takes it off.',
    input: { name, on: s.bool('on or off the mesh') },
    run: (i, _c, d) => d.store.setMesh(i.name, i.on),
  }),
  action({
    id: 'tub.organize', method: 'PUT', path: '/v1/tubs/:name/organize', group: 'apps',
    title: 'Organize {name}', done: 'Organized {name}',
    doc: 'Where the tub sits on the tubs page: tags (core and hidden keep it out of the main list; starred puts it first on the dashboard) and group, the folder it is in (null takes it out).',
    input: { name, tags: s.opt(s.any('a list of tags')), group: s.opt({ ...s.any('a folder name, or null'), nullable: true as const }) },
    run: (i, _c, d) => d.store.organize(i.name, { tags: i.tags, group: i.group }),
  }),
  action({
    id: 'tub.limits.get', method: 'GET', path: '/v1/tubs/:name/limits', group: 'read',
    title: 'Show {name}\'s limits', doc: '{mode: off|fair|capped|container, priority?, cpus?, memory?, memoryHigh?, memoryLow?, pids?, supported, reason?, inSlice, machine, usage?}.',
    input: { name },
    run: (i, _c, d) => d.store.limitsInfo(i.name),
  }),
  action({
    id: 'tub.limits.set', method: 'PUT', path: '/v1/tubs/:name/limits', group: 'apps',
    title: 'Change {name}\'s limits', done: 'Changed {name}\'s limits',
    doc: 'Changes them while the tub runs: mode off|fair|capped|container; container applies caps per service via Compose without systemd, recreates running containers and excludes memoryHigh; fair takes priority low|normal|high; capped takes cpus, memory, memoryHigh, memoryLow, pids (sizes as bytes or "512M").',
    input: {
      name,
      mode: s.opt(s.str('off, fair, capped or container')),
      priority: s.opt(s.str('fair: low, normal or high')),
      cpus: sizeOrNull('capped: CPUs, such as 1.5'),
      memory: sizeOrNull('capped: the most memory'),
      memoryHigh: sizeOrNull('capped: memory before it is slowed'),
      memoryLow: sizeOrNull('capped: memory it keeps'),
      pids: sizeOrNull('capped: the most processes'),
    },
    run: (i, _c, d) => {
      const { name: n, ...rest } = i;
      return d.store.setLimits(n, rest as never);
    },
  }),
  action({
    id: 'tub.disk.get', method: 'GET', path: '/v1/tubs/:name/disk', group: 'read',
    title: 'Show {name}\'s disk', doc: '{kind: btrfs|sparse|folder, usedBytes, allocatedBytes?, sizeBytes?, maxBytes?, mounted?, machine}.',
    input: { name },
    run: (i, _c, d) => d.store.diskInfo(i.name),
  }),
  action({
    id: 'tub.disk.set', method: 'PUT', path: '/v1/tubs/:name/disk', group: 'apps',
    title: 'Change {name}\'s disk', done: 'Changed {name}\'s disk',
    doc: 'disk: true|false gives it a disk of its own or a plain folder (data copied, the tub stopped meanwhile); maxBytes sets a btrfs referenced-byte quota or raises a sparse disk\'s maximum ("200G" or bytes).',
    input: { name, disk: s.opt(s.bool('a disk of its own')), maxBytes: s.opt(s.any('the new maximum, "200G" or bytes')) },
    run: (i, _c, d) => d.store.setDisk(i.name, { disk: i.disk, maxBytes: i.maxBytes } as never),
  }),
  action({
    id: 'tub.analytics', method: 'GET', path: '/v1/tubs/:name/analytics', group: 'read',
    title: 'Show {name}\'s analytics',
    doc: 'The tub\'s figures: the tag\'s (source local: visitors, pageviews, pages, referrers, events) at the top level, and traffic (every request through tubd\'s Caddy: requests, visitors, bandwidth, status codes, response times p50/p95/p99, paths, bots and AI agents). basis says which one the visitor figures come from: tag where the tub\'s pages carry it, else traffic.',
    input: { name, range: s.opt(s.str('24h, 7d, 30d or 90d', { enum: ['24h', '7d', '30d', '90d'] as const })), tz: s.opt(s.str('minutes east of UTC')) },
    run: (i, _c, d) => {
      const q = new URLSearchParams();
      if (i.range) q.set('range', i.range);
      if (i.tz) q.set('tz', i.tz);
      return need(d.analytics, 'analytics are not set up on this instance').report(i.name, q);
    },
  }),
  action({
    id: 'tub.analytics.set', method: 'PUT', path: '/v1/tubs/:name/analytics', group: 'apps',
    title: '{off?Turn off:Turn on} {name}\'s analytics', done: '{off?Turned off:Turned on} {name}\'s analytics',
    doc: 'off: true stops counting the tub\'s visits; what was counted stays.',
    input: { name, off: s.bool('off or on') },
    run: (i, _c, d) => need(d.analytics, 'analytics are not set up on this instance').setTubOff(i.name, i.off),
  }),
  action({
    id: 'tub.widgets', method: 'GET', path: '/v1/tubs/:name/widgets', group: 'read',
    title: 'Show {name}\'s widgets', doc: 'The widgets and pages the tub offers (tub.yaml).',
    input: { name },
    run: async (i, _c, d) => (await need(d.widgets, 'widgets are not set up on this instance').route('GET', `/v1/tubs/${encodeURIComponent(i.name)}/widgets`, async () => ({})))?.body,
  }),
  action({
    id: 'tub.widget', method: 'GET', path: '/v1/tubs/:name/widgets/:id', group: 'read',
    title: 'Show a widget of {name}', doc: 'A widget\'s data, fetched by tubd from the tub.',
    input: { name, id: s.str('the widget') },
    run: async (i, _c, d) => (await need(d.widgets, 'widgets are not set up on this instance').route('GET', `/v1/tubs/${encodeURIComponent(i.name)}/widgets/${encodeURIComponent(i.id)}`, async () => ({})))?.body,
  }),
  action({
    id: 'tub.clerk.claim', method: 'POST', path: '/v1/tubs/:name/clerk-claim', group: 'settings',
    title: 'Check {name}\'s Clerk app', done: 'Checked {name}\'s Clerk claim', doc: 'Takes the tub\'s Clerk app into the owner\'s Clerk account: {claimed, claimUrl?}.',
    input: { name },
    run: (i, _c, d) => d.store.clerkClaim(i.name),
  }),
  action({
    id: 'tub.test-login', method: 'POST', path: '/v1/tubs/:name/test-login', group: 'apps', sensitive: true,
    title: 'Sign in to {name} as a test user', done: 'Made a test sign-in link for {name}',
    doc: 'A link that signs a browser in to the tub as a test user (shebang account sign-in only), to check sign-in and the signed-in pages yourself: {url, linkExpiresAt, user, start}. Open it within five minutes in a headless browser, or with curl -sSL -c jar -b jar. It starts at start (tub.yaml auth.login, default /) and follows the app\'s own sign-in. The test user signs in to this app alone, has no email and expires in a day; the same one is used again unless fresh.',
    input: {
      name,
      start: s.opt(s.str('the path that starts sign-in, default tub.yaml auth.login or /')),
      fresh: s.opt(s.bool('make a new test user instead of using the last one')),
    },
    run: (i, _c, d) => d.store.testLogin(i.name, { start: i.start || undefined, fresh: i.fresh === true }),
  }),
  action({
    id: 'tub.browse', method: 'POST', path: '/v1/tubs/:name/browse', group: 'apps',
    title: 'Check {name}\'s pages in a browser', done: 'Checked {name}\'s pages in a browser',
    doc: `Opens the tub's pages in a headless Chrome on this instance, at ${PHONE} px and ${DESKTOP} px wide, and says what is wrong on each -> {tub, base, signedIn, user?, pages: [{path, status, finalUrl?, title, ms, errors, failed, phone, desktop, issues}], problems, ms}: console errors and uncaught exceptions, failed requests, sideways scrolling, tap targets under 40 px, text under 4.5:1 contrast, images without alt, unlabelled fields, nameless buttons. Without paths it starts at / and follows the page's same-site links (never sign-out or delete ones), up to pages. signedIn signs in as a test user first (shebang account sign-in, as tub.test-login), so signed-in pages are checked too. shots adds a JPEG of each page's first screen at both widths (base64). The first check downloads the browser (about 600 MB); one check runs at a time, for at most ${CHECK_SECONDS} s.`,
    input: {
      name,
      paths: s.opt(s.strs('paths to open, each starting with /; default: / and the links it has')),
      pages: s.opt(s.int(`how many pages at most when following links (default 8)`, { min: 1, max: MAX_PAGES })),
      signedIn: s.opt(s.bool('sign in as a test user first (shebang account sign-in)')),
      fresh: s.opt(s.bool('with signedIn: a new test user instead of the last one')),
      start: s.opt(s.str('with signedIn: the path that starts sign-in (default tub.yaml auth.login or /)')),
      shots: s.opt(s.bool('add a screenshot of each page at both widths')),
    },
    run: (i, _c, d) =>
      need(d.checks, 'browser checks are not set up on this instance').run(i.name, {
        ...(i.paths ? { paths: i.paths } : {}),
        ...(i.pages !== undefined ? { pages: i.pages } : {}),
        signedIn: i.signedIn === true,
        fresh: i.fresh === true,
        ...(i.start ? { start: i.start } : {}),
        shots: i.shots === true,
      }),
  }),
  action({
    id: 'tub.deploys', method: 'GET', path: '/v1/tubs/:name/deploys', group: 'read',
    title: 'Show {name}\'s deploys',
    doc: 'The tub\'s last deploys, newest first: what each was, who made it, how it ended -> [{id, message, by?, startedAt, finishedAt?, ok?, error?, version?, built?}]. One still running has no finishedAt.',
    input: { name },
    run: (i, _c, d) => need(d.store.deploys, 'deploy logs are not kept on this instance').list(i.name),
  }),
  action({
    id: 'tub.deploy.log', method: 'GET', path: '/v1/tubs/:name/deploys/:id', group: 'read',
    title: 'Show a deploy of {name}',
    doc: 'One deploy with its log: each step tubd took and the build\'s and docker compose\'s own output. id is from tub.deploys, a deploy\'s result, or latest.',
    input: { name, id: s.str('the deploy, or latest') },
    run: (i, _c, d) => need(d.store.deploys, 'deploy logs are not kept on this instance').get(i.name, i.id),
  }),
  action({
    id: 'tub.exec', method: 'POST', path: '/v1/tubs/:name/exec', group: 'terminal',
    title: 'Run a command in {name}', done: 'Ran a command in {name}\'s {service}',
    doc: 'Runs one command in a running service and waits for it, without a terminal -> {exitCode, stdout, stderr, truncated?, timedOut?, ms}. command goes through /bin/sh -c; argv runs as it is, for images without a shell. Up to 1 MiB of each output is kept (the end).',
    input: {
      name,
      service: s.str('the service, as in compose.yaml'),
      command: s.opt(s.str('a shell command line', { max: 100_000 })),
      argv: s.opt(s.strs('the program and its arguments, run without a shell')),
      stdin: s.opt(s.str('fed to the command, then closed', { max: 10 * 1024 * 1024 })),
      env: s.opt(s.strs('KEY=value pairs added to its environment')),
      user: s.opt(s.str('run as this user (name or uid[:gid])')),
      workdir: s.opt(s.str('the folder to run in')),
      timeout: s.opt(s.int('seconds to wait (default 60, at most 3600)', { min: 1, max: 3600 })),
    },
    maxBody: 11 * 1024 * 1024,
    run: (i, _c, d) => {
      if ((i.command === undefined) === (i.argv === undefined)) throw new TubError(400, 'give command (a shell line) or argv (a list), one of them');
      return d.store.exec(i.name, i.service, i.command ?? i.argv!, {
        ...(i.stdin !== undefined ? { stdin: i.stdin } : {}),
        ...(i.env ? { env: i.env } : {}),
        ...(i.user ? { user: i.user } : {}),
        ...(i.workdir ? { workdir: i.workdir } : {}),
        timeoutMs: (i.timeout ?? 60) * 1000,
      });
    },
  }),
  action({
    id: 'tub.terminal.check', method: 'GET', path: '/v1/tubs/:name/terminal', group: 'terminal',
    title: 'Check a terminal in {name}', doc: 'Whether a terminal can open on a service: it runs and has a shell -> {ok, reason?}. The terminal itself is a WebSocket on the same path.',
    input: { name, service: s.str('the service') },
    run: (i, _c, d) => d.store.terminalCheck(i.name, i.service),
  }),
];
