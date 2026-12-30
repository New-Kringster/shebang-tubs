# Tubs Desktop

Local development build for Windows, macOS and Linux. Run from this directory with Node 22.18+ and the current shebang-tubs and shebang-services checkouts side by side.

```sh
npm ci
npm install --prefix tools
npm start
```

The second install provisions Electron separately. For offline development, use an extracted Electron distribution in `.runtime/` or point `ELECTRON_PATH` at its executable. The app loads the setup adapter from this checkout and the preferences client from the sibling services checkout. It keeps local defaults and direct dashboards usable when either optional integration is absent. The assets step reads the dashboard’s Archivo font, artwork and brand and bundles the Lucide icons locally.

## Choose how to use this computer

On a new computer Desktop asks **How will you use Tubs?** **Remote control** is selected, so **Continue** and a sign-in are enough to reach the dashboard. **Full Tubs** also runs apps on this computer. It uses the Docker that already runs or installs a private engine, names the machine after this computer and skips the optional setup guide. With an account, **Let me control this computer from my other devices** is ticked and visible before anything starts. It covers list, start, stop and the live view. **Continue without an account** keeps everything local.

It asks more only when it can't know: an existing Tubs installation on port 7070, a failed download or a stopped Docker Desktop. **Run apps on this computer too** on the Machines page and **Defaults → Change mode** offer the same choices later.

**Choose every setting myself** on the Full Tubs screen starts the step by step setup described below. **Make it yours** comes first. The device name, icon and color identify this computer everywhere in the app. Desktop previews the short machine name before you continue. Use **Defaults → Edit device** to change it before creating a local controller.

Both modes include the dashboard, Machines, Terminal and Connect. The mode stays in this Desktop profile. It never travels with defaults sync or pairing.

**Remote control** offers **Shebang Connect** to find your fleet by account and **Tub leader** for a direct dashboard address. **Setup later** opens Machines without connecting. Pair a machine from Machines when you’re ready. This mode skips Docker checks and hides the profile's local controller. Existing apps keep running. Switching back restores the same private volume. Choosing this mode grants no remote access, SSH or sudo privileges.

Upgrading a profile with an existing local controller keeps Full Tubs. Profiles with saved direct connections only start in Remote control. A profile with neither still gets the choice.

## Run Tubs here

Choose **Full Tubs → Set up Docker**. Tubs downloads the tools, checks them and starts Docker Engine in the background. Keep the computer online. **Continue** opens the connection choices. An already running local Engine can go straight to **Continue**. When Docker Desktop is running, you can choose **Use existing Docker**. Existing controllers stay on the engine that holds their apps and data.

- **macOS** uses Colima and Lima with Apple Virtualization. The Apple Silicon download is about 477 MB. No Homebrew installation or Docker Desktop window is required.
- **Linux** uses KVM and QEMU. The user needs access to KVM. On supported apt and dnf systems, Tubs asks the desktop authorization service to install missing virtualization tools. A fixed Bash launcher closes inherited Chromium file descriptors before starting a long-lived guest.
- **Windows** uses a separate WSL 2 distribution. Windows may ask to enable WSL and restart. The distribution has Windows drive mounting and interop disabled. Its package installation requires network access.

On Mac and Linux, allow at least 6 GB of free disk space to begin. The Linux VM uses 2 CPUs, 4 GB of memory and a virtual disk that can grow to 32 GB. Downloads are pinned by SHA-256. The private engine has its own client, home and socket. It leaves your Docker context, SSH configuration and home directory mounts alone. Full Tubs restarts the engine when needed. Choosing Remote control during setup skips installation.

The first build provisions Compose, Git and the server tools inside the controller. It can require network access. An existing engine must be reachable through a local Unix socket or named pipe. Docker access grants broad control of the engine. Use a trusted local engine.

Choose **Shebang Connect**, **Connect to a Tub leader** or **Continue without connecting**. Full Tubs accepts a private invitation from a leader. Tubs picks the computer's role: the leader of a new fleet, a node when a leader is known, or a backup when the invitation allows it. With Shebang Connect, **Allow remote control** is on by default. If offered, **Sync my dashboard defaults** is optional. Select **Start Tubs** or **Join and start**. Existing installations keep their role and access until their owner changes them.

The dashboard starts private. The welcome screens cover optional Shebang services, web addresses, app sign-in, GitHub, house rules and agents. Select **I don't have a domain name** to see local options. **Skip** moves forward and **Open dashboard** finishes early. Closing Desktop during setup saves the step. Unsaved fields can still be lost.

