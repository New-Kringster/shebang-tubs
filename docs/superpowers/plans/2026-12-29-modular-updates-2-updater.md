# Updates in parts, stage 2: the updater

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An instance finds a new version, says which tubs it would restart, installs it when its owner's settings allow, and puts the previous version back by itself if it fails.

**Architecture:** tubd checks the signed list, downloads what differs, and works out from the running tubs whether it is a patch or a release. A dashboard-only update is served at once. For a new core, tubd starts a short-lived helper container from its own image, which swaps the tubd container through Docker's API and keeps a journal. The new core then finishes the restarts the owner agreed to, through stage 1's `Restarts`.

**Tech Stack:** Node 22.19 TypeScript without a build step, `node:test`, Docker Engine API over its socket, plain browser JavaScript.

**Spec:** `docs/superpowers/specs/2026-12-28-modular-updates-design.md`, with its section "Changes proposed with stage 2"

**Later plans:** 2b several machines, 3 the warning on every page and the loading screen, 4 the forwarder.

## Global Constraints

- No new npm dependencies. Node `>=22.19`. Start from the latest `origin/main`.
- Nothing restarts a running tub without an approval that names it. When it can't be told whether a tub is affected, it counts as affected.
- Only `tubd/src/parts/keys.ts` decides who may publish and where from. No setting, variable or argument does. The nightly key is never accepted for stable.
- An instance never installs a list, or a part, older than what it runs.
- `Instant patches` and `Automatic updates` are both off until the owner turns them on. Update always works.
- The countdown is 60 seconds. With no dashboard open in the last minute, an update that is due starts without one.
- `Tonight` is the next time the hours come round, or 02:00 to 04:00 if none were ever picked. Postpone offers 1 hour, Tonight and Tomorrow.
- Tubs' data is never touched. State files are put back only by an automatic rollback.
- Instances built from source and those run by Tubs Desktop are never offered an update.
- Words people read come from `gpt-6.3-astra`, short and plain. Read `DESIGN.md` from the latest `origin/main` before UI work.
- After each task, from `tubd/`: `npm test` and `npm run typecheck`. After changing `ops/`: `node --test ops/*.test.mjs`.
- `testtub` keeps its source builds. Updates are tried on throwaway instances in a Docker of their own. Braven's own instance (port 7070) is not touched.

## Review Focus

1. The machine loses power while no tubd container runs: the helper comes back with Docker and finishes or rolls back. (Task 5)
2. The new core starts and answers, but dies ten seconds later: the previous one returns with the state it had. (Task 5)
3. Between the owner's approval and the restart, another tub starts using the gateway: it isn't restarted, and the owner is asked again. (Task 6)
4. A deploy is being uploaded when an update is due: the upload arrives whole and the update waits for the deploy. (Task 6)
5. Switching from nightly to stable while stable is older: nothing is offered until stable is newer, and the card says so. (Tasks 3 and 7)

## Files

New code lives in `tubd/src/updater/`: `plan.ts` (what an update would do), `when.ts` (when it may), `engine.ts` (Docker's API), `replace.ts` (the swap and its journal), `helper.ts` (the helper's entry point), `updater.ts` (the loop that ties them together). `tubd/src/updates.ts` keeps the settings. State is in `.tubd/updates/`.

---

### Task 1: Lists that can grow, and a record for each part

**Files:**
- Modify: `tubd/src/parts/list.ts`, `tubd/src/parts/install.ts`, `tubd/src/parts/slim.ts`, `ops/updates.mjs`, `ops/nightlies.mjs`
- Test: `tubd/test/parts-list.test.ts`, `parts-install.test.ts`, `parts-slim.test.ts`, `ops/publish-update.test.mjs`

