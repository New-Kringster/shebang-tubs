// How the internet reaches the tubs: a line from the globe to each domain, and
// one from each of its addresses to the tub that it opens. A tunnel that is
// off, an address that is paused and a tub that is stopped are dots. The end
// of an address's line can be pulled out and put into another tub.

/**
 * @typedef {{ name: string, publics?: { service: string, addresses: string[] }[], domain?: string, paused?: string[], gate?: object, previewOf?: string, services: { service: string, state: string }[], site?: object }} Tub
 * @typedef {{ domain: string, via?: string, status?: string, error?: string, paused?: boolean }} Tunnel
 * @typedef {{ domain: string, kind?: string, connector?: string, error?: string }} Proxy
 * @typedef {{ host?: string, public?: boolean, state?: string }} Dash
 * @typedef {{ tunnels?: Tunnel[], proxies?: Proxy[], sharedProxy?: { domain: string }, dashboardAddress?: Dash }} Web
 * @typedef {{ domain: string, ways: { kind: string, url: string }[] }} Through
 * `rising`: just switched on, so it may still be connecting. `lent`: addresses that friends have on a domain. `ports`: public ports through tubs.dev.
 * @typedef {{ tunnel: Web, tubs?: Tub[] | null, rising?: Set<string>, lent?: Map<string, number>, ports?: number }} Known
 *
 * @typedef {{ host: string, tub: string, state: 'on' | 'off' | 'paused' | 'stopped' }} Row
 * @typedef {{ domain: string, state: 'on' | 'off' | 'waiting' | 'down', rows: Row[] }} Domain
 * One thing that an address can open: an app, or one service of an app that has several. `now`: it opens that already.
 * @typedef {{ tub: string, service: string, name: string, now: boolean }} Opener
 */

const on = (/** @type {string} */ host, /** @type {string} */ domain) => host === domain || host.endsWith('.' + domain);

/** @param {Known} k @returns {{ domains: Domain[], tubs: Tub[] }} */
export function tunnelGraph({ tunnel, tubs, rising }) {
  const well = (/** @type {Tunnel} */ t) => !t.status || ['healthy', 'idle', 'degraded'].includes(t.status);
  /** @type {Domain[]} */
  const domains = [
    ...(tunnel.tunnels ?? []).map((t) => /** @type {Domain} */ ({ domain: t.domain, state: t.paused ? 'off' : well(t) ? 'on' : rising?.has(t.domain) ? 'waiting' : 'down', rows: [] })),
    ...(tunnel.proxies ?? []).map((p) => /** @type {Domain} */ ({ domain: p.domain, state: p.error || p.kind === 'direct' && p.connector !== 'running' ? 'down' : 'on', rows: [] })),
  ];
  // The longest domain that holds an address carries it. That can be a friend's, which has a row of its own.
  const known = [...domains.map((d) => d.domain), ...tunnel.sharedProxy ? [tunnel.sharedProxy.domain] : []].sort((a, b) => b.length - a.length);
  /** @type {Tub[]} */
  const reached = [];
  for (const tub of tubs ?? []) {
    for (const { service, addresses } of tub.publics ?? (tub.domain ? [{ service: '', addresses: [tub.domain] }] : [])) {
      const answers = !!tub.site || tub.services.some((s) => s.state === 'running' && (!service || s.service === service));
      for (const host of addresses) {
        const d = domains.find((x) => x.domain === known.find((name) => on(host, name)));
        if (!d) continue;
        d.rows.push({ host, tub: tub.name, state: d.state === 'off' ? 'off' : tub.paused?.includes(host) ? 'paused' : answers ? 'on' : 'stopped' });
        if (!reached.includes(tub)) reached.push(tub);
      }
    }
  }
  return { domains, tubs: reached };
}

/** What nobody reaches any more once this domain's tunnel is off. @param {string} domain @param {Known} k */
export function stops(domain, k) {
  const { dashboardAddress: dash, tunnels } = k.tunnel;
  return {
    addresses: (tunnelGraph(k).domains.find((d) => d.domain === domain)?.rows ?? []).filter((r) => r.state !== 'paused').length + (k.lent?.get(domain) ?? 0),
    dashboard: dash?.public && dash.state === 'reserved' && dash.host && on(dash.host, domain) ? dash.host : undefined,
    ports: !!k.ports && !!tunnels?.some((t) => t.domain === domain && t.via === 'relay'),
  };
}

