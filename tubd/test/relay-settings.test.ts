import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RelaySettings, usesHostedRelay } from '../src/relay/dashboard.ts';
import { Holds } from '../src/parts/hold.ts';
import { run } from '../src/run.ts';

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

test('the broker keeps its image through a refresh, until apply or --update',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-image-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'.tubd','relay'),bin=path.join(dir,'bin');
  await mkdir(root,{recursive:true});
  await mkdir(bin);
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=relay.example.com',
    '-addext','subjectAltName=DNS:relay.example.com','-keyout','privkey.pem','-out','fullchain.pem'],{cwd:root});
  // Docker as setup.ts, a command of its own, finds it: tubd's image, the broker (absent when empty) and the images here.
  await writeFile(path.join(bin,'docker'),`#!/bin/sh
case "$1 $2" in
  "image inspect") case " $IMAGES " in *" \${5} "*) exit 0;; esac
    echo "\${IMAGE_ERROR:-Error response from daemon: No such image: \$5}" >&2; exit 1;;
esac
case "$*" in
  inspect*-broker-1) [ -n "$BROKER" ] && echo "$BROKER" && exit 0
    echo "\${BROKER_ERROR:-Error response from daemon: No such object: \$4}" >&2; exit 1;;
  inspect*) echo tubd:new;;
esac
`,{mode:0o755});
  const setup=async(args:string[],broker='',images='tubd:old tubd:new',errors:Record<string,string>={})=>{
    await run(process.execPath,[path.join(import.meta.dirname,'../src/relay/setup.ts'),...args],
      {env:{TUBD_DIR:dir,PATH:bin+':'+process.env.PATH,BROKER:broker,IMAGES:images,...errors}});
    return JSON.parse(await readFile(path.join(root,'compose.json'),'utf8')).services.broker.image;
  };
  assert.equal(await setup(['head','relay.example.com','203.0.113.12']),'tubd:new');
  assert.equal(await setup(['refresh'],'true tubd:old'),'tubd:old');
  assert.equal(await setup(['add','home'],'true tubd:old'),'tubd:old');
  assert.equal(await setup(['remove','home'],'true tubd:old'),'tubd:old');
  assert.equal(await setup(['refresh','--update'],'true tubd:old'),'tubd:new');
  assert.equal(await setup(['apply'],'true tubd:old'),'tubd:new');
  assert.equal(await setup(['refresh'],'false tubd:old'),'tubd:new','a stopped broker has nothing to keep');
  const down='Cannot connect to the Docker daemon at unix:///var/run/docker.sock.';
  assert.equal(await setup(['refresh'],'true tubd:old','',{IMAGE_ERROR:down}),'tubd:old','not knowing is no reason to move it');
  const compose=await readFile(path.join(root,'compose.json'),'utf8');
  await assert.rejects(setup(['refresh'],'','',{BROKER_ERROR:down}),/Cannot connect/);
  assert.equal(await readFile(path.join(root,'compose.json'),'utf8'),compose,'the running broker is left alone');

  // Pruned: through the dashboard, as pairing does it, so tubd's log has to say why the broker restarted.
  const env={TUBD_DIR:dir,PATH:bin+':'+process.env.PATH,BROKER:'true tubd:old',IMAGES:'tubd:new'};
  const was=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  t.after(()=>{for(const [k,v] of Object.entries(was)) if(v===undefined) delete process.env[k]; else process.env[k]=v;});
  Object.assign(process.env,env);
  const said=t.mock.method(console,'error',()=>undefined);
  const settings=new RelaySettings(path.join(dir,'.tubd'),{relayName:undefined,portTargets:()=>[],reloadRelay:async()=>{}},()=>undefined);
  await settings.change({kind:'toggle',service:'mqtt',enabled:false});
  assert.equal(JSON.parse(await readFile(path.join(root,'compose.json'),'utf8')).services.broker.image,'tubd:new');
  assert.deepEqual(said.mock.calls.map(c=>c.arguments[0]),['relay broker: tubd:old is no longer on this machine, so it moves to tubd:new']);
});

