// Checks a tub's pages in a real browser, for the agent building it: `shebang-tubs browse <tub>`.
//
// tubd starts a headless Chrome in a throwaway container on the tub's own network, drives it over
// the DevTools protocol (Node's WebSocket, no library), and opens each page at a phone's width
// (390 px) and a desktop's (1280 px). Each page reports what an agent can't see from curl:
// console errors and uncaught exceptions, requests that failed, sideways scrolling, tap targets
// under 40 px, text under 4.5:1 contrast, images without alt text, unlabelled fields and nameless
// buttons (the guide's ui topic). Signed in, it first follows a test sign-in link (tub.test-login),
// so the same browser carries the session to every page. The container goes when the check ends.
import { randomBytes } from 'node:crypto';
import { TubError } from './errors.ts';
import { connectNetwork } from './docker-net.ts';

/** Pinned, so every check runs the same Chrome. About 600 MB, pulled on the first check. */
export const CHECK_IMAGE = 'chromedp/headless-shell:160.0.8195.19';
export const CHECK_LABEL = 'tubs.check';
const DEVTOOLS_PORT = 9222;
export const PHONE = 390;
export const DESKTOP = 1280;
export const MAX_PAGES = 20;
const DEFAULT_PAGES = 8;
const NAV_MS = 20_000;
const QUIET_MS = 500;
const SETTLE_MAX_MS = 5_000;
export const CHECK_SECONDS = 180;
const CHECK_MS = CHECK_SECONDS * 1000;
const EXAMPLES = 5;
/** Links a crawl never follows: they sign out or delete. */
const RISKY = /(log|sign)[-_]?(out|off)|delete|remove|destroy|unsubscribe/i;

export interface CheckInput {
  /** Paths to open, each starting with /. Without them: the start page and the same-site links it has. */
  paths?: string[];
  /** How many pages at most when following links (default 8, at most 20). */
  pages?: number;
  /** Sign in as a test user first (shebang account sign-in only). */
  signedIn?: boolean;
  /** With signedIn: a new test user instead of the last one. */
  fresh?: boolean;
  /** With signedIn: the path that starts sign-in (default tub.yaml auth.login or /). */
  start?: string;
  /** Screenshots of each page at both widths, as base64 JPEG. */
  shots?: boolean;
}

export interface Failed {
  url: string;
  status?: number;
  error?: string;
}

export interface Width {
  width: number;
  /** The page scrolls sideways: by how many px, and the element that pokes out furthest. */
  sideways?: { by: number; element: string };
  /** At the phone's width: tap targets under 40 px. */
  smallTargets?: { count: number; examples: string[] };
  /** A JPEG screenshot of the first screen, base64, when shots was asked for. */
  shot?: string;
}

export interface PageCheck {
  path: string;
  /** These responses get HTTP checks only. They have no page layout to audit. */
  kind?: 'json' | 'download';
  /** The HTTP status of the page itself. */
  status?: number;
  /** Where it ended, when it redirected away from path. */
  finalUrl?: string;
  title?: string;
  /** Until the page loaded and its requests went quiet. */
  ms: number;
  /** Console errors and uncaught exceptions. */
  errors: string[];
  /** Requests that failed or answered 400 or more. */
  failed: Failed[];
  phone: Width;
  desktop: Width;
  /** Everything worth fixing on this page, one line each. */
  issues: string[];
}

export interface CheckReport {
  tub: string;
  /** Where the pages were opened. */
  base: string;
  signedIn: boolean;
  user?: { id: string; email?: string };
  pages: PageCheck[];
  /** Every page's issues, as "<path>: <issue>". Empty when all is well. */
  problems: string[];
  ms: number;
}

/** Where a check opens a tub, from the store. */
export interface CheckTarget {
  /** https://<address> when it has one, else http://<service ip>:<port> on its network. */
  base: string;
  /** A Docker network of the tub's that the browser joins. */
  network: string;
}

export interface TestLoginLink {
  url: string;
  user: { id: string; email?: string };
  start: string;
}

