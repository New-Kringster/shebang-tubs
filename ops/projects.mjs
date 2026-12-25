import { constants } from 'node:fs';
import { open, mkdir } from 'node:fs/promises';
import { atomic, read, channelLabel, inWindow } from './releases.mjs';
import { protect } from './backups.mjs';

function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !allowed.includes(k))) throw Error('unexpected project setting');
}
function integer(value,min,max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw Error('project setting outside allowed range');
  return value;
}

export async function agentFile(file) {
  const f = await open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await f.stat();
    if (!info.isFile() || info.size > 65536) throw Error('invalid project policy file');
    const bytes = Buffer.alloc(65537);
    const {bytesRead} = await f.read(bytes);
    if (bytesRead !== info.size) throw Error('project policy changed while reading');
    try { return JSON.parse(bytes.subarray(0,bytesRead)); }
    catch { throw Error('invalid project policy JSON'); }
  } finally { await f.close(); }
}

const options = ['enabled','heal','scale','balance','min','max','low','high','cooldownMinutes',
  'memoryMiB','limits','channel','updates','window','maintenance','alertPercent'];

export function compile(project, grant, input, pools) {
  fields(input,['project','defaults','services','backup']);
  if (input.project !== project || !/^[a-z][a-z0-9-]{0,31}$/.test(project)) throw Error('wrong project');
  fields(input.defaults ?? {},options);
  fields(input.services ?? {},Object.keys(grant.pools));
  const backup = {enabled:false,everyHours:24,keep:7,drillDays:7,...input.backup};
  fields(backup,['enabled','everyHours','keep','drillDays']);
  if (typeof backup.enabled !== 'boolean') throw Error('invalid backup switch');
  integer(backup.everyHours,1,720);
  integer(backup.keep,1,grant.maxCopies ?? 30);
  integer(backup.drillDays,1,365);
  const policies = {};
  for (const [name,source] of Object.entries(grant.pools)) {
    const pool = pools.find(p=>p.name===name);
    if (!pool || !/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(name)) throw Error('assigned pool unavailable');
    const members = Object.fromEntries(pool.members.map(m=>[m.id,m.createdAt]));
    const count = pool.members.length;
    const override = input.services?.[name] ?? {};
    fields(override,options);
    const settings = {enabled:true,scale:true,balance:true,updates:!!source.feeds,
      min:Math.min(2,count),max:count,low:20,high:80,cooldownMinutes:10,memoryMiB:0,
      maintenance:[],alertPercent:90,channel:'stable',window:[2,4],...input.defaults,...override};
    for (const k of ['enabled','heal','scale','balance','updates'])
      if (typeof settings[k] !== 'boolean') throw Error('agent must explicitly configure '+k);
    integer(settings.min,source.minimum ?? 1,count);
    integer(settings.max,settings.min,count);
    integer(settings.low,0,9999);
    integer(settings.high,settings.low+1,10000);
    integer(settings.cooldownMinutes,1,1440);
    integer(settings.memoryMiB,0,1048576);
    integer(settings.alertPercent,1,100);
    if (!Array.isArray(settings.maintenance) || settings.maintenance.some(id=>typeof id!=='string' || !Object.hasOwn(members,id)))
      throw Error('maintenance outside pool');
    if (!Array.isArray(settings.window) || settings.window.length!==2) throw Error('invalid update window');
    inWindow(settings.window);
    channelLabel(settings.channel);
    if (settings.updates && (!source.current || !source.publicKey || !source.feeds?.[settings.channel]))
      throw Error('missing trusted feed for selected channel');
    if (settings.limits !== undefined) {
      fields(settings.limits,['cpus','memoryMiB']);
      const {cpus,memoryMiB} = settings.limits;
      if (!Number.isFinite(cpus) || cpus < 0.1 || cpus > (source.maxCpus ?? 8)) throw Error('CPU quota outside grant');
      integer(memoryMiB,32,source.maxMemoryMiB ?? 16384);
      settings.limits = {mode:source.limitMode ?? 'container',cpus,memory:memoryMiB*1048576};
    }
    policies[name] = {...settings,project,stateless:true,members,
      updates:{...source,enabled:settings.updates,channel:settings.channel,window:settings.window}};
  }
  return {policies,backup:{...backup,remote:grant.remote}};
}

export function scopedRequest(pools,request) {
  const hosts = new Map();
  for (const pool of pools) for (const {id} of pool.members) {
    if (!hosts.has(id)) hosts.set(id,[]);
    hosts.get(id).push(pool.name);
  }
  return async (method,route) => {
    if (method==='GET' && route==='backup') return Response.json({
      hosts:Array.from(hosts,([id,tubs])=>({id,tubs})),collections:[],pools
    });
    const [prefix,id,name,...rest] = route.split('/');
    if (method!=='POST' || prefix!=='backup' || rest.length || !hosts.get(id)?.includes(name))
      throw Error('backup outside project');
    return request(method,route);
  };
}

export async function loadProjects(cfg,pools,dir,request,now,events,fail) {
  const policies = {...cfg.pools};
  const assigned = new Set(Object.keys(policies));
  for (const grant of Object.values(cfg.projects ?? {})) for (const name of Object.keys(grant.pools)) {
    if (assigned.has(name)) throw Error('pool assigned more than once');
    assigned.add(name);
  }
  for (const [project,grant] of Object.entries(cfg.projects ?? {})) {
    try {
      const {policies:next,backup} = compile(project,grant,await agentFile(grant.file),pools);
      const root = dir+'/project-'+project;
      await mkdir(root,{recursive:true,mode:0o700});
      // Bind the initial deployment identities even when the first tick takes no action.
      const identities = Object.entries(next).sort().map(([name,p])=>[name,Object.entries(p.members).sort()]);
      const file = root+'/enrollment.json';
      const previous = await read(file,null);
      if (!previous) await atomic(file,identities);
      else if (JSON.stringify(previous)!==JSON.stringify(identities)) throw Error('project deployments changed, review enrollment');
      if (backup.enabled) {
        const scoped = pools.filter(p=>Object.hasOwn(next,p.name));
        try {
          if (await protect(root,backup,scopedRequest(scoped,request),now)) events.push(project+' backup verified');
        } catch (e) {
          fail(project+' backup',e);
          for (const p of Object.values(next)) p.updates.enabled=false;
        }
      }
      Object.assign(policies,next);
    } catch (e) { fail(project,e); }
  }
  return policies;
}
