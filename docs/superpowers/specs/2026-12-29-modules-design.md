# Modules: Tubs features that start, stop and update on their own

Braven asked for this on 2026-12-29 and agreed the order of work. This document sets the rules and moves the first feature, the CDN. A reviewer checked the first draft against the code, and this version follows what they found.

## Why
Tubs' features are wired together by hand in `main.ts`, and most of them live in `store.ts`. One can't be stopped, replaced or left out without restarting everything. Braven wants each to be a module that can be started, stopped and updated while the rest runs, and later wants people to make their own.

## Braven's decisions
- Each feature becomes a module that starts, stops and updates while the rest of Tubs runs.
- Develop goes first, then these rules and one real feature, then one interface for Tubs, Desktop and Remote Connect, then the other features one at a time with `store.ts` last, then plugins people make.
- An elevated plugins mode lets a plugin load into the program itself, for someone building on Tubs without forking it.

Everything else here is a proposal.

## Goals
- Turning the CDN off frees its port, timers and functions runtime and takes its address out of the routes. Turning it on brings back every file at the same link. No tub restarts and the dashboard stays up.
- A newer copy of a module replaces the running one without restarting Tubs. If the newer one can't start, the old one returns by itself.
- A module that fails to start says so and takes nothing else down.

## Not in scope
- Fetching a module on its own (see Updates).
- Plugins people make, and elevated mode. They come last, but the contract is shaped for them now.
- Moving any feature other than the CDN.
- Modules that depend on each other. Nothing needs it yet.

## What would make this a failure
- A stopped module leaves a port, timer, container or route behind.
- Turning the CDN off loses a file, or loses its address to a tub.
- The rules need so much ceremony that the next feature is harder to move than to leave.

## Approaches
1. **Modules inside the program, each undone completely when it stops. Chosen.** DeepSeek Harness works this way. It costs no memory, and calls between features stay plain function calls. A module that loops or runs out of memory still takes Tubs down, which is acceptable for code we test and release ourselves.
2. A process for every module. It contains crashes, but each needs about 45 MB, and `store.ts` would have to be split across processes before anything worked.
3. A container for every module. Right for code nobody has checked, so plugins people make use it. Too heavy for our own.

## The contract
A module is a folder, `tubd/src/modules/<id>/`. Its `module.ts` exports one definition, made with `defineModule` from `tubd/module`: `id`, `title`, `about`, `actions`, `start(ctx)`, `losing(self)`, `without` and `clear(ctx)`.

- **Nothing happens on import.** Work begins in `start`, which returns the module's own object.
- **What it adds goes through `ctx`,** so it can be undone in reverse order: `ctx.listen(server options, handler)`, `ctx.every(ms, fn)` and `ctx.onStop(fn)`. If `start` fails halfway, what it had added is undone too. `listen` always names the host and sets a 15 second request timeout.
- **Its actions** look like today's, but their handler gets the module's object instead of `HandlerDeps`. The API, MCP, the command line and the docs read them from the same registry.
- **It asks the core for things by name,** with `ctx.use(name)`, and looks up what can change each time it uses it. The CDN's address may be missing and the functions runtime may still be downloading, and plain files are served meanwhile, as now.
- **When the core has something to tell,** it does so at a place of its own, and the module attaches to that while it is on (`src/alert-desk.ts` for alerts, `src/snapshot-shelf.ts` for snapshots, `AgentKeys.roster` for agents that leave, `src/visits.ts` for visits, `src/relay/share-desk.ts` for friends who use the relay). The core never asks whether a module is there.
- **What apps use keeps answering.** Pages of tubs load a script from visitor analytics and call it, so the core serves one that does nothing while the module is off. An update doesn't move addresses either: they follow two seconds after a change.
- **It imports** its own files, Node, and `tubd/module`, which holds what the core offers. A test fails on any other import. The core imports only the list of built-in modules.
- **It keeps its files** in `.tubd/modules/<id>/`, through `ctx.path(name)`, and stopping never deletes them. Names a feature already used, such as `cdn.sqlite`, stay where they are.
- **Its words come with it.** `about` is the line on its row in Settings. `losing(self)` says what turning it off touches, such as "12 links", and `without` what happens to that. The dashboard has none of these itself, so a Desktop or Remote Connect that is older than the machine still explains a feature it has never seen.
- **`ownSwitch: true`** is for a feature that already has a switch on its own page, such as off-site copies. Settings › Features leaves it out while it runs, so there aren't two switches for one thing, and lists it when it is off or has failed.
- **`ownerOnly: true`** means no agent can turn it on, whatever access it has. SSH for agents has it: an agent must never open machines to itself.
- **`clear(ctx)`** removes what can outlive Tubs itself, such as a container. It runs when Tubs starts and the module is off: Tubs may have been killed, or an older version may have run the feature meanwhile. Tubs doesn't wait for it. If it fails, the module says `failed`, and turning it off again retries.

`tubd/module` is an entry in `package.json`, so it works in the repo, the image and Desktop's copy. A copy outside the program gets a `node_modules/tubd` link beside it, which makes both share the core's own errors and types. Every copy needs a folder of its own, because Node never reads the same file twice. Both were tried on Node 22.23.2, which Tubs runs.

## Starting and stopping
States are `off`, `starting`, `on`, `stopping` and `failed`, with the reason. Changes to one module run one after another.

