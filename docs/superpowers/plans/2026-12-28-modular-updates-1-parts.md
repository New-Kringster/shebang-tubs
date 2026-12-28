# Updates in parts, stage 1: parts and publishing

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restarting tubd never restarts a tub by surprise, and each version is published as a signed list of parts, with a new nightly every night.

**Architecture:** tubd keeps whatever image a helper container is running and reports the difference as a waiting restart, which the owner finishes from Settings. Each part has a content hash made from its source files, so a build publishes only the parts that changed. A slim core fetches the parts it lacks from the signed list. All of it goes through one verifier in `tubd/src/parts/`, which stage 2's updater reuses.

**Tech Stack:** Node 22.19 TypeScript without a build step, `node:test`, Docker, GitHub Actions, plain browser JavaScript.

**Spec:** `docs/superpowers/specs/2026-12-28-modular-updates-design.md`

**Later plans:** 2 the updater, 3 the warning and loading screen, 4 the forwarder. Installing updates, the two settings, overlapping connectors and moving `setup/` to published images all belong to 2.

## Global Constraints

- No new npm dependencies. Node `>=22.19`. Start from the latest `origin/main`.
- Part names: `dashboard`, `core`, `addresses`, `sites`, `gateway`, `head`, `relay`.
- Signatures are Ed25519. The nightly key is accepted for the nightly channel only. The stable private key never reaches an instance, the repository or GitHub.
- Lists last 90 days on stable and 14 on nightly. An expired list installs nothing and isn't an error.
- Images are built for amd64 and arm64.
- Source builds and Tubs Desktop keep one image with everything inside. `docker compose up -d --build` works as today.
- "Patch" and "release" are never written in a list or a version number, because the kind differs per instance.
- Words people read come from `gpt-6.3-astra`, short and plain. If it isn't available, say so.
- After each task, from `tubd/`: `npm test` and `npm run typecheck`. After changing `ops/`: `node --test ops/*.test.mjs`.
- `testtub` first. Braven's own instance (port 7070) is not touched.

## Review Focus

1. A tub on an old gateway is stopped and started while a gateway restart waits: it starts on the running gateway's image and doesn't restart its neighbours. (Task 2)
2. tubd is killed halfway through an approved restart: the next start finishes it, and starts no tub the owner had stopped. (Task 2)
3. The old image was pruned while its container still runs: nothing restarts, and a new container uses the new image. (Task 1)
4. A publish stops halfway: instances still see the previous complete list. (Task 6)
5. A download is cut short, or its size or hash is wrong: nothing is loaded and the installed part stays. (Task 5)

---

### Task 1: Connectors, Caddy, sites and the head keep their image

