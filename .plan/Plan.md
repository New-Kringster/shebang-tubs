# tubs as the agent's companion (from 2026-12-10)

Braven, 2026-12-10: "no Bullshit" simple UI that rarely needs to be opened,
and then mostly to monitor; much less on screen. tubs is a simple companion
for your agent to build self-hosted apps. The benchmark: how well it lets an
agent one-shot a project from prompt to publicly available and usable without
being blocked, compared against Coolify. The mesh lets several tubs instances
be used together; a project spread across instances can share a volume, as
painless for the user and the agent as possible. (Shared volumes were built
and then removed on 2026-12-13: an agent arranges a project's files itself
over the mesh. See F below.)

Decided the same day:

- **Coolify is measured for real**, in a throwaway VM on braven-agents (qemu
  and KVM, nowhere near ports 80 and 443 or newmain). This lifts "never run
  Coolify" for that VM only; its code is still never copied and its look
  never borrowed.
- **The dashboard becomes a monitoring front**: tubs and their health, a tub
  page with logs and deploys, alerts, and the few things only a person can do
  (connect an agent, a domain, sign-in). Today's screens stay reachable behind
  one "Advanced" link. The parity rule stays: the dashboard does nothing an
  agent can't.
- **A project across instances is several tubs**, each still a plain folder,
  joined by a project name in tub.yaml. The dashboard shows them together as
  one project; opening it shows which part runs on which machine, linked
  together, metaball style.

## Done, as something checkable

The benchmark (`bench/`) runs N prompts with Claude Code headless and only
the tubs tool, and scores each run: public URL reachable from the internet
and passing the prompt's own browser check, wall time, and every block (a
person needed, a refusal the agent could not get past, a missing feature).
Done is: every prompt passes on tubs with zero blocks after the agent's
one-time login approval, tubs beats Coolify on blocks and time for each
prompt, and the before and after scores are in `bench/results/`.

## Phases, in order (this direction)

A. **Benchmark harness and tubs baseline.** Prompts, runner, scorer, block
   log; run on testtub before changing anything.
B. **Coolify in a sandbox VM**, same prompts, same agent. The API token the
   agent needs is created by a person in Coolify's UI: counted as a block, as
   tubs' login approval is.
C. **Remove what blocks agents**, driven by A and B's logs, rerunning the
   benchmark after each fix.
D. **The monitoring front** with Advanced behind it.
E. **Projects across instances**: `project:` in tub.yaml, parts found by name
   over the mesh, the project view in the dashboard.
F. **Shared volumes**: `home` first, then `sync`; `replicated` once the first
   two hold.

Status, 2026-12-11 (scores in `bench/RESULTS.md`):

- A, B: done. Baseline tubs 0.40.4 scored 0 of 4 (the tool is not on npm);
  Coolify 4.7.10 scored 4 of 4 in 5 to 11 minutes, with 3 failed commands.
- C: tubs 0.40.5 serves its own tool at `/cli/<version>.tgz` and scored 4 of 4
  in 94 to 145 s with no failed commands, past the predicate for these four
  prompts. 0.40.6 puts "to put it online: `domain <tub>`" in the deploy result
  and the guide, the one place agents still searched. More prompts (a
  database-backed app, sign-in, a background worker) are what the benchmark
  needs next to find the next block.

D, 2026-12-12 (Braven: "continue with the next"): 0.49 makes the menus the
monitoring front, with an Advanced switch at their foot that shows every
screen again (a view on that browser). See docs/design.md, "The monitoring
front". E (projects across instances) is next, then F.

E, 2026-12-12 (Braven: "start"): 0.50 builds projects across instances: the
mesh head keeps each machine's project and gives the parts each other by
tub name; tubd tells it with each sidecar's own token, `GET /v1/projects`
lists them, and the dashboard shows each project as blobs per instance. See
docs/design.md, "Projects across instances". shebang's own hub needs the
mesh/ change synced into services and deployed before instances on it get
projects; an own head has them now. F (shared volumes) is next.

## Foundation before more benchmarks (Braven, 2026-12-11)

"For tubs, I only want 1 setup when I first set up the instance, and after
that as long as the user says go build it or implies approval, don't request
for more approval other than putting it public, and even at that, if the user
already says make it public then that's approval and just one shot it."

