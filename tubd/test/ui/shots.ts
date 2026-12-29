// Screenshots of the dashboard for a person to check, at a desktop and a
// phone size, against the stand-in tubd in mock.ts. Run after any change to
// web/ and look at the result before calling the change done:
//
//   npm run shots                  every screen
//   npm run shots -- settings tub  only screens whose name contains a word
//   SHOTS_WORKERS=4 npm run shots  parallel captures with separate mock servers
//
// Writes .shots/<screen>.<desktop|mobile>.png and .shots/index.html (a
// contact sheet), and fails when a page throws, logs an error, or scrolls
// sideways on a phone. Uses the Chrome installed on the machine (playwright-core
// downloads no browser); CHROME=/path/to/chrome picks another.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';
import { SCREENS } from './screens.ts';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../.shots');

const SIZES = [
  { tag: 'desktop', width: 1440, height: 900, mobile: false },
  { tag: 'mobile', width: 390, height: 844, mobile: true },
] as const;

const words = process.argv.slice(2);
const screens = words.length ? SCREENS.filter((s) => words.some((w) => s.name.includes(w))) : SCREENS;
if (!screens.length) {
  console.error(`no screen matches ${words.join(', ')}; screens: ${SCREENS.map((s) => s.name).join(', ')}`);
  process.exit(2);
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const workerCount = Number(process.env.SHOTS_WORKERS ?? 1);
if (!Number.isInteger(workerCount) || workerCount < 1 || workerCount > 8) throw new Error('SHOTS_WORKERS must be between 1 and 8');
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const problems: string[] = [];
const shots: { screen: string; tag: string; file: string }[] = [];
// Workers take one job at a time, with a private mock so actions in one
// page cannot change what a concurrent capture sees.
const jobs = SIZES.flatMap(size => screens.map(s => ({ size, s })));
async function capture() {
  const mock = await startMock();
  try {
    for (let job; (job = jobs.shift()); ) {
      const { size, s } = job;
      const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, hasTouch: size.mobile, deviceScaleFactor: size.mobile ? 2 : 1 });
      await ctx.addCookies([{ name: 'mock', value: s.mode ?? 'all', url: mock.url }]);
      const page = await ctx.newPage();
      const where = `${s.name} (${size.tag})`;
      page.on('pageerror', (e) => problems.push(`${where}: ${e.message}`));
      page.on('console', (m) => {
        // A 401 is how the sign-in screens find out nobody is signed in.
        if (m.type() === 'error' && !/status of 401/.test(m.text()) && !(s.name === 'github-rejected' && /status of 424/.test(m.text())) && !(s.name === 'settings-rename-refused' && /status of 409/.test(m.text())) && !(s.name === 'settings-restarts-cut' && /ERR_FAILED/.test(m.text())) && !(s.name === 'tub-deploys-offline' && /status of 502/.test(m.text())) && !(s.mode === 'older' && /status of 40[45]/.test(m.text()))) problems.push(`${where}: console: ${m.text()}`);
      });
      try {
        // Wording opens the editor directly. Photograph it in the actual dashboard.
        const editor = s.hash.startsWith('mesh/index.html');
        await page.goto(mock.url + '/' + (editor ? s.hash.slice('mesh/index.html'.length) || '#/fleet/network' : s.hash));
        if (editor) {
          const frame = await (await page.waitForSelector('iframe.mesh-editor')).contentFrame();
          if (!frame) throw new Error('The network map did not open');
          await frame.waitForSelector(s.ready, { timeout: 10_000 });
          if (s.editorThen) await s.editorThen(frame);
        } else await page.waitForSelector(s.ready, { timeout: 10_000 });
        if (s.then) await s.then(page);
        await page.waitForTimeout(900); // fonts, the sea's first frames, animations settling
        // A full-page capture draws fixed things only where the screen was: stretch the sidebar down the whole page, as scrolling would show it.
        // (Through the CSSOM: tubd's Content-Security-Policy refuses an injected style tag, as it should.)
        if (!size.mobile && !s.screenOnly) {
          await page.evaluate(() => {
            const side = document.querySelector<HTMLElement>('.side');
            if (!side || side.hidden) return;
            side.style.setProperty('transition', 'none', 'important');
            side.style.setProperty('position', 'absolute', 'important');
            side.style.setProperty('bottom', 'auto', 'important');
            side.style.setProperty('height', `${document.documentElement.scrollHeight}px`, 'important');
          });
        }
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (size.mobile && wide > 0) problems.push(`${where}: scrolls sideways by ${wide}px`);
        const file = `${s.name}.${size.tag}.png`;
        await page.screenshot({ path: path.join(OUT, file), fullPage: !s.screenOnly });
        shots.push({ screen: s.name, tag: size.tag, file });
        if (shots.length % 50 === 0) console.log(`Captured ${shots.length} of ${screens.length * SIZES.length} screens`);
      } catch (err) {
        problems.push(`${where}: ${process.env.SHOTS_FULL ? (err as Error).message : (err as Error).message.split('\n')[0]}`);
      }
      await ctx.close();
    }
  } finally {
    await mock.close();
  }
}
try {
  await Promise.all(Array.from({ length: Math.min(workerCount, jobs.length) }, capture));
} finally {
  await browser.close();
}

const rows = screens
  .map((s) => {
    const cell = (tag: string) => {
      const f = shots.find((x) => x.screen === s.name && x.tag === tag);
      return f ? `<a href="${f.file}"><img src="${f.file}" class="${tag}" alt=""></a>` : '<p>missing</p>';
    };
    return `<section><h2>${s.name}</h2><div>${cell('desktop')}${cell('mobile')}</div></section>`;
  })
  .join('\n');
await writeFile(
  path.join(OUT, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>tubd screens</title><style>body{background:#111;color:#ddd;font:14px system-ui;margin:24px}section{margin-bottom:36px}div{display:flex;gap:20px;align-items:flex-start}img{border:1px solid #333;border-radius:8px;display:block}img.desktop{width:720px}img.mobile{width:195px}</style>
<h1>tubd screens</h1>${problems.length ? `<pre style="color:#f77">${problems.join('\n')}</pre>` : '<p>No problems found.</p>'}
${rows}
`,
);
for (const s of shots) console.log(path.join(OUT, s.file));
console.log(`\n${shots.length} screenshots, contact sheet: ${path.join(OUT, 'index.html')}`);
if (problems.length) {
  console.error(`\n${problems.length} problem${problems.length === 1 ? '' : 's'}:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