**Interfaces, produced:**
```ts
// list.ts
interface PartEntry { needs: Record<string, string>; /* the rest unchanged */ }
interface UpdateList { parts: Partial<Record<Part, PartEntry>>; /* the rest unchanged */ }
/** Needs of `part` that won't be met. One that names a part this core doesn't know is unmet, except in `core`. */
export function unmet(next: Pick<UpdateList, 'parts'>, will: Partial<Record<Part, string>>): { part: Part; needs: string; version: string }[];
// install.ts
export interface Installed { version: string; channel: Channel; parts: Partial<Record<Part, PartEntry>> }
class PartStore {
  installed(): Promise<Installed | undefined>;
  /** Takes these parts of the list into use, and keeps the entries of the others. */
  adopt(list: UpdateList, parts?: readonly Part[]): Promise<void>;
  /** Puts a record back as it was: for a rollback. */
  restore(was: Installed): Promise<void>;
}
```
`installed.json` as stage 1 wrote it, a whole list, reads as an `Installed`.

- [ ] **Step 1: Write the failing tests**
```ts
test('a list with a part this core does not know is read, without that part');
test('a list without one of the parts is read, and that part is left out');
test('an unknown name in needs holds back only the part that has it'); // unmet(...) deepEqual [{ part: 'sites', needs: 'forwarder', version: '0.70.0' }]
test('core is not held back by a part it brings');                     // unmet(...) deepEqual []
test('a part name that is not /^[a-z][a-z0-9-]*$/ is refused');
test('an installed.json of stage 1 is read');
test('adopting dashboard alone keeps the entries of the other parts');
test('a slim core that knows one part more than installed.json fetches it from its own list');
```
- [ ] **Step 2: Run them.** `node --test test/parts-*.test.ts`. Expected: FAIL, "the list of parts has a wrong entry for sites" among them.
- [ ] **Step 3: Implement.** Publishing stays strict: `checkList` in `ops/updates.mjs` throws `the list lacks <part>` for each of `PARTS` that is missing.
- [ ] **Step 4: Run** the tests, both suites and the type check. Expected: PASS.
- [ ] **Step 5: Commit** `Read lists that gain or lose a part`

### Task 2: What an update would do here

**Files:**
- Create: `tubd/src/updater/plan.ts`, `tubd/test/updater-plan.test.ts`
- Modify: `tubd/src/store.ts` (`restartParts`), `tubd/src/parts/restarts.ts`
- Test: `tubd/test/restarts.test.ts`

**Interfaces, produced:**
```ts
// restarts.ts: every Part also answers who uses it now, whether or not anything waits.
interface Part { uses(): Promise<Reach>; look(): …; finish(…): … }
class Restarts { uses(part: HeldPart): Promise<Reach> }
// plan.ts
export interface UpdatePlan {
  version: string;
  parts: Part[];                                   // what is installed, in the order of PARTS
  behind: { part: Part; needs: string }[];         // left on the installed version
  kind: 'patch' | 'release';
  tubs: string[]; elsewhere: boolean; unknown: boolean;   // who a release restarts
  /** The core can't run without the restarts, so nothing installs before they may. */
  whole: boolean;
  bytes: number;                                   // still to download
}
export function planUpdate(list: UpdateList, installed: Installed, core: string,
  uses: (part: HeldPart) => Promise<Reach>, here: (a: Artifact) => Promise<boolean>): Promise<UpdatePlan | undefined>;
```
`undefined` means there is nothing newer. `core` is the running core's version from `build.json`. A part differs when its `hash` does and its version isn't older. `dashboard` and `core` affect nobody.

- [ ] **Step 1: Write the failing tests**, one case for each line:

| Differs | Runs here | Expected |
|---|---|---|
| dashboard | 3 tubs | patch, no tubs |
| core | 3 tubs | patch, no tubs |
| core, gateway | no mesh tub | patch |
| core, gateway | mesh tubs `a`, `b` | release, `['a','b']` |
| sites | shared site `s` stopped | patch |
| head | no tub, one other machine | release, `elsewhere` |
| gateway | tubs can't be read | release, `unknown` |
| core, gateway, where core needs that gateway | mesh tub `a` | release, `whole` |
| sites, which needs an unknown part | | `behind`, and not in `parts` |
| the list is older than the installed one | | `undefined` |
| the list is newer, no part differs | | `undefined` |

