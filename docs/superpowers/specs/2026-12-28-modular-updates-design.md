# Updates in parts: patches and releases

Braven reviewed this on 2026-12-28 and settled when updates run: Instant patches, and the hours circle for the rest. Stage 1 is built and merged, and nightlies publish themselves.

## Changes proposed with stage 2
Found while planning stage 2, on 2026-12-29. Where they differ from the text below, these win once Braven approves them.
- **The list grows without a new format.** An instance ignores a part it doesn't know, takes a missing part as "not in this list", and holds back only the part whose `needs` can't be met. Today it refuses the whole list for the last two. No updater reads these lists yet, so the reader is relaxed and the format stays 1.
- **The core brings the parts that arrive with it.** When a new core `needs` a part this core doesn't know, that doesn't hold the core back: the new one fetches it when it starts.
- **Release parts wait the way stage 1 built it.** An update installs all its parts at once. The containers that would drop a tub stay on the old version, and restarting them is the release. If the core needs one of them to be newer, the whole update is a release.
- **`addresses` versions stay in the core's source.** They can only change together with the core, so the list's copy of them decides nothing.
- **Several machines get a plan of their own, 2b.** After stage 2 each machine updates itself, and its owner approves it there. Approving once on the leader comes with 2b.
- **The countdown, Postpone and Cancel start with stage 2,** in tubd and as a line in Settings. Stage 3 puts them on every open page and adds the loading screen.
- **Built-in modules** have no version of their own (`2026-12-29-modules-design.md`). A changed module is a changed core.

## Why
Updating Tubs should be quick and light. A one-line dashboard fix today means a new 604 MB image and a restarted core, and nothing says beforehand whether apps will go down. An update should replace only what changed, restart only what must restart, and say so first.

Of 178 code changes between 1 and 28 December 2026, 49 touched only the dashboard and 2 touched the mesh gateway image. Most updates can be small and harmless.

## Braven's decisions
- Tubs is updated in parts, like modules. Braven picks which parts an update contains, and only those are replaced.
- Only what needs to restart restarts.
- There are two kinds. A **patch** restarts no tub. A **release** restarts some or all of them. Any effect on a tub's uptime makes it a release.
- With Instant patches on, a patch installs as soon as it is out, at any hour. With it off, patches install in the automatic update hours, or when someone presses Update.
- The hours circle is for releases, and for patches while Instant patches is off.
- A warning shows before an update begins, and it can be postponed or cancelled.
- A nice loading screen shows while Tubs updates. When it reconnects, people are back where they were.
- One update is a list of parts (approach 1 below).
- Tub traffic that passes through tubd moves to a container of its own, so core updates stay patches.
- Nightly builds publish themselves each night, with a signing key of their own. Only Braven holds the stable key.

Everything else in this document is a proposal.

## Goals
- A dashboard fix reaches an instance as a few megabytes, with no restart.
- The owner always knows before it starts which tubs will restart.
- A failed update puts the previous version back without anyone's help.
- Setting up updates takes no work on the host.

## Not in scope
- Updating the owner's own apps, or the images their tubs use.
- Tubs Desktop. It brings its own core and replaces it itself (`desktop/src/local-node.mjs`). An instance it runs offers no updates of its own.
- Instances built from source, such as `testtub`. They say "Built from source" and are updated as now.
- Pools of stateless services (`ops/tick.mjs`). That runner keeps its backups, scaling and pool updates.
- Choosing parts on an instance. Owners take an update whole, apart from the release parts that wait for them.

## What would make this a failure
- A patch that restarts a tub.
- An update that leaves an instance needing the command line.
- A warning so frequent that people stop reading it.

## Approaches
1. **One update made of parts. Chosen.** One version number and one signed list. Each instance fetches and replaces only the parts that differ. Few combinations exist, so each can be tested.
2. One image, with the kind worked out from what changed inside it. Least work, but every fix still downloads the whole image and restarts the core.
3. A version and schedule for every part. Most flexible, but every combination of versions would need testing.

