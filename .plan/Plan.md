# tubs as the agent's companion (from 2026-12-10)

Braven, 2026-12-10: "no Bullshit" simple UI that rarely needs to be opened,
and then mostly to monitor; much less on screen. tubs is a simple companion
for your agent to build self-hosted apps. The benchmark: how well it lets an
agent one-shot a project from prompt to publicly available and usable without
being blocked, compared against Coolify. The mesh lets several tubs instances
be used together; a project spread across instances can share a volume, as
painless for the user and the agent as possible.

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
- **Shared volumes: the agent chooses**, per volume, flexibility first. Modes:
  `home` (files live on one instance, the others mount them over the mesh),
  `sync` (a copy on each, synced, works offline, not for databases), and later
  `replicated`. Default when unsaid: `home`.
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

## F, the plan (2026-12-13, Braven: "PLAN F")

**Done, checkable.** Two instances in one project, joined through a mesh
head. `scripts/shares-lab.sh` passes with 0 failures against testtub and a
throwaway second instance:

- `home`: a file one part writes is read by the part on the other instance,
  and the other way round. With the home stopped, deploying the other part is
  refused with a message that names the home; started again, it works.
- `sync`: a file written on either side shows up on the other. Edits made
  while the two are cut off meet again with both copies kept, and a sync
  volume mounted by a database image is refused before deploy.
- An instance with no parts in the project can't mount the share or read it.

Unit tests and the typecheck pass, the lab's leftovers are gone, and
design.md, the guide and this plan say what was built.

**Rigour: high.** This holds people's files. A wrong design loses data or
lets one machine read another project's files, so the riskiest unknown is
proven in a throwaway lab before anything is built on it.

**The shape, refined from the spike.** Each instance runs one share
container, a machine on the mesh named `tubd-shares-<instance>`. A shared
volume is still an ordinary named volume in compose.yaml. tubd's override
binds it the same way it binds volumes now, only to a different place:

| Where | The volume in the override |
|---|---|
| The home, or a `sync` copy | a bind of `.tubd/shares/<project>/<volume>`, a disk of its own (below) |
| Any other instance, for `home` | Docker's own `nfs` volume type: an NFS mount of `127.0.0.1:<port>` |

On a mounting instance, the share container forwards that port over the mesh
to the home's share container. The home's share container serves NFS, and
only to the share machines of instances that have parts in that project. The
hub already knows which instances those are.

This answers the spike's three questions:

- **The protocol behind `home` is NFS**, mounted by the host kernel through
  Docker's local driver, and not FUSE. The host kernel can't reach the mesh,
  but it can reach a port on loopback, and the share container does the
  rest. This needs no SYS_ADMIN, no `/dev/fuse` and no mount propagation.
  Docker mounts the share when the container starts and unmounts it when the
  container goes. The override keeps the shape it has today.
- **`sync` runs on Syncthing** inside the share container. It talks only to
  the other share machines over the mesh: discovery, relays and NAT traversal
  are off. Its conflict copies are the "kept side by side" the spike asked
  for.
- **A machine that can't mount is told before deploy.** tubd checks once
  that the kernel can mount NFS, and checks that the home is online. Either
  failure refuses the deploy with a reason, instead of a container that
  fails to start.

