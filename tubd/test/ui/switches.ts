import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';

const mock=await startMock();
const browser=await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'});
try {
  for (const width of [390,1440]) {
    const p=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});
    p.setDefaultTimeout(7000);
    const flags:Record<string,boolean>={mqtt:false,turn:false,ports:false};
    await p.route('**/v1/relay/settings',async route=>{
      if(route.request().method()==='PUT') {
        const body=route.request().postDataJSON();
        assert.equal(body.kind,'toggle');
        flags[body.service]=body.enabled;
      }
      await route.fulfill({json:{configured:Object.keys(flags),switches:flags,members:[],targets:[],beta:true,tls:false}});
    });
    await p.goto(mock.url+'/#/settings/mesh');
    await p.waitForSelector('.mesh-current');
    await p.waitForSelector('[data-service=ports] [role=switch]');
    assert.equal(await p.locator(':is([data-section=mesh], [data-section=relay]) .svc-inc [role=switch]').count(),4);
    for (const service of ['mqtt','turn','ports','mqtt','ports','turn']) {
      const sw=p.locator('[data-service='+service+'] [role=switch]');
      const on=await sw.isChecked();
      await sw.click();
      await p.waitForSelector('[data-service='+service+'] input'+(on?':not(:checked)':':checked'));
      for(const key of Object.keys(flags)) assert.equal(await p.locator('[data-service='+key+'] input').isChecked(),flags[key]);
    }
    console.log('PASS',width,'Four service switches');
    await p.close();
  }
} finally {await browser.close();await mock.close();}
