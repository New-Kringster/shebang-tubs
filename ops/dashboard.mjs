import { allowed, atomic, channelLabel, read, release } from './releases.mjs';

export function projectOverrides(policies, overrides = {}) {
  const projects = {};
  for (const [name,p] of Object.entries(policies)) {
    if (!p.enabled || !p.updates?.feeds) continue;
    const choice = overrides[name];
    projects[name] = (p.project ? p.project + ' · ' : '') +
      (p.updates.enabled ? channelLabel(p.updates.channel ?? 'stable') : 'Manual');
    if (!choice) continue;
    if (choice === 'manual') p.updates.enabled=false;
    else if (['stable','nightly'].includes(choice) && p.updates.feeds[choice]) {
      p.updates.channel=choice;
      // An override cannot bypass a disabled project policy or a failed backup.
    } else {
      p.updates.enabled=false;
      projects[name]+=' · Feed unavailable';
    }
  }
  return projects;
}

export async function dashboard({box,cfg,projects,dir,safe,run,send,now}) {
  const stateFile=dir+'/dashboard.json';
  const state=await read(stateFile,{history:[]});
  const base=cfg.daemons ?? {};
  const targets=(base.hosts ?? []).filter(h=>h.enabled===true);
  const defaults={channel:base.channel ?? 'stable',automatic:base.enabled===true,start:base.window?.[0] ?? 2,end:base.window?.[1] ?? 4};
  const policy=box.policy ?? defaults;
  const {channel,automatic,start,end}=policy;
  const settings={...base,channel,enabled:automatic,window:[start,end]};
  const data={policy,channel,projects,configured:!!(base.feeds?.[channel] || base.feed),history:state.history};
  const pending=box.pending;
  const command=pending?.command;
  const record=text=>{ state.history.unshift({at:Date.now(),text}); state.history.length=Math.min(state.history.length,20); };
  let complete=pending?.id;
  let failure;
  try {
    if (pending && (now-pending.at>86400000 || state.handled===pending.id)) throw Error('Request expired or already processed');
    if (command==='rollback') {
      const last=await read(dir+'/rollback.json',null);
      const host=targets.find(h=>h.id===last?.id);
      if (!host || last.previous.version!==pending.version) throw Error('Rollback unavailable');
      if (!safe) throw Error('Cluster health or maintenance prevents rollback');
      await run({...settings,rollback:last},[host],{version:pending.version});
      record('Rolled back '+host.project+' to '+pending.version);
      data.message='Rollback complete. Automatic updates paused.';
    } else if (data.configured) {
      const r=await release(settings,'tubd');
      const immediate={...settings,enabled:true,window:[0,24]};
      const versions=targets.map(h=>h.id===cfg.id ? box.version : box.workers?.find(w=>w.id===h.id)?.version);
      const needed=versions.some(v=>v && allowed(v,r,immediate));
      if (needed) data.available=r.version;
      data.message=!targets.length ? 'No hosts enrolled for installation.' : needed ? 'Workers update first, then the controller.' : 'No eligible updates.';
      if (command==='check') record('Checked '+channelLabel(channel)+' · '+r.version);
      if (command==='update' && pending.version!==r.version) throw Error('Release changed. Check again.');
      if (command==='update' && !safe) throw Error('Cluster health or maintenance prevents update');
      if (needed && safe && (command==='update' || (!command && automatic))) {
        const host=await run(command==='update'?immediate:settings,targets,r);
        if (host) {
          record('Updated '+host.project+' to '+r.version);
          const remaining=targets.some((h,i)=>h.id!==host.id && versions[i] && allowed(versions[i],r,immediate));
          if (remaining && command==='update') complete=undefined;
          if (!remaining) delete data.available;
          data.message=remaining ? 'Next host will update after health checks.' : 'Update complete.';
        } else if (command==='update') throw Error('Release blocked. Review updater logs.');
      }
    } else data.message='No signed feed configured for this channel.';
  } catch (e) {
    failure=e;
    data.message='Update check or installation failed. Review the updater log.';
    if (command || state.history[0]?.text!==data.message) record(data.message);
  }
  if (complete) state.handled=complete;
  const rollback=await read(dir+'/rollback.json',null);
  if (targets.some(h=>h.id===rollback?.id)) data.previous=rollback.previous.version;
  await atomic(stateFile,state);
  await send({data,completed:complete});
  if (failure) throw failure;
}