On macOS you can open Tubs Desktop in Finder. If you choose an existing Docker Desktop engine, the app locates its command and credential helper without changing your shell. On Docker Desktop, the shared server for files-only sites publishes active ports on `127.0.0.1` so you can open the site links on the computer. You can leave Docker Desktop’s host networking setting off. Adding or removing a port briefly restarts the shared server.

If a local Tubs installation is detected on port 7070, **Open existing Tubs** uses its ordinary sign-in. **Run a separate instance** creates an independent private controller. Starting Desktop by itself never replaces an existing installation. Fleet and remote connections remain usable without Docker.

- The profile records its engine, controller and private owner proof in `this-computer.json`. Keep this file private. The dashboard listens on a dedicated loopback port. The proof travels through Docker to the controller’s private socket. Browser sessions use ordinary owner cookies. **Sign out** persists across restarts. **Sign in here** resumes the local owner session.
- **Settings → Account → Switch to a password** replaces automatic Desktop sign-in. For recovery, use **Recover access** and the code in the indicated controller’s Docker logs. With a private engine on Mac or Linux, run that command through the private client below. Keep the code and logs private.

  The engine folder is `~/Library/Tubs/<profile>` on macOS or `~/.local/share/tubs/<profile>` on Linux. The socket in `docker-engine.json` identifies the correct folder. Replace the placeholders with the folder names and the container ID from the recovery screen.

  ```sh
  root="$HOME/Library/Tubs/<profile>"
  "$root/<tools>/bin/docker" --host "unix://$root/vm/default/docker.sock" logs "<container-id>"
  ```

- The controller mounts its own labelled volume and the engine socket. Apps keep running after you quit Desktop or **Stop dashboard**. **Start dashboard** resumes the controller. **Restore dashboard** reuses the volume if the controller was removed. **Update dashboard** builds a changed bundle before replacing the controller. Back up your data before removing Docker volumes or deleting the Desktop profile.

## Machine and app pages

The icon at the top left shows the machine you are looking at in its own icon and color. Select it to change machines. Each machine opens its own dashboard, with **Overview**, **Tubs**, **Network** and **Settings**, and **CDN** where it has one.

Choose **Fleet** to see every machine together.

- **Overview** has the Stress-o-meter, resource cards, tubs and activity. The score follows the busiest machine and names it. An average would hide a full disk. Totals add up the machines that answer now.
- **Tubs** lists apps grouped by machine. Open a tub to go straight to it in its machine's dashboard. **Back to Fleet** at the top takes you back.
- **Settings** has alerts, house rules and a disk of its own for new tubs. A switch in the middle means the machines differ. Choose **Show differences** to expand the affected rows and jump to the first one. Each machine has its own switch there. The shared switch turns the setting on for every machine listed for it. Press it again to turn it off. Desktop names machines that refuse the change. Linked machines with remote control on use your existing sign-in.

Desktop draws Fleet itself from typed readings. Nothing from a machine's web page is loaded there. The last page opens again on relaunch, including the tub you were on. **⌘K** or **Ctrl+K** finds a machine, app or tool.

### How a machine is reached

Every machine on the account with remote control on is fully usable, with nothing to configure. `src/gateway.mjs` gives each one an address on this computer, `http://127.0.0.1:<port>`, and the rest of the app uses that like any other dashboard.

- **Route.** A link is one stream of HTTP/2 to the machine (`src/link.mjs`, and `desktop-link.ts` in tubd). Desktop signs in through Connect first. Once it has a session, it tries the machine’s own addresses first. Without an answer in 1.2 seconds it goes through Shebang Connect, and moves to a direct link later. An open terminal stays on the link it started on. A start or stop is sent once, on one route.
- **Session.** The machine gives Desktop a session over the Connect link, because Connect has verified the account. It lasts 24 hours and is extended while in use, up to 7 days. Direct links are encrypted with a key made from that session. Sessions stay in memory and are returned on sign-out.
- **The local address** answers only to a random key that Desktop puts in its own browser partition. The machine's session never reaches a page.
- **Turning it off** on either end closes the links and sessions at once. Only the machine itself can turn it on again.
- **Trust.** Connect carries the traffic when there is no direct route and could read it. It stores none of it. Anyone who can sign in to the account in Tubs Desktop has the same control. The account's sign-in page says so, and someone who signed in with an older Desktop is told once.

A machine with an older tubd keeps names, start and stop, plus charts and logs where it allowed them. Its page suggests the update.

