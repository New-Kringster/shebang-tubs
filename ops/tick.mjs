import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { allowed, atomic, bundle, read, release, upgrade } from './releases.mjs';
import { monitor } from './monitor.mjs';
import { protect } from './backups.mjs';
import { loadProjects } from './projects.mjs';
import { channelLabel } from './releases.mjs';
import { dashboard, projectOverrides } from './dashboard.mjs';
import { plan } from './planner.mjs';

import { spawnSync } from 'node:child_process';
process.umask(0o077);
const cfg = await read(resolve(process.argv[2]));
const dir = resolve(cfg.state);
if (!/^[a-zA-Z0-9-]+$/.test(cfg.id)) throw Error('invalid controller identity');
await mkdir(dir,{recursive:true,mode:0o700});
// flock is released by the OS on crashes, including power loss.
if (process.argv[3] !== '--locked') {
  const child = spawnSync('flock',['-n',dir+'/lock',process.execPath,process.argv[1],process.argv[2],'--locked'],{stdio:'inherit'});
  process.exit(child.status ?? 1);
}
const origin = new URL(cfg.controller);
if (origin.origin !== cfg.controller || !process.env.TUBS_OWNER_KEY ||
    !(origin.protocol === 'https:' || (origin.protocol === 'http:' && origin.hostname === '127.0.0.1')))
  throw Error('use HTTPS or loopback and an owner credential');
const events = [];
const now = Date.now();
const request = async (method, route, options = {}) => {
  const res = await fetch(origin.origin + '/v1/' + (['fleet','updates','updates/report'].includes(route) ? route : 'cluster/' + route), {
    method,redirect:'error',signal:AbortSignal.timeout(1800000),...options,
    headers:{authorization:'Bearer '+process.env.TUBS_OWNER_KEY,...options.headers}
  });
  if (!res.ok) throw Error(route + ' returned ' + res.status);
  return res;
};
const get = async path => (await request('GET',path)).json();
const paired = async id => {
  const fleet = await get('fleet');
  return fleet.id === cfg.id && (id === cfg.id || fleet.workers.some(w=>w.id===id && w.online));
};
const fail = (label,e) => {
  process.exitCode = 1;
  events.push(label + ' failed · ' + e.message.slice(0,160));
};

async function reconcile(pool, status, metrics, policy) {
  const name = pool.name;
  if (!/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(name)) throw Error('invalid pool');
  const file = dir+'/'+name+'.policy.json';
  const memory = await read(file,{quotas:{}});
  const enrolled = JSON.stringify(Object.entries(policy.members).sort());
  if (memory.enrolled && memory.enrolled !== enrolled) throw Error('pool enrollment changed, review saved policy state');
  memory.enrolled = enrolled;
  const maintenance = [...(cfg.maintenance ?? []),...(policy.maintenance ?? [])];
  const choice = plan(policy,pool,status,metrics,maintenance,memory);
  const manage = async ({id,...action}) => {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw Error('invalid worker');
    await (await request('POST','manage/'+name+'/'+id,{
      body:JSON.stringify(action),headers:{'content-type':'application/json'}
    })).json();
    events.push(name+' '+action.operation+' on '+id);
    if (action.operation === 'quota') memory.quotas[id]=JSON.stringify([action.createdAt,action.limits]);
  };
  if (memory.last && now-memory.last < (policy.cooldownMinutes ?? 10)*60000) return;
  const update = policy.updates;
  if (!choice?.limits && update?.enabled === true && !pool.members.some(m=>maintenance.includes(m.id)) &&
      status.members.every(m=>m.healthy || m.reason==='standby')) {
    const r = await release(update,name);
    if (allowed(memory.version ?? update.current,r,update) && memory.failed !== r.version) {
      const standby = pool.members.find(m=>m.standby);
      if (standby) {
        await manage({id:standby.id,createdAt:standby.createdAt,operation:'wake',minimum:1});
        return;
      }
      const body = await bundle(r);
      memory.failed = r.version; // ambiguous completion requires review before retry
      await atomic(file,memory);
      await (await request('PUT','roll/'+name,{body})).json();
      memory.version = r.version;
      delete memory.failed;
      memory.last = now;
      await atomic(file,memory);
      events.push(name+' updated to '+r.version+' · '+channelLabel(update.channel ?? 'stable'));
      return;
    }
  }
  if (!choice) return;
  memory.last = now;
  await atomic(file,{...memory,evacuate:undefined});
  await manage(choice);
  await atomic(file,memory);
}

