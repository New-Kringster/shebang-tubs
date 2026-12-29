// Exercise the new library and stop/start ordering with the real dashboard.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { Cdn } from '../../src/modules/cdn/cdn.ts';
import { startMock } from './mock.ts';
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const cdn = new Cdn(':memory:', () => 'https://cdn.example.org');
try {
  const page = await browser.newPage({ reducedMotion:'reduce' });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/v1/cdn**', async route => {
    const req = route.request(), url = new URL(req.url());
    const path = url.pathname, q = url.searchParams;
    if (path === '/v1/cdn/files') return route.fulfill({ json:await cdn.put(q.get('path')!,req.postDataBuffer()!,Number(q.get('expires')) || undefined) });
    if (path === '/v1/cdn/functions') {
      const {name, code, expires, folder} = req.postDataJSON();
      return route.fulfill({json:await cdn.put(name,Buffer.from(code),expires,true,folder)});
    }
    try {
      if (path === '/v1/cdn/move') { const {ids, folder} = req.postDataJSON(); return await route.fulfill({json:cdn.move(ids,folder)}); }
      if (path === '/v1/cdn/folders/color') { const {path: at, color} = req.postDataJSON(); return await route.fulfill({json:cdn.colorFolder(at,color)}); }
      if (path === '/v1/cdn/folders') {
        if (req.method() === 'DELETE') return await route.fulfill({json:cdn.removeFolder(q.get('path')!)});
        const {path: at, to} = req.postDataJSON();
        return await route.fulfill({json:req.method() === 'PUT' ? cdn.moveFolder(at,to) : cdn.addFolder(at)});
      }
    } catch (e) { return route.fulfill({status:(e as {status?:number}).status ?? 500,json:{error:(e as Error).message}}); }
    if (req.method() === 'DELETE') return route.fulfill({json:cdn.remove(path.split('/').at(-1)!)});
    return route.fulfill({json:cdn.list()});
  });
  await page.goto(mock.url+'/#/cdn');
  await page.click('.cdn-upload');
  await page.setInputFiles('input[type=file]', [
    {name:'index.html',mimeType:'text/html',buffer:Buffer.from('<img src="cat.png"><script>fetch("/api/hello")</script>')},
    {name:'cat.png',mimeType:'image/png',buffer:Buffer.from([0,1,255])},
  ]);
  await page.getByRole('button',{name:'Custom',exact:true}).click();
  await page.click('[aria-label="Next month"]');
  await page.click('.expiry-days button:nth-of-type(5)');
  await page.selectOption('[aria-label="Hour"]','12');
  await page.selectOption('[aria-label="Minute"]','25');
  await page.click('.cdn-form button[type=submit]');
  await page.waitForSelector('.cdn-time:text("Expires")');
  assert.equal(cdn.list().items.length,2);
  const expiry = new Date(cdn.list().items[0].expires!);
  assert.deepEqual([expiry.getDate(),expiry.getHours(),expiry.getMinutes()],[5,12,25]);
  await page.click('.cdn-create');
  assert.match(await page.inputValue('.cdn-form textarea'), /export default/);
  assert.ok(await page.locator('.cdn-form').evaluate(el => Math.abs(el.getBoundingClientRect().left + el.getBoundingClientRect().right - window.innerWidth) < 3));
  await page.click('.expiry-presets button:text-is("1 hour")');
  await page.setInputFiles('.cdn-module input', {name:'hello.js',mimeType:'text/javascript',buffer:Buffer.from('export default {fetch(){return new Response("hello")}}')});
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.cdn-form input[type=text]')?.value === 'hello');
  await page.click('.cdn-form button[type=submit]');
  await page.waitForSelector('.cdn-links a:text("api/hello")');
  assert.equal(await page.locator('.cdn-links a').count(),2);
  assert.ok(Math.abs(cdn.list().items.find(i=>i.kind==='function')!.expires! - Date.now() - 3600000) < 10000);
  await page.click('[aria-label="More for cat.png"]');
  await page.click('.menu.open .danger');
  await page.click('.confirm-dialog .btn-danger');
  await page.waitForSelector('.cdn-links span:text("Missing")');

  // Folders: make, nest, open, upload into, move, rename, go back, delete. No link changes.
  const names = () => page.locator(':is(.folder-card-name,.cdn-item .cdn-link)').allTextContents();
  const shows = (...want: string[]) => page.waitForFunction(w => JSON.stringify([...document.querySelectorAll(':is(.folder-card-name,.cdn-item .cdn-link)')].map(a => a.textContent)) === w, JSON.stringify(want))
    .catch(async () => assert.deepEqual(await names(), want));
  const act = async (label: string, item: string) => { await page.click(`[aria-label="${label}"]`); await page.click(`.menu.open :text-is("${item}")`); };
  const make = async (name: string) => { await page.click('.cdn-new-folder'); await page.fill('.cdn-form input', name); await page.click('.cdn-form [type=submit]'); };
  await make('site');
  await shows('site','api/hello','index.html');
  await make('site');
  await page.waitForSelector('.cdn-form [role=alert]:text("already exists")');
  await page.keyboard.press('Escape');
  await page.click('.folder-card-name:text-is("site")');
  await page.waitForSelector('.cdn-empty:has-text("This folder is empty")');
  await make('media/raw');
  await shows('media');
  await page.click('.folder-card-name:text-is("media")');
  await shows('raw');
  assert.ok(page.url().endsWith('#/cdn/site/media'));
  await page.click('.cdn-upload');
  assert.equal(await page.inputValue('.cdn-form input[type=text]'),'site/media');
  await page.setInputFiles('input[type=file]', [{name:'a b.png',mimeType:'image/png',buffer:Buffer.from('a')}]);
  await page.click('.cdn-form button[type=submit]');
  await shows('raw','a b.png');
  const links = () => cdn.list().items.map(i => i.url);
  const before = links();
  await page.click('.cdn-crumbs a:text-is("All")');
  await shows('site','api/hello','index.html');
  await act('More for index.html','Select');
  await page.check('[aria-label="Select api/hello"]');
  await page.click('.cdn-picking .btn-primary');
  await page.click('.cdn-tree [data-path=site]');
  await page.click('.cdn-form [type=submit]');
  await shows('site');
  const front = () => page.locator('.cdn-results .folder-card').first().evaluate(el => getComputedStyle(el).getPropertyValue('--front').trim());
  assert.equal(await front(),'#e9b949');
  const colors = '[aria-label="More for folder site"]', row = page.locator('.menu.open .folder-colors');
  const kept = async (color?: string) => { for (let i = 0; i < 100 && cdn.list().colors.site !== color; i++) await page.waitForTimeout(20); assert.equal(cdn.list().colors.site,color); };
  await page.click(colors);
  assert.equal(await row.getByLabel('Yellow').getAttribute('aria-checked'),'true');
  const at = () => row.evaluate(el => el.scrollLeft);
  assert.equal(await at(),0);
  await row.hover();
  await page.mouse.wheel(0,120);
  await page.waitForFunction(() => document.querySelector('.menu.open .folder-colors')!.scrollLeft > 0);
  await row.getByLabel('Red').click();
  await row.getByLabel('Blue').click();
  assert.equal(await front(),'#4d9de0','painted at once, with the menu still open');
  await kept('#4d9de0');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await kept('#9b7bff');
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector('.cdn-results .folder-tint');
  await page.click(colors);
  assert.equal(await row.getByLabel('Violet').getAttribute('aria-checked'),'true');
  assert.ok(await at() > 0,'opens at the color in use');
  await page.route('**/v1/cdn/folders/color', r => r.fulfill({status:500,json:{error:'No luck'}}), {times:1});
  await row.getByLabel('Pink').click();
  await page.waitForSelector(':text("No luck")');
  assert.equal(await front(),'#9b7bff','a color that was not saved comes off');
  await page.fill('.folder-custom input','#102030');
  await kept('#102030');
  assert.equal(await page.locator('.folder-card.folder-deep').count(),1);
  await page.keyboard.press('Escape');
  await act('More for folder site','Rename');
  await page.fill('.cdn-form input','home');
  await page.click('.cdn-form [type=submit]');
  await shows('home');
  assert.equal(await front(),'#102030','a renamed folder keeps its color');
  await page.click('[aria-label="More for folder home"]');
  await row.getByLabel('Yellow').click();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.cdn-results .folder-tint',{state:'detached'});
  await page.click('.folder-card-name:text-is("home")');
  await shows('media','api/hello','index.html');
  await page.click('.folder-card-name:text-is("media")');
  await shows('raw','a b.png');
  await page.goBack();
  await shows('media','api/hello','index.html');
  await page.goForward();
  await act('More for folder home/media','Move');
  assert.equal(await page.locator('.cdn-tree [data-path="home/media/raw"]').count(),0,'not into itself');
  await page.click('.cdn-tree [data-path=""]');
  await page.click('.cdn-form [type=submit]');
  await page.waitForFunction(() => location.hash === '#/cdn/media');
  await shows('raw','a b.png');
  await act('More for folder media','Delete folder');
  await page.click('.confirm-dialog .btn-danger');
  await shows('home','raw','a b.png');
  await page.evaluate(() => { location.hash = '#/cdn/media/gone'; });
  await page.waitForFunction(() => location.hash === '#/cdn');
  await shows('home','raw','a b.png');
  await make('raw/functions');
  await page.waitForSelector('dialog',{state:'detached'});
  await page.goto(mock.url+'/#/cdn/raw/functions');
  await page.reload();
  await page.waitForSelector('.cdn-empty:has-text("This folder is empty")');
  await page.click('.cdn-crumbs a:text-is("All")');
  await shows('home','raw','a b.png');
  await page.fill('.cdn-tools input','index');
  await shows('index.html');
  await page.click('.cdn-main small a');
  await shows('api/hello','index.html');
  await page.reload();
  await shows('api/hello','index.html');
  // Picked in a search from different folders, both can go to the top level.
  await page.fill('.cdn-tools input','.');
  await shows('index.html','a b.png');
  await act('More for index.html','Select');
  await page.check('[aria-label="Select site/media/a b.png"]');
  await act('More for index.html','Select');
  await page.click('.cdn-picking .btn-primary');
  await page.click('.cdn-form [type=submit]');
  await page.waitForSelector('dialog',{state:'detached'});
  assert.deepEqual(cdn.list().items.filter(i => i.kind !== 'function').map(i => i.folder),['','']);
  cdn.move([cdn.list().items.find(i => i.path === 'index.html')!.id],'home');
  await page.goto(mock.url+'/#/cdn/home');
  await page.reload();
  await shows('api/hello','index.html');
  assert.deepEqual(links(),before);
  assert.equal(await page.locator('.cdn-links a').getAttribute('href'),'https://cdn.example.org/api/hello');

  let stopped = false;
  await page.route('**/v1/tubs', async route => {
    const response = await route.fetch();
    const tubs = await response.json();
    if (stopped) for (const service of tubs.find((t:{name:string})=>t.name==='flashdeck').services) {
      service.state='exited'; service.exitCode=0; service.health='';
    }
    return route.fulfill({json:tubs});
  });
  await page.route('**/v1/tubs/flashdeck/stop', route => { stopped = true; return route.fulfill({json:{}}); });
  await page.route('**/v1/tubs/flashdeck/start', route => { stopped = false; return route.fulfill({json:{}}); });
  await page.click('[data-nav=tubs]');
  for (const view of ['cards','table']) {
    const sel = view==='cards' ? '.fleet .tile[data-tub]' : '.tub-table tr[data-tub]';
    await page.click('[data-view='+view+']');
    await page.waitForSelector(sel);
    const order = () => page.locator(sel).evaluateAll(nodes => nodes.map(n=>n.getAttribute('data-tub')));
    const before = await order();
    const target = page.locator(sel+'[data-tub=flashdeck]');
    await target.hover();
    await target.locator('[aria-label=Stop]').click();
    await target.locator('[aria-label=Start]:enabled').waitFor();
    assert.deepEqual(await order(),before);
    await page.reload();
    await target.locator('[aria-label=Start]:enabled').waitFor({state:'attached'});
    assert.deepEqual(await order(),before);
    await target.hover();
    await target.locator('[aria-label=Start]').click();
    await target.locator('[aria-label=Stop]:enabled').waitFor({state:'attached'});
    assert.deepEqual(await order(),before);
  }
  assert.deepEqual(errors, []);
  console.log('PASS upload, expiry, page references, deletion, folders and stable stop/start order in cards and table');
} finally { await browser.close(); await mock.close(); await cdn.close(); }
