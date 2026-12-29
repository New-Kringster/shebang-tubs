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
      ['relay-directory','Connect',{kind:'pair',peer:'west',host:'home.example.com'}],
      ['relay-wait','Cancel connection',{kind:'cancel'}],
    ] as const) {
      await p.context().addCookies([{name:'mock',value:mode,url:mock.url}]);
      await p.goto(mock.url+'/?state='+mode+'#/settings/relay');
      await p.click('[data-service=mqtt] .service-setup');
      if(mode==='relay-directory') {
        await p.click('.places [data-kind=join]');
        await p.locator('.head-choice').last().click();
        await p.getByText('Use SSH',{exact:true}).click();
        await p.getByText(/Copy the host’s node export/).waitFor();
      }
      assert.equal(writes.length,0);
      // One press: the owner is never asked to approve their own machine.
      const response=p.waitForResponse(r=>r.url().endsWith('/v1/relay/settings') && r.request().method()==='PUT');
      await p.locator('.relay-provider').getByRole('button',{name:action,exact:true}).click();
      await response;
      assert.equal(await p.locator('.confirm-dialog').count(),0);
      assert.deepEqual(writes.pop(),{...expected,service:"broker"});
    }
    // A connection still being made finishes on screen without a press.
    let done=false;
    await p.route('**/v1/relay/settings',r=>done?r.fulfill({json:{configured:['mqtt','turn'],kind:'join',privateKind:'join',beta:true,switches:{mqtt:true,turn:true},member:{name:'tubs-a',host:'relay.example.com',routes:[]},members:[],targets:[],directory:{heads:[]}}}):r.fallback());
    await p.goto(mock.url+'/?state=finish#/settings/relay');
    await p.getByText('Connecting to relay.example.com').waitFor();
    done=true;
    await p.getByText('Connected to relay.example.com').waitFor({timeout:12000});
    await p.locator('[data-service=mqtt] [role=switch]').waitFor();
    console.log('PASS',width,'select another head, manual setup, connect without approval, cancel');
    await p.close();
  }
} finally {await browser.close();await mock.close();}
