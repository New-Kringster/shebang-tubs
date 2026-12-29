import {chromium} from 'playwright-core';
import {startMock} from './mock.ts';
import assert from 'node:assert/strict';

const mock=await startMock();
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try {
 for(const mobile of [false,true]){
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1500,height:1024},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce'});
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(4500);
  const mode=mobile?'mesh-private':'mesh-hosted';
  await page.context().addCookies([{name:'mock',value:mode,url:mock.url}]);
  await page.goto(mock.url+'/#/fleet/network');
  const frame=page.frameLocator('iframe.mesh-editor');
  const source=frame.locator('[data-handle="default"]').last();
  const open=()=>mobile?source.tap():source.click();
  await open();
  const search=frame.getByLabel('Find a destination');
  await search.fill('100.96.17.1');
  await frame.locator('.destination').filter({hasText:'notes-tub'}).click();
  await frame.getByText('Connect device to VLAN',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await open();
  await frame.locator('.destination').filter({hasText:'Studio link'}).click();
  await frame.getByRole('dialog',{name:'Share via Studio link'}).waitFor();
  await page.keyboard.press('Escape');
  await open();
  await frame.getByText('Create tunnel',{exact:true}).click();
  await frame.getByText('Join with code').click();
  await frame.getByLabel('Connect code').fill('EXAMPLE');
  await page.route('**/v1/mesh/*/tunnels',route=>route.fulfill({json:{id:'t-studio'}}));
  await frame.getByRole('button',{name:'Join',exact:true}).click();
  await frame.getByRole('dialog',{name:'Share via Studio link'}).waitFor();
  assert.match(await frame.locator('dialog p').first().innerText(),/network default/);
  await page.reload();
  await open();
  await frame.getByText('Create tunnel',{exact:true}).click();
  await frame.getByLabel('Tunnel name').fill('Studio link');
  await page.route('**/v1/mesh/*/tunnels',route=>route.fulfill({json:{id:'t-studio',code:'TESTCODE'}}));
  await frame.getByRole('button',{name:'Create code'}).click();
  await frame.getByText('One-time Connect code').waitFor();
  await frame.getByRole('button',{name:'Done',exact:true}).click();
  await frame.getByRole('button',{name:'Tunnel',exact:true}).click();
  await frame.getByRole('button',{name:'Studio link',exact:true}).click();
  await frame.getByRole('button',{name:'Connect default',exact:true}).click();
  await frame.getByRole('dialog',{name:'Share via Studio link'}).waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS',mode);
  await page.close();
 }
}finally{await browser.close();await mock.close();}
