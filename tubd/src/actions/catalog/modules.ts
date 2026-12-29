// The features that start and stop on their own (src/modules/).
import { action, type Action } from '../registry.ts';
import { s } from '../schema.ts';
import { need } from '../util.ts';

const NONE = 'this tubd has no features to turn on or off';

export const moduleSwitches: Action[] = [
  action({
    id: 'module.list', method: 'GET', path: '/v1/modules', group: 'read',
    title: 'List features', doc: 'Features that can be turned on and off while the rest runs: [{id, title, on, state, reason?, losing?}]. on is what was chosen; state is off, starting, on, stopping or failed, with the reason; losing is what stops working when it is turned off.',
    input: {}, run: (_i, _c, d) => need(d.modules, NONE).list(),
  }),
  action({
    id: 'module.set', method: 'PUT', path: '/v1/modules/:id', group: 'owner',
    title: '{on?Turn on {id}:Turn off {id}}', done: '{on?Turned on {id}:Turned off {id}}',
    doc: 'Turns a feature on or off, and answers once it is. Its files are kept while it is off. Asking for the state a failed one should be in tries again.',
    input: { id: s.str('the feature, as module.list names it'), on: s.bool('whether it runs') },
    run: (i, _c, d) => need(d.modules, NONE).set(i.id, i.on),
  }),
];
