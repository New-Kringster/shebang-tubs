// What an agent needs from the owner, brought to them: one of the dashboard's
// own cards, or a few steps in a row, in a popup over whatever is on screen.
// tubd decides what an agent may ask for (src/summon.ts, src/summon-cards.ts).
// Everything an agent wrote is put on the page as text, through h().

/**
 * @typedef {{ state: 'done', answer?: string | string[] } | { state: 'skipped' }} StepResult
 * @typedef {{ type: 'card', card: string, tub?: string, title: string, why?: string }
 *   | { type: 'choice', title: string, about?: string, options: { id: string, label: string, about?: string }[], many?: boolean }
 *   | { type: 'text', title: string, about?: string, placeholder?: string, optional?: boolean }
 *   | { type: 'secret', key: string, title: string, about?: string, url?: string, replace?: boolean }
 *   | { type: 'todo', title: string, about?: string, url?: string }} SummonStep
 * @typedef {{ id: string, agent: string, title: string, why: string, steps: SummonStep[], results: (StepResult | null)[], settled: boolean[], quiet?: boolean, state: string }} Summon
 * @typedef {{ body: Node[], send?: { label: string, ready: () => boolean, go: () => Promise<string | string[] | undefined> }, wide?: boolean }} StepView
 */

/** Presses that were meant for the page under it, just as it opened, do nothing. */
const SETTLE_MS = 800;
/** How often it looks whether the open card is done, faster than the dashboard's own rounds. */
const WATCH_MS = 2000;

/**
 * @param {{
 *   h: any,
 *   api: (method: string, path: string, body?: unknown) => Promise<any>,
 *   dialog: (build: (close: () => void) => (Node | null)[]) => HTMLDialogElement,
 *   headline: (title: [string, string]) => HTMLElement,
 *   icon: (name: string, size?: number) => Node,
 *   out: (href: string, props: object, ...children: any[]) => HTMLElement,
 *   errorBox: (err: unknown) => HTMLElement,
 *   toast: (text: string, tone?: 'ok' | 'bad') => void,
 *   loading: () => Node,
 *   busy: () => boolean,
 *   card: (step: Extract<SummonStep, { type: 'card' }>) => Promise<{ el: HTMLElement, stop?: () => void, wide?: boolean }>,
 *   changed: () => void,
 * }} ui
 */
