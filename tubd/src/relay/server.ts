import { webNames } from './share-policy.ts';
// Separate process in the tubd image. No Docker socket or access to tubd state.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { createServer } from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { createServer as tlsServer } from 'node:tls';
import { Aedes, type Client } from 'aedes';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { TUB_NAME } from '../tub-name.ts';
import { guestId, guestKey, type Guest, validate, type Connection } from './client.ts';

import { ingress } from './forward.ts';

export interface Head {
  bindings?:string[];
  sharePorts?:boolean;
  mqtt?: boolean;
  turn?: boolean;
  host: string;
  secret: string;
  signingKey: string;
  nodes: Connection[];
}

type App = { id: string; node: string; mqtt: number; turn: number };
type Login = { node:string; username: string; app: string; expires: number; filters: string[]; write: boolean };
const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(32).toString('base64url');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const prefix = (app: string) => 'apps/' + app + '/';

function permits(login: Login, topic: string, subscribe = false) {
  if (login.expires <= now() || !topic.startsWith(prefix(login.app))) return false;
  const levels = topic.slice(prefix(login.app).length).split('/');
  // A subscription must be a subset of its grant. A single-level wildcard
  // can cover another +, never a multi-level #.
  return login.filters.some(filter => {
    const granted = filter.split('/');
    for (const [i, part] of granted.entries()) {
      if (part === '#') return true;
      if (levels[i] === undefined || (subscribe && levels[i] === '#') || (part !== '+' && part !== levels[i])) return false;
    }
    return levels.length === granted.length;
  });
}

class Invalid extends Error {}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 8192) throw new Invalid();
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Invalid();
  return data;
}