**Stopping** happens in this order, because closing a server directly cuts downloads short:
1. New actions get a 409 that says how to turn it on, and new requests to its port get a 503.
2. Work already running has five seconds to finish.
3. Whatever is left is cut off, and everything is undone in reverse.

If something can't be undone, such as a container that won't go, the module says `failed` with the reason and turning it off again retries only that. It can also be turned back on: what still can't be undone, because Cloudflare is down for example, is tried again at the next stop and doesn't hold the start up.

**Replacing** loads the new copy and checks its actions before stopping the old one, so a broken copy never causes a gap. If the old one can't be stopped or the new one doesn't start, the old one starts again. A request that was still coming in for the old copy gets a 409 that says to try again.

**The choice** of on or off is kept in `.tubd/modules.json`. A module that isn't listed is on. If the file can't be read, no optional module starts and each says why, so a damaged file can't put something back online. A version of Tubs from before modules ignores the file, so going back to one turns the CDN on again.

**The API** gains `GET /v1/modules` and `PUT /v1/modules/:id` with `{on}`, which answers once the change is done. Asking for the state a failed module should be in tries again. It is in the same access group as the CDN's actions, so agents need full access. Turning one on or off leaves an entry in the activity feed that names the feature, so dashboards open elsewhere follow. While a module is off, `GET /v1/actions` lists its actions as not allowed, with the reason, and MCP leaves them out of its tools.

Sign-in, tubs, addresses and the dashboard are the core. They can't be turned off.

## The CDN
- Off takes its address out of the routes but keeps the DNS record. The address stays reserved, also after a restart, so no tub can take it.
- Publishing the address stays in the background. Cloudflare being down is logged and doesn't make the CDN fail.
- Its database closes last, after the functions runtime and anything still uploading.
- A function call that ends after the stop must not start the idle timer again.
- `cdnHostname` moves to the core, which needs it before any module starts.
- Files that expire while it is off are removed when it is turned on, and are never served.

## Updates
The updates design rejects a version for every part, because every combination would need testing. Modules keep to that. Built-in modules have no version of their own and are tested and released as one set, and a changed module is still a change to `core`, which restarts Tubs but no tub.

This stage builds and tests replacing a running module from another folder. Where such a copy is kept, which copy wins when Tubs starts, and how it is fetched and signed belong to the updates design, if it takes this up. Node keeps the old code in memory until Tubs restarts. The code that loads such a copy sits with the tests (`tubd/test/load-module.ts`) until then: the updates design refuses an import it can't read in advance (`ops/imports.mjs`), and that rule is its own to change.

## What people see
- Settings › General gains one card with a row and a switch per module. CDN & Functions came first, then private registry access, alerts, off-site copies, SSH for agents, visitor analytics, GitHub and sharing. Off-site copies have their own switch in Settings › Off-site copies, so their row shows only while they aren't running.
- Turning one off asks first when something stops working, and says what, that apps using those links lose them too, and that files are kept. With nothing to lose it doesn't ask.
- While it is off, its page leaves the sidebar and search, in the dashboard and in Desktop. Opening its old address offers to turn it on, and still lists earlier site deployments.
- A failed module shows its reason on its row, with Try again.

The page itself stays in `app.js` for now, so a module with a page still touches the sidebar and search there. Building the one interface moves pages into their modules.

Astra writes the final words.

## Plugins, later
- **Plugins people make** run in containers of their own with only the permissions the owner approved. They send data and Tubs draws it, as tub widgets do now. Tubs controls Docker, so code inside it can take over the machine.
- **Elevated mode** loads a plugin through this same contract, inside Tubs. Approving one means trusting it with the whole machine, and the question says so.
  - It is off until someone types a one-time code printed by a command run on the machine, as `recover` does. An agent with full access can do anything the dashboard can, so a switch there would not keep agents out.
  - Tubs copies the plugin and what it depends on into a folder of its own, refuses links that lead out of it, and approves and loads that copy by the hash of its files.
  - If Tubs stops within two minutes of starting twice in a row, it starts without them.

## The next features
Each moves alone, in its own change, smallest ties first: registry logins, alerts, off-site snapshots, agent SSH, analytics, GitHub, sharing with friends, the mesh. `store.ts` is split last, once the app store has merged.

**The relay itself stays in the core.** It runs in containers of its own, each of its services has a switch, and the owner's apps and machines depend on it. What moved is sharing it with friends (`src/modules/sharing/`). Off, no friend gets in: the relay forgets who it let in, the channels to a friend's relay close, and a friend's domain is no longer offered. Shares, limits and addresses stay saved, a name lent out stays taken, and a friend who asks for a new one hears no. Turning Shebang Connect off still ends every share for good, whether sharing is on or not. An app here that got its MQTT or TURN login from a friend's relay keeps using it, as that connection never goes through Tubs.

## Checks
- The host alone: undoing in reverse, a start that fails halfway, a stop that can't finish and a start after it, what an earlier run left behind, two changes at once, a replacement that fails, and a damaged `modules.json`.
- A 32 MB download that is under way when the CDN is turned off arrives whole.
- A file is served, then refused while off with the port closed, no runtime container and no route, then served again at the same link. A tub can't take the address meanwhile, also after a restart.
- A newer copy of the CDN loaded from another folder replaces it while other actions keep answering.
- The import rule, over every module folder.
- Turning the CDN off and on doesn't change a running tub's start time.
- Shots on desktop and phone for on, off, asking and failed.
- The CDN, parity and docs tests pass, changed only where files moved.
- A before and after video.
