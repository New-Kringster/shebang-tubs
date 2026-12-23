import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';

const mock=await startMock();
const browser=await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'});
try {
  for (const width of [390,1440]) {
    const p=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});
    p.setDefaultTimeout(7000);
    const writes:string[]=[];
    await p.context().addCookies([{name:'mock',value:'mesh-off',url:mock.url}]);
    await p.goto(mock.url+'/#/settings/mesh');
    await p.waitForSelector('.mesh-setup-open');
    await p.waitForSelector('.service-setup');
    assert.equal(await p.locator('.relay-heading').getByRole('button',{name:'Setup',exact:true}).count(),3);
    assert.equal(await p.locator('.relay-heading [role=switch]').count(),0);
    await p.click('.mesh-setup-open');
    await p.locator('.mesh-heads .seg-opt').last().click();
    await p.locator('.head-choice').first().click();
    assert.equal(await p.locator('.mesh-head-fields details input').inputValue(),'https://studio.example.com');
    await p.keyboard.press('Escape');
    await p.context().addCookies([{name:'mock',value:'relay-host',url:mock.url}]);
    await p.route('**/v1/relay/apps**',async r=>{
      if (r.request().method()==='DELETE') {
        writes.push(r.request().url().slice(mock.url.length));
        return r.fulfill({json:{removed:true}});
      }
      return r.fulfill({json:writes.length?[]:[{name:'notes',grant:'abc',services:['mqtt'],hosted:false}]});
    });
    await p.reload();
    await p.locator('[data-service=mqtt]').getByRole('button',{name:'Apps'}).click();
    await p.locator('.grant-row button').click();
    await p.locator('.confirm-dialog').getByText('Cancel').click();
    assert.deepEqual(writes,[]);
    await p.locator('.grant-row button').click();
    await p.locator('.confirm-dialog').getByText('Remove access').click();
    await p.getByText('No apps connected.').waitFor();
    assert.deepEqual(writes,['/v1/relay/apps/notes/mqtt?grant=abc']);
    console.log('PASS',width,'first setup, mesh head selection, cancel and revoke app access');
    await p.close();
  }
} finally {await browser.close();await mock.close();}
