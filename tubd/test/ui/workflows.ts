import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';
const mock=await startMock();
const browser=await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'});
try {
  for (const width of [390,1440]) {
    const p=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});
    p.setDefaultTimeout(9000);
    const errors:string[]=[];
    p.on('pageerror',err=>errors.push(err.message));
    await p.route('**/v1/github/repos',route=>route.fulfill({status:424,json:{error:'GitHub refused the token'}}));
    await p.goto(mock.url+'/#/tubs');
    await p.waitForSelector('.fleet .tile[data-tub]');
    await p.getByRole('button',{name:'From GitHub'}).click();
    await p.waitForSelector('.github-rejected');
    assert.equal(await p.locator('.auth').count(),0);
    assert.equal(await p.locator('dialog select').count(),0);
    await p.keyboard.press('Escape');
    await p.route('**/v1/tubs',async route=>{await new Promise(r=>setTimeout(r,300));await route.continue();});
    for (const [view,ready] of [['table','.tub-table tbody tr'],['cards','.fleet .tile[data-tub]']]) {
      await p.click('.view-opt[data-view='+view+']');
      await p.waitForSelector('.view-loading');
      await p.waitForSelector('.view-loading',{state:'detached'});
      await p.waitForSelector(ready);
      assert.equal(await p.evaluate(()=>localStorage.getItem('tubs.view')),view);
    }
    await p.goto(mock.url+'/#/templates');
    await p.click('.tpl-more');
    const count=await p.locator('.tpl-card').count();
    const decoded=await p.locator('.tpl-mark img').evaluateAll(nodes=>Promise.all(nodes.map(async node=>{
      const img=node as HTMLImageElement;
      img.loading='eager';
      await img.decode();
      return img.naturalWidth>0;
    })));
    assert.equal(decoded.filter(Boolean).length,count);
    await p.goto(mock.url+'/#/settings/mesh');
    await p.waitForSelector('.service-setup');
    assert.deepEqual(await p.locator('.relay-grid > [data-service] .relay-heading h3').allTextContents(),['Mesh','MQTT & TURN','Port relay','Email']);
    await p.click('[data-service=ports] .service-setup');
    await p.click('.relay-options [data-kind=shebang]');
    await p.getByRole('button',{name:'Set up Port relay',exact:true}).waitFor();
    await p.context().addCookies([{name:'mock',value:'public',url:mock.url}]);
    await p.reload();
    await p.click('[data-service=broker] .service-setup');
    assert.equal(await p.locator('.relay-options [data-kind=shebang]').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'GitHub, grid/list,',count,'template images, four mesh and relay cards and beta gating');
    await p.close();
  }
} finally { await browser.close(); await mock.close(); }
