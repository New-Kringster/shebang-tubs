import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Cdn } from '../src/cdn.ts';

test('direct delivery, references, ranges, duplicates, removal and hard expiry', async t => {
  const cdn = new Cdn(':memory:', () => 'https://cdn.example.org');
  const server = createServer((req,res) => void cdn.serve(req,res));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.close(); cdn.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = 'http://127.0.0.1:' + addr.port;
  const file = await cdn.put('site/pic 1.png', Buffer.from('abcd'));
  assert.equal(file.url, 'https://cdn.example.org/site/pic%201.png');
  await cdn.put('site/index.html', Buffer.from('<img src="pic%201.png?v=2"><script>fetch("/api/test")</script><a href="https://example.com">'));
  assert.deepEqual(cdn.list().items.find(x => x.kind === 'page')?.refs, ['site/pic 1.png', 'api/test']);
  const html = await fetch(base+'/site/');
  assert.match(html.headers.get('content-type')!, /text\/html/);
  assert.equal((await fetch(base+'/v1/session')).status,404);
  assert.equal((await fetch(base+'/site/pic%201.png',{method:'HEAD'})).headers.get('content-length'),'4');
  const part = await fetch(base+'/site/pic%201.png',{headers:{range:'bytes=1-2'}});
  assert.equal(part.status,206);
  assert.equal(await part.text(),'bc');
  await assert.rejects(cdn.put('site/pic 1.png',Buffer.from('new')), /in use/);
  for (const path of ['.env','../x','api/name','p//file','p/.hidden']) await assert.rejects(cdn.put(path, Buffer.from('hi')));
  cdn.remove(file.id);
  assert.equal((await fetch(base+'/site/pic%201.png')).status,404);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await cdn.put('expire.txt',Buffer.from('abc'),Date.now()+1000);
  assert.equal((await fetch(base+'/expire.txt')).status,200);
  t.mock.timers.tick(1000);
  assert.equal((await fetch(base+'/expire.txt')).status,404);
  assert.equal(cdn.list().items.length,1);
});

test('Worker modules receive Web Requests and return HTTP responses without sharing state', async t => {
  const cdn = new Cdn(':memory:', () => 'https://cdn.example.org');
  const server = createServer((req,res) => void cdn.serve(req,res));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => { server.close(); await cdn.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = 'http://127.0.0.1:' + addr.port;
  for (const invalid of ['return {', 'return { ok: true }', 'export default {}', 'export const fetch = 3']) {
    await assert.rejects(cdn.put('invalid',Buffer.from(invalid),undefined,true),/fetch/);
  }
  const code = `let count = 0;
  export default { async fetch(request, env, ctx) {
    ctx.waitUntil(Promise.resolve());
    if (request.method === 'OPTIONS') return new Response(null,{status:204});
    if (request.method === 'GET') {
      try { await fetch('http://127.0.0.1:${addr.port}/secret'); return new Response('unexpected'); }
      catch { return new Response('blocked'); }
    }
    const {n} = await request.json();
    return Response.json([++count, request.url, request.method, request.headers.get('x-test'),
      request.headers.get('cookie'), Object.keys(env), n+1], {status:201,headers:{'X-Result':'ok','Set-Cookie':'bad=1'}});
  }}`;
  await cdn.put('sum',Buffer.from(code),undefined,true);
  await cdn.put('index.html',Buffer.from('<script>fetch("/api/sum/items?id=1")</script>'));
  assert.deepEqual(cdn.list().items.find(i=>i.kind==='page')?.refs, ['api/sum']);
  await Promise.all([1,2,3].map(async n => {
    const r = await fetch(base+'/api/sum/items?x=5',{method:'PATCH',headers:{'x-test':'demo',cookie:'private=1'},body: JSON.stringify({n})});
    assert.equal(r.status,201);
    assert.equal(r.headers.get('x-result'),'ok');
    assert.equal(r.headers.get('set-cookie'),null);
    assert.deepEqual(await r.json(),[1,'https://cdn.example.org/api/sum/items?x=5','PATCH','demo',null,[],n+1]);
  }));
  assert.equal((await fetch(base+'/api/sum',{method:'OPTIONS'})).status,204);
  assert.equal(await (await fetch(base+'/api/sum')).text(),'blocked');
  await cdn.put('loop',Buffer.from('export default {fetch(){while(true){}}}'),undefined,true);
  assert.equal((await fetch(base+'/api/loop')).status,504);
  assert.equal((await fetch(base+'/api/sum',{method:'OPTIONS'})).status,204);
});