- [ ] **Step 2: Run them.** Expected: FAIL, no such module.
- [ ] **Step 3: Implement.** `uses` for `addresses`, `sites`, `head`, `gateway` and `relay` takes the reach code out of today's `look`, so both give the same tubs. A list never names `networks`.
- [ ] **Step 4: Run** the tests. Expected: PASS, and `restarts.test.ts` as before.
- [ ] **Step 5: Commit** `Work out what an update restarts on this instance`

### Task 3: When it may install

**Files:**
- Create: `tubd/src/updater/when.ts`, `tubd/test/updater-when.test.ts`
- Modify: `tubd/src/updates.ts`, `tubd/src/actions/catalog/instance.ts`, `docs/api.md` (generated: `npm run docs`)
- Test: `tubd/test/updates.test.ts`

**Interfaces, produced:**
```ts
// updates.ts
export interface Policy { channel: Channel; automatic: boolean; instant: boolean; start: number; end: number; hoursPicked?: boolean }
export interface Choice { version: string; until?: number; tonight?: true; cancelled?: true; failed?: true }  // what the owner or a failure said of one version
// when.ts
export type Due = { now: true } | { at: number } | { asks: true };
export function due(plan: Pick<UpdatePlan, 'version' | 'kind' | 'whole'>, policy: Policy, choice: Choice | undefined, now: number): Due;
export function nextHours(policy: Policy, now: number): number;   // Tonight
```
Hours are UTC, as now. Without a saved policy the channel is the one in `build.json`, so a nightly doesn't call itself Stable.

- [ ] **Step 1: Write the failing tests:** the spec's four rows for a patch and for a release (eight cases). `failed` and `cancelled` always give `asks`. A newer version ignores the choice made about an older one. A postponed one gives `at`. Hours over midnight. `Tonight` at 23:00 with hours 02 to 04, at 03:00 inside them, and with none ever picked. A saved policy of today, without `instant`, reads with `instant: false`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** `due` as a pure function of its arguments. `PUT /v1/updates` accepts `instant`, optional so that older clients still work.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Add Instant patches and decide when an update is due`

### Task 4: A new dashboard without a restart

**Files:**
- Modify: `tubd/src/web.ts`, `tubd/src/main.ts`
- Test: `tubd/test/web.test.ts`

**Interfaces, produced:**
```ts
class WebAssets { /** Serves the files of `dir` from now on. If they can't be read or have no index.html, keeps what it has and throws. */ replace(dir: string): Promise<void> }
/** The folder to serve: the installed dashboard, unless this core is newer than it. */
export function dashboardFolder(core: string, own: string, installed: Installed | undefined, store: PartStore): string;
```

