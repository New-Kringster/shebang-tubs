import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { connectAsync } from 'mqtt';
import { parseMeta } from '../src/meta.ts';
import { guestKey, type Guest } from '../src/relay/client.ts';
import { startRelay } from '../src/relay/server.ts';
import { frp, checkMember, turnConfig } from '../src/relay/setup.ts';

const key = () => randomBytes(32).toString('base64url');
const host = 'relay.example.com';

test('relay services are separate from the hosted provider, and ports require explicit grants', () => {
  assert.deepEqual(parseMeta('name: lab\nrelay: [mqtt, turn]').relay, ['mqtt', 'turn']);
  assert.throws(() => parseMeta('name: lab\nrelay: email'), /mqtt/);
  assert.throws(() => parseMeta('name: lab\nrelay: mqtt\nshebang: turn'), /Choose/);
  const m = { name: 'home', host, key: key(), transport: key(), control: 7001, routes: [{ type: 'udp' as const, remotePort: 40101, localPort: 20001 }] };
  assert.deepEqual(frp(m, true).allowPorts, [{ single: 40101 }]);
  assert.equal(frp(m, false).proxies![0].localIP, '127.0.0.1');
  assert.throws(() => checkMember({ ...m, control: 8883 }));
  assert.throws(() => checkMember({ ...m, routes: [] }));
  const conf = turnConfig(host, '203.0.113.2', key());
  assert.match(conf, /use-auth-secret/);
  assert.match(conf, /denied-peer-ip=169.254/);
});