export interface CheckDeps {
  /** Stable across restarts, distinct for every tubd sharing this Docker daemon. */
  instance: string;
  /** Runs docker with these arguments and gives its output. */
  docker: (args: string[]) => Promise<string>;
  /** tubd's own container when it runs in Docker: it joins the network to reach the browser. */
  self?: string;
  target: (tub: string) => Promise<CheckTarget>;
  testLogin: (tub: string, o: { start?: string; fresh?: boolean }) => Promise<TestLoginLink>;
  /** For tests: an image other than CHECK_IMAGE. */
  image?: string;
}

// ---- The DevTools protocol ------------------------------------------------

type Params = Record<string, unknown>;

/** One page's DevTools connection: commands with answers, and events. */
export class Cdp {
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly listeners = new Map<string, Set<(p: any) => void>>();
  private closed = false;

  private readonly ws: WebSocket;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown };
      if (msg.id !== undefined) {
        const w = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (msg.error) w?.reject(new Error(msg.error.message));
        else w?.resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      }
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const w of this.waiting.values()) w.reject(new Error('the browser closed the connection'));
      this.waiting.clear();
    });
  }

  static open(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => reject(new Error('could not reach the browser')), { once: true });
    });
  }

  send<T = any>(method: string, params: Params = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('the browser closed the connection'));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, fn: (p: any) => void): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  close(): void {
    this.closed = true;
    this.ws.close();
  }
}

// ---- What a page shows ----------------------------------------------------

/** What the audit script finds at one width. Runs in the page: keep it self-contained. */
export interface Audit {
  title: string;
  lang: string;
  viewport: boolean;
  sideways?: { by: number; element: string };
  small: { count: number; examples: string[] };
  contrast: { count: number; examples: string[] };
  noAlt: { count: number; examples: string[] };
  unlabelled: { count: number; examples: string[] };
  unnamed: { count: number; examples: string[] };
  links: string[];
}

