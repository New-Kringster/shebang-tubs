// Draws the still Tubbie for the setup screens, the owner pages and Tubs
// Desktop with the same code as the dashboard, web/tubbie.js. Run it after
// changing that drawing:
//
//   npm run tubbie
//
// Writes web/brands/sailor.png. Uses the Chrome installed on the machine, or CHROME=/path/to/chrome.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const web = new URL('../web/', import.meta.url);
const code = await readFile(new URL('tubbie.js', web), 'utf8');
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage();
  const png = await page.evaluate(async (code) => {
    const { portrait } = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(code));
    // One dot per pixel at the setup screen's 152, doubled for sharp displays.
    const small = document.createElement('canvas'), large = document.createElement('canvas');
    portrait(small, 152);
    large.width = small.width * 2;
    large.height = small.height * 2;
    const x = large.getContext('2d')!;
    x.imageSmoothingEnabled = false;
    x.drawImage(small, 0, 0, large.width, large.height);
    return large.toDataURL('image/png').split(',')[1]!;
  }, code);
  await writeFile(new URL('brands/sailor.png', web), Buffer.from(png, 'base64'));
} finally {
  await browser.close();
}
