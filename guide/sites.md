# Pages, files and functions

Open **CDN & Functions** to upload public files up to 32 MiB each. Upload
`index.html` for the root page. Pages share the CDN address with the other
uploads. Only publish content you trust. The page view lists direct links
to local files and functions. Links assembled at runtime may be missing.

Folders keep the library tidy and can hold other folders. An upload appears
in the folder its path names. Move, rename or delete folders freely: links
never change, so a moved file keeps the address it was published at. Deleting
a folder moves what it holds up a level. **Color** in a folder's menu paints it.

Choose **New function** and paste or load a single Workers JavaScript module
(up to 64 KiB). Name it `hello` and publish this example.

```js
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const name = url.searchParams.get("name") || "world";
    return Response.json({ message: "Hello, " + name });
  }
};
```

Call `fetch('/api/hello?name=Alex')` from your page. The same handler receives
subpaths like `/api/hello/details`. It receives a Web Request, empty bindings
and an execution context. Return a Response with your own status, headers
and body. Handle OPTIONS yourself for cross-origin requests.

Tubs runs the module in a fresh Cloudflare workerd isolate per request.
Outbound fetch can reach public addresses only. The shared runtime has no
persistent storage or secret bindings. Cookies are stripped in both directions.
The request body limit is 1 MiB, the buffered response limit is 4 MiB and
the request timeout is five seconds. Use a tub for durable state.

Set an optional expiry when publishing. Expired URLs stop serving the item.
The owner API lists resources at `GET /v1/cdn`. Send raw bytes to
`PUT /v1/cdn/files?path=index.html` or send JSON with `name` and `code` to
`POST /v1/cdn/functions`. Optional `expires` is Unix time in milliseconds,
in the query for uploads or in the JSON for functions. `POST /v1/cdn/move`
takes `ids` and a `folder`; `/v1/cdn/folders` creates (POST), renames or
moves (PUT) and deletes (DELETE) folders, and `PUT /v1/cdn/folders/color`
takes a `path` and a hex `color`, or no color for the standard yellow.

## Deploying a Workers project as a tub

For a Workers project with persistent KV, such as a form that saves
submissions, use the site deployment workflow below.

A site is a Workers project, the format Cloudflare Workers uses: a
`wrangler.json` (or `wrangler.jsonc`) in the folder. tubs runs it with
workerd, Cloudflare Workers' open-source runtime, so what you know from
Workers applies. You don't need wrangler or a Cloudflare account.

`shebang-tubs new page <folder>` writes a one-page site to start from, and
`shebang-tubs new form <folder>` one with a form whose function keeps the
entries in KV.

## Files only

```
index.html
logo.png
embed/map.html          # a page for an iframe
wrangler.json
```

```json
{ "name": "notes", "compatibility_date": "2026-11-01", "assets": { "directory": "." } }
```

Better, put the files in a subfolder (`"directory": "public"`). With `"."`,
tubs adds an `.assetsignore` so `.env`, `data/` and its own files are never
served. Your function code is served too then (secrets never are: they are
in `.env`); list anything else private in `.assetsignore`. Every file is
served with its type, an ETag and cache headers, and ranges for video. As on
Cloudflare, a page answers at its name without `.html` (`/embed/card.html`
redirects to `/embed/card`), so link to that. Each tub keeps its own files;
don't link to another tub's.

For a path with no file, set `assets.not_found_handling`: `"404-page"`
serves the nearest `404.html`, `"single-page-application"` serves
`index.html` (an app that routes in the browser). Files whose names start
with a dot aren't served, except under `.well-known/`.

A files-only site shares one small workerd with the instance's other
files-only sites (about 10 MB for twenty), so it costs almost nothing. A
deploy copies its files there, less anything ignored, and the new version
answers at once.

## With functions

```json
{
  "name": "notes",
  "main": "worker.js",
  "compatibility_date": "2026-11-01",
  "assets": { "directory": "public", "binding": "ASSETS", "run_worker_first": ["/api/*"] },
  "kv_namespaces": [{ "binding": "KV", "id": "notes" }]
}
```

```js
// worker.js: requests under /api/ come here; everything else is a file.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/visits') {
      const n = Number((await env.KV.get('visits')) ?? 0) + 1;
      await env.KV.put('visits', String(n));
      return Response.json({ visits: n });
    }
    return env.ASSETS.fetch(request);
  },
};
```

- **Secrets** are in `env`: the tub's `.env` (made by `init` in tub.yaml, or
  `needs` keys the owner fills; see the `data` topic). Never in the code.
- **KV** is the Workers KV API (`get`, `put` with `expirationTtl`, `delete`,
  `list`), kept in the tub's `data/workerd/`, so snapshots and export carry
  it. It suits small data: settings, counters, form entries, a cached API
  answer. A real database means a compose app.
- **Outbound `fetch`** reaches the internet. Private addresses (the owner's
  network, other tubs, tubd) are refused.
- **No npm packages** for now: tubs doesn't run `npm install`. Use web
  APIs, or put a dependency's ES module file in the folder and import it by
  path. Several `.js` files importing each other are fine; they are bundled.
- **No file system, no long jobs**: a function answers a request. Something
  that must run all the time, or on a schedule, is a compose app.

A site with functions runs in a small workerd of its own (12-14 MB), so a
slow function holds up only its own site.

## Try it on your machine

```
shebang-tubs dev <folder> --port 0
```

Wait for `Serving at` and use the URL it prints. `--port 0` lets the system
choose an available port. Omitting the flag uses 8787. If startup fails,
don't send test data to that port. Another app may already be using it.

`dev` runs the site with the runtime tubs runs it with (npm fetches workerd
the first time; no instance or login needed): files only as the shared
process serves them, functions with your `.env` and KV in `data/workerd/`.
It reloads on every change and refuses what a deploy would refuse. Use it to
check pages and functions before you deploy, then stop it with Ctrl-C.

## Deploying

`shebang-tubs deploy <folder> --wait` uses the name in `tub.yaml` or, for a
site without it, the `name` in `wrangler.json` or `wrangler.jsonc`. Use
`--name <tub>` to choose a different target. Check the name before deploying
because an existing tub with that name gets the new code. Tubs writes
`compose.yaml` and the public service into `tub.yaml` (it keeps the rest of
a `tub.yaml` you bring: icon, init, needs). Then everything else works the
same: `domain` puts it online, and history, revert, logs, snapshots and
export work as for any tub.

`shebang-tubs logs <tub>` shows workerd's errors for a site with functions:
an exception in a function, or a `wrangler.json` it can't read. A files-only
site has no log of its own.
