import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ServicesConsent } from '../src/consent.ts';
import { TubStore } from '../src/store.ts';
import { InstanceDirectory } from '../src/relay/directory.ts';
import { RelaySettings } from '../src/relay/dashboard.ts';
import type { ShebangServices } from '../src/shebang-services.ts';

test('hosted service choices survive restart, preserve consent and roll back failed changes',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'hosted-services-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const consent=new ServicesConsent(dir);
  await consent.set(true);
  const original=consent.when;
  const calls:string[][]=[];
  const shebang={connected:true,beta:true,setAppServices:async (disabled:string[])=>{
    if(disabled.includes('turn')) throw new Error('offline');
    calls.push(disabled);
  }} as unknown as ShebangServices;
  const store=new TubStore({dir,hostAddress:'localhost',portRange:[20000,20999],consent,shebang});
  await store.setHostedService('mesh',false);
  await store.setHostedService('email',false);
  await assert.rejects(store.setHostedService('turn',false),/offline/);
  const next=new ServicesConsent(dir);
  await next.init(false);
  assert.equal(next.when,original);
  assert.equal(next.allows('turn'),true);
  assert.equal(next.allows('mesh'),false);
  assert.equal(next.allows('email'),false);
  await store.setHostedService('email',true);
  assert.deepEqual(calls,[['email'],[]]);
});

test('an expired Connect registration requires sign-in while a network error is retryable',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'expired-connect-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(path.join(dir,'directory.json'),JSON.stringify({sub:'sam',key:'test'}));
  const directory=new InstanceDirectory(dir,()=> 'sam',()=> 'test','https://example.invalid');
  let status=401;
  t.mock.method(globalThis,'fetch',async()=>new Response('{}',{status}));
  assert.equal(await directory.sync(),undefined);
  status=503;
  await assert.rejects(directory.sync(),/Refresh/);
});

test('public accounts can toggle hosted Mesh independently of beta services',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'public-mesh-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const consent=new ServicesConsent(dir);
  await consent.set(true);
  const account={connected:false,beta:false};
  const store=new TubStore({dir,hostAddress:'localhost',portRange:[20000,20999],consent,shebang:account as unknown as ShebangServices});
  await assert.rejects(store.setHostedService('mesh',true),/Connect your Shebang account/);
  account.connected=true;
  await store.setHostedService('mesh',false);
  assert.equal(consent.allows('mesh'),false);
  await store.setHostedService('mesh',true);
  assert.equal(consent.allows('mesh'),true);
  for(const name of ['addresses','mqtt','turn','email','inbox','ports'])
    await assert.rejects(store.setHostedService(name,true),/beta/);
});

test('project portraits come from the active owner’s directory heartbeat, with one entry per instance', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'project-profiles-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'directory.json'), JSON.stringify({ sub: 'sam', key: 'test', connect: true }));
  let owner = 'sam';
  const directory = new InstanceDirectory(dir, () => owner, () => 'test', 'https://example.invalid');
  const office = { id: 'one', name: 'office', host: 'private.example', profile: { icon: 'building', color: '#123456' } };
  const cabin = { id: 'two', name: 'cabin', profile: { iconUrl: 'data:image/png;base64,YQ==' } };
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    heads: [office], meshHeads: [office], instances: [office, cabin], requests: [], connect: true,
  }));
  await directory.sync();
  assert.deepEqual(directory.profiles(), [{ id: 'one', name: 'office', profile: office.profile }, { id: 'two', name: 'cabin', profile: cabin.profile }]);
  owner = 'someone-else';
  assert.deepEqual(directory.profiles(), []);
});

test('machines on one account join without Connect and without anyone approving, guests never do', async t => {
  const host = 'relay.example.com', id = 'i_' + 'a'.repeat(20);
  let request: Record<string, unknown> | undefined, sealed: string | undefined, guest: string | undefined;
  const ops: string[] = [];
  // What Shebang answers: it lists a request only to a head on the same account.
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)), head = new Headers(init.headers).get('authorization') === 'Bearer head';
    ops.push((head ? 'head ' : 'node ') + b.op);
    if (b.op === 'request') request = b;
    if (b.op === 'approve') sealed = b.sealed;
    if (b.op === 'cancel') request = undefined;
    return Response.json({ id, heads: head ? [] : [{ id: 'h', name: 'Studio', host }],
      requests: head && request && !sealed ? [{ id: 'r_1', node: id, guest, publicKey: request.publicKey }] : [],
      pending: !head && request ? { id: 'r_1', head: 'h', host, sealed } : undefined });
  });
  const machine = async (key: string) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'same-account-')), root = path.join(dir, 'relay');
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(root);
    await writeFile(path.join(dir, 'directory.json'), JSON.stringify({ sub: 'sam', key }));
    const cfg = { owner: { name: 'head', host, routes: [] }, members: [] as object[] };
    if (key === 'head') await writeFile(path.join(root, 'config.json'), JSON.stringify(cfg));
    const directory = new InstanceDirectory(dir, () => 'sam', () => key, 'https://example.invalid');
    directory.patience = 20;
    const settings = () => new RelaySettings(dir, { portTargets: () => [], reloadRelay: async () => {} } as never, () => undefined, async (args, raw) => {
      if (args[0] === 'add') cfg.members.push({ name: args[1], host, key: 'k'.repeat(43), transport: 't'.repeat(43), routes: [] });
      await writeFile(path.join(root, args[0] === 'add' ? 'config.json' : 'node.json'), args[0] === 'add' ? JSON.stringify(cfg) : raw!);
    }, directory);
    return { root, settings };
  };
  const head = await machine('head'), node = await machine('node');
  const waiting = await node.settings().change({ kind: 'pair', service: 'ports', peer: 'h', host });
  assert.equal(waiting.privateKind, undefined);
  assert.deepEqual(waiting.configured, []);
  assert.equal((waiting.directory as { pending?: { ready: boolean } }).pending?.ready, false);
  // Someone else's request marked as a guest is not answered without Connect.
  guest = 'guest-1';
  await head.settings().pollConnect();
  assert.equal(sealed, undefined);
  guest = undefined;
  await head.settings().pollConnect();
  assert.ok(sealed);
  assert.ok(!JSON.stringify(ops).includes('k'.repeat(43)));
  // A restart in between loses nothing: the check at start finishes what was asked for.
  const later = node.settings();
  later.heartbeat();
  for (let i = 0; i < 100 && (await later.view(false)).configured[0] !== 'ports'; i++) await new Promise(r => setTimeout(r, 20));
  const v = await later.view(false);
  assert.equal(v.privateKind, 'join');
  assert.deepEqual(v.configured, ['ports']);
  assert.match(JSON.parse(await readFile(path.join(node.root, 'node.json'), 'utf8')).name, /^tubs-a{20}$/);
  assert.ok(ops.includes('node cancel'));
  await assert.rejects(later.change({ kind: 'pair', peer: 'h', host }), /Retire/);
});
