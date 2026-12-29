# Headless setup for local development

Use a Linux server with Node 22.18+, local Docker at `/var/run/docker.sock`,
Compose 2.24.4+ and OpenSSL for Desktop pairing. Building the regular image
needs the normal Dockerfile dependencies and may need network access.
There's no live installer domain. Work from the root of this checkout or
use a verified archive as described below.

## Install

For an account-free website install, run this once on the server.

```sh
node setup/install.mjs
```

For Desktop, choose **Add machine → Install on a new server**. Select **Get install command**, then **Copy command** and paste it on the server.
Treat the whole invitation as a password, including clipboard and shell
history. The private signing key stays on Desktop. Keep the installer
running through setup. No input prompts or host permission changes are needed.

| Command source | LAN or private address | Outbound Connect |
| --- | --- | --- |
| Desktop | Automatically verifies the invitation | Automatically verifies the same invitation |
| Website | Choose **Pair** on the nearby alert and enter the server's eight digits | Choose **Installed from website** and enter the same digits |

While Desktop is open, **Ready to pair** appears for a nearby website
installer. Dismiss it to keep working. The nearby count remains available
while the installer advertises. To choose an address manually or find a
machine through Connect, use **Add machine → Installed from website**.
Turn off **Connect → Nearby machines** to stop passive discovery.

In **Personalize**, name the machine, choose an owner name and save the
owner password. Tubs picks the machine's fleet role by itself. The role
travels in the verified setup exchange and grants no remote control, SSH,
sudo or automatic public address.

- **Allow remote control** is on by default when Desktop is signed in and
  account machines are visible. It links the machine to that account and
  lets anyone signed in to Desktop with it use the dashboard, files and
  terminals. If the service is unavailable, finish linking under
  **Fleet → Connect** in the dashboard.
- **Use an invitation** takes a private, single-use link
  created under **Fleet → Connect → Other ways to connect → Invite a
  device**. Turn off **Allow remote control** to see it. The leader's
  HTTPS address must be reachable from the server. To keep a second copy,
  the leader must allow the device to take over in the invitation. Then
  save that server's own reachable **Backup address** in Connect.
- Leave both off for a standalone installation. A browser-only setup asks
  the same in its first step: with **Allow remote control** on, it goes to
  Shebang once for approval. That needs HTTPS or localhost.

The direct fleet link lasts 30 minutes. The shorter installer invitation
and the generic installer's eight-digit code only authorize owner setup.

For a development Connect service, set `TUBS_SETUP_CONNECT` to its HTTPS
origin on the server before running the website command. The value is the
same for every user. Omit it for offline local setup. Set Desktop's
`servicesUrl` to that origin too. A Desktop invitation carries the chosen
origin automatically. Only loopback accepts plain HTTP. Use a disposable
service and test sign-in, as in the tests below. The public installer archive is a separate release step.

The dashboard stays on `127.0.0.1:7070`. A website installation prints a
private browser link. Open it on the server, or **first** forward the port
from the laptop and keep that SSH session running.

```sh
ssh -N -L 127.0.0.1:7070:127.0.0.1:7070 user@server
```

Use the actual SSH destination. Open the printed link, enter the same
eight digits, and create a local account in the ordinary wizard. The
link's fragment never goes into HTTP request URLs. No account service
or remote management is required. The short-lived address printed for
Desktop manual pairing is never the dashboard address.

Defaults are `TUBD_DIR=$HOME/tubs`, `TUBD_PORT=7070` and Compose project
`tubd`. The installer refuses existing directories, occupied ports and
existing projects. It ignores checkout .env overrides. Use `TUBS_SETUP_LAN`
to limit discovery to one private IPv4 address, or `off` for outbound-only.
The integration test uses `TUBS_SETUP_PROJECT` for its disposable projects.

