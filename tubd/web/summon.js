// What needs the owner, brought to them in a popup over whatever is on screen:
// a card or a key an agent asked for, or an app to set up before it starts.
// tubd decides what may be asked (src/summon.ts, src/summon-cards.ts,
// src/setup.ts). Everything an agent or an app wrote is put on the page as
// text, through h().

/**
 * @typedef {{ state: 'done' | 'skipped' }} StepResult
 * @typedef {{ key: string, about?: string, required?: boolean, hidden?: boolean }} SetupField
 * @typedef {{ id?: string, required?: boolean, title: string, about?: string } & (
 *   { type: 'card', card: string, tub?: string, why?: string }
 *   | { type: 'secret', key: string, url?: string, replace?: boolean }
 *   | { type: 'choice', key: string, options: { id: string, label: string, about?: string }[], many?: boolean }
 *   | { type: 'text', key: string, placeholder?: string }
 *   | { type: 'todo', url?: string }
 *   | { type: 'values', fields: SetupField[] })} SummonStep
 * An app to set up has `tub`; `saved` are the keys of it that Shared keys has, `hold` says it starts after this, `update` that a new version waits for it, `later` that the owner put it aside.
 * @typedef {{ id: string, agent: string, title: string, why: string, steps: SummonStep[], results: (StepResult | null)[], settled: boolean[], quiet?: boolean, state: string,
 *   tub?: string, saved?: string[], hold?: boolean, update?: boolean, later?: boolean }} Summon
 * @typedef {{ answer?: unknown, saved?: string[] } | undefined} Given
 * @typedef {{ body: Node[], send?: { label: string, ready: () => boolean, go: () => Promise<Given> }, wide?: boolean }} StepView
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
      if (Array.isArray(got)) {
        list = got.filter((r) => !gone.has(r.id));
        // tubd no longer names it: an app of that name may need setting up again one day.
        for (const seen of [gone, aside]) for (const id of seen) if (!got.some((r) => r.id === id)) seen.delete(id);
      }
    } catch (err) {
      // An older tubd behind a newer dashboard has no such route.
      if (/** @type {any} */ (err)?.status === 404) unsupported = true;
      return waiting();
    }
    if (showing) showing.see(list.find((r) => r.id === showing?.id));
    if (!showing && opens) {
      const next = list.find((r) => !r.quiet && !r.later && !aside.has(r.id));
      if (next && !document.hidden && !ui.busy()) open(next);
    }
    return waiting();
  }
  const waiting = () => list.find((r) => r.id !== showing?.id && !r.later);

  /** The owner opened it: from the bar, or from the link their agent gave them. @param {string} id */
  async function openById(id) {
    if (showing?.id === id) return;
    await pull(false);
    if (showing?.id === id) return;
    const r = list.find((x) => x.id === id);
    if (!r) return id.startsWith('setup-') ? ui.toast('Nothing left to set up.') : ui.toast('This request is no longer available. Ask your agent to send it again.', 'bad');
    showing?.aside();
    open(r);
    ui.changed();
  }

  /** @param {Summon} r */
  function open(r) {
    const results = [...r.results];
    const many = () => r.steps.length > 1;
    /** The app this sets up; an agent's request has none. */
    const app = r.tub;
    /** Set up before it opened: the owner says when it is done, not tubd. */
    const already = [...r.settled];
    const tellsItself = (/** @type {number} */ i) => { const s = r.steps[i]; return s?.type === 'card' && (!!app || (SELF.has(s.card) && !already[i])); };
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
    // It opened by itself, perhaps under a press meant for the page.
    const early = (/** @type {Event} */ e) => { e.preventDefault(); e.stopPropagation(); };
    d.addEventListener('cancel', early);
    d.addEventListener('click', early, true);
    setTimeout(() => {
      delete d.dataset.hold;
      d.removeEventListener('cancel', early);
      d.removeEventListener('click', early, true);
    }, SETTLE_MS);

    /** @param {'open' | 'done' | 'closed'} state @param {(StepResult | null)[]} [so] */
    const tell = (state, so) => app ? Promise.resolve({ state }) : api('POST', `/v1/ui/requests/${r.id}/answer`, { state, ...(so ? { results: so } : {}) });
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
        const no = app ? api('PUT', `/v1/tubs/${app}/setup`, { state: 'later' }) : tell('closed');
        no.then(() => {
          if (!app) return ui.toast('Request closed.');
          // It can be opened again from the app's page, but not by itself.
          aside.add(r.id);
          gone.delete(r.id);
          ui.toast(r.update ? `Finish the update later from ${app}’s page.` : `Finish setup any time from ${app}’s page.`);
        }, () => {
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

    /** What tubd asks now: steps it no longer has are done, and new ones join. `again`: an answered one it still asks is open. @param {Summon} fresh @param {boolean} [again] */
    const learn = (fresh, again) => {
      r.saved = fresh.saved;
      r.hold = fresh.hold;
      for (const [i, s] of r.steps.entries()) if (!fresh.steps.some((x) => x.id === s.id)) results[i] ??= { state: 'done' };
      for (const s of fresh.steps) {
        const i = r.steps.findIndex((x) => x.id === s.id);
        if (i < 0) {
          r.steps.push(s);
          results.push(null);
        } else if (again || results[i] === null) {
          r.steps[i] = s;
          results[i] = null;
        }
      }
    };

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
    /** @param {number} mine the step it answers @param {StepResult} result @param {Given} [given] */
    const next = async (mine, result, given) => {
      const so = [...results];
      so[mine] = result;
      const said = app
        ? await api('PUT', `/v1/tubs/${app}/setup`, { step: r.steps[mine]?.id, state: result.state, ...given })
        : await tell(so.includes(null) ? 'open' : 'done', so);
      results[mine] = result;
      if (over) return;
      let more = results.indexOf(null);
      // tubd has more to ask than when this opened: another version came, or a value went.
      if (app && more < 0 && said?.state === 'open') {
        const got = /** @type {Summon[]} */ (await api('GET', '/v1/ui/requests')).find((x) => x.id === r.id);
        if (over) return;
        if (!got) return drop();
        learn(got, true);
        more = results.indexOf(null);
      }
      if (more >= 0 && said?.state !== 'done') {
        at = more;
        return draw();
      }
      finish();
      drop();
      ui.toast(!app ? `Done. ${r.agent} can carry on.`
        : said?.starts ? `${app} is starting.`
          : said?.updates ? `Updating ${app}.`
            : r.update ? `Settings saved. Try updating ${app} again.` : `${app} is set up.`);
    };

    function draw() {
      stop?.();
      stop = undefined;
      const mine = at;
      const step = r.steps[mine];
      if (!step) return;
      const error = h('div', { role: 'alert' });
      const fail = (/** @type {unknown} */ err) => error.replaceChildren(ui.errorBox(err));
      const head = ui.headline([[app ? (r.update ? `${app} has an update` : `Set up ${app}`) : `${r.agent} needs you`, many() && `${mine + 1} of ${r.steps.length}`, !app && step.type === 'card' && step.tub].filter(Boolean).join(' · '), step.title]);
      head.id = 'summon-title';
      head.tabIndex = -1;
      const words = (step.type === 'card' ? step.why : undefined) ?? step.about ?? (mine === 0 ? r.why : undefined);
      const view = views[step.type](/** @type {any} */ (step), fail);
      d.classList.toggle('summon-wide', !!view.wide);
      const { send } = view;
      const go = send && h('button', { class: 'btn btn-primary', type: 'submit', disabled: !send.ready() }, send.label);
      const skip = (app ? !step.required : many()) ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => press(() => next(mine, { state: 'skipped' })) }, 'Skip') : null;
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
          await next(mine, { state: 'done' }, await send.go());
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

    /** The same step with other fields: what was typed, or taken from Shared keys, stays, and so does the cursor. */
    function redraw() {
      const inputs = () => /** @type {HTMLInputElement[]} */ ([...stage.querySelectorAll('.summon-value input')]);
      const had = new Map(inputs().map((x) => [x.name, { value: x.value, saved: x.disabled }]));
      const on = /** @type {HTMLInputElement | null} */ (stage.contains(document.activeElement) ? document.activeElement : null)?.name;
      const top = d.scrollTop;
      draw();
      for (const x of inputs()) {
        const old = had.get(x.name);
        if (old?.saved) /** @type {HTMLElement | null | undefined} */ (x.closest('.summon-value')?.querySelector('button'))?.click();
        else if (old) x.value = old.value;
        if (on && x.name === on) x.focus({ preventScroll: true });
      }
      stage.querySelector('form')?.dispatchEvent(new Event('input'));
      d.scrollTop = top;
    }

    /** @type {{ [T in SummonStep['type']]: (step: Extract<SummonStep, { type: T }>, fail: (err: unknown) => void) => StepView }} */
    const views = {
      card(step, fail) {
        const box = h('div', { class: 'summon-card' }, ui.loading());
        const mine = at;
        ui.card(app && step.card.startsWith('tub-') ? { ...step, tub: app } : step).then((made) => {
          // Moved on, or closed, while it loaded.
          if (over || at !== mine || !d.open) return made.stop?.();
          stop = made.stop;
          if (made.wide) d.classList.add('summon-wide');
          box.replaceChildren(made.el);
        }, (err) => { box.replaceChildren(); fail(err); });
        // A card that shows by itself when it is done moves on by itself. For the others, the owner says.
        const tells = tellsItself(mine);
        return { body: [box], wide: step.card !== 'github', ...(tells ? {} : { send: { label: onward(), ready: () => true, go: async () => undefined } }) };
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
          send: { label: onward(), ready: () => picked.size > 0, go: async () => ({ answer: step.many ? [...picked] : [...picked][0] }) },
        };
      },
      text(step) {
        const input = h('input', { type: 'text', maxLength: 2000, autocomplete: 'off', placeholder: step.placeholder ?? '', 'aria-labelledby': 'summon-title' });
        return { body: [h('label', { class: 'field' }, input)], send: { label: onward(), ready: () => !!input.value.trim(), go: async () => ({ answer: input.value.trim() }) } };
      },
      secret(step) {
        let kept = false;
        const input = h('input', { type: 'password', maxLength: 8192, autocomplete: 'off', spellcheck: 'false', 'aria-labelledby': 'summon-title' });
        const offered = !!app && !!r.saved?.includes(step.key);
        const field = h('label', { class: 'field' }, h('span', { class: 'mono' }, step.key), input,
          offered ? null : h('span', { class: 'hint' }, app ? `Only ${app} gets it.` : step.replace ? 'Replaces this key for every app that uses it.' : 'Saved in Shared keys for your apps.'));
        const page = step.url ? [elsewhere(step.url)] : [];
        if (offered) {
          // The app only named the key: it gets the owner's when they say so.
          /** @type {'saved' | 'new' | undefined} */
          let from;
          const typed = h('div', { class: 'summon-other', hidden: true }, ...page, field);
          /** @param {'saved' | 'new'} which @param {string} label @param {string} about */
          const row = (which, label, about) => h('button', { class: 'head-choice', type: 'button', 'aria-pressed': 'false', onclick: (/** @type {Event} */ e) => {
            from = which;
            for (const x of rows) x.setAttribute('aria-pressed', String(x === e.currentTarget));
            typed.hidden = which !== 'new';
            if (which === 'new') input.focus();
            rows[0].dispatchEvent(new Event('input', { bubbles: true }));
          } }, h('span', {}, h('strong', {}, label), h('small', {}, about)), ui.icon('check', 18));
          const rows = [row('saved', 'Use my saved key', `${step.key} from Shared keys`), row('new', 'Use another key', `Only ${app} gets it`)];
          return {
            body: [h('div', { class: 'summon-choices', role: 'group', 'aria-labelledby': 'summon-title' }, ...rows), typed],
            send: { label: onward(), ready: () => from === 'saved' || (from === 'new' && !!input.value.trim()), go: async () => (from === 'saved' ? { saved: [step.key] } : { answer: input.value.trim() }) },
          };
        }
        return {
          body: [...page, field],
          send: {
            label: app ? onward() : 'Save', ready: () => !!input.value.trim(), go: async () => {
              if (app) return { answer: input.value.trim() };
              await api('PUT', `/v1/keys/${step.key}`, { value: input.value.trim(), ...(step.title !== step.key ? { about: step.title } : {}), ...(step.replace || kept ? {} : { create: true }) });
              // Saved, but tubd may not hear the step is done: pressing Save again is no surprise then.
              kept = true;
              return undefined;
            },
          },
        };
      },
      todo: (step) => ({
        body: step.url ? [elsewhere(step.url)] : [],
        send: { label: onward(), ready: () => true, go: async () => undefined },
      }),
      values(step) {
        const mixed = step.fields.some((f) => f.required) && step.fields.some((f) => !f.required);
        const rows = step.fields.map((f) => {
          let saved = false;
          const input = h('input', { type: f.hidden ? 'password' : 'text', maxLength: 8192, autocomplete: 'off', spellcheck: 'false', name: f.key });
          const use = r.saved?.includes(f.key) ? h('button', { class: 'btn btn-small', type: 'button', 'aria-pressed': 'false', onclick: () => {
            saved = !saved;
            input.disabled = saved;
            input.value = '';
            input.placeholder = saved ? 'From Shared keys' : '';
            use?.setAttribute('aria-pressed', String(saved));
            use?.replaceChildren(saved ? 'Use another' : 'Use my saved key');
            use?.dispatchEvent(new Event('input', { bubbles: true }));
          } }, 'Use my saved key') : null;
          return { f, value: () => input.value.trim(), saved: () => saved, el: h('div', { class: 'summon-value' },
            h('label', { class: 'field' }, h('span', { class: 'mono' }, f.key), input, f.about || (mixed && !f.required) ? h('span', { class: 'hint' }, [f.about, mixed && !f.required && 'Optional'].filter(Boolean).join(' · ')) : null), use) };
        });
        return {
          body: rows.map((x) => x.el),
          send: {
            label: onward(),
            ready: () => rows.every((x) => !x.f.required || x.saved() || x.value()) && rows.some((x) => x.saved() || x.value()),
            go: async () => ({ answer: Object.fromEntries(rows.filter((x) => x.value()).map((x) => [x.f.key, x.value()])), saved: rows.filter((x) => x.saved()).map((x) => x.f.key) }),
          },
        };
      },
    };
    /** The step still open when every other has an answer: the one that finishes it. */
    const lastOpen = () => (results.filter((x) => x === null).length === 1 ? results.indexOf(null) : -1);
    /** What the button says: where pressing it leads. */
    const onward = () => (at !== lastOpen() ? 'Next' : r.hold ? 'Start' : 'Done');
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
          finish();
          ui.toast(app ? `${app} is set up.` : 'This request is no longer active.');
          return;
        }
        const was = JSON.stringify([r.steps[at], r.saved]);
        // A step answered in another window is answered here too.
        if (app) learn(fresh);
        else fresh.results.forEach((x, i) => { results[i] ??= x; });
        const more = results.indexOf(null);
        if (results[at] && more >= 0) {
          at = more;
          return draw();
        }
        // Another version asks for more here: show it, and keep what was typed.
        if (app && r.steps[at]?.type === 'values' && JSON.stringify([r.steps[at], r.saved]) !== was) return redraw();
        if (!app && tellsItself(at) && fresh.settled[at]) once(() => next(at, { state: 'done' })).catch(() => undefined);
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
