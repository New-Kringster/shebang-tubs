# shebang tubs

Host apps built by agents, and move them anywhere. Each app is a **tub**: one
folder with a plain `compose.yaml`, its own database, files, secrets and any
other service it needs. A tub exports to one zip that runs on another shebang
tubs instance, or on any machine with Docker Compose, with its data intact.

Nothing is built in that you can't swap: a tub picks its own database, auth
and storage. For sign-in, sherlock (shebang accounts) and Clerk need no
setup, and an agent can build sign-in into the app itself (custom); agents
add sign-in to any tub without asking you for keys.

> Early. The tub format, tubd, its dashboard, public addresses through
> Cloudflare Tunnel and sign-in providers, connected by signing in, work and
> are tested against Docker and stand-ins for Cloudflare, sherlock and Clerk;
> not yet against the real services. MCP tools are next. See
> [docs/design.md](docs/design.md).

## Desktop and headless setup

The [Desktop development build](desktop/README.md) can run private apps here
and manage your other machines. **Full Tubs → Set up Docker** installs a
background Docker Engine. You can also keep using an existing local engine.
**Remote control** skips Docker setup. Both modes include Fleet for managing
other Desktops and headless installations. For a new Linux server, use the
[one-command installer](setup/README.md) and finish in Desktop or a browser.
Both paths keep local setup available without a Shebang account.

## Install

Needs Docker with Compose 2.24.4 or later.

```
git clone <this repo> shebang-tubs && cd shebang-tubs
TUBD_DIR=$HOME/tubs docker compose up -d
```

Open <http://localhost:7070> and create the owner account: Sign in with
shebang, or a user name and password (Settings adds the other later). A
few steps follow: name the instance (it suggests one such as `sunny-tubs`;
spaces become dashes), turn on Shebang services, say whether you have a
domain name (your own through Cloudflare, or free addresses on tubs.dev, or
LAN only), choose sign-in providers, connect GitHub, and copy the
instructions for your agents. All but the name can be skipped, and all are
in Settings later. The dashboard deploys, exports, starts, stops and
deletes tubs, shows their logs, and lists the agents you let in.

To update, run `git pull`, then repeat the same command with `--build`. Don't install
the files under Releases. tubd downloads those parts itself.

tubd listens on `127.0.0.1:7070`; tubs get host ports from 20000-20999. To use
the dashboard from other machines on your network, start it with
`TUBD_BIND=0.0.0.0 TUBD_HOST_ADDRESS=<this machine's LAN address>`.

A second instance on the same machine (to try things out, say) needs its own
compose project, folder, port, port range and tub prefix, so its tubs can't
take over the first one's:

```
docker compose -p testtub --env-file ~/testtub/.env up -d --build
```

with `TUBD_DIR=$HOME/testtub`, `TUBD_PORT=7071`,
`TUBD_PORT_RANGE=21000-21999` and `TUBD_PROJECT_PREFIX=testtub-` in that
`.env`.

## Host a fleet relay

In **Settings → App services**, copy the setup prompt for your agent. A Linux server
with a public IPv4 address and a DNS name can run the same Tubs image as
your nodes and provide a WireGuard mesh, MQTT, TURN and TCP or UDP port
forwarding. Use `relay: [mqtt, turn]` in tub.yaml for apps that need these
services. No Shebang account or beta access is required. See the
[agent setup guide](guide/relay.md) for prerequisites and verification.

## Shebang services beta

An active account can use Shebang MESH. tubs.dev addresses, Mobile
connect, MQTT, TURN, the webhook inbox and status pages require beta access. Enter an access code in Settings > Shebang
services after connecting your account.

## Public addresses

Tubs are private until you publish them. To give them web addresses, you
need a domain on Cloudflare (the free plan is fine). No port forward,
reverse proxy or fixed IP:

1. In the dashboard, go to Settings > Web addresses, choose **Add domain**,
   then **Domain on Cloudflare**, and choose **Connect Cloudflare**.
   Onboarding offers the same under Cloudflare Tunnel.
