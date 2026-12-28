// Actions that put something in front of the owner: an agent asks for one of
// the dashboard's cards or a key only they have (ui.show), and the dashboard opens it
// and answers. See ../../summon.ts and ../../summon-cards.ts.
import { TubError } from '../../errors.ts';
import { CARDS, cardOf, judge } from '../../summon-cards.ts';
import { words } from '../../steps.ts';
import { MAX_STEPS, MAX_WAIT_SECONDS, readSteps, summonView } from '../../summon.ts';
import { action, type Action, type CallCtx } from '../registry.ts';
import { s } from '../schema.ts';
import { need } from '../util.ts';

const NO_UI = 'this instance cannot show cards to its owner';

/** Who is asking: an agent with a key of its own, or a script with the instance's key. */
function asker(c: CallCtx): { id: string; name: string } {
  if (c.caller.kind !== 'key') throw new TubError(400, 'only agents ask for cards; the owner opens them in the dashboard');
  return c.caller.agent ? { id: c.caller.agent.id, name: c.caller.agent.name } : { id: 'api-key', name: 'A script' };
}

/** Seeing and answering requests is the signed-in owner's, whatever agents may do: an agent must not answer for them. */
function ownerOnly(c: CallCtx): void {
  if (c.caller.kind !== 'owner') throw new TubError(403, 'only the owner answers these, in the dashboard');
}

