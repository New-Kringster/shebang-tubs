# Deploying and commands

Most commands print JSON. `shebang-tubs help` lists them all. Anything
the owner can do in the dashboard is also an action you can run, whether
or not it has a command of its own:

```
shebang-tubs actions [filter]          # every action, and whether your key may run it
shebang-tubs do tub.start name=notes   # run one by its id
shebang-tubs do instance.set --input '{"name":"home"}'
```

## Access

You don't need the owner's go-ahead to build, deploy, change settings,
open a terminal, read secrets or replace the API key: do it, and say what
you did. Only access waits for the owner: their own account (password,
sign-in, the shebang account, phones), approving or limiting agents, and
the access mode. With full access, you can do those too, except opening
machines to agents over SSH and giving them sudo: only the owner does that.

The owner can narrow an agent to some groups (apps, builds, settings,
terminal, agents) and a switch for secrets (`.env` files, full exports).
Reading is always allowed. A refusal says which group is missing; ask for
it only if the task needs it, with a reason, and the owner answers in the
dashboard or on their phone:

```
shebang-tubs request terminal --why "to read why the worker crashes"
```

## The owner's other machines

`login` also sets up SSH between the machines the owner's agents run on. The
owner presses Allow once in Settings > Agents; then you can work on the
others as the owner's own account:

```
shebang-tubs ssh                              # machines, and what you may do
shebang-tubs ssh macbook                      # a shell
shebang-tubs ssh macbook 'cd app && git pull' # one command
cat notes.md | shebang-tubs ssh macbook 'cat > notes.md'
```

Sudo is off unless the owner turned it on for you there. Don't look for a way
around it (Docker, cron, a user service): ask. SSH sets itself up and stays
current; keys and `authorized_keys` need nothing from you or the owner.
`shebang-tubs ssh off` keeps this machine out, `ssh setup` brings it back.

## When only the owner can do it

Use an action whenever you can. When Tubs needs a person (GitHub signed
out, a key only they have), don't tell them where to click: open it in
front of them. Ask questions in your own chat, not here: the owner
shouldn't have to sign in to Tubs to answer you.

```
shebang-tubs ask                       # the cards, and whether you may ask now
shebang-tubs ask github --why "GitHub signed out, so notes can't deploy" --wait
shebang-tubs ask tub-environment --tub notes --why "Notes needs its missing settings" --wait
```

It opens by itself in the dashboard, or waits in its bar while they are
busy. If it stays `waiting`, give the owner the `link`. A card you could
change yourself is refused, with the actions to use instead. If you can do
only part of it, name the action you can't do: `--needs tub.export`.

For several cards or keys at once, send steps. They show in one popup,
one at a time:

```
shebang-tubs ask --why "The shop needs a few things only you have" --wait --input '[
  {"type":"card","card":"public"},
  {"type":"secret","key":"STRIPE_SECRET_KEY","title":"Your Stripe key","url":"https://dashboard.stripe.com/apikeys"}]'
```

A step is a `card` or a `secret`. A secret goes to Shared keys, and you
never get its value. Write titles and `why` for a person: short, plain, no
jargon.

`state` ends as `done`, `closed` (they said no: don't ask again unless
they bring it up) or `expired`; each step is `done` or `skipped`. Over MCP
these are `ui_cards`, `ui_show` and `ui_request_get`.

## Where you work

The command line tool is all you need, wherever you run:

- **On the instance's machine**: deploy the folder where it is.
- **Over SSH to it, or anywhere else**: the same commands; the tool carries
  your key, so nothing else on the machine needs to know it.
- **No access to the machine at all**: build and try the app on your own
  machine, then `deploy` uploads the folder and tubd builds it there. A site
  runs locally with `dev <folder> --port 0` (topic `sites`). A Compose app uses
  `docker compose up` if you have Docker.

## Deploy

- `new <starter> <folder> [--name n]`: writes a starter into a new folder as
  the tub `<folder>` (or `--name`): `page` (one-page site), `form` (a site
  whose function keeps form entries in KV), `whiteboard` (a shared board with temporary agent access), `app` (a web app with Postgres,
  export and restore wired). Each one's README says what to change. `new`
  alone describes them.
- `deploy <folder> --wait`: a new name makes a new tub; an existing one gets
  the new code and keeps its data, secrets and port. It carries code only
  (`data/`, `restore/` and `.env` stay behind). It stops if the upload would
  include the CLI's own sign-in folder. `import <zip>` makes a tub
  from an export with its data (topic `data`). `--wait` returns once
  the tub is up or has failed, and exits 1 with the reason and the failing
  service's last lines. Use it every time, rather than guessing from `get`.
  A healthy container can still serve nothing at the assigned URL. Try the
  main task there. For a refused connection, check the service listens on
  `0.0.0.0` inside its container at the public port named in `tub.yaml`.
  Each deploy keeps the images it built for the last five versions, so
  `revert` to one of them starts without building.
  `--revert-on-failure` waits too, and if the new version fails once up it
  puts the previous version back and leaves the data in place. Check
  `health` for the failed release and `reverted` for the recovery. Both
  `deploy` and `redeploy` exit 1 for a failed release when waiting, even
  when Tubs restores the previous version. Check the exit code before
  piping the output through a formatter.
  `--no-cache` builds every image from scratch and pulls newer base images.
  `--add-env <file>` sends that file's values for keys the tub has none for
  yet (a required key on a first deploy); it never replaces a value.