/**
 * Whether the page itself came through this domain's tunnel, and where the
 * dashboard still opens without it.
 * @param {string} domain @param {Through | undefined} through what GET /v1/tunnel says
 * @returns {{ here: boolean, to?: { url: string, host: string } }}
 */
export function wayOut(domain, through) {
  if (through?.domain !== domain) return { here: false };
  const url = through.ways[0]?.url;
  return { here: true, to: url ? { url, host: new URL(url).host } : undefined };
}

/**
 * Everything that this address could open, by name. None for an address that
 * can't be moved: a preview's comes and goes with its pull request.
 * @param {string} host @param {Tub[]} tubs @returns {Opener[]}
 */
export function openers(host, tubs) {
  const all = tubs.filter((t) => !t.previewOf).sort((a, b) => a.name.localeCompare(b.name)).flatMap((t) => (t.publics ?? []).map((p, _, every) =>
    ({ tub: t.name, service: p.service, name: every.length > 1 ? `${t.name} ${p.service}` : t.name, now: p.addresses.includes(host) })));
  return all.some((x) => x.now) ? all : [];
}

/**
 * What else changes once the address opens that: `first`, it opens from the
 * internet that never did; `last`, the app it opened has no address left;
 * `open`, a password no longer stands in front of it; `paused`, it stays paused.
 * @param {string} host @param {Opener} to @param {Tub[]} tubs
 */
export function whatChanges(host, to, tubs) {
  const at = (/** @type {Tub | undefined} */ t) => (t?.publics ?? []).flatMap((p) => p.addresses);
  const from = tubs.find((t) => at(t).includes(host)), dest = tubs.find((t) => t.name === to.tub);
  const paused = !!from?.paused?.includes(host), other = from !== dest;
  return { first: other && !paused && !at(dest).length, last: other && at(from).length === 1, open: other && !paused && !!from?.gate && !dest?.gate, paused };
}

/**
 * Where to put boxes that each want to be level with something: in the same
 * order, never over each other, and as near to it as that allows.
 * @param {{ want: number, size: number }[]} boxes `want` is where its top would be @param {number} gap @param {number} from the highest a top may be
 * @returns {number[]}
 */
export function level(boxes, gap, from) {
  let above = 0;
  const shift = boxes.map((b) => { const s = above; above += b.size + gap; return s; });
  // Without the boxes above it each want is one number, and boxes that would overlap share the mean of theirs.
  /** @type {{ sum: number, n: number }[]} */
  const runs = [];
  const mean = (/** @type {{ sum: number, n: number }} */ r) => r.sum / r.n;
  boxes.forEach((b, i) => {
    runs.push({ sum: b.want - (shift[i] ?? 0), n: 1 });
    for (let last = runs.at(-1), prev = runs.at(-2); last && prev && mean(prev) > mean(last); last = runs.at(-1), prev = runs.at(-2)) {
      prev.sum += last.sum;
      prev.n += last.n;
      runs.pop();
    }
  });
  return runs.flatMap((r) => Array(r.n).fill(Math.max(from, mean(r)))).map((y, i) => y + (shift[i] ?? 0));
}

/** Narrower than this, the domains stack with a line down their left, and each address says which tub it opens. */
const STACK = 680;
const RAIL = 11;
/** More addresses than this fold, with one line for the rest. */
const MOST = 6;

/**
 * @param {{
 *   h: any, icon: (name: string, size?: number) => Node,
 *   svg: (tag: string, attrs: Record<string, string>) => SVGElement,
 *   line: (d: string, side: string, state: 'live' | 'off', end: number[]) => SVGElement,
 *   mark: (tub: Tub, small: boolean) => Node,
 *   open: (host: string) => HTMLElement,
 *   change: (host: string, onto?: string) => Promise<boolean>,
 *   more: (label: string, items: { icon: string, label: string, href?: string, onclick?: () => void }[], face: HTMLElement) => HTMLElement,
 * }} ui `change` asks what an address should open, or only whether it may be the tub it was dropped `onto`, and says whether it did change
 */
