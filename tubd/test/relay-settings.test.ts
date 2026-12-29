import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RelaySettings, usesHostedRelay } from '../src/relay/dashboard.ts';

test('relay choices stay owner-controlled and never return private credentials', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'relay-choice-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const root = path.join(dir,'relay');
  await mkdir(root);
  let beta = false, reloads = 0;
  const args: string[][] = [];
  const node = {host:'head.example.com',name:'studio',key:'a'.repeat(43),transport:'b'.repeat(43),
    routes:[{type:'tcp',remotePort:30001,localPort:20001}],control:7001};
  const settings = new RelaySettings(dir,{relayName:'test',portTargets:()=>['notes'],reloadRelay:async()=>{reloads++;}},
    ()=> beta ? {relayPorts:async (_,ports)=>{
      if(ports) assert.deepEqual(ports.map(p=>p.service),['tub-existing:1234','tub-notes:3210']);
      return {ports:[{name:'existing',protocol:'tcp',tub:'existing',service:'tub-existing:1234'}]};
    }} : undefined,async (a,raw)=>{args.push(a); if (raw) await writeFile(path.join(root,'node.json'),raw);});
  await assert.rejects(settings.change({kind:'shebang'}),/beta/);
  await assert.rejects(settings.change({kind:'own',host:node.host,ip:'203.0.113.1'}),/fullchain/);
  await assert.rejects(settings.change({kind:'join'}),/invitation/);
  assert.deepEqual(args,[]);
  const file=path.join(root,'pending.json');
  await writeFile(file,JSON.stringify(node));
  const v=await settings.view();
  assert.ok(!JSON.stringify(v).includes(node.key));
  assert.ok(!JSON.stringify(v).includes(node.transport));
  await writeFile(file,JSON.stringify({...node,control:7002}));
  await assert.rejects(settings.change({kind:'join',approval:v.invitation!.approval}),/invitation/);
  const joined=await settings.change({kind:'join',approval:(await settings.view()).invitation!.approval});
  assert.equal(joined.kind,'join');
  assert.equal(joined.invitation,undefined);
  assert.deepEqual(args,[['join','tcp:30001:20001']]);
  await assert.rejects(settings.change({kind:'member',name:'head'}),/Host a relay/);
  beta=true;
  assert.equal((await settings.change({kind:'shebang'})).kind,'shebang');
  assert.equal(usesHostedRelay(dir),true);
  const mapping={kind:'publish',name:'game',protocol:'udp',port:3210,tub:'notes'};
  await assert.rejects(settings.change({...mapping,tub:'_dashboard'}),/public tub/);
  assert.equal((await settings.view()).hostedPorts,false);
  assert.equal((await settings.change(mapping)).hostedPorts,true);
  assert.equal(reloads,1);
  beta=false;
  await assert.rejects(settings.change(mapping),/beta/);
  await settings.change({kind:'join'});
  assert.equal(usesHostedRelay(dir),false);
});

test('the relay script is tubd\'s own and gets its settings', async t => {
  const tubd = await mkdtemp(path.join(tmpdir(),'relay-script-'));
  const was = process.env.TUBD_DIR;
  process.env.TUBD_DIR = tubd;
  t.after(async () => {
    if (was === undefined) delete process.env.TUBD_DIR;
    else process.env.TUBD_DIR = was;
    await rm(tubd,{recursive:true,force:true});
  });
  const dir = path.join(tubd,'.tubd'), root = path.join(dir,'relay');
  await mkdir(root,{recursive:true});
  await writeFile(path.join(root,'pending.json'),JSON.stringify({host:'head.example.com',name:'studio',key:'a'.repeat(43),transport:'b'.repeat(43),routes:[]}));
  const settings = new RelaySettings(dir,{relayName:'test',portTargets:()=>[],reloadRelay:async()=>{}},()=>undefined);
  await settings.change({kind:'join',approval:(await settings.view()).invitation!.approval});
  assert.equal(JSON.parse(await readFile(path.join(root,'connection.json'),'utf8')).host,'head.example.com');
});

test('service switches survive restart, preserve grants and roll back failed changes', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-flags-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'relay');
  await mkdir(root);
  const grant={name:'studio',host:'relay.example.com',routes:[{type:'tcp',remotePort:30001,localPort:20001}]};
  await writeFile(path.join(root,'config.json'),JSON.stringify({owner:{name:'head',routes:[]},members:[grant]}));
  let fail=false;
  const settings=()=>new RelaySettings(dir,{relayName:undefined,portTargets:()=>[],reloadRelay:async()=>{}},()=>undefined,async args=>{
    assert.deepEqual(args,['refresh']);
    if (fail) throw Error('Docker offline');
  });
  const toggle=(service:string,enabled:boolean)=>settings().change({kind:'toggle',service,enabled});
  assert.deepEqual((await toggle('mqtt',false)).switches,{mqtt:false,turn:true,ports:true});
  await toggle('ports',false);
  assert.deepEqual((await settings().view()).members[0].routes,grant.routes);
  assert.deepEqual((await toggle('mqtt',true)).switches,{mqtt:true,turn:true,ports:false});
  fail=true;
  await assert.rejects(toggle('turn',false),/offline/);
  assert.deepEqual((await settings().view()).switches,{mqtt:true,turn:true,ports:false});
  await assert.rejects(toggle('unknown',true),/Select/);
});