export const uiActions: Action[] = [
  action({
    id: 'ui.cards', method: 'GET', path: '/v1/ui/cards', group: 'read',
    title: 'List cards for the owner',
    doc: 'The dashboard cards ui.show can open: [{card, title, about, tub?, show, use?, needs?, why}]. show: whether you may ask for it now. When false, do it yourself with the actions in use; when needs is there too, you may ask for one of those by naming it. A card marked tub needs a tub\'s name, and is judged when you ask.',
    input: {},
    run: (_i, c, d) => Promise.all(Object.entries(CARDS).map(async ([card, x]) => ({
      card, title: x.title, about: x.about,
      ...(x.tub ? { tub: true, use: [...x.does] } : await judge(card, undefined, c.caller, d).catch((e: Error) => ({ show: false, use: [], why: e.message }))),
    }))),
  }),
  action({
    id: 'ui.show', method: 'POST', path: '/v1/ui/requests', group: 'read',
    title: 'Ask the owner to finish something', done: 'Asked the owner to finish something',
    doc: 'Opens a dashboard card in front of the owner as a popup, instead of telling them where to find it. Use this only when you need the owner. If you can change a card yourself, the request is refused and lists the actions to use. '
      + 'Never use it to ask a question: ask in your own chat, so the owner needn\'t sign in to Tubs to answer. '
      + 'Give card (from ui.cards), or steps for several in one popup, one at a time. '
      + `Steps (1 to ${MAX_STEPS}): {type: "card", card, tub?, why?, needs?} or `
      + '{type: "secret", key, title?, about?, url?, replace?} (kept in Shared keys under key; you never get the value). '
      + '-> {id, link, state, steps}. Read it with ui.request.get, and give the owner the link if it stays "waiting".',
    maxBody: 32 * 1024,
    input: {
      card: s.opt(s.str('one card, such as github', { max: 40 })),
      tub: s.opt(s.str('the tub, for a tub\'s card', { max: 40 })),
      needs: s.opt(s.str('the action you can\'t do, for a card you can do part of', { max: 60 })),
      why: s.str('one short line the owner reads: what it is for', { max: 200 }),
      title: s.opt(s.str('a title for several steps', { max: 80 })),
      steps: s.opt(s.any('several steps, instead of card')),
    },
    run: async (i, c, d) => {
      const summons = need(d.summons, NO_UI);
      const agent = asker(c);
      if ((i.card === undefined) === (i.steps === undefined)) throw new TubError(400, 'give either card or steps');
      if (i.steps !== undefined && (i.tub !== undefined || i.needs !== undefined)) throw new TubError(400, 'with steps, put tub and needs on the card step');
      const why = words('why', i.why, 200);
      if (!why) throw new TubError(400, 'why is required: one short line the owner reads');
      const steps = readSteps(i.steps ?? [{ type: 'card', card: i.card, ...(i.tub !== undefined ? { tub: i.tub } : {}), ...(i.needs !== undefined ? { needs: i.needs } : {}) }], (card, tub) => cardOf(card, tub).title);
      for (const step of steps) {
        if (step.type !== 'card') continue;
        const v = await judge(step.card, step.tub, c.caller, d, step.needs);
        if (!v.show) throw new TubError(409, `${step.title} was not shown: ${v.why}`);
      }
      const secrets = steps.filter((x) => x.type === 'secret');
      if (new Set(secrets.map((x) => x.key)).size !== secrets.length) throw new TubError(400, 'two steps ask for the same key');
      if (secrets.length) {
        const kept = new Set((await d.store.sharedKeys()).keys.map((k) => k.key));
        const there = secrets.find((x) => kept.has(x.key) && !x.replace);
        if (there) throw new TubError(409, `Shared keys has ${there.key} already, and tubs that need it get it. Ask with replace: true only if it stopped working.`);
      }
      const made = summons.create(agent, { title: words('title', i.title, 80) ?? steps[0]!.title, why, steps });
      const at = d.settings?.ownerOrigin ?? c.origin ?? '';
      return { ...summonView(made), link: `${at}/#/ask/${made.id}`, ...(made.quiet ? { note: 'the owner just closed a request of yours, so this one waits in the dashboard\'s bar until they open it' } : {}) };
    },
  }),
  action({
    id: 'ui.request.get', method: 'GET', path: '/v1/ui/requests/:id', group: 'read',
    title: 'Read what the owner did',
    doc: `Your own request: {id, state, steps: [{type, title, state}]}. state: waiting (not yet opened), open (opened but unfinished), done, closed (they said no: don't ask again unprompted) or expired. wait holds the answer up to that many seconds (at most ${MAX_WAIT_SECONDS}) until they finish. A step can be skipped. Check a card's result with its own action, such as github.get.`,
    input: { id: s.str('the request'), wait: s.opt(s.int('seconds to wait', { min: 0, max: MAX_WAIT_SECONDS })) },
    run: (i, c, d) => {
      const summons = need(d.summons, NO_UI);
      const { id } = asker(c);
      const now = summons.get(i.id, id);
      if (!i.wait) return summonView(now);
      return { reply: 'slow' as const, result: summons.wait(i.id, id, i.wait).then(summonView), failed: (e: Error) => ({ error: e.message }) };
    },
  }),
  action({
    id: 'ui.request.cancel', method: 'DELETE', path: '/v1/ui/requests/:id', group: 'read',
    title: 'Take back a request to the owner', done: 'Took back a request to the owner',
    doc: 'Takes back your own request; the popup closes.',
    input: { id: s.str('the request') },
    run: (i, c, d) => {
      need(d.summons, NO_UI).cancel(i.id, asker(c).id);
      return { cancelled: i.id };
    },
  }),
  action({
    id: 'ui.requests', method: 'GET', path: '/v1/ui/requests', group: 'owner',
    title: 'Show what agents and apps need from the owner', doc: 'For the dashboard: agents\' requests waiting for the owner, oldest first, with whether each card step is already done (settled), then apps to set up (tub, steps, saved: the keys Shared keys has, answered with tub.setup.answer). Only the signed-in owner can read it.',
    input: {},
    run: async (_i, c, d) => {
      ownerOnly(c);
      const agents = d.agents ? new Set(d.agents.list().map((a) => a.id)) : undefined;
      const list = d.summons?.pending(agents && ((id) => id === 'api-key' || agents.has(id))) ?? [];
      // Apps with something to set up come after: an agent is waiting for its answer.
      const setups = (await d.store.setups()).map((x) => ({
        id: `setup-${x.tub}`, tub: x.tub, agent: x.tub, title: 'Set up', why: '', state: 'waiting',
        steps: x.steps, results: x.steps.map(() => null), settled: x.steps.map(() => false),
        saved: x.saved, hold: x.hold, update: x.update,
        ...(x.waits ? { quiet: true } : {}), ...(x.later ? { later: true } : {}),
      }));
      return [...await Promise.all(list.map(async ({ agent, ...r }) => ({
        ...r, agent: agent.name,
        settled: await Promise.all(r.steps.map(async (step) => step.type === 'card' && !!(await Promise.resolve(CARDS[step.card]?.settled?.(d, step.tub ?? '')).catch(() => false)))),
      }))), ...setups];
    },
  }),
  action({
    id: 'ui.request.answer', method: 'POST', path: '/v1/ui/requests/:id/answer', group: 'owner',
    title: 'Answer an agent\'s request', done: 'Answered an agent\'s request',
    doc: 'For the dashboard: state open, done or closed, and results, one for each step ({state: "done"}, {state: "skipped"} or null). Only the signed-in owner can.',
    input: { id: s.str('the request'), state: s.str('open, done or closed', { enum: ['open', 'done', 'closed'] }), results: s.opt(s.any('one entry for each step')) },
    run: (i, c, d) => {
      ownerOnly(c);
      return { state: need(d.summons, NO_UI).answer(i.id, i).state };
    },
  }),
];
