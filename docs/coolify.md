# Tubs and Coolify, compared

Braven decided on 2026-12-07 to grow tubd into a TypeScript replacement for Coolify
(Apache-2.0), with agents able to do everything the owner can. This page
compares the features both have, says which approach wins, and records the
plan. It was compared against Coolify at commit d79e91c by reading the code.
Nothing of Coolify's was run, and no Coolify code is copied into tubs. If any
is copied later (its service templates, say), it keeps its Apache notice and
is credited.

## The rules we settled

- **Agents decide.** Every behaviour is a default that an agent can change
  for one deployment, never a fixed rule. Where Coolify hard-codes something
  (locked variables, which rollbacks are allowed, a cap of 25 queued deploys,
  refusing some database imports), tubs makes it a default with an override.
- **Agent access is chosen at setup:**
  - **Full access:** agents can do literally everything, including approving
    other agents and changing the owner's sign-in. The person at the machine
    can still take the instance back with the console recovery code.
  - **Scoped:** each agent gets groups (Apps, Builds and previews, Instance
    settings and integrations, Terminal, Other agents). It can ask for more,
    and the owner approves with one tap on the phone.
- **One action registry.** Each action is defined once, with its name, input
  schema, group, sensitive and destructive flags, and handler. The HTTP API,
  CLI, MCP tools, dashboard command palette and activity wording all come from
  it. A test fails if the dashboard calls anything outside the registry.
- **A tub stays a plain folder** that exports and runs anywhere with Docker
  Compose. Building from a repo without a compose file writes a compose.yaml
  (and a Dockerfile, from Railpack or a static server) into the tub. Nothing
  is hidden at deploy time.
- **Pull-request previews start with empty data.** The agent can seed them
  with fake data or a snapshot when it decides to.
- **Alerts:** phone push and any signed webhook.
- **Order:** the registry first, then building from Git with previews, then
  templates and alerts.

## Feature by feature

| Area | Tubs | Coolify | Winner | What tubs takes |
|---|---|---|---|---|
| GitHub | Device flow or token. Polls, plus a signed webhook it moves itself. Pushes uploads back. | GitHub App, deploy keys, GitLab, Gitea and Bitbucket. Watch paths, `[skip ci]`, an auto-deploy switch. | Combine | Skip a deploy when the tub's folder in the repo is unchanged. Optional `watch:`, `autoDeploy`, `[skip cd]`. |
| Building | Compose only | Dockerfile, Nixpacks or Railpack, static, image, compose. Build secrets, fingerprint skip. | Tubs' format, Coolify's helpers | Railpack or static writes files into the tub. Add a no-cache flag. Nudge secrets to `build.secrets`, not `args`. |
| Deploying | One global queue. The folder is swapped before the build. `--force-recreate`. Strong health wait, but no deploy log. | Per-app locks, a concurrency limit, a stored deploy log, rolling updates (single containers only, not compose). | Coolify | Build before the swap, so a failed build changes nothing. Lock per tub. Keep a log for each deploy. `wait` and `onFailure: keep or revert` per deploy. |
| History | Git versions of the code. Revert, with a snapshot first. | Rolls back to the last 2 images. | Tubs | Keep recent images per version so a revert starts at once. |
| PR previews | None | Sibling deploy, `{{pr_id}}.{{domain}}`, fresh volumes, cleaned up when the PR closes plus a daily sweep. | Coolify | A `<tub>-pr<N>` sibling tub and `<label>-pr<N>` address. Empty data by default. `.env.preview` overlay. Removed when the PR closes. Fork PRs off by default. |
| Environment | `.env` edited as a whole file. No masking, no shared values. | Encrypted per-key values, build or runtime, shared values at team, project and environment level, required keys. | Combine | Per-key API with masked reads. Required keys in tub.yaml. Instance-wide shared values written into `.env` so exports stay complete. |
| Backups | Snapshots: data, `.env`, code version, consistent, portable. On the same disk only. | Per-database dumps to several S3 destinations, retention by days or size, missing-backup alerts. | Combine | Same snapshot zip sent off-site (S3 or Shebang store). Retention by days. "No snapshot in N hours" alert. |
| Databases | A service in the tub's compose | First-class resources | Tubs | Spot Postgres, MySQL and Mongo images and offer a default export and restore pair. |
| Limits and disks | One slice per tub, fair or capped, changed live. Disk per tub. | Per-container limits, applied on restart | Tubs | `limits:` defaults in tub.yaml. A per-container fallback without slices. A btrfs size cap. |
| Monitoring | Live stats; 2 h of machine history, in memory | Sentinel history per container; only a disk alert | Coolify on history | 7 days of history per tub on disk. Thresholds an agent sets: disk, OOM kills, memory pressure. |
| Logs and terminal | Boot log, true follow; terminal for the owner only | Polled logs, log drains; terminal for admins only, with session caps | Tubs on logs | Terminal and a non-interactive `exec` action open to agents, by access mode. Session caps. |
| Alerts | None | Six channels and many events, throttled; webhook unsigned | Coolify | Their event list (deploy, backup failed or missing, restart loop, disk, OOM, task failed, tunnel down, expiry) over push and HMAC-signed webhooks, throttled until recovered. |
| Scheduled tasks and cleanup | No cron. Image prune limited to its own images, manual. | Cron tasks with API triggers. Cleanup above 80 % disk, but it removes any image it didn't label. | Combine | `tasks:` in tub.yaml run by tubd. Automatic prune above a threshold, still limited to tubs' own images. |
| Agent access | Device-flow keys, one per agent, no scopes. A shared instance key. Agents can read `.env`. | Pasted tokens with abilities, expiry, resource scopes; secrets only with `read:sensitive`. | Combine | Keep the device flow. Add sensitive and destructive flags, a "see secrets" switch in scoped mode, expiry, and a log entry for each refusal. Make the instance key a named key. |
| MCP | Not yet | 84 tools; writes go through REST, but reads are hand-written and inputs are untyped. | Coolify's patterns, our registry | One typed tool per action from the registry. Hide what a key can't use. `confirm` on destructive actions. A help tool. Secrets always removed from output. |
| Public addresses | Cloudflare Tunnel, tubs.dev relay, LAN ports, mesh. Works behind NAT. | Traefik or Caddy with Let's Encrypt, any domain, managed DNS. | Each in its place | Optional direct mode: one Caddy on the edge network driven by the same routes, for hosts with 80 and 443 open. The tunnel stays the default. |
| App sign-in | Sherlock, Clerk or custom, wired into `.env` | Basic auth only | Tubs | Optional basic or forward auth in front of a whole tub. |
| Multiple servers | Tubs instances on the mesh | Central SSH, server validation, Docker install | Later | One tubd per machine over the mesh. Borrow the validation checklist and host-key alerts. |

