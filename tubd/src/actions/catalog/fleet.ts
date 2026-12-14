import { operations } from '../../fleet.ts';
import { TubError } from '../../errors.ts';
import { action, type Action } from '../registry.ts';
import { s } from '../schema.ts';
import { need } from '../util.ts';

const id = s.str('worker instance ID');
const name = s.str('tub on the worker');
export const fleetActions: Action[] = [
  action({
    id: 'fleet.list', method: 'GET', path: '/v1/fleet', group: 'owner',
    title: 'Show the controller and its workers', doc: 'Live inventory of registered workers. An unreachable worker has online false and a separate error. Local tubs stay at GET /v1/tubs.',
    input: {}, run: (_i, _c, d) => need(d.fleet, 'fleet unavailable').inventory(),
  }),
  action({
    id: 'fleet.pair', method: 'POST', path: '/v1/fleet/pair', group: 'owner', sensitive: true,
    title: 'Create worker pairing code', done: 'Created a worker pairing code', doc: 'Run on a standalone worker. Code permits one controller to deploy and manage workloads. Expires in ten minutes.',
    input: {}, run: (_i, _c, d) => need(d.fleet, 'fleet unavailable').pairing(),
  }),
  action({
    id: 'fleet.leave', method: 'DELETE', path: '/v1/fleet/controller', group: 'owner', destructive: true,
    title: 'Revoke the controller', done: 'Revoked the controller', doc: 'Run locally on a worker. Cancels pairing or revokes the controller immediately. Keeps running tubs.',
    input: {}, run: (_i, _c, d) => need(d.fleet, 'fleet unavailable').leave(),
  }),
  action({
    id: 'fleet.add', method: 'POST', path: '/v1/fleet/workers', group: 'owner', sensitive: true,
    title: 'Register a worker', done: 'Registered a worker', doc: 'Run on the controller. Use a reachable mesh IP and port or an HTTPS origin and a one-use worker pairing code.',
    input: { url: s.str('worker origin'), code: s.str('pairing code') },
    run: (i, _c, d) => need(d.fleet, 'fleet unavailable').add(i.url, i.code),
  }),
  action({
    id: 'fleet.remove', method: 'DELETE', path: '/v1/fleet/workers/:id', group: 'owner', destructive: true,
    title: 'Detach worker {id}', done: 'Detached worker {id}', doc: 'Revoke and forget this worker. With forget=true only discard the registration locally. Revoke separately on an offline worker.',
    input: { id, confirm: s.str('repeat the worker id'), forget: s.opt(s.bool('only forget locally')) },
    run: (i, _c, d) => {
      if (i.confirm !== i.id) throw new TubError(400, 'confirm must repeat the worker id');
      return need(d.fleet, 'fleet unavailable').remove(i.id, !!i.forget);
    },
  }),
  action({
    id: 'fleet.run', method: 'POST', path: '/v1/fleet/workers/:id/tubs/:name', group: 'owner',
    title: 'Run {operation} on {name} at {id}', done: 'Ran {operation} on {name} at {id}',
    doc: 'Run one supported operation on a named worker. Returns {result}. Logs include the last 200 lines.',
    input: { id, name, operation: s.str('worker operation', { enum: operations }) },
    run: async (i, _c, d) => ({ result: await need(d.fleet, 'fleet unavailable').run(i.id, i.name, i.operation) }),
  }),
  action({
    id: 'fleet.deploy', method: 'PUT', path: '/v1/fleet/workers/:id/tubs/:name', group: 'owner', body: 'raw',
    title: 'Deploy {name} to {id}', done: 'Deployed {name} to {id}',
    doc: 'Send a tub zip or Compose file as the body. The selected worker deploys it locally. No app mesh sidecar is requested.',
    input: { id, name },
    run: async (i, c, d) => ({ result: await need(d.fleet, 'fleet unavailable').deploy(i.id, i.name, c.raw()) }),
  }),
];
