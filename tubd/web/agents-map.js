// The machines agents run on, and what each agent may open: one agent is
// picked at a time, its lines light up, and every other machine carries the
// switches for it. tubd decides who may open what (src/ssh.ts).

/**
 * @typedef {{ ssh: boolean, sudo: boolean }} Access
 * @typedef {{ id: string, name: string, user: string, os: string, kind: string, root: boolean, docker: boolean, sshd: boolean, waiting: boolean, instance?: string }} Machine
 * @typedef {{ id: string, name: string, machine?: string, was?: string, state: 'on' | 'waiting' | 'off' | 'unknown', access: Record<string, Access> }} Agent
 * @typedef {{ machines: Machine[], agents: Agent[] }} Fleet
 * @typedef {{ x: number, y: number, w: number, h: number }} Box
 */

const SVG = 'http://www.w3.org/2000/svg';
/** Narrower than this, the machines stack and the lines run down their left. */
const STACK = 700;
/** Where the shared line runs, left of stacked machines. */
const RAIL = 11;

/** @param {Box} b @returns {[number, number]} */
const middle = (b) => [b.x + b.w / 2, b.y + b.h / 2];

/** An agent's name without the machine it is drawn on. @param {string} name @param {Machine | undefined} on */
export const shortName = (name, on) => {
  const at = name.lastIndexOf('@');
  if (at < 1 || !on) return name;
  const host = name.slice(at + 1).split('.')[0]?.toLowerCase();
  return host === on.name.toLowerCase() || host === on.name.replace(/-\d+$/, '').toLowerCase() ? name.slice(0, at) : name;
};

/**
 * Where the machines stand: around an oval, so no line between two of them
 * runs behind a third. Middles, as shares of the width and the height.
 * @param {number} n @returns {[number, number][]}
 */
export function places(n) {
  if (n < 2) return [[0.5, 0.5]];
  if (n === 2) return [[0, 0.5], [1, 0.5]];
  if (n === 4) return [[0, 0], [1, 0], [1, 1], [0, 1]];
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI - Math.PI / 2 - (n % 2 ? 0 : Math.PI / n);
    return [0.5 + Math.cos(a) / 2, 0.5 + Math.sin(a) / 2];
  });
}

/**
 * @param {{
 *   h: any, api: (method: string, path: string, body?: unknown) => Promise<any>,
 *   icon: (name: string, size?: number) => Node,
 *   menu: (label: string, items: any[]) => HTMLElement,
 *   tip: (el: HTMLElement, title: string, words: string) => HTMLElement,
 *   confirm: (o: { title: [string, string], words: string, act: string, danger?: boolean, run?: () => Promise<void> }) => Promise<boolean>,
 *   marks: (agent: string, name: string) => Node[],
 *   look: (machine: Machine) => Node | null,
 *   detail: (agent: string) => Node | null,
 *   copyFix: (machine: Machine) => void,
 * }} ui
 */
