# Fleet dashboard, one switcher and automatic leaders

Approved by the user on 2026-12-22. Additions from the approval are marked (+).

## Why
The user preferred the look of the 0.3.0 dashboard, but not that it was an embedded page that knew one server. The app should be easy to understand: at any moment it is obvious which machine you are looking at.

## Goals
- One native dashboard in the earlier design (Stress-o-meter, Tubbie, sea, resource cards, tubs, activity) for all servers together or for one.
- (+) The mark at the top left says which system you are managing, and is the way to switch. It lists **Fleet** and every machine.
- (+) Fleet also has settings for every machine. A toggle that differs between machines sits in the middle and says how many are on.
- (+) Each machine's own icon and color identify it everywhere. Opening a tub switches the top left to the machine it runs on.
- "How will you use Tubs?" returns with Remote control selected. The shorter steps stay.
- The tub leader is chosen automatically and moves when needed.

## Not in scope
Moving apps between servers. Changing settings through Shebang Connect: its approval covers viewing, start and stop only, so settings need a direct sign-in to that machine.

## Approaches
1. Embed the web dashboard again. Rejected: it knows one server, and needs a direct connection.
2. Draw the same design natively from the existing typed machine views. **Chosen.** Works direct and through Connect.
3. Build a fleet page into tubd and show that. Rejected: a leader would need every machine's readings and a new trust path.

## Decisions
- **Score:** the busiest server decides the number and is named. An average would hide a full disk. Capacity cards add up servers; CPU is weighted by cores.
- **Scope** is `fleet` or one machine and is remembered. Overview, Tubs and Settings follow it. The page that lists machines is called **Machines**, so "Fleet" means one thing.
- **Leaving a tub:** Back returns to where it was opened from, including Fleet.
- **Mixed toggle:** choosing it turns the setting on everywhere, then off. A row expands to one switch per machine. Machines that can't be reached directly are named and left alone. A failed change shows on that machine and the toggle goes back to the truth.
- **Settings shared across machines:** alert events, house rules and a disk of its own for new tubs. Things that publish an address, change the network or grant access stay on each machine.
- **Leader with an account:** Connect elects among online Full Tubs machines that support it. Always-on machines come first, then those the owner approved as a leader, then the one that has been in the fleet longest. The one that leads keeps the role while it stays connected. When its connection closes, for a restart or an update, another takes over at once. One that vanishes is replaced when its lease ends (35 s). A returning machine doesn't take the role back, except that an always-on machine replaces a laptop after ten steady minutes. The owner can still choose one.
- **Leader without an account:** a backup takes over fully only when the leader has been missing for 90 seconds, and more than half of the fleet has reported to the backup for the last 60 without reaching the leader. With two machines it stays a backup. The owner allows a backup in the invitation, and from then on it is trusted as a leader.
- **Older machines** keep the role they were given and still work.

## Checks
Unit tests for the election, handover, split fleets, merged readings and mixed settings. The window suites on Linux with three sample machines, one only reachable through Connect. Screenshots at phone, narrow and full size.
