import { download, loadArchive } from './assets.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, verify } from 'node:crypto';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

export async function run(cmd, ...args) {
  try {
    return (await promisify(execFile)(cmd, args, { timeout: 900000, maxBuffer: 8 << 20 })).stdout.trim();
  } catch { throw Error(cmd + ' failed'); } // never log arguments, environment or container inspection output
}

export async function atomic(file, value) {
  await writeFile(file + '.next', JSON.stringify(value), { mode: 0o600 });
  await rename(file + '.next', file);
}

export async function read(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e; }
}

export function inWindow([start, end] = [2, 4], hour = new Date().getUTCHours()) {
  if (![start,end].every(n => Number.isInteger(n) && n >= 0 && n <= 24)) throw Error('invalid UTC window');
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

function version(s) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(?:nightly|beta)\.(\d+))?$/.exec(s);
  if (!m) throw Error('invalid release version');
  return [...m.slice(1,4).map(Number), m[4] === undefined ? Infinity : Number(m[4])];
}

export function channelLabel(channel) {
  if (channel === 'stable') return 'Stable (Beta)';
  if (channel === 'nightly') return 'Nightly (Beta)';
  throw Error('expected stable or nightly');
}

// A beta suffix on a previously installed build is understood only for upgrades.
export function releaseChannel(r) {
  version(r.version);
  if (r.version.includes('-beta.')) throw Error('use a nightly or stable version');
  const channel = r.version.includes('-nightly.') ? 'nightly' : 'stable';
  if (r.channel !== undefined && r.channel !== channel) throw Error('release channel mismatch');
  if (r.channel === undefined && channel !== 'stable') throw Error('missing nightly channel');
  return channel;
}

export function allowed(current, release, policy, hour) {
  if (policy.enabled !== true || current === release.version) return false;
  const a = version(current), b = version(release.version);
  const first = a.findIndex((x,i) => x !== b[i]);
  if (first < 0 || a[first] > b[first]) return false;
  const channel = policy.channel ?? 'stable';
  channelLabel(channel);
  if (releaseChannel(release) !== channel) return false;
  if (policy.pin && policy.pin !== release.version) return false;
  if (first === 0 && policy.approve !== release.version) return false;
  return (first === 2 && release.security === true) || inWindow(policy.window, hour);
}