2. In the Cloudflare tab that opens, pick your domain and click
   **Authorize**. Cloudflare makes the key tubd needs; tubd collects it,
   creates a tunnel and runs `cloudflared` next to your tubs. The dashboard
   shows public addresses on a few seconds later.
3. On a tub's page, open Settings › Addresses and choose Put online next to
   the service.
   It is live at `https://<name>.<your domain>` within a minute. A tub can
   list several public services in its tub.yaml (`public: [{service: web,
   port: 8080}, {service: api, port: 3000}]`). Each one shows its LAN address
   and its own public addresses in that list, and any service can have more
   than one address.

Or, under **Use an API token instead**, enter the domain and an API token
(My Profile > API Tokens > Create Token > Custom) with **Account >
Cloudflare Tunnel > Edit**, and **Zone > Zone > Read** and **Zone > DNS >
Edit** for your domain only.

Once a domain is connected, the dashboard has an address of its own:
`https://<instance name>.<your domain>`, the name you give the instance in
the first step (`tub` until then, or `TUBD_DASHBOARD_LABEL`). It is reserved
so no tub can take it: GitHub reports pushes there and agents reach the
instance there. Web addresses shows it under **Your dashboard**, and
says so when the name already has a record tubd did not make, with a prompt
to choose another name. Switch **Publicly accessible** off to make the
dashboard private: the address stays
reserved and keeps answering GitHub and agents with keys, but the dashboard
itself opens only on your own network. `TUBD_DASHBOARD_LABEL=off` never
publishes it. Creating the owner account works only from your own network.

tubd only creates and deletes DNS records it made itself, and refuses a name
that already has a record. Agents can publish tubs with the API key
(`PUT /v1/tubs/<name>/domain`, and `POST /v1/tubs/<name>/addresses {label, service}` for more); only the owner can change the tunnel or its
credential.

An address can be **paused**: its pause button on the tub's page (or
`POST /v1/tubs/<name>/addresses/<label>/pause`) takes it offline but keeps
it and its DNS record, and resume puts it back within seconds. **Pause** on
the tub itself (`POST /v1/tubs/<name>/pause`, `.../resume`) does that for
every address it has at once; the tub keeps running on your network.

More domains: choose **Add domain** again and connect it the same way. Each
domain gets a tunnel and `cloudflared` of its own (it can be on another
Cloudflare account). The first is the primary one:
an address made without naming a domain goes there, and so does the
dashboard. When a tub gets an address, pick the domain from the list, or an
agent sends `"domain": "<domain>"` with `PUT /v1/tubs/<name>/domain` or
`POST /v1/tubs/<name>/addresses`. Disconnecting a domain takes only its
addresses down. A domain can also come in through Nginx Proxy Manager, Caddy or
Traefik: choose **Your own reverse proxy** under **Add domain**.

### No domain? tubs.dev

tubs.dev addresses need Shebang services beta access. Connect your Shebang
account, enter an access code, then choose **Settings → Web addresses**.
Each tub gets `<label>-<instance>.tubs.dev`, and the dashboard can use
`<instance>.tubs.dev`. You can also connect other
instances. [Report abuse](https://report.tubs.dev/) without signing in.

Shebang services keeps the names on tubs.dev for you and hands tubd an frpc
configuration; tubd runs frpc (`fatedier/frpc`) beside your tubs, and it
keeps one TLS connection out to Shebang's relay server (frps on
shebang-sg1). Visitors reach your machine through Cloudflare and that relay
server, so the relay passes your tubs' traffic on (it is not stored), and
free accounts are capped at 10 Mbit/s per address. Without Shebang services
the instance stays LAN only.

With a domain of your own and Shebang services on, tubs.dev comes as an
extra (onboarding sets it up unless you switch it off; Settings > Web
addresses has **Use <name>.tubs.dev too**). Your domain stays the main one:
the dashboard and new addresses go there, and a tub can still take an
address on tubs.dev by naming that domain. While tubs.dev is connected the
instance can't be renamed (its addresses carry the name): disconnect it,
rename, connect again. API: `GET /v1/tunnel/relay` checks the name,
`PUT /v1/tunnel/relay` connects it, `DELETE /v1/tunnel?domain=tubs.dev`
disconnects it.

