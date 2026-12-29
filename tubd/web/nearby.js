// The other machines that Tubs knows of, and the bar with their menu over this
// machine's own page. It only leads to them: each opens at an address of its
// own and asks for its own sign-in. With one machine there is no bar.
import { oneEach } from './machines.js';

/**
 * @typedef {{ id: string, name: string, status: 'Online' | 'Offline', says?: string, profile?: any, to?: string }} Near
 * `to` is where its pages start. `says` takes the place of a state that isn't known.
 */

/** @param {string} [address] */
function web(address) {
  try {
    const url = new URL(address ?? '');
    return /^https?:$/.test(url.protocol) ? url : undefined;
  } catch { return undefined; }
}
/** Which private network a host is on, if it is on one. @param {string} host */
const network = (host) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^\[fd7a:115c:a1e0:/.test(host) ? 'mesh'
  : /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.|^\[(::1\]|f[cd]|fe[89ab])|^[^.:]+$|\.(local|lan|internal|home\.arpa)$/.test(host) ? 'home' : '';

/** This machine, then the others. @param {import('./machines.js').Place[]} places @param {string} host where this page is @returns {Near[]} */
export function nearby(places, host) {
  return oneEach([], places).map(({ name, tubs }) => {
    const p = /** @type {import('./machines.js').Place} */ (tubs);
    if (p.kind === 'here') return { id: 'here', name, status: 'Online', profile: p.profile, says: undefined, to: undefined };
    const own = p.online === false ? undefined : web(p.url ?? p.address);
    const account = /^i_[a-z2-7]{20}$/.test(p.account ?? '') ? `https://dash.tubs.dev/#/m/${p.account}/` : undefined;
    // A private address may not open from where this page is being read.
    const near = own && (!network(own.hostname) || network(own.hostname) === network(host));
    const to = own && (near || !account) ? own.origin + '/#/' : account;
    const says = to && to === account ? 'Via Shebang Connect' : p.online !== undefined ? undefined : own?.host ?? 'View in Fleet';
    return { id: `${p.kind}-${p.id ?? p.member ?? p.account ?? name}`, name, status: p.online === false ? 'Offline' : 'Online', says, profile: p.profile, to };
  });
}

const SEVERAL = 'tubs.several', MONTH = 30 * 86_400_000, EVERY = 120_000;

/**
 * `places` asks for every place Tubs runs, this one included. `mark` draws a machine's own picture.
 * @param {{ places(here: { name: string, profile?: any }): Promise<import('./machines.js').Place[]>, mark(m: Near): Element | undefined }} o
 */
export function machineMenu({ places, mark }) {
  /** @type {{ show(s: { id: string, machines: Near[] }): void, visible(on: boolean): void } | undefined} */
  let bar;
  /** @type {Promise<void> | undefined} */
  let coming;
  /** @type {{ name: string, profile?: any } | undefined} */
  let here;
  /** @type {import('./machines.js').Place[]} */
  let others = [];
  let shown = false, asked = -EVERY, turn = 0;

  const rows = () => here ? nearby([{ kind: 'here', ...here }, ...others], location.hostname) : [];
  const draw = () => bar?.show({ id: 'here', machines: rows() });

  /** The bar and its styles, put in place once there is something to choose between. */
  const build = () => coming ??= (async () => {
    const styles = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/fleet/bar.css' }), from = '/fleet/bar.js';
    const styled = new Promise((done, failed) => { styles.onload = done; styles.onerror = () => failed(Error('No ' + styles.href)); });
    document.head.append(styles);
    const [{ machineBar }] = await Promise.all([import(from), styled]);
    // Desktop and dash.tubs.dev have a bar of their own around this page.
    if (elsewhere()) return;
    bar = machineBar({ go, mark });
    bar?.visible(shown);
    draw();
  })().catch(() => { coming = undefined; });
  const elsewhere = () => document.documentElement.dataset.tubsDesktop === 'true' || !!document.getElementById('controls');

  /** @param {string} id */
  function go(id) {
    const to = rows().find((m) => m.id === id)?.to;
    if (to) return void location.assign(to + (/^#\/(tubs|settings)(?:\/|$)/.exec(location.hash)?.[1] ?? ''));
    location.hash = id === 'fleet' ? '#/fleet' : id === 'add' ? '#/fleet/connect' : '#/fleet/machines';
    return false;
  }

  async function look() {
    if (!shown || !here || document.hidden || !bar && elsewhere() || performance.now() - asked < EVERY) return;
    asked = performance.now();
    const mine = ++turn, found = await places(here).catch(() => undefined);
    // What was known stays when it can't be asked. A newer answer, or someone else, may have come since.
    if (!found || mine !== turn) return;
    others = found.filter((p) => p.kind !== 'here');
    if (others.length) {
      // Only that there are more: their names stay out of the browser's storage.
      try { localStorage.setItem(SEVERAL, String(Date.now())); } catch { /* It comes a moment later next time. */ }
      await build();
    }
    draw();
  }
  setInterval(look, EVERY / 4);
  document.addEventListener('visibilitychange', look);

  return {
    /** Before the page is drawn: where there were more machines lately, the bar is there from the start. A slow one comes later. */
    async ready() {
      let lately = 0;
      try { lately = Number(localStorage.getItem(SEVERAL)); } catch { /* Then it comes a moment later. */ }
      if (Date.now() - lately < MONTH && !elsewhere()) await Promise.race([build(), new Promise((done) => setTimeout(done, 1500))]);
    },
    /** @param {boolean} on */
    show(on) {
      if (shown === on) return;
      shown = on;
      bar?.visible(on);
      void look();
    },
    /** Signed out: no name stays behind, also not where nobody sees it. */
    forget() {
      turn++;
      asked = -EVERY;
      others = [];
      here = undefined;
      draw();
    },
    /** This machine, as Personalize has it now. @param {{ name?: string, profile?: any }} inst */
    is({ name, profile }) {
      here = { name: name || 'tub', profile };
      draw();
      void look();
    },
  };
}