export async function startRelay(head: Head, db: DatabaseSync, tls: { cert: Buffer; key: Buffer }, port = 8443, mqttPort = 8883, bind = '0.0.0.0', readGuests?:()=>Guest[]) {
  if (![head.secret, head.signingKey].every(k => typeof k === 'string' && /^[\w-]{43}$/.test(k))) throw Error('Missing relay keys');
  const nodes = new Map<string, string>();
  for (const c of head.nodes) {
    validate(c);
    if (c.host !== head.host || nodes.has(hash(c.key))) throw Error('Invalid relay member');
    nodes.set(hash(c.key), c.name);
  }
  // Keep app signing independent of the shared TURN REST secret.
  const sign = (s: string) => createHmac('sha256', head.signingKey).update(s).digest('base64url');
  const active = new Set(nodes.values());
  if (!active.size || active.size !== nodes.size) throw Error('Expected unique relay members');
  db.exec(`
    CREATE TABLE IF NOT EXISTS apps (id TEXT PRIMARY KEY, node TEXT, tub TEXT, token TEXT UNIQUE, mqtt INTEGER, turn INTEGER, UNIQUE(node,tub));
    CREATE TABLE IF NOT EXISTS logins (username TEXT PRIMARY KEY, app TEXT REFERENCES apps(id) ON DELETE CASCADE, password TEXT, expires INTEGER, filters TEXT, writable INTEGER);
  `);
  // Revoking a node also invalidates all of its app and device credentials.
  for (const row of db.prepare('SELECT DISTINCT node FROM apps').all()) {
    if (!active.has(String(row.node)) && !guestId.test(String(row.node))) db.prepare('DELETE FROM apps WHERE node=?').run(row.node);
  }
  // Aggregate by app only. Message contents and credential values never enter these counters.
  const totals=new Map<string,{published:number;issued:number}>();
  function counts(id:string) {
    let count=totals.get(id);
    if (!count) totals.set(id,count={published:0,issued:0});
    return count;
  }
  const sessions = new Map<Client, Login>();
  function disconnect(match: (login: Login) => boolean) {
    for (const [client, login] of sessions) if (match(login)) {
      sessions.delete(client);
      client.close();
    }
  }
  // Guest policy has a short lease from the Connect directory. Ordinary
  // members keep working independently of the dashboard and the directory.
  const guests=new Map<string,Guest>();
  const proxy=ingress(bind,head.bindings??[]);
  db.exec('CREATE TABLE IF NOT EXISTS turn_quota (node TEXT PRIMARY KEY,hour INTEGER,total INTEGER)');
  const can=(name:string,service:'turn'|'mqtt')=>active.has(name) || guests.get(name)?.access==='both' || guests.get(name)?.access===service || !!guests.get(name)?.rules?.[service];
  let previous='';
  function refreshGuests() {
    let policy:Guest[]=[];
    try { policy=readGuests?.()??[]; } catch { /* missing lease denies guest access */ }
    const stamp=JSON.stringify(policy);
    if (previous===stamp) return;
    previous=stamp;
    for (const id of guests.keys()) nodes.delete(hash(guestKey(head.signingKey,id)));
    guests.clear();
    for (const {id,access,rules} of policy) if (guestId.test(id) && !active.has(id)) {
      guests.set(id,{id,access,rules});
      nodes.set(hash(guestKey(head.signingKey,id)),id);
    }
    proxy.update([...guests.values()].map(g=>head.sharePorts===false && g.rules?.ports ?
      {...g,rules:{...g.rules,ports:undefined}} : g));
    const seen=new Map<string,number>();
    disconnect(l=>{
      const count=(seen.get(l.node)??0)+1;
      seen.set(l.node,count);
      return count>(guests.get(l.node)?.rules?.mqtt??Infinity);
    });
    const blocked=new Set<string>();
    for (const row of db.prepare("SELECT id,node FROM apps WHERE node LIKE 'guest-%'").all())
      if (!can(String(row.node),'mqtt')) blocked.add(String(row.id));
    disconnect(l=>blocked.has(l.app));
  }
  refreshGuests();
  const watcher=setInterval(refreshGuests,1000);
  watcher.unref();
  function lookup(username: string, password: string) {
    const row = db.prepare('SELECT logins.*,apps.node FROM logins JOIN apps ON apps.id=logins.app WHERE username=? AND password=? AND expires>? AND apps.mqtt=1').get(username, hash(password), now());
    if (!row || !can(String(row.node),'mqtt')) return;
    return { node:String(row.node), username, app: String(row.app), expires: Number(row.expires),
      filters: JSON.parse(String(row.filters)), write: !!row.writable } as Login;
  }
  const broker = new Aedes({
    maximumPacketSize: 1024 * 1024, maxSubscriptions: 256,
    preConnect(_client, packet, done) {
      // Namespace session identities as well as topics. No offline queues
      // or delayed wills can survive credential expiry.
      if (head.mqtt===false || !packet.clean || packet.properties?.sessionExpiryInterval || packet.will || !packet.username) return done(null, false);
      packet.clientId = hash(packet.username + ':' + (packet.clientId || randomUUID()));
      done(null, true);
    },
    authenticate(client, username, password, done) {
      const login = username && password && lookup(username, password.toString());
      if (login) {
        const limit=guests.get(login.node)?.rules?.mqtt;
        if (limit && [...sessions.values()].filter(l=>l.node===login.node).length>=limit) return done(null,false);
        sessions.set(client, login);
      }
      done(null, !!login);
    },
    authorizePublish(client, packet, done) {
      const l = client && sessions.get(client);
      if (!l?.write || !permits(l,packet.topic)) return done(Error('Forbidden topic'));
      counts(l.app).published++;
      done(null);
    },
    authorizeSubscribe(client, sub, done) {
      const l = sessions.get(client);
      done(null, l && permits(l, sub.topic, true) ? sub : null);
    },
    authorizeForward(client, packet) {
      const l = sessions.get(client);
      return l && permits(l, packet.topic) ? packet : null;
    },
  });
  broker.on('clientDisconnect', client => sessions.delete(client));
  await broker.listen();
  const sweep = setInterval(() => {
    disconnect(l => l.expires <= now());
    db.prepare('DELETE FROM logins WHERE expires<=?').run(now());
  }, 5000);
  sweep.unref();

  const wsUrl = 'wss://' + head.host + ':8443/mqtt';
  const mqttUrl = 'mqtts://' + head.host + ':8883';
  function login(app: string, username: string, password: string, expires: number, filters: string[], write: boolean) {
    db.prepare('INSERT OR REPLACE INTO logins VALUES (?,?,?,?,?,?)').run(username, app, hash(password), expires, JSON.stringify(filters), Number(write));
    return { username, password, wsUrl, url: mqttUrl, topicPrefix: prefix(app) };
  }

  const api = createServer(tls, async (req, res) => {
    const send = (status: number, data: unknown = {}) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(data));
    try {
      const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
      if (!token) return send(401);
      const route = req.url ?? '';
      if (route==='/v1/usage' && req.method==='GET') {
        const node=nodes.get(hash(token));
        if (!node) return send(403);
        const clients=new Map<string,number>();
        for (const [client,l] of sessions) if (client.connected && l.expires>now())
          clients.set(l.app,(clients.get(l.app)??0)+1);
        const apps=db.prepare('SELECT id,mqtt,turn FROM apps WHERE node=?').all(node).map(row=>{
          const id=String(row.id);
          const {published,issued}=counts(id);
          return {id,...(row.mqtt?{clients:clients.get(id)??0,published}:{}),...(row.turn?{issued}:{})};
        });
        return send(200,{apps});
      }
      const target = /^\/v1\/apps\/([a-z0-9-]+)$/.exec(route)?.[1];
      if (target && TUB_NAME.test(target)) {
        const node = nodes.get(hash(token));
        if (!node) return send(403);
        if (req.method === 'DELETE') {
          const old = db.prepare('DELETE FROM apps WHERE node=? AND tub=? RETURNING id').get(node, target);
          if (old) {
            totals.delete(String(old.id));
            disconnect(l => l.app === old.id);
          }
          return send(200);
        }
        if (req.method !== 'PUT') return send(405);
        const { uses } = await body(req);
        if (!Array.isArray(uses) || !uses.length || uses.some(u => !['mqtt', 'turn'].includes(u))) return send(400);
        if (!nodes.has(hash(token)) || uses.some(service=>!can(node,service))) return send(403);
        if ((head.mqtt===false && uses.includes('mqtt')) || (head.turn===false && uses.includes('turn'))) return send(409);
        const existing = db.prepare('SELECT id FROM apps WHERE node=? AND tub=?').get(node, target);
        const id = existing ? String(existing.id) : randomUUID();
        const key = sign('app:' + id);
        const mqtt = uses.includes('mqtt'), turn = uses.includes('turn');
        db.prepare('INSERT INTO apps VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET mqtt=excluded.mqtt, turn=excluded.turn')
          .run(id, node, target, hash(key), Number(mqtt), Number(turn));
        const url = 'https://' + head.host + ':8443';
        const env: Record<string,string> = { SHEBANG_APP_ID: id, SHEBANG_SERVICES_URL: url, SHEBANG_APP_KEY: key };
        if (turn) env.SHEBANG_TURN_URL = url + '/v1/turn/credentials';
        if (mqtt) {
          const l = login(id, id, sign('mqtt:' + id), Number.MAX_SAFE_INTEGER, ['#'], true);
          Object.assign(env, { MQTT_URL: mqttUrl, MQTT_WS_URL: wsUrl, MQTT_TOPIC_PREFIX: prefix(id), MQTT_USERNAME: id, MQTT_PASSWORD: l.password });
        } else {
          db.prepare('DELETE FROM logins WHERE app=?').run(id);
          disconnect(l => l.app === id);
        }
        return send(200, { id, env, created: !existing });
      }

      const app = db.prepare('SELECT * FROM apps WHERE token=?').get(hash(token)) as App | undefined;
      if (!app || (!active.has(app.node) && !guests.has(app.node))) return send(403);
      const data = await body(req);
      const ttl = data.ttl ?? 3600;
      if (!Number.isInteger(ttl) || ttl < 1 || ttl > 86400) return send(400);
      const expires = now() + ttl;
      if (route === '/v1/turn/credentials' && req.method === 'POST' && app.turn && can(app.node,'turn') && head.turn!==false) {
        const limit=guests.get(app.node)?.rules?.turn;
        if(limit){
          const hour=Math.floor(now()/3600);
          const quota=db.prepare('SELECT total FROM turn_quota WHERE node=? AND hour=?').get(app.node,hour);
          if(Number(quota?.total??0)>=limit) return send(429);
          db.prepare('INSERT OR REPLACE INTO turn_quota VALUES (?,?,?)').run(app.node,hour,Number(quota?.total??0)+1);
        }
        counts(app.id).issued++;
        const username = expires + ':' + (guestId.test(app.node)?app.node+':':'') + app.id;
        const credential = createHmac('sha1', head.secret).update(username).digest('base64');
        const urls = ['udp', 'tcp'].map(t => 'turn:' + head.host + ':3478?transport=' + t);
        return send(200, { ttl, iceServers: [{ urls: ['stun:' + head.host + ':3478'] }, { urls, username, credential }] });
      }
      if (route === '/v1/mqtt/logins' && req.method === 'POST' && app.mqtt && can(app.node,'mqtt') && head.mqtt!==false) {
        const { topics = ['#'], access = 'readwrite' } = data;
        if (!['read', 'readwrite'].includes(access) || !Array.isArray(topics) || !topics.length || topics.length > 32 ||
          topics.some(t => typeof t !== 'string' || !t || t.length > 256 || t.split('/').some((p,i,a) => /[+#]/.test(p) && p !== '+' && !(p === '#' && i === a.length - 1)))) return send(400);
        if (Number(db.prepare('SELECT count(*) AS n FROM logins WHERE app=?').get(app.id)!.n) > 1000) return send(429);
        return send(201, login(app.id, random(), random(), expires, topics, access === 'readwrite'));
      }
      const username = /^\/v1\/mqtt\/logins\/([\w-]{43})$/.exec(route)?.[1];
      if (username && req.method === 'DELETE' && app.mqtt && can(app.node,'mqtt')) {
        db.prepare('DELETE FROM logins WHERE app=? AND username=?').run(app.id, username);
        disconnect(l => l.app === app.id && l.username === username);
        return send(200);
      }
      send(403);
    } catch (e) {
      send(e instanceof Invalid || e instanceof SyntaxError ? 400 : 500);
    }
  });
  const ws = new WebSocketServer({ noServer:true, maxPayload: 1024 * 1024 });
  api.on('upgrade',(req,socket,headBytes)=>{
    if(req.url==='/mqtt') return ws.handleUpgrade(req,socket,headBytes,w=>ws.emit('connection',w,req));
    const channel=req.url==='/share/web'?'web':req.url==='/share/ports'?'ports':undefined;
    const token=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization??'')?.[1];
    const id=token&&nodes.get(hash(token));
    if(!id || !channel) return socket.destroy();
    const rules=guests.get(id)?.rules, binding=req.headers['x-share-binding'];
    if(typeof binding!=='string')return socket.destroy();
    if(channel==='web' ? !webNames(rules?.web).includes(binding) :
      !rules?.ports || binding!==rules.ports.port+'/'+rules.ports.protocol) return socket.destroy();
    ws.handleUpgrade(req,socket,headBytes,w=>proxy.add({id,channel,hostname:channel==='web'?binding:undefined},w));
  });
  ws.on('connection', socket => broker.handle(createWebSocketStream(socket)));
  const mqtt = tlsServer(tls, socket => broker.handle(socket));
  api.listen(port, bind);
  if (head.mqtt!==false) mqtt.listen(mqttPort, bind);
  function usage(){
    const hour=Math.floor(now()/3600);
    const stats=Object.fromEntries([...guests.keys()].map(id=>[id,{
      ...proxy.usage(id),clients:0,published:0,issued:Number(db.prepare('SELECT total FROM turn_quota WHERE node=? AND hour=?').get(id,hour)?.total??0)
    }]));
    for(const [client,l] of sessions)if(stats[l.node] && client.connected && l.expires>now())stats[l.node]!.clients++;
    for(const row of db.prepare("SELECT id,node FROM apps WHERE node LIKE 'guest-%'").all()){
      const stat=stats[String(row.node)];
      if(stat)stat.published+=counts(String(row.id)).published;
    }
    return stats;
  }
  return { api, mqtt, usage, close() {
    proxy.update([]);
    clearInterval(watcher);
    clearInterval(sweep);
    disconnect(() => true);
    ws.close();
    api.close();
    if (mqtt.listening) mqtt.close();
    broker.close();
    db.close();
  } };
}

if (import.meta.main) {
  const relay=await startRelay(JSON.parse(readFileSync('/relay/head.json', 'utf8')), new DatabaseSync('/data/relay.db'), {
    cert: readFileSync('/relay/fullchain.pem'), key: readFileSync('/relay/privkey.pem'),
  },8443,8883,'0.0.0.0',()=>{
    const lease=JSON.parse(readFileSync('/data/guests.json','utf8'));
    return lease.until>Date.now() && Array.isArray(lease.guests) ? lease.guests : [];
  });
  // A local, short-lived snapshot. No credentials or client addresses.
  let hadGuests=false;
  setInterval(()=>{
    try {
      const stats=relay.usage();
      if(!hadGuests&&!Object.keys(stats).length)return;
      hadGuests=!!Object.keys(stats).length;
      writeFileSync('/data/usage.tmp',JSON.stringify({at:Date.now(),stats}),{mode:0o600});
      renameSync('/data/usage.tmp','/data/usage.json');
    }catch{ /* a stats write must never interrupt traffic */ }
  },4000).unref();
}