test('a broker on an older image waits for the owner',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-held-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'relay');
  await mkdir(root);
  await writeFile(path.join(root,'config.json'),JSON.stringify({owner:{name:'head',routes:[]},members:[]}));
  const holds=new Holds(dir);
  let broker='tubd:old', container='', problem='';
  const settings=new RelaySettings(dir,{relayName:undefined,portTargets:()=>[],reloadRelay:async()=>{}},()=>undefined,
    async()=>{},undefined,undefined,{holds,docker:async args=>{
      const name=args.at(-1)!;
      if(!name.endsWith('-broker-1')) return 'tubd:new\n';
      container=name;
      if(problem) throw Error(problem);
      if(!broker) throw Error('Error response from daemon: No such object: '+name);
      return 'true '+broker+'\n';
    }});
  await settings.checkImages();
  assert.match(container,/^relay-[0-9a-f]{12}-broker-1$/);
  const waiting=[{part:'relay',container,from:'tubd:old',to:'tubd:new'}];
  assert.deepEqual(holds.list(),waiting);
  broker='tubd:new';
  await settings.change({kind:'toggle',service:'mqtt',enabled:false});
  assert.deepEqual(holds.list(),[],'looked at again after each change');
  broker='tubd:old';
  await settings.checkImages();
  assert.deepEqual(holds.list(),waiting);
  const said=t.mock.method(console,'error',()=>undefined);
  problem='Cannot connect to the Docker daemon';
  await settings.checkImages();
  assert.deepEqual(holds.list(),waiting,'an error says nothing about the broker');
  assert.match(String(said.mock.calls[0]?.arguments[0]),/Cannot connect/);
  problem='';
  broker='';
  await settings.checkImages();
  assert.deepEqual(holds.list(),[]);
});

test('the relay\'s frps, frpc and TURN keep their images as the broker does',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-images-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bin=path.join(dir,'bin');
  await mkdir(bin);
  // Every relay container that is looked at runs version old of its image.
  await writeFile(path.join(bin,'docker'),`#!/bin/sh
case "$*" in
  "image inspect"*) echo sha256:x;;
  inspect*-broker-1) echo true tubd:old;;
  inspect*-turn-1) echo true coturn/coturn:old;;
  inspect*-ports-home-1) echo true fatedier/frps:old;;
  inspect*-ports-1) echo true fatedier/frpc:old;;
  inspect*) echo tubd:new;;
esac
`,{mode:0o755});
  const setup=async(at:string,args:string[],input?:string)=>{
    const root=path.join(dir,at,'.tubd','relay');
    await run(process.execPath,[path.join(import.meta.dirname,'../src/relay/setup.ts'),...args],
      {env:{TUBD_DIR:path.join(dir,at),PATH:bin+':'+process.env.PATH},...(input?{input}:{})});
    const {services}=JSON.parse(await readFile(path.join(root,'compose.json'),'utf8')) as {services:Record<string,{image:string}>};
    return Object.fromEntries(Object.entries(services).map(([k,v])=>[k,v.image]));
  };
  const root=path.join(dir,'head','.tubd','relay');
  await mkdir(root,{recursive:true});
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=relay.example.com',
    '-addext','subjectAltName=DNS:relay.example.com','-keyout','privkey.pem','-out','fullchain.pem'],{cwd:root});
  await setup('head',['head','relay.example.com','203.0.113.12']);
  const old={broker:'tubd:old',turn:'coturn/coturn:old','ports-home':'fatedier/frps:old'};
  assert.deepEqual(await setup('head',['add','home','7001','tcp:30001:20001']),old);
  assert.deepEqual(await setup('head',['refresh']),old);
  const updated=await setup('head',['refresh','--update']);
  assert.equal(updated.broker,'tubd:new');
  assert.match(updated.turn!,/^coturn\/coturn:\d/);
  assert.match(updated['ports-home']!,/^fatedier\/frps:v\d/);
  assert.deepEqual(await setup('head',['apply']),updated);

  const {members:[member]}=JSON.parse(await readFile(path.join(root,'config.json'),'utf8'));
  await mkdir(path.join(dir,'node','.tubd','relay'),{recursive:true});
  assert.deepEqual(await setup('node',['join','tcp:30001:20001'],JSON.stringify(member)),{ports:'fatedier/frpc:old'});
  assert.match((await setup('node',['refresh','--update'])).ports!,/^fatedier\/frpc:v\d/);
});

