import { action, type Action } from '../registry.ts';
import { s } from '../schema.ts';
import { need, readAll } from '../util.ts';

const missing = 'CDN unavailable';
export const cdnActions: Action[] = [
  action({
    id: 'cdn.list', method: 'GET', path: '/v1/cdn', group: 'owner',
    title: 'List CDN resources', doc: 'Public files, pages, linked paths, stateless functions and expiry dates, with every folder, the colors given to folders and the folder each resource is in.',
    input: {}, run: (_i, _c, d) => need(d.cdn, missing).list(),
  }),
  action({
    id: 'cdn.upload', method: 'PUT', path: '/v1/cdn/files', group: 'owner', body: 'raw',
    title: 'Publish {path}', doc: 'Publish raw file bytes, up to 32 MiB. HTML files become pages. Paths are unique. It appears in the folder its path names.',
    input: { path: s.str('Relative CDN path', { in: 'query' }), expires: s.opt(s.int('Expiry in Unix milliseconds', { in: 'query' })) },
    run: async (i, c, d) => need(d.cdn, missing).put(i.path, await readAll(c.raw(), 32 * 1024 * 1024), i.expires),
  }),
  action({
    id: 'cdn.function', method: 'POST', path: '/v1/cdn/functions', group: 'owner',
    title: 'Publish function {name}', doc: 'Publish a Workers ES module at /api/name and its subpaths. Export default { async fetch(request, env, ctx) { … } } and return a Response. Public fetch only, no persistent storage.',
    input: { name: s.str('Name'), code: s.str('Worker module', { max: 65536 }), folder: s.opt(s.str('Folder it appears in; its address stays /api/name')), expires: s.opt(s.int('Expiry in Unix milliseconds')) },
    run: (i, _c, d) => need(d.cdn, missing).put(i.name, Buffer.from(i.code), i.expires, true, i.folder),
  }),
  action({
    id: 'cdn.move', method: 'POST', path: '/v1/cdn/move', group: 'owner',
    title: 'Move CDN resources to {folder?{folder}:the top level}', doc: 'Put resources in a folder, made if it is new. Links never change.',
    input: { ids: s.strs('Resource IDs'), folder: s.str('Folder path such as press/logos, or empty for the top level') },
    run: (i, _c, d) => need(d.cdn, missing).move(i.ids, i.folder),
  }),
  action({
    id: 'cdn.folder.create', method: 'POST', path: '/v1/cdn/folders', group: 'owner',
    title: 'Create folder {path}', doc: 'Make an empty folder in the CDN library. Folders nest and never affect links.',
    input: { path: s.str('Folder path such as press/logos') }, run: (i, _c, d) => need(d.cdn, missing).addFolder(i.path),
  }),
  action({
    id: 'cdn.folder.move', method: 'PUT', path: '/v1/cdn/folders', group: 'owner',
    title: 'Move folder {path} to {to}', doc: 'Rename a folder or move it into another, with everything in it. Links never change.',
    input: { path: s.str('Folder path now'), to: s.str('Its new path') }, run: (i, _c, d) => need(d.cdn, missing).moveFolder(i.path, i.to),
  }),
  action({
    id: 'cdn.folder.color', method: 'PUT', path: '/v1/cdn/folders/color', group: 'owner',
    title: 'Color folder {path}', doc: 'Give a folder a color in the CDN library. It keeps the color when renamed or moved.',
    input: { path: s.str('Folder path'), color: s.opt(s.str('Hex color such as #4d9de0; leave out for the standard yellow')) },
    run: (i, _c, d) => need(d.cdn, missing).colorFolder(i.path, i.color),
  }),
  action({
    id: 'cdn.folder.delete', method: 'DELETE', path: '/v1/cdn/folders', group: 'owner',
    title: 'Delete folder {path}', doc: 'Take a folder away. What it holds moves up a level and keeps its links.',
    input: { path: s.str('Folder path') }, run: (i, _c, d) => need(d.cdn, missing).removeFolder(i.path),
  }),
  action({
    id: 'cdn.delete', method: 'DELETE', path: '/v1/cdn/:id', group: 'owner', destructive: true,
    title: 'Delete CDN resource', doc: 'Remove the file, page or function and stop serving it.',
    input: { id: s.str('Resource ID') }, run: (i, _c, d) => need(d.cdn, missing).remove(i.id),
  }),
];
