// The machines Tubs knows of, with the agents on each. Pressing an agent opens
// a popup with a switch for every machine it may open. tubd decides who may
// open what (src/modules/ssh/).

/**
 * @typedef {{ ssh: boolean, sudo: boolean }} Access
 * @typedef {{ id: string, name: string, user: string, os: string, kind: string, root: boolean, docker: boolean, sshd: boolean, waiting: boolean, instance?: string }} Machine
 * @typedef {{ kind: 'here' | 'worker' | 'member' | 'other', name: string, id?: string, member?: string, account?: string, role?: string, online?: boolean, version?: string, count?: number, profile?: any, url?: string, address?: string }} Place where Tubs runs
 * @typedef {Partial<Machine> & { id: string, name: string, tubs?: Place, only?: boolean }} Shown a machine on the page; only: Tubs runs there, and no agent has been seen on it
 * @typedef {{ id: string, name: string, machine?: string, was?: string, state: 'on' | 'waiting' | 'off' | 'unknown', access: Record<string, Access> }} Agent
 * @typedef {{ machines: Machine[], agents: Agent[] }} Fleet
 * @typedef {{ words: string, tone: string, start: () => Node | null, agents: Agent[] }} Stopped SSH for agents isn't running: why, the button that starts it if one can, and the agents there are
 */

/** An agent's name without the machine it is drawn on. @param {string} name @param {{ name: string } | undefined} on */
export const shortName = (name, on) => {
  const at = name.lastIndexOf('@');
  if (at < 1 || !on) return name;
  const host = name.slice(at + 1).split('.')[0]?.toLowerCase();
  return host === on.name.toLowerCase() || host === on.name.replace(/-\d+$/, '').toLowerCase() ? name.slice(0, at) : name;
};

/**
 * One entry for each machine: the ones agents run on, with the Tubs that runs
 * there. tubd says which is this one and which is a fleet worker. The rest
 * match by name, and only a name nothing else has: a machine shown twice does
 * less harm than two machines shown as one.
 * @param {Machine[]} machines @param {Place[]} places @returns {Shown[]}
 */
export function oneEach(machines, places) {
  /** @param {{ name: string }} a */
  const named = (a) => (/** @type {{ name: string }} */ b) => a.name.toLowerCase() === b.name.toLowerCase();
  /** @type {Place[]} */
  const all = [];
  for (const kind of ['here', 'worker', 'member', 'other']) {
    const these = places.filter((p) => p.kind === kind);
    for (const p of these) {
      // The account's list can hold any of the others, and a fleet member can be a worker too. Neither has this one.
      const known = kind === 'other' || kind === 'member' ? all.filter((q) => q.kind !== 'here' && q.kind !== kind && named(p)(q)) : [];
      if (known.length !== 1 || these.filter(named(p)).length !== 1) all.push({ ...p });
      else for (const [key, value] of Object.entries(p)) /** @type {any} */ (known[0])[key] ??= value;
    }
  }
  /** @type {Shown[]} */
  const shown = machines.map((m) => ({ ...m }));
  /** @type {Shown[]} */
  const more = [];
  for (const p of all) {
    let on = shown.filter((m) => m.instance && m.instance === (p.kind === 'here' ? 'here' : p.kind === 'worker' ? p.id : ''));
    if (!on.length) {
      const same = shown.filter(named(p));
      if (same.length === 1 && !same[0]?.instance && all.filter(named(p)).length === 1) on = same;
    }
    for (const m of on) m.tubs = p;
    if (!on.length) more.push({ id: `tubs-${p.kind}-${more.length}`, name: p.name, tubs: p, only: true });
  }
  return [...more.filter((m) => m.tubs?.kind === 'here'), ...shown, ...more.filter((m) => m.tubs?.kind !== 'here')];
}

/** What an agent opens on the other machines, in a few words. @param {Agent} a @param {Machine[]} machines */
export function opens(a, machines) {
  const ssh = machines.filter((m) => m.id !== a.machine && !m.waiting && a.access[m.id]?.ssh);
  const sudo = ssh.filter((m) => m.root || a.access[m.id]?.sudo).length;
  if (!ssh.length) return 'No SSH access';
  return `SSH to ${ssh.length} ${ssh.length === 1 ? 'machine' : 'machines'}${!sudo ? '' : ssh.length === 1 ? ' with sudo' : `, sudo on ${sudo}`}`;
}

/**
 * @param {{
 *   h: any, api: (method: string, path: string, body?: unknown) => Promise<any>,
 *   icon: (name: string, size?: number) => Node,
 *   menu: (label: string, items: any[]) => HTMLElement,
 *   tip: (el: HTMLElement, title: string, words: string) => HTMLElement,
 *   dialog: (build: (close: () => void) => (Node | null)[], label?: string) => HTMLDialogElement,
 *   headline: (words: string) => Node,
 *   confirm: (o: { title: [string, string], words: string, act: string, danger?: boolean, run?: () => Promise<void> }) => Promise<boolean>,
 *   marks: (agent: string, name: string) => Node[],
 *   look: (machine: Shown) => Node | null,
 *   places: () => Place[],
 *   every: boolean,
 *   tubs: (place: Place) => { words: string, tone?: string, items: any[] },
 *   stopped: () => Promise<Stopped | undefined>,
 *   detail: (agent: string) => Node[],
 *   copyFix: (machine: Machine) => void,
 * }} ui
 */