`src/live.mjs` picks the route and polls, and `src/machine-view.mjs` defines the only fields allowed through. The same `machine-view.mjs` is used by tubd and the Connect service. Keep the three copies identical. `src/shared-settings.mjs` reads and changes shared settings.

Fleet's pages live beside the dashboard in [`tubd/web/fleet/`](../tubd/web/fleet/), so that Desktop and dash.tubs.dev draw the same ones. `readings.js` puts the machines together, `overview.js`, `live.js` and `settings.js` draw the pages, `switcher.js` is the menu at the top left, `rail.js` the one at the side, `machines.js` a row on the Machines page and `palette.js` the search. `live.js` also draws the readings shown when a machine's dashboard can't open. `marks.js` draws a tub's icon and state as its machine's dashboard does, from the same `tub-look.js`, `logos.js` and `rule-names.js`. `npm run assets` copies them into `ui/assets/` with the parts of the dashboard they use ([`fleet-ui.ts`](../tubd/scripts/fleet-ui.ts)), so run it after changing them. `ui/desktop.js` passes in what only Desktop has: its tools, and what it can do with a machine.

## Use the full dashboard

Choose a machine at the top left. The last page stays on screen, dimmed, while its dashboard opens. If the machine is off, unreachable or only shares readings through Connect, Desktop shows a small page of its own with whatever readings still arrive and tells you why. The dashboard opens by itself when Desktop can reach it again.

Choose **Add machine → Add existing** to open a running instance. The address starts at `http://127.0.0.1:7070` for a local installation. You can enter a forwarded loopback port or an HTTPS origin. If it is unreachable, use the switcher, retry or go to Machines.

Desktop draws the dashboard and network map from its installed copy of `tubd/web`. Update Desktop to get new designs on every machine. The selected machine supplies API data, file transfers and live terminal streams. Features still depend on its API version. Sign-in can open the account provider. On a narrow window choose **More** along the bottom for the other tools. Enter, Space and Down also open the switcher. While its menu is open, a still picture of the page stands behind it.

On a vertical monitor the full Desktop sidebar stays on the left. Overview puts Apps and Mesh next to one another below the main charts in both Standard and Advanced. This layout is applied by Desktop while viewing the dashboard, including on compatible older machines.

- Open a tub to see its address, usage and live logs, manage files and backups or change its settings. Use **Start**, **Stop** or **Restart** at the top. Under **Services**, choose the terminal beside a running service.
- Use **Search** or **Ctrl+K** (**⌘K** on Mac) for tubs, settings or Desktop tools. Desktop results appear when you type. Standalone browsers keep their own navigation.
- Looking at Fleet leaves the dashboard running. Go back to the same machine to pick up where you left off, including an open dialog or service terminal. A host SSH session still asks before disconnecting.
- Opening another machine closes the old dashboard. Tubs can prompt about unsaved changes or unfinished downloads. Each machine has separate persistent cookies and storage. Removing its direct connection clears that storage. Sign-in redirects stay in the same partition. Links to the browser require confirmation and downloads use the system save dialog.
- The window owns navigation and the machine picker. The dashboard has no Desktop bridge. It can report the available sections and badge count. An isolated preload copies only small rendered icons and forwards user choices from search. The trusted window chooses the target machine and checks available actions.

The asset build reuses the dashboard's frame, rail, control and wordmark rules from `tide.css` and `style.css`, plus the sailor hat, Tubbie and Archivo from the same checkout. It does not bundle a second dashboard implementation.

## Terminals

For a service, open its tub and choose **Terminal** beside the service. To pick a different machine or open an SSH session, choose **Terminal** in the sidebar or on a machine card. Check the machine name before connecting. Desktop remembers the type of shell you used on it.

- **Host SSH** opens a web terminal inside Desktop with the system OpenSSH client. Enter the SSH host, port and username yourself and confirm the destination. A dashboard URL may point to a proxy, so Desktop never guesses an SSH host from it. Host SSH works for any fleet entry with a separately reachable SSH server. SSH connects from this computer, independently of Shebang Connect.
- **Tub services** loads automatically and needs no other sign-in. Find the tub and select a running service to open its terminal. A search box appears above lists with more than six services. Desktop rechecks the service before opening the dashboard console. The machine handles authorization, terminal availability and the WebSocket. If the service does not open automatically, choose it in Console and press Open terminal. Shebang Connect can read terminal input and output when it relays the session.