/** Runs in the page, so plain browser JavaScript; returns an Audit. */
export const AUDIT = String.raw`(phone) => {
  const W = document.documentElement.clientWidth || innerWidth;
  const N = ${EXAMPLES};
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '');
  const shown = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0; };
  const list = () => ({ count: 0, examples: [] });
  const add = (l, text) => { l.count++; if (l.examples.length < N) l.examples.push(text); };
  const text = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  // What a person would call a control: its label for a field, its text for a button or link.
  const what = (el) => {
    if (el.matches('input, select, textarea')) {
      // A label around the field holds the field too: its words without the field's (a select's options).
      const around = el.closest('label');
      let wrapped = '';
      if (around) { const c = around.cloneNode(true); c.querySelectorAll('input, select, textarea').forEach((x) => x.remove()); wrapped = c.textContent || ''; }
      const l = el.getAttribute('aria-label') || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.innerText) || wrapped.trim() || el.getAttribute('name') || el.getAttribute('placeholder') || '';
      return name(el) + (l.trim() ? ' "' + l.replace(/\s+/g, ' ').trim().slice(0, 30) + '"' : '');
    }
    const t = text(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '';
    return name(el) + (t ? ' "' + t.slice(0, 30) + '"' : '');
  };
  const out = { title: document.title, lang: document.documentElement.lang || '', viewport: !!document.querySelector('meta[name="viewport"]'), small: list(), contrast: list(), noAlt: list(), unlabelled: list(), unnamed: list(), links: [] };
  const all = [...document.body.querySelectorAll('*')].slice(0, 5000);

  // Sideways scrolling: the element that pokes out furthest, not counting ones inside a box that scrolls or clips.
  const over = document.documentElement.scrollWidth - W;
  if (over > 1) {
    let worst = null, right = 0;
    const clipped = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const x = getComputedStyle(p).overflowX; if (x !== 'visible') return true; } return false; };
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > W + 1 && r.right >= right && !clipped(el)) { worst = el; right = r.right; }
    }
    out.sideways = { by: Math.round(over), element: worst ? name(worst) : 'the page' };
  }

  // Tap targets under 40 px, at the phone's width. Links inside running text don't count.
  if (phone) {
    for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=switch], [role=checkbox], [role=tab]')) {
      if (!shown(el) || el.disabled) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 39.5 && r.height >= 39.5) continue;
      if (getComputedStyle(el).display === 'inline' && el.parentElement && text(el.parentElement).length > text(el).length + 10) continue;
      const label = el.closest('label');
      if (label) { const lr = label.getBoundingClientRect(); if (lr.width >= 39.5 && lr.height >= 39.5) continue; }
      add(out.small, what(el) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
    }
  }

  // Contrast of text against what is behind it (skipped over images and gradients).
  const rgba = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const over_ = (top, under) => { const a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]; };
  const behind = (el) => {
    const layers = [];
    for (let p = el; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.backgroundImage && s.backgroundImage !== 'none') return null;
      const c = rgba(s.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let bg = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) bg = over_(layers[i], bg);
    return bg;
  };
  for (const el of all) {
    if (!['P', 'SPAN', 'A', 'LI', 'TD', 'TH', 'LABEL', 'BUTTON', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'DIV', 'SMALL', 'STRONG', 'EM', 'DT', 'DD', 'FIGCAPTION', 'LEGEND', 'SUMMARY', 'BLOCKQUOTE', 'CODE', 'TIME'].includes(el.tagName)) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (el.disabled || el.closest('[aria-hidden="true"], [disabled]') || !shown(el)) continue;
    const s = getComputedStyle(el);
    const fg = rgba(s.color);
    const bg = behind(el);
    if (!fg || !bg) continue;
    const c = fg[3] < 1 ? over_(fg, bg) : fg;
    const a = lum(c), b = lum(bg);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(s.fontSize), bold = Number(s.fontWeight) >= 700;
    const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    if (ratio + 0.005 < need) add(out.contrast, name(el) + ' "' + text(el).slice(0, 30) + '" ' + ratio.toFixed(2) + ':1 (needs ' + need + ')');
  }

  // Images without alt text, fields without a label, buttons and links without a name.
  for (const img of document.querySelectorAll('img:not([alt])')) if (shown(img)) add(out.noAlt, (img.getAttribute('src') || '').split('?')[0].split('/').pop() || name(img));
  for (const f of document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]), select, textarea')) {
    if (!shown(f)) continue;
    const labelled = f.getAttribute('aria-label') || f.getAttribute('aria-labelledby') || f.getAttribute('title') || f.closest('label') || (f.id && document.querySelector('label[for="' + CSS.escape(f.id) + '"]'));
    if (!labelled) add(out.unlabelled, name(f) + (f.getAttribute('placeholder') ? ' (placeholder "' + f.getAttribute('placeholder').slice(0, 30) + '" is not a label)' : ''));
  }
  for (const b of document.querySelectorAll('button, a[href], [role=button]')) {
    if (!shown(b)) continue;
    const named = text(b) || b.getAttribute('aria-label') || b.getAttribute('aria-labelledby') || b.getAttribute('title') || b.querySelector('img[alt]:not([alt=""]), svg title, [aria-label]');
    if (!named) add(out.unnamed, name(b));
  }

  // Downloads still get the link accessibility checks above. Opening one as a
  // document would abort navigation and flag a working export as a broken page.
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href]:not([download])')) {
    let u; try { u = new URL(a.href, location.href); } catch { continue; }
    if (u.origin !== location.origin) continue;
    const p = u.pathname + u.search;
    if (!seen.has(p)) { seen.add(p); out.links.push(p); }
  }
  return out;
}`;

// ---- Checking -------------------------------------------------------------

export class Checks {
  private queue: Promise<unknown> = Promise.resolve();

  private readonly deps: CheckDeps;

  constructor(deps: CheckDeps) {
    this.deps = deps;
  }

  /** Removes browsers this instance left behind, without interrupting another instance's checks. */
  async sweep(): Promise<void> {
    const ids = (await this.deps.docker(['ps', '-aq', '--filter', `label=${CHECK_LABEL}.instance=${this.deps.instance}`]).catch(() => '')).trim().split('\n').filter(Boolean);
    if (ids.length) await this.deps.docker(['rm', '-f', ...ids]).catch(() => undefined);
  }