export function tunnelMap(ui) {
  const { h, icon } = ui;
  const lines = ui.svg('svg', { class: 'net-lines', 'aria-hidden': 'true' });
  const left = h('div', { class: 'tn-tubs' }), middle = h('div', { class: 'tn-domains' });
  const globe = icon('globe', 18), web = h('h4', { class: 'tn-web' }, globe, 'Internet');
  // Where an address is dropped to open one that is not in the drawing.
  const rest = h('div', { class: 'net-node tn-rest', 'aria-hidden': 'true' }, h('span', { class: 'net-ic' }, icon('grid', 18)), h('span', { class: 'net-name' }, 'All apps'));
  const el = h('div', { class: 'tn-map' }, lines, web, middle, left);
  /** The domains whose every address shows. @type {Set<string>} */
  const unfolded = new Set();
  /** Where each address stood, so that it stays there when it opens another tub. @type {Map<string, number>} */
  const stood = new Map();
  /** What each domain's lines start from. @type {Map<string, { from: HTMLElement, tub: string, live: boolean, host?: string }[]>} */
  let links = new Map();
  /** @type {{ box: HTMLElement, head: HTMLElement, live: boolean }[]} */
  let boxes = [];
  /** @type {Map<string, HTMLElement>} */
  let nodes = new Map();
  const why = (/** @type {Row} */ r, /** @type {string} */ domain) => r.state === 'off' ? `${domain} is off.` : r.state === 'paused' ? 'This address is paused.' : undefined;

  /** The line in someone's hand, or in the tub that the popup asks about, and what to draw once that is over. @type {{ host: string, draw: () => void, again?: () => void } | undefined} */
  let held;
  /** Whether some address can open a tub that is not in the drawing. */
  let others = false;

  /** @param {Known} k @param {Map<string, { head: HTMLElement, toggle?: HTMLElement, name?: string }>} heads what stands at the top of each domain */
  function show(k, heads) {
    if (held) return void (held.again = () => show(k, heads));
    const graph = tunnelGraph(k);
    others = (k.tubs ?? []).some((t) => t.publics?.length && !t.previewOf && !graph.tubs.includes(t));
    for (const d of graph.domains) d.rows.sort((a, b) => (stood.get(a.host) ?? Infinity) - (stood.get(b.host) ?? Infinity) || 0);
    for (const r of graph.domains.flatMap((d) => d.rows)) if (!stood.has(r.host)) stood.set(r.host, stood.size);
    links = new Map();
    nodes = new Map(graph.tubs.map((tub) => [tub.name, h('a', { class: 'net-node tn-tub', href: `#/tub/${encodeURIComponent(tub.name)}/services` }, h('span', { class: 'net-ic' }, ui.mark(tub, false)), h('span', { class: 'net-name' }, tub.name))]));
    boxes = graph.domains.map((d) => {
      const { head, toggle, name = d.domain } = heads.get(d.domain) ?? { head: h('strong', {}, d.domain) };
      const list = h('ul', { class: 'tn-rows' });
      const rows = d.rows.map((r) => {
        const tub = graph.tubs.find((t) => t.name === r.tub);
        const cut = r.host.length - (r.host === d.domain ? 0 : d.domain.length + 1);
        const link = ui.open(r.host);
        link.replaceChildren(r.host.slice(0, cut), h('wbr'), h('span', {}, r.host.slice(cut)));
        const can = openers(r.host, k.tubs ?? []).filter((x) => !x.now), page = `#/tub/${encodeURIComponent(r.tub)}/services`;
        const chip = () => tub ? [ui.mark(tub, true), h('span', {}, r.tub)] : [];
        return h('li', { class: 'tn-row', dataset: { state: r.state }, 'data-tip': why(r, name) },
          can.length ? plug(r.host, can) : null, link,
          !tub ? null : can.length
            ? ui.more('', [{ icon: 'box', label: `Go to ${r.tub}`, href: page }, { icon: 'route', label: 'Change app', onclick: () => void ui.change(r.host) }],
              h('button', { type: 'button', class: 'tn-to', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `${r.tub}, ${r.host}` }, ...chip(), icon('chevron', 14)))
            : h('a', { class: 'tn-to', href: page }, ...chip()));
      });
      const fill = () => {
        const all = unfolded.has(d.domain) || rows.length <= MOST, shown = all ? rows : rows.slice(0, MOST - 1);
        const more = rows.length > MOST ? h('li', { class: 'tn-more' }, h('button', { type: 'button', class: 'linkish', 'aria-expanded': String(all), 'aria-label': `${all ? 'Show less' : `${rows.length - shown.length} more`}, ${name}`, onclick: () => {
          if (all) unfolded.delete(d.domain); else unfolded.add(d.domain);
          fill();
          list.querySelector('.tn-more button')?.focus({ preventScroll: true });
          lay();
        } }, all ? 'Show less' : `${rows.length - shown.length} more`)) : null;
        list.replaceChildren(...shown, ...more ? [more] : []);
        /** @type {{ from: HTMLElement, tub: string, live: boolean, host?: string }[]} */
        const its = [];
        d.rows.forEach((r, i) => {
          const from = i < shown.length ? rows[i] : more, live = r.state === 'on' && d.state === 'on';
          // The ones that are folded share a line for each tub.
          const same = from === more ? its.find((l) => l.from === more && l.tub === r.tub) : undefined;
          if (same) same.live ||= live;
          else if (from) its.push({ from, tub: r.tub, live, ...from === more ? {} : { host: r.host } });
        });
        links.set(d.domain, its);
      };
      fill();
      const top = h('div', { class: 'tn-head' }, head, toggle ?? null);
      return { box: h('section', { class: 'net-box tn-box', 'aria-label': name, dataset: { domain: d.domain, state: d.state } }, top, rows.length ? list : null), head: head.querySelector('summary') ?? top, live: d.state === 'on' };
    });
    middle.replaceChildren(...boxes.map((b) => b.box));
    left.replaceChildren(...nodes.size ? [h('h4', {}, 'Tubs')] : [], ...nodes.values(), ...others ? [rest] : []);
    el.classList.toggle('bare', !nodes.size);
    lay();
  }

  /**
   * The end of an address's line. Pulled out and let go over a tub it asks to
   * open that one; pressed, it asks which. Let go anywhere else it goes back.
   * @param {string} host @param {Opener[]} can
   */
  function plug(host, can) {
    let pulled = false;
    const btn = h('button', { type: 'button', class: 'tn-plug', 'aria-label': `Change app, ${host}`, 'data-tip': 'Change app', onclick: (/** @type {MouseEvent} */ e) => { if (!pulled || !e.detail) void ui.change(host); } }); // no detail: the keyboard's
    btn.addEventListener('pointerdown', (/** @type {PointerEvent} */ e) => {
      pulled = false;
      if (e.button || !e.isPrimary || held) return;
      const at = { x: e.clientX, y: e.clientY };
      const targets = [...[...nodes].filter(([name]) => can.some((x) => x.tub === name)), ...others ? [/** @type {const} */ (['', rest])] : []];
      /** @type {typeof targets[number] | undefined} */
      let over;
      const line = () => {
        lines.querySelector('.tn-pull')?.remove();
        // The window can become too narrow for lines while the popup asks.
        if (el.classList.contains('stacked')) return;
        const base = el.getBoundingClientRect(), x0 = el.clientLeft + base.left, y0 = el.clientTop + base.top;
        const from = btn.getBoundingClientRect(), to = over?.[1].getBoundingClientRect();
        const [x, y] = to ? [to.right - x0, to.top + to.height / 2 - y0] : [at.x - x0, at.y - y0];
        const sx = from.left + from.width / 2 - x0, sy = from.top + from.height / 2 - y0, mid = (sx + x) / 2;
        const g = ui.line(`M${sx} ${sy}C${mid} ${sy} ${mid} ${y} ${x} ${y}`, 'web', 'live', [x, y]);
        g.classList.add('tn-pull');
        lines.append(g);
      };
      const move = (/** @type {PointerEvent} */ ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (!held && Math.hypot(ev.clientX - at.x, ev.clientY - at.y) < 5) return;
        [at.x, at.y] = [ev.clientX, ev.clientY];
        if (!held) {
          held = { host, draw: line };
          pulled = true;
          el.classList.add('pulling');
          for (const [, node] of targets) node.classList.add('can');
          lay();
        }
        aim();
      };
      const aim = () => {
        if (!held) return;
        over = targets.find(([, node]) => {
          const r = node.getBoundingClientRect();
          return at.x > r.left - 14 && at.x < r.right + 22 && at.y > r.top - 4 && at.y < r.bottom + 4;
        });
        for (const [, node] of targets) node.classList.toggle('over', node === over?.[1]);
        line();
      };
      const stop = () => {
        for (const [type, fn] of on) removeEventListener(type, /** @type {EventListener} */ (fn), true);
        el.classList.remove('pulling');
        for (const [, node] of targets) node.classList.remove('can', 'over');
      };
      /** The line is where it belongs again, or where it went. */
      const settle = () => {
        const again = held?.again;
        held = undefined;
        if (!again) return lay();
        const on = document.activeElement, key = el.contains(on) ? on?.getAttribute('aria-label') : null;
        again();
        // What had the focus is drawn anew.
        if (key) [...el.querySelectorAll(on?.localName ?? '')].find((x) => x instanceof HTMLElement && x.getAttribute('aria-label') === key && (x.focus({ preventScroll: true }), true));
      };
      const drop = async (/** @type {PointerEvent} */ ev) => {
        if (ev.pointerId !== e.pointerId) return;
        stop();
        if (!held) return;
        // It stays in what it was put into while the popup asks.
        if (over) await ui.change(host, over[0] || undefined);
        settle();
      };
      const cancel = (/** @type {Event} */ ev) => {
        if (ev instanceof KeyboardEvent ? ev.key !== 'Escape' : ev.type === 'blur' && ev.target !== window) return;
        if (held) ev.stopPropagation();
        stop();
        settle();
      };
      /** @type {[string, Function][]} */
      const on = [['pointermove', move], ['pointerup', drop], ['pointercancel', cancel], ['keydown', cancel], ['blur', cancel], ['scroll', aim]];
      for (const [type, fn] of on) addEventListener(type, /** @type {EventListener} */ (fn), true);
    });
    return btn;
  }

  /** Puts each tub level with its addresses, then draws the lines from where everything stands. */
  function lay() {
    const width = el.clientWidth;
    if (!width) return;
    const stacked = width < STACK;
    el.classList.toggle('stacked', stacked);
    const base = el.getBoundingClientRect(), all = [...links.values()].flat();
    /** @param {Element} x */
    const at = (x) => {
      const r = x.getBoundingClientRect(), l = r.left - base.left - el.clientLeft, t = r.top - base.top - el.clientTop;
      return { l, t, r: l + r.width, b: t + r.height, x: l + r.width / 2, y: t + r.height / 2, h: r.height };
    };
    if (!stacked) {
      const col = at(left);
      const wants = [...nodes].map(([name, node]) => {
        const ys = all.filter((l) => l.tub === name).map((l) => at(l.from).y), size = at(node).h;
        return { node, size, want: ys.reduce((a, b) => a + b, 0) / ys.length - size / 2 - col.t };
      }).sort((a, b) => a.want - b.want);
      const tops = level(wants, 9, 0);
      wants.forEach((w, i) => { w.node.style.top = `${tops[i]}px`; });
      const last = wants.length - 1;
      const end = last < 0 ? 0 : Math.ceil((tops[last] ?? 0) + (wants[last]?.size ?? 0));
      rest.style.top = `${end + 9}px`;
      // Room for it at all times, so that nothing moves once a line is pulled.
      left.style.minHeight = last < 0 ? '' : `${end + (others ? 9 + (wants[last]?.size ?? 0) : 0)}px`;
    } else left.style.minHeight = '';

    lines.setAttribute('viewBox', `0 0 ${width} ${el.clientHeight}`);
    const from = at(globe instanceof Element ? globe : web), turn = 12;
    // What is off first, so a line that moves is never under it.
    const trunk = [...boxes].sort((a, b) => Number(a.live) - Number(b.live)).map((b) => {
      const y = at(b.head).y, x = stacked ? RAIL : from.x, to = stacked ? at(b.box).l : at(b.box).r, by = Math.sign(to - x) * turn;
      const start = stacked ? `M${from.l - 4} ${from.y}H${RAIL + turn}Q${RAIL} ${from.y} ${RAIL} ${from.y + turn}` : `M${x} ${from.b + 6}`;
      return ui.line(`${start}V${y - turn}Q${x} ${y} ${x + by} ${y}H${to}`, 'web', b.live ? 'live' : 'off', [to, y]);
    });
    const ends = stacked ? [] : [...all].sort((a, b) => Number(a.live) - Number(b.live)).flatMap((l) => {
      const node = nodes.get(l.tub);
      if (!node || held && l.host === held.host) return [];
      const a = at(l.from), b = at(node), mid = (at(middle).l + b.r) / 2;
      const g = ui.line(`M${at(middle).l} ${a.y}C${mid} ${a.y} ${mid} ${b.y} ${b.r} ${b.y}`, 'web', l.live ? 'live' : 'off', [b.r, b.y]);
      if (l.host) g.dataset.host = l.host;
      return [g];
    });
    lines.replaceChildren(...trunk, ...ends);
    held?.draw();
  }

  const sizes = new ResizeObserver(lay);
  for (const x of [el, middle]) sizes.observe(x);
  return { el, show };
}