## The dashboard: Coolify's usability, tubs' look

Keep from tubs:
- The colour tokens, Archivo at its sizes and the scarlet accent.
- Status lines in the sidebar, receipt slips and the aquarium.
- Grass on empty states, and view transitions.

Avoid from Coolify: its purple palette, Geist, 26-item sidebars and dense
tables for small lists.

Take from Coolify:

1. **Search and command palette** (`/` or Ctrl+K). It finds tubs, sections
   and registry actions ("restart jel" offers Restart jellyfin), so the
   palette runs the same actions agents call.
2. **Deploy indicator** in the top bar, which opens a list of running deploys
   linked to their logs.
3. **A Deploys section with a build log**: follow, search, timestamps,
   download and full screen. tubd has to stream build output first.
4. **Grouped section sidebar.** The tub page gets Observe (Logs, Deploys,
   Console, Analytics), Configure (Services and addresses, Environment,
   Limits, Disk, Mesh), Recover (History, Snapshots, Export, Files) and
   Danger. Settings gets Network, People, Integrations and Machine. Mesh
   moves out of Shebang services.
5. **A split primary action**: one main button for the tub's state, and a
   caret for Deploy, Restart, Pause and Stop.
6. **One confirmation dialog** that says what will happen, driven by the
   registry's destructive flag. It replaces the native `confirm()` calls.
7. **One unsaved-changes bar** instead of Save buttons on each card.
8. **Activity as a real page** at `#/activity`, filterable by tub and by who
   acted.
9. **An Environment section**: a key and value editor over `.env`.

Wording for changes moves from `describe()` in app.js into the registry, and
the dashboard reads it from tubd.

Where this stands (feat/agent-parity):

- Built: 1 as **Go to** (pages, tubs, sections, settings, templates, and
  start, stop, restart, pause or resume for each tub through the same
  actions); 2 as a top-bar chip linking to the tub, without a list of
  logs; 3, 4, 6, 7 (per section, as on Environment) and 9.
- Grouped differently from the list above: a tub's sections are Running,
  Code, Data and On this machine; Settings' are Your apps, Accounts, Data,
  Alerts, Agents and scripts, and This instance.
- Not built: 5 (the split primary action) and 8 (Activity stays a drawer),
  and the wording still lives in `describe()`.
- Also added for parity in the other direction (agent could, owner could
  not): templates, alerts, off-site copies, phones, old images, how a tub
  deploys from GitHub, and preview seeding.