- `redeploy <tub> [--no-cache] [--wait]` deploys the current version again:
  newer images for the services that pull one (a new `:latest`), a rebuild
  for those that are built. Use it when an image changed under the same tag
  or a build cache went stale; a new version is recorded and data stays.
- `hook <tub>` makes a deploy hook for CI: a URL and a token, shown once
  (again replaces it; `hook <tub> off` stops it). CI runs `curl -X POST -H
  "Authorization: Bearer $TOKEN" <url>` (add `?wait=1` to answer when it is
  up). A tub that follows GitHub deploys its branch's newest commit; any
  other redeploys. Keep the token in CI's secrets, never in the repository.
- Images from a private registry need a login first: `registry ghcr.io
  --user <name> --password-env VAR` (a token with read access to packages,
  from that variable; tubd checks it with the registry). `registry` lists
  them, `registry <host> off` forgets one. Asking for it is the owner's
  call: it is a settings action.
- A plain Docker Compose project deploys as it is: without a tub.yaml tubd
  writes one, taking the services that publish a web port as the public
  ones. Write tub.yaml yourself when you can: it is how you name the web
  app, the `init` secrets and the export.
- A folder with no compose file at all deploys too, through a build pack
  that writes compose.yaml and tub.yaml into the tub: a `Dockerfile` (port
  from its EXPOSE), a Workers site (topic `sites`), plain files with an
  `index.html` (served by Caddy), or an app Railpack recognises
  (package.json, requirements.txt, go.mod and the like get `PORT=8080`).
  Choose with `--pack dockerfile|site|static|railpack`, `--port`,
  `--root <folder>`, `--build-cmd`, `--start-cmd` or `--dockerfile <path>`.
  The deploy log says what it guessed. Pass `--name` if you have no
  tub.yaml or named Workers site.
  Dockerfile and Railpack builds have no persistent volume by default.
  If your app saves files, include Compose with a data mount before the first
  real write. A stop and start can reuse a container that an update replaces.
