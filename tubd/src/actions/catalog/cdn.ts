import { action, type Action } from '../registry.ts';
import { s } from '../schema.ts';
import { need, readAll } from '../util.ts';

const missing = 'CDN unavailable';
export const cdnActions: Action[] = [
  action({
    id: 'cdn.list', method: 'GET', path: '/v1/cdn', group: 'owner',
    title: 'List CDN resources', doc: 'Public files, pages, linked paths, stateless functions and expiry dates.',
    input: {}, run: (_i, _c, d) => need(d.cdn, missing).list(),
  }),
  action({
    id: 'cdn.upload', method: 'PUT', path: '/v1/cdn/files', group: 'owner', body: 'raw',
    title: 'Publish {path}', doc: 'Publish raw file bytes, up to 32 MiB. HTML files become pages. Paths are unique.',
    input: { path: s.str('Relative CDN path', { in: 'query' }), expires: s.opt(s.int('Expiry in Unix milliseconds', { in: 'query' })) },
    run: async (i, c, d) => need(d.cdn, missing).put(i.path, await readAll(c.raw(), 32 * 1024 * 1024), i.expires),
  }),
  action({
    id: 'cdn.function', method: 'POST', path: '/v1/cdn/functions', group: 'owner',
    title: 'Publish function {name}', doc: 'Publish a Workers ES module at /api/name and its subpaths. Export default { async fetch(request, env, ctx) { … } } and return a Response. Public fetch only, no persistent storage.',
    input: { name: s.str('Name'), code: s.str('Worker module', { max: 65536 }), expires: s.opt(s.int('Expiry in Unix milliseconds')) },
    run: (i, _c, d) => need(d.cdn, missing).put(i.name, Buffer.from(i.code), i.expires, true),
  }),
  action({
    id: 'cdn.delete', method: 'DELETE', path: '/v1/cdn/:id', group: 'owner', destructive: true,
    title: 'Delete CDN resource', doc: 'Remove the file, page or function and stop serving it.',
    input: { id: s.str('Resource ID') }, run: (i, _c, d) => need(d.cdn, missing).remove(i.id),
  }),
];
