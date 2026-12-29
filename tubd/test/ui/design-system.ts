// Assemble an offline guide from the shipped UI. Read the same screenshots
// a reviewer sees, so the examples include real labels, wrapping and cutouts.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const read = (path: string) => readFile(path, 'utf8');
const inline = async (path: string, mime: string) => 'data:' + mime + ';base64,' + (await readFile(path)).toString('base64');
const app = await read('web/app.js');
const index = await read('web/index.html');
// Only include the view helpers. Never start a session, poll, or send a change.
function part(source: string, start: string, end: string) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, 'Missing dashboard fragment between ' + start + ' and ' + end);
  return source.slice(a, b);
}
const plain = (source: string) => source.replace(/^import .*\n/gm, '').replace(/^export /gm, '');
const helpers = [
  part(app, 'function h(tag', 'const main ='),
  part(app, 'const SVG_NS', '// ---- Hover notes'),
  part(app, '/** "1.5 GB", "512 MB" for memory figures', '/** A tub\'s mode in a few words'),
  part(app, 'const openMore = ', '/** A settings section\'s one action'),
  part(app, '// Slider stops', "/**\n * What the tub uses (`el`, a card o"),
  // The drawing keeps its own scope, since its names are short.
  'const { drawMascot } = (() => {\n' + plain(await read('web/tubbie.js')) + '\nreturn { drawMascot };\n})();',
  ...(await Promise.all(['tide', 'pressure'].map(async name => plain(await read('web/' + name + '.js'))))),
].join('\n');
const css = [await read('web/style.css'), await read('web/tide.css')].join('\n')
  .replaceAll('/fonts/Archivo-latin.woff2', await inline('web/fonts/Archivo-latin.woff2', 'font/woff2'))
  .replaceAll('/brands/sailor-hat.svg', await inline('web/brands/sailor-hat.svg', 'image/svg+xml'));
const readCSS = await read('../docs/system/guide.css');
const readJS = await read('../docs/system/guide.js');
const license = await read('web/fonts/OFL.txt');
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const output = resolve('.shots/design-system.html');
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) errors.push('External request ' + request.url());
  });
  const examples: Record<string, string> = {};
  const screens = ['overview', 'overview-advanced', 'tub', 'tub-limits', 'settings-network', 'settings-snapshots', 'settings-agents-setup'];
  for (const screen of screens) {
    for (const device of ['desktop', 'mobile']) {
      const key = screen + '.' + device;
      const png = await inline('.shots/' + key + '.png', 'image/png');
      examples[key] = await page.evaluate(async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext('2d')!.drawImage(image, 0, 0);
        return canvas.toDataURL('image/webp', 0.91);
      }, png);
    }
  }
  const html = (await read('../docs/system/guide.html'))
    .replace('/* dashboard CSS */', () => css)
    .replace('/* guide CSS */', () => readCSS)
    .replace('<!-- artwork -->', () => part(index, '<div class="tide-sea">', '<section class="server">'))
    .replace('/* helpers */', () => helpers)
    .replace('/* examples */', () => 'const examples = ' + JSON.stringify(examples))
    .replace('/* guide JS */', () => readJS)
    .replace('<!-- font license -->', () => license)
    .replace(/[ \t]+$/gm, '');
  await writeFile(output, html);
  await page.goto(pathToFileURL(output).href);
  page.setDefaultTimeout(4000);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ['identity', 'foundations', 'controls', 'layouts']) {
      await page.locator('a[href="#' + name + '"]').click();
      await page.waitForSelector('a[aria-current][href="#' + name + '"]');
      await page.waitForSelector('#' + name + ':visible');
      if (name === 'layouts') await page.locator('#sample').evaluate((img: HTMLImageElement) => img.decode());
      await page.mouse.move(0, 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, name + ' overflow');
      if (width !== 320) await page.screenshot({ path: '.shots/system-' + name + '-' + width + '.png', fullPage: true });
      if (name === 'identity') {
        for (const [label, state] of [['Critical', '2'], ['Unavailable', '3'], ['Comfortable', '0'], ['Sweating', '1']]) {
          await page.getByRole('button', { name: new RegExp(label!) }).click();
          assert.equal(await page.locator('#tubbie').getAttribute('data-state'), state);
        }
        await page.locator('.help').click();
        await page.locator('dialog[open]').waitFor();
        await page.keyboard.press('Escape');
      }
      if (name === 'foundations') {
        await page.locator('#tones button').first().click();
        assert.match(await page.locator('#css-value').innerText(), /--ok: oklch/);
        await page.locator('#neutrals button').first().click();
      }
      if (name === 'controls') {
        await page.locator('[name=cpus]').fill('5.7');
        const slider = page.getByRole('slider', { name: 'CPU' });
        assert.equal(await slider.getAttribute('aria-valuetext'), '5.7%');
        await slider.press('End');
        assert.equal(await page.locator('[name=cpus]').inputValue(), '100');
        await page.locator('[name=memory]').fill('512M');
        await page.locator('#save').click();
        assert.match(await page.locator('#feedback').innerText(), /must fit/);
        await page.locator('#reset').click();
        assert.equal(await page.locator('[name=cpus]').inputValue(), '6.25');
      }
      if (name === 'layouts') {
        for (const device of ['mobile', 'desktop']) {
          await page.locator('[data-device="' + device + '"]').click();
          for (const key of [...screens].reverse()) {
            await page.locator('[data-screen="' + key + '"]').click();
            await page.locator('#sample').evaluate((img: HTMLImageElement) => img.decode());
            assert.equal(await page.locator('#sample').getAttribute('data-key'), key + '.' + device);
          }
        }
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log('Verified offline examples at 1440, 390 and 320 px. ' + output);
} finally {
  await browser.close();
}
