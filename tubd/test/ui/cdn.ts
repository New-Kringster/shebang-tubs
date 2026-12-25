// Exercise the new library and stop/start ordering with the real dashboard.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { Cdn } from '../../src/cdn.ts';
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
      const {name, code, expires} = req.postDataJSON();
      return route.fulfill({json:await cdn.put(name,Buffer.from(code),expires,true)});
    }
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
  await page.click('[aria-label="Delete cat.png"]');
  await page.click('.confirm-dialog .btn-danger');
  await page.waitForSelector('.cdn-links span:text("Missing")');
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
  console.log('PASS upload, expiry, page references, deletion and stable stop/start order in cards and table');
} finally { await browser.close(); await mock.close(); await cdn.close(); }
