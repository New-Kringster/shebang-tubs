# One UI for Tubs, Tubs Desktop and Remote Connect

Braven asked for this on 2026-12-29 and chose one UI with a copy in each app. Desktop draws it from its own files, dash.tubs.dev serves its own copy, and machines only send data. Desktop's one difference is setting up Tubs, with what belongs to that. A machine's own Tubs page shows the fleet and doesn't control the rest of it. A native phone app later draws its own screens from the same data.

A reviewer checked the first draft against the code. This version follows what they found.

## Today
| | Pages | Whose files |
|---|---|---|
| Tubs | The dashboard of one machine, with what it knows of its fleet | The machine's |
| Tubs Desktop | Its own Overview, Tubs, app page and Settings, for one or all machines. The dashboard opens from Machines, Fleet, CDN and **Everything else on** | Its own copy |
| dash.tubs.dev | A list of machines in a look of its own, then the machine's dashboard | Its own list, the machine's dashboard |

So a tub has two different pages in Desktop, and dash.tubs.dev looks like a third product. dash.tubs.dev also brings the dashboard's files from the machine through the tunnel. On testtub, with 15 tubs, those files are about 640 KB compressed and one compact reading of the machine is about 1.5 KB.

## Approach
1. **One machine always shows the Tubs dashboard. What's around it lists the machines and draws the pages for all of them. Chosen.** The dashboard already runs unchanged from Desktop's own files.
2. The dashboard asks the app around it for the machines, through requests on every machine's address. This was the first draft. Rejected: it puts a way to steer the app inside pages that show a machine's data.
3. One page that talks to every machine. Rejected: every request, terminal and upload in 18,000 lines would need to say which machine it means, and a flaw reached through one machine could reach the rest.

## How it works
**One machine: the dashboard.** Overview, Tubs, a tub, CDN, Fleet and Settings are the dashboard's own pages. Each machine keeps the address, cookies and storage it has now: a loopback port or its own HTTPS address in Desktop, `dash--….tubs.dev` on dash.tubs.dev.

**All machines: Fleet's pages,** Overview, Tubs, Machines and Settings, drawn with the dashboard's cards. The busiest machine decides the score and is named. Totals add up the machines that answer. Pressing a tub opens it on its machine, so a tub has one page.

**The frame** is the rail, the switcher and the pages above. Its code is in `tubd/web/fleet/`, beside the dashboard, and gets its data from whoever runs it:

| | Draws the frame | Machines and readings | Actions |
|---|---|---|---|
| Desktop | Its trusted window | `live.mjs`, as now | As now: start, stop, restart, shared settings |
| dash.tubs.dev | `dash.tubs.dev` itself | The service, in the same compact format | List, start and stop, as now. Settings open on the machine |
| A machine's own page | The dashboard | The fleet it knows | None. Another machine opens at its own address and asks for its own sign-in |

**The switcher** is the mark at the top left. It lists Fleet and every machine with its icon and state. In Desktop it stays in the window, outside the machine's page. On a machine's page at dash.tubs.dev it lists names and states, and choosing one is a link back to dash.tubs.dev, which decides what opens. With one machine there is nothing to switch.

**When the dashboard can't open.** A machine that is off, too old, or shares only its readings shows the compact page: what is known, start and stop where allowed, and what to do about it.

**A newer UI on an older machine.** The oldest version that can be opened this way is 0.67.0. tubd answers a path it doesn't have with a bare `not_found`, so the UI learns what is missing from that answer (`OlderTubs` in `app.js`) and doesn't read the whole list of actions first. A part that can't be shown says to update Tubs, or stays away when there is nothing to say. Every page in the sidebar exists in 0.67.0; a new one has to leave the sidebar on a machine without it. `node test/ui/older.ts` opens today's pages against the actions of 0.67.0 (`test/ui/actions-0.67.0.txt`).

**Moving less data.** Files of the UI never come from a machine. Fleet's pages use compact readings only. A machine's Overview gets a compact reading of its own later, once its size through Connect has been measured.

## What stays Desktop's
Setting up Tubs on this computer, pairing a new machine, SSH to a machine itself, and defaults for new machines. They stay in the trusted window, which keeps its bridge. A machine's page has none.

## dash.tubs.dev
- **It serves the whole UI itself,** the network map included, with its own content policy. The version is fixed when the service is built and checked against the signed list of a release.
- **From a machine it passes on data only:** the API paths the UI uses, in the types they answer with. Anything else is refused or offered as a download. Whatever a machine sends is marked so that a browser won't run it. Desktop's page handler gets the same rules.
- **Fleet's actions** keep the check on where a request comes from, gain a header that another site can't send, and are tied to the signed-in account and to what that machine allowed. Every machine's address counts as another site.
- **Signing in shows what it showed before:** machines, their tubs' names and states, start and stop. Usage, web addresses and recent changes wait for a fresh proof of who you are, for up to an hour. Owners allowed those for Tubs Desktop, and a sign-in alone shouldn't widen that. Logs, a tub's details and files stay on the machine's own page.
- Controlling a machine still asks for a fresh proof of who you are, for that machine, for up to an hour. The time left and **End** move from a strip over the page into the switcher, and show by themselves in the last five minutes.
- Signing in to Cloudflare or GitHub from a machine's page, downloads and signing out keep working. Each gets a test before the files change over.

## The tunnel, drawn
**Settings › Network** shows each domain as a line from the internet to this machine and on to the tubs behind it.
- **A switch on each tunnel** pauses it: its connector stops, and the tunnel, its DNS records and every address stay. The choice is kept with the domain, and nothing starts the connector again meanwhile: not a restart, a changed address or an update. Disconnecting for good stays a separate button.
- **tubs.dev** keeps the name and addresses while it's paused. Ports shared through it stop too, which the question says. Turning it on checks that the name is still this machine's.
- **A domain behind your own proxy** has no connector, so it has no switch. Its addresses can be paused one by one, as now.
- **Dragging the end of a line to another tub** points that address there, in one step that either happens completely or not at all. A menu on the address does the same, for a keyboard or a phone.
- **Pausing the tunnel this page came through** cuts you off. Tubs names another way in that works right now, such as Shebang Connect, and without one it doesn't offer the pause here.

It is a setting of the machine, so it's in all three apps.

## Order
Each step ships by itself and works with older versions of the rest.
1. **Desktop: one machine is its dashboard.** Its own Overview, Tubs, app page and Settings stay for Fleet and for machines whose dashboard can't open.
2. **Fleet's pages** move to `tubd/web/fleet/` and take the dashboard's look. Desktop's own go away.
3. **dash.tubs.dev** serves the UI and Fleet's pages. Its own list goes away.
4. **A machine's own page** gets the switcher.
5. **The tunnel drawing.**

The Tubs and Store pages in `app.js` belong to the app store work until it merges. Nothing here changes them.

## Checks
- The same screens are photographed in Tubs, Desktop and dash.tubs.dev, on desktop and phone sizes. Only the switcher and Desktop's extra entries may differ.
- A machine that is off, one too old, one that shares readings only, one with a feature off, and two with the same name.
- A machine that answers with a page, a script or a redirect: none of them runs or leads anywhere.
- A page on one machine's address can't act on another machine, or on Fleet.
- What a minute on Overview sends through Connect, before and after.
- Pausing a tunnel keeps its DNS records and addresses, over a restart, an update and a changed address.
- A before and after video for each step.
