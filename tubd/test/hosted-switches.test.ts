import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ServicesConsent } from '../src/consent.ts';
import { TubStore } from '../src/store.ts';
import { InstanceDirectory } from '../src/relay/directory.ts';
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
  assert.deepEqual(directory.profiles(), [{ name: 'office', profile: office.profile }, { name: 'cabin', profile: cabin.profile }]);
  owner = 'someone-else';
  assert.deepEqual(directory.profiles(), []);
});