**Files:**
- Create: `tubd/src/parts/hold.ts`, `tubd/test/parts-hold.test.ts`
- Modify: `tubd/src/edge.ts` (`ensureConnector`, `ensureFrpc`, `startCaddy`), `tubd/src/shared-sites.ts` (`run`), `tubd/src/mesh-head.ts` (`ensureAgent`), `tubd/src/relay/setup.ts` (the broker's `image`), `tubd/src/main.ts`
- Test: also `edge.test.ts`, `shared-sites.test.ts`, `mesh-head.test.ts`, `relay-settings.test.ts`

**Interfaces, produced:**
```ts
export type HeldPart = 'addresses' | 'sites' | 'gateway' | 'head' | 'relay' | 'networks';
export interface Held { part: HeldPart; container: string; from: string; to: string }
export class Holds {
  constructor(stateDir: string);            // approvals in .tubd/holds.json, 0600
  init(): Promise<void>;
  /** The image `container` should run now. */
  pick(part: HeldPart, container: string, found: { running: boolean; image: string } | undefined, wanted: string): string;
  list(): Held[];
  approve(part: HeldPart): Promise<void>;   // saved before anything restarts
  done(part: HeldPart): Promise<void>;
}
```
`Edge`, `SharedSites` and `MeshHead` take an optional `holds?: Holds`. Without it they behave as today, so existing tests stand.

- [ ] **Step 1: Write the failing tests** for `pick`, one assertion each:
  - nothing found, or found and stopped: returns `wanted`, and `list()` is empty
  - running `caddy:2.10-alpine`, wanted `caddy:2.11-alpine`: returns `caddy:2.10-alpine`, and `list()` has that `from` and `to`
  - the same after `approve('addresses')`, also in a new `Holds` on the same folder: returns `caddy:2.11-alpine`
  - running `cloudflare/cloudflared:x`, wanted `fatedier/frpc:y`: returns `wanted`, because a different repository is a different program
  - wanted equals running: a hold recorded earlier is gone
- [ ] **Step 2: Run** `node --test test/parts-hold.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `Holds`.**
- [ ] **Step 4: Write the failing container tests** with each file's fake docker. For the connector, frpc, Caddy, shared sites and head agent: a second instance with a newer image and a running container makes no `rm` and no `run` call, and `holds.list()` names it. After `approve`, it does. Also:
  - Caddy still reloads its configuration while held.
  - When the owner changes what must be published (Caddy's ports, a site's ports, the head's UDP port), the container is replaced with the new image.
  - With the old image missing locally and the container running, no call replaces it.
- [ ] **Step 5: Use `holds.pick`** wherever those functions compare an image. In `relay/setup.ts`, `refresh` keeps the running broker's image, and a new `--update` flag takes the current one.
- [ ] **Step 6: Run** the five test files, then `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 7: Commit** `Keep helper containers on their image until the owner agrees`.

### Task 2: Mesh tubs and networks wait too

**Files:**
- Modify: `tubd/src/mesh-gateway.ts` (`ensure`), `tubd/src/store.ts` (`startMesh`, `refreshHubSidecars`, `moveNetworks`), `tubd/src/main.ts:174`
- Test: `tubd/test/subnets.test.ts`, `tubd/test/gateway-docker.ts`, create `tubd/test/restarts.test.ts`

**Interfaces:**
- Consumes: `Holds` from Task 1.
- Produces, on `TubStore`:
```ts
export interface WaitingRestart { part: HeldPart; tubs: string[]; elsewhere?: boolean }
waitingRestarts(): Promise<WaitingRestart[]>;   // writes nothing
finishRestarts(): Promise<void>;                // 409 while another tub job runs
```
`elsewhere` is true for a head with other machines on it and for a relay with guests. Their tubs can't be listed here.

- [ ] **Step 1: Write the failing tests:**
  - A running hub tub whose sidecar would change: `startMesh()` makes no `up` call, and `waitingRestarts()` is `[{ part: 'gateway', tubs: ['private'] }]`.
  - Calling `waitingRestarts()` twice leaves `state.json`, the override and the subnets byte for byte the same.
  - `finishRestarts()` brings it up once with `repair: true`, and then nothing waits.
  - Stopped and paused tubs are never listed or started.
  - With `refresh-pending` present from an approved restart, `startMesh()` still finishes it.
  - A running tub on a network Docker sized is listed under `networks`, and `moveNetworks` no longer runs at start.
  - A part that affects no running tub and nothing elsewhere is replaced at start and never listed.
- [ ] **Step 2: Run** `node --test test/restarts.test.ts test/subnets.test.ts`. Expected: the new ones FAIL.
- [ ] **Step 3: Hold the gateway.** Its label is a hash of image, server, head, transit and dual. When only the image differs, keep the running gateway and return its image, so new and restarted tubs match it. Any other difference replaces it, as now.
- [ ] **Step 4: Split `refreshHubSidecars(names?: string[])`** from finding which are stale. At start it runs only for tubs with `refresh-pending`. Update the existing "resumes a mesh upgrade" test to pass names, keeping its assertions.
- [ ] **Step 5: Implement `waitingRestarts` and `finishRestarts`.** Finishing goes: approve, `addresses`, `sites`, `head`, `gateway`, then `networks`, then `relay`, and `done` after each. A failure stops there, keeps the approval, and reports the part.
- [ ] **Step 6: Run** `npm test`, `npm run typecheck`, `node test/gateway-docker.ts`. Expected: PASS.
- [ ] **Step 7: Commit** `Don't restart tubs when tubd starts`.

### Task 3: Finish waiting restarts from Settings

**Files:**
- Modify: `tubd/src/actions/catalog/instance.ts`, `tubd/web/app.js` (`updatesCard`), `tubd/test/ui/mock.ts`, `tubd/test/ui/screens.ts`, `docs/api.md` (from `npm run docs`)
- Test: `tubd/test/api.test.ts`, `tubd/test/ui/settings.ts`

**Interfaces:**
- Consumes: `store.waitingRestarts()`, `store.finishRestarts()`.
- Produces: `GET /v1/updates` gains `waiting: WaitingRestart[]`. New action `updates.finish`, `POST /v1/updates/finish`, group `owner`, `destructive: true`, no input.

- [ ] **Step 1: Write the failing API tests:** the owner sees `waiting`, `POST /v1/updates/finish` calls `finishRestarts` once, and an agent's scoped key gets 403.
- [ ] **Step 2: Run** `node --test test/api.test.ts`. Expected: FAIL with 404.
- [ ] **Step 3: Add the action** and run `npm run docs`.
- [ ] **Step 4: Get the words from Astra:** a row title for "6 tubs need a restart to finish updating", its button, the question in the dialog, a line for tubs on other machines, and the working state.
- [ ] **Step 5: Draw the row** at the top of the Updates card with `minorRow`, only when something waits. The button opens `confirmDialog`, which shows the affected tubs by icon and name. While it runs, the row says so and names the tub being restarted.
- [ ] **Step 6: Add screens** `settings-restarts-waiting`, `settings-restarts-ask` and `settings-restarts-running`, teach the mock `waiting`, and assert the request in `settings.ts`.
- [ ] **Step 7: Run** `npm test`, `npm run typecheck`, `npm run shots -- settings`. Look at both sizes. Expected: no errors and no sideways scrolling.
- [ ] **Step 8: Commit** `Finish waiting restarts from Settings`.

### Task 4: What each part is made of

**Files:**
- Create: `ops/parts.mjs`, `ops/parts.test.mjs`
- Modify: `tubd/src/sites.ts` (export `SITES_RECIPE`, the base image and Dockerfile text)

**Interfaces, produced:**
```js
export const PARTS;                       // the seven names, in the order above
export async function partHash(root, part);        // 64 hex digits
export async function changedParts(root, list);    // names whose hash differs from list.parts, all of them without a list
```

| Part | Hashed from |
|---|---|
| `dashboard` | `tubd/web/**` |
| `core` | `tubd/{src,templates}/**`, `tubd/Dockerfile`, `tubd/package.json` and `package-lock.json`, `guide/**`, `cli/{src/**,package.json,README.md,LICENSE}`, `starters/**`, `mesh/src/**`, `mesh/*.Dockerfile`, `mesh/package.json`, and `CORE_WEB` |
| `addresses` | `CADDY_IMAGE`, `CLOUDFLARED_IMAGE`, `FRPC_IMAGE` |
| `sites` | `SITES_RECIPE`, `WORKERD_VERSION`, `ESBUILD_VERSION` |
| `gateway` | `mesh/gateway.Dockerfile`, `mesh/package.json`, `mesh/src/gateway*.ts`, `mesh/src/hub-render.ts`, `mesh/client/**` |
| `head` | `mesh/agent.Dockerfile`, `mesh/package.json`, `mesh/src/hub-agent.ts`, `mesh/src/hub-render.ts` |
| `relay` | `tubd/src/relay/server.ts` with every local file it imports, `tubd/package-lock.json`, and the frps, frpc and coturn images in `setup.ts` |

`CORE_WEB` lists the files the core reads from `tubd/web`: `services-terms.js`, and what `remote-ui.ts` copies.

- [ ] **Step 1: Write the failing tests** on a copy of the tree:
  - Editing `tubd/web/app.js` changes only `dashboard`.
  - Editing `services-terms.js` changes `dashboard` and `core`.
  - Editing `mesh/client/main.go` changes only `gateway`.
  - Editing `hub-render.ts` changes `core`, `gateway` and `head`.
  - Changing only `version` in `package.json` and `package-lock.json` changes nothing.
  - Test files, `.md` files outside `guide/` and `cli/`, and file times change nothing.
  - Every web file named in `tubd/src` is in `CORE_WEB`, found by scanning for `../web/` and `remote-ui.ts`'s calls.
  - Every path the Dockerfile copies belongs to a part.
- [ ] **Step 2: Run** `node --test ops/parts.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement**, hashing sorted relative paths with lengths and contents, and package files without their `version`.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit** `Hash each part from its source`.

### Task 5: The signed list, and installing a part

**Files:**
- Create: `tubd/src/parts/list.ts`, `tubd/src/parts/install.ts`, `tubd/src/parts/keys.ts`, `tubd/test/parts-list.test.ts`, `tubd/test/parts-install.test.ts`
- Modify: `tubd/Dockerfile`, `tubd/src/{main,sites,mesh-gateway,mesh-head}.ts`

**Interfaces, produced:**
```ts
export type Part = 'dashboard' | 'core' | 'addresses' | 'sites' | 'gateway' | 'head' | 'relay';
export type Channel = 'stable' | 'nightly';
export interface Artifact { kind: 'files' | 'image'; arch?: 'amd64' | 'arm64'; url: string; sha256: string; bytes: number; tag?: string; id?: string }
export interface PartEntry { version: string; revision: string; hash: string; needs: Partial<Record<Part, string>>; artifacts: Artifact[]; images?: Record<string, string> }
export interface UpdateList { target: 'tubs'; format: 1; version: string; channel: Channel; revision: string; expires: string; parts: Record<Part, PartEntry> }
export class ListExpired extends Error {}
export function openList(signed: string, channel: Channel, keys: Record<Channel, string>, now?: number): UpdateList;
export function differing(installed: UpdateList | undefined, next: UpdateList): Part[];   // by hash
export function unmet(next: UpdateList, will: Partial<Record<Part, string>>): { part: Part; needs: Part; version: string }[];
export class PartStore {               // .tubd/parts/
  constructor(stateDir: string, deps: { docker: (args: string[]) => Promise<string>; fetch?: typeof fetch; arch?: string });
  installed(): Promise<UpdateList | undefined>;
  fetchPart(part: Part, entry: PartEntry): Promise<void>;
  folder(part: Part, entry: PartEntry): string;
}
```
The published file is `tubs.signed.json`: `{ "body": "<the list as text>", "sig": "<base64>" }`. One file, so a list and its signature can't be mismatched during an upload. `PartEntry.version` is the version the part last changed in, and `needs` compares with that.

- [ ] **Step 1: Write the failing list tests.** `openList` accepts a stable list with the stable key. It refuses: one changed byte, a nightly signature on a stable list, a stable list asked for as nightly, another `target`, `format: 2`, a missing part, and an artifact address outside `https://github.com/New-Kringster/shebang-tubs/releases/download/`. It throws `ListExpired` a millisecond after `expires`.
- [ ] **Step 2: Implement `list.ts`.** `keys.ts` holds both public keys as PEM text. Until Task 6 makes them it holds empty strings, and `openList` refuses an empty key.
- [ ] **Step 3: Write the failing install tests** against a local server and a fake docker:
  - A good image is loaded, checked against `id`, and tagged.
  - A cut download, a wrong hash and more bytes than `bytes` each reject, make no `load` call, and leave no temporary file.
  - A `files` archive with `../x`, an absolute path or a link is refused.
  - Calling it twice downloads once.
  - Less free disk than twice `bytes` is refused before downloading.
- [ ] **Step 4: Implement `PartStore`,** moving `download` from `ops/assets.mjs` and importing it back there, so its redirect rules exist once.
- [ ] **Step 5: Split the Dockerfile.** The last stage stays the full image. A `slim` target leaves out `/opt/sites` and `/opt/mesh/dist`, and has `/opt/tubd/build.json` with `{ version, channel }`. Both keep `web/`.
- [ ] **Step 6: On start, a slim core with no installed list** fetches the list for its own version and installs `sites`, `gateway` and `head` before `store.init()`. If that fails it starts anyway, logs why, retries every five minutes, and sites and mesh answer 503 until it works. `sites.ts`, `mesh-gateway.ts` and `mesh-head.ts` take their wanted image and client folder from the installed list when there is one, else from the image as now.
- [ ] **Step 7: Run** `npm test`, `npm run typecheck`, `node test/sites-docker.ts`, `node test/gateway-docker.ts`, and `node --test desktop/test/*.test.mjs` from the root. Expected: PASS, with the full image unchanged for Desktop.
- [ ] **Step 8: Commit** `A signed list of parts, and a core without them inside`.

### Task 6: Build, sign and publish

**Files:**
- Create: `ops/build-update.mjs`, `ops/sign-update.mjs`, `ops/publish-update.mjs`, `ops/make-key.mjs`, `ops/needs.json`, `ops/build-update.test.mjs`
- Modify: `docs/telemetry.md`

**Interfaces:**
- Consumes: `partHash`, `changedParts`, `UpdateList`, `openList`.
- Produces:
  - `node ops/build-update.mjs <stable|nightly> <X.Y.Z> <outdir> [--parts a,b] [--previous tubs.signed.json]` writes the artifacts and an unsigned `tubs.json`.
  - `node ops/sign-update.mjs <outdir> <keyfile>` hashes every new artifact again, then writes `tubs.signed.json`.
  - `node ops/publish-update.mjs <outdir>` publishes to GitHub.

- [ ] **Step 1: Write the failing tests** with a fake docker and `gh`:
  - With `--previous`, unchanged parts keep their whole entry, and only changed ones are built.
  - `--parts dashboard` with `core` also changed keeps the previous core, and the checks run on a tree with `core`'s files from its published `revision`.
  - A `needs` that isn't met stops the build and names both parts.
  - `dashboard` gets `needs.core` set to the core version in the same list. The rest come from `ops/needs.json`.
  - `expires` is 90 days ahead for stable and 14 for nightly.
  - An unclean checkout, an unknown part and a version that isn't newer are refused.
  - Publishing uploads to a draft, checks every asset's size, and only then makes it public. A failed upload leaves it a draft.
- [ ] **Step 2: Implement the three commands.** Releases are tagged `v<version>`, with assets named `<part>-<arch>.tar.gz`, `dashboard.tar.gz` and `tubs.signed.json`. Nightlies are prereleases, versioned as now (`0.69.0-nightly.<stamp>`), so GitHub's "latest" stays stable. The feeds are `releases/latest/download/tubs.signed.json` for stable, and the same file on a moving `nightly` prerelease.
- [ ] **Step 3: Nightly clean-up:** delete nightlies older than 14 days that the current list doesn't point to. Test that one still pointed to survives.
- [ ] **Step 4: `make-key.mjs <channel> <file>`** writes the private key with mode 0600, refuses to overwrite, and prints only the public key.
- [ ] **Step 5: Run** `node --test ops/*.test.mjs`. Expected: PASS.
- [ ] **Step 6: Braven makes the stable key** on a machine of his choosing and sends back the public half for `keys.ts`. An agent never sees or handles the private half.
- [ ] **Step 7: Commit** `Build, sign and publish updates in parts`.

### Task 7: Prove it on real Docker

**Files:** Create `ops/parts-docker.mjs`, using the approach in `ops/upgrade-docker.mjs`: a throwaway project, loopback only, a test key, and a local file server.

- [ ] **Step 1: Write the lab.** It starts a slim core with a plain tub, a mesh tub, a shared site and a tub behind Caddy, and requests each every 100 ms throughout. It checks:
  - The slim core installs its parts from the list, and all four tubs answer.
  - Replacing the core with a build whose gateway, sites and Caddy images all differ changes no tub container's `StartedAt` and drops no request. `GET /v1/updates` lists the right tubs under each part.
  - `POST /v1/updates/finish` restarts those tubs and no others, and all answer within two minutes.
  - Killing tubd during that call, then starting it, finishes the work.
  - A bad signature, a wrong hash and a full disk leave everything running.
  - Cleaning up removes every container, network, image and folder it made.
- [ ] **Step 2: Run** `node ops/parts-docker.mjs`. Expected: a `PASS` line for each and exit code 0. If a request drops while only the core is replaced, find out why. Don't loosen the check.
- [ ] **Step 3: Commit** `A lab for updates in parts`.

### Task 8: Nightly builds

**Files:** Create `.github/workflows/update.yml`. Modify `docs/telemetry.md`, `README.md`.

**Interfaces:** consumes the commands in Task 6 and the lab in Task 7.

- [ ] **Step 1: Write the workflow.** It runs on a schedule at 18:00 UTC (02:00 in Singapore) for nightly, and by hand with a channel, version and parts.
  - Jobs: checks, build on `ubuntu-24.04` and `ubuntu-24.04-arm`, the lab, then publish.
  - Nightly takes its version from `tubd/package.json` with the next minor number, and stops early when no part changed. If the current list has under 7 days left, it signs a fresh one with the same parts.
  - Only the publish job has `contents: write` and the `nightly` environment, which is limited to `main` and holds `NIGHTLY_KEY`. No pull request can start this workflow.
  - Every action is pinned to a commit.
  - Stable stops at an unsigned draft. Braven downloads it, runs `sign-update.mjs` with his key, and publishes.
- [ ] **Step 2: Create the `nightly` environment and key.** Generate the key with `make-key.mjs` in a private temporary folder, pipe it to `gh secret set NIGHTLY_KEY --env nightly`, delete the file, and put the public half in `keys.ts`.
- [ ] **Step 3: Merge, then run it by hand** for nightly. Expected: every job passes, and `openList` accepts the published feed. If the runner can't do WireGuard, stop and tell Braven. Don't skip the mesh checks.
- [ ] **Step 4: Run it again with nothing changed.** Expected: it stops early and publishes nothing.
- [ ] **Step 5: Install that nightly** on a throwaway instance and open its dashboard.
- [ ] **Step 6: Commit and document** publishing a stable version, step by step.

## Finishing
- Deploy to `testtub`, restart it, and check that every tub's start time is unchanged.
- Record before and after videos: restarting tubd with a changed gateway today, and with this.
- Braven reviews the shots, the videos and the first nightly before stage 2 is planned.