test('a private head provisions two isolated nodes, MQTT over TLS and WebSockets, and TURN REST credentials', { timeout: 15000 }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tubs-relay-'));
  t.after(() => rmSync(dir, { recursive: true }));
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout','key','-out','cert'], { cwd: dir, stdio: 'ignore' });
  const cert = readFileSync(path.join(dir, 'cert'));
  const nodes = ['home','office'].map(name => ({ name, key: key(), host }));
  const secret = key();
  const signingKey=key(),id='guest-abcdefghijklmnopqrst';
  let policy:Guest[]=[{id,access:'mqtt'}];
  const relay = await startRelay({ nodes, host, secret, signingKey }, new DatabaseSync(':memory:'), { cert, key: readFileSync(path.join(dir, 'key')) }, 0, 0, '127.0.0.1',()=>policy);
  t.after(() => relay.close());
  await Promise.all([once(relay.api, 'listening'), once(relay.mqtt, 'listening')]);
  const api = (relay.api.address() as AddressInfo).port;
  const mqtt = (relay.mqtt.address() as AddressInfo).port;
  function call(token: string, method: string, path: string, data = {}, status = 200): Promise<any> {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: api, ca: cert, method, path, headers: { authorization: 'Bearer ' + token } }, res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => res.statusCode === status ? resolve(JSON.parse(body)) : reject(Error(method + path + ' unexpected status ' + res.statusCode)));
      });
      req.on('error', reject);
      req.end(method === 'DELETE' || method === 'GET' ? undefined : JSON.stringify(data));
    });
  }
  const route = '/v1/apps/chat';
  const uses = ['mqtt','turn'];
  await call(key(), 'PUT', route, { uses }, 403);
  const { env } = await call(nodes[0].key, 'PUT', route, { uses });
  const other = await call(nodes[1].key, 'PUT', route, { uses });
  assert.notEqual(other.env.MQTT_TOPIC_PREFIX, env.MQTT_TOPIC_PREFIX);
  assert.deepEqual((await call(nodes[0].key, 'PUT', route, { uses })).env, env);
  await call(env.SHEBANG_APP_KEY, 'PUT', route, { uses }, 403);
  const turn = '/v1/turn/credentials';
  const { iceServers } = await call(env.SHEBANG_APP_KEY, 'POST', turn, { ttl: 120 });
  assert.equal(iceServers[1].credential, createHmac('sha1', secret).update(iceServers[1].username).digest('base64'));
  assert.ok(Math.abs(Number(iceServers[1].username.split(':')[0]) - Date.now()/1000 - 120) < 2);
  await call(env.SHEBANG_APP_KEY, 'POST', turn, { ttl: -1 }, 400);
  const login = await call(env.SHEBANG_APP_KEY, 'POST', '/v1/mqtt/logins', { topics: ['chat/+'], access: 'read' }, 201);
  const opts = { ca: cert, reconnectPeriod: 0, clientId: 'same-id', connectTimeout: 2500 };
  const pub = await connectAsync('mqtts://127.0.0.1:' + mqtt, { ...opts, username: env.MQTT_USERNAME, password: env.MQTT_PASSWORD });
  t.after(() => pub.end(true));
  const sub = await connectAsync('wss://127.0.0.1:' + api + '/mqtt', { ...opts, wsOptions: { ca: cert }, username: login.username, password: login.password });
  t.after(() => sub.end(true));
  await assert.rejects(sub.subscribeAsync(other.env.MQTT_TOPIC_PREFIX + '#'));
  await assert.rejects(sub.subscribeAsync(env.MQTT_TOPIC_PREFIX + 'chat/#'));
  await sub.subscribeAsync(env.MQTT_TOPIC_PREFIX + 'chat/+');
  const message = new Promise<string>(ok => sub.once('message', (_, data) => ok(data.toString())));
  await pub.publishAsync(env.MQTT_TOPIC_PREFIX + 'chat/one', 'hello');
  assert.equal(await message, 'hello');
  await call(env.SHEBANG_APP_KEY,'GET','/v1/usage',{},403);
  assert.deepEqual((await call(nodes[0].key,'GET','/v1/usage')).apps,
    [{id:env.SHEBANG_APP_ID,clients:2,published:1,issued:1}]);
  assert.deepEqual((await call(nodes[1].key,'GET','/v1/usage')).apps,
    [{id:other.env.SHEBANG_APP_ID,clients:0,published:0,issued:0}]);
  const closed = new Promise<void>(ok => sub.once('close', ok));
  await call(env.SHEBANG_APP_KEY, 'DELETE', '/v1/mqtt/logins/' + login.username);
  await closed;
  await call(nodes[0].key, 'DELETE', route);
  await call(env.SHEBANG_APP_KEY, 'POST', turn, {}, 403);
  await call(other.env.SHEBANG_APP_KEY, 'POST', turn);
  const guest=guestKey(signingKey,id);
  await call(guest,'PUT',route,{uses},403);
  const app=(await call(guest,'PUT',route,{uses:['mqtt']})).env;
  const live=await connectAsync('mqtts://127.0.0.1:'+mqtt,{...opts,username:app.MQTT_USERNAME,password:app.MQTT_PASSWORD});
  t.after(()=>live.end(true));
  const dropped=new Promise<void>(resolve=>live.once('close',resolve));
  policy=[{id,access:'custom',rules:{mqtt:1,turn:1}}];
  await new Promise(resolve=>setTimeout(resolve,1150));
  await assert.rejects(connectAsync('mqtts://127.0.0.1:'+mqtt,{...opts,reconnectPeriod:0,username:app.MQTT_USERNAME,password:app.MQTT_PASSWORD}));
  await call(guest,'PUT',route,{uses});
  await call(app.SHEBANG_APP_KEY,'POST',turn);
  await call(app.SHEBANG_APP_KEY,'POST',turn,{},429);
  assert.equal(relay.usage()[id]?.clients,1);
  assert.equal(relay.usage()[id]?.issued,1);
  policy=[{id,access:'turn'}];
  await dropped;
  await call(app.SHEBANG_APP_KEY,'POST','/v1/mqtt/logins',{},403);
  await call(guest,'PUT',route,{uses:['mqtt']},403);
  await call(guest,'PUT',route,{uses:['turn']});
  await call(app.SHEBANG_APP_KEY,'POST',turn);
  policy=[];
  await new Promise(resolve=>setTimeout(resolve,1200));
  await call(guest,'GET','/v1/usage',{},403);
  await call(app.SHEBANG_APP_KEY,'POST',turn,{},403);
  await call(other.env.SHEBANG_APP_KEY,'POST',turn);
});

test('private MQTT and TURN can be switched off independently', async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'tubs-switch-'));
  t.after(()=>rmSync(dir,{recursive:true}));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout','key','-out','cert'],{cwd:dir,stdio:'ignore'});
  const tls={cert:readFileSync(path.join(dir,'cert')),key:readFileSync(path.join(dir,'key'))};
  const node={host,name:'office',key:key()};
  for (const mqtt of [false,true]) {
    const server=await startRelay({host,secret:key(),signingKey:key(),nodes:[node],mqtt,turn:!mqtt},new DatabaseSync(':memory:'),tls,0,0,'127.0.0.1');
    t.after(()=>server.close());
    await once(server.api,'listening');
    assert.equal(server.mqtt.listening,mqtt);
    const port=(server.api.address() as AddressInfo).port;
    for(const service of ['mqtt','turn']){
      const status=await new Promise<number|undefined>((resolve,reject)=>{
        const req=request({host:'127.0.0.1',port,ca:tls.cert,method:'PUT',path:'/v1/apps/notes',headers:{authorization:'Bearer '+node.key}},res=>{
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error',reject);
        req.end(JSON.stringify({uses:[service]}));
      });
      assert.equal(status,(service==='mqtt')===mqtt?200:409);
    }
  }
});

