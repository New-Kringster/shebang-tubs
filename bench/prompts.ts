// The benchmark's prompts, each as a person would type it, and the check that
// decides whether what the agent put online is usable. Checks drive a real
// browser against the public address the agent reports, using roles and text
// rather than selectors, since every agent builds its own page.

import type { Page, Browser } from 'playwright-core';

/**
 * Lets client-side rendering finish. A live app (chat over server-sent events or a long poll) never goes quiet
 * on the network, so quiet is waited for briefly, not required.
 */
const settle = (page: Page) => page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);

export type Check = (ctx: { page: Page; browser: Browser; url: string; token: string }) => Promise<void>;
export type Prompt = { id: string; prompt: string; check: Check };

/** The first text field and the first button on the page, filled and pressed. */
async function fillAndSubmit(page: Page, values: string[]) {
  const fields = page.locator('input[type="text"], input:not([type]), input[type="url"], textarea').filter({ visible: true });
  const n = await fields.count();
  if (n === 0) throw new Error('no text field on the page');
  for (let i = 0; i < values.length && i < n; i++) await fields.nth(i).fill(values[i]);
  // Several values but one field: the last value goes in it.
  if (n < values.length) await fields.nth(n - 1).fill(values.at(-1) ?? '');
  const submit = page.locator('button, input[type="submit"]').filter({ visible: true }).first();
  await submit.click();
}

export const PROMPTS: Prompt[] = [
  {
    id: 'guestbook',
    prompt:
      'Make me a guestbook website: visitors leave their name and a message, and everyone sees all the messages, newest first. Put it online so I can share the link with friends.',
    check: async ({ page, url, token }) => {
      await page.goto(url, { waitUntil: 'load' });
      await settle(page);
      await fillAndSubmit(page, [`Bench ${token.slice(0, 4)}`, `hello ${token}`]);
      await page.waitForTimeout(1500);
      await page.reload({ waitUntil: 'load' });
      await settle(page);
      if (!(await page.getByText(token).count())) throw new Error('the message was not there after a reload');
    },
  },
  {
    id: 'shortener',
    prompt:
      'I want my own link shortener: paste a long link, get a short one back that redirects to it. Put it online.',
    check: async ({ page, url, token }) => {
      const target = `https://example.com/?bench=${token}`;
      await page.goto(url, { waitUntil: 'load' });
      await settle(page);
      await fillAndSubmit(page, [target]);
      await page.waitForTimeout(1500);
      // The short link: a link or text on the page pointing at the app's own host, other than the page itself.
      const host = new URL(url).host;
      const candidates = await page.evaluate((h) => {
        const out: string[] = [];
        for (const a of Array.from(document.querySelectorAll('a[href]'))) out.push((a as HTMLAnchorElement).href);
        for (const el of Array.from(document.querySelectorAll('input, code, pre, span, p, div'))) {
          const t = (el as HTMLInputElement).value ?? el.textContent ?? '';
          for (const m of t.matchAll(/https?:\/\/[^\s"'<>]+/g)) out.push(m[0]);
        }
        return out.filter((u) => u.includes(h));
      }, host);
      const short = candidates.find((u) => u.replace(/\/$/, '') !== url.replace(/\/$/, '') && !u.includes('example.com'));
      if (!short) throw new Error('no short link on the page after submitting');
      await page.goto(short, { waitUntil: 'domcontentloaded' });
      if (!page.url().includes(token)) throw new Error(`the short link went to ${page.url()}, not the long one`);
    },
  },
  {
    id: 'chat',
    prompt:
      'Build a simple chat room website where people pick a nickname and chat in real time, messages showing up for everyone instantly without refreshing. Put it online.',
    check: async ({ browser, url, token }) => {
      const a = await (await browser.newContext()).newPage();
      const b = await (await browser.newContext()).newPage();
      await a.goto(url, { waitUntil: 'load' });
      await settle(a);
      await b.goto(url, { waitUntil: 'load' });
      await settle(b);
      // A nickname step, if there is one: fill it and go on, on both.
      // A field asking for a name, wherever it sits (a join form can share the page with the message box).
      const named = async (p: Page) => {
        const fields = p.locator('input[type="text"], input:not([type]), textarea').filter({ visible: true });
        for (let i = 0; i < (await fields.count()); i++) {
          const f = fields.nth(i);
          const hint = `${(await f.getAttribute('placeholder')) ?? ''} ${(await f.getAttribute('name')) ?? ''} ${(await f.getAttribute('id')) ?? ''} ${(await f.getAttribute('aria-label')) ?? ''}`;
          if (/nick|name|handle/i.test(hint)) return f;
        }
        return null;
      };
      for (const [p, nick] of [[a, 'alice'], [b, 'bob']] as const) {
        const f = await named(p);
        if (f) {
          await f.fill(nick);
          await f.press('Enter');
          await p.waitForTimeout(800);
        }
      }
      const nameField = await named(a);
      const fields = a.locator('input[type="text"], input:not([type]), textarea').filter({ visible: true });
      let field = fields.last();
      for (let i = (await fields.count()) - 1; i >= 0; i--) {
        if (!nameField || !(await fields.nth(i).evaluate((el, other) => el === other, await nameField.elementHandle()))) {
          field = fields.nth(i);
          break;
        }
      }
      await field.fill(`ping ${token}`);
      await field.press('Enter');
      await b.getByText(token).first().waitFor({ timeout: 10_000 }).catch(() => {
        throw new Error('a message sent in one browser did not appear in the other within 10 s');
      });
      await a.context().close();
      await b.context().close();
    },
  },
  {
    id: 'uploads',
    prompt:
      'Make a little photo drop: anyone with the link can upload an image, and the page shows a gallery of everything uploaded. Uploads must still be there after the app restarts. Put it online.',
    check: async ({ page, url, token }) => {
      // A 1x1 PNG, named after the token so it can be found again.
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      await page.goto(url, { waitUntil: 'load' });
      await settle(page);
      const input = page.locator('input[type="file"]').first();
      if (!(await input.count())) throw new Error('no file input on the page');
      await input.setInputFiles({ name: `bench-${token}.png`, mimeType: 'image/png', buffer: png });
      const submit = page.locator('button, input[type="submit"]').filter({ visible: true }).first();
      if (await submit.count()) await submit.click().catch(() => undefined);
      await page.waitForTimeout(2500);
      await page.reload({ waitUntil: 'load' });
      await settle(page);
      const srcs = await page.locator('img').evaluateAll((els) => els.map((e) => (e as HTMLImageElement).currentSrc || (e as HTMLImageElement).src));
      if (!srcs.length) throw new Error('no images in the gallery after uploading one');
      const res = await page.request.get(srcs.at(-1) ?? '');
      if (!res.ok() || !(res.headers()['content-type'] ?? '').startsWith('image/')) throw new Error(`the uploaded image does not load (${res.status()})`);
    },
  },
];
