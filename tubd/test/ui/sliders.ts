// Run with node test/ui/sliders.ts. The mock receives the same requests as tubd.
import assert from 'node:assert/strict';
import { chromium, type Locator } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', hasTouch: true });
  p.setDefaultTimeout(8000);
  const errors: string[] = [];
  const writes: unknown[] = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('request', r => {
    const path = new URL(r.url()).pathname;
    if (r.method() === 'PUT' && /\/(limits|disk|snapshots\/defaults)$/.test(path)) writes.push([path, r.postDataJSON()]);
  });
  const drag = async (control: Locator) => {
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    assert.ok(box);
    const fraction = await control.evaluate((el: HTMLInputElement) => Number(el.value) / Number(el.max));
    const y = box.y + box.height / 2;
    await p.mouse.move(box.x + 11 + fraction * (box.width - 22), y);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width * .65, y, { steps: 8 });
    await p.mouse.up();
  };
  const submit = async (button: Locator) => {
    const [response] = await Promise.all([p.waitForResponse(r => r.request().method() === 'PUT'), button.click()]);
    assert.equal(response.status(), 200);
  };
  await p.goto(mock.url + '/#/tub/flashdeck/limits');
  const caps = p.locator('.limits-form');
  const rail = (name: string) => caps.getByRole('slider', { name, exact: true });
  const exact = (name: string) => caps.locator('input[name="' + name + '"]');
  const save = p.locator('.limits-form [type=submit]');
  await drag(rail('CPU'));
  assert.ok(Number(await exact('cpus').inputValue()) > 6.25);
  await rail('CPU').press('Home');
  assert.equal(await exact('cpus').inputValue(), '');
  await rail('CPU').press('ArrowRight');
  assert.equal(await exact('cpus').inputValue(), '0.5');
  await rail('CPU').press('End');
  assert.equal(await exact('cpus').inputValue(), '100');
  await exact('cpus').fill('140');
  await save.click();
  assert.match(await p.locator('.limits-form .form-error').innerText(), /up to 100%/);
  // A share of the whole machine here, and cores for tubd: 5.7% of its 24.
  await exact('cpus').fill('5.7');
  assert.equal(await rail('CPU').getAttribute('aria-valuetext'), '5.7%');
  await exact('memory').fill('512M');
  await save.click();
  assert.match(await p.locator('.limits-form .form-error').innerText(), /slow-down point/);
  assert.equal(await exact('memoryHigh').inputValue(), '768M');
  // Its mistake is in the folded part, which opened to show it.
  await exact('memory').fill('1.5GiB');
  await rail('Slows down at').press('End');
  assert.equal(await exact('memoryHigh').inputValue(), '1536M');
  await rail('Protected memory').press('ArrowRight');
  assert.equal(await exact('memoryLow').inputValue(), '32M');
  await rail('Processes').press('Home');
  assert.deepEqual(writes, []);
  await submit(save);
  assert.deepEqual(writes.pop(), ['/v1/tubs/flashdeck/limits', {
    mode: 'capped', cpus: 1.37, memory: '1.5GiB', memoryHigh: '1536M', memoryLow: '32M',
  }]);

  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(mock.url + '/#/tub/notes/limits');
  const disk = p.locator('.disk-grow');
  const raise = disk.getByRole('button', { name: 'Raise' });
  assert.ok(await raise.isHidden());
  const maximum = disk.locator('.slider-exact');
  await maximum.fill('255G');
  await raise.click();
  assert.ok(await maximum.evaluate((el: HTMLInputElement) => !el.validity.valid));
  await maximum.fill('');
  await disk.getByRole('slider').tap();
  assert.ok(parseFloat(await maximum.inputValue()) > 256);
  await maximum.fill('300.5G');
  assert.deepEqual(writes, []);
  await submit(raise);
  assert.deepEqual(writes.pop(), ['/v1/tubs/notes/disk', { maxBytes: '300.5G' }]);

  for (const instance of [false, true]) {
    await p.goto(mock.url + (instance ? '/#/settings/snapshots' : '/#/tub/notes/schedule'));
    await p.locator(instance ? '[data-section=snapshots] .btn' : '[data-section=schedule] .btn', { hasText: 'Change' }).click();
    const dialog = p.locator('dialog[open]');
    const fields = dialog.locator('.slider-exact');
    const sliders = dialog.getByRole('slider');
    await sliders.first().press('ArrowRight');
    assert.equal(await fields.first().inputValue(), '11');
    await fields.nth(1).fill('192.125');
    assert.equal(await sliders.nth(1).getAttribute('aria-valuetext'), '192.125 GB');
    await sliders.nth(2).press('Home');
    assert.equal(await fields.nth(2).inputValue(), '0');
    if (instance) await fields.nth(2).fill('1.5');
    assert.deepEqual(writes, []);
    await submit(dialog.locator('button[type=submit]'));
    assert.deepEqual(writes.pop(), [instance ? '/v1/snapshots/defaults' : '/v1/tubs/notes/snapshots/limits',
      { maxCount: 11, maxBytes: 192.125 * 1024 ** 3, everyHours: instance ? 1.5 : 0 }]);
    await dialog.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(errors, []);
  console.log('Sliders passed: drag, touch, keyboard, exact values, validation and explicit saves.');
} finally {
  await browser.close();
  await mock.close();
}