## The parts

| Part | Holds | Replacing it | Kind |
|---|---|---|---|
| `dashboard` | `tubd/web` | tubd serves the new files. No restart. | Patch |
| `core` | the `tubd` image | tubd restarts. The dashboard, API, CDN and `/_shebang/` analytics stop briefly. | Patch |
| `forwarder` | new: carries tub traffic that passes through tubd today | Those addresses drop briefly | Release for the tubs behind it, patch if there are none |
| `addresses` | Caddy, cloudflared and frpc versions | New connectors start | Patch if the new one runs before the old one stops, else a release for the tubs behind it |
| `sites` | the workerd runtime | The shared sites container restarts | Release for the shared sites |
| `gateway` | the mesh gateway and its client | The gateway and each mesh tub's `tubd-mesh` restart, and the app with it | Release for the running tubs on it |
| `head` | the mesh head's agent | The instance's own mesh head restarts | Release for the tubs that use it, here or on other machines. Patch if there are none |
| `relay` | the private relay's broker, frps, frpc and coturn (`relay/setup.ts`) | Shared addresses, MQTT and TURN drop | Release for the tubs using it. Only where the owner runs a relay |

- **The kind is worked out on each instance,** from the parts that differ and the tubs running there. With no tub on the mesh, a new gateway is a patch. So one version can be a patch on one machine and a release on another, and announcements and version numbers never say which it is.
- **The core counts as a patch** even though the CDN stops while it restarts, because the tubs stay up. Tubs whose files come from the CDN miss them for those seconds.
- **The forwarder** takes over two kinds of address that tubd carries itself: a worker's tub published through the leader (`fleet-tunnel.ts`), and an address shared through a friend's relay (`relay/forward.ts`). It runs only on instances that use either, on both ends of a fleet connection. tubd still decides who may connect and hands it the routes. While tubd is down it keeps the routes and connections it has, accepts visitors on them, and reconnects a dropped link, but takes no new routes. When tubd returns, it applies anything revoked in between. Moving to it drops those addresses once, so that update is a release for them. Until an instance has it, a core update there is a release for the tubs affected.
- **Files the core reads from `tubd/web`** belong to both parts: `services-terms.js`, which records what the owner agreed to, and the styles and images `remote-ui.ts` copies. Changing one always includes the core.
- **Cloudflare Tunnel** accepts two connectors at once, so it can overlap. Caddy holding ports 80 and 443, and frpc holding its names, can't be assumed to. Treat them as releases unless a test shows no dropped requests.
- **A stopped or paused tub** is not restarted and doesn't make an update a release. It gets the new part when it next starts.
- **A site with a runtime of its own** keeps the version in its compose file until it is deployed again, as now.
- **The core stops carrying** the other parts: workerd is 161 MB and the mesh clients 62 MB of its image. Version constants such as `CADDY_IMAGE` and `SITES_IMAGE` become the defaults for a first install, and the installed list decides after that.

## The core must not restart tubs by itself
Today it does. When tubd starts and the gateway image has changed, `refreshHubSidecars` recreates every running mesh tub. `moveNetworks` can do the same for network changes. Under this design a tub restart caused by a new version is never done at startup. It becomes waiting release work, shown to the owner like any other. Source-built instances show it in Settings too, as "Restart 6 tubs to finish", since they have no update to carry it. Finishing a restart that was already approved and got interrupted is still allowed.