  /** One check at a time: each runs its own browser, and Chrome is not small. */
  run(tub: string, input: CheckInput = {}): Promise<CheckReport> {
    const next = this.queue.then(() => this.check(tub, input));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async check(tub: string, input: CheckInput): Promise<CheckReport> {
    const began = Date.now();
    const paths = (input.paths ?? []).map((p) => p.trim()).filter(Boolean);
    for (const p of paths) if (!p.startsWith('/') || p.startsWith('//')) throw new TubError(400, `${p} is not a path on the tub: paths start with /`);
    const most = Math.min(MAX_PAGES, Math.max(1, input.pages ?? (paths.length || DEFAULT_PAGES)));
    if (paths.length > MAX_PAGES) throw new TubError(400, `at most ${MAX_PAGES} paths in one check`);

    const target = await this.deps.target(tub);
    // The sign-in link before the browser: it says early when the tub can't have test users (no
    // shebang account sign-in, or no https address yet).
    const login = input.signedIn ? await this.deps.testLogin(tub, { ...(input.start ? { start: input.start } : {}), fresh: input.fresh === true }) : undefined;

    const browser = await this.startBrowser(tub, target.network);
    const deadline = began + CHECK_MS;
    try {
      const report: CheckReport = { tub, base: target.base, signedIn: !!login, pages: [], problems: [], ms: 0 };
      const origin = new URL(target.base).origin;
      // Signed in, the crawl starts where sign-in landed, and never opens the page that starts it again.
      let landed = '/';
      const skip = new Set<string>();
      if (login) {
        report.user = login.user;
        const page = await browser.page();
        try {
          const signIn = await visit(page, login.url, deadline);
          const ended = signIn.finalUrl ? new URL(signIn.finalUrl) : undefined;
          if (!ended || ended.origin !== origin) {
            throw new TubError(422, `test sign-in ended at ${ended ? ended.origin + ended.pathname : 'nothing'}, not on ${tub}: does ${login.start.replace(origin, '') || '/'} start sign-in? Name the page that does in tub.yaml (auth.login) or pass start`);
          }
          landed = ended.pathname + ended.search;
          const begin = new URL(login.start);
          skip.add(begin.pathname + begin.search);
        } finally {
          page.close();
        }
      }
      const todo = paths.length ? [...paths] : [landed];
      const done = new Set<string>(paths.length ? [] : skip);
      const follow = !paths.length;
      while (todo.length && report.pages.length < most) {
        if (Date.now() > deadline) {
          report.problems.push(`stopped after ${report.pages.length} page${report.pages.length === 1 ? '' : 's'}: a check has ${CHECK_MS / 1000} s`);
          break;
        }
        const p = todo.shift()!;
        if (done.has(p)) continue;
        done.add(p);
        const page = await browser.page();
        try {
          const { check, links } = await checkPage(page, origin, p, deadline, input.shots === true);
          report.pages.push(check);
          if (follow) for (const l of links) if (!done.has(l) && !todo.includes(l) && !RISKY.test(l)) todo.push(l);
        } finally {
          page.close();
        }
      }
      for (const pc of report.pages) for (const i of pc.issues) report.problems.push(`${pc.path}: ${i}`);
      if (login) {
        const out = report.pages.filter((pc) => pc.finalUrl && new URL(pc.finalUrl).origin !== origin);
        for (const pc of out) report.problems.push(`${pc.path}: sent to ${new URL(pc.finalUrl!).host}, so the test user's session didn't hold there`);
      }
      report.ms = Date.now() - began;
      return report;
    } finally {
      await browser.stop();
    }
  }

  private async startBrowser(tub: string, network: string): Promise<{ page: () => Promise<Cdp & { close(): void }>; stop: () => Promise<void> }> {
    const { docker, self } = this.deps;
    const image = this.deps.image ?? CHECK_IMAGE;
    if (!(await docker(['image', 'inspect', '-f', '{{.Id}}', image]).then(() => true, () => false))) {
      await docker(['pull', '-q', image]).catch((e: Error) => {
        throw new TubError(502, `could not get the browser (${image}): ${e.message.split('\n').pop()}`);
      });
    }
    const container = `tubd-check-${tub}-${randomBytes(3).toString('hex')}`;
    await docker(['run', '-d', '--rm', '--name', container, '--label', `${CHECK_LABEL}=${tub}`, '--label', `${CHECK_LABEL}.instance=${this.deps.instance}`, '--network', network, '--memory', '1g', '--shm-size', '256m', image]);
    const stop = () => docker(['rm', '-f', container]).then(() => undefined, () => undefined);
    try {
      // tubd reaches the browser on a network of its own, which the browser joins too. tubd never
      // joins the tub's: a container that joins a network can take its default route from it, and
      // the move resets the connections it is answering on its published port, this request's too.
      const reach = self ? await homeNetwork(docker, self) : network;
      if (reach !== network) await connectNetwork(docker, reach, container);
      const ip = (await docker(['inspect', '-f', `{{with index .NetworkSettings.Networks "${reach}"}}{{or .IPAddress .GlobalIPv6Address}}{{end}}`, container])).trim();
      if (!ip) throw new Error('the browser has no address');
      const http = `http://${ip.includes(':') ? `[${ip}]` : ip}:${DEVTOOLS_PORT}`;
      const until = Date.now() + 15_000;
      for (;;) {
        const ok = await fetch(`${http}/json/version`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
        if (ok) break;
        if (Date.now() > until) throw new Error('the browser did not start within 15 s');
        await new Promise((r) => setTimeout(r, 200));
      }
      return {
        page: async () => {
          const res = await fetch(`${http}/json/new?about:blank`, { method: 'PUT' });
          const t = (await res.json()) as { id: string; webSocketDebuggerUrl: string };
          const cdp = await Cdp.open(t.webSocketDebuggerUrl);
          const close = cdp.close.bind(cdp);
          return Object.assign(cdp, {
            close: () => {
              close();
              void fetch(`${http}/json/close/${t.id}`).catch(() => undefined);
            },
          });
        },
        stop,
      };
    } catch (e) {
      await stop();
      throw e instanceof TubError ? e : new TubError(502, `the browser for the check did not start: ${(e as Error).message}`);
    }
  }
}

/** The network tubd's own container came up on (its compose project's), else its first. */
async function homeNetwork(docker: CheckDeps['docker'], self: string): Promise<string> {
  const [project = '', nets = '{}'] = (await docker(['inspect', '-f', '{{index .Config.Labels "com.docker.compose.project"}}\t{{json .NetworkSettings.Networks}}', self])).trim().split('\t');
  const names = Object.keys(JSON.parse(nets) as object);
  const home = names.find((n) => n === `${project}_default`) ?? names.find((n) => project && n.startsWith(`${project}_`)) ?? names[0];
  if (!home) throw new Error('tubd is on no network the browser can join');
  return home;
}

interface Visit {
  kind?: PageCheck['kind'];
  status?: number;
  finalUrl?: string;
  ms: number;
  errors: string[];
  failed: Failed[];
}

/** Opens url in the page and waits for it to load and its requests to go quiet. */
async function visit(page: Cdp, url: string, deadline: number): Promise<Visit> {
  const began = Date.now();
  const errors: string[] = [];
  const failed: Failed[] = [];
  const inflight = new Set<string>();
  const urls = new Map<string, string>();
  let lastActivity = Date.now();
  let frame = '';
  let doc: { status?: number; url?: string; mime?: string } = {};
  const off = [
    page.on('Network.requestWillBeSent', (p) => {
      inflight.add(p.requestId);
      urls.set(p.requestId, p.request.url);
      lastActivity = Date.now();
    }),
    page.on('Network.responseReceived', (p) => {
      if (p.type === 'Document' && (!frame || p.frameId === frame)) doc = { status: p.response.status, url: p.response.url, mime: p.response.mimeType };
      else if (p.response.status >= 400) failed.push({ url: p.response.url, status: p.response.status });
    }),
    page.on('Network.loadingFinished', (p) => {
      inflight.delete(p.requestId);
      lastActivity = Date.now();
    }),
    page.on('Network.loadingFailed', (p) => {
      inflight.delete(p.requestId);
      lastActivity = Date.now();
      if (!p.canceled && p.type !== 'Document') failed.push({ url: urls.get(p.requestId) ?? '', error: p.blockedReason ? `blocked (${p.blockedReason})` : p.errorText });
    }),
    page.on('Runtime.consoleAPICalled', (p) => {
      if (p.type !== 'error' && p.type !== 'assert') return;
      errors.push((p.args as { value?: unknown; description?: string }[]).map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? ''))).join(' ').slice(0, 500));
    }),
    page.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails;
      errors.push(String(d.exception?.description ?? d.text ?? 'an uncaught exception').split('\n')[0]!.slice(0, 500));
    }),
    page.on('Log.entryAdded', (p) => {
      // network errors arrive as failed requests already
      if (p.entry.level === 'error' && p.entry.source !== 'network') errors.push(String(p.entry.text).slice(0, 500));
    }),
  ];
  try {
    await Promise.all([page.send('Page.enable'), page.send('Network.enable'), page.send('Runtime.enable'), page.send('Log.enable')]);
    const loaded = new Promise<void>((resolve) => {
      const done = page.on('Page.loadEventFired', () => {
        done();
        resolve();
      });
    });
    const nav = await page.send<{ frameId: string; errorText?: string; isDownload?: boolean }>('Page.navigate', { url });
    frame = nav.frameId;
    // Chrome deliberately aborts a document navigation when the response is a
    // download. Its JSON viewer also has no HTML metadata belonging to the app.
    if (doc.status !== undefined && (nav.isDownload || (!nav.errorText && /[\/+]json$/i.test(doc.mime ?? '')))) {
      return { kind: nav.isDownload ? 'download' : 'json', status: doc.status, finalUrl: doc.url, ms: Date.now() - began, errors, failed };
    }
    if (nav.errorText) {
      return { ms: Date.now() - began, errors, failed: [...failed, { url, error: nav.errorText }] };
    }
    const limit = Math.min(deadline, Date.now() + NAV_MS);
    const late = await Promise.race([loaded.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), Math.max(0, limit - Date.now())))]);
    if (late) errors.push(`did not finish loading within ${Math.round((limit - began) / 1000)} s`);
    // Quiet: no request in flight for QUIET_MS, or SETTLE_MAX_MS after load.
    const settle = Date.now() + SETTLE_MAX_MS;
    while (Date.now() < settle && (inflight.size > 0 || Date.now() - lastActivity < QUIET_MS)) await new Promise((r) => setTimeout(r, 100));
    const here = await page.send<{ result: { value: string } }>('Runtime.evaluate', { expression: 'location.href', returnByValue: true }).catch(() => undefined);
    return { ...(doc.status !== undefined ? { status: doc.status } : {}), finalUrl: here?.result.value ?? doc.url, ms: Date.now() - began, errors, failed };
  } finally {
    for (const o of off) o();
  }
}