async function tick() {
  const stateId = await read(dir+'/identity.json',null);
  if (stateId && stateId !== cfg.id) throw Error('state belongs to a different controller');
  const policy = cfg.daemons;
  const targets = policy?.hosts ?? [];
  // Recover the controller even if its API is down or the release feed is unavailable.
  for (const host of [...targets].sort((a,b)=>Number(b.id===cfg.id)-Number(a.id===cfg.id))) {
    if (await read(dir+'/'+host.id+'.pending',null)) await upgrade(host,policy,null,dir,paired);
  }
  const fleet = await get('fleet');
  if (fleet.id !== cfg.id) throw Error('controller identity mismatch');
  if (!stateId) await atomic(dir+'/identity.json',cfg.id);
  const box = cfg.dashboard === true ? await get('updates') : null;
  const metrics = await get('metrics');
  const pools = await get('services');
  const summary = [];
  let safe = fleet.workers.every(w=>w.online) && metrics.sources.every(s=>!!s.data);
  if (cfg.backup?.enabled === true) {
    try {
      if (await protect(dir,cfg.backup,request,now)) events.push('Encrypted backup verified');
    } catch (e) { fail('Backup',e); safe=false; }
  }
  const policies = await loadProjects(cfg,pools,dir,request,now,events,fail);
  const projects = box ? projectOverrides(policies,box.overrides) : {};
  if (process.exitCode) safe=false;
  for (const [name,p] of Object.entries(policies)) {
    if (p.enabled === true && !pools.some(pool=>pool.name===name)) {
      fail(name,Error('configured pool missing'));
      safe=false;
    }
  }
  for (const pool of pools) {
    try {
      const status = await get('services/'+pool.name);
      const ready = status.members.filter(m=>m.healthy).length;
      const standby = status.members.filter(m=>m.reason==='standby').length;
      const failed = status.members.length-ready-standby;
      const policy = policies[pool.name];
      const channel = policy?.updates?.enabled ? channelLabel(policy.updates.channel ?? 'stable') : 'Manual';
      summary.push({name:pool.name,ready,standby,failed,channel,project:policy?.project});
      if (policy?.enabled && policy.alertPercent) {
        for (const {id,data} of metrics.sources) {
          if (!Object.hasOwn(policy.members,id) || !data) continue;
          const {cpuPercent,memory,disk}=data.machine;
          if (cpuPercent >= policy.alertPercent || (memory?.totalBytes && 100*(1-memory.availableBytes/memory.totalBytes)>=policy.alertPercent) ||
              (disk?.totalBytes && 100*(1-disk.freeBytes/disk.totalBytes)>=policy.alertPercent))
            events.push(pool.name+' host '+id+' reached '+policy.alertPercent+'% capacity');
        }
      }
      if (policy?.maintenance?.length) safe=false;
      if (failed || !ready) { events.push(pool.name+' degraded'); safe=false; }

      if (policy?.enabled === true) {
        const before = events.length;
        await reconcile(pool,status,metrics,safe ? policy : {...policy,updates:undefined});
        if (events.length > before) safe=false;
      }
    } catch (e) { fail(pool.name,e); safe=false; }
  }
  try {
    if (box) {
      box.workers=fleet.workers;
      await dashboard({box,cfg,projects,dir,safe:safe && !cfg.maintenance?.length,now,
        run:async (settings,hosts,r)=>{
          const current=await get('updates');
          if (current.pending?.id!==box.pending?.id || JSON.stringify(current.policy)!==JSON.stringify(box.policy))
            throw Error('Update request changed');
          return updateDaemons(settings,hosts,true,r);
        },
        send:async payload=>(await request('POST','updates/report',{body:JSON.stringify(payload),headers:{'content-type':'application/json'}})).json()});
    } else await updateDaemons(policy,targets,safe);
  }
  catch (e) { fail('Daemon upgrade',e); }
  await monitor(dir,metrics,summary,events,now,policy?.enabled ? channelLabel(policy.channel ?? 'stable') : 'Manual');
}

async function updateDaemons(policy,targets,safe,verified) {
  if (!safe || (!policy?.rollback && policy?.enabled !== true) || (cfg.maintenance ?? []).length) return;
  const r = verified ?? await release(policy,'tubd');
  const file = dir+'/blocked.json';
  if (!policy.rollback && (await read(file,{})).version === r.version) return;
  const copies = (await read(dir+'/backups.json',{copies:[]})).copies;
  if (!copies.length || now-copies.at(-1)> (cfg.backup?.everyHours ?? 24)*3600000) throw Error('daemon upgrade needs fresh backup');
  for (const host of [...targets].sort((a,b)=>Number(a.id===cfg.id)-Number(b.id===cfg.id))) {
    if (host.enabled !== true) continue;
    if (!policy.rollback && host.id === cfg.id) {
      const current = await get('fleet');
      if (current.workers.some(w=>!w.online || w.version !== r.version)) throw Error('controller waits for all workers at target version');
    }
    if (!(await paired(host.id))) throw Error('unpaired target');
    try {
      if (await upgrade(host,policy,r,dir,paired)) {
        events.push(host.id+' upgraded to '+r.version+' · '+channelLabel(policy.channel ?? 'stable'));
        return host; // one host per run, recheck the entire cluster next time
      }
    } catch (e) { await atomic(file,{version:r.version}); throw e; }
  }
}

{
  try { await tick(); } catch (e) { fail('Cluster checks',e); }
  if (events.length) {
    console.log(events.join('\n'));
    await atomic(dir+'/last-event.json',{at:now,events});
    if (process.env.TUBS_ALERT_URL) {
      const url = new URL(process.env.TUBS_ALERT_URL);
      if (url.protocol !== 'https:') throw Error('HTTPS webhook required');
      const res = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{'content-type':'application/json'},body:JSON.stringify({text:events.join('\n')})});
      if (!res.ok) throw Error('notification delivery failed');
    }
  }
}