export function agentsMap(ui) {
  const { h, api, icon } = ui;
  const lines = document.createElementNS(SVG, 'svg');
  lines.setAttribute('class', 'am-lines');
  lines.setAttribute('aria-hidden', 'true');
  const field = h('div', { class: 'am-field' });
  const canvas = h('div', { class: 'am' }, lines, field);
  const foot = h('div', { class: 'am-foot' });
  const el = h('div', { class: 'am-wrap' }, canvas, foot);
  /** @type {Fleet} */
  let fleet = { machines: [], agents: [] };
  /** @type {string | undefined} */
  let picked;
  let drawn = '';
  /** @type {Map<string, HTMLElement>} */
  let cards = new Map();

  const agent = () => fleet.agents.find((a) => a.id === picked);

  /** @param {string} id */
  function pick(id) {
    if (picked === id) return;
    picked = id;
    draw();
  }

  /** @param {Agent} a @param {Machine} m @param {Partial<Access>} want @param {HTMLInputElement} sw */
  async function change(a, m, want, sw) {
    const save = async () => {
      const got = await api('PUT', `/v1/ssh/agents/${a.id}/machines/${m.id}`, want);
      a.access[m.id] = got;
    };
    const label = sw.getAttribute('aria-label');
    if (want.sudo || (m.root && want.ssh)) {
      sw.checked = false;
      await ui.confirm({ title: [m.root ? 'Allow root SSH on' : 'Enable sudo on', m.name], words: `${shortName(a.name, fleet.machines.find((x) => x.id === a.machine))} can read, change or delete anything on this machine. Turning ${m.root ? 'root SSH' : 'sudo'} off later won’t undo those changes.`, act: m.root ? 'Allow root SSH' : 'Enable sudo', danger: true, run: save });
    } else {
      sw.setAttribute('aria-busy', 'true');
      await save().catch(() => undefined); // the toast says why
    }
    draw();
    /** @type {HTMLElement | null} */ (field.querySelector(`[aria-label="${CSS.escape(label ?? '')}"]`))?.focus();
  }

  /** @param {Agent} a @param {Machine | undefined} m */
  const allow = (a, m) => ui.confirm({
    title: ['Allow', `${shortName(a.name, m)} on ${m?.name ?? a.was}`],
    words: 'It can sign in to your other machines as you, and agents you allow there can sign in here as you. Sudo is off by default.', act: 'Allow',
    run: async () => { await api('POST', `/v1/ssh/agents/${a.id}/allow`); await load(); picked = a.id; draw(); },
  });

  /** @param {Machine} m @param {Agent | undefined} a the picked agent */
  function controls(m, a) {
    if (m.waiting) return null;
    if (a?.machine === m.id) return h('div', { class: 'am-here' }, 'This machine');
    const got = a?.access[m.id];
    const from = a ? shortName(a.name, fleet.machines.find((x) => x.id === a.machine)) : '';
    /** @param {string} name @param {'ssh' | 'sudo'} key */
    const row = (name, key) => {
      const sw = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: !!got?.[key], disabled: !got, 'aria-label': `${name} for ${from || 'this agent'} on ${m.name}`,
        onchange: () => { if (a) void change(a, m, { [key]: sw.checked }, sw); } });
      return h('label', { class: `am-sw ${key}` }, icon(key === 'ssh' ? 'terminal' : 'shield', 15), h('span', {}, name), sw);
    };
    if (m.root) return h('div', { class: 'am-sws one' }, row('Root SSH', 'ssh'));
    const sudo = row('Sudo', 'sudo');
    if (m.docker && got && !got.sudo) sudo.querySelector('.icon').replaceWith(ui.tip(h('span', { class: 'am-warn' }, icon('alert', 15)), 'Docker gives root access', `${m.user} can use Docker to get root access even with sudo off. Remove ${m.user} from the docker group to prevent this.`));
    return h('div', { class: 'am-sws' }, row('SSH', 'ssh'), sudo);
  }

  /** @param {Machine | undefined} m @param {Agent[]} on @param {Agent | undefined} a */
  function card(m, on, a) {
    const chips = on.map((x) => h('div', { class: 'am-agent' },
      h('button', { type: 'button', class: 'am-pick', 'aria-pressed': String(x.id === picked), onclick: () => pick(x.id) }, ...ui.marks(x.id, x.name), h('span', {}, shortName(x.name, m))),
      x.state === 'waiting' || x.state === 'off' ? h('button', { type: 'button', class: 'btn btn-small btn-primary am-allow', onclick: () => void allow(x, m) }, 'Allow') : null));
    if (!m) return h('section', { class: 'am-card lost', 'aria-label': 'Agents without a machine' },
      h('header', {}, h('span', { class: 'am-ic' }, icon('bot', 20)), h('div', {}, h('strong', {}, 'No SSH yet'))),
      h('div', { class: 'am-agents' }, ...chips),
      on.some((x) => x.state === 'unknown') ? h('small', {}, 'Joins next time this agent uses Tubs') : null);
    return h('section', { class: `am-card${m.waiting ? ' waiting' : ''}${a?.machine === m.id ? ' from' : ''}`, 'aria-label': m.name },
      h('header', {}, h('span', { class: 'am-ic' }, ui.look(m) ?? icon(m.kind === 'laptop' ? 'laptop' : 'server', 20)),
        h('div', {}, h('strong', {}, m.name), h('small', { class: m.root ? 'root' : '' }, m.user)),
        m.waiting ? null : ui.menu(`More for ${m.name}`, [{ icon: 'trash', label: 'Remove machine', danger: true, onclick: () => ui.confirm({
          title: ['Remove', m.name], words: 'Agents lose SSH access to and from this machine within about 5 minutes. Open sessions stay open until closed. Allow its agents again to restore their access.', act: 'Remove', danger: true,
          run: async () => { await api('DELETE', `/v1/ssh/machines/${m.id}`); await load(); } }) }])),
      h('div', { class: 'am-agents' }, ...chips),
      m.sshd || m.waiting ? null : h('div', { class: 'am-fix' }, h('span', { class: 'am-warn' }, icon('alert', 15)), h('span', {}, 'SSH isn’t answering'),
        h('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Copy fix for ${m.name}`, onclick: () => ui.copyFix(m) }, 'Copy fix')),
      controls(m, a));
  }

  function draw() {
    if (!fleet.agents.some((a) => a.id === picked)) picked = (fleet.agents.find((a) => a.state === 'on') ?? fleet.agents[0])?.id;
    const a = agent();
    const lost = fleet.agents.filter((x) => !fleet.machines.some((m) => m.id === x.machine));
    cards = new Map();
    for (const m of fleet.machines) cards.set(m.id, card(m, fleet.agents.filter((x) => x.machine === m.id), a));
    if (lost.length) cards.set('', card(undefined, lost, a));
    el.hidden = !cards.size;
    field.replaceChildren(...cards.values());
    foot.replaceChildren(...[a ? ui.detail(a.id) : null].filter((x) => x !== null));
    lay();
  }

  /** Puts the cards in place and draws the lines between them. */
  function lay() {
    const width = canvas.clientWidth;
    if (!width || !cards.size) return;
    const stacked = width < STACK || cards.size > 8;
    canvas.classList.toggle('stacked', stacked);
    canvas.classList.toggle('rows', stacked && width >= STACK);
    const all = [...cards.values()];
    if (stacked) {
      canvas.style.height = '';
      for (const c of all) c.style.translate = '';
    } else {
      const tall = Math.max(...all.map((c) => c.offsetHeight)), wide = all[0]?.offsetWidth ?? 0, pad = 26;
      const rows = all.length < 3 ? 1 : all.length < 5 ? 2 : 3;
      const height = rows === 1 ? Math.max(300, tall + 2 * pad) : rows * tall + (rows - 1) * 34 + 2 * pad;
      canvas.style.height = `${height}px`;
      places(all.length).forEach(([x, y], i) => {
        const c = /** @type {HTMLElement} */ (all[i]);
        c.style.translate = `${Math.round(pad + x * (width - 2 * pad - wide))}px ${Math.round(pad + y * (height - 2 * pad - tall) + (tall - c.offsetHeight) / 2)}px`;
      });
    }
    const base = canvas.getBoundingClientRect();
    /** @param {string} id @returns {Box | undefined} */
    const box = (id) => {
      const r = cards.get(id)?.getBoundingClientRect();
      return r && { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    };
    lines.setAttribute('viewBox', `0 0 ${width} ${canvas.clientHeight}`);
    lines.replaceChildren();
    const a = agent();
    const known = fleet.machines.filter((m) => !m.waiting);
    // What is open between the others, quiet behind the picked agent's own.
    if (!stacked) for (const [i, one] of known.entries()) for (const two of known.slice(i + 1)) {
      if (a?.state === 'on' && (one.id === a.machine || two.id === a.machine)) continue;
      const open = fleet.agents.some((x) => (x.machine === one.id && x.access[two.id]?.ssh) || (x.machine === two.id && x.access[one.id]?.ssh));
      const from = box(one.id), to = box(two.id);
      if (open && from && to) line(middle(from), middle(to), 'rest');
    }
    const from = a?.machine ? box(a.machine) : undefined;
    if (a?.state !== 'on' || !from) return;
    /** @type {number[]} how far the shared line runs beside stacked machines */
    const ends = [];
    for (const m of known) {
      const got = a.access[m.id], to = box(m.id);
      if (!got || !to) continue;
      const cls = !got.ssh ? 'off' : got.sudo ? 'sudo' : 'on';
      if (!stacked) { line(middle(from), middle(to), cls); continue; }
      const y = to.y + to.h / 2;
      if (got.ssh) ends.push(y);
      line([RAIL, y], [to.x, y], cls);
    }
    if (!ends.length) return;
    const y = from.y + from.h / 2;
    line([RAIL, y], [from.x, y], 'rail');
    line([RAIL, Math.min(y, ...ends)], [RAIL, Math.max(y, ...ends)], 'rail');
  }

  /** @param {[number, number]} a @param {[number, number]} b @param {string} cls */
  function line(a, b, cls) {
    const g = document.createElementNS(SVG, 'g');
    g.setAttribute('class', `am-line ${cls}`);
    for (const name of cls === 'on' || cls === 'sudo' ? ['wire', 'flow'] : ['wire']) {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('class', name);
      p.setAttribute('d', `M${a[0]} ${a[1]} L${b[0]} ${b[1]}`);
      g.append(p);
    }
    lines.append(g);
  }

  async function load() {
    fleet = await api('GET', '/v1/ssh');
  }

  new ResizeObserver(lay).observe(canvas);
  return {
    el,
    /** Reads it again, and draws only what changed: a switch being used stays put. @param {string} [also] what the detail depends on */
    async refresh(also = '') {
      await load();
      const next = JSON.stringify([fleet, also]);
      if (next === drawn || field.querySelector('[aria-busy=true]')) return;
      drawn = next;
      const held = field.contains(document.activeElement) ? document.activeElement?.getAttribute('aria-label') : null;
      draw();
      if (held) /** @type {HTMLElement | null} */ (field.querySelector(`[aria-label="${CSS.escape(held)}"]`))?.focus();
    },
  };
}