## An update
- **The signed list** names the version, channel, expiry and every part, each with its content hash, size and download address, and the oldest version of other parts it `needs`. It extends today's `tubd.json` and keeps its Ed25519 signature. The public key ships in the core.
- **Every list is complete.** Unchanged parts keep their hash and download address, so an instance can skip versions and fetch only what differs.
- **Making one:** `ops/build-release.mjs` builds from a clean commit and includes every changed part. `--parts dashboard,core` picks some, and the rest stay as last published. The tests run against exactly the combination being published, and a part whose `needs` aren't met stops the build.
- **Stable is never published by a merge.** Braven publishes it.
- **Downloads** come from GitHub Releases, since the repository is public. The announcements feed stays informational. Images are built for amd64 and arm64.
- **The stable signing key** is made in stage 1. Braven keeps the private half, off every instance and out of GitHub.
- **An expired list** installs nothing, and isn't shown as an error. What is installed keeps working. Stable lists last 90 days instead of 30.
- **Nightly** is built by a GitHub Actions job each night, only when `main` has changed and the checks and the lab pass. It signs with a nightly key held as a secret that only that job, on `main`, can read. An instance accepts that key for the nightly channel only, so it can never sign a stable update. If it leaks, a stable update replaces it. Nightly lists last 14 days instead of 3, so a quiet week doesn't expire them. The job signs a fresh list when the current one is halfway there and nothing has changed.
- **One build with everything inside** stays available for source builds and Tubs Desktop, which take workerd and the mesh client from the core image.
- **Mixed updates:** patch parts install when a patch would, and release parts when a release would. If a patch part needs a waiting one, it waits too. The version reads "0.69.0" with "Mesh gateway waiting" until both are in.

## The updater
- **Built in.** tubd checks the feed every five minutes, asking only whether it changed, and downloads and verifies parts ahead of time. For anything but `dashboard`, it starts a short-lived helper container from the core image already on the machine. The helper has the Docker socket and the state folder, and outlives tubd being replaced. It keeps a journal, so a crash or power cut resumes or rolls back.
- **It reuses** the verification, health check, journal and rollback in `ops/releases.mjs`, which is moved rather than written twice. The `daemons` section of the host runner is retired.
- **Replacing the core:** the helper makes a new container with the same settings, name, networks, mounts and Compose labels, changing only the image. It keeps the old container, stopped, until the new one is healthy with the right version and instance id.
- **State:** the small state files in `.tubd` are copied first, and put back only by an automatic rollback, before anyone can use the new core. Tubs' data is never touched. State gets a format number, and a new core keeps writing what the previous version can read. When a version can't, going back to before it is not offered. A core refuses to start on a format it doesn't know, and says which version to use.
- **Going back by hand** keeps today's state, so nothing added since is lost.
- **`docker compose up` by hand** with an old compose file could bring an old core back. `compose.yaml` and `setup/` therefore take the image from the instance's `.env`, which the helper keeps current when it can find it. Otherwise the Updates section says which line to change.
- **Several machines:** the owner approves once, on the leader, as now, and the list names the affected tubs on every machine. Each machine runs its own updater, one at a time, with the leader last. A machine that is offline, source-built, run by Desktop or on another channel doesn't hold the leader back for more than a day, unless a part's `needs` say the leader can't go first.
- **Waiting for work:** an update starts only when no deploy, build, snapshot, restore, export, import or upload is running. New ones wait once the countdown ends. An update that is due says what it is waiting for.
- **Rolling back:** a failed health check restores the previous parts by itself and doesn't try that version again by itself. Going back by hand stays in Details and history, for the parts of the last update.
- **Proof:** the updater compares every tub container's start time before and after. If a patch restarted one, history says so and Instant patches turns off.

## When it happens
There are two settings. Both are off until the owner turns them on, and Update always works.

| Automatic updates (the hours circle) | Instant patches | A patch installs | A release installs |
|---|---|---|---|
| On | On | as soon as it is found | in the hours |
| On | Off | in the hours | in the hours |
| Off | On | as soon as it is found | when the owner presses Update |
| Off | Off | when the owner presses Update | when the owner presses Update |

