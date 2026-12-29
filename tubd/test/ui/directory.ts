import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';

const mock=await startMock();
const browser=await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'});
try {
  for (const width of [390,1440]) {
    const p=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});
    p.setDefaultTimeout(8000);
    const writes:unknown[]=[];
    await p.route('**/v1/relay/settings', async route=>{
      if (route.request().method()==='PUT') writes.push(route.request().postDataJSON());
      await route.continue();
    });
    for(const [mode,action,expected] of [
      ['relay-directory','Ask to join',{kind:'request',peer:'west',host:'home.example.com'}],
      ['relay-host','Approve',{kind:'approve',peer:'r_f4hmks'}],
      ['relay-ready','Join',{kind:'accept',peer:'r_f4hmks',host:'relay.example.com'}],
    ] as const) {
      await p.context().addCookies([{name:'mock',value:mode,url:mock.url}]);
      await p.goto(mock.url+'/?state='+mode+'#/settings/mesh');
      if(mode==='relay-host')await p.click('[data-service=mqtt] .svc-name');
      await p.click(mode==='relay-host'?'.relay-dialog .service-setup':'[data-service=mqtt] .service-setup');
      if(mode==='relay-directory') {
        await p.click('.places [data-kind=join]');
        await p.locator('.head-choice').last().click();
        await p.getByText('Use SSH',{exact:true}).click();
        await p.getByText(/Copy the host’s node export/).waitFor();
      }
      await p.locator('.relay-provider').getByRole('button',{name:action,exact:true}).click();
      assert.equal(writes.length,0);
      const response=p.waitForResponse(r=>r.url().endsWith('/v1/relay/settings') && r.request().method()==='PUT');
      await p.locator('.confirm-dialog .btn-primary').click();
      await response;
      assert.deepEqual(writes.pop(),{...expected,service:"broker"});
    }
    console.log('PASS',width,'select another head, manual setup, approve, join');
    await p.close();
  }
} finally {await browser.close();await mock.close();}