Fallback if F0 fails: rclone's FUSE mount in the share container, propagated
to the host with `rslave` (the spike's original shape).

**Decided, unless Braven says otherwise:**

- **Every share is a disk of its own, automatically** (Braven, 2026-12-13:
  "if a tub requires a share they will automatically use the disks
  feature"). Where the files live, which is the home for `home` and every
  instance for `sync`, `.tubd/shares/<project>/<volume>` is made a disk the
  first time a part needs it. Nobody asks for it, and it is the same disk a
  tub's data/ gets (see "Disks" in design.md): a btrfs subvolume, or a
  sparse ext4 file at `.tubd/disks/shares/<project>/<volume>.ext4` with a
  host mount unit ordered before Docker.
  - So after a reboot the files are back before the share container or any
    part starts.
  - The empty folder under the mount is immutable, so a disk that fails to
    mount makes writes fail instead of starting over on an empty folder.
    The share container also refuses to serve a share that isn't mounted,
    so other instances never see an empty home.
  - The share container sees disks made after it started through an
    `rslave` bind of `.tubd/shares`, as tubd itself does.
  - Its size is shown and can be raised as a tub's can. On btrfs it gets
    instant snapshots for later.
  - Only a machine that can't make disks, or whose owner turned them off,
    falls back to a plain folder. The deploy result says so.
  - `share delete` removes the disk too.

- **Where a share's home and members are kept: the mesh head**, as for
  projects. It is the one thing every instance in a project already shares.
  The first instance to deploy a part using a `home` volume becomes its
  home, and the head settles a race between two instances.
- **A mode clash is refused at deploy.** If one part says `home` and another
  says `sync` for the same volume, the second deploy is refused (409).
- **Deleting a tub never deletes a share.** The files stay in
  `.tubd/shares/` and are listed. They go only through an explicit
  `share delete`, and on the home that is refused while another instance
  still mounts them.
- **What doesn't change.** Without tubs the folder still runs with
  `docker compose up`, and the volume is just local. A project on one
  instance only needs no share container at all. A `shared:` volume
  requires `project:`.
- **Later, not in F:** moving a home to another instance, `replicated`, and
  shares in off-site copies.

**Units, riskiest first.** Each one is verified before the next starts.

- **F0, the lab spike (throwaway, nothing kept)**
  - Two containers on testtub's mesh head, one serving NFSv3 (rclone
    `serve nfs`, or go-nfs) and one forwarding it to loopback.
  - Docker's local driver mounts that as an `nfs` volume, and a container
    writes and reads through it.
  - Measure what happens when the home stops mid-write, comparing `hard`
    and `soft` mounts, and whether `docker stop` still returns. That picks
    the mount options.
  - The home serves from a sparse disk mounted after its share container
    started, so the `rslave` path is proven too. Unmounting that disk makes
    the share stop serving instead of serving an empty folder.
  - The same pair runs Syncthing, and a conflict appears as a side-by-side
    copy.
  - Verdict: VERIFIED, or the FUSE fallback.
- **F1, the head (`mesh/src/hub.ts`)**
  - A share machine declares its shares with its own token, as projects are
    declared: `PUT/GET /hub/v1/node/shares`.
  - The head settles homes and members, lists clashes, and gives each share
    machine its allowlist and its peers' Syncthing IDs.
  - Covered by unit tests in the style of the projects test.
- **F2, the share container**
  - A small Go daemon beside shebang-mesh in its own image.
  - It serves NFS with an allowlist per export, forwards one loopback port
    for each remote home, runs Syncthing for `sync` folders, and closes
    everything else with nftables.
  - It starts only when a remote instance needs it.
  - Covered by Go tests.
- **F3, `home` in tubd**
  - `shared:` in tub.yaml, parsed and linted. Each key must be a named
    volume in compose.yaml, the mode must be `home` or `sync`, and `home` is
    the default.
  - Shares are claimed at the head. Each share is given its disk, with
    `DiskControl` taught to make one for a share as well as a tub. The
    override writes the bind or NFS volume.
  - The deploy checks above run before deploy.
  - Agents get `GET /v1/shares` and `GET /v1/shares/:project/:volume`
    through the action registry, so the CLI (`shares`) and MCP have them
    too. `share delete` is included.
  - The guide gets a section on shared volumes.
  - Release as tubd 0.51.0, after the lab's `home` half passes.
- **F4, the dashboard**
  - The project page shows each shared volume on its home's blob, with a
    strand to each instance that mounts it.
  - The table and the tub page say where the files live and whether they
    are reachable.
  - An alert fires when a share's home goes unreachable.
  - Two screenshots.
- **F5, `sync`**
  - Syncthing folders per volume, with their state (in step, N files behind,
    conflicts) shown in `shares` and on the project page.
  - Database images are refused for `sync`.
  - Release as tubd 0.52.0, after the lab's `sync` half passes.

**Production.** shebang's own hub needs E's and F1's `mesh/` changes synced
into shebang-services and deployed. That is one services release, after
Braven confirms. Until then, shares work on instances that run their own
head. testtub.ocrelo.com still has no DNS record, so the lab joins the second
instance through a local forwarder again, as in E.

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
testtub.ocrelo.com). Braven's own instance (port 7070, 0.24.0) stays as it is.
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