test('a guest can publish via the owner domain, TCP and UDP only while leased, with per-share caps', {timeout:16000},async t=>{
  const net=await import('node:net'),http=await import('node:http'),udp=await import('node:dgram');
  const {outbound}=await import('../src/relay/forward.ts');
  const dir=mkdtempSync(path.join(tmpdir(),'share-proxy-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','key','-out','cert'],{cwd:dir,stdio:'ignore'});
  const cert=readFileSync(path.join(dir,'cert'));
  const ip='127.0.0.1',signingKey=key(),id='guest-abcdefghijklmnopqrst';
  const tcp=net.createServer(s=>s.pipe(s)),web=http.createServer((req,res)=>res.end('friend '+req.headers.host));
  const echo=udp.createSocket('udp4'),client=udp.createSocket('udp4');
  echo.on('message',(msg,r)=>echo.send(msg,r.port,r.address));
  echo.bind(0,ip);await once(echo,'listening');
  t.after(()=>{tcp.close();web.close();echo.close();client.close();});
  const listen=async (s:import('node:net').Server)=>{
    s.listen(0,ip);await once(s,'listening');return (s.address() as AddressInfo).port;
  };
  const tcpLocal=await listen(tcp),webLocal=await listen(web);
  const b=net.createServer();
  const {webPort}=await import('../src/relay/share-policy.ts');
  // The port follows from the name: one of this run's own, below those the system hands out.
  let n=process.pid;
  while(webPort('n'+n+'.example.com')>=32768) n++;
  const hostname='n'+n+'.example.com', first=webPort(hostname), second=await listen(b);b.close();
  const rules={web:{domain:'example.com',labels:['n'+n],limit:1},ports:{port:second,limit:1,protocol:'tcp' as const}};
  let policy:Guest[]=[{id,access:'custom',rules}];
  const relay=await startRelay({host,signingKey,secret:key(),bindings:['domain:example.com',second+'/tcp',second+'/udp'],nodes:[{name:'home',host,key:key()}]},new DatabaseSync(':memory:'),{cert,key:readFileSync(path.join(dir,'key'))},0,0,ip,()=>policy);
  t.after(()=>relay.close());
  await once(relay.api,'listening');
  const member={name:id,key:guestKey(signingKey,id),host:ip},opts={ca:cert,port:(relay.api.address() as AddressInfo).port};
  const webStop=outbound(member,'web',{host:ip,port:webLocal,hostname,publicPort:0,udp:false},opts);
  const tcpStop=outbound(member,'ports',{host:ip,port:tcpLocal,publicPort:second,udp:false},opts);
  t.after(()=>{webStop();tcpStop();});
  const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));
  await wait(450);
  const content=await new Promise((resolve,reject)=>{
    http.request({host:ip,port:first,headers:{host:hostname},agent:false},res=>res.once('data',d=>resolve(String(d)))).on('error',reject).end();
  });
  assert.equal(content,'friend '+hostname);
  const stream=net.connect(second,ip);
  stream.write('hello');
  assert.equal(String((await once(stream,'data'))[0]),'hello');
  assert.equal(relay.usage()[id]?.ports,1);
  const extra=net.connect(second,ip);
  await once(extra,'close');
  const closed=once(stream,'close');
  policy=[{id,access:'custom',rules:{ports:{port:second,limit:1,protocol:'udp'}}}];
  await closed;
  tcpStop();webStop();
  const udpStop=outbound(member,'ports',{host:ip,port:echo.address().port,publicPort:second,udp:true},opts);
  t.after(udpStop);
  await wait(350);
  client.send('ping',second,ip);
  assert.equal(String((await once(client,'message'))[0]),'ping');
  await assert.rejects(once(net.connect(first,ip),'connect'));
  policy=[];
  // The relay looks once a second.
  let answers=true;
  for(const until=Date.now()+4000;answers&&Date.now()<until;){
    client.send('ping',second,ip);
    answers=await Promise.race([once(client,'message').then(()=>true),wait(300).then(()=>false)]);
    if(answers) await wait(100);
  }
  assert.equal(answers,false,'UDP stops with the lease');
});
