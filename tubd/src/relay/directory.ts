import { createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes } from 'node:crypto';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from '../errors.ts';
import { peerProfile } from '../instance.ts';
import { checkMember } from './setup.ts';

type Request = { guest?:string; automatic?:boolean; id:string; node:string; publicKey:string };
type Peer={direct?:boolean;id:string;name:string;host:string;profile?:{icon?:string;color?:string;iconUrl?:string}};
type Listing = {
  id:string;
  connect?:boolean;
  code?:string; addressId?:string;
  shares?:{rules?:import('./share-policy.ts').ShareRules;id:string;access:string;name?:string;avatar?:string;expires:number;connected?:number;online:boolean}[];
  shared?:{rules?:import('./share-policy.ts').ShareRules;id:string;name:string;avatar?:string;access:string;host:string};
  instances?:(Omit<Peer,'host'> & {host?:string;mesh?:string})[];
  heads:Peer[]; meshHeads?:Peer[];
  requests:Request[];
  pending?: {guest?:string;automatic?:boolean;id:string;head:string;host:string;sealed?:string};
};
type Saved = {connect?:boolean;service?:string;sub:string; key:string; privateKey?:string; publicKey?:string};
type Member = Parameters<typeof checkMember>[0];
const label = (id:string) => ({oaepHash:'sha256',oaepLabel:Buffer.from(id)});
const nodeName = (id:string) => 'tubs-'+id.slice(2);

export class InstanceDirectory {
  private file:string;
  describe:()=>Promise<{mesh?:string;profile?:import('../instance.ts').InstanceSettings['profile']}> = async()=>({});
  private listening=false;
  /** How long pressing Connect waits for a head without Shebang Connect. */
  patience=45_000;
  private lastPicture='';
  // Reuse the normal directory heartbeat. Never start a remote sync on dashboard polls.
  private portraits?: { sub: string; until: number; peers: Pick<Peer, 'id' | 'name' | 'profile'>[] };

  profiles() {
    const cache = this.portraits;
    return cache && cache.sub === this.owner() && cache.until > Date.now() ? cache.peers : [];
  }
  private owner:()=>string|undefined;
  private name:()=>string;
  private url:string;
  private chain:Promise<unknown> = Promise.resolve();

  constructor(dir:string, owner:()=>string|undefined, name:()=>string, url='https://services.shebang.pro') {
    this.file=path.join(dir,'directory.json');
    this.owner=owner;
    this.name=name;
    this.url=url+'/v1/tubs/instances';
  }

  private serial<T>(fn:()=>Promise<T>) {
    const next=this.chain.then(fn,fn);
    this.chain=next.then(()=>{},()=>{});
    return next;
  }

  private async install(name:string,host:string,request:string,sealed:string,data:Saved,join:(raw:string)=>Promise<void>) {
    if (!data.privateKey) throw new TubError(409,'Missing instance key.');
    const [key,transport]=privateDecrypt({key:data.privateKey,...label(request)},Buffer.from(sealed,'base64')).toString().split('.');
    const member={host,name,key,transport,routes:[]};
    checkMember(member);
    await join(JSON.stringify(member));
  }

  private async save(data:Saved) {
    await writeFile(this.file+'.new',JSON.stringify(data),{mode:0o600});
    await rename(this.file+'.new',this.file);
  }

