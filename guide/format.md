# The tub format

A tub is one folder: `compose.yaml`, which runs with plain `docker compose
up`, and `tub.yaml`, with what only shebang reads. A complete example is
`examples/notes` in https://github.com/New-Kringster/shebang-tubs, and
`docs/design.md` there has the reasons.

## tub.yaml

```yaml
name: notes                           # lowercase, 3-32 characters
public: { service: app, port: 3000 }  # the web app and its container port; a list for several, main first
init: [node, init.mjs]                # writes .env with fresh secrets when it is missing
export: { quiesce: [app], exclude: [data/db] }   # see the data topic
icon: notebook-pen                    # a Lucide name (api GET /v1/icons), or a file such as icon.svg
color: '#3b82f6'
auth: shebang                         # sign-in for the app's users; see the accounts topic
account: /settings/account            # the app's account page; required with auth: shebang
shebang: [mqtt, turn, email]          # Shebang services; see the services topic
needs: [SMTP_HOST, {key: API_KEY, about: from the provider's settings, required: true}]  # .env keys the owner must fill; shared keys of these names fill them (keys); required: no deploy without it
tasks: [{name: digest, service: app, command: "php artisan digest", schedule: "0 8 * * *"}]  # scheduled commands
tags: [media]                         # filing on the owner's tubs page
group: Media
project: notes                        # a project spread over tubs and instances; see the services topic (The mesh)
widgets: [...]                        # see Widgets below
pages: [...]
```

- `needs` lists the .env keys the app can't run without and init can't
  make (an outside API key, a mail server). A deploy with one empty warns,
  and the dashboard's environment editor asks for it. Set them with `env
  <tub> KEY=value --apply`. `{key: API_KEY, required: true}` makes it a
  must: a deploy with it empty is refused, naming the key, before anything
  is built or changed. Deploys never carry the folder's .env, so give a new
  tub its value with `deploy <dir> --add-env <file>` (keys the tub has no
  value for yet; it never replaces one) or as a shared key (`keys`).
- `tasks` run a command in a running service on a schedule: five-field
  cron (`*/15 * * * *`, `0 3 * * mon`) or `@hourly`, `@daily`, `@weekly`,
  `@monthly`, in the instance's time zone. `command` is a shell line, or a
  list for an image without a shell; `timeout` is seconds (default 600).
  Use them instead of cron inside a container.
- `icon` files are .svg, .png, .jpg or .webp, at most 512 KB. Give every
  tub an icon.
- `tags` and `group` file a new tub; the owner can change both. The tag
  `core` puts it in tubs core (infrastructure the owner rarely opens: a
  reverse proxy, a DNS server, a backup job), and `hidden` puts it under
  Hidden.

## deployment.yaml

Never hardcode an address, a port or a domain. Before every start tubd
writes `deployment.yaml` into the tub folder and mounts it read-only into
the tub's services at `/run/tub/deployment.yaml`:

```yaml
tub: notes
instance: { name: home, id: a1b2c3, version: {{version}}, dashboard: https://home.example.com }
public_url: https://notes.example.com     # the main address; the LAN one until it has one
lan_url: http://192.168.1.5:20001
public_urls: [https://notes.example.com]
services:
  app: { port: 3000, host_port: 20001, lan_url: ..., url: https://notes.example.com, public_urls: [...] }
auth: { provider: sherlock, callbacks: [https://notes.example.com/auth/callback], account: https://notes.example.com/settings/account }
timezone: Europe/London
changed_at: 2026-11-25T10:00:00.000Z
previous: { public_url: http://192.168.1.5:20001, until: 2026-11-25T10:00:00.000Z }   # after a move
```

The same values reach compose.yaml as variables: `TUB_PUBLIC_URL`,
`TUB_PUBLIC_URLS` (comma separated), `TUB_PUBLIC_URL_<SERVICE>` for other
public services, `TUB_PUBLIC_HOST` and `TUB_PUBLIC_HOST_<SERVICE>` (the same
without `https://`), `TUB_LAN_URL`, `TUB_NAME`, `TUB_INSTANCE`, `TUB_TIMEZONE`,
`TUB_DEPLOYMENT_FILE`, and `TUB_PREVIOUS_PUBLIC_URL` after a move. Pass what
the app needs, with a default for running without shebang:

```yaml
environment:
  PUBLIC_URL: ${TUB_PUBLIC_URL:-http://localhost:3000}
```

When the tub moves, the services that read the file are recreated. An app
that stores full URLs (share links, webhooks, emails) compares `public_url`
with the one it saved, and rewrites them from `previous.public_url` on start.

## Widgets

A tub can show its own numbers on the owner's dashboard. `widgets:` lists
them:

```yaml
widgets:
  - { id: queue, title: Jobs waiting, kind: number, from: worker:9000/stats/queue, every: 30s }
  - { id: recent, title: Recent, kind: list, from: app/widgets/recent, size: 6x3, show: [glance, overview] }
pages:
  - { id: jobs, title: Jobs, widgets: [queue, recent] }
```

- `kind`: number, meter, list, chart, status, text or links.
- `from: <service>[:<port>]/<path>` is a JSON endpoint inside the tub (the
  port may be left out for a public service), or `data:` gives fixed data.
- Optional: `every` (at least 5s), `size` (columns of 12 by rows, 1-8),
  and `show` (`glance`, `overview` or both; glance by default).
- `pages` adds sections to the tub's own page, each a grid of its widgets.

tubd fetches the data itself, from inside the tub's network, so the endpoint
needs no sign-in and should stay off the public address. The shapes
(anything else is dropped):

| kind | JSON |
|---|---|
| number | `{value, unit?, label?, change?, tone?}` |
| meter | `{value, max, unit?, label?, tone?}` |
| list | `{items: [{title, detail?, value?, tone?, url?}]}` |
| chart | `{points: [n], unit?, label?}` |
| status | `{state, detail?, tone}` |
| text | `{text}` |
| links | `{links: [{title, url}]}` |

`tone` is ok, warn, bad or off; only warn and bad show colour.
