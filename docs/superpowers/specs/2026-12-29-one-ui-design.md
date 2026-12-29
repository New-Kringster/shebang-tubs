# One UI for Tubs, Tubs Desktop and Remote Connect

Braven asked for this on 2026-12-29 and chose one UI with a copy in each app. Desktop draws it from its own files, dash.tubs.dev serves its own copy, and machines only send data. Desktop's one difference is setting up Tubs, with what belongs to that. A machine's own Tubs page shows the fleet and doesn't control the rest of it. A native phone app later draws its own screens from the same data.

## Today
| | Pages | Whose files |
|---|---|---|
| Tubs | The dashboard, for one machine | The machine's |
| Tubs Desktop | Its own Overview, Tubs, app page and Settings for one or all machines, then the dashboard behind **Everything else on** | Its own copy |
| dash.tubs.dev | A list of machines in a look of its own, then the machine's dashboard | Its own list, the machine's dashboard |

So a tub has two different pages in Desktop, and dash.tubs.dev looks like a third product. It also sends the dashboard's files, about 640 KB compressed, from the machine through the tunnel. One refresh in the compact format is about 1.5 KB.

## Approach
1. **The dashboard learns about the other machines, and each app hands it the list. Chosen.** The dashboard already runs unchanged in Desktop, on an address of its own per machine. What's missing is a machine switcher and the pages for all machines together.
2. One page that talks to every machine at once. Rejected: every request, terminal and upload in 18,000 lines would need to say which machine it means, and a mistake would act on the wrong one. All machines would also share one browser origin, so a flaw reached through one machine could reach the rest.
3. Bring Desktop's pages up to the dashboard's level. Rejected: that keeps two UIs.

## How it works
**One folder,** `tubd/web`, is the UI everywhere.

**Each machine keeps an address of its own:** `127.0.0.1:<port>` in Desktop, `dash--….tubs.dev` on dash.tubs.dev, its own address otherwise. `/v1/…` on that address is that machine, as now. Nothing in the existing pages changes for this.

**Fleet has an address too:** a page of Desktop's own, and `dash.tubs.dev` itself. There the same files show Overview, Tubs, Machines and Settings for all machines together. No `/v1/` exists there.

**The app around the page answers `/.fleet/…`** on every one of those addresses, before anything reaches a machine:

| Request | Answer |
|---|---|
| `GET /.fleet` | Which app this is, what it can do beyond the dashboard, and the machines: id, name, icon, color, whether it's reachable, and what this person may do there |
| `POST /.fleet/open` with a machine, and a tub if there is one | Goes there. Desktop swaps the page and a browser gets the address |
| `GET /.fleet/view` | Fleet's address only: the compact view of one machine (`machine-view.mjs`) |
| `POST /.fleet/action` | Fleet's address only: start, stop or restart one tub, or change one shared setting |

Desktop answers from its main process, dash.tubs.dev from its server, and a machine's own tubd from the fleet it knows, with only the first two. This is how that page shows the fleet and controls none of it: opening another machine there leads to that machine's own sign-in.

**The switcher** is the mark at the top of the rail. It shows the machine's icon and opens a list of Fleet and every machine. With one machine it stays the plain mark it is now.

**Fleet's pages** come from Desktop, redrawn with the dashboard's own cards: the busiest machine decides the score and is named, totals add up the machines that answer, and tubs are grouped by machine. A tub opens on its machine, so it has one page everywhere.

**Older machines.** The UI in Desktop and dash.tubs.dev may be newer than a machine. The session says which features a machine has, and a page whose request a machine doesn't know leaves the sidebar. A machine too old for the dashboard gets the compact page and a suggestion to update.

**Moving less data.** On a machine's address, Overview refreshes from the compact view when the connection goes through Connect. Files, settings and terminals use the full API when opened.

## What stays Desktop's
Setting up Tubs on this computer, pairing a new machine, SSH to a machine itself, and defaults for new machines. They open from the same rail and live in a page of their own that no machine's address can reach. `GET /.fleet` names them, so the rail and search show them only there.

## dash.tubs.dev
- It serves the files of a published Tubs version, fixed when the service is built and checked against the signed list. It stops passing on a machine's pages: only its data, and any page in an answer is shown without the right to run anything.
- Controlling a machine still asks for a fresh proof of who you are, for that machine, for up to an hour. The time left moves from a strip over the page into the switcher, and shows by itself in the last five minutes.

## The tunnel, drawn
**Settings › Network** shows each domain as a line from the internet to this machine and on to the tubs behind it.
- **A switch on each domain** pauses it. The connector stops, and the tunnel, its DNS records and every address stay, so turning it on takes seconds. Disconnecting for good stays a separate button.
- **Dragging the end of a line to another tub** points that address there. The same is possible from a menu on the address, for a keyboard or a phone.
- **Pausing the address you are using** says so first, and names another way back in. If there's none, it isn't offered: Desktop and a page on the local network always have one.

It is a setting of the machine, so it's in all three apps.

## Security
- A machine's data can't run as code: the files come from the app, and the page allows no script from a machine.
- A page on a machine's address gets names and states of the other machines and can't act on them. Only a press opens another one.
- Fleet's address accepts actions only from its own page, one machine and one tub at a time, with the rights that machine gave.
- Setup, pairing and SSH to a machine keep Desktop's narrow bridge. The dashboard still has none.

## Order
Each step ships by itself and works with the older apps.
1. The list and the switcher, first on a machine's own page.
2. Fleet's pages, in `tubd/web/fleet/`.
3. Desktop uses them. Its own Overview, Tubs, app page, Settings and Machines go away.
4. dash.tubs.dev uses them. Its own list goes away.
5. The tunnel drawing.

The Tubs and Store pages belong to the app store work until it merges. Steps 1 and 2 add files beside them and touch `app.js` only at the rail.

## Checks
- The same list of screens is photographed as Tubs, Desktop and dash.tubs.dev, at desktop and phone size, and compared: only the switcher and Desktop's extra entries may differ.
- One machine that is off, one too old, one with a feature turned off, and two with the same name.
- From a machine's address, `/.fleet/view` and `/.fleet/action` are refused, in each of the three apps.
- A machine that answers with a page and a script: neither runs.
- What a minute on Overview sends through Connect, before and after.
- Pausing a tunnel keeps its DNS records and addresses, over a restart too.
- A before and after video for each step.