Host SSH needs the system OpenSSH client, an existing verified host key and a usable key or SSH agent. Verify the fingerprint independently before trusting a new key. Desktop disables SSH configuration files, forwarding and password prompts. For custom ports, verify the same host and port you enter here. Remembering an address saves only its hostname, username and port in the local machine record. It is optional and unavailable for temporary portal entries. Signing in to Tubs does not grant SSH access.

Desktop runs one foreground SSH session at a time. Leaving it asks to disconnect. The local xterm display resizes with the window. OpenSSH requests a remote TTY over pipes, so the remote program may retain its default rows and columns. This web terminal is part of Desktop and does not start a browser-accessible SSH server.

## Tunnel

Open **Tunnel** to see which private network this computer is on. The cable connects this computer to a socket. Each machine has one socket per active private network. Machines on the same Shebang account share a network called **Shebang services**.

- Turn the switch off to disconnect. This computer keeps its place and address and stays disconnected after a restart. Switching on or off needs no password.
- Drag the cable to another socket or click the socket to move. Moving between networks on the same machine needs no password. Moving to another machine requires this computer’s password because the tunnel runs as a system service. This computer then leaves the previous machine’s network.
- If you set up the tunnel in a terminal, choose **Allow** once to let Tubs switch it on and off.
- Choose **Remove from network** to leave the network and remove the service.

Only online machines you can manage from this computer appear here. To join a network, this computer must be able to reach the machine’s own address.

Tunnel works on Linux and macOS. It’s not available on Windows yet.

## Set up a machine

- **Add machine → Install on a new server** creates a single-use invitation. Choose **Local only** or sign in for **Shebang Connect**. Review **New machine defaults**, choose **Get install command → Copy command** and paste it into the server console or SSH session from the Tubs checkout. Both paths match automatically. Treat the command and shell history as secrets. A failed Desktop invitation cannot become a website installation.
- Leave Desktop open while a website installer runs nearby. Choose **Pair** in the floating alert or select a machine from the nearby count. Dismissing the alert leaves the installer available there. Cancel returns to your previous work. To stop listening, turn off **Connect → Nearby machines**.
- **Add machine → Installed from website** requires the server’s eight digits on either path, including after discovery or manual address entry. For a private browser setup, follow [the installer’s forwarding instructions](../setup/README.md) before opening the printed link. Desktop can open that exact loopback link from the clipboard. It does not store the link. The browser also requires the eight digits.
- **Personalize** follows verified pairing. Tubs picks the fleet role. **Use an invitation** joins a private fleet without a Shebang account. If signed in with your fleet visible, **Allow remote control** is on by default and keeps the machine in Fleet. Turn it off to stay out of Fleet or to use an invitation. If joining fails, finish in **Fleet → Connect** on that machine. Select **Copy password**, save it in a password manager, check **I saved the password** and choose **Finish setup**. The main process copies it on request and clears an unchanged clipboard after a minute or completion. Clipboard history may keep copies. Only a confirmed setup adds a new machine. A lost response can leave a created owner, so retain the password and check the dashboard before retrying.
- On **Ready**, choose **Sign in** now or **View fleet** to come back later. **Sign in** and **Add existing** open the normal dashboard in an isolated browsing partition. For a private dashboard, enter your SSH host and username under **Forward a private dashboard with SSH**, then choose **Copy SSH command** and run it on this computer. Use an HTTPS origin or a forwarded loopback origin. The temporary pairing address closes after setup. Each machine gets its own dashboard cookies. Sign in to providers separately.

## Fleet and defaults

A leader keeps shared defaults and the device list. Open **Connect → This computer** to turn on Connect for an existing local controller. With Shebang Connect the leader is chosen automatically among the online Full Tubs machines, preferring ones that stay on. Another takes over when it goes offline or restarts, and apps stay where they are. **Settings → Tub leader** for Fleet shows who leads and can name one instead. The service checks the leader's copy first, falls back to its own and serializes preference writes. Fleet presence, remote control and coordination have separate permissions.

To connect directly, use **Fleet → Connect → Other ways to connect → Invite a device** on the private leader dashboard. The HTTPS address must be trusted and reachable from the new machine. Share the single-use link privately within 30 minutes. A direct backup also needs its own **Backup address** for peers to reach it. The leader handles membership, and a recently synchronized backup can serve existing members while the leader is down. With three or more machines the backup becomes the leader once most of the fleet has reached it for a minute and the leader has been missing for 90 seconds. With two it stays a backup, because neither can tell a broken network from a stopped machine. Allow a backup only on a machine you trust to lead. Joining a direct fleet shares no dashboard login or app control permission. Direct members appear under their machine in Fleet. Add and sign in to a direct dashboard to manage one.