- [ ] **Step 1: Write the failing tests:** `replace` swaps the files while the same object is in use. A folder without `index.html` changes nothing. `dashboardFolder` gives the installed folder when its version is newer than the core's or the same, and the core's own when it is older, missing, or not on disk.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** What `consent.ts`, `remote-dashboard.ts` and `remote-ui.ts` read from `web/` stays the core's own copy.
- [ ] **Step 4: Run** the tests, then `node test/ui/overview.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `Serve a newer dashboard without restarting tubd`

### Task 5: Replacing the core

**Files:**
- Create: `tubd/src/updater/engine.ts`, `replace.ts`, `helper.ts`, `tubd/test/updater-replace.test.ts`, `tubd/test/updater-docker.ts`
- Modify: `tubd/src/main.ts` (says it is up, checks the state's format), `ops/parts.mjs` if the new files need a line

**Interfaces, produced:**
```ts
// engine.ts: Docker's API over /var/run/docker.sock, version 1.41.
export class Engine { get(path): Promise<any>; post(path, body?): Promise<any>; delete(path): Promise<void> }
/** What to create for the same container on another image. */
export function sameOn(container: Inspect, oldImage: ImageInspect, image: string, imageId: string): { create: object; networks: Record<string, object> };
// replace.ts
export type Step = 'ready' | 'created' | 'stopped' | 'saved' | 'swapped' | 'started' | 'done' | 'back';
export interface Journal { step: Step; from: Core; to: Core; old: string; next?: string; name: string; restart: object; agreed: string[]; tubs: Record<string, string>; error?: string }
export interface Core { version: string; image: string; id: string; state: number }
export function replaceCore(engine: Engine, dir: string, journal: Journal, o?: { limitMs?: number; steadyMs?: number }): Promise<Journal>;
/** Starts the helper from the running core's image. */
export function startHelper(engine: Engine, self: string, dir: string, journal: Journal): Promise<void>;
```

What the swap has to do, in this order, with the journal saved before each step:
1. **Create** the new container beside the old one, under a temporary name. Leave out what came from the old image rather than from its owner: `Env` lines, `Cmd`, `Entrypoint`, `WorkingDir`, `ExposedPorts` and labels that equal the old image's. Leave out `Hostname` when it is the old container's short id, because tubd finds itself by it. Set `com.docker.compose.image` to the new image's id. Join the old one's networks, skipping any that are gone.
2. **Stop** the old one, after setting its restart policy to `no`, so that it doesn't come back after a reboot.
3. **Save** the files directly in `.tubd` and its folder `mesh-head` to `.tubd/updates/before/`, now that nothing writes to them.
4. **Swap** the names, and **start** the new one.
5. **Wait** up to two minutes until `.tubd/updates/up.json` names this container, its version and the instance's id, and it has then run for 15 seconds without a restart. tubd writes that file once its own `/health` answers.
6. **Done:** remove the old container and `before/`. The old image stays, for going back.

Any failure from step 2 on goes **back**: remove the new container, put the files back, restore the old one's name and restart policy, start it, and wait for it the same way. If that fails too, the journal says so and the helper keeps trying every minute.

- The helper is `tubd-<instance id>-updater`, restart policy `unless-stopped`, with the Docker socket and `TUBD_DIR` mounted, no ports, on no tub's network. It removes itself as its last act.
- `.tubd/format.json` is `{ "format": 1, "by": "<version>" }`. A core that meets a higher format than it knows doesn't start, and logs which version to use.

- [ ] **Step 1: Write the failing unit tests** for `sameOn`: a Compose container of `compose.yaml` (labels, bind with `rslave`, port on 127.0.0.1, environment both from the owner and from the image), a `Hostname` the owner chose, a fixed address on a network, limits on memory. For `replaceCore`, against a fake engine: each step's failure leads back, and a journal at each step continues from there.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** the three files.
- [ ] **Step 4: Write and run `updater-docker.ts`** in a Docker of its own, with two small stand-in images that write `up.json`: a good swap, one that never gets up, one that dies after ten seconds, and the helper killed with `kill -9` at every step, once followed by a restart of that Docker. Expected each time: exactly one tubd container, the right version, the same name, ports, mounts and labels, and no helper left.
- [ ] **Step 5: Commit** `Replace tubd's own container and put it back when the new one fails`

### Task 6: The updater

**Files:**
- Create: `tubd/src/updater/updater.ts`, `tubd/test/updater.test.ts`
- Modify: `tubd/src/main.ts`, `tubd/src/api.ts` (counts requests that send a body), `tubd/src/store.ts`, `tubd/src/updates.ts`, `tubd/src/actions/catalog/instance.ts`, `docs/api.md`

