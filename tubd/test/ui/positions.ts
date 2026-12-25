import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath:process.env.CHROME } : {channel:'chrome'});
try {
  for (const touch of [false,true]) {
    const page = await browser.newPage({hasTouch:touch,viewport:{width:touch?390:1440,height:900},reducedMotion:'reduce'});
    const errors:string[] = [];
    page.on('pageerror', e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    const params:string[]=[];
    await page.route('**/v1/fleet',route=>route.fulfill({json:{workers:[{id:'w',name:'office',online:true,tubs:[{name:'notes-db',mesh:'notes-db-office'},{name:'notes-print',mesh:'notes-print-office'}]}]}}));
    await page.route('**/v1/fleet/workers/w/tubs/*',route=>{
      const name = route.request().url().split('/').pop()!;
      const action = route.request().postDataJSON().operation;
      if (action !== 'get') params.push(name+'/'+action);
      return route.fulfill({json:{result:{name,mesh:name+'-office',project:name==='notes-db'?'notes':'unrelated',services:[{state:'running'}]}}});
    });
    await page.route('**/v1/tubs', async route => {
      const res = await route.fetch();
      const tubs = await res.json();
      if (params.includes('notes/stop')) tubs.find((t:{name:string})=>t.name==='notes').services = [{state:'exited'}];
      return route.fulfill({json:tubs});
    });
    await page.route('**/v1/tubs/*/start',route=>{params.push(route.request().url().split('/').slice(-2).join('/'));return route.fulfill({json:{}});});
    await page.route('**/v1/tubs/*/stop',route=>{params.push(route.request().url().split('/').slice(-2).join('/'));return route.fulfill({json:{}});});
    await page.goto(mock.url+'/#/tubs');
    const cards = page.locator('.fleet .tile[data-tub]');
    await cards.first().waitFor();
    const order = ()=>cards.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-tub')));
    const before=await order();
    const changed = [before[1],before[0],...before.slice(2)];
    async function checkDrag() {
      assert.equal(await page.locator('.floating-tub').count(),1);
      assert.deepEqual(await order(),changed);
    }
    await cards.first().scrollIntoViewIfNeeded();
    const from=(await cards.first().boundingBox())!;
    const to=(await cards.nth(1).boundingBox())!;
    const a={x:from.x+40,y:from.y+35};
    // Past the next tile's middle: over the middle it would make a folder.
    const b=touch?{x:to.x+40,y:to.y+35+to.height*.38}:{x:to.x+40+to.width*.38,y:to.y+35};
    if (touch) {
      const session=await page.context().newCDPSession(page);
      await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[a]});
      await page.waitForSelector('.picked');
      await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[b]});
      await checkDrag();
      await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    } else {
      await page.mouse.move(a.x,a.y); await page.mouse.down();
      await page.waitForSelector('.picked');
      await page.mouse.move(b.x,b.y,{steps:5}); await checkDrag(); await page.mouse.up();
    }
    assert.deepEqual(await order(),changed);
    assert.equal(await page.locator('.fleet.arranging').count(),1);
    await page.locator('.finish-arranging').click();
    assert.equal(await page.locator('.fleet.arranging').count(),0);
    await page.reload(); await cards.first().waitFor();
    assert.deepEqual(await order(),changed);
    await cards.first().locator('.tile-name').click({delay:550});
    await page.waitForSelector('.picked');
    await cards.nth(1).click();
    assert.deepEqual(await order(),before);
    await page.locator('.project-actions').getByText('Stop all').click();
    await page.waitForSelector('.project-actions button:enabled');
    assert.deepEqual(params,['notes/stop','notes-db/stop']);
    assert.ok(await page.locator('.project-link').getAttribute('href'));
    await page.click('.project-heading');
    await page.waitForSelector('.project-head .project-actions');
    await page.locator('.project-actions').getByText('Start all').click();
    await page.waitForSelector('.project-actions button:enabled');
    assert.deepEqual(params,['notes/stop','notes-db/stop','notes/start']);
    assert.deepEqual(errors,[]);
    console.log('PASS',touch?'touch':'mouse','drag, reload, tap placement, project links and scoped bulk start and stop');
    await page.unrouteAll({behavior:'wait'});
    await page.close();
  }
} finally { await browser.close(); await mock.close(); }
