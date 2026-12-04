# Deploying and commands

Every command prints JSON. `shebang-tubs help` lists them all, and
`shebang-tubs api <METHOD> <path> [json]` calls any API route that has no
command of its own.

## Deploy

- `deploy <folder> --wait`: a new name imports the tub; an existing one gets
  the new code and keeps its data, secrets and port. `--wait` returns once
  the tub is up or has failed, and exits 1 with the reason and the failing
  service's last lines. Use it every time, rather than guessing from `get`.
- A plain Docker Compose project deploys as it is: without a tub.yaml tubd
  writes one, taking the services that publish a web port as the public
  ones. Write tub.yaml yourself when you can: it is how you name the web
  app, the `init` secrets and the export.
- `start [--wait]`, `stop`, `delete <tub> --confirm <tub>`.
- `pause <tub>` freezes every process with its memory and `resume <tub>`
  carries on at once. That is not `api POST /v1/tubs/<tub>/pause`, which only
  takes the tub off the web and leaves it running.

## Check it

- `get <tub>`, `list`, `logs <tub> [--service s] [--follow]`.
- The boot log, `api GET /v1/tubs/<tub>/boot`: every service's lines since
  the tub last started, in order.
- `deployment <tub>`: the current deployment.yaml.
- `activity`: every change, yours and the owner's.
- There is no shell for agents: the console's terminal is the owner's alone.

## Addresses

- `domain <tub> [label]` gives the tub https://<label>.<domain>; `undomain
  <tub>` takes it down. On tubs.dev (for owners without a domain) the
  address is https://<label>-<instance name>.tubs.dev.
- More addresses, or one for another public service:
  `api POST /v1/tubs/<tub>/addresses '{"label":"x","service":"y"}'`.
- Routed by something else (a reverse proxy, a port forward, your own
  tunnel)? Record it at once:
  `api POST /v1/tubs/<tub>/external '{"url":"https://...","via":"Caddy"}'`.
  It then counts as the tub's public address in deployment.yaml.

## The machine

- `stats [tub]`: CPU, memory and disk for the machine and each tub.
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

- `files <tub> [path]`, `cat <tub> <path>`, `put-file <tub> <path> <local
  file>` for config files. Stop and start the tub to apply them. A deploy
  replaces everything but `data/`, `restore/` and `.env`, so lasting changes
  go in the code.
- `icon <tub> <name> --color '#rrggbb'` changes the icon without a deploy.
- GitHub: `github` says whether the owner connected an account. If so, keep
  each tub in a private repo: `github create <name>`, then `source <tub>
  <owner/name> [--branch b] [--dir d]` (an empty repo gets the tub's code
  pushed first). The folder must hold the whole tub. A push then deploys
  within a minute, and a deploy is pushed there too. `check <tub>` asks
  GitHub now.

Data, export, snapshots and disks are in the `data` topic; sign-in in
`accounts`; MQTT, TURN and the mesh in `services`.

## Raw API

Every command is an HTTP call to {{url}}/v1/... with your key as
`Authorization: Bearer`. The routes are listed at the top of
https://github.com/New-Kringster/shebang-tubs/blob/main/tubd/src/api.ts.