**Interfaces, produced:**
```ts
// store.ts
/** What is under way, in words, or undefined. */
working(): string | undefined;
/** Runs `fn` once nothing is under way, and makes new work wait until it is done. */
alone<T>(fn: () => Promise<T>): Promise<T>;
// GET /v1/updates, beside `version`, `policy`, `waiting` and `restarts`
source: 'published' | 'built' | 'desktop';
state: 'current' | 'checking' | 'downloading' | 'ready' | 'counting' | 'busy' | 'installing' | 'failed' | 'unavailable';
update?: { version: string; kind: 'patch' | 'release'; tubs: string[]; elsewhere: boolean; unknown: boolean; bytes: number; at?: number };
counting?: { until: number }; busy?: string; error?: string; checkedAt?: number;
previous?: string;                    // only when going back is possible
history: { at: number; version: string; from: string; kind: 'patch' | 'release'; parts: string[]; restarted: string[]; result: 'done' | 'failed' | 'back' }[];  // newest 20
// POST /v1/updates/request
{ command: 'check' | 'update' | 'tonight' | 'postpone' | 'tomorrow' | 'cancel' | 'back', version?: string, tubs?: string[] }
```

How it goes:
- **Checks** the channel's list a minute after start and every five minutes after that, give or take 30 seconds. The same bytes as last time end it there. A failed check or an expired list is not an error on the card.
- **Downloads** everything the plan needs before anything is offered or counted.
- **Starts** when `due` says so or the owner asks. `update` carries the version and tubs the owner saw, and gets a 409 when either changed.
- **A release has two moments,** unless it is `whole`. Its parts install when `due` says so for a patch, with nothing agreed, so every tub stays on what it runs. The restarts that then wait are done when `due` says so for a release: in the hours, with the tubs that wait at that moment as the agreed ones, or when the owner presses Update. Pressing Update on a new version does both at once. A `whole` one waits for the release's moment.
- **A dashboard is open** when a request with the owner's session came in the last minute.
- **Order:** adopt the parts, serve the new dashboard, then swap the core if it changed. The new core finishes `agreed` with `finishRestarts({ shown: agreed })`. A 409 there leaves them waiting, for the owner to be asked again. Without a new core, the same is done at once.
- **Nothing starts** while `Restarts` runs or within a minute after it, because a new gateway has no routes until the core gives it some.
- **A failed version** is recorded in `Choice.failed` and never tried again by itself. The previous parts go back into use.
- **Proof:** the journal holds the id and start time of every tub container from before. A minute after the update, a tub that restarted without being in `agreed`, and that nobody else restarted meanwhile, is written to the history. If the update was a patch, Instant patches turns off.
- **Back** swaps to the previous core and parts and keeps today's state. It is offered for the last update only, and only if that core can read the state's format. It turns both settings off, or the update would return.
- **Cleaning up** keeps the parts of this version and the previous one. Older images go with `docker image rm` without force, so one a container runs on stays.

- [ ] **Step 1: Write the failing tests,** with a fake store, engine, clock and feed: every bullet above. For a release: Instant patches on installs its parts and restarts no tub, Automatic updates then restarts them in the hours, and a `whole` one does nothing before them. Also: a list signed with the nightly key is refused on stable. A bad signature, a wrong hash and a full disk leave everything as it is and say so. A closed tab doesn't stop the countdown. `cancel` during the countdown skips that version. A source build answers `built` and never asks GitHub.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Only the owner can use `request`, as now.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `Find, download and install updates`

### Task 7: Settings