- Ready-made apps: `templates <words>` finds one (about 340, converted from
  Coolify's templates). `do template.get slug=<slug>` shows its files and the
  values it asks for; `do template.deploy slug=<slug> name=<tub>
  env='{"KEY":"value"}' wait=true` deploys it as an ordinary tub with fresh
  secrets. A template is untested until it has come up healthy here once;
  read its files first and fix what it needs, as for any tub.
- To restart a test tub, run `stop <tub>` then `start <tub> --wait`.
  Check saved data again after startup. To remove a tub, use `delete <tub> --confirm <tub>`.
- `pause <tub>` freezes every process with its memory and `resume <tub>`
  carries on at once. That is not `api POST /v1/tubs/<tub>/pause`, which only
  takes the tub off the web and leaves it running.
- `password <tub>` puts a password in front of every public address (HTTP
  basic auth, user `guest` unless `--user`); one is made and shown once,
  or `--password-env VAR` names a variable holding yours. `password <tub>
  off` takes it off. Use it for a preview someone shouldn't stumble on;
  real sign-in belongs in the app.
- `maintenance <tub> on [--message text]` shows a "down for maintenance"
  page (HTTP 503) on the public addresses while you work on the tub;
  `maintenance <tub> off` brings it back. The tub keeps running and its LAN
  port still reaches it, so you can check it before opening up again.

## Check it

- `get <tub>`, `list`, `logs <tub> [--service s] [--follow]`.
- `health <tub> [--timeout s]` checks running services without starting or
  redeploying them. It waits up to 30 seconds by default and exits 1 on
  failure or timeout. Verify the actual URL with an HTTP request or `browse`.
- The boot log, `api GET /v1/tubs/<tub>/boot`: every service's lines since
  the tub last started, in order.
- `deployment <tub>`: the current deployment.yaml.
- `activity`: every change, yours and the owner's.
- Every deploy keeps a log: each step, and the build's and docker compose's
  own output. `do tub.deploys name=<tub>` lists them; `do tub.deploy.log
  name=<tub> id=latest` shows one. A deploy's result names its log (deploy).
  A build that fails changes nothing: the old version keeps running.
- `test-login <tub> [--start /path] [--fresh]` signs a browser in as a test user
  (shebang account sign-in; topic `accounts`).
- `browse <tub> [/path ...] [--signed-in] [--shots dir]` opens the tub's pages
  in a headless browser on the instance, at 390 and 1280 px, and lists what to
  fix on each: console errors, failed requests, sideways scrolling, tap
  targets under 40 px, low contrast, images without alt, unlabelled fields.
  Without paths it follows the start page's links, skipping links marked for download,
  sign-out and delete links. For JSON responses and file downloads it checks HTTP status.
  Check their contents separately. `--signed-in` signs in as a test user. `--shots` saves
  screenshots to look at. It exits 1 while there is something to fix.
- `exec <tub> <service> -- <command>` runs one command in a running service
  and returns its output and exit code (the terminal group, if the owner narrowed you).

## Addresses

- `domain <tub> [label]` gives the tub https://<label>.<domain>; `undomain
  <tub>` takes it down. On tubs.dev (beta accounts without a domain) the
  address is https://<label>-<instance name>.tubs.dev.
- More addresses, or one for another public service:
  `api POST /v1/tubs/<tub>/addresses '{"label":"x","service":"y"}'`.
- A domain can come in through Cloudflare, tubs.dev, or a reverse proxy:
  tubd's own Caddy on ports 80 and 443 (`direct`), or the owner's Nginx
  Proxy Manager, Caddy or Traefik, which tubd configures itself.
  `do proxy.add domain=example.com kind=npm url=http://192.168.1.10:81
  user=... password=... email=...` connects one; `actions proxy.` lists
  the rest (config shows what the proxy gets, check tests each address
  from outside). Addresses on it then work like any other.
- Routed by something tubd does not configure (a port forward, your own
  tunnel)? Record it at once:
  `api POST /v1/tubs/<tub>/external '{"url":"https://...","via":"Caddy"}'`.
  It then counts as the tub's public address in deployment.yaml.

## The machine

- `stats [tub]`: CPU, memory and disk for the machine and each tub, now.
- Over time: `do tub.metrics name=<tub> range=24h` gives the tub's CPU,
  memory, memory pressure (how close to its limit) and network;
  `do metrics.get range=7d` the machine's CPU, memory, load and disk. Ranges
  5m to 2h come every 30 s; 12h, 24h and 7d are averaged. tubd
  keeps a week. Look here first when a tub was slow or restarted overnight.
- Alerts: tubd alerts when a deploy or preview fails, a service keeps
  restarting, turns unhealthy or stops with an error, a container is killed
  for running out of memory, a tub stays close to its memory limit, a
  scheduled snapshot fails or stops happening, a public address goes down,
  an agent key or the GitHub token is about to expire, GitHub can't be
  reached, or the disk is nearly full; and when the problem is over. Above
  85 % of the disk (`pruneAbovePercent`), tubd removes old images by itself. `do alerts.get` shows the recent ones and the settings.
  `do alerts.channel.add url=https://ntfy.sh/<topic> format=ntfy` pushes
  them to a phone; `url=<your endpoint>` sends signed JSON (keep the secret
  it returns: `x-tubs-signature` is `t=<unix>,sha256=<HMAC of "<t>.<body>">`).
  `do alerts.set events='{"deploy.done":true}' quietMinutes=30` changes
  which alert and how often one that keeps happening repeats; `memoryPercent`,
  `memoryMinutes`, `diskPercent`, `pruneAbovePercent` and `expiryDays` move
  the lines.
- Agent keys can expire: `do agents.expiry id=<id> days=30` (leave days out
  for never). The owner can set it when approving an agent.
- `images` lists old builds tubd can delete; `images prune` deletes them.
  Look before deploying something large, and prune after many rebuilds.
- Limits: `limits <tub>` shows its mode (off, fair or capped) and usage.
  `limits <tub> fair [--priority low|normal|high]` gives it a share under
  contention without capping anything. `limits <tub> capped --memory 1G
  [--memory-high 768M] [--cpus 1.5] [--pids 500]` boxes it in. `limits <tub>
  off` takes them away. They change while it runs (the first time, it
  restarts once). Off is the default: cap a tub only when it needs it, or
  the owner asks.

## Files, icons and GitHub

- Scheduled tasks (tub.yaml `tasks`): `do tub.tasks name=<tub>` shows each
  with its next and last run and their output; `do tub.task.run name=<tub>
  task=<t>` runs one now and waits; `do tub.task.set name=<tub> task=<t>
  on=false` pauses its schedule. A scheduled run that fails alerts.
- `env <tub>` lists the tub's .env keys (values with `--reveal`, which needs
  the secrets switch, if the owner narrowed you); `env <tub> KEY=value --unset OLD
  --apply` changes them and recreates the services that read them. Keys
  tubd writes itself are marked managed: a deploy may write them again.