- **"As soon as it is found"** still means after the warning and any running work.
- **Turning on Automatic updates** says that tubs may restart in those hours. Before a release the owner can always see which tubs, and pick Now, Tonight or Later.
- **Tonight** means the next time the hours come round, or 02:00 to 04:00 if none were ever picked.
- **The warning** counts down 60 seconds on every open dashboard. If no dashboard has been open in the last minute, an update that is due starts without one.
- **Postpone** offers 1 hour, Tonight and Tomorrow. **Cancel** skips that version until the owner installs it by hand or a newer one arrives. Only the owner can do either. Others see the countdown.
- **A postponed or cancelled patch** isn't mentioned again before its time.
- **The countdown runs in tubd,** so every open tab agrees and closing one changes nothing.

## What people see
Words here are drafts. Astra (`gpt-6.3-astra`) writes the final ones. The look of the loading screen is settled with Braven in a mockup before it is built.

```
A patch is about to start              A release is ready

 Updating in 48s                        Release 0.70
 The dashboard will be back shortly.    3 tubs will restart
 Your tubs stay up.                     [notes] [shop] [chat]

 Cancel   Postpone   Update now         Later   Tonight   Update now
```

- **Dashboard only:** no loading screen. After the countdown, the page refreshes in place.
- **Loading screen:** it is already in the page, since tubd can't serve it while it is down. It covers the page with Tubbie at sea and one line for what is happening now. In a release, the affected tubs' icons light up one by one as they come back.
- **It never says Offline or Failed first.** After two minutes it says it is taking longer than usual and keeps trying. A proxy's 502 counts as still updating.
- **It ends** when the new core answers and, in a release, when the affected tubs are healthy or two more minutes have passed. A tub that isn't back is named, with a link to it.
- **Back where they were:** the same page, section, scroll position, open folds and typed text. The text is kept in that tab's `sessionStorage` and removed once restored. Passwords, tokens and `.env` values are never kept, so the warning says when a page holds unsaved secrets. An open terminal reconnects as a new session, and the warning says it will close.
- **After a failure:** people return the same way, with "The update didn't finish. You're back on 0.68."
- **Settings › Updates** keeps the two channels as day and night. "Release channel" becomes "Update channel", because a release now means something else. Dialogs, history, the API's descriptions and the docs follow.
- **Every update in history** has its kind, its parts, and the tubs it restarted.

## Reaching existing instances
Every install today builds from source, so an instance needs one last update by hand to move to published images and get the updater. After it, everything happens in the dashboard. `setup/install.mjs` installs the published images from then on, and building from source stays as a choice. Braven's own instance is moved only when he asks, and then follows the switch like any other.

## Order of work
Each stage ships and is useful alone.
1. **Parts:** split the image, stop the startup restarts, and build and sign lists, with the nightly job.
2. **Updater:** the helper, kinds, waiting, rollback, and Settings, for one machine. Then 2b, several machines.
3. **Dashboard:** the warning, the loading screen and returning to place.
4. **Forwarder:** last, because everything before it works without it. Instant patches just run less often on the instances it is for.

## Checks
- The forwarder keeps serving while tubd is stopped, and drops a revoked address as soon as tubd is back.
- An update signed with the nightly key is refused on the stable channel.
- Unit tests for the kind of every part with and without affected tubs, mixed updates, `needs`, skipped versions, postponing, cancelling and expiry.
- A lab on real Docker, extending `ops/upgrade-docker.mjs`, with a plain tub, a mesh tub, a shared site, public addresses, a tub published through a leader and one shared through a relay. Requests run against each throughout. It fails if a patch drops a request to a tub or changes a tub's start time.
- The same lab for a broken core, a wrong signature, a full disk, and the helper killed at each step.
- Shots on desktop and phone for the countdown, postpone, release list, loading, slow, failed and waiting states. Update `DESIGN.md`, `docs/api.md` and `docs/telemetry.md`.
- `testtub` keeps its source builds, so updates are tried on a separate throwaway instance first.
- A before and after video for Braven.

## Left to the builder
File formats, names and folders, how open tabs learn of the countdown, and how the helper is started, within the rules above.
