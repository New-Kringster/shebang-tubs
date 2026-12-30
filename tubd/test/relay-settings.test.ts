import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RelaySettings, usesHostedRelay } from '../src/relay/dashboard.ts';
import { Holds } from '../src/parts/hold.ts';
import { RELAY_FILES, RELAY_LABEL, relayHash } from '../src/relay/version.ts';
import { run } from '../src/run.ts';

/** What a stand-in for Docker says, in a file it reads: none of tubd's own environment reaches it. */
const dockerSays=(bin:string,values:Record<string,string>)=>
  writeFile(path.join(bin,'docker.says'),Object.entries(values).map(([k,v])=>`${k}='${v}'\n`).join(''));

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
. "$0.says"
case "$1 $2" in
  "image inspect") case " $IMAGES " in *" \${5} "*) echo sha256:\${5}; exit 0;; esac
    echo "\${IMAGE_ERROR:-Error response from daemon: No such image: \$5}" >&2; exit 1;;
esac
case "$*" in
  inspect*-broker-1) [ -n "$BROKER" ] && echo "$BROKER" && exit 0
    echo "\${BROKER_ERROR:-Error response from daemon: No such object: \$4}" >&2; exit 1;;
  inspect*) echo tubd:new;;
esac
`,{mode:0o755});
  const setup=async(args:string[],broker='',images='tubd:old tubd:new',errors:Record<string,string>={})=>{
    await dockerSays(bin,{BROKER:broker,IMAGES:images,...errors});
    await run(process.execPath,[path.join(import.meta.dirname,'../src/relay/setup.ts'),...args],
      {env:{TUBD_DIR:dir,PATH:bin+':'+process.env.PATH}});
    return JSON.parse(await readFile(path.join(root,'compose.json'),'utf8')).services.broker.image;
  };
  assert.equal(await setup(['head','relay.example.com','203.0.113.12']),'tubd:new');
  assert.equal(await setup(['refresh'],'true tubd:old sha256:tubd:old config'),'tubd:old');
  assert.equal(await setup(['add','home'],'true tubd:old sha256:tubd:old config'),'tubd:old');
  assert.equal(await setup(['remove','home'],'true tubd:old sha256:tubd:old config'),'tubd:old');
  assert.equal(await setup(['refresh','--update'],'true tubd:old sha256:tubd:old config'),'tubd:new');
  assert.equal(await setup(['apply'],'true tubd:old sha256:tubd:old config'),'tubd:new');
  assert.equal(await setup(['refresh'],'false tubd:old sha256:tubd:old config'),'tubd:new','a stopped broker has nothing to keep');
  const down='Cannot connect to the Docker daemon at unix:///var/run/docker.sock.';
  assert.equal(await setup(['refresh'],'true tubd:old sha256:tubd:old config','',{IMAGE_ERROR:down}),'tubd:old','not knowing is no reason to move it');
  const compose=await readFile(path.join(root,'compose.json'),'utf8');
  await assert.rejects(setup(['refresh'],'','',{BROKER_ERROR:down}),/Cannot connect/);
  assert.equal(await readFile(path.join(root,'compose.json'),'utf8'),compose,'the running broker is left alone');

  // Pruned: through the dashboard, as pairing does it, so tubd's log has to say why the broker restarted.
  await dockerSays(bin,{BROKER:'true tubd:old sha256:tubd:old config',IMAGES:'tubd:new'});
  const env={TUBD_DIR:dir,PATH:bin+':'+process.env.PATH};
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
  const own=await relayHash();
  const waiting=[{part:'relay',container,from:'tubd:old',to:own}];
  assert.deepEqual(holds.list(),waiting);
  broker='tubd:old sha256:x config '+own;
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
  // A source build gives every version the same name.
  broker='tubd:new sha256:x config another';
  await settings.checkImages();
  assert.deepEqual(holds.list(),[{...waiting[0]!,from:'tubd:new'}]);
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
  inspect*-broker-1) echo true tubd:old sha256:x;;
  inspect*-turn-1) echo true coturn/coturn:old sha256:x;;
  inspect*-ports-home-1) echo true fatedier/frps:old sha256:x;;
  inspect*-ports-1) echo true fatedier/frpc:old sha256:x;;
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
  await holds.approve('relay',[]);
  await settings.checkImages();
  await settings.update();
  assert.deepEqual(commands,[['refresh','--update',await relayHash()]]);
  await holds.done('relay');
  await settings.checkImages();
  await settings.update();
  assert.deepEqual(commands.at(-1),['refresh'],'nothing was agreed to: it may only put back what is missing');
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

test('the version of the relay is that of its own files and of Node, not of tubd',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-version-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const file of RELAY_FILES) await cp(path.join(import.meta.dirname,'..',file),path.join(dir,file));
  const own=await relayHash();
  assert.match(own,/^[0-9a-f]{64}$/);
  assert.equal(await relayHash(dir),own);
  // Its TLS is Node's, so a fix there is one of the relay.
  assert.equal(await relayHash(dir,process.version),own);
  assert.notEqual(await relayHash(dir,'v22.0.0'),own,'another Node');
  const lock=path.join(dir,'package-lock.json'), was=await readFile(lock,'utf8');
  const change=(fn:(v:any)=>void)=>{const v=JSON.parse(was);fn(v);return writeFile(lock,JSON.stringify(v));};
  await change(v=>{v.version=v.packages[''].version='99.0.0';});
  assert.equal(await relayHash(dir),own,'a new tubd with the same relay');
  await change(v=>{v.packages['node_modules/ws'].version='99.0.0';});
  assert.notEqual(await relayHash(dir),own,'a dependency');
  await writeFile(lock,was);
  for(const file of RELAY_FILES.filter(f=>f.endsWith('.ts'))){
    const text=await readFile(path.join(dir,file),'utf8');
    await writeFile(path.join(dir,file),text+'//');
    assert.notEqual(await relayHash(dir),own,file);
    await writeFile(path.join(dir,file),text);
  }
  assert.equal(await relayHash(dir),own);
});

test('a relay container moves only for a change of its own version or settings',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'relay-moves-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'.tubd','relay'),bin=path.join(dir,'bin'),log=path.join(dir,'log');
  await mkdir(root,{recursive:true});
  await mkdir(bin);
  await run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=relay.example.com',
    '-addext','subjectAltName=DNS:relay.example.com','-keyout','privkey.pem','-out','fullchain.pem'],{cwd:root});
  // The broker is what $BROKER says; TURN is up to date. Every image name is the image $NOW by now.
  await writeFile(path.join(bin,'docker'),`#!/bin/sh