test('the relay names every container that waits, who uses it, and moves them all at once',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-reach-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'relay');
  await mkdir(path.join(root,'data'),{recursive:true});
  const save=(name:string,v:unknown)=>writeFile(path.join(root,name),JSON.stringify(v));
  const member={name:'home',host:'relay.example.com',routes:[{type:'tcp',remotePort:30001,localPort:20001}],control:7001};
  const holds=new Holds(dir),commands:string[][]=[];
  let broken=false, unclear='';
  const settings=new RelaySettings(dir,{relayName:undefined,portTargets:()=>[],reloadRelay:async()=>{}},()=>undefined,
    async args=>{commands.push(args);if(broken)throw Error('no space left');},undefined,undefined,{holds,docker:async args=>{
      const name=args.at(-1)!;
      if(unclear && name.endsWith(unclear)) throw Error('Cannot connect to the Docker daemon');
      if(name.endsWith('-broker-1')) return 'true tubd:old\n';
      if(name.endsWith('-turn-1')) return 'true coturn/coturn:old\n';
      if(name.endsWith('-ports-1')) return 'true fatedier/frpc:old\n';
      return 'tubd:new\n';
    }});
  const waiting=()=>holds.list().map(h=>h.from);
  assert.deepEqual(await settings.reach(),{elsewhere:false,apps:false,ports:[]},'no relay');
  await settings.update();
  assert.deepEqual(commands,[]);

  await save('config.json',{owner:{name:'head',routes:[]},members:[]});
  await save('compose.json',{services:{broker:{},turn:{}}});
  await settings.checkImages();
  assert.deepEqual(waiting(),['tubd:old','coturn/coturn:old']);
  await save('compose.json',{services:{broker:{}}});
  await settings.checkImages();
  assert.deepEqual(waiting(),['tubd:old'],'TURN was switched off');

  assert.deepEqual(await settings.reach(),{elsewhere:false,apps:true,ports:[]});
  await save('data/guests.json',{until:0,guests:[{}]});
  assert.equal((await settings.reach()).elsewhere,true,'a friend was let in');
  await rm(path.join(root,'data/guests.json'));
  await save('shared-ports.json',['30002/tcp']);
  assert.equal((await settings.reach()).elsewhere,true,'a friend\'s port');
  await rm(path.join(root,'shared-ports.json'));
  await save('config.json',{owner:{name:'head',routes:[]},members:[member]});
  assert.equal((await settings.reach()).elsewhere,true,'another machine joined');
  await settings.update();
  assert.deepEqual(commands,[['refresh','--update']]);
  broken=true;
  await assert.rejects(settings.update(),/no space left/);

  // A relay moves as a whole, so whoever uses any of it counts, also when one container could not be looked at.
  await save('compose.json',{services:{broker:{},turn:{},'ports-home':{}}});
  t.mock.method(console,'error',()=>undefined);
  unclear='-ports-home-1';
  await settings.checkImages();
  assert.deepEqual(waiting(),['tubd:old','coturn/coturn:old']);
  assert.equal((await settings.reach()).elsewhere,true,'home uses the one that is unclear');
  unclear='';

  await rm(path.join(root,'config.json'));
  await save('node.json',member);
  assert.deepEqual(await settings.reach(),{elsewhere:false,apps:false,ports:[20001]});
});