- `keys`: keys the owner gives once for every tub (an OpenAI or Stripe key,
  a mail password), listed by name, never by value, with the tubs that use
  each and the keys tubs need that nobody has given yet. A tub gets one in
  its .env when its tub.yaml `needs` names it and it has no value of its
  own; an app somebody else made gets it only when the owner says so. Ask the owner for a third-party key once: they add it in Settings ›
  Shared keys, or you keep the one they give you with `printf %s "$VALUE" |
  {{cli}} keys set NAME --about "what it is"` (piped or typed, never an
  argument), rather than in one tub's .env. Replacing a key replaces it in
  every tub that had it; `keys rm NAME` forgets it (tubs keep their copy).
- `files <tub> [path]`, `cat <tub> <path>`, `put-file <tub> <path> <local
  file>` for config files. Stop and start the tub to apply them. A deploy
  replaces everything but `data/`, `restore/` and `.env`, so lasting changes
  go in the code.
- `icon <tub> <name> --color '#rrggbb'` changes the icon without a deploy.
- GitHub: `github` says whether the owner connected an account. If so, keep
  each tub in a private repo: `github create <name>`, then `source <tub>
  <owner/name> [--branch b] [--dir d]` (an empty repo gets the tub's code
  pushed first). The folder must hold the whole tub, or an app a build pack
  builds (the same `--pack` and other flags as deploy). A push then deploys
  within a minute, and a deploy is pushed there too. `check <tub>` asks
  GitHub now. A commit whose message says `[skip cd]` or `[skip tubs]`, or
  that leaves the tub's folder as it was, is skipped. `do tub.source.settings
  name=<tub> autoDeploy=false` holds new commits as `pending` until `check
  <tub> --force` deploys them (force deploys a skipped commit too); `onFailure=revert` puts the version before back when
  a commit's deploy fails once up.
- Pull-request previews: `do tub.previews.set name=<tub> on=true` gives
  each open pull request into the tub's branch a tub of its own,
  `<tub>-pr<N>`, built from its head commit with empty data and
  `.env.preview` laid over `.env`, at `<label>-pr<N>` when the tub has a
  public address. A new commit updates it; closing the pull request removes
  it. Fill a new one with data by giving `seedService` and `seedCommand`, or
  with `exec` once it runs. Forks are off unless `forks=true`; `do
  tub.preview.deploy name=<tub> pr=<N>` previews one by hand (a fork's you
  have read). `do tub.previews name=<tub>` lists them and what failed.
- Any other branch: `do tub.branches name=<tub>` lists those with new
  commits and no preview, `do tub.branch.preview name=<tub> branch=<name>`
  runs one as a tub of its own, and `do tub.branch.preview.stop` with the
  same words removes it and its data.
- `do tub.deploy.graph name=<tub>` gives every deploy of the tub and its
  previews by branch, with what each can do (`can`). `do tub.publish
  name=<tub> deploy=<id>` puts a branch's newest build live until the next
  push to the followed branch. Give `live=<version>` too and it is refused
  if the live version changed since you looked.

Data, export, snapshots and disks are in the `data` topic; sign-in in
`accounts`; MQTT, TURN and the mesh in `services`.

## MCP

Every action is also an MCP tool, named with underscores (`tub_start`),
showing only the ones your access allows. Over HTTP it is {{url}}/mcp
with your key as `Authorization: Bearer`; over stdio:

```
claude mcp add tubs -- {{cli}} mcp
```

A tool that returns a file (an export, a snapshot) gives a one-time
download link instead.

## Raw API

Every action is an HTTP call to {{url}}/v1/... with your key as
`Authorization: Bearer`. `GET {{url}}/v1/actions` lists them with their
inputs, and `shebang-tubs api <METHOD> <path> [json]` calls one. The
whole list is docs/api.md at https://github.com/New-Kringster/shebang-tubs.

## Networking across instances

Use `guide format` for IPv6 listeners and `guide services` for projects.
Enable each participating tub with `mesh <tub> on`. A URL with `localhost`
or `127.0.0.1` is local to the Tubs host. From another machine, use
`browse <tub>`, `exec` or a reachable address to verify it.

Fleet control and app mesh membership are separate. With owner or full agent
access, use `fleet` to check paired workers and `cluster plan NAME` to check
capacity. For a stateless app run `cluster place NAME ./app 2`. For place,
`cluster roll NAME ./app` and `fleet ID NAME deploy ./app` you can supply
a tub folder, a ZIP or a single Compose file. Folders use the same code
exclusions as `deploy`. Check `cluster list` and `cluster status NAME`.
Run `cluster serve NAME PORT` on the CLI host where the workers’
mesh IPs and app ports are reachable. Add an HTTP health check to Compose
so a running container with a broken backend fails readiness. Use `help cluster` for recovery, moves and rolling updates.