**Defaults** offers **Sync with** a direct fleet when an eligible dashboard is available. A signed-in user can select **Use Shebang Connect** instead. The profile uses only the selected source. The direct client in `src/leader-defaults.mjs` uses an authenticated dashboard and revision checks. Local changes during an outage are retried. Divergent saved values need a user choice.

Choose **Sign in with Shebang** in **Machines** to see machines linked to the same account. Desktop checks for machines at sign-in, on focus and in the background. If the list is hidden, choose **Show machines here** in **Machines**. You can hide the list on this computer under **Connect**. **This computer** opens the private instance’s settings. Enable Connect there to add this computer to the fleet. A headless installation uses **Fleet → Connect**. Remote control is on by default when linking a machine. Existing approvals now include files and terminals, even for earlier Desktop sign-ins. To end access, choose **Machines → ⋯ → Remote control**. Turn it back on from the machine itself. **Machines → ⋯ → Remove from Fleet…** also unlinks the account and ends shared connections.

Direct and portal rows merge by verified directory ID. Each card shows up to eight apps with the running ones first. Select one to open its page. A machine reached by address only is checked before a write, and only an unreachable read moves to Connect. After a lost response, check the affected machine before retrying. Removing a direct connection clears its local session. An account entry can still appear.

Sherlock sign-in uses a system browser, PKCE, a temporary loopback callback and verified userinfo. The main process renews the session before expiry and verifies the same account before using new credentials. When Electron offers protected OS storage, the app remembers the account, sync permission and baseline in an encrypted file. On an unsupported backend, including Linux’s basic text backend, the session stays in memory. Signing out clears the retained session. The browser can have its own login.

After browser approval, Desktop returns to the front. Look for your email and **Sign out** under **Connect**. If Shebang Connect is unavailable, Desktop keeps the verified login and retries in the background. You can also choose **Retry now**. Local and direct dashboards remain available. A Fleet directory response of 403 or 404 removes remote controls. An expired token triggers one renewal attempt for a Fleet read. Desktop never repeats a start or stop command automatically. If the login expires or is revoked, Fleet shows **Session expired** with a sign-in button. Upgrading from 0.1.1 keeps the old login until it expires. The next sign-in enables automatic renewal.

**Defaults → Save defaults** keeps choices in this OS profile. Unsaved choices follow you between tabs for this session. Choose **Discard changes** to return to the saved values. **Enable sync** opts into automatic updates for this account. A fresh profile can adopt an existing cloud copy. Conflicting saved choices require a decision. **Sync options** lets you stop or delete the cloud copy. Deleting it leaves local choices intact. A new machine receives missing view, overview and settings choices on its first dashboard load. The domain answer is a hint. It never publishes a route. Credentials, permissions and machine identity stay separate.

An active direct dashboard on a compatible controller renews its existing 30-day owner session at most once per day, up to 90 days from sign-in. This requires the foreground dashboard and recent input. Background status checks never extend a session. Older controllers keep their own policy. The separate Shebang account can renew even while Fleet discovery is paused. Desktop retries an unavailable keychain, and explicit sign-out still removes the login.

## Packages and checks

Run `npm run package` on each target OS with its matching Electron runtime. Use a clean runtime directory. Move an earlier output aside before rebuilding. It first builds the program that holds this computer's tunnel ([`mesh/client`](../mesh/client)) with Go, or with Docker if Go isn't installed. There is none for Windows. Run `npm run mesh` for it alone. The native build script assembles the app, its production dependencies and only the necessary sibling adapters into `dist/<platform>-<arch>/`. Entry points are `Tubs Desktop.exe`, `Tubs Desktop.app` and `tubs-desktop`. macOS defaults to ad hoc signing. For builds from the same signer, set `TUBS_MAC_SIGN_IDENTITY` to the 40-character SHA-1 fingerprint of your installed code signing identity before packaging. Use the same identity and bundle ID for updates. Distribution and notarization are separate steps.

On macOS, [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) uses the **Tubs Desktop Safe Storage** item in the login keychain. An ad hoc update can look like a different application to Keychain. **Allow** works once. **Always Allow** is for a trusted app identity. After a denial, this launch pauses background retries until **Retry Keychain access** in Connect or Fleet, or an explicit sign-in. A saved encrypted login stays in place.