async function bytes(source) {
  if (!/^https:\/\//.test(source) && !source.startsWith('http://127.0.0.1:')) return readFile(source);
  const r = await download(source);
  if (!r.ok) throw Error('release download failed');
  return Buffer.from(await r.arrayBuffer());
}

// Sign exact manifest bytes, including the target name. Reject stale and cross-target feeds.
export async function release(policy, target) {
  const channel = policy.channel ?? 'stable';
  channelLabel(channel);
  const feed = policy.feeds ? policy.feeds[channel] : policy.feed;
  if (!feed) throw Error('missing ' + channel + ' feed');
  const body = await bytes(feed);
  const sig = await bytes(feed + '.sig');
  if (!verify(null, body, await readFile(policy.publicKey), sig)) throw Error('release signature rejected');
  const r = JSON.parse(body);
  if (r.target !== target || !(Date.parse(r.expires) > Date.now())) throw Error('expired or wrong release');
  if (releaseChannel(r) !== channel) throw Error('wrong channel');
  return r;
}

export async function bundle(r) {
  const body = await bytes(r.bundle);
  if (createHash('sha256').update(body).digest('hex') !== r.sha256) throw Error('bundle mismatch');
  return body;
}

export async function replace({ apply, check, previous, next }) {
  try {
    await apply(next);
    await check(next);
  } catch {
    try { await apply(previous); await check(previous); }
    catch { throw Error('rollback failed, inspect daemon immediately'); }
    throw Error('upgrade failed, previous daemon restored');
  }
}

// Runs outside tubd. Each target has its own Docker context and exact compose inputs.
export async function upgrade(host, policy, r, dir, paired) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(host.project) || !/^[a-zA-Z0-9-]+$/.test(host.id)) throw Error('invalid target');
  const docker = (...args) => run('docker','--context',host.context,...args);
  const compose = (...args) => docker('compose','-p',host.project,'--env-file',host.env,
    ...host.files.flatMap(file => ['-f',file]), ...args);
  const override = dir + '/' + host.id + '.compose.json';
  const journal = dir + '/' + host.id + '.pending';
  const inspect = async () => {
    const id = await compose('ps','-q','tubd');
    if (!/^[0-9a-f]{12,64}$/.test(id)) throw Error('expected one daemon');
    const image = await docker('inspect','--format','{{.Image}}',id);
    const info = JSON.parse(await docker('exec',id,'node','-e',`
      const fs = require('fs');
      const uuid = JSON.parse(fs.readFileSync(process.env.TUBD_DIR+'/.tubd/instance.json')).uuid;
      fetch('http://127.0.0.1:7070/health').then(async r=>{
        if (!r.ok || !(await r.json()).ok) process.exit(1);
        console.log(JSON.stringify({uuid, version:require('./package.json').version}));
      })`));
    if (info.uuid !== host.id) throw Error('wrong daemon identity');
    return { image, version:info.version };
  };
  const apply = async target => {
    await atomic(override, { services:{ tubd:{ image:target.ref } } });
    await compose('-f',override,'up','-d','--no-deps','--no-build','--pull','never','tubd');
  };
  const check = async target => {
    for (let n=0;n<45;n++) {
      try {
        const got = await inspect();
        if (got.image === target.image && got.version !== target.version) break;
        if (got.image === target.image && await paired(host.id)) return;
      } catch {}
      await wait(2000);
    }
    throw Error('daemon readiness timeout');
  };
  const pending = await read(journal,null);
  if (pending) {
    await apply(pending);
    await check(pending);
    await rm(journal);
    throw Error('recovered interrupted update');
  }
  const previous = await inspect();
  const rollback = policy.rollback;
  if (rollback) {
    if (previous.image !== rollback.installed || rollback.id !== host.id || rollback.previous.version !== r.version)
      throw Error('rollback target changed');
    if (!(await paired(host.id))) throw Error('target is offline');
    const restored = rollback.previous;
    if (await docker('image','inspect','--format','{{.Id}}',restored.ref) !== restored.image)
      throw Error('previous image unavailable');
    previous.ref = 'tubs-recovery/' + host.id.toLowerCase() + ':' + previous.image.slice(7,19);
    await docker('tag',previous.image,previous.ref);
    await atomic(journal, previous);
    await replace({apply,check,previous,next:restored});
    await rm(journal);
    await rm(dir+'/rollback.json',{force:true});
    return true;
  }
  if (!allowed(previous.version,r,policy)) return false;
  let ref = r.image;
  if (/^sha256:[a-f0-9]{64}$/.test(ref)) {
    if (r.archiveSha256) {
      const feed = policy.feeds ? policy.feeds[policy.channel ?? 'stable'] : policy.feed;
      await loadArchive(feed,r.archiveSha256,docker);
    }
    // Air-gapped installs can pre-load a signed image by its full content ID.
    ref = 'tubs-staged/' + host.id.toLowerCase() + ':' + r.image.slice(7);
    await docker('tag',r.image,ref);
  } else {
    if (!/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(ref)) throw Error('expected registry digest');
    await docker('pull',ref);
  }
  const image = await docker('image','inspect','--format','{{.Id}}',ref);
  if (r.image.startsWith('sha256:') && image !== r.image) throw Error('staged image mismatch');
  previous.ref = 'tubs-rollback/' + host.id.toLowerCase() + ':' + previous.image.slice(7,19);
  await docker('tag',previous.image,previous.ref);
  if ((await inspect()).image !== previous.image || !(await paired(host.id))) throw Error('target changed');
  await atomic(journal, previous);
  try {
    await replace({ apply, check, previous, next:{ image, ref, version:r.version } });
  } catch (e) {
    if (e.message.includes('previous daemon restored')) await rm(journal);
    throw e;
  }
  await atomic(dir+'/rollback.json',{id:host.id,previous,installed:image});
  await rm(journal);
  return true;
}