- **One setup.** Onboarding ends with the Connect an agent text, which carries
  the instance's connect code. Any agent with it signs in at once and gets its
  own key, listed and revocable; Settings makes a new code (the old one stops).
  No per-agent approval. The device flow stays for anyone who prefers it.
- **Going public is the person's word to the agent**, not a dashboard step: a
  default house rule says "online when I ask, without asking again".
- **House rules**, chosen in onboarding: common ones as checkboxes, plus the
  owner's own lines. Every agent reads them first, in the guide, and
  `GET /v1/rules` returns them. Changeable in Settings.
- **Test logins** for apps with shebang sign-in: test users made per app,
  signed in non-interactively through the app's own callback (shebang
  services side delegated; tubd's `test-login <tub>` follows).
- **Three ways an agent works with tubs**: on the instance's machine (build in
  place); on another machine with SSH to it (work there, the CLI signs in);
  on another machine without SSH (the CLI carries the dev tools to build and
  run a tub locally as tubd would, then ships it). The CLI and guide say which
  one applies.
- **Starters**: ready skeletons for the common shapes (done, CLI 0.35:
  `shebang-tubs new page|form|app <folder>`, from `starters/`).
- **A design system** is an option in Settings the owner sets up with their
  agent when they want; never part of onboarding.
- The benchmark waits until these are in.

### Sites: one page, functions, files (Braven, 2026-12-11)

"A simple cdn and functions bundled with tubs for those really extra simple
deployments where it's just 1 html page, and also allows functions to run
simple things that those html pages may need."

Decided (with the spike's numbers, scratchpad `wd/`):

- **A site is a tub**, listed, addressed, versioned and exported like any
  other, and its folder is a standard Workers project: files (index.html,
  images, iframes...) plus optional `wrangler.json` with `main` (functions)
  and `kv_namespaces`. Each tub holds its own files; a shared files space
  is only for special cases, later.
- **Runtime: workerd** (Apache-2.0, Cloudflare Workers' open-source runtime;
  linux x64/arm64, macOS, Windows). Tested: assets with types, ETag and
  cache headers; the real KV API kept across restarts; .env secrets; the
  private network refused by default.
- **Hybrid**: files-only sites share one process (they cannot get stuck; a
  few MB each, and no Docker network each, which ran out on testtub once);
  a site with functions gets a small workerd of its own (12-14 MiB measured), because
  in one process a function stuck for 8 s froze another site for 7.5 s
  (open-source workerd has no CPU limits) and any functions change restarts
  the process. Neither builds an image.
- **Functions keep**: secrets (.env, init, needs) and a small KV per site,
  inside the tub folder, so snapshots and export carry it.

Phases: (1) sites with functions: a `site` pack, own container from the
bundled workerd, no build (done, 0.43); (2) files-only sites in the shared
process (done, 0.44.3: one workerd on the host network plus a twin on the
edge network, reloading in place with `--watch`; see docs/design.md);
(3) `shebang-tubs dev <folder>` runs a site locally with the same runtime
(the no-SSH way of working; done, CLI 0.34, with "Where you work" in the
commands topic) and starters (done, CLI 0.35).

### Networks and moving tubs (Braven, 2026-12-11)

"I barely started on any projs and I've hit this? We need to find a way to
prevent this in the final app": Docker's 31 default networks ran out. Agreed:
tubd gives each tub network a /26 from a range of its own and moves existing
tubs at upgrade, one at a time; networks left show in instance info with a
`networks.low` alert (0.45). And `import <zip>` in the CLI, with deploy noting
that data stays behind, since deploys stay code only (CLI 0.36).

### Design system in Settings (Braven, 2026-12-11)

"A design system is an option in Settings the owner sets up with their agent
when they want; never part of onboarding." Done in 0.46 (CLI 0.37): colours
for light, dark or both, fonts, corners and the owner's notes; agents read it
in the guide's `ui` topic and copy it with `design --css`; the owner sets it
in Settings or asks their agent (`design set`). See docs/design.md.
Braven, 2026-12-12: agents may change it to what the owner likes, unasked
(0.46.2).

### Browser checks: `shebang-tubs browse` (Braven, 2026-12-12)

Approved as the next item after test logins. Done in 0.47 (CLI 0.38): tubd
opens a tub's pages in a throwaway headless Chrome on the tub's network, at
390 and 1280 px, optionally signed in as a test user, and lists what to fix.
Named `browse` because `check <tub>` already asks GitHub for a new commit.
See docs/design.md.

### Shared keys (Braven's "keys vault", 2026-12-12)

Approved with "go ahead" after browse. Done in 0.48 (CLI 0.39): the owner
or an agent keeps a key once on the instance (`keys set`, Settings › Shared
keys); every tub whose tub.yaml `needs` names it gets it in .env, and
replacing it replaces it everywhere it was. It is the "shared values across
tubs" item of the Coolify list. See docs/design.md.

### Email for apps, outbound (2026-12-12)

tubd 0.48.1: `shebang: [email]` gives a tub `SHEBANG_EMAIL_URL`; services
PR #18 adds `POST /v1/email` (app key, Resend, one sender shown as "<name>
via shebang", 100 recipients a day free). Live since services 0.9.0 on
shebang-sg1 (2026-12-12), sending from `default@mail.shebang.pro`, a domain
verified in Resend on its own; Resend accepted a real test send. tubd 0.48.2 moves Email
out of "Coming soon" into the beta list with its limits, and adds it to the
usage list. Receiving email is dropped (Braven, 2026-12-12): not built and
not listed.

## Shared volumes: the shape (spike, 2026-12-10)

A tub reaches the mesh only through its sidecar (the main service shares its
network namespace); the host itself is not on the mesh. So Docker's own NFS
or CIFS volume drivers, which the host kernel mounts, cannot reach another
instance. Instead each instance runs one share container, a machine on the
mesh like a tub's sidecar, and tubs get the shared files as a plain bind
mount of `.tubd/shares/<project>/<volume>` on their own host:

- `home`: the home instance's share container serves the folder over the
  mesh; on the others it mounts it (FUSE, propagated to the host with
  `rshared`). Always the same files; unreachable while the home is off.
- `sync`: each instance keeps a copy in that folder and the share containers
  keep the copies in step over the mesh. Works offline; conflicting edits
  are kept side by side; not for databases.
- `replicated`: later.

What the agent writes stays portable: an ordinary named volume in
compose.yaml, and in tub.yaml

```yaml
project: notes
shared:
  uploads: { mode: home }   # or sync; home defaults to where it was first deployed
```

Without tubs, the folder still runs with `docker compose up` and the volume
is just local. The spike's open questions: the protocol behind `home` (SFTP
or WebDAV with a FUSE client), what `sync` runs on, and how a tub on a
machine without FUSE is told so before it deploys.