Linux needs a working Chromium sandbox. This workstation’s unpacked runtime uses a local symlink to its installed Chrome sandbox helper. That package depends on the helper’s path here. Use the target system’s supported Electron sandbox configuration for distribution. The app and smoke test keep sandboxing enabled.

```sh
npm test
npm run smoke
# On headless Linux, include the native package boot check
xvfb-run -a npm run smoke -- dist/linux-x64/tubs-desktop
xvfb-run -a -s '-screen 0 2000x2100x24' node test/onboarding.mjs
xvfb-run -a -s '-screen 0 2150x2640x24' node test/leader-setup.mjs
xvfb-run -a -s '-screen 0 2000x2100x24' node test/fleet-session.mjs
xvfb-run -a node test/live.mjs
xvfb-run -a -s '-screen 0 1600x1600x24' node test/tunnel.mjs
# With Docker on Linux: the Tunnel page's code against real networks
npm run mesh && node test/tunnel-docker.mjs
```

The tests use loopback fixtures, temporary profiles and the sibling services and tubd modules. Install those projects’ test dependencies first. The Electron harness is a separate entry point excluded from packaging. It uses the real setup peers and tubd session and upload handlers, with a disposable identity provider and workload store. The dashboard smoke test starts two loopback machines. The first refuses dashboard files so a remote UI dependency fails the test. It checks navigation at desktop and compact sizes, keyboard and mouse search, draft recovery, the native menu callbacks, restart, session isolation, blocked links, browser handoffs, file selection, downloads, removal, an unreachable machine and a non-default service terminal. A test-only SSH stream exercises the host terminal and its input without logging in anywhere. Dashboard screenshots combine the two Chromium surfaces at their native bounds. Use an isolated display on Linux and Windows because these smoke tests exercise the clipboard. Screenshots are under `.shots/` with the invitation masked. The smoke suite requires no Docker workload or hosted account.

On an Apple Silicon Mac, use the following paths after `npm run package`. The app includes its own icon, Electron licenses and local signature. The Mac tests use a mock keychain and the setup smoke test keeps copied commands in memory. They open and focus real windows. With `--managed`, the last two checks install separate temporary engines. Each downloads the pinned tools and removes its test VM afterwards. To exercise your running local engine instead, omit `--managed`.

```sh
app="dist/darwin-arm64/Tubs Desktop.app"
bin="$app/Contents/MacOS/Tubs Desktop"
codesign --verify --deep --strict --verbose "$app"
npm run smoke -- "$bin"
node test/onboarding.mjs
node test/leader-setup.mjs
node test/fleet-session.mjs
node test/live.mjs
node test/computer.mjs "$bin" --quick --managed
node test/computer.mjs "$bin" --deploy --managed
node test/local-docker.mjs "$app/Contents/Resources/server" --managed
```

The Mac smoke test checks the app identity, Retina captures, ⌘K and quitting on the first request. The deployment test uses Finder’s short executable search path. The Docker test checks persistence, rollback, controller recovery and two sites at their actual localhost URLs.

For the additional Linux integration checks, use an isolated display. The first two commands exercise an existing local Docker engine with the alpine:3 image. The third installs a private engine on a KVM host. It uses `xdotool` only on the isolated Xvfb display to verify an active session. The storage test uses the host’s regular Tubs disk support when available. The UI deployment test disables per-tub disks inside its disposable profile. They create throwaway resources and exercise recovery, persistence and a real deployment. The final command uses two separate Electron profiles and a disposable account service. Run it separately from other pairing suites that advertise local installers.

```sh
node test/local-docker.mjs
TUBS_WINDOW_SHOTS=1 xvfb-run -a -s '-screen 0 2000x2100x24' node test/computer.mjs dist/linux-x64/tubs-desktop --deploy
TUBS_TEST_XVFB=1 xvfb-run -a -s '-screen 0 2000x2100x24' node test/computer.mjs dist/linux-x64/tubs-desktop --deploy --managed
cd ../../shebang-services
TUBS_CAPTURE_X11=1 xvfb-run -a -s '-screen 0 2150x2640x24' npm run test:desktop
ELECTRON_PATH="$HOME/shebang-tubs/desktop/.runtime/electron" xvfb-run -a -s '-screen 0 1600x1000x24' node test/fleet-workflows.mjs
```

The larger test display lets the packaged dashboard test switch between 1080 × 1920 and 1440 × 2560 windows, check both Overview modes and save native window captures under `dist/desktop-dashboard/` in the services checkout.
