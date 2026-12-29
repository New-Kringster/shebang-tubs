import { app, dialog, net, WebContentsView } from 'electron';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { approvalPage } from '../ui/assets/remote-page.mjs';
import { WebAssets } from '../ui/assets/web.mjs';
import { dashboardOrigin } from './common.mjs';
import { desktopTools } from '../ui/assets/desktop-tools.js';
import { dashboardBounds, placeOf, workspaceNavigation } from './workspace.mjs';

export const isolated = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false,
  webSecurity: true,
};

function webURL(value) {
  if (!URL.canParse(value)) return;
  const u = new URL(value);
  if (!u.username && !u.password && ['https:', 'http:'].includes(u.protocol)) return u;
}

// Electron fetch rejects manual redirects. Give sign-in redirects back to
// Chromium so the return to / goes through the local asset handler.
function signInRequest(session, request) {
  return new Promise((resolve, reject) => {
    const req = net.request({
      session, url: request.url, useSessionCookies: true, redirect: 'manual',
      bypassCustomProtocolHandlers: true,
    });
    req.on('error', reject);
    req.on('redirect', (status, _method, destination) => {
      const target = webURL(destination);
      if (target && (target.protocol === 'https:' || target.origin === new URL(request.url).origin))
        resolve(Response.redirect(target, status));
      else reject(new Error('Invalid sign-in redirect'));
    });
    req.on('response', res => {
      const headers = new Headers();
      for (const [key, values] of Object.entries(res.headers))
        for (const value of values) headers.append(key, value);
      resolve(new Response(Readable.toWeb(res), { status: res.statusCode, headers }));
    });
    request.signal.addEventListener('abort', () => req.abort(), { once: true });
    req.end();
  });
}

// Keep each machine's origin and isolated cookie jar. Chromium can open
// WebSockets directly. HTTP reads UI files from the app and sends API calls
// through this partition, including its loopback checks for an owned machine.
let bundle;
async function localDashboard(wc, origin, failed) {
  const root = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, '../.runtime');
  const web = await (bundle ??= WebAssets.load(join(root, 'server', 'web'), {
    frameSrc: ['https://auth.shebang.pro', 'https://dash.shebang.pro'],
  }));
  if (wc.isDestroyed()) return;
  const { session } = wc;
  const scheme = new URL(origin).protocol.slice(0, -1);
  const network = request => session.fetch(request, { bypassCustomProtocolHandlers: true, redirect: 'error' });
  session.protocol.handle(scheme, async request => {
    const url = new URL(request.url);
    if (url.origin !== origin) return session.fetch(request, { bypassCustomProtocolHandlers: true });
    if (request.method === 'GET' && [
      '/v1/owner/shebang/start', '/v1/owner/shebang/embed', '/v1/owner/shebang/callback', '/v1/services/callback',
    ].includes(url.pathname)) return signInRequest(session, request);
    if (url.pathname === '/v1/remote-dashboard' && request.method === 'GET') {
      const state = await network(origin + '/v1/connect');
      if (!state.ok) return state;
      const { enabled, online } = await state.json();
      const instance = await network(origin + '/v1/instance');
      const name = instance.ok ? (await instance.json()).name : undefined;
      const { body, headers } = approvalPage({ enabled: enabled === true, online: online === true },
        typeof name === 'string' ? name : undefined);
      return new Response(body, { headers });
    }
    if (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/embed/') || url.pathname === '/_setup') {
      try {
        return await network(request);
      } catch (error) {
        // With a local document, the first data request detects a lost machine.
        if (url.pathname === '/v1/setup' && !request.signal.aborted) failed();
        throw error;
      }
    }
    const asset = request.method === 'GET' && web.response(url.pathname);
    return asset ? new Response(asset.body, { headers: asset.headers }) : new Response(null, { status: 404 });
  });
  wc.once('destroyed', () => session.protocol.unhandle(scheme));
}

