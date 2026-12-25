import { operations } from '../../fleet.ts';
import { TubError } from '../../errors.ts';
import { action, type Action } from '../registry.ts';
import { s } from '../schema.ts';
import { MAX_OBJECT } from '../../shared-objects.ts';
import { need, readAll } from '../util.ts';

const id = s.str('worker instance ID');
const name = s.str('tub on the worker');
const needs = {
  cpu: s.opt(s.num('minimum idle cores', { in: 'query', min: 0 })),
  memoryMiB: s.opt(s.int('minimum available memory in MiB', { in: 'query', min: 0 })),
  diskMiB: s.opt(s.int('minimum free disk in MiB', { in: 'query', min: 0 })),
};
export const fleetActions: Action[] = [
  action({
    id: 'cluster.manage', method: 'POST', path: '/v1/cluster/manage/:name/:id', group: 'owner', destructive: true,
    title: 'Manage replica of {name}', doc: 'Drain to standby, wake, repair or apply resource limits to an explicitly identified stateless replica.',
    input: { name, id, createdAt: s.str('deployment identity'), operation: s.str('action', { enum: ['sleep','wake','heal','quota'] as const }),
      minimum: s.int('healthy replicas required for drain', { min: 1, max: 32 }), limits: s.opt(s.obj('worker resource limits')) },
    run: (i, _c, d) => need(d.fleet, 'fleet unavailable').cluster.manage(i.name, i.id, i.createdAt, i.operation, i.minimum, i.limits),
  }),
  action({
    id: 'cluster.metrics', method: 'GET', path: '/v1/cluster/metrics', group: 'owner',
    title: 'Read cluster metrics', doc: 'Host CPU, RAM, disk, recent history, Docker usage and each tub’s resource consumption. Unavailable hosts report errors separately.',
    input: {}, run: (_i, _c, d) => need(d.fleet, 'fleet unavailable').collect('metrics', '', () => d.store.stats()),
  }),
  action({
    id: 'cluster.register', method: 'POST', path: '/v1/cluster/register/:name', group: 'owner',
    title: 'Register restored replicas for {name}', doc: 'Rebuild an absent pool using explicitly selected healthy workers. Does not redeploy or overwrite apps.',
    input: { name, workers: s.strs('worker IDs'), confirm: s.str('repeat the service name') },
    run: (i, _c, d) => {
      if (i.name !== i.confirm) throw new TubError(400, 'confirm must repeat service name');
      return need(d.fleet, 'fleet unavailable').cluster.register(i.name, i.workers);
    },
  }),
  action({
    id: 'cluster.roll', method: 'PUT', path: '/v1/cluster/roll/:name', group: 'owner', body: 'raw',
    title: 'Roll out {name}', doc: 'Drain and update one healthy replica at a time. Halt on failure. A failed health check attempts a code rollback.',
    input: { name }, run: (i, c, d) => need(d.fleet, 'fleet unavailable').cluster.roll(i.name, c.raw()),
  }),
  action({
    id: 'cluster.logs', method: 'GET', path: '/v1/cluster/logs/:name', group: 'owner', sensitive: true,
    title: 'Read cluster logs for {name}', doc: 'Latest 200 lines per service from each host, including per-host errors.',
    input: { name }, run: (i, _c, d) => need(d.fleet, 'fleet unavailable').collect('logs', i.name, async () => ({ logs: await d.store.logs(i.name, undefined, 200) })),
  }),
  action({
    id: 'cluster.audit', method: 'GET', path: '/v1/cluster/audit', group: 'owner', sensitive: true,
    title: 'Read cluster audit trail', doc: 'The latest 500 receipts per instance. Offline workers are identified.',
    input: {}, run: (_i, _c, d) => need(d.fleet, 'fleet unavailable').collect('audit', '', async () => ({ receipts: d.activity?.since(0, 500) ?? [] })),
  }),
  action({
    id: 'cluster.inventory', method: 'GET', path: '/v1/cluster/backup', group: 'owner', sensitive: true,
    title: 'Inventory cluster for backup', doc: 'Enumerate worker and local tubs, pools and shared objects. Fail on an unreachable worker.',
    input: {}, run: async (_i, _c, d) => {
      const f = need(d.fleet, 'fleet unavailable');
      const view = await f.inventory();
      if (view.workers.some(w => !w.online)) throw new TubError(503, 'backup incomplete: a worker is offline');
      return { hosts: [{ id: 'local', tubs: (await d.store.list()).map(t => t.name) },
        ...view.workers.map(w => ({ id: w.id, tubs: w.tubs.map((t: {name: string}) => t.name) }))],
        pools: f.cluster.list(), collections: await f.objects.inventory() };
    },
  }),
  action({
    id: 'cluster.export', method: 'POST', path: '/v1/cluster/backup/:id/:name', group: 'owner', sensitive: true,
    title: 'Back up {name} from {id}', doc: 'Portable full tub export from a paired worker or local, including private data.',
    input: { id, name }, run: async (i, _c, d) => ({
      reply: 'file', file: await need(d.fleet, 'fleet unavailable').backup(d.store, i.id, i.name),
      filename: i.name + '.tub.zip', type: 'application/zip', remove: true,
    }),
  }),
  action({
    id: 'cluster.recover', method: 'PUT', path: '/v1/cluster/recover/:id/:name', group: 'owner', sensitive: true, body: 'raw',
    title: 'Recover {name} onto {id}', doc: 'Import an authenticated backup into an unused name and wait for health.',
    input: { id, name }, run: (i, c, d) => need(d.fleet, 'fleet unavailable').recover(d.store, i.id, i.name, c.raw()),
  }),
  action({
    id: 'cluster.object.export', method: 'GET', path: '/v1/cluster/objects/:name/:key', group: 'owner', sensitive: true,
    title: 'Back up a shared object', doc: 'Read one object for backup. Credentials are excluded.',
    input: { name, key: s.str('object key') }, run: async (i, _c, d) => ({
      reply: 'bytes', type: 'application/octet-stream', body: await need(d.fleet, 'fleet unavailable').objects.backup(i.name, i.key),
    }),
  }),
  action({
    id: 'cluster.object.restore', method: 'PUT', path: '/v1/cluster/objects/:name/:key', group: 'owner', body: 'raw', sensitive: true,
    title: 'Restore a shared object in {name}', doc: 'Create a missing object without changing collection credentials.',
    input: { name, key: s.str('object key') }, run: async (i, c, d) => {
      await need(d.fleet, 'fleet unavailable').objects.backup(i.name, i.key, await readAll(c.raw(), MAX_OBJECT));
      return { restored: i.key };
    },
  }),
  action({
    id: 'cluster.storage.key', method: 'POST', path: '/v1/cluster/storage/:name', group: 'owner', sensitive: true, destructive: true,
    title: 'Change shared storage access for {name}', doc: 'Issue or rotate the only key for this collection. Revoke disables access and retains objects. Each collection supports 256 objects of 1 MiB each.',
    input: { name, confirm: s.str('repeat collection name'), revoke: s.opt(s.bool('disable access')) },
    run: (i, _c, d) => {
      if (i.confirm !== i.name) throw new TubError(400, 'confirm must repeat collection name');
      return need(d.fleet, 'fleet unavailable').objects.key(i.name, !!i.revoke);
    },
  }),
  action({
    id: 'cluster.plan', method: 'GET', path: '/v1/cluster/plan/:name', group: 'owner',
    title: 'Plan placement for {name}', doc: 'Rank live workers by idle CPU, available RAM and free disk. Occupied names are excluded.',
    input: { name, ...needs }, run: (i, _c, d) => need(d.fleet, 'fleet unavailable').cluster.plan(i.name, i),
  }),
  action({
    id: 'cluster.list', method: 'GET', path: '/v1/cluster/services', group: 'owner',
    title: 'List service replicas', doc: 'Registered pools and deployment identities.',
    input: {}, run: (_i, _c, d) => need(d.fleet, 'fleet unavailable').cluster.list(),
  }),
  action({
    id: 'cluster.place', method: 'PUT', path: '/v1/cluster/services/:name', group: 'owner', body: 'raw',
    title: 'Place {name}', doc: 'Deploy an uploaded stateless Compose or zip bundle on distinct workers. Replica count is required. No existing tub is replaced. Partial deployments are retained.',
    input: { name, replicas: s.int('distinct workers', { in: 'query', min: 1, max: 32 }), ...needs },
    run: (i, c, d) => need(d.fleet, 'fleet unavailable').cluster.place(i.name, i.replicas, i, c.raw()),
  }),
  action({
    id: 'cluster.backends', method: 'GET', path: '/v1/cluster/services/:name', group: 'owner',
    title: 'Check replicas for {name}', doc: 'Health and mesh HTTP upstreams for the local load balancer.',
    input: { name }, run: (i, _c, d) => need(d.fleet, 'fleet unavailable').cluster.backends(i.name),
  }),
  action({
    id: 'cluster.forget', method: 'DELETE', path: '/v1/cluster/services/:name', group: 'owner', destructive: true,
    title: 'Unregister {name}', doc: 'Stop routing to this pool. Keeps all worker tubs and data.',
    input: { name, confirm: s.str('repeat name') }, run: (i, _c, d) => {
      if (i.confirm !== i.name) throw new TubError(400, 'confirm must repeat the service name');
      return need(d.fleet, 'fleet unavailable').cluster.forget(i.name);
    },
  }),
  action({
    id: 'cluster.move', method: 'POST', path: '/v1/cluster/move/:name', group: 'owner', destructive: true, sensitive: true,
    title: 'Move {name} between workers', doc: 'Stop a private tub, stream its export to a new destination and check health. Keep the stopped source for recovery.',
    input: { name, source: id, destination: id, confirm: s.str('repeat the name') }, run: (i, _c, d) => {
      if (i.confirm !== i.name) throw new TubError(400, 'confirm must repeat the tub name');
      return need(d.fleet, 'fleet unavailable').cluster.move(i.name, i.source, i.destination);
    },
  }),
  action({
    id: 'fleet.list', method: 'GET', path: '/v1/fleet', group: 'owner',
    title: 'Show the controller and its workers', doc: 'Live inventory of registered workers. An unreachable worker has online false and a separate error. Local tubs stay at GET /v1/tubs.',
    input: { profiles: s.opt(s.bool('include worker and account directory instance profiles', { in: 'query' })) },
    run: async (i, _c, d) => {
      const fleet = await need(d.fleet, 'fleet unavailable').inventory(i.profiles);
      return i.profiles ? { ...fleet, instances: d.instanceDirectory?.profiles() ?? [] } : fleet;
    },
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
