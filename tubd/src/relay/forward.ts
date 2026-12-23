// A friend opens authenticated outbound channels. Only the friend's dashboard
// selects a destination. The head never sends it a hostname or local port.
import { createServer, connect, type Socket } from 'node:net';
import { createSocket } from 'node:dgram';
import { webPort, webNames } from './share-policy.ts';
import { WebSocket, createWebSocketStream } from 'ws';
import type { Connection, Guest } from './client.ts';

export type Channel='web'|'ports';
export type Destination={host:string;port:number;udp:boolean;publicPort:number;hostname?:string};
type Identity={id:string;channel:Channel;hostname?:string};
function bridge(socket:Socket,ws:WebSocket) {
  const stream=createWebSocketStream(ws);
  const close=()=>{socket.destroy();ws.terminate();};
  socket.on('error',close).on('close',close).setTimeout(120000,close);
  stream.on('error',close).on('close',close);
  socket.pipe(stream).pipe(socket);
}

// Each public socket takes one waiting channel. Consumed and idle channels
// are both closed when a policy changes, including when its lease expires.
function listener(port:number,limit:number,protocol:'web'|'tcp'|'udp',bind:string) {
  const idle=new Set<WebSocket>(), active=new Set<WebSocket>();
  const take=()=>{
    if(active.size>=limit) return;
    const ws=idle.values().next().value;
    if(!ws || ws.readyState!==WebSocket.OPEN) return;
    idle.delete(ws);
    active.add(ws);
    ws.send('open');
    return ws;
  };
  const accept=(socket:Socket)=>{
    const ws=take();
    if(!ws) return socket.destroy();
    bridge(socket,ws);
  };
  let stop:()=>void;
  if(protocol==='udp'){
    const socket=createSocket('udp4');
    const clients=new Map<string,{ws:WebSocket;expiry:NodeJS.Timeout}>();
    socket.on('message',(data,remote)=>{
      const key=remote.address+':'+remote.port;
      let peer=clients.get(key);
      if(!peer) {
        const ws=take();
        if(!ws) return;
        const expiry=setTimeout(()=>ws.terminate(),30000);
        peer={ws,expiry};
        clients.set(key,peer);
        ws.on('close',()=>{clearTimeout(expiry);clients.delete(key);});
        ws.on('message',msg=>{
          if(Buffer.isBuffer(msg) && msg.length<=65507 && active.has(ws))
            socket.send(msg,remote.port,remote.address,()=>{});
        });
      }
      peer.expiry.refresh();
      if(peer.ws.bufferedAmount<1048576) peer.ws.send(data);
    });
    socket.on('error',err=>console.error('Guest UDP listener',port,err.message)).bind(port,bind);
    stop=()=>socket.close();
  }else{
    const server=createServer(accept);
    server.maxConnections=limit;
    server.on('error',err=>console.error('Guest listener',port,err.message)).listen(port,bind);
    stop=()=>server.close();
  }
  return {
    count:()=>active.size,
    add(ws:WebSocket) {
      if(idle.size>=4) return ws.terminate();
      idle.add(ws);
      ws.on('error',()=>ws.terminate()).on('close',()=>{idle.delete(ws);active.delete(ws);});
    },
    close(){
      for(const ws of [...idle,...active]) ws.terminate();
      active.clear();idle.clear();stop();
    }
  };
}

export function ingress(bind:string,bindings:string[]){
  const running=new Map<string,{stamp:string;listener:ReturnType<typeof listener>}>();
  return {
    update(guests:Guest[]){
      const want=new Map<string,{port:number;limit:number;protocol:'web'|'tcp'|'udp'}>();
      for(const g of guests) {
        const ports=g.rules?.ports, web=g.rules?.web;
        if(ports && bindings.includes(ports.port+'/'+ports.protocol))want.set(g.id+'/ports',ports);
        if(web) for(const host of webNames(web)) if(bindings.includes('domain:'+web.domain)||bindings.includes('web:'+host))
          want.set(g.id+'/web/'+host,{port:webPort(host),limit:web.limit,protocol:'web'});
      }
      for(const [key,entry] of running) if(entry.stamp!==JSON.stringify(want.get(key))){
        entry.listener.close(); running.delete(key);
      }
      for(const [key,r] of want) if(!running.has(key))
        running.set(key,{stamp:JSON.stringify(r),listener:listener(r.port,r.limit,r.protocol,bind)});
    },
    usage(id:string){
      let web=0;
      for(const [key,value] of running) if(key.startsWith(id+'/web/'))web+=value.listener.count();
      return {web,ports:running.get(id+'/ports')?.listener.count()??0};
    },
    add({id,channel,hostname}:Identity,ws:WebSocket){
      const entry=running.get(id+'/'+channel+(hostname?'/'+hostname:''));
      if(entry) entry.listener.add(ws);
      else ws.terminate();
    }
  };
}

export function outbound(member:Connection,channel:Channel,target:Destination,options?:{ca:Buffer;port:number}){
  const all=new Set<WebSocket>();
  let stopped=false;
  function start(){
    if(stopped) return;
    const ws=new WebSocket('wss://'+member.host+':'+(options?.port??8443)+'/share/'+channel,{
      headers:{authorization:'Bearer '+member.key,'x-share-binding':target.hostname??target.publicPort+'/'+(target.udp?'udp':'tcp')},ca:options?.ca,handshakeTimeout:8000,maxPayload:1048576,perMessageDeflate:false
    });
    all.add(ws);
    let used=false,alive=true;
    const timer=setInterval(()=>{
      if(!alive) return ws.terminate();
      if(ws.readyState===WebSocket.OPEN){alive=false;ws.ping();}
    },20000);
    ws.on('pong',()=>{alive=true;});
    ws.on('error',()=>ws.terminate()).on('close',()=>{
      all.delete(ws);clearInterval(timer);
      if(!used && !stopped) setTimeout(start,5000).unref();
    });
    ws.once('message',(message,binary)=>{
      if(stopped || binary || message.toString()!=='open' || all.size>504) return ws.terminate();
      used=true;
      start();
      if(!target.udp) return bridge(connect(target.port,target.host),ws);
      const socket=createSocket('udp4');
      socket.on('error',()=>ws.terminate());
      ws.on('close',()=>socket.close());
      socket.on('message',data=>{if(ws.bufferedAmount<1048576)ws.send(data);});
      const pending:Buffer[]=[];
      let ready=false;
      socket.connect(target.port,target.host,()=>{
        ready=true;
        for(const msg of pending.splice(0))socket.send(msg,()=>{});
      });
      ws.on('message',data=>{
        if(!Buffer.isBuffer(data)||data.length>65507)return;
        if(ready)socket.send(data,()=>{});
        else if(pending.length<8) pending.push(data);
      });
    });
  }
  for(let i=0;i<3;i++) start();
  return ()=>{stopped=true; for(const ws of all) ws.terminate();};
}
