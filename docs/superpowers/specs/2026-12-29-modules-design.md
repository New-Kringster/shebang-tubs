# Modules: Tubs features that start, stop and update on their own

Braven asked for this on 2026-12-29 and agreed the order of work. This document sets the rules and moves the first feature, the CDN.

## Why
Tubs' features are wired together by hand in `main.ts`, and most of them live in `store.ts`. One can't be stopped, replaced or left out without restarting everything. Braven wants each to be a module that can be started, stopped and updated while the rest runs, and later wants people to make their own.

## Braven's decisions
- Each feature becomes a module that starts, stops and updates while the rest of Tubs runs.
- Develop goes first, then these rules and one real feature, then one interface for Tubs, Desktop and Remote Connect, then the other features one at a time with `store.ts` last, then plugins people make.
- An elevated plugins mode lets a plugin load into the program itself, for someone building on Tubs without forking it.

Everything else here is a proposal.

## Goals
- Turning the CDN off frees its port, timers and functions runtime, and turning it on brings back every file at the same link. No tub restarts and the dashboard stays up.
- A newer copy of a module replaces the running one without restarting Tubs. If the newer one can't start, the old one returns by itself.
- A module that fails to start says so and takes nothing else down.
- Adding a module means adding a folder and one line.

## Not in scope
- Fetching a module on its own. That belongs to the updater (see Updates).
- Plugins people make, and elevated mode. They come last, but the contract is shaped for them now.
- Moving any feature other than the CDN.

## What would make this a failure
- A stopped module leaves a port, timer, container or route behind.
- Someone turns the CDN off and loses files.
- The rules need so much ceremony that the next feature is harder to move than to leave.

## Approaches
1. **Modules inside the program, each undone completely when it stops. Chosen.** This is how DeepSeek Harness works. It costs no memory, and calls between features stay plain function calls. A module that loops or runs out of memory still takes Tubs down, which is acceptable for code we test and release ourselves.
2. A process for every module. It contains crashes, but each needs about 45 MB, and `store.ts` would have to be split across processes before anything worked.
3. A container for every module. Right for code nobody has checked, so plugins people make use it. Too heavy for our own.

## The contract
A module is a folder, `tubd/src/modules/<id>/`, whose `module.ts` exports one definition:

```ts
import { defineModule } from 'tubd/module';

export default defineModule({
  id: 'cdn',
  title: 'CDN & Functions',
  needs: ['cdn-address', 'sites-runtime'],
  actions: cdnActions,
  async start(ctx) {
    const cdn = new Cdn(ctx.file('cdn.sqlite'), ...);
    ctx.onStop(() => cdn.close());
    ctx.every(60_000, () => cdn.sweep());
    await ctx.listen(port, (req, res) => cdn.serve(req, res));
    return cdn;
  },
});
```

- **Nothing happens on import.** Work begins in `start` and nowhere else.
- **Everything a module adds goes through `ctx`:** listeners, timers and `onStop`. When it stops, they are undone in reverse order. If `start` fails halfway, what it had added is undone too.
- **Its actions** are the same `action()` definitions as today, so the API, MCP, the command line and the docs keep working unchanged. Their handler receives what `start` returned. While the module is off, they answer 409 with how to turn it on, and agents don't see them as tools.
- **It imports** its own files, Node, and `tubd/module`, which holds what the core offers modules. A test fails on any other import. The core never imports from a module, apart from the list of built-in ones.
- **It reaches other features by name.** `needs` lists them, and `ctx.use(name)` returns one. The core provides some, and a module can provide its own. A module whose need is missing waits and starts when it arrives. When a need stops, whatever uses it stops first.
- **It owns its files** in `.tubd` and keeps them when it stops. The CDN keeps `cdn.sqlite` where it is, so nothing moves and an older version still opens it.

`tubd/module` resolves to the core's own copy, even for a module loaded from outside the program, so both share the same error and action types. Tried on Node 22.23.2, which Tubs runs.

## States
`off`, `starting`, `on`, `stopping`, `waiting` (for a need) and `failed` (with the reason). One change at a time per module. The choice of on or off is kept in `.tubd/modules.json`, where a module that isn't listed is on. A failed module keeps its choice and is tried again when Tubs starts or the owner presses its switch.

The API gains `GET /v1/modules` and `PUT /v1/modules/:id`. Only the owner can change one, not agents.

Sign-in, tubs, addresses and the dashboard are the core. They can't be turned off.

## Updates
The updates design rejects a version for every part, because every combination would need testing. Modules keep to that:

- Built-in modules have no version of their own. They are tested and released as one set.
- Modules are not parts of the signed list. They stay inside `core`, which can later name each module's hash. When only modules changed, the updater hands Tubs the new folders and each is swapped in place, with no core restart.
- That needs a second format of the list before the updater ships, while no instance installs from the first. Today a core refuses a whole list when a part it knows needs one it doesn't, and a newer core can't read an older list. Format 2 accepts names it doesn't know, treats a missing part as absent, refuses only the part whose `needs` can't be met, and records what is installed per part. The updates thread found this and builds it.
- Plugins people make never enter that list. They get their own, with their own keys.
- The swap is built and tested now: stop the old, start the new, and return to the old if that fails. Fetching and signing stay with the updater.
- Node keeps the old code in memory until Tubs next restarts. That is under a megabyte per swap.

## What people see
- Settings gains one card with a row and a switch per module. The CDN is the only row until the next feature moves.
- Turning one off asks first and says what stops, such as "12 links stop working". It says files are kept.
- While it is off, its page leaves the sidebar and search, in the dashboard and in Desktop. Opening its old address offers to turn it on.
- A failed module shows its reason on its row.

Astra writes the final words.

## Plugins, later
- **Plugins people make** run in containers of their own with only the permissions the owner approved. They send data and Tubs draws it, as tub widgets do now. Tubs controls Docker, so code inside it can take over the machine.
- **Elevated mode** loads a plugin through this same contract, inside Tubs. It is off until the owner turns it on, on that machine and signed in. Agents and remote control can't. Each plugin is approved by the hash of its files, so a changed one asks again. If Tubs fails to start twice in a row, it starts without them.

## The next features
Each moves alone, in its own change, smallest ties first: registry logins, alerts, off-site snapshots, agent SSH, analytics, GitHub, the relay, the mesh. `store.ts` is split last, once the app store has merged.

## Checks
- The host alone: undoing in reverse, a start that fails halfway, needs that arrive late or stop, two changes at once, and a swap that fails.
- The CDN: a file served, then refused while off with the port closed and no runtime container left, then served again at the same link. A newer copy loaded from another folder replaces it while a request to another action keeps answering.
- The import rule, over every module folder.
- Turning the CDN off and on while a tub runs doesn't change the tub's start time.
- Shots on desktop and phone for on, off, asking, waiting and failed.
- Existing CDN, parity and docs tests pass unchanged, apart from where files moved.
- A before and after video.
