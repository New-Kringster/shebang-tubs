import { dashboard, projectOverrides } from "./dashboard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, writeFile, readdir, rm, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { plan } from './planner.mjs';
import { protect } from './backups.mjs';
import { agentFile, compile, scopedRequest, loadProjects } from './projects.mjs';
import { channelLabel, allowed, inWindow, release, replace, run } from './releases.mjs';

async function scratch(t) {
  const dir = await mkdtemp(tmpdir()+'/ops-');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test('version channels, window, patch exceptions and explicit major approval',()=>{
  const p = {enabled:true,window:[23,3]};
  const yes = (version,opts={},security=false,hour=0) => allowed('1.1.0',{version,security},{...p,...opts},hour);
  assert.ok(yes('1.2.0'));
  assert.ok(!yes('1.2.0',{},true,4));
  assert.ok(yes('1.1.1',{},true,4));
  assert.ok(!yes('2.0.0'));
  assert.ok(yes('2.0.0',{approve:'2.0.0'}));
  assert.throws(()=>yes('1.2.0-beta.1'));
  assert.throws(()=>yes('1.2.0',{channel:'beta'}));
  const nightly = {version:'1.2.0-nightly.12',channel:'nightly'};
  assert.ok(allowed('1.2.0-nightly.11',nightly,{...p,channel:'nightly'},0));
  assert.ok(!allowed('1.1.0',nightly,p,0));
  assert.ok(yes('1.2.0') && !yes('1.2.0',{channel:'nightly'}));
  assert.ok(!yes('1.2.0',{pin:'1.3.0'}));
  assert.ok(!yes('1.0.0'));
  assert.ok(!yes('1.2.0',{enabled:false}));
  assert.ok(!inWindow([1,1],4));
});
test('signature covers release target and bytes',async t=>{
  const dir=await scratch(t);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const p={feed:dir+'/release',publicKey:dir+'/pub'};
  const body=JSON.stringify({target:'web',version:'1.2.0',expires:'2099-01-01'});
  await writeFile(p.publicKey,publicKey.export({type:'spki',format:'pem'}));
  await writeFile(p.feed,body);
  await writeFile(p.feed+'.sig',sign(null,Buffer.from(body),privateKey));
  assert.equal((await release(p,'web')).version,'1.2.0');
  await assert.rejects(release(p,'tubd'),/wrong release/);
  await writeFile(p.feed,body+' ');
  await assert.rejects(release(p,'web'),/signature/);
});
test('rollback checks previous daemon and surfaces a failed recovery',async()=>{
  const calls=[];
  const op={previous:'a',next:'b',apply:async v=>calls.push(v),check:async v=>assert.equal(v,'a')};
  await assert.rejects(replace(op),/restored/);
  assert.deepEqual(calls,['b','a']);
  await assert.rejects(replace({...op,check:async()=>{throw Error()}}),/rollback failed/);
});
function fixture() {
  const ids=['a','b','c'];
  const policy={stateless:true,scale:true,heal:true,members:{a:'1',b:'1',c:'1'}};
  const pool={name:'web',members:ids.map(id=>({id,createdAt:'1',standby:id==='c'}))};
  const status={members:ids.map(id=>({id,healthy:id!=='c'}))};
  const metrics={sources:ids.map(id=>({id,data:{machine:{cpuPercent:10},tubs:[{name:'web',cpuPercent:90,containers:1}]}}))};
  return {policy,pool,status,metrics,next:(maintenance=[],memory={})=>plan(policy,pool,status,metrics,maintenance,memory)};
}
test('standby failover, explicit maintenance and stale identity refusal',()=>{
  const {policy,next,status,pool,metrics}=fixture();
  assert.equal(next().operation,'wake');
  assert.equal(next(['a']).id,'c');
  status.members[0].healthy=false;
  metrics.sources[0].data=undefined;
  assert.equal(next().id,'c');
  pool.members[2].standby=false;
  status.members[2].healthy=true;
  assert.equal(next(),undefined);
  assert.throws(()=>next(['b']),/insufficient spare/);
  policy.members.b='new';
  assert.throws(()=>next(),/identities/);
});
test('restart, drain, scale down and rebalance use spare capacity',()=>{
  const {next,status,metrics,pool,policy}=fixture();
  status.members[0].healthy=false;
  pool.members[2].standby=false;
  status.members[2].healthy=true;
  assert.equal(next().operation,'heal');
  status.members[0].healthy=true;
  assert.equal(next(['b']).id,'b');
  for(const s of metrics.sources) s.data.tubs[0].cpuPercent=1;
  assert.equal(next().operation,'sleep');
  pool.members[2].standby=true;
  policy.balance=true;
  metrics.sources[0].data.machine.cpuPercent=93;
  const memory={};
  assert.equal(next([],memory).operation,'wake');
  pool.members[2].standby=false;
  assert.equal(next([],memory).id,'a');
});
test('backup cadence, encrypted archive recovery drill and scoped retention',async t=>{
  const dir=await scratch(t);
  await writeFile(dir+'/marker','test');
  await run('7z','a','-tzip',dir+'/test.zip',dir+'/marker');
  const req=async method=>method==='GET'?Response.json({hosts:[{id:'local',tubs:['web']}],collections:[],pools:[]}):
    new Response(await readFile(dir+'/test.zip'),{headers:{'content-type':'application/zip'}});
  process.env.TUBS_BACKUP_SECRET='disposable-test-only';
  const now=Date.now();
  const take=at=>protect(dir,{keep:1},req,at);
  assert.ok(await take(now));
  assert.ok(!await take(now+100));
  assert.ok(await take(now+86400001));
  assert.equal((await readdir(dir)).filter(x=>x.startsWith('snapshot-')).length,1);
  assert.equal(await readFile(dir+'/marker','utf8'),'test');
});
test('runner uses owner auth and persists history without mutating disabled pools',async t=>{
  const dir=await scratch(t);
  const {pool,status,metrics}=fixture();
  const routes={'fleet':{id:'controller',workers:[]},'cluster/services':[pool],'cluster/metrics':metrics,'cluster/services/web':status};
  const server=createServer((req,res)=>{
    assert.equal(req.method,'GET');
    assert.equal(req.headers.authorization,'Bearer lab');
    res.end(JSON.stringify(routes[req.url.slice(4)]));
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>server.close());
  process.env.TUBS_OWNER_KEY='lab';
  await writeFile(dir+'/config',JSON.stringify({state:dir,id:'controller',controller:'http://127.0.0.1:'+server.address().port}));
  await run(process.execPath,new URL('./tick.mjs',import.meta.url).pathname,dir+'/config');
  assert.match(await readFile(dir+'/health.html','utf8'),/2 ready/);
});
test('bad backup or feed inhibits release and reports failure without updating a host',async t=>{
  const dir=await scratch(t);
  const {pool,status,metrics,policy}=fixture();
  status.members[2].reason='standby';
  const routes={'fleet':{id:'controller',workers:[]},'cluster/services':[pool],'cluster/metrics':metrics,'cluster/services/web':status};
  const server=createServer((req,res)=>{
    assert.equal(req.method,'GET');
    if (req.url.endsWith('/backup')) res.writeHead(503);
    res.end(JSON.stringify(routes[req.url.slice(4)]));
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>server.close());
  process.env.TUBS_OWNER_KEY='lab';
  process.env.TUBS_BACKUP_SECRET='disposable-test-only';
  const config={state:dir,id:'controller',controller:'http://127.0.0.1:'+server.address().port,backup:{enabled:true},
    pools:{web:{...policy,enabled:true,scale:false,updates:{enabled:true,feed:dir+'/missing'}}}};
  for (const enabled of [true,false]) {
    config.backup.enabled=enabled;
    await writeFile(dir+'/config',JSON.stringify(config));
    await assert.rejects(run(process.execPath,new URL('./tick.mjs',import.meta.url).pathname,dir+'/config'));
    const event=JSON.parse(await readFile(dir+'/last-event.json','utf8'));
    assert.match(event.events[0],enabled?/Backup failed/:/web failed/);
  }
});
test('failed remote copy reuses the same encrypted snapshot on retry',async t=>{
  const dir=await scratch(t);
  let calls=0;
  const req=async()=>{calls++;return Response.json({hosts:[],collections:[],pools:[]})};
  process.env.TUBS_BACKUP_SECRET='disposable-test-only';
  await assert.rejects(protect(dir,{remote:'invalid'},req),/invalid rclone remote/);
  process.env.RCLONE_CONFIG_LAB_TYPE='local';
  assert.ok(await protect(dir,{remote:'lab:'+dir+'/remote'},req));
  assert.equal(calls,1);
  assert.equal((await readdir(dir+'/remote')).length,1);
});

const script = name => new URL('./'+name+'.mjs',import.meta.url).pathname;

test('publisher signs both beta-labelled channels and rejects cross-channel feeds',async t=>{
  const dir=await scratch(t);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  await writeFile(dir+'/key',privateKey.export({type:'pkcs8',format:'pem'}));
  await writeFile(dir+'/pub',publicKey.export({type:'spki',format:'pem'}));
  const feeds={stable:dir+'/s',nightly:dir+'/n'};
  for(const [channel,version] of [['stable','0.67.0'],['nightly','0.68.0-nightly.20261214']]){
    await writeFile(dir+'/spec',JSON.stringify({target:'tubd',version,channel,image:'sha256:'+'1'.repeat(64),expires:'2099-01-01'}));
    await run(process.execPath,script('sign'),dir+'/spec',dir+'/key',feeds[channel]);
    const r=await release({channel,feeds,publicKey:dir+'/pub'},'tubd');
    assert.equal(r.label,channelLabel(channel));
    assert.match(r.label,/^(Stable|Nightly) \(Beta\)$/);
  }
  await assert.rejects(release({channel:'stable',feed:feeds.nightly,publicKey:dir+'/pub'},'tubd'),/wrong channel/);
});
test('project policies bind exact identities and require an agent healing decision',async t=>{
  const dir=await scratch(t);
  const {pool,status,metrics}=fixture();
  const grant={file:dir+'/policy',pools:{web:{}}};
  const cfg={projects:{notes:grant}};
  await run(process.execPath,script('project'),grant.file,'notes','off','nightly');
  const input=await agentFile(grant.file);
  input.backup.enabled=false;
  await writeFile(grant.file,JSON.stringify(input));
  const load=()=>loadProjects(cfg,[pool],dir,null,Date.now(),[],(_,e)=>{throw e});
  const p=(await load()).web;
  assert.equal(p.heal,false);
  assert.equal(p.updates.channel,'nightly');
  assert.deepEqual(p.members,{a:'1',b:'1',c:'1'});
  status.members[0].healthy=false;
  assert.equal(plan(p,pool,status,metrics,[],{}),undefined);
  await writeFile(grant.file,JSON.stringify({...input,services:{web:{heal:true}}}));
  assert.equal(plan((await load()).web,pool,status,metrics,[],{}).operation,'wake');
  pool.members[0].createdAt='replacement';
  await assert.rejects(load(),/deployments changed/);
  assert.throws(()=>compile('notes',grant,{project:'notes'},[pool]),/heal/);
  assert.throws(()=>compile('notes',grant,{...input,services:{other:{}}},[pool]));
  assert.throws(()=>compile('notes',grant,{...input,defaults:{heal:true,publicKey:'/tmp/key'}},[pool]));
  assert.throws(()=>compile('notes',grant,{...input,backup:{remote:'other:bucket'}},[pool]));
});
test('backup inventory and export paths exclude other projects on the same host',async()=>{
  const {pool}=fixture();
  const req=scopedRequest([pool],async(_,route)=>route);
  const inv=await (await req('GET','backup')).json();
  assert.deepEqual(inv.hosts.map(h=>h.tubs),[['web'],['web'],['web']]);
  assert.deepEqual(inv.collections,[]);
  assert.equal(await req('POST','backup/a/web'),'backup/a/web');
  await assert.rejects(req('POST','backup/a/other'));
  await assert.rejects(req('POST','backup/other/web'));
});
test('runner automatically resolves a project override, heals on demand and leaves other pools alone',async t=>{
  const dir=await scratch(t);
  const {pool,status,metrics}=fixture();
  status.members[0].healthy=false;
  status.members[2].reason='standby';
  const other={...pool,name:'other'};
  const routes={'fleet':{id:'controller',workers:[]},'cluster/services':[pool,other],
    'cluster/metrics':metrics,'cluster/services/web':status,'cluster/services/other':status};
  const changes=[];
  const server=createServer(async(req,res)=>{
    if(req.method==='POST'){
      let body='';
      for await(const part of req) body+=part;
      changes.push([req.url,JSON.parse(body)]);
      return res.end('{}');
    }
    res.end(JSON.stringify(routes[req.url.slice(4)]));
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>server.close());
  process.env.TUBS_OWNER_KEY='lab';
  const file=dir+'/notes.json';
  const cfg={state:dir,id:'controller',controller:'http://127.0.0.1:'+server.address().port,
    projects:{notes:{file,pools:{web:{}}}}};
  await writeFile(dir+'/config',JSON.stringify(cfg));
  for(const heal of [false,true]){
    await writeFile(file,JSON.stringify({project:'notes',defaults:{heal:false},services:{web:{heal}}}));
    await run(process.execPath,script('tick'),dir+'/config');
    assert.equal(changes.length,heal?1:0);
  }
  assert.deepEqual(changes[0],['/v1/cluster/manage/web/c',{createdAt:'1',operation:'wake',minimum:2}]);
  assert.match(await readFile(dir+'/health.html','utf8'),/notes \/ web/);
});

test('dashboard validates the signed target and separates manual checks from installs',async t=>{
  const dir=await scratch(t);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  await writeFile(dir+'/pub',publicKey.export({type:'spki',format:'pem'}));
  const body=Buffer.from(JSON.stringify({target:'tubd',channel:'stable',version:'0.68.0',expires:'2099-01-01'}));
  await writeFile(dir+'/feed',body);
  await writeFile(dir+'/feed.sig',sign(null,body,privateKey));
  const hosts=[{id:'local',project:'controller',enabled:true},{id:'remote',project:'worker',enabled:true}];
  const cfg={id:'local',daemons:{feed:dir+'/feed',publicKey:dir+'/pub',hosts}};
  const box={version:'0.67.0',workers:[{id:'remote',version:'0.67.0'}],
    policy:{automatic:false,channel:'stable',start:1,end:2}};
  let writes=0;
  let report;
  const tick=()=>dashboard({box,cfg,projects:{},dir,safe:true,now:Date.now(),
    run:async (settings,targets,r)=>{
      assert.deepEqual(settings.window,[0,24]);
      assert.equal(r.version,'0.68.0');
      return targets[++writes===1?1:0];
    },send:async payload=>{report=payload}});
  box.pending={id:'a',command:'check',at:Date.now()};
  await tick();
  assert.equal(report.completed,'a');
  assert.equal(report.data.available,'0.68.0');
  assert.equal(writes,0);
  box.pending={id:'b',command:'update',at:Date.now(),version:'0.67.1'};
  await assert.rejects(tick(),/Release changed/);
  assert.equal(writes,0);
  box.pending={id:'c',command:'update',at:Date.now(),version:'0.68.0'};
  await tick();
  assert.equal(report.completed,undefined);
  box.workers[0].version='0.68.0';
  await tick();
  assert.equal(report.completed,'c');
  assert.equal(writes,2);
  assert.equal(report.data.available,undefined);
  await assert.rejects(tick(),/already processed/);
  assert.equal(writes,2);
});
test('owner project overrides respect agent enrollment and signed feeds',()=>{
  const policies={web:{enabled:true,updates:{enabled:true,feeds:{stable:'s',nightly:'n'}}},
    off:{enabled:false,updates:{enabled:false,feeds:{stable:'s'}}}};
  const projects=projectOverrides(policies,{web:'nightly',off:'stable'});
  assert.equal(policies.web.updates.channel,'nightly');
  assert.equal(projects.off,undefined);
  projectOverrides(policies,{web:'manual'});
  assert.equal(policies.web.updates.enabled,false);
});

test('GitHub release redirects stay on approved origins and archive integrity precedes Docker',async t=>{
  const {loadArchive}=await import('./assets.mjs');
  const feed='https://github.com/New-Kringster/shebang-tubs/releases/latest/download/tubd.json';
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  let destination='https://example.com/file';
  let loaded=false;
  globalThis.fetch=async (url,opts)=>{
    assert.equal(opts.redirect,'manual');
    if (url.hostname==='github.com') {
      assert.ok(url.pathname.endsWith('/download/tubd.tar.gz'));
      return Response.redirect(destination,302);
    }
    assert.equal(url.hostname,'release-assets.githubusercontent.com');
    return new Response('abc');
  };
  const docker=async (...args)=>{
    assert.deepEqual(args.slice(0,3),['image','load','--input']);
    assert.equal(await readFile(args[3],'utf8'),'abc');
    loaded=true;
  };
  await assert.rejects(loadArchive(feed,'0'.repeat(64),docker),/download failed/);
  destination='https://release-assets.githubusercontent.com/file';
  await assert.rejects(loadArchive(feed,'0'.repeat(64),docker),/archive mismatch/);
  assert.equal(loaded,false);
  await loadArchive(feed,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',docker);
  assert.equal(loaded,true);
});