If an unclaimed installation times out, use the same directory and port.
For website installs run `node setup/install.mjs --renew`. For Desktop
copy a **new** invitation and change its `--invitation` flag to
`--renew-invitation`. Renewal cannot change the original source or reset an
owner. After ownership, sign in with the credentials you saved, even if
Desktop missed the final response. The dashboard resumes incomplete
onboarding. Normal local sign-in and password recovery remain available.

## Distribution without a checkout

`node setup/pack.mjs /tmp/tubs.tgz https://example.invalid/tubs.tgz` makes
an allowlisted source bundle and prints a generic one-line command for
that URL. Replace the example with the distributor's own HTTPS URL.
Set `TUBS_SETUP_CONNECT` when running the packer to include that origin in
the website command for everyone. The packer does not upload anything.
Configure the same `TUBS_SETUP_ARCHIVE` URL
and `TUBS_SETUP_SHA256` digest in Desktop to generate a pinned download
command. The Linux command needs curl, tar, mktemp and sha256sum. It
verifies the bytes before extraction. Keep the extracted checkout for
recovery or updates. Without those variables, Desktop generates the
checkout command used in development.

## Main process and security boundaries

Call `begin({ source, mode, onState, candidate?, accessToken?, servicesUrl? })` from
`desktop.mjs`. Source defaults to `desktop`. Connect requires a signed-in
user's Sherlock access token. Keep the returned handle in main. Only
Desktop returns `command`. Use `connectAddress('192.168.1.4:port')`,
`enterCode('1234 5678')` for website installs, or `cancel()`.
`watchNearby(offer)` reports nearby website installations without starting
pairing. A discovery event is unverified. On selection, pass the chosen
`candidate` to `begin` with website source and local mode. This pins the
temporary address and expected installation. Verification still needs
the printed code.

After `paired`, call `finish({ name, username, password, fleet? })`. Only
`ready: true` confirms ownership. When the user also chose to link the
machine, `fleet` carries the short-lived approval for the selected scope.
An enrollment result includes a verified `directoryId`. If absent after an
opt-in, use the new owner login to finish linking. The temporary setup path
closes. Ordinary dashboard access needs an independent direct route.
Pairing alone creates no persistent relay, Mesh, SSH or remote grant.

* Discovery advertises an opaque id and port on IPv4 multicast.
  Both paths run end-to-end TLS 1.3. A fresh certificate is authenticated
  by proofs bound to the TLS exporter. Desktop signs with Ed25519.
  Its command carries a separate random machine proof. A website install
  uses a password-authenticated DH exchange (SPEKE, MODP group 15) with
  mutual transcript confirmation. This implementation needs independent
  cryptographic review before production use.
* Connect has a bounded in-memory mailbox per installation. Separate
  random device and Desktop tokens allow transport of opaque TLS records.
  Website lookup uses a memory-hard digest of the digits. Protect that
  digest too, since a low-entropy code can be guessed offline. Connect
  rate-limits lookups per verified account. The machine and browser share
  five confirmation attempts per installation, persisted across restarts.
  The broker is single-process. A restart drops pending introductions.
* Ten-minute expiry, cancellation and an exclusive first owner file guard
  competing paths. The installer sends the three owner fields and, only
  when requested, a separate one-use Fleet approval to the fixed private
  bootstrap operation. A browser requires a separate link
  secret and the code. The normal proxy refusals include Shebang setup.
  Losing an unpaired local Desktop cannot signal an offline installer.
  Stop that installer with Ctrl+C, or let its invitation expire.

## Checks

From this repository's root, run `node --test setup/pairing.test.mjs`
and `node --test setup/docker.test.mjs`. The latter requires the adjacent
shebang-services checkout, Chrome, tubd's dev dependencies and a cached
`shebang-tubs/tubd:0.55.3` image. It overlays working sources, blocks outbound
Node connections inside tubd, omits the host Docker socket and runs the
actual commands in temporary projects. Connect uses the real local HTTP
handler with a fake identity provider and no LAN listeners. Test the
ordinary projects with `npm test` and `npm run typecheck` in tubd and services.