## F, the plan (2026-12-13, revised the same day)

Braven: "stop im making this too complicated, lets just use s3 instead the
one that coolify alr has and then mould it to work in our case". Then:
- apps get the files **both** ways, as a mounted volume and as S3 env vars;
- the store runs on the **home** instance, not in an outside account;
- the server is **Garage**, not MinIO, because MinIO's free edition stopped
  shipping images and binaries in October 2025 and its repository is
  archived;
- a share is a disk of its own, automatically ("if a tub requires a share
  they will automatically use the disks feature").

This replaces the NFS and Syncthing plan, which is in git history (9e49056,
80ad148). There is no separate `sync` mode any more: the later
`replicated` mode becomes more Garage nodes, one on each instance.

**The shape.**

- **The store.** A project with a shared volume gets one system tub,
  `<project>-s3`, on its home instance. The home is the first instance to
  deploy a part that uses a shared volume, and the mesh head settles a race
  between two. The tub runs Garage with one node. Because it is a tub, it
  gets what tubs already have:
  - its data on a disk of its own (btrfs subvolume or sparse ext4);
  - a mesh machine that the parts reach by name, as `http://<project>-s3:3900`;
  - a place on the project page, health, logs and alerts.
- **Buckets and keys.** The project has one bucket, named after the project.
  Each shared volume is a folder in it. Garage makes one key for the project,
  allowed only on that bucket. The mesh head keeps the key, so the project's
  other instances can fetch it. Only machines in the project can read it,
  using their own tokens.
- **As a mounted volume.** Compose keeps an ordinary named volume. tubd's
  override switches it to the rclone Docker volume plugin (`driver: rclone`,
  S3, `vfs-cache-mode full`), pointed at the bucket's folder. tubd installs
  the plugin the first time it needs it. The plugin runs on the host's
  network, and the host isn't on the mesh, so it connects to a port on
  127.0.0.1:
  - on the home, a port the store tub publishes to loopback only;
  - elsewhere, a port that the instance's one gateway machine forwards over
    the mesh to the store.
- **As S3.** Each part also gets `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and `S3_FORCE_PATH_STYLE`, plus
  the matching `AWS_*` names. A volume's folder is the volume's name.
- **tub.yaml.** Unchanged from the spike:
  `shared: { uploads: {} }` under `project:`. Without tubs the folder still
  runs with `docker compose up`, and the volume is just local.

**F0, the lab (Braven: "help me test the performance of running the mount
over mesh").** Throwaway, on testtub's mesh head: a Garage node behind one
mesh machine, and a forwarder machine.

- **What runs:** fio and a small-file workload through the rclone plugin,
  compared across:
  - local disk;
  - Garage over loopback, which is what the home gets;
  - Garage over the mesh;
  - the mesh with 20 ms and with 80 ms added;
  - S3 straight from a container on the mesh, which is what an app using
    the env vars gets.
- **What else it measures:** how long a file written on one instance takes
  to show on another, since rclone caches directory listings.
- **The verdict** sets the mount options and goes in design.md.

**F0 result (2026-12-13), VERIFIED.** Everything ran on one host. The
20 ms and 80 ms rows add round-trip time to the WireGuard link with netem.
"Everywhere" is how long until the bucket holds every byte, which is when
another instance sees the files. The app's own writes go to rclone's local
cache and return sooner.

| Path | 2000 × 8 KiB, everywhere | `ls -lR` cold | 2000 small read cold | 1 GiB, everywhere |
|---|---|---|---|---|
| Local disk | 4.2 s | 0.6 s | 0.9 s | 3.1 s |
| Mesh + 20 ms, rclone defaults | 21 min | 31 s | 33 s | 16 s |
| Mesh + 20 ms, tuned | 9.5 s | 1.3 s | 1.6 s | 15.8 s |
| Mesh + 80 ms, tuned | 13.7 s | 3.2 s | 1.6 s | 25 s |

- **The tuned settings.** These are the defaults F2 writes:
  - per volume: `vfs-cache-mode=full`, `vfs-write-back=1s`,
    `dir-cache-time=30s`, `no-modtime`, `vfs-fast-fingerprint`,
    `s3-no-head`, `s3-no-check-bucket`;
  - on the plugin itself, as global flags (they are refused per volume):
    `--transfers=32 --checkers=32 --use-server-modtime`.
- **S3 from the app** (the env vars) moved about 80 MB/s each way over the
  mesh, with or without 20 ms added.
- **A file written on one instance showed up on another** within 0.4 to
  1.6 s.
- **Ubuntu 25.04 blocks the plugin's mount** until fusermount3 is allowed
  `dac_override`. Its AppArmor profile denies that, and the mount fails with
  "bad mount point: Permission denied". The fix is one line,
  `capability dac_override,`, in `/etc/apparmor.d/local/fusermount3`, then
  reloading the profile. The lab host has it now. tubd must check for this
  and set it up when it installs the plugin.
- **The plugin silently falls back.** When it refuses an option, the volume
  is never made, and `docker run -v name:/x` quietly creates a local volume
  in its place. tubd must check the volume's driver before it starts a part.

**Then:**

- **F1, the head:** per-project share records (the home, the store's
  machine, the key) and the claim race. Tested in the style of the projects
  tests.
- **F2, tubd:**
  - `shared:` parse and lint;
  - the system store tub, the Garage bucket and key, and installing the
    plugin;
  - the override's rclone volume and the env vars;
  - the gateway machine on non-home instances;
  - a deploy check that refuses when the home is offline;
  - `GET /v1/shares` and the CLI `shares`;
  - `share delete`, which is refused while a part still uses the share;
  - the guide.
  Released as tubd 0.51.0.
- **F3, the dashboard:** shares on the project page and map, and an alert
  when a share is unreachable.
- **F4, `scripts/shares-lab.sh`:** two instances. A file written on each is
  read on the other, through both the mount and S3. With the home stopped,
  the deploy is refused with a message naming the home. An instance with no
  part in the project can't read the bucket. Done when it reports 0 failures.

**Archived (2026-12-13, Braven).** Removed from main in tubd 0.53.0 and CLI 0.42.0: "it's better for the agent creating the tub to figure it out, the mesh already creates a network between tubs that can facilitate data transfer." The S3 setup had too many moving parts (store tub, gateway tub, host volume plugin, FUSE, an AppArmor change). The code stays at tag `archive/shared-volumes` (6821f7d) and branch `feat/shared-volumes`; what follows is the record as built.

**As built (2026-12-13, Braven: "start"), tubd 0.51.1 on testtub.**
Merged into main as tubd 0.52.0, which adds main's choice of main domain (PR #9) to 0.51.1.

- F1 in `mesh/`: share records on the head, `role: gateway` for machines
  that read the share but are no part (`mesh/test/hub.test.ts`, shares).
- F2 in `tubd/src/shares.ts` and the store; F3 the project page's Shared
  files panel, the tile's warning and the `share.unreachable` alert. See
  docs/design.md, "Shared volumes (0.51)".
- Found on testtub: `busy()` is one lock for the instance, so making the
  store or gateway from inside a part's deploy waited on itself forever.
  The shares step now runs inside the deploy's lock with unlocked internals
  (`deployStaged`, `setMeshNow`, `removeOneNow`) and reads the state again
  afterwards; it also runs before ports are handed out. 0.51.0 had the
  deadlock and was only ever on testtub; 0.51.1 is the fix (tags are never
  overwritten).
- The deploy log of a first part on the home shows the cost of not knowing
  the home yet: a gateway made to ask the head (about 7 s), then the store
  (8 s), then the gateway dropped.

- F4, `scripts/shares-lab.sh` on testtub and a throwaway second instance
  (officetub): **24 checks, 0 failed** (2026-12-13), VERIFIED. Files cross
  both ways through the mount and through S3; an outsider machine is
  refused the share; with the store stopped the second instance's redeploy
  is refused naming testtub; deleting a part keeps its files; the store
  refuses a plain delete; both instances end with no shares. The
  `share.unreachable` alert is unit-tested only.

**Production.** shebang's own hub needs E's `mesh/` changes in a services
release, after Braven confirms (F1's were removed with the rest of F).

The earlier phases 3 to 5 below wait on what the benchmark shows; multiple
servers is now E.

---

# tubd after 0.36: monitoring, Coolify's layout, Coolify's features

Braven, 2026-12-07: "go with 1 [monitoring and alerts], and the tubs should
have feature parity with coolify as well, please rework the ui to incorporate
both coolify layouts and tubs color and themes." Parity scope: everything
Coolify has, including image scanning, team members and multiple servers. On a
tub's page the sidebar becomes the tub's menu, as in Coolify.

Develop and test on testtub (`testtub-tubd-1`, 127.0.0.1:7071,
testtub.bravenchiam.com; it moved from ocrelo.com on 2026-12-13). Braven's own instance (port 7070, 0.24.0) stays as it is.
Coolify is reference only: read its code through the GitHub API, never run it,
never copy its look (colours, Geist, purple).

## Phases, in order

Each phase is its own branch and PR, released to testtub when it lands.

### 1. Monitoring and alerts (0.37.1, on testtub)

Cloudflare token expiry is not in expiry.soon yet (see the decision log); a
dead token still shows as tunnel.down.

- [x] Metrics history: CPU, memory (and its limit), network per tub, and
      CPU, memory, load and disk for the machine, every 30 s, 7 days, in
      SQLite (`.tubd/metrics.db`). Replaces the 2-hour in-memory sampler.
      Actions `metrics.get` and `tub.metrics` with ranges 5m to 7d.
- [x] Alerts: `tub.oom` (Docker's oom event), `tub.memory` (above the limit's
      threshold for 5 minutes), `snapshot.missing` (none in N hours),
      `tunnel.down` (a connector or the relay stopped), `expiry.soon`
      (GitHub token, Cloudflare token, agent keys with an expiry), each with
      settings in alerts.set.
- [x] Automatic image clean-up above a disk threshold (tubs' own images only).
- [x] Optional expiry on agent keys.
- [x] Dashboard: Metrics for a tub and for the machine (range picker, live
      toggle, CPU and memory charts).

Done when, on testtub: `tub.metrics range=7d` returns points from before a
tubd restart; an out-of-memory container sends `tub.oom` to a webhook within
a minute; stopping a tunnel connector sends `tunnel.down`; unit tests cover
memory pressure, missing snapshots, expiry and clean-up with a fake clock; npm
test, the Docker tests and the screenshot run are clean.

### 2. Coolify's layout, tubs' look (0.38)

Not done here: the open item in a tub's menu does not list its in-page
sections yet (each section is one page; Coolify's sub-pages map to them).

- [x] Shell: a 14rem left sidebar (folds to icons, a sheet from the right
      on phones) with Workspace, Infrastructure and Manage groups and Search
      (Ctrl+K) on top; a 48px top bar with breadcrumb (instance / Tubs / tub
      with a switcher), the tub's state, the deploy indicator and its split
      action button (Start, Resume, Redeploy for a GitHub tub or Restart;
      the menu holds Update code, Restart, Pause, Stop, the web, Star,
      Export, Delete). Build without cache comes with phase 3.
- [x] A tub's page: the sidebar becomes the tub's menu, Coolify's groups:
      Settings, Observe and troubleshoot, Deploy, Automation, Operations,
      and a Danger zone at the foot. Settings takes the sidebar over too.
- [x] Dashboard: starred tubs (the `starred` tag), the panels, and deploys
      under way with the latest changes in a right column. Tubs as cards or
      a table. Monitoring: KPI tiles, the week's charts, busiest tubs.
- [x] Tubs' colour tokens, Archivo, scarlet only for the mark and danger,
      receipts and empty states stay.

Done when every screen in test/ui/screens.ts renders in the new shell on
desktop and phone with no errors, the parity test passes, and Braven has
looked at it on testtub.

### 2b. Traffic analytics, Coolify's way, merged with the tag (0.39, on testtub)

Braven: "switch to coolify's way of handling analytics", then "use coolify's
way if the tub does not support adding scrips for analytics", and "Caddy in
front of all".

- [x] tubd's Caddy in front of every tunnel and tubs.dev address (plain HTTP
      on :8080, edge network only; the dashboard stays straight). JSON access
      log in `.tubd/caddy/logs`; if Caddy can't start, addresses go to the
      tubs straight. Direct addresses share the same Caddy.
- [x] `.tubd/traffic.db`: requests, pages served, visitors, data, 2xx-5xx,
      p50/p95/p99, paths, statuses, bots and AI agents, referrers,
      countries, devices; hourly, 90 days; no addresses kept.
- [x] Merged report: visitor figures from the tag where it has pageviews,
      else from the requests (`basis`); the requests' figures either way.
- [x] Settings: Count every request (on by default; off takes Caddy out).
      Dashboard: a Traffic card. Actions `analytics.set {traffic}` and
      `analytics.traffic`.

Not done: per-path p95 (average instead), Coolify's 395-day daily totals, an
IP mode (none is kept, so there is nothing to show), GeoIP for tubs.dev and
direct addresses, counting addresses on the owner's own proxy. The tubs.dev
path is unit-tested only: testtub has no tub on tubs.dev.

Done when, on testtub, a request through the tunnel shows up in the tub's
report with the visitor's address hashed, the country, the referrer and the
bot named; the tag's script and beacons still reach tubd through Caddy;
turning it off takes Caddy out with the site still up.

### 2c. Every instance can be its own mesh head (0.40, on testtub)

Braven, 2026-12-10: "i want the mesh system to be bundled with tubs so the
user can make that tubs instance their own tubs mesh head system ... let the
users host their own". His answers: bundle shebang's hub (not Headscale);
off until the owner turns it on, then "run my own head" or "join a head"
(shebang's or another instance's); one shared package, not a copy.

- [x] M1. `mesh/` at the repository's top level, the one source of the hub:
      control (`hub.ts`, `hub-render.ts`, the routes, the join and assist
      scripts and page), the agent and its Dockerfile, and the Go client.
      Its seams: a state store (`view`, `update`), an account (`{sub}`),
      suspension, a SQLite handle for flows. shebang-services keeps a
      vendored copy (synced by a script, its source commit recorded) and its
      own adapter; its hub tests and hub-lab pass unchanged.
- [x] M2. tubd runs a head: the control side in tubd (`.tubd/mesh-head`),
      the agent as `tubd-<id>-hub` (NET_ADMIN, its own UDP port, default
      51820), machines' routes (`/hub/v1/*`, `/j/:code`, `/hub/dl/*`,
      assist) on tubd's port and on the dashboard's public address.
- [x] M3. Client builds in tubd's image (Go stage, six systems), served at
      `/hub/dl`; the tubs' sidecar image uses them rather than services'.
- [x] M4. Settings › Mesh: off, run my own head (endpoint host and UDP
      port), or join a head (its address and a join code with several uses).
      Tubs join through locally made codes or that code. `TUBD_MESH=hub`
      keeps meaning shebang's hub. Tubs on the same host as their head use
      the agent's address on `tubd-mesh`, not a hairpin through the router.
- [x] M5. Dashboard and actions: machines, networks, rules, join codes with
      their commands, flows. Every one an action (the parity test).
- [x] M6. testtub on its own head: two tubs reach each other by name, a
      machine outside the host joins with a code over UDP, a second
      throwaway instance joins testtub's head. Braven's instance and
      shebang's hub are not touched.

As built (2026-12-10): tubs on the head's host meet it over its own
network `tubd-<id>-head`, not `tubd-mesh` (M4); "off" is the mesh switch,
not a head choice, so the choices are shebang's hub, this instance or
another head. Flows and traffic are actions (`mesh.head.flows`,
`mesh.head.traffic`) without a screen yet (M5). M6 checked with
`scripts/mesh-head-lab.sh` on testtub (UDP 51821) and a throwaway
`meshlab2`: 7 checks pass; with a wrong prefix 4 fail. Switching testtub
removed its six machines from shebang's hub.

Not planned for 0.40: the live map and assist sessions in tubd's dashboard
(the routes work; the screens come later), moving instances already on
shebang's hub automatically.

Done when M6 holds on testtub, `mesh/`'s tests pass in both repos, and the
lab test (an outside machine joining a tubd head) passes from a clean
checkout.

## The Coolify-parity backlog, run (Braven, 2026-12-13: "Do 3")

Phases 3, 4 and 5 below, written at 0.37 and still unbuilt at 0.53 (checked
in the code: shared values shipped as shared keys; snapshots keep by count
and size, not age; alerts go to a webhook or ntfy only).

**Done, checkably.** Every item is an action in the registry (so the API,
CLI and MCP get it, and the parity test holds), has unit tests, and has a
live check on testtub recorded here with its result. `npm test`, both
typechecks, the CLI tests and the screenshot run are clean at each PR. A
verdict per item is VERIFIED, NOT VERIFIED or INCONCLUSIVE.

**Units and order** (riskiest first; one branch and PR per group, testtub
upgraded per PR after a backup; decision trail in
`.plan/decisions-coolify-parity.tsv`):

1. **Front door** (touches every public route): a password in front of a
   tub, maintenance mode, www and apex redirects. All three live in tubd's
   edge Caddy, which today runs only with traffic analytics; a route with
   any of them goes through Caddy even when analytics is off.
2. **Deploys:** build without cache; required env keys in tub.yaml (deploy
   refuses, naming the missing ones); a deploy webhook per tub for CI;
   private registry logins used for pulls and builds.
3. **Data and limits:** database export and restore for Postgres, MySQL or
   MariaDB and Mongo services; snapshots kept by age; per-container limits
   when there are no systemd slices; a size cap on btrfs disks (qgroups).
4. **Alerts and terminal:** Discord, Telegram, Pushover and email channels;
   terminal session caps (concurrent and idle).
**Results.**

- 1, front door: tubd 0.54.0, CLI 0.43.0 (a936330). On testtub with a
  throwaway tub at gatecheck.bravenchiam.com, VERIFIED: 401 without or
  with a wrong password and 200 with it; the maintenance page is a 503
  with the message and Retry-After, while the LAN port still answers;
  with analytics off Caddy starts for the password and goes with it; no
  plaintext password in state.json or the activity log. Fail-closed
  (Caddy down drops the address) is unit-tested only. www and apex
  redirects moved to their own unit: tubs has no apex addresses yet, so
  they need apex support first.
- 2, deploys: tubd 0.55.3, CLI 0.44.0 (8399c64..8c21463). On testtub,
  VERIFIED: a required key refuses a first deploy naming it, with no tub
  or image made, and `deploy --add-env` fills it; a redeploy keeps the
  build cache and `--no-cache` rebuilds (the page's build-time bytes
  changed); the deploy hook answers 401 for no, wrong or another tub's
  token, 202 at once and 200 with `?wait=1`, also through the public
  dashboard address; a private image on a password-protected registry
  fails to pull without a login, a wrong password is refused and nothing
  kept, the right one is kept at mode 600 and the deploy then pulls; the
  login survives tubd's container being made again (a redeploy pulled the
  private image). No token or password in state.json, the activity log or
  any output. Two bugs found live and fixed: redeploy pulled tubd's own
  mesh sidecar image (0.55.2), and a deploy dropped the tub's password,
  maintenance page and hook, which had been true since 0.54.0 (0.55.3; a
  test now checks every record field is carried). No dashboard controls
  yet for redeploy, the hook or registries: agents and the CLI have them.

5. **Checkpoint with Braven** before phase 4: team members change who can
   sign in (a one-way door for the auth model), and multiple servers needs
   its shape chosen. Trivy scanning can go ahead without it.

### 3. Coolify's features, workflow (0.41)

Build without cache; required env keys; shared values across tubs; database
export and restore helpers; snapshots kept by age; password or sign-in in
front of a tub; alert channels Discord, Telegram, Pushover and email; a deploy
webhook per tub for CI; maintenance mode; www and apex redirects; private
registry logins; per-container limits without slices; a btrfs size cap;
terminal session caps.

### 4. Security scanning and team members (0.42)

Image scanning with Trivy (per tub, nightly, a Security page); more people
than the owner, with roles, beside the agents.

### 5. Multiple servers (0.43)

One dashboard for tubd instances on several machines over the mesh.

## How each unit is checked

Unit tests with fakes for clocks and Docker; a Docker test for anything that
touches Docker; screenshots for anything visible; the parity test for every
new action. Decisions: `.plan/decisions-agent-parity.tsv` (one row each).

### Backend checks, 2026-12-14

Unit 3, tubd 0.56.0 and CLI 0.45.0. VERIFIED locally with Docker:
database-docker.ts restored a deleted row or document on Postgres 17,
MySQL 8.4, MariaDB 11 and Mongo 7. limits-docker.ts checked pids on both
containers. disk-docker.ts set a 64 MiB qgroup and restored a snapshot.
The age test retains the newest backup. NOT VERIFIED on testtub.

Unit 4, tubd 0.57.0 and CLI 0.46.0. VERIFIED locally with mocked
delivery for Discord, Telegram, Pushover and Resend. Verified terminal
concurrency over a WebSocket and input-only expiry with a fake clock.
External delivery and testtub NOT VERIFIED.

Image scanning, tubd 0.58.0 and CLI 0.47.0. VERIFIED locally with
scan-docker.ts on a disposable Alpine container. Per-tub nightly scans
are opt-in, after 02:00 UTC. A scheduled overnight run is NOT VERIFIED.

Redirects, tubd 0.59.0 and CLI 0.48.0. VERIFIED with real Docker and
Caddy using simulated Cloudflare. Both 308 directions kept /a?b=2. Unit
checks keep existing apex TXT records and reject conflicting A records.
Live DNS is NOT VERIFIED. See docs/backend-integration.md for the UI.

Follow-up checks on the complete backend stack. 397 tubd tests and 53
CLI tests pass. Both TypeScript projects pass. The real database fixture
also checks authenticated MongoDB with an apostrophe in its password.
After restoring the btrfs snapshot, a 72 MiB write to the 64 MiB disk
failed with quota exceeded. The CLI rejects an existing export destination.
The scheduler test advances a clock across two days and checks that even
a failed attempt counts for that day.

### Mesh opt-in, equal owners and central worker management (2026-12-14)

Braven chose equal owners and one controller with workers. New tubs stay
off the mesh unless explicitly selected. Legacy membership had no record
of why a tub joined, so an upgrade keeps active memberships.

Verified locally with auth, mobile, API and CLI tests. Legacy numeric
session expiries migrate. Another owner can administer the team. Removing
one revokes their sessions and phone access and preserves other owners.
The last owner cannot be removed. The authentication Docker suite passed.

The controller test runs two HTTP handlers on separate state directories
with the worker mesh address mapped to loopback. Verified pairing, Docker
deployment to the worker, inventory, no mesh sidecar even with the instance
switch enabled, stop, start and detachment without deleting workloads.
Unit tests cover pairing expiry, incorrect credentials, restarts, remote
revocation and one offline worker alongside an online one. Live cross-host
reachability and the dashboard are not verified. No live accounts or
testtub state changed. See docs/backend-integration.md.
