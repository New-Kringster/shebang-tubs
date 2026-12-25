import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock=await startMock();
const browser=await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'});
try {
  for(const width of [390,1440]) {
    const page=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'});
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>console.error(e.message));
    await page.context().addCookies([{name:'mock',value:'relay-hosted',url:mock.url}]);
    await page.goto(mock.url+'/#/settings/mesh');
    await page.waitForSelector('.relay-ports h3 img');
    for(const [key,label] of Object.entries({broker:'Shebang MQTT & TURN',ports:'Shebang Port Relay'})){
      const heading=page.locator('[data-service='+key+'] h3').first();
      assert.equal(await heading.textContent(),label);
      assert.equal(await heading.locator('img').getAttribute('src'),'/brands/shebang.svg');
    }
    console.log('PASS',width,'hosted branding');
    await page.close();
  }
}finally{await browser.close();await mock.close();}