test('disabling public port proxies preserves web addresses',async()=>{
  const {withoutPorts}=await import('../src/relay/switches.ts');
  const web='serverPort = 7000\n[[proxies]]\ntype = "http"\nlocalPort = 80\n';
  const ports='[[proxies]]\ntype = "tcp"\nremotePort = 31001\n[[proxies]]\ntype = "udp"\nremotePort = 32001\n';
  assert.equal(withoutPorts(web+ports),web);
});

test('first setup enables only the requested service, then preserves its configured state when off',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-onboard-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const settings=new RelaySettings(dir,{relayName:undefined,portTargets:()=>[],reloadRelay:async()=>{}},()=>({relayPorts:async()=>({ports:[]})}));
  assert.deepEqual((await settings.view()).configured,[]);
  const setup=await settings.change({kind:'shebang',service:'mqtt'});
  assert.deepEqual(setup.switches,{mqtt:true,turn:false,ports:false});
  assert.deepEqual(setup.configured,['mqtt']);
  const off=await settings.change({kind:'toggle',service:'mqtt',enabled:false});
  assert.deepEqual(off.configured,['mqtt']);
  assert.equal(off.switches.mqtt,false);
  assert.deepEqual((await settings.change({kind:'shebang',service:'turn'})).configured,['mqtt','turn']);
  await assert.rejects(settings.change({kind:'shebang',service:'ports'}),/tubs.dev/);
});

test('relay apps are scoped to provisioned relay tubs, ignore stale revocations and preserve tub files',async t=>{
  const {TubStore}=await import('../src/store.ts');
  const dir=await mkdtemp(path.join(tmpdir(),'relay-access-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const pathToApp=path.join(dir,'tubs','notes');
  await mkdir(pathToApp,{recursive:true});
  await mkdir(path.join(dir,'.tubd'));
  await writeFile(path.join(pathToApp,'tub.yaml'),'name: notes\nrelay: [mqtt, turn]');
  await writeFile(path.join(pathToApp,'.env'),'SHEBANG_APP_KEY=fake\nMQTT_PASSWORD=fake\nSHEBANG_TURN_URL=https://example.org\nKEEP=yes\n');
  await writeFile(path.join(dir,'.tubd','state.json'),JSON.stringify({tubs:{notes:{fixedPorts:[],createdAt:'',shebang:{app:'demo-notes',id:'a1'}}}}));
  const removed:string[]=[];
  const shebang={connected:true,appName:(name:string)=>'demo-'+name,release:async(name:string)=>{removed.push(name);}};
  const store=new TubStore({dir,hostAddress:'localhost',portRange:[20000,20100],shebang:shebang as unknown as import('../src/shebang-services.ts').ShebangServices});
  assert.deepEqual(await store.relayApps(),[{name:'notes',grant:'a1',hosted:true,services:['mqtt','turn']}]);
  await writeFile(path.join(pathToApp,'tub.yaml'),'name: notes\nshebang: [email]');
  await writeFile(path.join(pathToApp,'.env'),'SHEBANG_APP_KEY=fake\nSHEBANG_EMAIL_URL=https://example.org\nKEEP=yes\n');
  assert.deepEqual(await store.relayApps(),[{name:'notes',grant:'a1',hosted:true,services:['email']}]);
  await assert.rejects(store.revokeRelayApp('notes','all','stale'),/changed/);
  await assert.rejects(store.revokeRelayApp('notes','email','a1'),/shared|share/);
  await store.revokeRelayApp('notes','all','a1');
  assert.deepEqual(removed,['notes']);
  assert.deepEqual(await store.relayApps(),[]);
  assert.equal((await (await import('node:fs/promises')).readFile(path.join(pathToApp,'.env'),'utf8')).trim(),'KEEP=yes');
  await writeFile(path.join(pathToApp,'.env'),'SMTP_HOST=mail.example.org\nRESEND_API_KEY=secret\n');
  assert.deepEqual(await store.relayApps(),['SMTP','Resend'].map(provider=>({name:'notes',services:['email'],hosted:false,provider})));
});

test('combined setup configures MQTT and TURN together without enabling port relay',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-onboard-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const settings=new RelaySettings(dir,{relayName:undefined,portTargets:()=>[],reloadRelay:async()=>{}},()=>({relayPorts:async()=>({ports:[]})}));
  const setup=await settings.change({kind:'shebang',service:'broker'});
  assert.deepEqual(setup.configured,['mqtt','turn']);
  assert.deepEqual(setup.switches,{mqtt:true,turn:true,ports:false});
  const off=await settings.change({kind:'toggle',service:'mqtt',enabled:false});
  assert.deepEqual(off.switches,{mqtt:false,turn:true,ports:false});
});
