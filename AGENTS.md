# shebang tubs: notes for agents

The code and its tests are the reference. `README.md` explains the project and
`docs/design.md` the decisions. `DESIGN.md` is a different file: how the
dashboard looks and behaves.

## Checks

From `tubd/`:

- `npm test` and `npm run typecheck` after any change.
- `node test/edge-docker.ts` and `node test/auth-docker.ts` after changing
  tunnels, addresses or sign-in (real Docker, fake Cloudflare and providers).
- `node test/visits-docker.ts` after changing how addresses go through tubd's
  Caddy (real Docker, about a minute): no visit may fail while they move.
- `node test/ssh-docker.ts` after changing agents' SSH (real Docker: sshd, sudo
  and certificates between throwaway machines).
- `node test/ui/agent-access.ts` after changing what agents may open.
- `node test/ui/fleet-overview.ts` after changing Fleet's Overview.
- `node test/ui/fleet-machines.ts` after changing its list of machines.
- `node test/ui/remote-setup.ts` after changing first-run setup or Connect.
- `node test/ui/bar.ts` after changing the switcher or the bar over a machine's
  page (`web/fleet/bar.js`), and `node test/ui/nearby.ts` for where its menu
  leads from a machine's own page (`web/nearby.js`).
- `node test/ui/tunnels.ts` after changing the drawing on Settings › Network
  (`web/tunnel-map.js`) or a tunnel's switch.
- `node test/ui/older.ts` after adding a route the dashboard uses: Tubs Desktop
  and dash.tubs.dev open machines that still run Tubs 0.67.0.
- `node test/github-docker.ts` after changing deploys, history, snapshots or
  GitHub (real Docker, fake GitHub).
- `node test/console-docker.ts` after changing the console, the host tools
  (logs, waiting, stats, images, pause) or plain compose uploads (real Docker).
- `node test/disk-docker.ts` after changing disks or snapshots (real Docker,
  the host's systemd, a throwaway btrfs disk file).
- `node test/limits-docker.ts` after changing limits (real Docker and the
  host's systemd; needs Docker's systemd cgroup driver).
- `(cd ../cli && npm test)` after changing the shebang-tubs command line tool or
  the agent sign-in routes it calls.
- `npm run shots` after any change to `web/`. It opens every dashboard screen
  at desktop and phone sizes against a stand-in tubd (`test/ui/mock.ts`, real
  dashboard files and headers), writes `.shots/*.png` and a contact sheet
  `.shots/index.html`, and fails on a page error or sideways scrolling on a
  phone. `npm run shots -- settings tub` limits it to screens whose names
  contain those words.

## Before UI work

Read `DESIGN.md` before changing anything people see, starting with its ground
rules. Read it from the latest `main`, because this checkout can be weeks old:
`git fetch origin && git show origin/main:DESIGN.md`. Start the work from
`origin/main` too.

Have GPT-6.3 Astra write or review the words people read in the interface. Ask
it for short, plain and direct. If it isn't available, say so.

When Braven corrects a design and the correction would apply to other screens,
add it to `DESIGN.md` in the same change. Replace the rule it contradicts, so
the file never says both.

## Showing UI work

After a UI change, look at the shots for every screen the change touches,
desktop and mobile, and fix what is wrong before reporting. End the reply
with those screenshots (absolute paths, embedded as images) so Braven can
verify them. When a change adds a screen or a state (a dialog, an empty or
loading state), add it to `SCREENS` in `test/ui/shots.ts`, and teach the mock
the state if it needs one.

## Wording by hand

`tubd/test/ui/wording/` is a tub that shows every screen in
`test/ui/screens.ts` (the list `npm run shots` photographs) with an editor
over it, so Braven can click words and change them. Pack it with
`node test/ui/wording/pack.ts <folder>` and deploy that folder to testtub.
A tub's own port doesn't answer over the tailnet, so Braven opens it through
`tailscale serve` on its own HTTPS port, like testtub's dashboard
(`tailscale serve status` shows it).
His changes are in the tub's `data/edits.json`
(`shebang-tubs cat wording data/edits.json`): each one gives the words as
they were and as they should be, with any note. Carry them into
`web/app.js`, then pack and deploy again, and take the carried ones out of
the list (`PUT /wording/edits` on the tub with what is left), so his list
holds only what is still to do. Keep the tub current: after any change to
`web/` or `screens.ts`, pack and deploy it again, so he edits what ships.

## Deploying

The test instance (`testtub`, tailnet port 7071) takes changes first:
`docker compose -p testtub --env-file ~/testtub/.env -f compose.yaml up -d --build`
from the repo root. Braven's own instance (port 7070) is updated only when he
asks.
