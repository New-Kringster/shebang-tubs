import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Cdn } from '../src/modules/cdn/cdn.ts';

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

test('folders arrange the library and never change a link', async t => {
  const cdn = new Cdn(':memory:', () => 'https://cdn.example.org');
  t.after(() => cdn.close());
  const where = () => Object.fromEntries(cdn.list().items.map(i => [i.path, i.folder]));
  const cover = await cdn.put('guide/img/cover.png', Buffer.from('a'));
  const loose = await cdn.put('loose.txt', Buffer.from('b'));
  await cdn.put('hi', Buffer.from('export default {fetch(){return new Response("hi")}}'), undefined, true, 'guide');
  assert.deepEqual(where(), { 'api/hi': 'guide', 'guide/img/cover.png': 'guide/img', 'loose.txt': '' });
  assert.deepEqual(cdn.list().folders, ['guide', 'guide/img']);

  cdn.addFolder('press/2026/logos');
  assert.deepEqual(cdn.list().folders, ['guide', 'guide/img', 'press', 'press/2026', 'press/2026/logos'], 'an empty folder stays');
  assert.throws(() => cdn.addFolder('guide/img'), /already exists/);
  for (const bad of ['', 'api', 'API/x', '/a', 'a//b', '../a', 'a/.b', 'a?b']) assert.throws(() => cdn.addFolder(bad), { status: 400 }, bad);

  cdn.move([cover.id, loose.id], 'press/2026');
  assert.deepEqual(where(), { 'api/hi': 'guide', 'guide/img/cover.png': 'press/2026', 'loose.txt': 'press/2026' });
  assert.equal(cdn.list().items.find(i => i.id === cover.id)?.url, 'https://cdn.example.org/guide/img/cover.png');
  assert.deepEqual(cdn.list().folders, ['guide', 'press', 'press/2026', 'press/2026/logos'], 'a folder that came with a file goes with it');
  assert.throws(() => cdn.move([loose.id, 'gone'], ''), { status: 404 });
  assert.equal(where()['loose.txt'], 'press/2026', 'all or none');
  await assert.rejects(cdn.put('loose.txt', Buffer.from('c')), /in use.*press\/2026/);

  assert.throws(() => cdn.moveFolder('press', 'press/old'), /inside itself/);
  assert.throws(() => cdn.moveFolder('press', 'guide'), /already exists/);
  assert.throws(() => cdn.moveFolder('nothing', 'x'), { status: 404 });
  cdn.moveFolder('press', 'guide/media');
  assert.deepEqual(cdn.list().folders, ['guide', 'guide/media', 'guide/media/2026', 'guide/media/2026/logos']);
  assert.equal(where()['loose.txt'], 'guide/media/2026');

  cdn.removeFolder('guide/media');
  assert.deepEqual(cdn.list().folders, ['guide', 'guide/2026', 'guide/2026/logos'], 'what it held moves up');
  cdn.removeFolder('guide');
  assert.deepEqual(where(), { 'api/hi': '', 'guide/img/cover.png': '2026', 'loose.txt': '2026' });
  cdn.move([loose.id], '');
  assert.equal(where()['loose.txt'], '');
});

test('a folder keeps its color when it moves, and loses it when it goes', async t => {
  const cdn = new Cdn(':memory:', () => 'https://cdn.example.org');
  t.after(() => cdn.close());
  const colors = () => ({ ...cdn.list().colors });
  const { id } = await cdn.put('press/logos/a.svg', Buffer.from('a'));
  cdn.addFolder('logos');
  assert.deepEqual(colors(), {});
  cdn.colorFolder('press', '#4D9DE0');
  cdn.colorFolder('press/logos', '#ff4d3d');
  assert.deepEqual(colors(), { press: '#4d9de0', 'press/logos': '#ff4d3d' });
  for (const bad of ['red', '#fff', '#4d9de0;x', 'url(x)']) assert.throws(() => cdn.colorFolder('press', bad), { status: 400 }, bad);
  assert.throws(() => cdn.colorFolder('gone', '#ff4d3d'), { status: 404 });

  cdn.moveFolder('press', 'media/press');
  assert.deepEqual(colors(), { 'media/press': '#4d9de0', 'media/press/logos': '#ff4d3d' });
  cdn.colorFolder('logos', '#3ddc97');
  cdn.removeFolder('media/press');
  assert.deepEqual(colors(), { logos: '#3ddc97', 'media/logos': '#ff4d3d' }, 'the deleted folder’s color goes, its subfolder’s stays');
  cdn.removeFolder('media');
  assert.deepEqual(colors(), { logos: '#3ddc97' }, 'merging into a colored folder takes its color');
  cdn.colorFolder('logos');
  assert.deepEqual(colors(), {});

  cdn.move([id], 'trip');
  cdn.colorFolder('trip', '#ff6fae');
  cdn.move([id], '');
  assert.deepEqual(colors(), {});
  cdn.addFolder('trip');
  assert.deepEqual(colors(), {}, 'a new folder of an old name starts plain');
});

test('a library from before folders keeps its table and sorts itself by path', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tubd-cdn-'));
  const file = join(dir, 'cdn.sqlite');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE resources(id TEXT PRIMARY KEY, path TEXT UNIQUE, kind TEXT, created INTEGER, expires INTEGER, refs TEXT, data BLOB)');
  const add = "INSERT INTO resources VALUES (?,?,'file',1,NULL,'[]',x'00')";
  old.prepare(add).run('1', 'a/b/c.png');
  const cdn = new Cdn(file, () => 'https://cdn.example.org');
  t.after(async () => { old.close(); await cdn.close(); await rm(dir, { recursive: true }); });
  assert.deepEqual(cdn.list().folders, ['a', 'a/b']);
  cdn.moveFolder('a', 'z');
  old.prepare(add).run('2', 'a/d.png'); // the older version still writes to it after a rollback
  assert.deepEqual(cdn.list().items.map(i => i.folder), ['z/b', 'a']);
});
