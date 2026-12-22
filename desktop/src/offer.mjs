import { WebContentsView } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolated } from './dashboard.mjs';

// A dashboard occupies a native child view, above the shell's DOM. Keep this
// small trusted surface separate from both renderers, with no Desktop bridge.
export class PairOffer {
  constructor(win, nearby, choose) {
    this.win = win;
    this.nearby = nearby;
    this.choose = choose;
    this.keys = [];
    this.next = 0;
    win.on('resize', () => this.layout());
    win.once('closed', () => {
      clearTimeout(this.timer);
      if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    });
  }
  layout() {
    if (!this.view || this.win.isDestroyed()) return;
    const [w, h] = this.win.getContentSize();
    const width = Math.min(w - 24, 372);
    this.view.setBounds({ width, height: 78, x: w - width - Math.min(22, Math.floor((w - width) / 2)), y: Math.max(4, h - (w <= 760 ? 166 : 98)) });
  }
  create() {
    const view = this.view = new WebContentsView({
      webPreferences: { ...isolated, partition: 'nearby', preload: join(import.meta.dirname, 'offer.cjs') },
    });
    const url = pathToFileURL(join(import.meta.dirname, '../ui/offer.html')).href;
    const wc = view.webContents;
    wc.session.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
    wc.session.setPermissionCheckHandler(() => false);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    wc.ipc.on('offer', (event, action, key) => {
      if (event.senderFrame !== wc.mainFrame || event.senderFrame?.url !== url ||
          !this.keys.length || this.keys.join(',') !== key || !['pair', 'later'].includes(action)) return;
      const [one, more] = this.keys;
      this.close();
      if (action === 'pair') this.choose(more ? 'nearby' : 'pair-hint', more ? undefined : one);
    });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    this.layout();
    void wc.loadURL(url).then(() => {
      this.loaded = true;
      this.update(this.blocked);
    }).catch(() => {});
  }
  close() {
    this.nearby.mute(this.keys);
    this.next = Date.now() + 30000;
    this.hide();
  }
  hide() {
    clearTimeout(this.timer);
    this.keys = [];
    this.view?.setVisible(false);
  }
  update(blocked) {
    if (this.win.isDestroyed()) return;
    this.blocked = blocked;
    const hints = this.nearby.view(true);
    if (blocked || !hints.length || Date.now() < this.next) return this.hide();
    if (!this.view) this.create();
    if (!this.loaded) return;
    this.win.contentView.addChildView(this.view);
    const keys = hints.map(h => h.key);
    if (this.keys.join(',') === keys.join(',')) return;
    if (!this.keys.length) this.timer = setTimeout(() => this.close(), 16000);
    this.keys = keys;
    this.view.webContents.send('hints', hints);
    this.view.setVisible(true);
  }
}