### Mobile connect

Settings > Web addresses > **Mobile connect** gives the dashboard a second,
fixed address on tubs.dev, `m-<instance id>.tubs.dev`, through a tunnel of
its own. The shebang tubs phone app reaches each instance there, and it
still works when your own address is down or blocked. It needs Shebang
services and your shebang account connected; nothing to name, and renaming
the instance doesn't change it. Same sign-in and the same public or private
setting as the dashboard's main address.

## Routed by something else

A tub with no web address through tubd is **private**: it answers on your
network only. If you reach it from outside another way (a reverse proxy
such as Nginx Proxy Manager, a port forward, a tunnel of your own), record
that so the dashboard shows the service as routed externally instead of
private. Use the service's menu in the tub's Settings › Addresses, or, right after an agent
sets the route up:

```
curl -X POST -H "authorization: Bearer $TUBD_KEY" -H 'content-type: application/json' \
  -d '{"url": "https://notes.example.com", "via": "Nginx Proxy Manager"}' \
  http://<host>:7070/v1/tubs/notes/external
```

Add `"service"` for a service other than the main one. tubd only shows the
route; it does not create, check or remove it.
`DELETE /v1/tubs/<name>/external?url=<url>` forgets it.

## Files

A tub's Settings have a **Files** page: the tub's folder as a tree, and the
file you pick beside it. Config files (YAML, JSON, TOML, `.env`, `.conf`,
`Dockerfile` and the like, up to 512 KB) can be edited and saved there.
YAML and JSON are checked before they are saved. Other files are read-only,
and so is `tub.yaml`, which tubd reads only on a deploy.

A saved file takes effect when the tub is stopped and started. A deploy
replaces everything except `data/`, `restore/` and `.env`, so make lasting
changes in the tub's code too.

For agents: `GET /v1/tubs/<name>/files?path=` lists a folder,
`GET /v1/tubs/<name>/file?path=` reads a file, and
`PUT /v1/tubs/<name>/file?path=` with `{"text": ..., "mtime": ...}` saves
one (`mtime` from the read, so a file changed in between is not overwritten).

## History and snapshots

Every deploy, saved file and icon change is a **version** of the tub's code,
kept in a git repository of its own under `.tubd/history`. Data and secrets
are never part of the history.

A tub's **Deploys** starts with how long ago the version running now was
deployed, then draws every deploy as a tree, newest first, coloured by
branch. **Revert** on an earlier deploy puts its code back (the data stays
as it is), and the revert is a new version you can undo the same way. The
camera switch adds snapshots to the tree, to go back to the data of that
moment too. Version history, under the tree, has the versions no deploy in
it has: saved files, icon changes and older deploys.

**Snapshots** keep the data: `data/`, `restore/` and `.env`, quiesced the
way an export is. One is taken before every deploy, revert and restore, once
a day, and whenever you choose Take a snapshot. A tub keeps at most 10 and
at most 2 GB of them by default; the oldest go first as new ones come in,
and the newest always stays. Change the limits and schedule for every tub in
Settings > Snapshots, or for one tub on its page. **Restore data** puts a
snapshot back; **Restore data and code** also puts back the code the tub ran
then. If that fails, the tub goes back to the code and data it had.

For agents: `GET /v1/tubs/<name>/history`, `POST /v1/tubs/<name>/revert
{version}`, `GET` and `POST /v1/tubs/<name>/snapshots`,
`POST /v1/tubs/<name>/snapshots/<id>/restore {code?}`,
`PUT /v1/tubs/<name>/snapshots/limits {maxCount?, maxBytes?, everyHours?}`.

## Deploy from GitHub