**Files:**
- Modify: `tubd/web/app.js` (`updatesCard`, `updateHours`, the overview's release notes near line 7050), `tubd/web/style.css`, `tubd/test/ui/mock.ts`, `tubd/test/ui/screens.ts`, `tubd/test/ui/settings.ts`, `DESIGN.md`

- [ ] **Step 1:** Get the words from Astra for: up to date, a patch that is ready, a release that is ready (one tub, several, other machines), counting down, waiting for work, installing, failed and put back, built from source, stable older than this nightly, the Instant patches switch, what turning on Automatic updates means, and going back. "Release channel" becomes "Update channel".
- [ ] **Step 2: Write the failing browser checks** in `settings.ts`: the state of each screen, that Update sends the version and tubs shown, that a 409 shows the new list of tubs and asks again, and that Instant patches saves by itself.
- [ ] **Step 3: Implement.** The day and night channels stay. A long nightly version doesn't wrap over the card on a phone: show `0.68.0 nightly, 29 Dec` with the full version under Details. Now, Tonight and Later are on a release. The restarts row of stage 1 stays for what still waits.
- [ ] **Step 4: Run** `node test/ui/settings.ts` and `npm run shots`, and look at desktop and phone for each state. Expected: only the two shots that already fail on main fail.
- [ ] **Step 5: Commit** `Show updates and what they restart in Settings`, then pack and deploy the wording tub.

### Task 8: Published images for new and existing instances

**Files:**
- Create: `setup/published.mjs`, `setup/published.test.mjs`
- Modify: `compose.yaml`, `setup/install.mjs`, `setup/README.md`, `README.md`, `docs/telemetry.md`, `docs/cluster.md`, `docs/design.md`, `ops/tick.mjs`, `ops/dashboard.mjs`, `ops/releases.mjs`, `ops/ops.test.mjs`
- Delete: `ops/upgrade-docker.mjs`

**Interfaces, produced:**
```js
// setup/published.mjs: checks the channel's signed list with tubd/src/parts, downloads and loads the core.
export async function publishedCore(channel, { docker, fetch, keys }) // → { version, image: 'shebang-tubs/tubd:<version>' }
// node setup/published.mjs nightly ENV_FILE : also writes TUBD_IMAGE to that file, and prints the one command left to run
```

- [ ] **Step 1: Write the failing tests:** a bad signature or hash loads nothing and leaves the file alone. `TUBD_IMAGE` is added once, or replaced, and other lines stay as they are. Without a stable key or a stable list the installer builds from source, as today.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `compose.yaml` takes `image: ${TUBD_IMAGE:-shebang-tubs/tubd:0.55.3}`, so source builds change nothing. After an update, the helper rewrites that line when the container's `com.docker.compose.project.environment_file` label names a file that already has it. Otherwise the API's `compose` field says which line to change.
- [ ] **Step 4:** Retire the host runner's `daemons` section: `upgrade`, `replace` and their calls go. Backups, scaling and pool updates stay, with their tests.
- [ ] **Step 5: Run** both suites and `ops/`. Expected: PASS.
- [ ] **Step 6: Commit** `Install published images, and retire the host's updater`

### Task 9: The lab

**Files:** Modify `ops/parts-docker/lab.mjs`, `instance.mjs`, `updates.mjs`, `github.mjs`

- [ ] **Step 1:** Replace the stand-in `UPDATER` with real requests to `/v1/updates/request`. Add a third update whose core never gets up.
- [ ] **Step 2: Cover,** with every tub asked each 100 ms:
  - a dashboard-only patch: the core's container keeps its id
  - a core patch: no tub drops a request or changes its start time
  - a release: only the tubs it named restart
  - the broken core, a wrong signature and a full disk: the previous version runs and every tub answered throughout
  - the helper killed at each step, and Docker restarted once
  - Instant patches on: a patch installs by itself, and a release doesn't
  - going back
- [ ] **Step 3: Run** `node ops/parts-docker.mjs`. Expected: every check passes in under 45 minutes. The workflow's limit is 75.
- [ ] **Step 4: Commit** `Prove the updater on real Docker`

### Task 10: Ship it

- [ ] **Step 1:** Review of the whole branch, then the pull request, the merge and `testtub`.
- [ ] **Step 2:** Run the workflow for a nightly. Install it on a throwaway instance with `setup/published.mjs`, with a plain tub, a shared site and two mesh tubs.
- [ ] **Step 3:** Publish a second nightly from the next change on `main`, and let the instance find and install it from GitHub by itself. Expected: the right version, no tub restarted if it was a patch, and a line in the history.
- [ ] **Step 4:** Before and after videos: today's way (`git pull`, build, `up`) and the same update from Settings, with requests to the tubs on screen.
- [ ] **Step 5:** Bring Braven the shots and videos before 2b or stage 3 is planned.
