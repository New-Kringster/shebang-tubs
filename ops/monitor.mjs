import { read, atomic } from './releases.mjs';
import { writeFile, rename } from 'node:fs/promises';

const escape = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const pct = (free,total) => total ? Math.round(100*(1-free/total)) : null;
const val = n => n == null ? '—' : n + '%';
const series = values => {
  const points = values.map((v,i) => (i*160/Math.max(1,values.length-1)) + ',' + (32-0.32*v));
  return '<svg width="160" height="34" aria-label="CPU history"><polyline fill="none" stroke="#46dbb5" stroke-width="2" points="'+points.join(' ')+'"/></svg>';
};

export async function monitor(dir, metrics, pools, events, at, daemonChannel = 'Manual') {
  const hosts = metrics.sources.map(({id,data}) => {
    if (!data) { events.push(id + ' unavailable'); return { id }; }
    const {cpuPercent:cpu,memory,disk} = data.machine;
    const ram = pct(memory?.availableBytes,memory?.totalBytes);
    const used = pct(disk?.freeBytes,disk?.totalBytes);
    if (cpu >= 90 || ram >= 90 || used >= 90) events.push(id + ' capacity above 90%');
    return { id,cpu,ram,used,tubs:data.tubs };
  });
  const file = dir + '/history.json';
  const rows = (await read(file,[])).slice(-287);
  rows.push({at,hosts,pools,events});
  await atomic(file,rows);
  const table = hosts.map(h => {
    const history = rows.map(r => r.hosts.find(v => v.id === h.id)?.cpu).filter(Number.isFinite);
    const total = key => Math.round((h.tubs ?? []).reduce((n,t) => n+(t[key] ?? 0),0)/1048576);
    return '<tr><td>'+escape(h.id)+'</td><td>'+(h.tubs ? val(h.cpu) : 'Offline')+'</td><td>'+series(history)+'</td><td>'+val(h.ram)+'</td><td>'+val(h.used)+'</td><td>'+total('rxBytes')+' / '+total('txBytes')+'</td></tr>';
  }).join('');
  const mib = n => Number.isFinite(n) ? Math.round(n/1048576) : '—';
  const apps = hosts.flatMap(h => (h.tubs ?? []).map(t =>
    '<tr><td>'+escape(t.name)+'</td><td>'+escape(h.id)+'</td><td>'+t.containers+'</td><td>'+val(t.cpuPercent)+
    '</td><td>'+mib(t.memoryBytes)+'</td><td>'+mib(t.diskBytes)+'</td><td>'+mib(t.rxBytes)+' / '+mib(t.txBytes)+'</td></tr>')).join('');
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <title>Tubs · Cluster health</title><style>body{background:#10232e;color:#edf6fc;font:16px system-ui;margin:5vw}table{width:100%;text-align:left;border-collapse:collapse}td,th{padding:12px;border-bottom:1px solid #39515c}h2{color:#46dbb5}li{padding:5px}</style>
  <h1>Cluster health</h1><p>Daemon updates · ${escape(daemonChannel)}</p><p>${new Date(at).toISOString()} · ${rows.length} samples</p>
  <table><tr><th>Host</th><th>CPU</th><th>CPU history</th><th>RAM</th><th>Disk</th><th>Tub RX / TX MiB</th></tr>${table}</table>
  <h2>Workloads</h2><table><tr><th>Tub</th><th>Host</th><th>Containers</th><th>CPU</th><th>RAM MiB</th><th>Disk MiB</th><th>RX / TX MiB</th></tr>${apps}</table>
  <h2>Services</h2>${!pools.length ? "No registered pools" : pools.map(p => '<p>'+escape([p.project,p.name].filter(Boolean).join(' / '))+' · '+escape(p.channel)+' · '+p.ready+' ready · '+p.standby+' standby · '+p.failed+' unavailable</p>').join('')}
    <h2>Recent events</h2>${rows.some(r=>r.events.length) ? '' : 'No alerts or changes in this period'}<ul>${rows.flatMap(r=>r.events.map(e=>'<li>'+new Date(r.at).toISOString()+' '+escape(e)+'</li>')).slice(-20).reverse().join('')}</ul>`;
  await writeFile(dir+'/health.next',html,{mode:0o600});
  await rename(dir+'/health.next',dir+'/health.html');
}