async function audit(page: Cdp, phone: boolean): Promise<Audit> {
  const r = await page.send<{ result: { value?: Audit }; exceptionDetails?: { text: string } }>('Runtime.evaluate', {
    expression: `(${AUDIT})(${phone})`,
    returnByValue: true,
  });
  if (!r.result.value) throw new Error(`the page check could not run: ${r.exceptionDetails?.text ?? 'no result'}`);
  return r.result.value;
}

async function setWidth(page: Cdp, width: number): Promise<void> {
  const phone = width < 600;
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: phone ? 844 : 800, deviceScaleFactor: 1, mobile: phone });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: phone });
}

async function shot(page: Cdp): Promise<string> {
  const r = await page.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
  return r.data;
}

/** Opens one path at the phone's width, then the desktop's, and says what is wrong. */
async function checkPage(page: Cdp, origin: string, p: string, deadline: number, shots: boolean): Promise<{ check: PageCheck; links: string[] }> {
  await setWidth(page, PHONE);
  const v = await visit(page, origin + p, deadline);
  const check: PageCheck = { path: p, ms: v.ms, errors: [...new Set(v.errors)], failed: dedupe(v.failed), phone: { width: PHONE }, desktop: { width: DESKTOP }, issues: [] };
  if (v.status !== undefined) check.status = v.status;
  if (v.finalUrl && v.finalUrl !== origin + p) check.finalUrl = v.finalUrl;
  let links: string[] = [];
  const issues = check.issues;
  if (v.status === undefined && !v.finalUrl) {
    const cause = v.failed.at(-1)?.error ?? 'no answer';
    const help = cause === 'net::ERR_CONNECTION_REFUSED' && origin.startsWith('http://')
      ? ` Check that the web service listens on ${origin.startsWith('http://[') ? '::' : '0.0.0.0'} inside its container and that its port matches tub.yaml.`
      : '';
    issues.push(`did not open: ${cause}${help}`);
    return { check, links };
  }
  if (v.status !== undefined && v.status >= 400) issues.push(`answers HTTP ${v.status}`);
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  if (check.errors.length) issues.push(`${n(check.errors.length, 'console error')}: ${check.errors.slice(0, EXAMPLES).join(' | ')}`);
  if (check.failed.length) issues.push(`${n(check.failed.length, 'request')} failed: ${check.failed.slice(0, EXAMPLES).map((f) => `${short(f.url, origin)} (${f.status ?? f.error})`).join('; ')}`);
  if (v.kind) return { check: { ...check, kind: v.kind }, links };
  const onSite = !v.finalUrl || new URL(v.finalUrl).origin === origin;
  const a = await audit(page, true);
  check.title = a.title;
  if (onSite) links = a.links;
  if (a.sideways) check.phone.sideways = a.sideways;
  if (a.small.count) check.phone.smallTargets = a.small;
  if (shots) check.phone.shot = await shot(page);
  await setWidth(page, DESKTOP);
  await new Promise((r) => setTimeout(r, 150));
  const d = await audit(page, false);
  if (d.sideways) check.desktop.sideways = d.sideways;
  if (shots) check.desktop.shot = await shot(page);

  const eg = (l: { examples: string[]; count: number }) => `: ${l.examples.join('; ')}${l.count > l.examples.length ? '; …' : ''}`;
  if (onSite) {
    if (a.sideways) issues.push(`scrolls sideways at ${PHONE} px, by ${a.sideways.by} px (${a.sideways.element})`);
    if (d.sideways) issues.push(`scrolls sideways at ${DESKTOP} px, by ${d.sideways.by} px (${d.sideways.element})`);
    if (a.small.count) issues.push(`${n(a.small.count, 'tap target')} under 40 px at ${PHONE} px${eg(a.small)}`);
    if (a.contrast.count) issues.push(`${n(a.contrast.count, 'piece', 'pieces')} of text below the contrast ${a.contrast.count === 1 ? 'it needs' : 'they need'}${eg(a.contrast)}`);
    if (a.noAlt.count) issues.push(`${n(a.noAlt.count, 'image')} without alt text${eg(a.noAlt)}`);
    if (a.unlabelled.count) issues.push(`${n(a.unlabelled.count, 'field')} without a label${eg(a.unlabelled)}`);
    if (a.unnamed.count) issues.push(`${n(a.unnamed.count, 'button or link', 'buttons or links')} with no name a screen reader can say${eg(a.unnamed)}`);
    if (!a.title) issues.push('no <title>');
    if (!a.lang) issues.push('no lang on <html>');
    if (!a.viewport) issues.push('no <meta name="viewport">, so phones show it zoomed out');
  }
  return { check, links };
}

function dedupe(f: Failed[]): Failed[] {
  const seen = new Set<string>();
  return f.filter((x) => {
    const k = `${x.url} ${x.status ?? x.error}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function short(url: string, origin: string): string {
  return url.startsWith(origin) ? url.slice(origin.length) || '/' : url.length > 100 ? url.slice(0, 100) + '…' : url;
}
