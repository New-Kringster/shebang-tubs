// Relay settings use the owner permission group. Certificates and the node invitation stay on the
// owner’s host. Only the public route list and an approval digest reach the UI.
import { addressLabel, webPort, webNames, shareBindings, shareRules, type ShareRules } from './share-policy.ts';
import { outbound, type Channel } from './forward.ts';
import { guestId, guestKey, type Guest } from './client.ts';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { relaySwitches } from './switches.ts';
import { rename, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import path from 'node:path';
import { TubError } from '../errors.ts';
import { run } from '../run.ts';
import { tubAlias, type Edge } from '../edge.ts';
import type { ShebangServices } from '../shebang-services.ts';
import type { Holds } from '../parts/hold.ts';
import { checkMember, RELAY_NOTE, relayImage, relayProject } from './setup.ts';

type Member = Parameters<typeof checkMember>[0];
type Cmd = (args: string[], input?: string) => Promise<void>;
type Images = {holds: Holds; docker?: (args: string[]) => Promise<string>};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const memberView = ({ name, host, routes, control }: Member) => ({
  name, host, control, routes: routes.map(({ type, remotePort, localPort }) => ({ type, remotePort, localPort })),
});
const spec = (r: Member['routes'][number]) => [r.type,r.remotePort,r.localPort].join(':');
const hostedFile = (dir: string) => path.join(dir,'relay','use-shebang');
export const usesHostedRelay = (dir: string) => existsSync(hostedFile(dir));

// Coturn's aggregate gauge has no account dimension. Query its loopback
// console from inside its own container and return only guest identifiers.
export const turnSessionQuery=String.raw`
set -eu
password=$(sed -n 's/^cli-password=//p' /turn.conf)
test -n "$password"
exec 3<>/dev/tcp/127.0.0.1/5766
printf '%s\n' "$password" >&3
sleep .08
echo ps >&3
while IFS= read -r line <&3; do
  if [[ $line =~ user\ \<[0-9]+:(guest-[a-z2-7]{20}): ]]; then echo "$line" | cut -d: -f2; fi
  if [[ $line == *"Total sessions:"* ]]; then exit 0; fi
done
exit 1
`;
type ShareUsage={clients:number;published:number;issued:number;turn?:number;ports:number;web:number};

export class RelaySettings {
  private root: string;
  private busy = false;
  private dir: string;
  private edge: Pick<Edge,'relayName'|'portTargets'|'reloadRelay'> & Partial<Pick<Edge,'shareTargets'|'shareDomains'|'setSharedHosts'|'friendProvider'|'friendTargets'|'friendAssignments'|'refreshFriend'>>;
  private hosted: () => Pick<ShebangServices,'relayPorts'> | undefined;
  private command: Cmd;
  private images?: Images;
  private allowed: (id:string)=>boolean;
  private directory?: import('./directory.ts').InstanceDirectory;

  private async headHost() {
    const text = await this.file('config.json');
    return text ? (JSON.parse(text) as {owner:Member}).owner.host : undefined;
  }

  register(sub:string, token:string) {
    if (this.directory) void this.headHost().then(host=>this.directory?.register(sub,token,host)).catch(()=>{});
  }

  private pipes=new Map<string,{stamp:string;stop:()=>void}>();
  private async forwards():Promise<Partial<Record<string,{hostname?:string;tub:string;port:number;peer:string;udp:boolean;publicPort:number}>>> {
    return JSON.parse(await this.file('forward.json')??'{}');
  }
  private async refreshForwards() {
    const saved=await this.forwards();
    const node=JSON.parse(await this.file('node.json')??'null') as Member|null;
    const targets=this.edge.shareTargets?.()??[];
    const portsOn=relaySwitches(this.root).ports;
    const managed=new Map((this.edge.friendTargets?.()??[]).map(r=>['web:'+r.hostname,r]));
    for(const [slot,r] of managed)saved[slot]={...r,publicPort:0,udp:false};
    for(const slot of new Set([...Object.keys(saved),...this.pipes.keys()])){
      const key:Channel=slot==='ports'?'ports':'web';
      const row=saved[slot], current=this.pipes.get(slot);
      const valid=(key==='ports'?portsOn:!!row?.hostname) && node && row && node.name===row.peer && guestId.test(node.name) &&
        (managed.has(slot)||targets.some(t=>t.tub===row.tub && (key==='ports'||t.port===row.port)));
      const stamp=JSON.stringify([row,node?.name,node?.host]);
      if(valid && current?.stamp===stamp) continue;
      current?.stop();
      this.pipes.delete(slot);
      if(valid) this.pipes.set(slot,{stamp,stop:outbound(node,key,{host:managed.get(slot)?.host??tubAlias(row.tub),port:row.port,udp:row.udp,publicPort:row.publicPort,hostname:row.hostname})});
    }
  }

  private async prepareShares(rules:(ShareRules|undefined)[],force:boolean) {
    return this.applyBindings(shareBindings(rules),force);
  }
  private async applyBindings(entries:string[],force:boolean) {
    const file=path.join(this.root,'shared-ports.json');
    const old=await this.file('shared-ports.json')??'[]';
    const next=JSON.stringify(entries);
    if(old===next && !force) return;
    const fixed=(value:string)=>(JSON.parse(value) as string[]).filter(b=>!b.startsWith('web:')).sort().join(',');
    const restart=force||fixed(old)!==fixed(next);
    const apply=async(text:string)=>{
      const hosts=(JSON.parse(text) as string[]).filter(b=>b.startsWith('web:')).map(b=>b.slice(4));
      await this.edge.setSharedHosts?.(hosts);
      await writeFile(file+'.tmp',text,{mode:0o600});
      await rename(file+'.tmp',file);
      if(restart)await this.command(['refresh']);
    };
    const restore=()=>apply(old);
    try { await apply(next); } catch(err){ await restore().catch(()=>{});throw err; }
    return restore;
  }

  private polling=false;
  private lastGuests='';
  private guestWrite=0;
  private async lease(guests:Guest[]) {
    const list=JSON.stringify(guests);
    if (this.lastGuests===list && (!guests.length || this.guestWrite>Date.now()-15000)) return;
    const file=path.join(this.root,'data','guests.json');
    if (guests.length) {
      await mkdir(path.dirname(file),{recursive:true,mode:0o700});
      const tmp=file+'.'+randomBytes(8).toString('hex');
      await writeFile(tmp,JSON.stringify({until:Date.now()+45000,guests}),{mode:0o600});
      await rename(tmp,file);
    } else await rm(file,{force:true});
    this.lastGuests=list;
    this.guestWrite=Date.now();
  }
  async pollConnect() {
    if (this.busy || this.polling) return;
    this.polling=true;
    try {
      await this.refreshForwards();
      const head=await this.headHost();
      if (Date.now()-this.checked>=(head?30_000:this.joining?10_000:Infinity)) await this.settle(head).catch(()=>{});
      const result=await this.directory?.nextPair();
      if (this.busy) return;
      await this.lease(result?.guests??[]);
      if(result?.webHosts){
        // The directory may retire permissions, never add local DNS names.
        const entries:string[]=JSON.parse(await this.file('shared-ports.json')??'[]');
        const kept=entries.filter(b=>!b.startsWith('web:')||result.webHosts!.includes(b.slice(4)));
        if(kept.length!==entries.length&&!this.busy){
          this.busy=true;
          try { await this.applyBindings(kept,false); } finally { this.busy=false; }
        }
      }
      if(result?.address && !this.busy && this.directory){
        this.busy=true;
        try {
          const task=result.address, host=await this.headHost();
          if(!host)return;
          const entries:string[]=JSON.parse(await this.file('shared-ports.json')??'[]');
          let accepted=false;
          try{
            const name=addressLabel(task.label,task.domain)+'.'+task.domain;
            if(!entries.includes('domain:'+task.domain)||entries.includes('web:'+name) ||
              entries.some(b=>b===webPort(name)+'/tcp'||b.startsWith('web:')&&webPort(b.slice(4))===webPort(name)))throw Error();
            await this.applyBindings([...entries,'web:'+name].sort(),false);
            accepted=true;
          }catch{ /* no DNS or local route details go to the friend */ }
          await this.directory.addressResult(host,task,accepted);
        } finally {this.busy=false;}
      }
      if (result?.work) await this.change({kind:'auto',peer:result.work});
    } finally { this.polling=false; }
  }

  // Machines on one account join without anyone approving. With Connect on at both ends pollConnect
  // does it at once. This does it for the rest, so nothing waits for a person at either end.
  private joining=false;
  private checked=0;
  private tries=new Map<string,number>();
  private async settle(host:string|undefined) {
    this.checked=Date.now();
    const list=await this.directory?.sync(host);
    this.joining=!host && !!list?.pending;
    if (this.busy) return;
    const ready=list?.pending;
    if (!host) {
      if (ready?.ready) await this.once(ready.id,{kind:'accept',peer:ready.id,service:ready.service});
    } else for (const id of list?.asked ?? []) await this.once(id,{kind:'auto',peer:id});
  }
  /** Adding a node can restart the broker, so one that keeps failing is left alone. */
  private async once(id:string,change:Record<string,unknown>) {
    const n=this.tries.get(id)??0;
    if (n>=3) return;
    if (this.tries.size>200) this.tries.clear();
    this.tries.set(id,n+1);
    await this.change(change).catch(()=>{});
  }

  heartbeat() {
    if (this.directory) void this.headHost().then(host=>this.settle(host)).catch(()=>{});
  }

  constructor(dir: string, edge: RelaySettings['edge'], hosted: RelaySettings['hosted'], command?: Cmd, directory?: RelaySettings["directory"], allowed: (id:string)=>boolean = () => true, images?: Images) {
    this.images = images;
    this.allowed = allowed;
    this.directory = directory;
    this.dir = dir;
    this.root = path.join(dir,'relay');
    if(directory)edge.friendProvider={
      read:async()=>{
        const member=JSON.parse(await this.file('node.json')??'null') as Member|null;
        if(!member||!guestId.test(member.name))return;
        const shared=(await directory.sync())?.shared,web=shared?.rules?.web;
        if(!shared||shared.id!==member.name||!web)return;
        return {domain:web.domain,peer:member.name,labels:web.labels,max:web.max??web.labels.length,name:shared.name,avatar:shared.avatar};
      },
      change:async(peer,domain,label,remove)=>{
        const rows=await this.forwards();
        if(rows['web:'+label+'.'+domain])throw new TubError(409,'Stop the existing share in Sharing first.');
        await directory.address(peer,domain,label,remove);
      },
      update:()=>this.refreshForwards()
    };
    this.edge = edge;
    this.hosted = hosted;
    const setup = command ?? (async (args: string[], input?: string) => {
      try {
        // tubd's own script, so it gets tubd's settings.
        const out = await run(process.execPath,[path.join(import.meta.dirname,'setup.ts'), ...args],{input,env:process.env,mergeStderr:true});
        for (const line of out.split('\n')) if (line.startsWith(RELAY_NOTE)) console.error(line);
      } catch {
        throw new TubError(409,'Relay setup failed. Check the TLS certificate, Docker and port availability, then retry.');
      }
    });
    this.command = async (args, input) => {
      try { await setup(args, input); }
      finally { await this.checkImages(); }
    };
  }

  /** Names each of the relay's containers in the holds while it runs an older version than this tubd wants. */
  async checkImages() {
    if (!this.images) return;
    const {holds,docker=(args:string[])=>run('docker',args)}=this.images;
    try {
      const compose=JSON.parse(await this.file('compose.json')??'{}') as {services?:object};
      const gone=new Set(holds.list().filter(h=>h.part==='relay').map(h=>h.container));
      for(const service of new Set(['broker',...Object.keys(compose.services??{})])){
        const {container,wanted,hash,found}=await relayImage(this.root,service,docker);
        holds.pick('relay',container,found,wanted,hash);
        gone.delete(container);
      }
      for(const container of gone)holds.pick('relay',container,undefined,'');
    } catch(err){ console.error('relay images not checked: '+(err as Error).message); }
  }

  /**
   * Who uses the relay's containers: nodes, guests and friends' addresses
   * elsewhere, the apps here that the broker and TURN serve, and the host
   * ports a joined relay forwards to.
   */
  async reach() {
    const cfg=JSON.parse(await this.file('config.json')??'null') as {members:Member[]}|null;
    const node=JSON.parse(await this.file('node.json')??'null') as Member|null;
    const guests=JSON.parse(await this.file('data/guests.json')??'{}') as {guests?:Guest[]};
    const shares=JSON.parse(await this.file('shared-ports.json')??'[]') as string[];
    return {
      elsewhere:!!cfg && (cfg.members.length>0||!!guests.guests?.length||shares.length>0),
      apps:!!cfg && !usesHostedRelay(this.dir),
      ports:node?.routes.map(r=>r.localPort)??[],
    };
  }

  /** Moves the relay's containers to the versions the holds let through. */
  async update() {
    if (this.busy) throw new TubError(409,'Another relay change is in progress.');
    this.busy=true;
    try {
      const to=this.images?.holds.allowed('relay')??[];
      if (await this.file('config.json')||await this.file('node.json')) await this.command(['refresh',...(to.length?['--update',...to]:[])]);
    } finally { this.busy=false; }
  }

  private async file(name: string) {
    try { return await readFile(path.join(this.root,name),'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }

  private async shareUsage(turn:boolean){
    const snapshot=JSON.parse(await this.file('data/usage.json')??'{}') as {at:number;stats:Record<string,ShareUsage>};
    if(!snapshot.at||Date.now()-snapshot.at>15000)return {};
    if(turn && Object.keys(snapshot.stats).length){
      const project=relayProject(this.root);
      const ids=await run('docker',['exec',project+'-turn-1','timeout','3','bash','-c',turnSessionQuery]).catch(()=>undefined);
      if(ids!==undefined){
        const active=ids.trim().split('\n');
        for(const [id,stat] of Object.entries(snapshot.stats))stat.turn=active.filter(i=>i===id).length;
      }
    }
    return snapshot.stats;
  }

  async view(discover=true) {
    const head = await this.file('config.json');
    const node = await this.file('node.json');
    const cfg = head ? JSON.parse(head) as { owner: Member; members: Member[]; ip: string } : undefined;
    const privateKind = cfg ? 'own' : node ? 'join' : undefined;
    const member = cfg?.owner ?? (node ? JSON.parse(node) as Member : undefined);
    const beta = !!this.hosted();
    const pending = await this.file('pending.json');
    let invitation;
    if (pending) {
      try {
        const m = JSON.parse(pending) as Member;
        checkMember(m);
        invitation = { ...memberView(m), approval: digest(pending) };
      } catch { throw new TubError(400,'Invalid relay/pending.json. Export a fresh invitation from the head.'); }
    }
    const switches=relaySwitches(this.root,!!privateKind || usesHostedRelay(this.dir),!!this.edge.relayName || !!member?.routes.length || !!cfg?.members.some(m=>m.routes.length));
    const saved=await this.file('configured.json');
    const configured:string[]=saved ? JSON.parse(saved) : [
      ...(privateKind || usesHostedRelay(this.dir) ? ['mqtt','turn'] : []),
      ...(member?.routes.length || cfg?.members.some(m=>m.routes.length) ? ['ports'] : []),
    ];
    return {
      managed:this.edge.friendAssignments?.()??{},
      usage:discover&&cfg?await this.shareUsage(switches.turn).catch(()=>({})):undefined,
      configured,switches,shareDomains:this.edge.shareDomains??[],forwards:await this.forwards(),shareTargets:this.edge.shareTargets?.()??[],
      // Hosted ports can coexist with a private MQTT / TURN head.
      hostedPorts:!!(beta && this.edge.relayName && configured.includes('ports') &&
        (!privateKind || existsSync(path.join(this.root,'hosted-ports')))),
      directory: discover && this.directory ? await this.directory.sync(cfg?.owner.host).catch(()=>({unavailable:true})) : undefined,
      kind: usesHostedRelay(this.dir) ? 'shebang' : privateKind, privateKind, beta,
      member: member && memberView(member), ip: cfg?.ip, members: cfg?.members.map(memberView) ?? [],
      tls: ['fullchain.pem','privkey.pem'].every(f => existsSync(path.join(this.root,f))),
      invitation, relayName: beta ? this.edge.relayName : undefined,
      targets: beta ? this.edge.portTargets() : [],
    };
  }

  async ports() {
    const svc = this.hosted();
    if (!svc) throw new TubError(403,'Shebang relay requires a connected beta account.');
    const name = this.edge.relayName;
    if (!name) throw new TubError(409,'Connect a tubs.dev address in Web addresses first.');
    return (await svc.relayPorts(name)).ports;
  }

  async change(b: Record<string,unknown>) {
    if (this.busy) throw new TubError(409,'Another relay change is in progress.');
    this.busy = true;
    let reset: (()=>Promise<void>)|undefined;
    try {
      const state = await this.view(false);
      const { kind } = b;
      let code:string|undefined;
      const hosted = hostedFile(this.dir);
      await mkdir(this.root,{recursive:true,mode:0o700});
      const setup=b.service;
      if ((kind === 'shebang' || (kind === 'toggle' && b.enabled && (setup === 'ports' ? state.hostedPorts : state.kind === 'shebang'))) &&
          typeof setup === 'string' && setup!=='broker' && !this.allowed(setup)) throw new TubError(409,'Enable this service in Shebang services first.');
      if (kind === 'publish' && !this.allowed('ports')) throw new TubError(409,'Turn on Port relay in Shebang services first.');
      const combined=setup==='broker';
      if(kind==='shebang' && combined && !this.allowed('mqtt') && !this.allowed('turn'))
        throw new TubError(409,'Enable MQTT or TURN in Shebang services first.');
      const initial=(combined || setup==='mqtt'||setup==='turn'||setup==='ports') &&
        (kind==='own'||kind==='join'||kind==='accept'||kind==='pair'||kind==='shebang') && (combined ? !state.configured.includes('turn') || !state.configured.includes('mqtt') : !state.configured.includes(setup));
      if (initial) {
        if (kind==='shebang' && setup==='ports' && !state.relayName) throw new TubError(409,'Connect a tubs.dev address first.');
        const file=path.join(this.root,'switches.json');
        const old=await this.file('switches.json');
        reset=async()=>{ if(old===undefined) await rm(file,{force:true}); else await writeFile(file,old,{mode:0o600}); };
        await writeFile(file,JSON.stringify(combined?{...state.switches,mqtt:state.configured.includes('mqtt')?state.switches.mqtt:kind!=='shebang'||this.allowed('mqtt'),turn:state.configured.includes('turn')?state.switches.turn:kind!=='shebang'||this.allowed('turn')}:{...state.switches,[setup]:true}),{mode:0o600});
      }
      if(typeof b.hostname==='string' && this.edge.friendAssignments?.()[b.hostname])
        throw new TubError(409,'Manage this address in the tub’s Services tab.');
      if(kind==='addAddress'||kind==='deleteAddress'){
        const member=state.member;
        if(!this.directory||!member||!guestId.test(member.name)||b.peer!==member.name||typeof b.hostname!=='string')
          throw new TubError(409,'Refresh your shared head.');
        const [label,...suffix]=b.hostname.split('.'),domain=suffix.join('.');
        try{addressLabel(label,domain);}catch{throw new TubError(400,'Enter a valid subdomain.');}
        await this.directory.address(member.name,domain,label!,kind==='deleteAddress');
        if(kind==='deleteAddress'){
          const rows=state.forwards;
          delete rows['web:'+b.hostname];
          const file=path.join(this.root,'forward.json');
          await writeFile(file+'.new',JSON.stringify(rows),{mode:0o600});
          await rename(file+'.new',file);
          await this.refreshForwards();
        }
      } else if(kind==='forward'){
        const key=b.channel;
        if(key!=='web'&&key!=='ports') throw new TubError(400,'Select web or port relay.');
        const member=state.member;
        if(!member || !guestId.test(member.name) || b.peer!==member.name) throw new TubError(409,'Refresh your shared head.');
        const rows=state.forwards;
        const hostname=key==='web'&&typeof b.hostname==='string'?b.hostname:undefined;
        const slot=key==='ports'?'ports':'web:'+hostname;
        if(b.tub==='') delete rows[slot];
        else {
          const grant=(await this.directory?.sync())?.shared;
          const target=state.shareTargets.find(t=>t.tub===b.tub);
          if(!grant || grant.id!==member.name || !grant.rules?.[key] || !target) throw new TubError(409,'Choose a public tub and a shared service.');
          if(key==='ports' && !state.switches.ports){
            if(state.configured.includes('ports')) throw new TubError(409,'Turn on Port relay first.');
          }
          if(key==='web'&&(!hostname||!webNames(grant.rules.web).includes(hostname)))throw new TubError(403,'Choose a shared address.');
          const port=key==='web'?target.port:b.port;
          if(typeof port!=='number'||!Number.isInteger(port)||port<1||port>65535) throw new TubError(400,'Choose a container port.');
          if(key==='ports' && !state.switches.ports){
            await writeFile(path.join(this.root,'switches.json'),JSON.stringify({...state.switches,ports:true}),{mode:0o600});
            await writeFile(path.join(this.root,'configured.json'),JSON.stringify([...state.configured,'ports']),{mode:0o600});
          }
          rows[slot]={hostname,peer:member.name,tub:target.tub,port,publicPort:key==='ports'?grant.rules.ports!.port:0,udp:key==='ports'&&grant.rules.ports?.protocol==='udp'};
        }
        const file=path.join(this.root,'forward.json');
        await writeFile(file+'.new',JSON.stringify(rows),{mode:0o600});
        await rename(file+'.new',file);
        await this.refreshForwards();
      } else if (kind==='unmap') {
        const joining=state.privateKind==='join';
        const m=joining ? state.member : state.members.find(x=>x.name===b.name);
        if(!m || m.name!==b.name || !m.routes.some(r=>spec(r)===b.routes)) throw new TubError(409,'Refresh the port list.');
        const rest=m.routes.filter(r=>spec(r)!==b.routes);
        if(joining){
          const raw=JSON.parse((await this.file('node.json'))!) as Member;
          raw.routes=rest;
          if(!rest.length) delete raw.control;
          await this.command(['join',...rest.map(spec)],JSON.stringify(raw));
        }else await this.command(['add',m.name,...(rest.length?[String(m.control),...rest.map(spec)]:[])]);
      } else if (kind==='toggle') {
        const {service,enabled}=b;
        if ((service!=='mqtt' && service!=='turn' && service!=='ports') || typeof enabled!=='boolean')
          throw new TubError(400,'Select a relay service and an on or off state.');
        const file=path.join(this.root,'switches.json');
        const prev=await this.file('switches.json');
        const save=async (text:string)=>{
          await writeFile(file+'.new',text,{mode:0o600});
          await rename(file+'.new',file);
        };
        const apply=async()=>{
          if (state.privateKind==='own' || (state.privateKind==='join' && service==='ports')) await this.command(['refresh']);
          if (service==='ports') await this.refreshForwards();
          if (service==='ports' && this.edge.relayName) await this.edge.reloadRelay();
        };
        await save(JSON.stringify({...state.switches,[service]:enabled}));
        try { await apply(); }
        catch (err) {
          if (prev===undefined) await rm(file,{force:true}); else await save(prev);
          await apply().catch(()=>{});
          throw err;
        }
      } else if (typeof kind==='string' && ['accept','cancel','connect','pair','auto','invite','access','revoke','claim','leave'].includes(kind)) {
        if (!this.directory) throw new TubError(409,'Instance discovery is unavailable.');
        if ((kind==='claim' || kind==='pair' || kind==='accept') && state.privateKind) throw new TubError(409,'Retire the current relay first.');
        if (kind==='invite'||kind==='access'||kind==='revoke') {
          if (state.privateKind!=='own') throw new TubError(409,'Set up a private relay head first.');
          const list=await this.directory.sync(state.member?.host);
          if (!list?.connect) throw new TubError(409,'Enable Shebang Connect first.');
          const policies=(list.shares??[]).filter(g=>kind==='invite'||g.id!==b.peer).map(g=>g.rules);
          try {
            if(b.rules && kind!=='revoke') {
              const rules=shareRules(b.rules,kind==='access'?list.shares?.find(g=>g.id===b.peer)?.rules:undefined);
              if(rules.web && !state.shareDomains.includes(rules.web.domain))throw Error('Choose a connected domain.');
              policies.push(rules);
            }
            shareBindings(policies);
          } catch(e){ throw new TubError(400,(e as Error).message); }
          const config=JSON.parse(await this.file('head.json')??'{}');
          if(kind!=='revoke') reset=await this.prepareShares(policies,config.sharing!==4);
        }
        if (kind==='leave' && (state.privateKind!=='join' || !state.member || !guestId.test(state.member.name) ||
            b.peer!==state.member.name || state.member.routes.length)) throw new TubError(409,'Check the shared relay first.');
        code=await this.directory.change(b,state.privateKind==='own' ? state.member?.host : undefined,async (name,guest)=>{
          if (guest) {
            if (kind!=='auto' || state.privateKind!=='own') throw new TubError(409,'Invalid guest request.');
            const cfg=JSON.parse((await this.file('config.json'))!);
            return {name:guest,host:cfg.owner.host,key:guestKey(cfg.signingKey,guest),transport:randomBytes(32).toString('base64url'),routes:[]};
          }
          if (kind==='auto' && state.privateKind==='own' && state.members.some(m=>m.name===name)) {
            // Retry a lost delivery without resetting any previously granted ports.
            const cfg=JSON.parse((await this.file('config.json'))!) as {members:Member[]};
            return cfg.members.find(m=>m.name===name)!;
          }
          if (state.privateKind!=='own' || state.members.some(m=>m.name===name)) throw new TubError(409,'Check the existing node on this head first.');
          await this.command(['add',name]);
          const config=JSON.parse((await this.file('config.json'))!) as {members:Member[]};
          const member=config.members.find(m=>m.name===name);
          if (!member) throw new TubError(409,'The relay did not create the node.');
          return member;
        },async raw=>{
          await this.command(['join'],raw);
          if (setup!=='ports') await rm(hosted,{force:true});
        });
        if(kind==='invite'||kind==='access') reset=undefined;
        if(kind==='pair' && !await this.file('node.json')) {
          await reset?.();
          reset=undefined;
          this.joining=true;
          return await this.view();
        }
        if(kind==='claim'){
          const rules=(await this.directory.sync())?.shared;
          const granted=rules?.rules;
          const switches={mqtt:!!granted?.mqtt||rules?.access==='both'||rules?.access==='mqtt',
            turn:!!granted?.turn||rules?.access==='both'||rules?.access==='turn',ports:state.configured.includes('ports')?state.switches.ports:!!granted?.ports};
          await writeFile(path.join(this.root,'switches.json'),JSON.stringify(switches),{mode:0o600});
          await writeFile(path.join(this.root,'configured.json'),JSON.stringify(['mqtt','turn',...(switches.ports||state.configured.includes('ports')?['ports']:[])]),{mode:0o600});
        }
        if (kind==='leave') {
          for(const file of ['connection.json','node.json','forward.json']) await rm(path.join(this.root,file),{force:true});
        }
        if(kind==='connect' && !b.enabled) await rm(path.join(this.root,'forward.json'),{force:true});
        if(kind==='leave'||(kind==='connect' && !b.enabled)) await this.refreshForwards();
        if (kind==='connect' && !b.enabled) {
          await this.lease([]);
          if(state.privateKind==='own') await this.prepareShares([],false);
        }
        if (kind==='access' || kind==='revoke') {
          const latest=await this.directory.nextPair();
          await this.lease(latest?.guests??[]);
          if(kind==='revoke') {
            const list=await this.directory.sync(state.member?.host);
            if(list) await this.prepareShares((list.shares??[]).map(g=>g.rules),false);
          }
        }
      } else if (kind === 'shebang') {
        if (!state.beta) throw new TubError(403,'Shebang relay requires a connected beta account.');
        if (setup==='ports') await this.edge.reloadRelay();
        else await writeFile(hosted,'enabled\n',{mode:0o600});
      } else if (kind === 'own' || kind === 'join') {
        if (state.privateKind && state.privateKind !== kind) throw new TubError(409,'Retire the current private relay before replacing it.');
        if (kind === 'own' && !state.privateKind) {
          if (typeof b.host !== 'string' || !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(b.host) || typeof b.ip !== 'string' || !isIPv4(b.ip))
            throw new TubError(400,'Enter the relay DNS name and public IPv4 address.');
          if (!state.tls) throw new TubError(409,'Install fullchain.pem and privkey.pem under .tubd/relay first.');
          await this.command(['head',b.host,b.ip]);
        } else if (kind === 'join' && (!state.privateKind || b.approval)) {
          const raw = await this.file('pending.json');
          if (!raw || !state.invitation || digest(raw) !== b.approval) throw new TubError(409,'Refresh and approve the current invitation and its ports.');
          await this.command(['join',...state.invitation.routes.map(spec)],raw);
          if ((await this.file('pending.json')) === raw) await rm(path.join(this.root,'pending.json'));
        } else await this.command(['apply']);
        if (setup!=='ports') await rm(hosted,{force:true});
      } else if (kind === 'member' || kind === 'remove') {
        if (state.privateKind !== 'own') throw new TubError(409,'Host a relay first.');
        const name = b.name;
        if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/.test(name) || name === 'head' || guestId.test(name)) throw new TubError(400,'Choose a valid node name.');
        const old = state.members.find(m => m.name === name);
        if (kind === 'remove') {
          if (!old) throw new TubError(404,'No such node.');
          await this.command(['remove',name]);
        } else {
          const args = ['add',name];
          if (b.control || b.routes) {
            if (typeof b.control !== 'string' || !/^\d{1,5}$/.test(b.control) || typeof b.routes !== 'string' || !/^(?:tcp|udp):\d{1,5}:\d{1,5}(?:\s+(?:tcp|udp):\d{1,5}:\d{1,5}){0,31}$/.test(b.routes))
              throw new TubError(400,'Enter a control port and tcp:public:local or udp:public:local mappings.');
            args.push(b.control,...b.routes.split(/\s+/));
          }
          if (old && !b.replace) throw new TubError(409,'This node exists. Edit its mappings instead.');
          await this.command(args);
        }
      } else if (kind === 'publish' || kind === 'unpublish') {
        const svc = this.hosted();
        if (!svc || !state.relayName) throw new TubError(403,'Connect the Shebang beta relay first.');
        const { name, protocol, tub, port } = b;
        if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(name) || (protocol !== 'tcp' && protocol !== 'udp')) throw new TubError(400,'Invalid port name or protocol.');
        const old = await this.ports();
        const next = old.filter(p => p.name !== name || p.protocol !== protocol);
        if (kind === 'publish') {
          if (!state.switches.ports) throw new TubError(409,'Turn on Port relay first.');
          if (old.length !== next.length) throw new TubError(409,'That mapping exists. Remove it before changing the destination.');
          if (typeof tub !== 'string' || !state.targets.includes(tub) || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new TubError(400,'Choose a public tub and valid container port.');
          next.push({name,protocol,tub,service:tubAlias(tub)+':'+port});
        }
        await svc.relayPorts(state.relayName,next);
        await this.edge.reloadRelay();
      } else throw new TubError(400,'Unknown relay setting.');
      if (initial) {
        await writeFile(path.join(this.root,'configured.json'),JSON.stringify([...new Set([...state.configured,...(combined?['mqtt','turn']:[setup])])]),{mode:0o600});
        reset=undefined;
      }
      if ((kind==='shebang' && setup==='ports') || kind==='publish')
        await writeFile(path.join(this.root,'hosted-ports'),'enabled\n',{mode:0o600});
      if(kind==='leave'||kind==='claim'||kind==='addAddress'||kind==='deleteAddress')await this.edge.refreshFriend?.().catch(()=>{});
      return {...await this.view(),...(code?{code}:{})};
    } catch(err) {
      await reset?.();
      throw err;
    } finally { this.busy = false; }
  }
}
