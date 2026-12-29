// The features that start and stop on their own (src/modules/).
import { action, type Action } from '../registry.ts';
import { s } from '../schema.ts';
import { need } from '../util.ts';

const NONE = 'this tubd has no features to turn on or off';

export const moduleSwitches: Action[] = [
  action({
    id: 'module.list', method: 'GET', path: '/v1/modules', group: 'owner',
    title: 'List features', doc: 'Lists features you can turn on or off while the rest of Tubs keeps running. Returns [{id, title, about, ownSwitch?, on, state, reason?, losing?, without?}]. on is the requested setting. state is off, starting, on, stopping or failed. reason explains a failure. ownSwitch means the feature also has its own switch on its own settings page. losing and without together say what happens if you turn the feature off.',
    input: {}, run: (_i, _c, d) => need(d.modules, NONE).list(),
  }),
  action({
    id: 'module.set', method: 'PUT', path: '/v1/modules/:id', group: 'owner',
    title: '{on?Turn on {id}:Turn off {id}}', done: '{on?Turned on {id}:Turned off {id}}',
    doc: 'Turns a feature on or off and waits for the change to finish. Turning it off keeps its files. If the change failed, request the same setting to retry. Only the signed-in owner can turn on SSH for agents.',
    input: { id: s.str('the feature, as module.list names it'), on: s.bool('whether it runs') },
    run: (i, c, d) => need(d.modules, NONE).set(i.id, i.on, { owner: c.caller.kind === 'owner' }),
  }),
];
