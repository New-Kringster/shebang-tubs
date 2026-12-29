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
# auth: { provider: shebang, suite: my-suite }   # your tubs with the same suite can recognise the same person
account: /settings/account            # the app's account page; required with auth: shebang
shebang: [mqtt, turn, email]          # Shebang services; see the services topic
# relay: [mqtt, turn]               # Use instead of shebang for a fleet relay. See the relay topic.
needs: [SMTP_HOST, {key: API_KEY, about: from the provider's settings, required: true}]  # .env keys the app needs from outside; required: it does not start without it
setup: [...]                          # what to ask the owner before the first start; see Setup below
tasks: [{name: digest, service: app, command: "php artisan digest", schedule: "0 8 * * *"}]  # scheduled commands
tags: [media]                         # filing on the owner's tubs page
group: Media
project: notes                        # a project spread over tubs and instances; see the services topic (The mesh)
widgets: [...]                        # see Widgets below
pages: [...]
```

- `needs` lists the .env keys that `init` can't generate (an outside API key,
  a mail server). Tubs asks for the empty ones. Mark a key `required: true`
  (`{key: API_KEY, required: true}`) to keep the app from starting without
  it. If an update needs a missing required key, the current version keeps
  running until the key is there and the update succeeds. Fill in what you know with `env
  <tub> KEY=value --apply`, or at the first deploy with `deploy <dir>
  --add-env <file>` (keys the tub has no value for yet; it never replaces
  one). Deploys never carry the folder's .env. A shared key (`keys`) of the
  same name fills it in the owner's own tubs; in an app from the catalogue
  or somebody else's repository, the owner is asked first.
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

## Setup

What an app needs from its owner before it can run: a decision, a key, an
account somewhere else. Tubs asks one step at a time in a popup. If a step is
required, the app starts after the last one. Write `setup` when an app
is meant for other people, or when names in `needs` don't explain themselves.

```yaml
setup:
  - { type: choice, key: PLAN, title: How should people pay?, required: true,
      options: [{ value: once, label: Once }, { value: monthly, label: Every month, about: They can stop any time }] }
  - { type: text, key: SHOP_NAME, title: What is your shop called?, placeholder: My shop }
  - { type: secret, key: STRIPE_SECRET_KEY, title: Your Stripe key, url: "https://dashboard.stripe.com/apikeys", required: true }
  - { type: todo, title: Turn on payouts, about: Stripe asks for your bank account, url: "https://dashboard.stripe.com/settings/payouts" }
  - { type: card, card: tub-addresses }
```

- `choice` (2 to 8 options, `many: true` for several, joined by commas),
  `text` and `secret` write their answer to `key` in .env. Use `secret` for
  anything private: Tubs hides what the owner types.
- `todo` is something to do elsewhere. `card` opens a Tubs settings card: `github`,
  `services` (Shebang services) or `tub-addresses`.
- `about` is one line of help and `url` an https page to open. Write for a
  person who has never seen the app: short, plain, no variable names.
- `required: true` has no Skip, and a new app stays off until it is done.
  Everything else can be skipped, so give it a default in the app.
- At most 12 steps. Ask only what you can't generate (`init`) or default.
  Keys in `needs` without a step are asked for together at the end.
- Tubs skips keys that already have a value.

After a deploy, `setup` in the answer lists what is left and `link` opens it.
Set what you know with `env <tub> KEY=value --apply` and give the owner the
link for the rest. `do tub.setup name=<tub>` lists what is still open.

## Private networks

Leave `network` out of `tub.yaml` for the existing IPv4 default. Set
`network: dual` to try IPv6 alongside IPv4. Once services listen on IPv6
and their dependencies support it, use `network: ipv6` to save IPv4 space.
`network: auto` follows the existing Compose settings. `network: ipv4`
selects the legacy default. Redeploy to apply changes. Docker may briefly
restart containers when it replaces a bridge.

```yaml
# tub.yaml
name: notes
network: ipv6
public: { service: web, port: 80 }
```

On an IPv6-only bridge, listen on `::` and call siblings by Compose service
name. Use `[::1]` for an IPv6 loopback health check. A published port or a
mesh address still receives IPv4 connections. For a service that needs both,
listen on `::` with IPv4 enabled (in Node, `ipv6Only: false`), or bind both
families explicitly. Use `browse <tub>` and test a real request to its backend.
`deploy --wait` checks the containers and their configured health checks.

Docker assigns a private IPv6 subnet to each managed bridge. An IPv6-only
backend uses no IPv4 subnet. Published services keep IPv4 through the edge
or a separate small bridge. The mesh client also needs an outbound route
to refresh names and rules, including for a private project part. It can
use a small IPv4 bridge without publishing a host port. See `get <tub>` for
the requested network mode and allocated IPv4 subnets.

To give a worker IPv4 egress as well, set
`x-tubs` on that service in `compose.yaml`.

```yaml
services:
  worker:
    image: my-worker
    x-tubs:
      network: dual
```

On a shared IPv6-only bridge, the worker receives an additional private
IPv4 bridge. With Tubs subnet allocation enabled it uses a /29. Services
still need IPv6 to talk to their neighbors on the IPv6-only bridge.
External networks, custom IPAM, non-bridge drivers and mesh addresses
remain under their existing configuration. An internal-only network cannot
gain an outbound compatibility bridge automatically.

Tested with Docker Engine 28.2.2 and Compose 2.37.1. No IPv6 internet subscription is needed for local communication.
Internet access needs working host routing for the selected family.
Tubs does not translate IPv6 requests to IPv4-only destinations.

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

Put every other value in the tub's `.env`. Of the variables set on tubd
itself, only the likes of its proxy, time zone and language reach
compose.yaml and `init`. A password in the proxy's address reaches them too.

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
