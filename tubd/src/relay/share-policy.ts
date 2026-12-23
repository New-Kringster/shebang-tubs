import { createHash } from 'node:crypto';

// Only used inside the owner's Docker network. Never publish this port.
export function webPort(host:string) {
  return 12000+createHash('sha256').update(host).digest().readUInt32BE()%48000;
}
export function webNames(web?:ShareRules['web']) {
  return (web?.labels??[]).map(label=>label+'.'+web!.domain);
}
// One Connect grant per friend. Only selected services have limits.
export type ShareRules = {
  mqtt?: number; turn?: number;
  web?: {domain:string; max?:number; labels:string[]; limit:number};
  ports?: {port:number; limit:number; protocol:'tcp'|'udp'};
};
export function shareRules(value:unknown, previous?:ShareRules):ShareRules {
  const number=(n:unknown,max:number,min=1)=>{
    if(typeof n!=='number'||!Number.isInteger(n)||n<min||n>max) throw Error('Invalid service limit or public port.');
    return n;
  };
  const obj=(v:unknown)=>{
    if(!v || typeof v!=='object'||Array.isArray(v)) throw Error('Invalid share settings.');
    return v as Record<string,unknown>;
  };
  const rules:ShareRules={}, input=obj(value);
  if (Object.keys(input).some(k=>!['web','mqtt','turn','ports'].includes(k))) throw Error('Unknown service.');
  if(input.mqtt!==undefined) rules.mqtt=number(input.mqtt,1000);
  if(input.turn!==undefined) rules.turn=number(input.turn,10000);
  if(input.web!==undefined) {
    const {domain,max}=obj(input.web);
    if(typeof domain!=='string'||domain.length>253||!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))
      throw Error('Choose a connected domain.');
    const prior=previous?.web?.domain===domain?previous.web:undefined;
    const labels=prior?.labels??[];
    const quota=number(max,50);
    if(quota<labels.length) throw Error('Remove unused addresses before reducing this limit.');
    rules.web={domain,labels,max:quota,limit:prior?.limit??20};
  }
  if(input.ports!==undefined){
    const row=obj(input.ports), port=number(row.port,65535,1024), limit=number(row.limit,500);
    if(port>65535 || [3478,7070,7071,8443,8883,51820].includes(port) || (port>=49160 && port<=49259))
      throw Error('Choose another public port. This port is reserved.');
    if(row.protocol!=='tcp' && row.protocol!=='udp') throw Error('Choose TCP or UDP.');
    rules.ports={port,limit,protocol:row.protocol};
  }
  if(!Object.keys(rules).length) throw Error('Select at least one service.');
  return rules;
}
export function shareBindings(rows:(ShareRules|undefined)[]) {
  const used=new Set<string>(), entries:string[]=[];
  for (const r of rows) {
    if(r?.web?.max && !entries.includes('domain:'+r.web.domain))entries.push('domain:'+r.web.domain);
    for(const host of webNames(r?.web)){
      const socket=webPort(host)+'/tcp';
      if(used.has(socket))throw Error('Address conflict. Choose another subdomain.');
      used.add(socket);
      entries.push('web:'+host);
    }
    if(r?.ports){
      const socket=r.ports.port+'/'+r.ports.protocol;
      if(used.has(socket))throw Error('That port is already shared. Choose a different one.');
      used.add(socket);entries.push(socket);
    }
  }
  return entries.sort();
}

export function addressLabel(value:unknown,domain:string){
  if(typeof value!=='string'||value.length+domain.length>252||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value))
    throw Error('Enter a valid subdomain.');
  return value;
}