export function machineList(ui) {
  const { h, api, icon } = ui;
  const el = h('div', { class: 'mc' });
  /** @type {Fleet} */
  let fleet = { machines: [], agents: [] };
  /** @type {Stopped | undefined} */
  let stopped;
  let drawn = '';
  /** The agent whose popup is open. @type {{ id: string, fill: () => void } | undefined} */
  let opened;

  const on = (/** @type {Agent} */ a) => fleet.machines.find((m) => m.id === a.machine);
  /** Draws a part again and leaves the keyboard where it was. @param {HTMLElement} part @param {() => void} fill */
  const keep = (part, fill) => {
    const held = part.contains(document.activeElement) ? document.activeElement?.getAttribute('aria-label') : null;
    fill();
    if (held) /** @type {HTMLElement | null} */ (part.querySelector(`[aria-label="${CSS.escape(held)}"]`))?.focus();
  };

  /** @param {Agent} a @param {Machine} m @param {Partial<Access>} want @param {HTMLInputElement} sw */
  async function change(a, m, want, sw) {
    const save = async () => {
      const now = await api('PUT', `/v1/ssh/agents/${a.id}/machines/${m.id}`, want);
      // The list may have been read again meanwhile, from before this was saved.
      (fleet.agents.find((x) => x.id === a.id) ?? a).access[m.id] = now;
    };
    if (want.sudo || (m.root && want.ssh)) {
      sw.checked = false;
      await ui.confirm({ title: [m.root ? 'Allow root SSH on' : 'Enable sudo on', m.name], words: `${shortName(a.name, on(a))} can read, change or delete anything on this machine. Turning ${m.root ? 'root SSH' : 'sudo'} off later won’t undo those changes.`, act: m.root ? 'Allow root SSH' : 'Enable sudo', danger: true, run: save });
    } else {
      sw.setAttribute('aria-busy', 'true');
      await save().catch(() => undefined); // the toast says why
    }
    draw();
  }

  /** @param {Agent} a */
  const allow = (a) => ui.confirm({
    title: ['Allow', `${shortName(a.name, on(a))} on ${on(a)?.name ?? a.was}`],
    words: 'It can sign in to your other machines as you, and agents you allow there can sign in here as you. Sudo is off by default.', act: 'Allow',
    run: async () => { await api('POST', `/v1/ssh/agents/${a.id}/allow`); await load(); draw(); },
  });

  /** One machine the agent may open, with its switches. @param {Agent} a @param {Machine} m */
  function access(a, m) {
    const got = a.access[m.id], name = shortName(a.name, on(a));
    /** @param {'ssh' | 'sudo'} key @param {string} words */
    const toggle = (key, words) => {
      const sw = h('input', { type: 'checkbox', role: 'switch', class: `switch ${key}`, checked: !!got?.[key], disabled: !got, 'aria-label': `${words} for ${name} on ${m.name}`,
        // Saved at once, so a press outside has nothing to discard.
        oninput: (/** @type {Event} */ e) => e.stopPropagation(), onchange: () => void change(a, m, { [key]: sw.checked }, sw) });
      return h('td', {}, h('label', {}, sw));
    };
    const words = m.root ? 'Root SSH' : m.sshd ? null : 'SSH isn’t answering';
    const docker = m.docker && got && !got.sudo && !m.root
      ? ui.tip(h('span', { class: 'mc-warn' }, icon('alert', 15)), 'Docker gives root access', `${m.user} can use Docker to get root access even with sudo off. Remove ${m.user} from the docker group to prevent this.`) : null;
    return h('tr', { class: m.root ? 'root' : '' }, h('th', { scope: 'row' }, h('span', { class: 'mc-ic' }, ui.look(m) ?? face(m)), h('span', {}, h('strong', {}, m.name, docker), words ? h('small', {}, words) : null)),
      toggle('ssh', m.root ? 'Root SSH' : 'SSH'), m.root ? h('td', {}) : toggle('sudo', 'Sudo'));
  }

  /** @param {string} id */
  function open(id) {
    const body = h('div', { class: 'mc-access' });
    const fill = () => {
      const a = fleet.agents.find((x) => x.id === id);
      if (!a) return void body.closest('dialog')?.close();
      const others = a.state === 'on' ? oneEach(fleet.machines, ui.places()).flatMap((m) => m.only || m.waiting || m.id === a.machine ? [] : [/** @type {Machine} */ (m)]) : [];
      body.replaceChildren(...[others.length ? h('p', { class: 'lead' }, 'Choose which machines this agent can access over SSH and grant sudo for full control.') : null,
        others.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Machine')), h('th', { scope: 'col' }, 'SSH'), h('th', { scope: 'col' }, 'Sudo'))), h('tbody', {}, others.map((m) => access(a, m)))) : null,
        ...ui.detail(id)].filter((x) => x !== null));
    };
    const a = fleet.agents.find((x) => x.id === id);
    if (!a) return;
    const m = on(a);
    const d = ui.dialog(() => [ui.headline(m ? `${shortName(a.name, m)} on ${m.name}` : a.name), body]);
    d.classList.add('mc-dialog');
    opened = { id, fill: () => keep(body, fill) };
    d.addEventListener('close', () => { opened = undefined; });
    fill();
  }

  /** @param {{ kind?: string }} m */
  const face = (m) => icon(m.kind === 'laptop' ? 'laptop' : 'server', 20);
  /** @param {Agent} a */
  const row = (a) => h('div', { class: 'mc-agent' },
    h('button', { type: 'button', class: 'mc-open', 'aria-label': `Access for ${shortName(a.name, on(a))}${on(a) ? ` on ${on(a)?.name}` : ''}`, onclick: () => open(a.id) }, h('span', { class: 'mc-marks' }, ...ui.marks(a.id, a.name)),
      h('strong', {}, shortName(a.name, on(a))), a.state === 'on' ? h('small', {}, opens(a, fleet.machines)) : a.state === 'unknown' ? null : h('small', {}, 'Awaiting approval'), icon('chevron', 15)),
    a.state === 'waiting' || a.state === 'off' ? h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => void allow(a) }, 'Allow') : null);

  /** @param {Shown} m */
  function machine(m) {
    const agents = fleet.agents.filter((a) => a.machine === m.id), tubs = m.tubs ? ui.tubs(m.tubs) : undefined;
    const seen = m.only ? undefined : /** @type {Machine} */ (m);
    const items = [...tubs?.items ?? [], ...seen && !seen.waiting ? [{ icon: 'trash', label: 'Remove machine', danger: true, onclick: () => ui.confirm({
      title: ['Remove', m.name], words: 'Agents lose SSH access to and from this machine within about 5 minutes. Open sessions stay open until closed. Allow its agents again to restore their access.', act: 'Remove', danger: true,
      run: async () => { await api('DELETE', `/v1/ssh/machines/${m.id}`); await load(); draw(); } }) }] : []];
    return h('section', { class: 'mc-row', 'aria-label': m.name },
      h('header', {}, h('span', { class: 'mc-ic' }, ui.look(m) ?? face(m)), h('div', {}, h('strong', {}, m.name), tubs ? h('small', { class: tubs.tone ?? '' }, tubs.words) : null),
        items.length ? ui.menu(`More for ${m.name}`, items) : null),
      h('div', { class: 'mc-agents' }, ...agents.length ? agents.map(row) : stopped ? [] : [h('small', { class: 'mc-none' }, 'No agents')],
        !seen || seen.sshd || seen.waiting ? null : h('div', { class: 'mc-fix' }, h('span', { class: 'mc-warn' }, icon('alert', 15)), h('span', {}, 'SSH isn’t answering'),
          h('button', { type: 'button', class: 'btn btn-small', 'aria-label': `Copy fix for ${m.name}`, onclick: () => ui.copyFix(seen) }, 'Copy fix'))));
  }

  function draw() {
    // `every`: also the machines where only Tubs is known to run.
    const shown = oneEach(fleet.machines, ui.places()).filter((m) => ui.every || !m.only);
    const lost = fleet.agents.filter((a) => !on(a));
    el.hidden = !shown.length && !lost.length;
    keep(el, () => el.replaceChildren(...shown.map(machine), ...stopped ? lost.length || ui.every ? [h('section', { class: 'mc-row', 'aria-label': 'Agents' },
      h('header', {}, h('span', { class: 'mc-ic' }, icon('bot', 20)), h('div', {}, h('strong', {}, 'Agents'), h('small', { class: stopped.tone }, stopped.words)), stopped.start()),
      h('div', { class: 'mc-agents' }, ...lost.length ? lost.map(row) : [h('small', { class: 'mc-none' }, 'No agents')]))] : [] : lost.length ? [h('section', { class: 'mc-row', 'aria-label': 'Unknown machine' },
      h('header', {}, h('span', { class: 'mc-ic' }, icon('bot', 20)), h('div', {}, h('strong', {}, 'Unknown machine'), lost.some((a) => a.state === 'unknown') ? h('small', {}, 'The machine will appear the next time the agent uses Tubs.') : null)),
      h('div', { class: 'mc-agents' }, ...lost.map(row)))] : []));
    opened?.fill();
  }

  async function load() {
    stopped = await ui.stopped();
    fleet = stopped ? { machines: [], agents: stopped.agents } : await api('GET', '/v1/ssh');
  }

  return {
    el,
    /** Reads it again, and draws only what changed: a switch or menu being used stays put. @param {string} [also] what the popup depends on */
    async refresh(also = '') {
      await load();
      const next = JSON.stringify([fleet, stopped, ui.places(), also]);
      if (next === drawn || el.querySelector('.menu.open') || document.querySelector('.mc-access [aria-busy=true]')) return;
      drawn = next;
      draw();
    },
  };
}