  private async call(key:string, body:Record<string,unknown>):Promise<Listing> {
    const {mesh,profile}=await this.describe();
    const picture=peerProfile(profile);
    const stamp=body.host||mesh||body.enabled||this.listening ? (profile && 'revision' in profile ? profile.revision : JSON.stringify(picture??null)) : '';
    const sendPicture=stamp!==this.lastPicture || body.op==='register' || body.op==='connect';
    const res=await fetch(this.url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({name:this.name(),mesh,...body,...(sendPicture?{profile:stamp ? picture??null : null}:{})})});
    if (!res.ok && body.op==='claim') throw new TubError(409,'Check the code, expiry and whether the other head is online.');
    if (res.status===401 && body.op==='sync') throw new TubError(401,'Sign in with Shebang again.');
    if (!res.ok) throw new TubError(409,res.status===401?'Sign in with Shebang again.':'Could not update your instances. Refresh and try again.');
    this.lastPicture=stamp;
    return await res.json() as Listing;
  }

  private async saved() {
    let data:Saved;
    try { data=JSON.parse(await readFile(this.file,'utf8')); }
    catch(e) { if ((e as NodeJS.ErrnoException).code==='ENOENT') return; throw e; }
    if (data.sub===this.owner()) return data;
    this.listening=false;
    await rm(this.file,{force:true});
    await this.call(data.key,{op:'forget'}).catch(()=>{});
  }

  register(sub:string, token:string, host?:string) {
    return this.serial(async()=>{
      const existing=await this.saved();
      const data=existing ?? {sub,key:'tub_'+randomBytes(32).toString('base64url')};
      if (this.owner()!==sub) return;
      // Keep the OAuth token local when the existing device key still works.
      if (existing && await this.call(data.key,{op:'sync',host}).catch(()=>undefined)) return;
      await this.call(token,{op:'register',key:data.key,host});
      await this.save(data);
    });
  }

  private async poll(key:string,request?:string) {
    const res=await fetch(this.url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({op:'poll',request})});
    if (!res.ok) throw new TubError(409,'Check Shebang Connect on both instances.');
    return await res.json() as {address?:{peer:string;domain:string;id:string;label:string};accepted?:boolean;webHosts?:string[];work?:string;sealed?:string;guests?:import('./client.ts').Guest[]};
  }

  async addressResult(host:string,task:{peer:string;id:string},accepted:boolean){
    return this.serial(async()=>{
      const data=await this.saved();
      if(data?.connect)await this.call(data.key,{op:'addressResult',host,request:task.id,peer:task.peer,accepted});
    });
  }
  async address(peer:string,domain:string,label:string,remove:boolean){
    return this.serial(async()=>{
      const data=await this.saved();
      if(!data?.connect)throw new TubError(409,'Enable Shebang Connect first.');
      const result=await this.call(data.key,{op:remove?'deleteAddress':'addAddress',domain,label,peer})
        .catch(()=>{throw new TubError(409,'Check the address, available slots and head connection.');});
      if(remove)return;
      if(result.addressId) for(let i=0;i<16;i++){
        await new Promise(r=>setTimeout(r,1000));
        const reply=await this.poll(data.key,result.addressId);
        if(reply.accepted===true)return;
        if(reply.accepted===false)throw new TubError(409,'The head could not serve this name. Choose another subdomain.');
      }
      throw new TubError(409,'The head has not confirmed the address yet. Refresh in a moment.');
    });
  }

  async nextPair() {
    if (!this.listening) return;
    return this.serial(async()=>{
      const data=await this.saved();
      if (data?.connect) return this.poll(data.key);
    });
  }

  sync(host?:string) {
    return this.serial(async()=>{
      const data=await this.saved();
      if (!data) return;
      const list=await this.call(data.key,{op:'sync',host}).catch(err=>{
        if (err instanceof TubError && err.status===401) return undefined;
        throw err;
      });
      if (!list) { this.listening=false; this.portraits=undefined; return; }
      // A head can appear in all three lists. Different IDs with the same name
      // stay separate so the dashboard can decline an ambiguous match.
      const peers = new Map([...list.heads, ...list.meshHeads ?? [], ...list.instances ?? []].map(p => [p.id, p]));
      this.portraits = { sub: data.sub, until: Date.now() + 300_000,
        peers: [...peers.values()].map(({id, name, profile}) => ({id, name, profile})) };
      this.listening=!!(host && data.connect && list.connect);
      return {shares:list.shares,shared:list.shared,connect:!!(data.connect && list.connect),heads:list.heads, meshHeads:list.meshHeads??[], asked:list.requests.filter(r=>!r.automatic && !r.guest).map(r=>r.id),
        pending:list.pending && !list.pending.automatic ? {id:list.pending.id,host:list.pending.host,ready:!!list.pending.sealed,service:data.service}:undefined};
    });
  }

  /** Takes the key a head sealed for this machine. */
  private async accept(id:string,data:Saved,call:(body:Record<string,unknown>)=>Promise<Listing>,join:(raw:string)=>Promise<void>) {
    const list=await call({op:'sync'}), p=list.pending;
    if (!p?.sealed || p.automatic || p.guest || p.id!==id || data.sub!==this.owner()) throw new TubError(409,'Refresh your heads.');
    await this.install(nodeName(list.id),p.host,p.id,p.sealed,data,join);
    await call({op:'cancel'}).catch(()=>{});
  }

  change(b:Record<string,unknown>, host:string|undefined, add:(name:string,guest?:string)=>Promise<Member>, join:(raw:string)=>Promise<void>) {
    return this.serial(async()=>{
      const data=await this.saved();
      // An unlinked owner still needs to remove the no-longer-valid local guest key.
      if (!data && b.kind==='leave') return;
      if (!data) throw new TubError(409,'Sign in with Shebang first.');
      const call=(body:Record<string,unknown>)=>this.call(data.key,{host,...body});
      if (b.kind==='connect') {
        if (typeof b.enabled!=='boolean') throw new TubError(400,'Choose a Connect setting.');
        const list=await call({op:'connect',enabled:b.enabled});
        if (list.connect!==b.enabled) throw new TubError(409,'Update Shebang Services first.');
        this.portraits=undefined;
        data.connect=b.enabled;
        await this.save(data);
        this.listening=!!host && b.enabled;
        return;
      }
      if (['invite','access','revoke','leave'].includes(String(b.kind))) {
        if (!data.connect && b.kind!=='leave') throw new TubError(409,'Enable Shebang Connect first.');
        const result=await call({op:b.kind,peer:b.peer,access:b.access,rules:b.rules});
        return result.code;
      }
      if (b.kind==='pair' || b.kind==='claim') {
        if (b.kind==='claim' && !data.connect) throw new TubError(409,'Enable Shebang Connect first.');
        const head=b.kind==='pair' ? (await call({op:'sync'})).heads.find(h=>h.id===b.peer && h.host===b.host) : undefined;
        if (b.kind==='pair' && (!head || host)) throw new TubError(409,'Refresh your heads.');
        // The quick exchange needs Connect on both. Without it the head answers on its next check.
        const op=head && !(head.direct && data.connect) ? 'request' : b.kind;
        if (!data.publicKey) {
          const keys=generateKeyPairSync('rsa',{modulusLength:2048});
          data.privateKey=keys.privateKey.export({type:'pkcs8',format:'pem'}).toString();
          data.publicKey=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
          await this.save(data);
        }
        const code=typeof b.code==='string'?b.code.toLowerCase().replace(/[- ]/g,''):undefined;
        if (b.kind==='claim' && !/^[a-z2-7]{26}$/.test(code??'')) throw new TubError(400,'Enter a complete Connect code.');
        if (op==='request') {
          data.service=typeof b.service==='string'?b.service:undefined;
          await this.save(data);
        }
        const list=await call({op,code,head:b.peer,expected:b.host,publicKey:data.publicKey});
        if (op==='request') {
          const until=Date.now()+this.patience;
          while (Date.now()<until) {
            await new Promise(resolve=>setTimeout(resolve,Math.min(3000,this.patience)));
            const p=(await call({op:'sync'}).catch(()=>undefined))?.pending;
            if (p?.sealed) { await this.accept(p.id,data,call,join); return; }
          }
          // Still asked for: RelaySettings finishes it when the head answers.
          return;
        }
        const p=list.pending;
        if (!p?.automatic || host || (b.kind==='claim' ? !p.guest : p.guest || p.head!==b.peer || p.host!==b.host)) throw new TubError(409,'Refresh your heads.');
        try {
          const until=Date.now()+45000;
          while (Date.now()<until) {
            await new Promise(resolve=>setTimeout(resolve,1000));
            const {sealed}=await this.poll(data.key,p.id);
            if (data.sub!==this.owner()) throw new TubError(409,'Account changed.');
            if (sealed) {
              await this.install(p.guest??nodeName(list.id),p.host,p.id,sealed,data,join);
              if (p.guest) await call({op:'connected',peer:p.guest});
              return;
            }
          }
          throw new TubError(409,'The head did not respond. Check Shebang Connect there and retry.');
        } finally { await call({op:'cancel'}).catch(()=>{}); }
      } else if (b.kind==='cancel') {
        await call({op:b.kind,request:b.peer});
      } else {
        if (b.kind==='auto') {
          const list=await call({op:'sync'});
          const r=list.requests.find(r=>r.id===b.peer);
          // Shebang only lists requests from this account, or from a guest holding a code. A guest needs Connect.
          if (!host || !r || (r.guest && !r.automatic) || (r.automatic && (!data.connect || !list.connect)) || !/^i_[a-z2-7]{20}$/.test(r.node)) throw new TubError(409,'Refresh the requests on this head.');
          const member=await add(nodeName(r.node),r.guest);
          if (member.host!==host || member.routes.length || member.control) throw new TubError(409,'Only nodes without port grants can join automatically.');
          const sealed=publicEncrypt({key:createPublicKey({key:Buffer.from(r.publicKey,'base64'),format:'der',type:'spki'}),...label(r.id)},
            Buffer.from(member.key+'.'+member.transport)).toString('base64');
          if (data.sub!==this.owner()) throw new TubError(409,'Account changed.');
          await call({op:'approve',request:r.id,sealed});
        } else {
          if (host) throw new TubError(409,'Refresh your heads.');
          await this.accept(String(b.peer),data,call,join);
        }
      }
    });
  }
}
