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
    await page.goto(mock.url+'/#/settings/relay');
    // What Shebang runs says so once, in the popup its row opens.
    for(const key of ['mqtt','turn','ports']){
      await page.click('[data-service='+key+'] .svc-name');
      const host=page.locator('.relay-dialog .service-host');
      assert.equal(await host.locator('strong').textContent(),'Shebang');
      assert.equal(await host.locator('img').getAttribute('src'),'/brands/shebang.svg');
      await page.keyboard.press('Escape');
      await host.waitFor({state:'detached'});
    }
    console.log('PASS',width,'hosted branding');
    await page.close();
  }
}finally{await browser.close();await mock.close();}