// One native child view. The surrounding workspace is the only renderer
// with a Desktop bridge. Neither navigation nor resizing can cover it.
export class Dashboard {
  constructor(win, changed, open, confirm, choose, closed, stepChanged, moved) {
    this.win = win;
    this.moved = moved;
    this.choose = choose;
    this.closed = closed;
    this.stepChanged = stepChanged;
    this.changed = changed;
    this.open = open;
    this.confirm = confirm;
    win.on('resize', () => this.layout());
  }
  layout() {
    if (!this.view) return;
    const [width, height] = this.win.getContentSize();
    const bounds = dashboardBounds(width, height, this.expanded);
    // A page that can't be seen at all draws nothing. One that is opening
    // does so beside the window, but for its empty first pixel.
    this.view.setBounds(this.state?.loading ? { ...bounds, x: width - 1 } : bounds);
  }
  // Keep the actual document, including forms, downloads and terminals,
  // while working elsewhere in this window. 'sheet' pauses nearby offers.
  park(reason) {
    this.parked = this.view && reason;
    this.frozen = undefined;
    if (!this.view || this.state?.failed || this.state?.loading) return;
    this.view.setVisible(!reason);
    if (reason) {
      this.view.webContents.send('workspace-park');
    } else {
      this.view.webContents.focus();
      this.view.webContents.send('connect-return');
    }
  }
  // Lend the page's space to a menu of the shell. The page itself is only
  // hidden, never paused. Returns its picture, as raw pixels.
  async freeze(on) {
    const { view } = this;
    this.held = on;
    if (!view || this.parked || this.state.failed || this.state.loading) return;
    this.frozen = on && Symbol();
    if (!on) return void view.setVisible(true);
    const turn = this.frozen;
    let image;
    // A page that has only just opened may have nothing painted yet.
    for (let tries = 0; tries < 5 && (!image || image.isEmpty()); tries++) {
      if (tries) await delay(60);
      image = await view.webContents.capturePage().catch(() => undefined);
      if (this.frozen !== turn || this.view !== view || this.parked) return;
    }
    view.setVisible(false);
    if (!image || image.isEmpty()) return;
    const scaleFactor = Math.max(...image.getScaleFactors());
    const { width, height } = image.getSize(scaleFactor);
    const pixels = image.toBitmap({ scaleFactor });
    // Electron counts either in points or in pixels, by version. The bytes decide.
    const ratio = Math.sqrt(pixels.length / 4 / (width * height));
    return { width: Math.round(width * ratio), height: Math.round(height * ratio), pixels };
  }
  // Where a person is in the open dashboard.
  get place() {
    const wc = this.view?.webContents, url = wc && !wc.isDestroyed() && webURL(wc.getURL());
    return url && url.origin === this.state?.origin ? placeOf(url) : undefined;
  }
  navigate(id, key, tub) {
    if (!this.view || this.state?.id !== id || this.state.failed || this.state.loading) return false;
    const wc = this.view.webContents;
    if (wc.isDestroyed()) return false;
    if (key !== 'resume' && (!this.state.navigation?.keys.includes(key) || this.state.away ||
        webURL(wc.getURL())?.origin !== this.state.origin)) return false;
    if (this.parked) this.park(false);
    wc.focus();
    if (key !== 'resume') wc.send('workspace-navigate', key, tub);
    return true;
  }
  // At once, without asking the page.
  end() {
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) wc.close();
  }
  async leave() {
    if (!this.view) return true;
    if (this.closing) return this.closing;
    if (
      this.downloads?.size &&
      !(await this.confirm('Cancel the download?', 'Leaving this dashboard will stop its downloads.', 'Leave'))
    )
      return false;
    const wc = this.view.webContents;
    this.closing = new Promise((resolve) => {
      this.cancelLeave = () => {
        wc.off('destroyed', done);
        this.cancelLeave = undefined;
        resolve(false);
      };
      const done = () => {
        this.cancelLeave = undefined;
        resolve(true);
      };
      wc.once('destroyed', done);
      wc.close({ waitForBeforeUnload: true });
    }).finally(() => {
      this.closing = undefined;
    });
    return this.closing;
  }
  async show({ id, origin, preferences, owned }, path = '/', service) {
    origin = dashboardOrigin(origin);
    if (!(await this.leave())) return false;
    const view = new WebContentsView({
      webPreferences: {
        ...isolated,
        partition: 'persist:machine-' + id,
        preload: join(import.meta.dirname, 'seed.cjs'),
        additionalArguments: ['--defaults=' + JSON.stringify({ origin, preferences, owned: !!owned })],
      },
    });
    const wc = view.webContents;
    const active = () => this.view === view && !wc.isDestroyed();
    const home = () => active() && webURL(wc.getURL())?.origin === origin;
    this.parked = false;
    this.view = view;
    this.state = { id, origin, loading: true };
    view.setBackgroundColor('#000000');
    this.layout();
    this.win.contentView.addChildView(view);

    const trustedFrame = (event) => home() && event.senderFrame === wc.mainFrame;
    wc.ipc.on('workspace-navigation', (event, value) => {
      if (!trustedFrame(event) || this.state.failed || this.state.away || this.state.origin !== origin) return;
      const navigation = workspaceNavigation(value);
      if (JSON.stringify(navigation) === JSON.stringify(this.state.navigation)) return;
      this.state.navigation = navigation;
      this.changed();
    });
    wc.ipc.on('workspace-mark', (event, kind, pixels) => {
      if (!trustedFrame(event) || !this.state.navigation || !['instance', 'owner'].includes(kind)) return;
      if (pixels !== null && (!(pixels instanceof ArrayBuffer) || pixels.byteLength !== 64 * 64 * 4)) return;
      this.win.webContents.send('workspace-mark', { id, kind, pixels });
    });
    wc.ipc.on('workspace-tool', (event, key) => {
      if (trustedFrame(event) && this.state.navigation?.keys.includes('search') &&
          !this.parked && desktopTools.some(tool => tool.key === key)) this.choose(key, id);
    });
    wc.ipc.on('instance-connect', (event) => {
      // Opening an owner decision is the only possible request here.
      // The machine is fixed by this view, never supplied by a page.
      if (trustedFrame(event) && !this.parked && origin.startsWith('http:') &&
          wc.getURL() === origin + '/#/fleet/connect') this.choose('access', id);
    });
    if (service)
      wc.once('dom-ready', () => {
        if (home() && wc.getURL() === origin + path) wc.send('open-service', { route: origin + path, service });
      });

    const allowed = (sender, permission, url) =>
      sender === wc && permission === 'clipboard-sanitized-write' && home() && webURL(url)?.origin === origin;
    const session = wc.session;
    session.setPermissionRequestHandler((sender, permission, answer, details) =>
      answer(allowed(sender, permission, details.requestingUrl)),
    );
    session.setPermissionCheckHandler(allowed);
    const downloads = (this.downloads = new Set());
    const download = (event, item, sender) => {
      if (
        sender !== wc ||
        this.parked ||
        !home() ||
        ![...item.getURLChain(), item.getURL()].every((url) => URL.canParse(url) && new URL(url).origin === origin)
      ) {
        event.preventDefault();
        return;
      }
      // Use Chromium's native save dialog. Never choose a path for the user.
      downloads.add(item);
      item.once('done', () => downloads.delete(item));
    };
    session.on('will-download', download);
    let opening = false;
    const external = async (value) => {
      const url = webURL(value);
      if (!url || opening || !active() || this.parked) return;
      opening = true;
      try {
        if ((await this.confirm('Open in your browser?', url.origin, 'Open')) && active() && !this.parked) await this.open(url.href);
      } catch {
        if (active()) dialog.showMessageBox(this.win, { message: 'Couldn’t open the link in your browser.' });
      } finally {
        opening = false;
      }
    };
    let pending;
    wc.setWindowOpenHandler(({ url }) => {
      // Tubs opens a blank tab synchronously for Clerk and Cloudflare, then
      // assigns its destination after an API request. Intercept that first
      // navigation without letting a new page load in the blank view.
      if (url === 'about:blank' && home() && !this.parked && !pending)
        return {
          action: 'allow',
          createWindow: ({ webContents }) => {
            const blank = new WebContentsView({ webContents, webPreferences: { ...isolated, session } });
            pending = blank;
            const child = blank.webContents;
            const timer = setTimeout(() => child.close(), 60000);
            child.setWindowOpenHandler(() => ({ action: 'deny' }));
            child.on('will-navigate', (e, target) => {
              e.preventDefault();
              void external(target);
              setImmediate(() => {
                if (!child.isDestroyed()) child.close();
              });
            });
            child.once('destroyed', () => {
              clearTimeout(timer);
              pending = undefined;
            });
            return child;
          },
        };
      void external(url);
      return { action: 'deny' };
    });
    for (const event of ['will-navigate', 'will-redirect']) {
      wc.on(event, (e, target, _inPlace, mainFrame) => {
        if (mainFrame === false) return;
        const url = webURL(target);
        if (!url || (url.origin !== origin && url.protocol !== 'https:')) e.preventDefault();
      });
    }
    wc.on('will-prevent-unload', (event) => {
      const discard = dialog.showMessageBoxSync(this.win, {
        message: 'Discard unsaved dashboard changes?',
        buttons: ['Stay', 'Discard'],
        defaultId: 0,
        cancelId: 0,
        type: 'warning',
      });
      if (discard === 1) event.preventDefault();
      else this.cancelLeave?.();
    });
    wc.once('destroyed', () => {
      session.off('will-download', download);
      session.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
      session.setPermissionCheckHandler(() => false);
      for (const item of downloads) item.cancel();
      pending?.webContents.close();
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
      this.parked = false;
      this.view = this.state = undefined;
      this.closed?.(id);
      if (!this.cancelLeave) this.changed();
    });
    // The new page takes the place of the last one once it has something to
    // show, or after a moment when its machine is slow to answer.
    let drawn = false, slow;
    const reveal = () => {
      if (drawn || !active() || this.state.failed) return;
      drawn = true;
      delete this.state.loading;
      this.changed();
      // A menu that is open over this space stays usable.
      if (this.parked || this.held) view.setVisible(false);
      else wc.focus();
      this.layout();
    };
    wc.once('destroyed', () => clearTimeout(slow));
    wc.ipc.on('workspace-ready', event => { if (trustedFrame(event)) reveal(); });
    const failed = () => {
      if (!active()) return;
      view.setVisible(false);
      this.state = { id, origin, failed: true };
      this.changed();
    };
    wc.on('render-process-gone', failed);
    wc.on('did-navigate-in-page', (_event, _target, main) => {
      if (main && home() && !this.parked && this.place) this.moved?.(id, this.place);
    });
    if (owned) wc.on('did-navigate-in-page', (_event, target, main) => {
      if (!main || !active() || !home()) return;
      const match = /^#\/welcome\/([1-7])$/.exec(webURL(target)?.hash);
      if (match) this.stepChanged?.(id, Number(match[1]));
    });
    wc.on('did-fail-load', (_event, code, _reason, _url, main) => {
      if (main && code !== -3) failed();
    });
    wc.on('did-navigate', (_e, url) => {
      if (!active()) return;
      const current = webURL(url);
      if (!current) return failed();
      this.state = { id, origin: current.origin, away: current.origin !== origin,
        aside: current.origin !== origin || current.pathname !== '/', ...(drawn ? {} : { loading: true }) };
      if (home() && !this.parked && this.place) this.moved?.(id, this.place);
      this.changed();
      if (!drawn) return void (this.state.aside ? reveal() : slow ??= setTimeout(reveal, 1500));
      if (this.parked || this.held) return;
      view.setVisible(true);
      wc.focus();
    });
    void localDashboard(wc, origin, failed).then(() => {
      if (active()) return wc.loadURL(origin + path);
    }).catch((error) => {
      if (error.code !== 'ERR_ABORTED') failed();
    });
    return true;
  }
}