export function summoner(ui) {
  const { h, api } = ui;
  /** @type {Summon[]} */
  let list = [];
  /** @type {{ id: string, see: (r: Summon | undefined) => void, aside: () => void } | undefined} */
  let showing;
  /** Put aside by the owner, so it does not open by itself again. */
  const aside = new Set();
  /** Finished here: an answer already on its way back may still name it. */
  const gone = new Set();
  let unsupported = false;
  /** Answers can come back out of order: an older one says nothing new. */
  let asked = 0, heard = 0;

  /** Reads what is waiting; opens the first that may (unless `opens` is false), and answers with the one the bar should name. */
  async function pull(opens = true) {
    if (unsupported) return undefined;
    const mine = ++asked;
    try {
      const got = await api('GET', '/v1/ui/requests');
      if (mine < heard) return waiting();
      heard = mine;
      if (Array.isArray(got)) list = got.filter((r) => !gone.has(r.id));
    } catch (err) {
      // An older tubd behind a newer dashboard has no such route.
      if (/** @type {any} */ (err)?.status === 404) unsupported = true;
      return waiting();
    }
    if (showing) showing.see(list.find((r) => r.id === showing?.id));
    if (!showing && opens) {
      const next = list.find((r) => !r.quiet && !aside.has(r.id));
      if (next && !document.hidden && !ui.busy()) open(next);
    }
    return waiting();
  }
  const waiting = () => list.find((r) => r.id !== showing?.id);

  /** The owner opened it: from the bar, or from the link their agent gave them. @param {string} id */
  async function openById(id) {
    if (showing?.id === id) return;
    await pull(false);
    if (showing?.id === id) return;
    const r = list.find((x) => x.id === id);
    if (!r) return ui.toast('This request is no longer available. Ask your agent to send it again.', 'bad');
    showing?.aside();
    open(r);
    ui.changed();
  }

  /** @param {Summon} r */
  function open(r) {
    const results = [...r.results];
    const many = r.steps.length > 1;
    /** Set up before it opened: the owner says when it is done, not tubd. */
    const already = [...r.settled];
    const tellsItself = (/** @type {number} */ i) => { const s = r.steps[i]; return s?.type === 'card' && SELF.has(s.card) && !already[i]; };
    let at = results.indexOf(null);
    let over = false;
    /** An answer is on its way: what tubd says meanwhile is old. */
    let moving = false;
    /** @type {(() => void) | undefined} */
    let stop;
    const stage = h('div', { class: 'summon-stage' });
    const d = ui.dialog(() => [stage]);
    d.classList.add('summon');
    d.setAttribute('aria-labelledby', 'summon-title');
    // closeOutside() leaves a popup with `hold` alone.
    d.dataset.hold = '';
    const early = (/** @type {Event} */ e) => e.preventDefault();
    d.addEventListener('cancel', early);
    setTimeout(() => {
      delete d.dataset.hold;
      d.removeEventListener('cancel', early);
    }, SETTLE_MS);

    /** @param {'open' | 'done' | 'closed'} state @param {(StepResult | null)[]} [so] */
    const tell = (state, so) => api('POST', `/v1/ui/requests/${r.id}/answer`, { state, ...(so ? { results: so } : {}) });
    const finish = () => {
      gone.add(r.id);
      list = list.filter((x) => x.id !== r.id);
    };
    /** Gone from the screen, with nothing more to say to tubd. */
    const drop = () => {
      over = true;
      if (d.open) d.close();
    };
    const watch = setInterval(() => { if (!document.hidden) void pull(); }, WATCH_MS);
    const leave = () => putAside();
    const putAside = () => {
      aside.add(r.id);
      drop();
    };
    d.addEventListener('close', () => {
      clearInterval(watch);
      removeEventListener('hashchange', leave);
      stop?.();
      // Another may be on screen by now.
      if (showing === me) showing = undefined;
      if (!over) {
        // Escape, or a press outside: a no, and the agent hears it.
        finish();
        tell('closed').then(() => ui.toast('Request closed.'), () => {
          // tubd didn't hear it: it stays in the bar, to close again.
          gone.delete(r.id);
          aside.add(r.id);
          ui.changed();
        });
      }
      ui.changed();
    });
    // A link inside a card goes somewhere: let the owner see it, and keep this in the bar.
    addEventListener('hashchange', leave);

    /** One answer at a time: Skip can't overtake a key being saved. @param {() => Promise<void>} work */
    const once = async (work) => {
      if (moving) return;
      moving = true;
      try {
        await work();
      } finally {
        moving = false;
      }
    };
    /** @param {number} mine the step it answers @param {StepResult} result */
    const next = async (mine, result) => {
      const so = [...results];
      so[mine] = result;
      const said = await tell(so.includes(null) ? 'open' : 'done', so);
      results[mine] = result;
      if (over) return;
      const more = results.indexOf(null);
      if (more >= 0 && said?.state !== 'done') {
        at = more;
        return draw();
      }
      finish();
      drop();
      ui.toast(`Done. ${r.agent} can carry on.`);
    };

    function draw() {
      stop?.();
      stop = undefined;
      const mine = at;
      const step = r.steps[mine];
      if (!step) return;
      const error = h('div', { role: 'alert' });
      const fail = (/** @type {unknown} */ err) => error.replaceChildren(ui.errorBox(err));
      const head = ui.headline([[`${r.agent} needs you`, many && `${mine + 1} of ${r.steps.length}`, step.type === 'card' && step.tub].filter(Boolean).join(' · '), step.title]);
      head.id = 'summon-title';
      head.tabIndex = -1;
      const words = (step.type === 'card' ? step.why : step.about) ?? (mine === 0 ? r.why : undefined);
      const view = views[step.type](/** @type {any} */ (step), fail);
      d.classList.toggle('summon-wide', !!view.wide);
      const { send } = view;
      const go = send && h('button', { class: 'btn btn-primary', type: 'submit', disabled: !send.ready() }, send.label);
      const skip = many ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => press(() => next(mine, { state: 'skipped' })) }, 'Skip') : null;
      /** @param {() => Promise<void>} work */
      const press = (work) => once(async () => {
        for (const b of [go, skip]) if (b) b.disabled = true;
        error.replaceChildren();
        try {
          await work();
        } catch (err) {
          fail(err);
          if (go) go.disabled = !send?.ready();
          if (skip) skip.disabled = false;
        }
      });
      const submit = (/** @type {Event} */ e) => {
        e.preventDefault();
        if (!send || go.disabled) return;
        void press(async () => {
          const answer = await send.go();
          await next(mine, { state: 'done', ...(answer === undefined ? {} : { answer }) });
        });
      };
      const actions = go || skip ? h('div', { class: 'actions' }, skip, go) : null;
      // A card has forms of its own, and forms don't nest.
      const wrap = step.type === 'card'
        ? h('div', { class: 'summon-step' }, ...view.body, error, actions)
        : h('form', { class: 'summon-step', onsubmit: submit, oninput: () => { if (go && !moving) go.disabled = !send?.ready(); } }, ...view.body, error, actions);
      if (step.type === 'card') go?.addEventListener('click', submit);
      stage.replaceChildren(...[head, words ? h('p', { class: 'lead' }, words) : null, wrap].filter(Boolean));
      d.scrollTop = 0;
      (wrap.querySelector('input:not([type=checkbox])') ?? head).focus({ preventScroll: true });
    }

    /** @type {{ [T in SummonStep['type']]: (step: Extract<SummonStep, { type: T }>, fail: (err: unknown) => void) => StepView }} */
    const views = {
      card(step, fail) {
        const box = h('div', { class: 'summon-card' }, ui.loading());
        const mine = at;
        ui.card(step).then((made) => {
          // Moved on, or closed, while it loaded.
          if (over || at !== mine || !d.open) return made.stop?.();
          stop = made.stop;
          if (made.wide) d.classList.add('summon-wide');
          box.replaceChildren(made.el);
        }, (err) => { box.replaceChildren(); fail(err); });
        // A card that shows by itself when it is done moves on by itself. For the others, the owner says.
        const tells = tellsItself(mine);
        return { body: [box], wide: step.card !== 'github', ...(tells ? {} : { send: { label: at === lastOpen() ? 'Done' : 'Next', ready: () => true, go: async () => undefined } }) };
      },
      choice(step) {
        const picked = new Set();
        const rows = step.options.map((o) => h('button', { class: 'head-choice', type: 'button', 'aria-pressed': 'false', dataset: { id: o.id }, onclick: () => {
          if (!step.many) picked.clear();
          if (picked.has(o.id)) picked.delete(o.id);
          else picked.add(o.id);
          for (const row of rows) row.setAttribute('aria-pressed', String(picked.has(row.dataset.id)));
          rows[0].dispatchEvent(new Event('input', { bubbles: true }));
        } }, h('span', {}, h('strong', {}, o.label), o.about ? h('small', {}, o.about) : null), ui.icon('check', 18)));
        return {
          body: [h('div', { class: 'summon-choices', role: 'group', 'aria-labelledby': 'summon-title' }, ...rows)],
          send: { label: at === lastOpen() ? 'Done' : 'Next', ready: () => picked.size > 0, go: async () => (step.many ? [...picked] : [...picked][0]) },
        };
      },
      text(step) {
        const input = h('input', { type: 'text', maxLength: 2000, autocomplete: 'off', placeholder: step.placeholder ?? '', 'aria-labelledby': 'summon-title' });
        return {
          body: [h('label', { class: 'field' }, h('span', {}, 'Answer'), input, h('span', { class: 'hint' }, `Goes to ${r.agent}. Don’t enter passwords or codes.`))],
          send: { label: at === lastOpen() ? 'Done' : 'Next', ready: () => !!step.optional || !!input.value.trim(), go: async () => input.value.trim() },
        };
      },
      secret(step) {
        let saved = false;
        const input = h('input', { type: 'password', maxLength: 8192, autocomplete: 'off', spellcheck: 'false', 'aria-labelledby': 'summon-title' });
        return {
          body: [
            step.url ? elsewhere(step.url) : null,
            h('label', { class: 'field' }, h('span', { class: 'mono' }, step.key), input,
              h('span', { class: 'hint' }, step.replace ? 'Replaces this key for every app that uses it.' : 'Saved in Shared keys for your apps.')),
          ].filter((x) => x !== null),
          send: {
            label: 'Save', ready: () => !!input.value.trim(), go: async () => {
              await api('PUT', `/v1/keys/${step.key}`, { value: input.value.trim(), ...(step.title !== step.key ? { about: step.title } : {}), ...(step.replace || saved ? {} : { create: true }) });
              // Saved, but tubd may not hear the step is done: pressing Save again is no surprise then.
              saved = true;
              return undefined;
            },
          },
        };
      },
      todo: (step) => ({
        body: step.url ? [elsewhere(step.url)] : [],
        send: { label: at === lastOpen() ? 'Done' : 'Next', ready: () => true, go: async () => undefined },
      }),
    };
    /** The step still open when every other has an answer: the one that finishes it. */
    const lastOpen = () => (results.filter((x) => x === null).length === 1 ? results.indexOf(null) : -1);
    /** A page somewhere else, named by where it really goes. @param {string} url */
    const elsewhere = (url) => ui.out(url, { class: 'btn summon-link' }, `Open ${new URL(url).host}`, ui.icon('external', 16));

    const me = {
      id: r.id,
      aside: putAside,
      see(/** @type {Summon | undefined} */ fresh) {
        if (moving) return;
        // Answered in another window, taken back, or run out.
        if (!fresh) {
          drop();
          ui.toast('This request is no longer active.');
          return;
        }
        // A step answered in another window is answered here too.
        fresh.results.forEach((x, i) => { results[i] ??= x; });
        const more = results.indexOf(null);
        if (results[at] && more >= 0) {
          at = more;
          return draw();
        }
        if (tellsItself(at) && fresh.settled[at]) once(() => next(at, { state: 'done' })).catch(() => undefined);
      },
    };
    showing = me;
    draw();
    tell('open').catch(() => undefined);
  }

  return { pull, openById };
}

/** The cards tubd can tell are done (`settled` in src/summon-cards.ts). */
const SELF = new Set(['github', 'services', 'public', 'offsite', 'tub-environment']);