. "$0.says"
case "$*" in
  "image inspect"*) echo "$NOW";;
  # A missing label reads so, unless the format asks first.
  *"{{index"*-broker-1) echo "$BROKER" | sed 's/ $/ <no value>/';;
  inspect*-broker-1) echo "$BROKER";;
  inspect*-turn-1) echo "true coturn/coturn:4.7 sha256:turn turnconfig";;
  inspect*) echo tubd:new;;
  compose*"config --hash"*) echo "broker same";;
  compose*) shift 5; echo "$*" >> "$LOG";;
esac
`,{mode:0o755});
  const setup=async(args:string[],broker:string,now='sha256:was')=>{
    await writeFile(log,'');
    await dockerSays(bin,{BROKER:broker,NOW:now,LOG:log});
    await run(process.execPath,[path.join(import.meta.dirname,'../src/relay/setup.ts'),...args],
      {env:{TUBD_DIR:dir,PATH:bin+':'+process.env.PATH}});
    const {image,labels}=JSON.parse(await readFile(path.join(root,'compose.json'),'utf8')).services.broker;
    const up=(await readFile(log,'utf8')).split('\n').find(l=>l.startsWith('up '))!;
    return {image,label:labels[RELAY_LABEL],left:/ 60 turn$/.test(up)};
  };
  const own=await relayHash();
  const moved={image:'tubd:new',label:own,left:false};
  assert.deepEqual(await setup(['head','relay.example.com','203.0.113.12'],''),moved);
  // Nothing of the relay changed in this release.
  const same='true tubd:old sha256:was same '+own;
  assert.deepEqual(await setup(['refresh'],same),{image:'tubd:old',label:own,left:false});
  assert.deepEqual(await setup(['refresh','--update'],same),{image:'tubd:old',label:own,left:false},'also while the rest of the relay moves');
  assert.deepEqual(await setup(['apply'],same),moved);
  // From before the label: it gets none, which alone would replace it.
  const before='true tubd:old sha256:was same ';
  assert.deepEqual(await setup(['refresh'],before),{image:'tubd:old',label:undefined,left:false});
  // Another version, whatever its image is called.
  for(const name of ['tubd:old','tubd:new']){
    const older=`true ${name} sha256:was same another`;
    assert.deepEqual(await setup(['refresh'],older),{image:name,label:'another',left:false});
    assert.deepEqual(await setup(['refresh','--update','coturn/coturn:5'],older),{image:name,label:'another',left:false},'agreed to another one');
    assert.deepEqual(await setup(['refresh','--update',own],older),moved);
    assert.deepEqual(await setup(['refresh','--update'],older),moved);
  }
  // A source build took the name: Compose would replace the broker for it, so it isn't asked to.
  for(const [broker,label] of [[same,own],[before,undefined],['true tubd:old sha256:was same another','another']] as const)
    assert.deepEqual(await setup(['refresh'],broker,'sha256:built'),{image:'tubd:old',label,left:true});
  // It has to be replaced for its settings, so then it moves.
  assert.deepEqual(await setup(['refresh'],before.replace('same','changed'),'sha256:built'),moved);
});