Connect GitHub in Settings > GitHub: click **Connect GitHub**. The code shows
(already copied) for three seconds, then GitHub opens by itself: paste the code
there and approve (or paste a token with the `repo` scope). Then
a tub can follow a repository: on its page under Deploys choose **Connect a
repository**, pick the repository (or a new private one), the branch and the
folder that holds the tub. That folder must hold the whole tub: its
`tub.yaml`, `compose.yaml` and everything they use. **From GitHub** on the
Tubs page deploys a new tub the same way.

tubd checks the branch every minute and deploys each new commit. Once the
dashboard has a public address it adds a webhook, and pushes deploy within
seconds. A commit that fails to deploy leaves the tub running the last good
one. An upload to a tub that follows GitHub is pushed to the repository too,
unless GitHub has commits tubd has not deployed yet.

**Preview** on a branch runs it as a tub of its own, with empty data, next to
the live one. **Publish** on its newest build puts exactly that code live,
until the next push to the branch the tub follows. A build is published only
while it is newer than the live version, and never from a fork.

Agents: `POST /v1/github/repos {name}` makes a private repository, and
`PUT /v1/tubs/<name>/source {repo, branch?, dir?}` makes a tub follow it (an
empty repository gets the tub's code pushed first).

## Icons

Every tub has an icon and a colour in the dashboard. They live in `tub.yaml`,
so they travel with the tub:

```yaml
icon: rocket        # a name from the public library, or a file: icon.svg
color: "#ff5a36"
```

The library is [Lucide](https://lucide.dev/icons) (ISC licence), bundled
with tubd; `GET /v1/icons` lists the names. An agent can also draw its own
icon or use an image: put an `.svg`, `.png`, `.jpg` or `.webp` file (at most
512 KB) in the tub and name it. To change one without a deploy, click the
tub's icon on its page, or `PUT /v1/tubs/<name>/icon` with `{icon, color}`
or an image as the body. A deploy whose tub.yaml names no icon keeps the one
the tub had.

A tub with no icon of its own shows the logo of the app it runs, when that app
is in the template catalogue. Any other tub shows its first letter on a colour
made from its name.

## Sign-in for your apps

Choose in onboarding or Settings > App sign-in:

- **shebang account** (`auth: shebang`, also `sherlock`): people sign in
  with their shebang account. Nothing to set up; the default, and the
  quickest for prototypes. Works once a tub is public (or from the host
  itself, on `localhost`). The app must also have an account page with at
  least sign-out and account deletion (shebang's account frame does both),
  named in tub.yaml as `account: /settings/account`: tubd refuses the
  deploy without it, and puts the page's address in deployment.yaml.
- **Clerk**: nothing to set up either. Each tub gets a Clerk application of
  its own; choose **Claim in Clerk** on the tub's page to take it into your
  Clerk account. Or give one Clerk application's keys and every tub shares
  it and its users.
- **Custom**: the agent builds sign-in into the app itself, with users and
  sessions in the tub's own database, so nothing leaves your machine and
  the accounts travel with the tub. tubd gives the tub `TUB_AUTH_SECRET`, a
  random secret of its own, to sign sessions with.

An agent writes `auth: default` (or a provider) in the tub's `tub.yaml`;
tubd writes that tub's credentials into its `.env` on deploy and keeps the
callback URLs right as the tub's address changes.
`GET /v1/auth-providers` tells agents what is connected and how to wire it.

## MQTT and TURN for your apps

These, sign-in with the shebang account and tubs.dev addresses are Shebang
services: tubd offers them once you turn them on and agree (in the first-run
steps, or Settings > Shebang services). Signing in to the dashboard with your shebang account is separate
and works either way.

Shebang hosts an MQTT broker and a TURN server (for WebRTC) that tubs can
use. In Settings, choose **Connect shebang services** and sign in with your
shebang account. Then a tub that has `shebang: [mqtt, turn]` (or just one)
in its `tub.yaml` gets an app of its own on your account, with its MQTT
login, topic prefix and app key in its `.env`. The app makes more MQTT
logins (for browsers and devices) and TURN credentials with its key.
`GET /v1/services` tells agents how. Free accounts get 3 relayed TURN
sessions per app at once, at 500 kbit/s each; MQTT has no traffic limit.

### Coming to Shebang services

The onboarding list shows these, the live ones beside MQTT, TURN and tubs.dev
and the rest under "Coming soon", so they stay on the list until they ship.

- **Webhook inbox** (live in Shebang services; tubd side next): always-on
  public URLs per app that keep every request, so Stripe, GitHub and bot
  webhooks survive a sleeping or offline machine; the app pulls them, or they
  are forwarded with retries once it is back. `shebang: [inbox]` in tub.yaml.
- **Uptime monitoring and status pages** (live in Shebang services; tubd side
  next): a heartbeat from tubd and checks from outside, and an optional
  public status page per instance, in the style of a hosted status page, that
  stays up while the machine is off.
- **Email** (milestone): sending and receiving for apps. Mail to
  `*@<app>.tubs.dev` arrives as JSON in the inbox, and a send endpoint takes
  mail out.
- **Port relay** (milestone): a public host:port per tub for game servers
  such as Minecraft, SSH and anything else that isn't HTTP, for people behind
  NAT or CGNAT, through a small relay VPS.
- **Analytics**: for the owner, each tub's visitor traffic and
  the pages people open most, in the dashboard, from the tag a page carries
  or, for tubs whose pages don't, from every request tubd's Caddy passes to
  them (requests, data, failures, response times, bots and AI agents); for Braven, fleet-wide
  figures that identify no one, such as how many tubs are online and the
  average uptime. Visits are counted on the owner's machine, and each tub's
  own Settings turn that on or off. What Braven gets is in `docs/telemetry.md`.
- **tubs mesh**: a private network across the owner's machines. Switch it
  on in Fleet > Network and every tub with a web app gets a
  machine of its own on the network, new tubs too (a tub's Mesh panel keeps
  one off): it
  reaches the owner's other mesh tubs by name (`<tub>-<instance>.tubs.internal`,
  or the short name), wherever they run, and they reach it. Joining needs no
  sign-in: tubd asks shebang services for a one-time key with the owner's
  account. Direct connections between machines are unlimited; traffic that
  has to go through Shebang's relay is limited to 10 Mbit/s per machine (up to
  100 machines per account). Fleet > Network lists the machines and can
  remove one.
  The mesh doesn't have to go through Shebang: in Fleet > Network the owner
  can make **this instance the head** (give the address and UDP port
  machines reach it at; forward that port on a home router for machines
  outside your network), then hand out join codes for laptops, servers or
  other tubs instances, and set networks and the rules between them. Or
  **join another head**, such as a friend's instance, with its address and
  a join code from it.
  API: `PUT /v1/instance {mesh}` (the switch, owner only),
  `PUT /v1/tubs/<name>/mesh {on}`, `GET /v1/tubs/<name>/mesh`, `GET /v1/mesh`,
  `GET`/`PUT /v1/mesh/head` (where the mesh lives), and on an own head
  `/v1/mesh/head/codes`, `/v1/mesh/head/networks/<name>`,
  `/v1/mesh/head/rules`, `/v1/mesh/head/nodes/<id>`.

## Agents

Agents use the `shebang-tubs` command line tool, so no key goes in a prompt.
Each instance serves its own copy at `/cli/<version>.tgz` (`/cli.tgz` redirects
there), open even on a private dashboard, so the agent needs nothing but the
instance to reach: no npm, and never a tool older or newer than the instance.
Setup ends with Connect an agent (also in Settings), which copies
instructions you paste into your agent once. They carry the instance's
connect code, so the agent runs

```
npx -y https://<your dashboard address>/cli/<version>.tgz login https://<your dashboard address> --connect <code>
```

and is signed in at once, with a key of its own: no approval, then or later.
Settings makes a new code when you want the old one to stop working. (Without
a code, `login --no-wait` prints a link for you to approve instead.) Before
anything else the agent reads your **house rules**, chosen in setup and
changeable in Settings: common ones as checkboxes, such as "put an app online
as soon as I ask; that is my approval", plus lines of your own. The
tool keeps the agent's own key in `~/.config/shebang-tubs/credentials.json`
(mode 0600) on the agent's machine, and the agent then works through it
(`shebang-tubs deploy <folder>`, `logs`, `export`, ...). `shebang-tubs guide`
prints how tubs are built: a short checklist every agent reads first, and
topics (`shebang-tubs guide accounts`, `services`, `data`, `ui`, `commands`,
`format`) it reads before working on that area. The same Markdown is in
[guide/](guide), served by tubd at `GET /v1/guide[/<topic>]` with this
instance's command filled in, and packed with the tool, so it works offline. Each agent is listed in
Settings with when it last worked, and **Revoke** stops its key; its actions
show under its name in Activity. The source is in [cli/](cli).

## Where a tub runs: deployment.yaml

Everything that changes when a tub moves (to another domain, another
instance, a friend's machine) is in `deployment.yaml`, which tubd writes into
the tub folder before every start: the public URLs, each public service's
container port, host port and LAN address, the instance's name and dashboard
address, sign-in callback URLs and the time zone. The tub's own services see
it read-only at `/run/tub/deployment.yaml`, and compose.yaml gets the main
values as `TUB_PUBLIC_URL`, `TUB_PUBLIC_URLS`, `TUB_PUBLIC_URL_<SERVICE>`,
`TUB_LAN_URL`, `TUB_NAME`, `TUB_INSTANCE` and `TUB_TIMEZONE`. When the tub
moves, the file keeps where it ran before under `previous` (and
`TUB_PREVIOUS_PUBLIC_URL`), and the services that read it are recreated, so
an app that stored full URLs (a link sharer's links, say) can rewrite them on
start. A full export carries the file, so an import on another instance knows
it moved. `GET /v1/tubs/<name>/deployment` shows it.

## Use

Export from a tub's page (Settings › General) as **Full** (code, data and
secrets: a backup or a move) or **Template** (the code only, to share: a copy
deployed from it starts empty and makes secrets of its own). Either can be
encrypted with a passphrase.

```
KEY=tubd_...    # the instance key, for scripts: Settings > Instance API key

# Deploy a tub: a new name imports it; an existing name updates its code and keeps its data.
(cd examples/notes && 7z a -tzip ../../notes.zip . '-x!data' '-x!restore' '-x!.env')
curl -X PUT --data-binary @notes.zip -H "authorization: Bearer $KEY" localhost:7070/v1/tubs/notes

# Export it (add "passphrase" to encrypt, "offline": true to bundle every image, "kind": "template" for the code only).
curl -X POST -d '{}' -H "authorization: Bearer $KEY" localhost:7070/v1/tubs/notes/export -o notes.tub.zip
```

Every export carries `HOW-TO-RUN.md`: unzip, `docker load` the images,
`docker compose up -d`. No shebang needed.

## Plain Docker Compose

Any compose project deploys as it is: a folder (zipped) or just its
`compose.yaml` / `docker-compose.yml`, from the dashboard's Deploy (pick,
drop or paste it) or `PUT /v1/tubs/<name>` with the file as the body. With no
tub.yaml, tubd writes one: the services that publish a web port (not a
database or broker port) become the tub's public services. Named volumes stay
in the tub folder, `compose.override.yaml` is read as `docker compose` reads
it, and `/etc/localtime` mounts are fine. Refused, because they would not
travel or would reach outside the tub: external volumes or ones with a
driver, host paths and files compose.yaml names (`include`, `env_file`,
`secrets`, a build's context) outside the folder, also through a link, the
Docker socket, and services that are a program instead of a container
(`provider`).

## Console

Every service of a running tub has a terminal in the dashboard (the `>_`
button on its row, or Console › Open terminal): a shell inside the
container, bash if the image has one, else sh, as on a VM. Only the signed-in
owner can open one; agents can't. Console also shows the boot log: every
service's output since the tub last started, in order, with when each
started and how often it restarted. Agents read it with
`GET /v1/tubs/<name>/boot`.

## Pause, stats and waiting

**Pause** a running tub to freeze every process with its memory; **Resume**
carries on at once (`docker pause`). A paused tub keeps its port and
addresses but answers nothing until it resumes. (Taking a tub off the web
while it keeps running is a different thing: Settings › Addresses on the tub's page.)

For agents and scripts: `GET /v1/tubs/<name>/wait` returns once a tub is up
or has failed, with the failing service's last lines; `logs?follow=1`
streams logs; `GET /v1/stats` gives CPU, memory and disk for the machine
and each tub; `GET /v1/images` and `POST /v1/images/prune` clean up old
builds. The command line tool wraps them: `deploy --wait`, `logs -f`,
`stats`, `images prune`, `pause`, `resume`.

## Disks

Each new tub's `data/` is a disk of its own where the machine can give one:
a btrfs subvolume when the tubs folder is on btrfs (snapshots are then
instant), otherwise one sparse file that takes only what is written, gives
space back when files are deleted, and can grow while the tub runs. The tub
sees the same `data/` either way, and exports and moves are unchanged.
Settings › Disks switches it off (plain folders, as before); a tub's own
Settings › Limits gives an existing tub a disk or takes it back to a folder. On a host, it
needs systemd and tubd's folder mounted with `propagation: rslave` (as
compose.yaml does), so tubd sees the disks the host mounts.

## Limits

Each tub can be **Off** (the default: no limits), **Fair** (nothing capped;
when tubs compete for CPU and disk each gets its share, low, normal or high,
however many containers it runs) or **Capped** (a fixed box: cores, a hard
memory ceiling, a soft one where it is slowed rather than killed, memory
reserved for it, and a number of processes). A limit covers the whole tub,
all its services together, and changes while it runs. The tub's page shows
what it uses and how often its limits held it back; the tubs page shows each
limited tub's mode and usage. Agents: `limits <tub> [off|fair|capped ...]`,
`GET|PUT /v1/tubs/<name>/limits`. Needs Docker's systemd cgroup driver on
cgroup v2 (most Linux hosts); elsewhere tubs stay Off and the page says why.

## Arranging tubs

The [Tubs design system](DESIGN.md) covers dashboard layout, typography,
controls and Tubbie’s states. It includes instructions for generating the
interactive guide from the dashboard and its screenshots.

Overview opens in **Standard** the first time. The Stress-o-meter sits
beside CPU load, memory and disk. Select a resource to expand it. The history
icon opens two hours of CPU and memory readings. Select a tub by its picture
and name to inspect it. Tubs that need attention come first.

The **Stress-o-meter** follows the highest of five-minute load per CPU core,
memory use and disk use. Amber starts at 60% and red at 85%. A load above
100% means more work than cores. The score measures resource pressure.

Wide screens show service health, web addresses and mesh beside the meter.
On smaller screens these panels follow it. **Advanced** replaces service
health with the top tubs using the selected resource and adds account
allowances. Your browser remembers which mode you last chose.

Both modes have a fixed layout. You can arrange widgets on a tub’s own
**Overview** and custom pages. Press and hold a widget or select
**Customize**. Drag a widget to move it, drag its curved
corner to resize it (twelve columns wide, rows tall; six columns on a narrow
screen, one on a phone), tap the minus to remove it, and **Add widget** opens
a gallery of what isn't there, with live previews, search and a page per
widget that shows each size it comes in. Done keeps the arrangement on this
instance. On the Tubs page,
tubs can go in folders and be tagged. Folders sit above the tubs, with
their apps looking out, in a color from their menu. Hold a tile to move it: drop a tub on a folder to
put it in, on another tub to make a folder, or outside an open folder to take
it out. **Keep open** turns a folder into a section on the page. The order is
kept on this instance, so every browser shows the same page. A folder is a
`group` in tub.yaml and the API. Two tags mean something: **core** puts a
tub in the **tubs core** group, beside tubd's own containers (tubd and the
tunnel connectors), out of the way; **hidden** puts it under Hidden at the
foot of the list. A tub.yaml can suggest `tags` and a `group` for a new tub.
API: `PUT /v1/tubs/<name>/organize {tags?, group?}`, `GET|POST|PUT|DELETE
/v1/groups[/<group>]`, `PUT /v1/groups/<group>/open`,
`PUT /v1/groups/<group>/color`, `GET|PUT /v1/tubs-order`, `GET /v1/core`, `GET /v1/services/usage`.

## A tub's own dashboard

A tub can put its own numbers on the dashboard: how many jobs are waiting,
how full a disk is, the latest uploads. It lists widgets in tub.yaml and serves
their data as JSON from one of its services; tubd fetches the data itself, from
inside the tub's network, and the dashboard draws it in its own look.

```yaml
widgets:
  - id: queue
    title: Jobs waiting
    kind: number              # number, meter, list, chart, status, text or links
    from: web/tubs/queue.json # <service>[:<port>]/<path>; the port is optional for a public service
    every: 30s                # how often tubd asks, at least 5 s
    size: 3x2                 # columns (of 12) x rows, until the owner changes it
    show: [glance]  # add it to the tub’s Overview
  - id: worker
    title: Worker
    kind: status
    from: "worker:8080/health"
  - id: help
    title: Handy links
    kind: links
    data: [{ title: Guide, url: "https://example.com/guide" }]   # fixed, no fetching
pages:
  - id: stats                 # a tab of its own on the tub's page
    title: Stats
    widgets: [queue, worker]
```

Each kind takes one shape, and tubd drops anything else: text is cut short,
numbers are checked, links must be http or https, and nothing a tub sends is
run or treated as markup.

| kind | JSON |
|---|---|
| number | `{"value": 42, "unit": "jobs", "label": "...", "change": 3, "tone": "warn"}` |
| meter | `{"value": 3.2, "max": 10, "unit": "GB", "label": "..."}` |
| list | `{"items": [{"title": "...", "detail": "...", "value": "...", "tone": "ok", "url": "https://..."}]}` (20 shown) |
| chart | `{"points": [3, 5, 4, 8], "unit": "req/s", "label": "..."}` (the last 200) |
| status | `{"state": "Syncing", "detail": "...", "tone": "ok"}` |
| text | `{"text": "Paragraphs, separated by a blank line."}` |
| links | `{"links": [{"title": "...", "url": "https://..."}]}` |

`tone` is `ok`, `warn`, `bad` or `off`; only `warn` and `bad` show colour. An
answer is at most 64 KB and must come within 4 seconds. The endpoint is reached
only from tubd, so it needs no sign-in; keep it off the tub's public address.

Each tub has its own layouts under `tub/<name>/glance` and
`tub/<name>/x-<page>`. The dashboard uses `GET /v1/tubs/<name>/widgets[/<id>]`
and `GET|PUT|DELETE /v1/layouts/<scope>`. Older manifests and saved layouts
can still contain `overview`. The fixed Overview ignores them.

## What makes a folder a tub

- `compose.yaml` that runs with plain `docker compose up`.
- All persistent state under the tub folder: bind mounts like `./data/...`,
  or plain named volumes, which tubd keeps in `data/volumes/<name>`. Either
  way it travels in the zip.
- `tub.yaml` with the details only tubd reads: the public service and port,
  an `init` command that creates secrets, and how to export.
- If it has a database, a `restore` service that loads `restore/` on first
  start and an `export` service (profile `tub-export`) that writes it.

[examples/notes](examples/notes) is a complete one: Node, Supabase Postgres,
Supabase Auth and PostgREST.

## Develop

```
cd tubd && npm install
npm test          # unit and API tests
npm run typecheck # server and dashboard
test/e2e.sh       # full round trip in Docker, about 5 minutes
node test/edge-docker.ts  # public addresses in real Docker, fake Cloudflare API
node test/auth-docker.ts  # sign-in in real Docker, fake sherlock and Clerk
node test/github-docker.ts  # history, snapshots and GitHub in real Docker, fake GitHub
```

## License

MIT
