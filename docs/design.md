# Shebang tub — design

**Status:** decided by Braven in chat, 2026-11-13 (four question rounds).
Restore spike, tubd core and the dashboard built and tested the same day
(see "Spike results", "tubd" and "Dashboard"); public addresses through
Cloudflare Tunnel, onboarding and sign-in providers on 2026-11-16
("Domains and routing", "Sign-in providers"), and connecting each of them
by signing in instead of pasting keys the same day ("Connecting accounts").
MCP tools
and templates are not built yet.

## The idea

Stop building shared platform services (sherpage, sherbase, sherserve,
sherlink) that every app plugs into. Each app instead brings everything it
needs (its code, its database, its file storage, anything else such as MQTT
or Redis) in one folder, called a **tub**. A tub can be exported as one zip,
copied to another shebang instance or any Docker host, and run there with its
data, settings, secrets and internal connections intact.

**Shebang tubs is a framework, not Braven's platform** (Braven, 2026-11-13).
It is an easy way to build apps with agents, host them and package them, and
Braven's friends install and run it themselves. It is modular: no built-in
database, pages, docs, links or files service; each tub picks its own pieces
and any piece can be swapped.

**Shebang auth is the one shared service.** Braven hosts it himself, apart
from tubs (today's sherlock). It gives tub builders an easy, secure identity
provider so they don't have to run one. It is opt-in per tub: a tub can use
shebang auth, its own auth, or none. Since 2026-11-23 Braven also hosts MQTT
and TURN for tubs on the same terms (opt-in, tied to the owner's shebang
account); see "Shebang services".

**v1 retires at the transition.** When tubs work well, sherpage (including
blogs), sherlink, sherbase, sherserve and the docs site are removed. Only
auth is kept, moved out on its own. Until then v1 stays exactly as it is;
nothing is removed early.

## Terms

| Term | Meaning |
|---|---|
| **tub** | One app: a folder holding a plain `compose.yaml`, its source, its data and its secrets. The unit of deploy, export, backup and placement. Replaces Project as the main unit once v1 is migrated. |
| **tub zip** | The export of a tub: one file, readable without shebang. |
| **tubd** | The host daemon that owns Docker and runs tubs. The dash and the MCP call it; nothing else touches the Docker socket. |
| **template** | A short Markdown note that gives agents ideas for a tub of a given size. Guidance only. |

## Decisions

| # | Question | Decision |
|---|---|---|
| Runtime | Compose, Kubernetes or microVMs? | **Docker Compose**, one compose project per tub. Kubernetes stores data in cluster volumes, which breaks "one folder"; microVMs only pay off for untrusted code. |
| Q1 | Who writes tub code? | Braven and their agents only, for now. Ordinary `runc` containers. If other users arrive, switch the tub runtime to gVisor or Kata (needs `/dev/kvm` for Kata) without changing the tub format. |
| Q2 | Where do a tub's users live? | With the sign-in provider the tub uses: sherlock (shebang accounts, the default for prototypes), Clerk, or custom (built into the tub), chosen per tub in tub.yaml from the ones the owner connected (revised 2026-11-16, see "Sign-in providers"). Opt-in per tub. A tub may still run its own auth. |
| Q3 | Which parts of Supabase does a tub get? | Whatever the building agent judges best. No fixed set. |
| Q4 | What happens to v1 apps? | Leave them running unchanged until tubs work well. Then remove all of v1 except auth, which moves out on its own and stays hosted by Braven (revised later the same day). |
| Q5 | Where does the first instance run? | Braven's agents VM. |
| Q6 | Do secrets travel? | Yes. One zip holds everything, including secrets and a README explaining how to run the tub without shebang. No lock-in. |
| Q7 | Is the zip encrypted? | Only if the user turns it on (`--encrypt`): AES-256 zip with a passphrase; `README.md` stays readable. Opens with 7-Zip, Keka or `7z x`. Default is a plain zip. |
| Q8 | Which images are in the zip? | Default: the images built for the tub's own services; public images are pinned by digest and pulled on first start. `--offline`: every image is bundled. |
| Q9 | How do agents deploy? | Deploy and import are the same action: send a zip. A deploy replaces code, images and compose but keeps the tub's data. An import brings data too. Agents keep source in git on their own machine and call `tub_deploy`. |
| Q10 | Public addresses | Each tub gets its own subdomain, created on request through the Cloudflare API, by the user in the dash or by an agent through MCP. A tub has no public record until someone asks for one. |
| Q11 | Templates | Markdown notes for inspiration only. Agents use the best tool for the job and may bundle anything (MQTT, Redis, niche images). |
| Q12 | Which domains? | Subdomains of `shebang.pro` only, for Braven's own instance. Each self-hosted instance configures its own zone and token. |
| Q13 | Who can make a domain go live? | Braven or any agent, directly, with the guardrails below. Recorded as a standing exception in the infra-changes skill. |
| Q14 | Non-web ports (MQTT 1883, game servers)? | LAN-only on this instance. Someone running a tub on their own host can set up their own port forward. Templates point agents at WebSocket variants (MQTT over WebSockets), which work through Cloudflare. |
| Q15 | Where does shebang tubs live? | Its own repo, `shebang-tubs` (this one), MIT-licensed. The platform it uses (sign-in, the shebang account, Shebang services) lives in `New-Kringster/shebang-services` under `platform/`; the `sherbang` repo that held it first is archived. |
| Q16 | How do people install it? | tubd ships as a Docker image; install is one compose file (`compose.yaml` at the repo root). Works on Linux and on macOS with Docker Desktop. |
| Q17 | Language | TypeScript on Node 22, run directly (Node strips types), no build step. Chosen by the agent; Braven left it open. |
| Q18 | How does a self-hosted instance make a tub public? | Cloudflare Tunnel built in, as the default: no port forward, reverse proxy or fixed IP needed. The owner connects Cloudflare (a sign-in, or an API token); tubd creates the tunnel and one DNS record per tub. Braven's instance uses the tunnel too (revised 2026-11-16: simpler than the NPM wildcard path, with no anchor record or port forward). |
| Q19 | Owner sign-in | Every instance has a dashboard. The owner signs in with a local account, a shebang account (Sign in with shebang), or either; chosen at setup, with no setup code (revised 2026-11-16, 0.7.0). Agents use an instance API key. |

## The tub folder

```
tubs/<name>/
  compose.yaml     # plain Docker Compose; the real definition
  tub.yaml         # shebang-only extras: public service + port, template used, export hooks, sign-in provider
  .env             # every secret; compose reads it automatically
  services/<svc>/  # source + Dockerfile per built service
  data/            # all persistent state, bind-mounted (data/db, data/files, ...)
  restore/         # only in a zip: the database dump loaded on first start
  images/          # only in a zip: docker-save tarballs
  README.md        # how to run without shebang
```

`compose.yaml` must run with plain `docker compose up` on any Docker host.
Shebang never rewrites it. At run time tubd layers its own override file on
top: per-tub image names, the assigned host port, the edge network for a
public tub (see "Domains and routing"), later memory caps, and the injected
`TUB_PUBLIC_URL`.

**What shebang checks.** tubd lints `compose.yaml` on deploy and blocks only
what breaks portability or collides with another tub:

- persistent data outside the tub folder (host paths outside `./`, or named
  volumes, which live in `/var/lib/docker` and would not travel);
- a fixed host port already used by another tub.

It also refuses a service with `provider`, which is a program on the machine
and no container. Compose files brought in with `include` or `extends` are
checked too (`compose-files.ts`), and have to be in the tub folder. So do the
other files Compose reads by itself: `env_file`, `label_file`, the files of
`secrets` and `configs`, seccomp profiles, and what `build` takes in. The
services of the `tub-export` profile, which tubd runs itself, are held to all
of this but the ports, which they don't publish. Other profiles are left alone
while they are off.

A link counts for what it leads to, here and in mounts, the icon and the files
tubd itself opens (`tub.yaml`, `.env`, `data/` and the like). One that is
absolute or climbs out of the tub folder is refused, whether or not anything is
there; one that stays inside works. The files of a build, a site, a preview or
`images/` count only in a deploy that uses them.

These checks are for the tub as it will run. An update keeps the tub's own
`data/` and `restore/`, so links are followed through those, and the checks run
again with the new version in the tub's folder, just before it starts: refused
then, the tub has its files and images back. A restore runs them on the
snapshot's data before anything is swapped. One without code refuses only what
that data brings with it.

Everything else is at most a warning.

**Connections survive a move.** Services find each other by name on the
tub's own compose network (`db:5432`). Credentials are generated once when
the tub is created and stored in `.env`, so they travel with it. The only
values the host supplies are the ones it owns: the public URL and port
routing. Apps must read their public origin from `TUB_PUBLIC_URL` and never
hardcode a domain.

## Export and import

The zip is the tub folder with two substitutions:

- `data/db` (the live Postgres data directory) is replaced by a logical dump
  in `restore/`. A data directory is tied to the Postgres major version and
  CPU architecture (Braven's Mac and the pantry VM are arm64; this VM is
  x86), so the dump is the portable form.
- `images/` holds `docker save` output for the tub's own images (all images
  with `--offline`).

The tub restores itself, and dumps itself, with two compose services it
owns (see `tubs/examples/notes`):

- **`restore`**, a one-shot service that runs on every start after the
  tub's other setup (for a Supabase tub: after GoTrue has created its own
  tables). If its marker table `_tub.initialized` exists it does nothing; if
  `restore/` holds dumps it loads them; otherwise it applies the starting
  schema. App services wait for it to complete successfully.
- **`export`**, in compose profile `tub-export`, which writes the dumps
  into `restore/`. Shebang runs it with
  `docker compose --profile tub-export run --rm export`; so can anyone
  without shebang.

A plain-Postgres tub can instead use the image's first-start init folder
(`/docker-entrypoint-initdb.d`). That doesn't work for Supabase auth: the
`auth` tables only reach their current shape when GoTrue migrates them on
start, so user rows can only load after that. So running a tub outside
shebang is:

```
unzip <name>.tub.zip -d <name> && cd <name>
docker load -i images/<svc>.tar      # once per image
docker compose up -d
```

Import into shebang is the same steps, done by tubd. Export pauses the tub's
app services (not the database) for the dump and file copy, so the database
and files match; downtime is seconds.

**Backups** are a nightly export of every tub, run by the existing backup
timer. One format serves both purposes.

## Sign-in providers

Decided 2026-11-16: the owner chooses, once, which sign-in providers tubs may
use; after that agents add sign-in to a tub with no input from anyone. Three
providers:

| Provider | Owner connects | Per tub, tubd | `.env` keys |
|---|---|---|---|
| **sherlock** (shebang accounts; on by default, the default for prototypes) | nothing | registers an OAuth client through sherlock's open client registration (RFC 7591, `client_secret_post`) | `SHEBANG_AUTH_ISSUER`, `SHEBANG_AUTH_CLIENT_ID`, `SHEBANG_AUTH_CLIENT_SECRET` |
| **custom** (on by default) | nothing | connects nothing: the agent builds sign-in into the tub itself (users and sessions in the tub's own database). tubd makes one random secret for the tub, kept across deploys and exports | `TUB_AUTH_SECRET` |
| **Clerk** (on by default) | nothing; or one Clerk application's publishable and secret keys | without keys: creates a Clerk application of the tub's own through Clerk's keyless API (a development instance, unowned until the owner claims it from the tub's page). With keys: hands every tub those keys, so tubs share that application and its users | `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` |

Every provider also sets `TUB_AUTH_PROVIDER`. tubd checks credentials when
they are saved (Clerk: a Backend API call with the secret key, and the two
keys from the same instance) and keeps them in `.tubd/auth-providers.json`
(mode 600). `GET /v1/auth-providers` shows agents what is on, the default,
the `.env` keys and a short wiring guide per provider; never a secret. A
provider tubs use can't be turned off.

**In tub.yaml** an agent writes `auth: <provider>` or `auth: default`, or
`auth: {provider: sherlock, callbacks: [/login/callback]}` (callback paths;
default `/auth/callback`). It needs a public service. On deploy, after the
check passes, tubd gives the tub credentials and writes them into its
`.env`; the agent passes them to its service in `compose.yaml` (deploy warns
when it doesn't). Callback URLs are each of the tub's addresses (its public
address, then its LAN address) plus each path. When the addresses change
(made public, moved, made private, tunnel off), tubd updates them:
sherlock can't edit a client, so tubd registers a new one and rewrites the
`.env` keys; Clerk handles callbacks itself; custom has none.
sherlock only sends users back to https addresses or `http://localhost`, so
a LAN-only tub gets sherlock credentials once it is public. A redeploy keeps
the credentials. Changing provider makes new ones.

Credentials travel in the zip with the rest of `.env` (Q6). An imported tub
gets fresh credentials on its new instance, since the old ones point at
the old addresses. A custom tub keeps its `TUB_AUTH_SECRET`, so its sessions
and users carry over. sherlock identities stay
the same across instances (one shebang account, one user id).

Not built: re-keying tubs when the owner replaces the Clerk keys or
switches Clerk between an app per tub and a shared app (tubs keep what they
have until their provider changes), deleting sherlock clients and unclaimed
Clerk applications (neither API offers it), and "Sign in with shebang"
for the owner's own dashboard login. A tub that wants its own user table can
still run GoTrue and add sherlock as a custom OIDC provider with these
credentials (GoTrue v2.196.0 or later; `client_secret_post`, since
sherlock's GoTrue mis-decodes `client_secret_basic`, lesson
`supabase-oauth-server-self-hosted-gotchas`).

## Shebang services (MQTT, TURN)

Decided by Braven 2026-11-23. Shebang hosts an MQTT broker and a TURN server
that tubs opt in to, each use tied to an app on the owner's shebang account.
The service is `shebang-services` (a private repo; Braven runs it), with a
public API at `services.shebang.pro` and Braven's own dashboard at
`internal.shebang.pro`.

```yaml
# tub.yaml
shebang: [mqtt, turn, email]   # or some of them
```

- **Connecting.** Once, in Settings, the owner chooses Connect shebang
  services: an OAuth-shaped flow with PKCE (sign in with shebang, allow on
  services.shebang.pro, back to tubd), after which tubd holds an account key
  in `.tubd/shebang-services.json`. Disconnecting revokes it; tubs keep their
  apps.
- **Deploying.** A tub that asks gets an app named `<tub>@<instance id>` on
  the account, and tubd writes `SHEBANG_SERVICES_URL`, `SHEBANG_APP_ID`,
  `SHEBANG_APP_KEY`, and for MQTT `MQTT_URL` (mqtts://mqtt.shebang.pro:8883),
  `MQTT_WS_URL` (wss://mqtt.shebang.pro), `MQTT_USERNAME`, `MQTT_PASSWORD`,
  `MQTT_TOPIC_PREFIX`, for TURN `SHEBANG_TURN_URL`, for email
  `SHEBANG_EMAIL_URL` (0.48.1: the app POSTs mail there with its key and it
  goes out from shebang's address as "<name> via shebang", 100 recipients a
  day on the free tier; it answers 501 until shebang turns email on), into
  its `.env`. Secrets
  are only sent when the app is made; a redeploy whose `.env` lost them
  rotates them. Deleting the tub (or dropping `shebang:`) deletes the app.
- **The app makes its own credentials** with its key: more MQTT logins
  (optionally short-lived, read-only or limited to topics under its prefix,
  for browsers and devices) and TURN credentials for `RTCPeerConnection`.
  An app reaches only `apps/<app id>/` on the broker.
- **Limits.** Any shebang account can use it: TURN allows 3 relayed sessions
  per app at once at 500 kbit/s each; MQTT has no traffic limit. Accounts
  Braven approves on internal have no limits. `GET /v1/services` tells
  agents whether the owner connected and how to wire each service.
- **Other instances.** Friends' instances use the same hosted services with
  their own shebang accounts; `TUBD_SERVICES_URL=off` turns it off.
- **tubs.dev** (0.24.0) is a Shebang service too; see "tubs.dev, the web
  step and instance names".

### Upcoming Shebang services

Decided by Braven 2026-11-25. The onboarding services list names all of
them (0.24.1): the inbox and status pages beside MQTT, TURN and tubs.dev,
the rest under "Coming soon" with dashed borders, so they stay in view until
they ship. The webhook inbox and monitoring are live in shebang-services; the
tubd side (inbox variables, heartbeat, status-page switch) is not wired yet.

1. **Webhook inbox** (live in shebang-services). Each app gets
   always-on public URLs, `services.shebang.pro/hooks/<inbox id>`, that
   accept any request and keep it. The app pulls the requests with its app
   key, or services forwards them to the tub, with retries, once it is back
   online, so Stripe, GitHub and bot webhooks survive a sleeping or offline
   machine. In tub.yaml: `shebang: [inbox]`, beside mqtt and turn; tubd
   writes the inbox variables into the tub's `.env` at deploy.
2. **Uptime monitoring and status pages** (live in shebang-services).
   tubd sends a heartbeat each minute with its tubs' states, and services
   probes public addresses from outside. Each owner can turn on a status
   page per instance (current state, 90-day uptime bars, outages), hosted by
   services so it stays up while the machine is off; a "Status page" switch
   in Settings. Braven gets fleet-wide figures that identify no one
   (instances online, tubs running, average uptime, versions). Hard rule:
   without the owner's agreement to Shebang services, or after it is
   withdrawn, tubd sends no heartbeat; withdrawing also
   deletes that instance's monitoring data. The heartbeat runs only while
   the shebang account is connected.
3. **Email for apps** (milestone, inbound and outbound). Mail to `*@<app>.tubs.dev` arrives as JSON in
   the app's inbox (Cloudflare Email Routing, so no port 25 on Shebang's
   side), and app keys get an endpoint to send mail.
4. **TCP and UDP port relay** (milestone). A public host:port per tub for game
   servers such as Minecraft, SSH and anything else that isn't HTTP, through
   rathole or frp on a VPS, with free and approved tiers like TURN. Asked
   for by friends behind NAT who want Minecraft servers. A relay needs little
   CPU; what matters is latency to the players (a Singapore region),
   transfer and DDoS filtering. Candidates priced in November 2026: Cherry
   Servers (about EUR 3/month, 1 vCPU, 1 GB, 1 TB), UpCloud Starter (S$4.75,
   unmetered transfer), OVHcloud VPS-1 (about US$4.50, with DDoS filtering),
   Vultr (US$5, 1 TB), DigitalOcean (US$6, 1 TB), and Oracle Cloud's free
   tier if its Singapore capacity is available. A Minecraft player uses well
   under 1 Mbit/s, so 1 TB a month carries a few servers.
5. **Analytics** (milestone). Two audiences. The owner sees each tub's
   visitor traffic (requests and visitors over time) and its most popular
   pages, in the dashboard. Braven sees the fleet-wide figures from item 2
   (instances and tubs online, average uptime, versions) on the internal
   pages, with nothing that identifies an owner or a visitor. Each tub's own
   Settings turn its counting on or off (Braven, 2026-12-28: "managed by the
   tubs themselves"); only the API has a switch for the whole instance.
   Visits are counted on the owner's machine and nowhere else: "By shebang"
   was dropped the same day (Braven: "no more analytics by shebang"), and
   its collector never ran on the live services. A tub that was set to it is
   counted on its machine now.

   Two sources, merged per tub (0.39.0, Braven: "use coolify's way if the
   tub does not support adding scripts"). The tag (`/_shebang/analytics.js`)
   counts pageviews and the app's own events. Traffic analytics is Coolify's way: tubd's own Caddy
   (`tubd-<id>-caddy`, plain HTTP on :8080, edge network only) sits in front
   of every tunnel and tubs.dev address (Braven picked "Caddy in front of
   all"), logs each request as JSON to `.tubd/caddy/logs/access.log`, and
   tubd counts the new lines every 10 seconds into `.tubd/traffic.db`
   (src/modules/analytics/): requests, pages served, visitors, data, status codes,
   p50/p95/p99 response times, paths, referrers, countries (from
   CF-IPCountry), devices, and bots with AI agents marked. Hourly, kept 90
   days like the tag's events. A tub's report takes its visitor figures from
   the tag when the tag has pageviews in the range, else from the requests;
   the requests' own figures show either way. No addresses are kept: a
   visitor is a hash with the day's salt, as with the tag. The API can
   turn traffic analytics off (the addresses then go to the tubs straight,
   and Caddy serves them for ten more seconds, until the connectors know);
   if Caddy can't start they do too. Direct addresses were already served by
   the same Caddy and are counted as well; addresses on the owner's own
   proxy (NPM, Caddy, Traefik) are not. Not done: Coolify's per-path p95,
   its 395-day daily totals, an IP mode and GeoIP for tubs.dev and direct
   addresses.

   Totals since counting began (Braven, 2026-12-29, for the picture in
   Settings › General). The detail goes after 90 days and with its tub, so
   `tidy` first adds each finished UTC day, every tub together, to `tr_days`
   in traffic.db, which is kept for good and names no tub or visitor.
   Yesterday stays open for log lines that come late. A visitor's hash lasts
   a day, so someone who comes back another day counts again.
6. **tubs mesh** (built 2026-11-27, Braven's call: per tub, no sign-in;
   since 0.25.0 one switch for the instance, Braven: "mesh should
   automatically enable per container as long as mesh is enabled"). With it
   on, every tub with a web app joins, and every new one after its deploy;
   the owner can keep a single tub off (`meshOff` in its record), and that
   choice outlives switching the mesh off and on. tubd brings the tubs in line
   one at a time in the background (`syncMesh`, progress in
   `GET /v1/instance` as `mesh.sync`); an instance from before the switch
   with tubs on the mesh starts with it on and the rest kept off. A
   private network across the owner's machines: Headscale at
   mesh.shebang.pro (shebang services 0.3), joined with the official
   Tailscale client. Each tub the owner switches on gets a machine of its
   own: a Tailscale sidecar (`tubd-mesh`, `tailscale/tailscale:stable`,
   kernel mode in its own network namespace, NET_ADMIN and /dev/net/tun),
   and the tub's main service runs in that namespace (`network_mode:
   service:tubd-mesh`). The sidecar takes over the main service's networks
   (answering to its name there), its port and its edge aliases, so siblings,
   the LAN port and public addresses work as before. With TS_ACCEPT_DNS the
   shared resolv.conf points at 100.100.100.100, which answers
   `<machine>.tubs.internal` and forwards everything else to Docker's
   resolver, so service names and the internet still resolve (tested on a
   user-defined network). One sidecar per instance was rejected: a second
   tailscaled on the host fights any Tailscale already there over 100.64/10.
   Joining: `POST /v1/mesh/keys` with the account key hands out a one-time
   key, passed only in the `docker compose up` environment
   (`TUBD_MESH_AUTHKEY`), never written to the override. The sidecar keeps
   its state in `.tubd/mesh/<tub>`, so redeploys keep the same machine. The
   machine reports `<tub>-<instance>` as its hostname; tubd finds it in `GET
   /v1/mesh` by that and deletes it by id when the tub is switched off or
   deleted. The linter skips the sidecar (it is tubd's, not the tub's).
   After a reboot Docker starts containers in any order and tries each once,
   so an app tried before its sidecar stayed off ("cannot join network
   namespace of a non running container"). tubd starts those again at its own
   start and every minute (`startStranded`): only with that error, only a
   service that asks to be restarted, and only once the sidecar runs.
   Limits (shebang services 0.3.2, Braven's call): direct connections are
   unlimited; traffic that has to go through Shebang's relay (its own derper,
   no public Tailscale relays) is capped at 10 Mbit/s per machine for
   everyone; an account may have 100 machines, a safety cap on every tier
   (`GET /v1/mesh` -> `limit`, `relay.capKbps`). Each switched-on tub is one
   machine.
   Suspension logs every machine out; switching off and on rejoins with a
   new key.

   **On shebang's mesh hub instead** (0.35.0, Braven 2026-12-05: "move test
   tub to run the new mesh", tried on testtub first; other instances stay on
   the tubs mesh until he says). `TUBD_MESH=hub` puts the tubs on the mesh
   hub (shebang services 0.7, WireGuard through shebang-sg1 with rules, and
   direct paths where they're allowed). The sidecar is then shebang-mesh in
   an image tubd builds itself (`shebang-tubs/mesh:<sha256 prefix>`: Alpine,
   nftables for direct paths, and the client from services' `/hub/dl`,
   checked against its SHA-256), joined with a single-use code for a machine
   named `<tub>-<instance>` on the account's `tubs` network (made if
   missing). Tubs on one network reach each other, as on the tubs mesh. Tubs
   exchanges the code before starting Compose and mounts only the
   enrolled machine’s state into the sidecar. shebang-mesh answers `<machine>.mesh.internal`, and
   `.tubs.internal` too, so names written for the tubs mesh keep working,
   and sends everything else to Docker's resolver; sibling services resolve
   first, as before. An instance switched to the hub moves its tubs over one
   at a time at start (`syncMesh`): each leaves the tubs mesh and joins the
   hub under the same name.

   Tubs on one machine go direct (0.35.1, Braven 2026-12-06: "they are
   running on the same machine why can't they directly talk to each
   other?"). Each tub's own network is closed to the others, so at first two
   tubs on one host met only through the hub in Singapore. Every hub sidecar
   now also joins `tubd-mesh`, one Docker network for the whole host (made
   if missing and left in place, since other instances may use it). The
   sidecars report their address there among their LAN addresses and go
   direct over the bridge: about 0.4 ms instead of 6, and gigabits a second.
   The main service shares the sidecar's network, so the sidecar's entry
   script allows IPv6 neighbor discovery on dual-stack bridges and
   otherwise limits the shared interface to WireGuard (its four message
   types, by their first bytes) before the client starts; a tub can't reach
   another around the mesh's rules, isolation or logs. The sidecar joins it
   with `gw_priority: -1`, so its default route stays on the tub's own
   network whatever the network names sort as; that needs Docker 28 (API
   1.48), and on an older engine tubd leaves `tubd-mesh` out and the tubs
   meet through the hub. A newer tubd leaves the sidecars of running tubs as
   they are until the owner agrees (see "Starting a newer tubd").

   **Any instance can be the head** (0.40.0, Braven 2026-12-10: "i want the
   mesh system to be bundled with tubs so the user can make that tubs
   instance their own tubs mesh head system ... let the users host their
   own"). The hub's code lives once, in `mesh/` at the repository's top
   level (control, agent, Go client); shebang services builds from a synced
   copy of it, and tubd runs it in its own process. Fleet › Network chooses
   where the mesh lives (`PUT /v1/mesh/head`): shebang's hub (as before, the
   default), **this instance**, or **another head**. The mesh stays off
   until the owner switches it on, as before.

   - *This instance*: the control side runs in tubd, with its state in
     `.tubd/mesh-head` (`hub.json`, `flows.db`, the agent's secret), and the
     agent, WireGuard and nftables, runs as `tubd-<id>-hub` with the UDP
     port the owner gave (default 51820) published on the host. The agent's
     control API (secret-guarded) is on a port of tubd's that isn't
     published on the host; the agent reaches it over the head's own Docker
     network, `tubd-<id>-head`, which tubd joins as `tubd-head-control`. Tubs on this host join over the same network and
     reach the head by its container name, with no hairpin through the
     router; machines elsewhere join through the dashboard's public address
     (`/hub/v1/*`, `/j/<code>`, `/hub/dl/*`, which tubd answers before
     sign-in) and send WireGuard to the host and port the owner gave. The
     clients for six systems are built into tubd's image and served at
     `/hub/dl`, so the tubs' sidecar image is built from them, not from
     services. The owner makes join codes (single use, or up to 1000 uses
     for another instance; up to 30 days), networks and rules in Fleet ›
     Network, each one an action. Moving away from this head stops the agent
     once the tubs have moved; its state stays for coming back.
   - *Another head*: the owner gives its address and a join code with a
     use for each tub. Each tub's sidecar joins with it and keeps its own
     machine token; listing and leaving go through those tokens, since this
     instance has no account there.

   **The network map.** Fleet's Network tab (`#/fleet/network`) shows the
   active head's map under the mesh's own row and switch. Joined instances
   see only their own machines in a read-only view. Overview links there.
   It used to be a page of its own, Network center, and `#/mesh` still
   opens it.
   Local controls use `/v1/mesh/head/*`. Hosted controls use the same
   permission checks at `/v1/mesh/hosted/*`. Only tubd holds the account
   credential. Selecting Shebang MESH in setup requests the WireGuard hub
   explicitly. Existing Headscale users can choose when to move.
   A joined instance has
   no owner permissions on the remote head. The legacy Headscale service
   has no VLAN controls. Neither shows a link to an unrelated editor.

   Drag **+** between routers to authorize VLANs or between two machines
   for a rule naming only them. Existing grants and same-VLAN access remain
   in force. Choose a separate VLAN when adding an external device that
   should reach only one tub. Moving a machine to a router changes its
   subnet. Drop a machine on empty space to pin its position. Auto arrange
   clears pins. Unplugging a colored lead disables the machine and keeps
   its registration. Unplugging a policy link removes its rules in both
   directions, after confirmation. New local and
   hosted tub sidecars carry a display label through the join code.

   When the head uses the dashboard address, its installer and join
   commands follow the published host through renames and domain changes.
   A custom URL stays fixed. Older settings matching the current dashboard
   are upgraded at startup. For an older installation with an already stale
   address, save the current dashboard URL once in Fleet › Network.

   The UI source lives in `shebang-services/web/mesh`. Update the local copy
   with `scripts/sync-network-center.sh /path/to/shebang-services`.
   Changes to the hub core travel the other way via services' sync script.

   Changing heads moves each tub over in the background: it leaves the old
   head (with the connection it joined with) and joins the new one under the
   same name. `scripts/mesh-head-lab.sh` checks a head end to end on a real
   host: two tubs by name, a machine on a network of its own joining through
   the UDP port and being removed, and a second instance joining with a
   code and leaving.

## Connecting accounts

Decided 2026-11-16 (Braven: "click on a link to login and it gets the api
keys"): connecting a provider is a sign-in, not a hunt for API keys. Pasting
keys stays available under "Use an API token instead" and "Enter keys
instead".

| Account | How | What tubd keeps |
|---|---|---|
| **Cloudflare** | "Connect Cloudflare" (0.6.0): the login `cloudflared tunnel login` uses. tubd shows a `dash.cloudflare.com/argotunnel?callback=https://login.cloudflareaccess.org/<key>` link; the owner picks the domain and clicks Authorize; Cloudflare makes an API token for that account and zone ("Cloudflare Tunnel API Token" in their profile) and leaves it at the callback, where tubd long-polls for it (`<key>` is 32 random bytes only tubd knows). tubd then turns public addresses on by itself. No OAuth client to register, no redirect back. | the token, zone and account from the certificate, in `.tubd/tunnel.json`. Turning public addresses off can't delete the token (it can't manage tokens); the dashboard says where to delete it. |
| **Clerk** | nothing: `POST https://api.clerk.com/v1/accountless_applications` (no authentication; documented in Clerk's agent guide `clerk.com/auth.md`) gives each tub an application. "Claim in Clerk" on the tub page opens the claim link; tubd asks `POST /v1/accountless_applications/complete` whether it was used. | the claim link (secret, in `state.json`, now mode 600) until it is used. |

**The OAuth alternative (built first, dormant).** An OAuth 2.0 sign-in with
PKCE (self-managed OAuth clients, June 2026; scopes `argotunnel.write`,
`zone.read`, `dns.write`, `offline_access`) also works, but needs a
registered client, so Connect Cloudflare uses the login above. The OAuth
path only appears when `TUBD_CLOUDFLARE_CLIENT_ID` is set, and goes once the
login has been tried against the real Cloudflare. Its pieces:

**Cloudflare's redirect.** Cloudflare only redirects to URLs registered on
the OAuth client, and every dashboard has its own LAN address. So the
redirect URI is one static relay page, `relay/oauth.html`, hosted once for
every instance. tubd puts the dashboard's origin in `state`
(`<nonce>.<base64url origin>`); the relay forwards the browser to
`<origin>/#/connect/cloudflare` with the code in the fragment. It only
forwards to home-network addresses (localhost, private IPv4, Tailscale's
100.64.0.0/10, single-label names and `.local`, `.lan`, `.home.arpa`,
`.internal`, `.ts.net`), so it is no open redirect. The code is useless
without the PKCE verifier, which never leaves tubd; each `state` works once,
for 15 minutes.

**Needs Braven, once:** register the OAuth client in Cloudflare (Manage
Account > OAuth clients: authorization code, token auth `none`, PKCE, the
four scopes, redirect URI = the relay page) and set its id as
`TUBD_CLOUDFLARE_CLIENT_ID`. A private client works for members of
Braven's Cloudflare account. For other people's instances: verify the
client's domain, make the client public, and build its id in as
`DEFAULT_CLOUDFLARE_CLIENT`. Until a client id is set Connect Cloudflare is
hidden and the token form shows. The relay's default address is
`https://p.shebang.pro/ndqya3tsex6b/`, the page published on sherpage (`TUBD_OAUTH_RELAY` overrides it).

**Trade-offs.** Clerk's keyless applications are
development instances (Clerk's development banner and limits) until claimed
and moved to production in Clerk.

## The dashboard on the internet

The dashboard listens on `127.0.0.1`, and Braven's instance reaches the
tailnet through `tailscale serve`. Since 0.22.0, once a domain is connected
tubd also publishes the dashboard at `https://tub.<domain>` by default
(`TUBD_DASHBOARD_LABEL` picks another label, `off` keeps it private; outside
Docker it stays private, since tubd can't join the tunnel's network), so
GitHub can report pushes to it. Web addresses shows it as reserved: its own
container joins the edge network as `tubd-dashboard`, the tunnel gets a
route to it, and the name gets a CNAME marked `shebang-tub:_dashboard` (no
tub can be called `_dashboard`; the label is reserved). Turning the tunnel
off removes the record and takes tubd off the network. Sign-in lockouts
count per visitor: a request from the cloudflared container carries the
visitor's address in `CF-Connecting-IP`, and tubd believes that header from
that container only, so a tub on the edge network can't spoof it.

## Domains and routing

Every instance, Braven's included, makes tubs public through Cloudflare
Tunnel (Q18). Nothing is public until someone asks (Q10).

**Once per instance:** the owner clicks Connect Cloudflare and authorizes a
domain (see "Connecting accounts"), or enters a domain and an API token (owner
only; `PUT /v1/tunnel`). A token needs Account > Cloudflare Tunnel > Edit,
and Zone > Zone > Read and Zone > DNS > Edit on that one zone. tubd checks
the credential can see the zone and its records, creates a
remotely-managed tunnel `tubd-<instance id>` (or adopts the one an
interrupted setup left), and starts `cloudflare/cloudflared` (pinned) in a
container `tubd-<id>-tunnel` on a Docker network of its own,
`tubd-<id>-edge`. The tunnel's run token goes in through the container's
environment, never argv. Credential and tunnel are kept in `.tubd/tunnel.json`
(mode 600). On every start tubd makes sure the connector is running.

**Per tub, on request** (`PUT /v1/tubs/:name/domain`, by an agent or the
dashboard; label defaults to the tub's name):

1. Check the label (one DNS label, not reserved), that no other tub holds
   the name, and that Cloudflare has no record at that name that tubd didn't
   make for this tub.
2. Rewrite the tub's override so its public service also joins the edge
   network under the alias `tub-<name>`, and `up` the tub. `TUB_PUBLIC_URL`
   becomes `https://<label>.<domain>`.
3. Replace the tunnel's routes: each public tub's hostname to
   `http://tub-<name>:<port>`, then a 404 catch-all.
4. Create a proxied CNAME `<label>.<domain>` → `<tunnel id>.cfargotunnel.com`
   with the comment `shebang-tub:<name>`.

A failure undoes steps 2 and 3. Moving a tub to a new label deletes the old
record afterwards. Making it private (`DELETE /v1/tubs/:name/domain`)
deletes the record, then the route, then takes the service off the edge
network. Deleting a public tub does the same first. Turning public addresses
off (`DELETE /v1/tunnel`, owner only) deletes every tub's record, the
connector and the tunnel (a tunnel already deleted in Cloudflare is fine),
forgets the token (or revokes the sign-in), and removes the network.

**Several public services, several addresses** (added 2026-11-23, Braven:
the chiambucket archives needed a tub per version, which cluttered the
dashboard; he wants each container of a tub to be publishable on its own).
`public` in tub.yaml is one `{service, port}` or a list of them, the main
service first:

```yaml
public:
  - { service: web, port: 8080 }
  - { service: api, port: 3000 }
```

- Every public service gets a LAN port of its own (kept across deploys).
- Each address names the public service it reaches.
  `POST /v1/tubs/:name/addresses {label, service?}` adds one (`service`
  defaults to the main service), and `DELETE /v1/tubs/:name/addresses/:label`
  removes one. `PUT /v1/tubs/:name/domain` still sets the main service's
  main address, and `DELETE` takes every address down.
- A service joins the edge network only while it has an address: the main
  service as `tub-<name>`, others as `tub-<name>-<service>`. Each address is
  its own tunnel route and marked record.
- The main service can stay private while another is public, and one service
  can have several addresses.
- The tub sees `TUB_PUBLIC_URL` (the main address), `TUB_PUBLIC_URLS`
  (every address) and `TUB_PUBLIC_URL_<SERVICE>` (each other public
  service's first address, else its LAN address).
- Sign-in callbacks cover every address.
- A deploy that stops publishing a service with an address is refused until
  that address is taken down.
- State from 0.9.0 (`aliases`, more addresses for the main service) is read
  as addresses of the main service.

Only a tub's public services with an address join the edge network, so cloudflared can't
reach a tub's database, and tubs that aren't public aren't on it at all.
Public services of different tubs can reach each other there; they are all
on the internet anyway. A public service with `network_mode` can't be
published. Free Cloudflare plans cap request bodies at 100 MB.

Without a public address, a tub is reachable on the LAN at
`<host address>:<port tubd assigns>`.

**DNS guardrails** (the conditions of the Q13 grant):

- A dedicated Cloudflare credential for tubd (the permissions above, on the
  `shebang.pro` zone only: a token, or a Connect Cloudflare sign-in limited
  to that account), not the admin `$CLOUDFLARE_API_TOKEN`.
- tubd creates and deletes only records it created: a CNAME to its own
  tunnel carrying the comment `shebang-tub:<name>`. It never edits or deletes
  any other record.
- It refuses names that already have any other record (v1's `dash`, `auth`,
  `api`, `docs`, `sl`, `p`, `f` and `db` are all explicit records; the zone
  has no wildcard), and labels on the reserved list (`TUBD_RESERVED_NAMES`;
  default `www, mail, api, auth, dash, docs, admin, status`). Braven's
  instance sets it to that list plus `sl, p, f, db`.

### Pausing an address

A paused address keeps its DNS record, its place in the tub's state
(`paused` lists the hostnames) and its service's place on the edge network.
Only its tunnel route goes, so Cloudflare answers it with the tunnel's 404
until it is resumed. Pause and resume touch nothing but the tunnel's routes:
no container restarts. Removing an address, making the tub private or
turning the tunnel off forgets the pause with it.

### A password or a maintenance page in front (0.54)

Coolify-parity, phase 3 (Braven, 2026-12-13). `tub.gate.set` puts HTTP
basic auth in front of every public address of a tub; `tub.maintenance.on`
shows a 503 page with an optional message instead of the tub. Both are
rules on the tub's routes, applied by tubd's own Caddy (the one traffic
analytics and direct addresses use): with analytics off, Caddy now runs
for just the addresses that have rules, and the others still go to their
tubs straight. Maintenance wins over the password while both are set.

- **Fail closed.** While Caddy can't start, an address with rules is left
  out of the tunnel's routes (Cloudflare answers 404) rather than sent to
  the tub without them.
- **Only the hash is kept**: bcrypt from `caddy hash-password` in Caddy's
  image, the password on stdin, never on a command line. A password tubd
  makes is returned once. The tub's info shows the user, never the hash.
- **Not on the owner's own proxy.** tubd only hands routes to Nginx Proxy
  Manager, Traefik or the owner's Caddy, so it refuses rules for an address
  one of them serves (and an address there for a tub with rules), naming
  it. Direct addresses go through tubd's Caddy and get the rules.
- The LAN port stays open: it is how the owner and agents check the tub
  during maintenance.

Rejected: a sign-in page of tubd's own (tubd in every request's path, and
more to keep secure than basic auth over HTTPS); a maintenance switch that
stops the tub (the point is to work on it while visitors see the page).

### Redeploys, deploy hooks, registry logins and required keys (0.55)

Coolify-parity, phase 3. Four small pieces of the deploy workflow.

- **Redeploy** (`tub.redeploy`) deploys the version in the tub's history
  again through the same path as a revert, but pulls images
  (`compose pull` for the services of the tub's own compose.yaml that
  name an image and have no build: tubd's sidecars, like the mesh, are
  built here and no registry has them) and keeps no prebuilt image, so a
  service on `:latest` gets the new one and built services build again.
  `noCache` (also on `tub.deploy`) adds `build --no-cache --pull`.
- **Deploy hook** (`tub.hook.create`): `POST /v1/hooks/deploy/<tub>` with a
  token in `Authorization: Bearer` (or `?token=`, for CI that can't set a
  header). One per tub; tubd keeps its sha256 and compares in constant
  time; a new one replaces the old. A tub that follows GitHub checks the
  branch (as a push would); any other redeploys. It answers 202 at once,
  or with `?wait=1` when the deploy has settled. The route sits before
  sign-in and CSRF, like GitHub's webhook, and is allowed through a
  private dashboard's public address: the token is the check. A wrong
  token, an old one and a tub without a hook all answer the same 401.
- **Registry logins** (`registries.set`, settings group, sensitive):
  checked with `docker login --password-stdin`, kept in
  `.tubd/registries.json` (mode 600) and written into the Docker config
  of tubd's container at every start, since that file is not in the state
  folder. Reads show host and user only.
- **Required keys**: `needs: [{key, required: true}]` in tub.yaml. After
  shared keys fill the .env and before any sign-in client is made or
  anything built, a required key with no value refuses the deploy with a
  422 that names it and says how to give it: for a tub that exists, `env`;
  for a new one, `deploy --add-env <file>` (the CLI never sends the
  folder's .env, and an uploaded .env only adds keys the tub lacks) or a
  shared key.

Rejected: a hook secret signed like GitHub's (CI tools differ in what they
can sign; a bearer token over HTTPS works from all of them); keeping
registry passwords only in Docker's config (lost when tubd's container is
made again).

### External routes

A service can be reached from outside by something tubd does not run: a
reverse proxy, a port forward, another tunnel. tubd can't see those, so
whoever sets one up records it: `POST /v1/tubs/<name>/external {url, via?,
service?}`. It is kept in the tub's record in `state.json` (`external`),
carried across deploys, and shown as a dashed chip with a "via" tag. tubd
never routes, checks or removes it. A public service with no address of
either kind is shown as **Private**.

### Files

`src/files.ts` lists a folder of the tub, reads a text file and saves a
config file. Rules:

- Every path is resolved with `realpath` and must stay inside the tub's
  folder, so `..`, absolute paths and links that lead outside are refused.
- Text up to 512 KB is shown. Only config files by name (YAML, JSON, TOML,
  `.env`, `.conf`, `Dockerfile` and similar) are saved, and only files that
  already exist. `tub.yaml` is read-only: tubd acts on it only in a deploy,
  and an edit in place would leave ports and addresses out of step.
- A save writes into the same file instead of swapping in a new one, so a
  container that mounts the file itself sees the change. YAML and JSON must
  parse. The caller's `mtime` guards against overwriting a newer file.
- A save goes through the store's queue, so it can't race a deploy.

### Agents sign in; deployment.yaml; template exports (0.23.0)

- **Agents sign in with a tool, not a pasted key.** The `shebang-tubs` npm
  package (in `cli/`) runs a device flow against the instance:
  `POST /v1/agent-login/device {name, url}` gives a code and a link to
  `#/approve/<code>` on the dashboard; the owner approves there (any open
  dashboard shows a bar while one waits); the next
  `POST /v1/agent-login/token` hands the key over once. Each agent has its
  own `tubs_` key, stored hashed in `.tubd/agent-keys.json`, listed in
  Settings with its last use and revocable alone; `DELETE /v1/agents/self` is
  its logout. Receipts carry the agent's name. Codes live in memory for 10
  minutes. The approval link is built on the address the agent was given only
  when that is the address its request came to; through a private dashboard's
  public address it is the address the owner last opened the dashboard at.
  The instance key stays for scripts. The agent's instructions now say only
  where the instance is and how to sign in; `GET /v1/guide` (and
  `shebang-tubs guide`) carries the rest, so it matches the instance.
- **The instance has a name**, chosen in the first onboarding step and kept
  in `.tubd/instance.json`. It is the dashboard's label:
  `<name>.<main domain>`. Renaming makes the new DNS record first, so a name
  someone else's record holds is refused and the old address keeps working;
  a name taken at publish time shows as taken until the owner picks another.
  Webhooks follow the rename.
- **Public access to the dashboard is a switch.** Off, its address stays
  reserved and routed, but answers only GitHub's webhook, agent sign-in and
  requests with a key; everything else gets a short "private" page. That
  keeps GitHub pushes and agents working for an owner who wants the
  dashboard on their own network only.
- **deployment.yaml** is where a tub runs, written into the tub before every
  start (in place, so a running container with it mounted sees changes),
  mounted read-only at `/run/tub/deployment.yaml` into the services the tub
  builds or publishes, with a label holding a hash of where it is so those
  services are recreated when it moves. A move keeps the old place under
  `previous`. Never in the history or a template; carried by a full export,
  which is how an import learns it moved. An external route (a reverse proxy
  the owner recorded) now counts as the tub's public URL when tubd gives it
  none.
- **Template exports** are the code only: no `data/`, `restore/`, `.env` or
  `deployment.yaml`, nothing quiesced, and a run guide that starts with the
  tub's `init` command.


### Sites: a page, its files, a few functions (0.43)

Braven, 2026-12-11: "a simple cdn and functions bundled with tubs for those
really extra simple deployments where it's just 1 html page". A site is a
Workers project (`wrangler.json`: `assets.directory`, optional `main` and
`kv_namespaces`) that the `site` build pack runs with workerd, Cloudflare
Workers' open-source runtime (src/sites.ts). Auto picks it for a folder with
a wrangler.json, after a Dockerfile and before Railpack; a site may bring
its own tub.yaml.

- **No build.** The compose service is `shebang-tubs/sites:<workerd
  version>`: workerd and esbuild (carried in tubd's image at /opt/sites,
  as workerd needs glibc) on distroless Debian, built by tubd the first
  time a site needs it, before a deploy changes anything and before any
  start (TubCompose's beforeUp), so a pruned image comes back.
- **Hardened**: read-only root, all capabilities dropped, no new
  privileges, the folder mounted at /site. workerd itself refuses
  connections to private addresses.
- **Never served**: with `assets.directory` "." the folder holds `.env`,
  `data/` and tubd's files, and workerd would serve them (tested: `/.env`
  answered 200). The pack, and every deploy of a site, merges them into
  `.assetsignore`, which workerd honours; `data/`, `restore/` and `images/`
  as the assets folder are refused.
- **State**: KV in `data/workerd/` (out of history, in snapshots and
  export); a site with KV is stopped for a snapshot (`export.quiesce`),
  as KV is SQLite. Secrets come from `.env`.
- **Why a container per site with functions**: in one workerd process a
  function busy for 8 s held another site for 7.5 s (open-source workerd
  has no CPU limits), and any change restarts the process. Measured cost:
  12 MiB per site container.

### Files-only sites share one workerd (0.44)

Braven, 2026-12-11: "it won't be really efficient to have one process for
each file". A site with no `main` (src/shared-sites.ts) runs in one workerd
for the whole instance, with a port per site: the tub's own host port.

- **Two containers, one configuration.** `tubd-<id>-sites` runs on the
  host's network and listens on the host ports itself; `tubd-<id>-sites-edge`
  runs on the edge network, where tunnels and Caddy reach a site at
  `http://tubd-<id>-sites-edge:<port>` (the route's `service`), only while
  an edge network exists. Proxies that reach tubs through host ports find the
  site where they always did. Both run `workerd serve --watch` on
  `.tubd/sites/config.capnp`: adding, removing, stopping or starting a site
  rewrites it and workerd reloads in place.
- **Why not one container with published ports**: Docker can't add a port
  to a running container, so each change meant a new container, and
  docker-proxy's setup and teardown grow with the ports: 1.8 s offline for
  every shared site at 23 ports, about 4 s at 60. With `--watch` a new site
  cost the others one failed request in 335 (a 22 ms reload).
- **The container never sees a tub folder.** A deploy copies the site's
  files into `.tubd/sites/www/<tub>/` (hard links when the file is readable
  by anyone, a 0644 copy otherwise, as workerd runs without
  CAP_DAC_OVERRIDE), less `.assetsignore`, NEVER_SERVED for `"."`, symbolic
  links and special files, then swaps the folder in with two renames. The
  files service is rooted at `www/`, so a new version answers without a
  reload. Secrets and data are not even mounted.
- **One worker of tubd's** serves every site the way Cloudflare's assets do
  (auto-trailing-slash, `not_found_handling`, types, a size-and-mtime ETag,
  ranges). Each port injects `x-tubs-site`, which workerd sets over a
  client's own. It refuses encoded slashes, backslashes and dot segments but
  `.well-known`, and never sends a folder listing on.
- **Hidden behind compose.** `SiteCompose` (a TubCompose) is what the store
  gets for a tub whose compose.yaml the site pack wrote: `up` publishes a
  files-only version (and downs a container of its own from before) or
  runs the container for one with functions; `ps`, `stop`, `start`, pause,
  logs and `down` answer from the shared registry (`.tubd/sites/sites.json`).
  Files-only sites stay off the mesh: the automatic join skips them and a
  join by hand is refused, as a sidecar needs a container of its own and
  their address already reaches everything they have. (testtub, mesh on,
  first put one in its own container with a sidecar: two containers for a
  page.)
- **Measured**: 22 sites in 16 MiB for the process; a site added in under a
  second.

### Sites on the agent's machine: `shebang-tubs dev` (CLI 0.34)

For an agent with no access to the instance's machine (Braven's third way of
working: the CLI carries the dev tools, build locally, ship). `dev <folder>`
(cli/src/site.js) runs a site as tubs would: npm fetches workerd and esbuild
at tubd's versions (`npm exec --package=...`, cached, no global install),
then a site with functions runs in wrangler mode with `--watch`, its `.env`
and KV in `data/workerd/`, and a files-only site runs on tubs' own shared
worker from a temporary copy of its files, re-copied on every change. It
checks wrangler.json as a deploy does. The worker, ignore rules, versions and
never-served list are copies of tubd's; a CLI test imports tubd's modules
from the repository and fails if they drift.

### Small tub networks (0.45)

Docker's default pools hold 31 networks (15 /16s and 16 /20s), and Compose
gives every project one: Braven's machine, with a dozen tubs beside other
Compose projects, ran out ("all predefined address pools have been fully
subnetted"). tubd now gives each of a tub's own networks a /26 (62
addresses) from a range of its own, in the override it writes anyway
(src/subnets.ts): `TUBD_SUBNETS`, or the first of a few 10.x /16s that no
host route (read from /proc/net/route in an alpine container on the host
network) and no larger Docker network overlaps, kept in
`.tubd/subnets.json`. A /16 holds 1024. Each block is checked against every
Docker network on the host, so two instances on one machine share a range;
the block is kept in the tub's record, and one another network took is
replaced. A tub on a network Docker sized moves when it starts. A running
one waits for the owner (see "Starting a newer tubd"), because Compose
recreates its network, which takes a few seconds; a paused one is left. tubd's own new edge and mesh-head
networks get blocks too (existing ones stay). Instance info shows the
networks left, the `networks.low` alert fires under a tenth (or 10), and
Docker's own network errors are explained. Rejected: changing Docker's
`default-address-pools` (host-wide, restarts Docker, other projects) and one
shared network for all tubs (tubs would reach each other's databases).

### Moving a tub: `shebang-tubs import` (CLI 0.36)

`deploy` carries code only, so a redeploy can't overwrite live data; an
export zip carried data the CLI could not send back. `import <zip>` sends
it as it is to `PUT /v1/tubs/<name>` (the dashboard's import) for a new
name only, and `deploy` of a new tub notes that `data/` and `restore/` stay
behind.

### No shared design system (added in 0.46, removed after 0.67)

Settings once held one look for every app: colours, fonts, corners and notes,
which agents read in the guide and copied with `design --css`. Braven,
2026-12-25: it felt too rigid; "remove the feature completely". Agents were
told to change it whenever the owner commented on an app's look, so a remark
about one app became the rule for all of them. Settings > Design system,
`/v1/design`, `shebang-tubs design` and the guide's section are gone. The
guide's `ui` topic now says to give each app a look that suits it and to
change only the app the owner commented on. Its rules on loading states,
contrast, phones and motion stay: they are about pages working, not style. A
preference for every app can go in the house rules. A `design` left in
`instance.json` is ignored, and tubs keep the CSS they copied.
Rejected: keeping it as a suggestion (a settings page for something agents may
ignore), and hiding only the setting (agents could still create one).

### Browser checks: `shebang-tubs browse` (0.47, CLI 0.38)

An agent building a tub could curl its pages but not see them: console
errors, a fetch that 404s, a table that makes the phone layout scroll
sideways, a pale label. `tub.browse` (`browse <tub> [/path ...]`) runs a
headless Chrome (`chromedp/headless-shell`, pinned, about 600 MB, pulled on
the first check) in a container on one of the tub's own networks, drives it
over the DevTools protocol with Node's WebSocket (no library; src/check.ts),
and opens each page at 390 px, then 1280 px. It opens the tub's https
address when it has one, as a visitor would, else its main public service
on that network. Without paths it follows the start page's same-site links
up to 8 pages (20 at most), never ones that look like sign-out or delete.
`signedIn` first follows a test sign-in link (tub.test-login), so the
browser carries the session to every page; a page that ends up on another
host says the session didn't hold. Each page reports its status, console
errors and uncaught exceptions, failed requests, sideways scrolling (with
the element that pokes out furthest, not counting ones inside a box that
scrolls), and what the guide's `ui` topic asks for that a script can see:
tap targets under 40 px at 390 px (links in running text excepted), text
under 4.5:1 (3:1 when large) against a solid background, images without
alt, fields without a label, buttons and links without a name, and a
missing title, lang or viewport. `shots` adds a JPEG of the first screen
at each width; the CLI saves them with `--shots dir` so the agent can look.
One check runs at a time, for at most 180 s, and the browser container goes
when it ends (tubd removes any left over when it starts). The CLI exits 1
while there is something to fix, so it can gate a deploy. It is in the
`apps` group, like test-login: it starts a browser and can make a test user.
Rejected: a browser in the CLI (agents without one, or in a sandbox, could
not use it, and the guide's three ways of working include no-SSH agents);
Chrome in the tubd image (600 MB for every instance whether used or not);
a browser library such as Playwright in tubd (the protocol calls needed are
few, and tubd keeps two dependencies); browserless (2.6 GB). Named `browse`
because `check <tub>` already asks GitHub for a new commit.

### Shared keys (0.48, CLI 0.39)

Third-party keys (OpenAI, Stripe, a mail password) used to go into one tub's
.env at a time: the owner pasted the same key for each app, and a rotated key
meant finding every copy. Now the owner gives a key once, in Settings ›
Shared keys or through an agent (`keys set NAME`, the value piped in or typed
at a hidden prompt, never an argument, so it stays out of shell history and
process lists). It is kept in `.tubd/keys.json` (mode 600).

- **Asking is tub.yaml `needs`**, which already existed: a tub that needs
  `OPENAI_API_KEY` and has no value of its own gets the shared one written
  into its .env at deploy, and at once when the key is first kept. A tub's own
  value wins and is never overwritten.
- **Replacing reaches every copy**: tubs whose .env holds the old value get
  the new one and their running services are recreated. Whether a tub uses a
  shared key is read from its .env (the value equals the shared one), so
  there is no second record to drift; the env view marks those keys
  `shared`.
- **Values go one way.** No action returns them, to the owner or an agent:
  `keys.list` shows names, what each is for, lengths and the tubs using them,
  plus `wanted`, the keys tubs need that nobody has given, so an agent knows
  what to ask the owner for once. A tub's own .env still shows values to
  whoever may read secrets, as before.
- **Forgetting** removes the key from the instance only; tubs keep their copy
  (`keptBy` names them), so an app never loses a working key by surprise.
- **Exports stay complete**: the value is in the tub's .env, so a zip still
  runs elsewhere without tubd.

Rejected: injecting values at container start without writing .env (exports
and `docker compose` outside tubd would break); a `keys:` list in tub.yaml
separate from `needs` (two ways to ask for one thing); encrypting the file
with a key kept beside it (no gain over mode 600 on the same disk; the
off-site copies of snapshots are encrypted already). Coolify's team, project
and environment levels collapse to one level, since an instance has one owner.

### Starters: `shebang-tubs new` (CLI 0.35)

Three folders in `starters/` that already follow the guide's checklist,
which the package carries (prepack copies them, as it does the guide) and
`new <starter> <folder>` copies with `{{name}}` filled in: `page` (a
files-only site with a 404 page: the shared process), `form` (a site whose
function saves form entries to KV and lists them behind an `ADMIN_TOKEN`
that its `init` writes) and `app` (Postgres 18 and a small Node server, with
`init` writing the database password and the `export`/`restore` services of
topic `data`). A site with `init` in its tub.yaml gets no empty `.env` from
the site pack any more (tubd 0.44.5), since tubd runs `init` only when `.env`
is missing. A CLI test writes each one and reads it with both readSites.

### One setup: the connect code and house rules (0.41)

Braven, 2026-12-11: one setup when the instance is set up; after that an
agent the owner told to build goes ahead, and "make it public" in the
owner's request is the approval for that too.

- **The connect code.** Onboarding's last step (and Fleet > Connect an
  agent) copies instructions that carry the instance's connect code
  (`tubc_`, 24 random bytes, in `.tubd/agent-connect.json`, 0600, so the
  dashboard can show it again). `shebang-tubs login <url> --connect <code>`
  calls `POST /v1/agent-login/code {code, name}`, open like the device flow
  and through a private dashboard's address too, and gets a `tubs_` key of
  its own at once, with the default grant: no approval. `GET
  /v1/agents/connect` shows the code and `POST /v1/agents/connect` makes a
  new one (group `agents`); the old code stops working, keys already given
  keep working. The device flow stays for owners who want to approve each
  agent, and for agents without the code.
- **House rules**, onboarding's step before Connect an agent: common rules
  as checkboxes (online when asked without asking again; sensible defaults,
  stopping only for money, outside accounts and the owner's content; naming;
  testing; rebuilding its own apps; asking before deleting people's data;
  never spending money), all checked to start, plus up to 20 of the owner's
  own lines. Saved in the instance settings (`src/house-rules.ts`); `GET
  /v1/rules` (any agent) and `PUT /v1/rules` (group `owner`: an agent does
  not write the rules it works under). The guide's entry file starts with
  them (`{{rules}}`), so every agent reads them before anything else, and
  `shebang-tubs rules` prints them. Fleet > House rules changes them.
- **Test sign-in** (0.42). An agent checks the signed-in pages itself instead
  of asking the owner to sign in: `shebang-tubs test-login <tub>` (`POST
  /v1/tubs/:name/test-login`, group `apps`) uses the tub's own sherlock
  client from its `.env` against sherlock's `/oauth/v1/test-users`, and
  returns a five-minute link that starts at tub.yaml's `auth.login` (default
  `/`) and ends signed in through the app's real callback. The test user
  signs in to that app alone and expires in a day; tubd uses the newest
  one again (so its data stays) unless `fresh`, and deletes the oldest when
  the app has its ten. sherlock's side is in shebang-services
  (`feat/oauth-test-users`); until it is deployed the action answers 501.

### The deploy graph

A tub's Deploys answers "when was this deployed, and from what branch" and
then shows every deploy as a git-style tree. `src/deploy-graph.ts` builds it
from what tubd already keeps and asks nothing of GitHub: the deploy log
records each deploy's commit, the followed branch's commit it began from
(`base`), the code tree it built and where a published one came from. A
branch leaves the line at the newest live deploy of its `base` and joins it
at the deploy whose commit brought it in. When a preview is removed its
deploys move to the tub it previewed (`deploys.archive`, the last 10), so
merged and closed branches stay as shadows. `web/deploy-graph.js` places and
draws it; the browser gets it from `GET /v1/tubs/<name>/deploy-graph`.

Publish deploys the exact code tree a preview was built from, not the
branch as it is now, and only when it is the branch's newest build, it was
built after the live version, it is not from a fork, and the live version
is the one the caller saw (`live`). The next push to the followed branch
replaces it. Rejected: merging on GitHub (a deploy tool should not write to
someone's main), and publishing older builds (that is a revert). Branches
removed before this version are not in the tree. The full design is
`docs/superpowers/specs/2026-12-25-deploy-graph-design.md`.

**A tub's sections.** Sixteen became twelve: Limits and Metrics are
Resources, History is part of Deploys, the boot log is a switch in Logs, and
what the danger zone held was already in the tub's menu. Addresses of the
old sections go to the new ones (`MOVED_SECTIONS` in `web/app.js`).

Twelve still read as a maze: four tabs, the rest behind More and an Advanced
switch, with viewing and changing mixed on every page. Braven found it hard to
understand. So what you look at now has a tab each (Overview, the tub's own
pages, Deploys, Logs, Usage, Files, Snapshots), and what you change is in one
Settings tab that works like the main Settings: General, Addresses,
Environment, Limits and Automation. Services lost its tab: each is on Overview
with its logs and terminal, and its addresses are in Settings. The mesh is
"Private network" under Addresses, and `tubd-mesh` is not listed as a service.
A section keeps its own address (`#/tub/<name>/env`), which opens the page it
is on. Rejected: one side menu holding everything, because it was still one
long list to search.

Automation was rows of settings and a list of up to 20 runs for each task
that all read the same. Now the repository stands over a picture with three
switches under it, and each task shows its runs as bars. A map of the
repository, its switches and what they lead to was tried and dropped: it was
a lot to read for three switches. `web/cron.js`
says a schedule in words and leaves the ones it cannot say exactly as cron.
Schedules follow tubd's clock, which is UTC unless TZ is set, so the row names
the zone to a reader whose own clock differs.

Since 2026-12-28 Logs, Files and Snapshots are pages of Settings too, at
Braven's request, so a tub has four tabs. A service's logs stay one press away
on Overview. Visitors lead Overview and Usage. CPU is shown as a share of the
whole machine; the API and the command line still take and give cores, and the
page converts (`share`, `coresShare`). A limit nobody touched keeps the exact
cores it was set to. Addresses is one drawing with the private network in it.
`GET /v1/tubs/:name/env` gives the owner's own session the values of settings
that look nothing like a secret (`plainSetting` in `src/env.ts`: anything in
doubt stays hidden); an agent's key never gets a value without `reveal`.

### History, snapshots and GitHub (0.22.0)

**History.** Each tub has a git repository in `.tubd/history/<tub>.git`
whose work tree is the tub's folder. Every deploy, saved file and icon
change commits it, with who did it in a `Tubd-By` trailer. `data/`,
`restore/`, `.env`, `images/` and the tub's own export excludes are never
committed: data belongs in snapshots and secrets stay on the machine.
Kept outside the tub so an export or a GitHub push never carries it. A
revert writes the old commit into a staging folder and deploys it like an
upload (the data stays, `.env` merges), and is itself a new version. A tub
from before 0.22.0 gets its current folder as a first version before its
first change.

A git repository inside the tub's folder, such as a vendored library, is
recorded file by file like any other folder, without its `.git` and without
the `.env` files it doesn't track itself. Only the settings of tubd's own
repository apply. `History.stage()` is the only place git is given a tub's
folder. A file or folder git can't take is left out, or stays as the version
before had it. The deploy names these, and the `.env` files it left out.

**tubd's environment.** It stays with tubd. Every command gets a short, named
list of its variables (`src/run.ts`: paths, Docker's own settings, proxies,
certificates, time zone and language), and Compose the tub's `TUB_*` ones on
top. A time zone or language in the tub's `.env` wins over tubd's, unless
it comes out empty.

**Deploys from a folder.** `deploy()` unpacks the zip and hands the folder
to `deployStaged()`; a revert and a GitHub commit hand it a folder too. So
every path runs the same checks, port allocation, sign-in sync and swap.

**Snapshots.** A zip of `data/`, `restore/` and `.env` in
`.tubd/snapshots/<tub>/`, taken the way an export is (quiesce services
stopped, export hook run, export excludes left out). Taken before every
deploy, revert and restore, on a schedule (default daily), and on demand.
Retention: at most `maxCount` (default 10) and at most `maxBytes` (default
2 GB) per tub, oldest first, the newest always kept; a tub can set its own
in `.tubd/snapshots.json`. Each records the code version it ran, so
"restore data and code" can put both back: the tub runs on with its data
until that version has passed every check and is built, with the `.env` it
will have, and only then is it stopped and its data swapped. A restore that
fails after that puts the code and record back and starts the tub again. The
data is put back from the snapshot taken just before, and only if the swap had
begun: that snapshot goes without the export excludes, which the error then
names. A restore keeps today's values of the `.env` keys tubd manages
(sign-in and Shebang services credentials), since the clients behind them
may have changed since.

**GitHub.** The owner connects an account with GitHub's device flow (the
owner types a code on github.com; no client secret on the machine) through
shebang's OAuth app (`TUBD_GITHUB_CLIENT_ID`), or pastes a token. The token
is in `.tubd/github.json` (0600) and reaches git only as an
`http.<github>.extraheader` through git's environment, never argv or a
remote URL. A tub follows `{repo, branch, dir}`: tubd fetches the branch
into the tub's history repository and deploys `<sha>:<dir>`, which must
hold the whole tub (a `tub.yaml` at least). Polling every minute is the
default; when the dashboard has a public address tubd adds a webhook to the
repository (HMAC-signed with a per-instance secret, one per repository) and
polls every 15 minutes as a fallback. A commit that fails is remembered and
not retried until a newer one or Deploy now. An upload to a tub that
follows GitHub is pushed there as one commit replacing `dir` (authored as
the owner's no-reply address), but only if the branch is still at the
commit tubd last saw, so nobody's push is overwritten. Following an empty
branch (a new repository) publishes the tub's current version to it first;
agents can create private repositories through the API.

The account is a feature that can be turned off (`src/modules/github/`): it
puts the account in `src/code-host.ts` while it runs, and `store.ts` follows
repositories with whatever is there. Off, tubs keep running what they have
and the account stays saved; turned on, every tub that follows a repository
is checked at once, since pushes may have been missed.

Connect GitHub opens one popup: the code, copied, for three seconds, then
GitHub's page in a window of its own, then it closes once tubd hears the
approval. Browsers only open a window soon after a press, so when one refuses,
an Open GitHub button takes over. Closing the popup keeps the code on the page
behind it, with Cancel. A login still waiting is kept in
`.tubd/github-login.json` (0600), so an update or restart does not lose it. `GET /v1/github` asks GitHub at most every five minutes
whether it still takes the account; a 401 there or in any other call sets
`refused`, and Settings offers Connect again. The old account stays until the
new sign-in lands, so webhooks keep their secret. Run
`node test/ui/github-login.ts` from `tubd/` to exercise it.

### The Shebang services agreement (0.21.0)

Shebang services (Sherlock sign-in for tubs, MQTT, TURN) are offered only
once the owner agrees to them, in the onboarding step between web addresses
and sign-in, or in Settings > Shebang services. The answer is kept in
`.tubd/services-consent.json`; an instance that finished its first run
before this counts as agreed (its owner agreed on the old setup page).
Without it: Sherlock shows as blocked and can't be turned on, a tub asking
for it is refused at deploy, and connecting Shebang services is refused. An
update while Sherlock is blocked leaves its saved setting alone, so agreeing
later brings it back. Withdrawing is refused while Shebang services are
connected or a tub signs in with Sherlock. Signing in to the dashboard with
a shebang account is not a Shebang service and needs no agreement.

**Agreeing again when the terms change (2026-12-25).** The terms promise to
ask again before a change that matters. `termsUpdates` in
`web/services-terms.js` lists each such change, newest first, with what it
means for the owner; the newest date is the terms' version. An agreement keeps
the version that was on screen: the dashboard sends it with
`PUT /v1/services/consent` and with Connect, and Desktop sends its own copy's.
An older version, or none (agreements from before this), makes
`services.outdated` true in `/v1/instance`. The dashboard then opens the terms
once in each browser with what changed at the top, and keeps a notice on the
overview and in Settings until the owner answers. Not answering changes
nothing: an update must never take apps down. An owner who does not want the
new terms turns the services off as before. A page still showing older terms
than tubd has is refused with a 409. A test holds the text to its version, so
an edit can't skip the choice of asking again.

### The Shebang services beta (2026-12-04)

Braven's call for the beta test: two kinds of shebang account. Anyone can
make one and use it for what the shebang account itself does (signing in
to the dashboard, and Sherlock sign-in for tubs). Everything else Shebang
hosts (tubs.dev, Mobile connect, MQTT, TURN, the webhook inbox, status
pages, the mesh) needs the account to be in the beta: its owner enters an
access code from Braven, or Braven lets the account in on
internal.shebang.pro. shebang services enforces it (403 with reason
`beta`) and owns the codes; tubd only asks.

tubd keeps the access shebang services last reported beside its key
(`access`, absent from services older than the gate, which means in). A
403 `beta` from any call flips the saved access to public, so an account
Braven takes out of the beta is asked for a code again.

Out of sight until the code is in (0.40.3, Braven's call): the beta
services are not shown to an account outside the beta at all, rather than
shown greyed with a "needs an access code" note. Onboarding's Shebang
services step lists the Shebang Identity Service (SbIS) and "More to come"
and never asks for the code; users set the rest up in Settings when they
need it. Settings > Shebang services is the one place the access code
form appears (`POST /v1/services/access-code`, owner only, once the account
is connected). Once in, the same row lists what the code opened (tubs.dev,
MQTT, TURN, the webhook inbox, status pages, the mesh over shebang, and
what is coming), then the mesh pointer, the allowance, and MQTT and TURN.
Outside the beta: Web addresses has no tubs.dev or Mobile connect (a
tubs.dev address already connected keeps its row), onboarding without a
domain is LAN only, Fleet > Network offers this instance and another head
but not shebang's hub, and the overview's Shebang services panel names SbIS
instead of the meters. The dashboard decides with one check, `inServicesBeta` (agreed,
connected, access not `public`); tubd and shebang services still refuse
the calls themselves, so hiding is presentation, not the gate.

### Several domains (0.20.0)

The owner can connect more than one domain. Each gets its own tunnel
(`tubd-<id>` for the first, `tubd-<id>-<key>` after) and its own cloudflared
container, all on the one edge network, so a tub joins one network
whatever domains its addresses are on. `.tubd/tunnel.json` holds
`{tunnels: [...]}`; the single-tunnel file of earlier versions is read as
the first. An address belongs to the connected domain it ends in: its
record goes in that zone pointing at that domain's tunnel, and each
tunnel's routes are only its own hostnames. The first domain is the main
one (the default for addresses that name none, and the dashboard's).
Disconnecting one domain removes its addresses (a tub's main address moves
to its next remaining one) and then its tunnel; disconnecting the last is
turning public addresses off. The dashboard trusts CF-Connecting-IP from
every connector's address.

### Moving an address to another tub

`POST /v1/tubs/:name/addresses/:label/move {to, service?}` makes an address
open another tub, or another public service of the same one (`moveAddress` in
`store.ts`). The other tub joins the edge network and learns its address first,
then every route is written once, so visitors go from one app to the other and
never find nothing. The DNS record stays the same record: only its comment,
which says whose it is, changes in place (`Edge.handRecord`). The first tub
learns last that the address is gone, and leaves the edge network if that was
its only one.

What belongs to the address moves with it: a pause does. What belongs to the
tub stays: its password, its maintenance page, and a redirect between `@` and
`www`, which ends when one of the two leaves. A stopped tub stays stopped and
answers once it starts. When any step fails, both tubs, the routes, the record
and the sign-in values are put back. A preview's address can't be moved, nor
can one be moved to a preview or to a tub that is paused.

### Switching a tunnel off

`PUT /v1/tunnel/pause {domain, paused}` removes a tunnel's connector and
puts `paused: true` beside it in `.tubd/tunnel.json`. The tunnel, its DNS
records, its routes and every address stay, and routes keep following the
tubs while it is off, so switching it on again only starts the connector.
Nothing else starts it: not a restart, an update or a changed address. For
tubs.dev, coming back on asks the relay whether the name is still this
machine's, and stays off if it isn't; ports shared through it stop with it.
A domain behind the owner's own proxy has no connector and answers 409. A
domain that is off can't be made the main one.

`GET /v1/tunnel` says `through` when the request came in through one of the
tunnels: the domain, and the ways in that work without it right now (Shebang
Connect with remote control on, or the address of Mobile connect). Without
one, switching that tunnel off answers 409: the owner would lock themselves
out. `src/ways-in.ts` works it out.

Settings › Network draws it all (`web/tunnel-map.js`): the internet, a line to
each domain, and one from each address to the tub that it opens.

### Auth0 removed, custom added (0.18.0)

Auth0 is gone as a sign-in provider (Braven, 2026-11-24): its Connect flow,
its settings and its per-tub applications. An instance that had it loses it
on start; `.tubd/auth-providers.json` forgets the Auth0 keys at the next
save. tubd no longer deletes anything in an Auth0 tenant, so applications it
made there stay until the owner removes them, and a tub whose `tub.yaml`
still says `auth: auth0` is refused at its next deploy with the list of
providers. `custom` takes its place: see the provider table above.

### Icons

`icon` and `color` in tub.yaml. `icon` is a name from the bundled Lucide
library (the image carries only its `icons/` folder), or a path to an image
in the tub. A name with an image extension is a file; anything else must be
a library name. An unknown name or a missing file is a deploy warning, and
the dashboard falls back as below. The API and the dashboard change them
by rewriting those two keys of tub.yaml in place (comments kept); an
uploaded image is saved in the tub as `tub-icon.<ext>`. Tub images are served
with `Content-Security-Policy: default-src 'none'; sandbox` and only ever
drawn through `<img>`, so an SVG's script can never run. An update whose
tub.yaml names no icon or colour keeps the tub's current ones.

Without an icon, `src/known-app.ts` looks for the app the tub runs: the
template named in tub.yaml's "From Coolify's" line, or else the image of its
public (or only) service, matched to the images in the template catalogue.
The tub's name alone never decides it, and neither does a general image such
as nginx. The API returns the template's slug as `app`, and the dashboard
draws `/template-icons/<app>.png`. `web/logos.js` lists the logos that fill
their tile and the light ones that need a dark tile; run
`python3 scripts/logo-backing.py` in `tubd/` after changing a logo. A tub
that is no known app gets its first letter on a colour from its name.

## Templates

Short Markdown notes (Q11) that agents read for ideas, never a fixed set of
pieces: agents use the best tool for each job. Starting set, with rough idle
memory from today's containers:

| Template | Shape | Idle |
|---|---|---|
| small | Node + plain Postgres (beadreader's shape) | ~100 MB |
| standard | Node + `supabase/postgres` + GoTrue with sherlock sign-in + PostgREST | ~250 MB |
| full | standard + Storage + Realtime + a worker | ~400 MB |

Each template sets a default memory cap per service; agents may change it.

## tubd

The program that runs an instance's tubs (`tubd/`). It runs in a container
with the Docker socket and the instance folder `TUBD_DIR` mounted at the same
path inside and out, so the bind mounts in a tub's compose file resolve on
the host.

```
$TUBD_DIR/
  tubs/<name>/            each tub, exactly as in its zip (plus live data/db)
  .tubd/state.json        host port per tub, ports its other services hold
  .tubd/overrides/        the compose file tubd layers on each tub
  .tubd/api-key           the instance API key (also printed once at first start)
  .tubd/owner.json        the owner's user name and scrypt password hash
  .tubd/sessions.json     dashboard sessions, as sha256 of the cookie value
  .tubd/shebang-client.json  the sherlock client for Sign in with shebang and the dashboard addresses it accepts
  .tubd/activity.jsonl    receipts: one line per change, by the owner or an agent (mode 600)
  .tubd/instance-id       six hex characters naming this instance's tunnel, network and connector
  .tubd/tunnel.json       Cloudflare token or sign-in grant, zone and tunnel, once public addresses are on (mode 600)
  .tubd/auth-providers.json  sign-in providers, the default, Clerk keys (mode 600)
  .tubd/state.json        also each tub's sign-in client and unused Clerk claim link (mode 600)
  .tubd/onboarded         present once the owner finished or skipped the first-run steps
  .tubd/holds.json        restarts the owner agreed to that aren't finished yet
  .tubd/parts/            what a slim core downloaded, and the signed list it came from
  .tubd/staging/, exports/
```

### Starting a newer tubd

A newer tubd restarts nothing that a running tub, or anyone elsewhere,
uses. It works out what waits from what runs (`src/parts/restarts.ts`), in
six parts: `addresses` (connectors and Caddy), `sites` (the shared sites),
`head` (the mesh head's agent), `gateway` (the mesh gateway and the tubs'
sidecars), `networks` (tubs on a network Docker sized) and `relay`. A part
that affects nobody is replaced at start. When it can't tell, it waits.

- **Holds** (`src/parts/hold.ts`): each helper container keeps the image it
  runs until the owner agrees in Settings under Updates
  (`POST /v1/updates/finish`). New addresses and settings still reach it
  meanwhile. One that has to be replaced for another reason gets the new
  image.
- **An approval** names the tubs it covers and the versions they move to.
  It is saved in `.tubd/holds.json` until it is done, so a restart that was
  cut short is finished at the next start. If that tubd wants another
  version, or another tub needs a restart by then, the owner is asked again.
- **The relay's broker** runs on tubd's own image, which every release
  changes. Its version is a hash of the relay's sources and of Node's
  version, kept as a label on the container (`src/relay/version.ts`). So it
  waits when the relay itself changed, or the Node that serves its TLS.
- **Parts**: the usual image has everything inside. A slim core (the
  Dockerfile's `slim` target) has a `build.json` and downloads the site
  runtime and the mesh's images and clients itself (`src/parts/slim.ts`),
  from the signed list of its own version or its channel's current one. It
  starts without them after a short wait and tries again every five
  minutes. Until they are here, sites and mesh tubs that need them say so.
  Only once the files of the installed list are gone for good does it take
  a newer list, and never one that needs a newer core.

How updates are built, signed and published is in
[telemetry.md](telemetry.md#publishing-an-update-in-parts).

HTTP API. Agents send `Authorization: Bearer <instance key>`; the dashboard
uses the owner's session cookie (see "Dashboard" for the owner-only routes):

| Route | Does |
|---|---|
| `GET /v1/tubs`, `GET /v1/tubs/:name` | list, with each service's state |
| `PUT /v1/tubs/:name` (zip body, `x-tub-passphrase` if encrypted) | **deploy**: a new name imports the zip, data and all; an existing name replaces code and images but keeps `data/`, `restore/` and `.env` (new `.env` keys are added) |
| `POST /v1/tubs/:name/export` (`{offline?, passphrase?, download?}`) | the tub zip; with `download`, a one-time link (`GET /v1/downloads/:token`, 15 minutes) so a browser saves it without holding it in memory |
| `POST /v1/tubs/:name/start`, `/stop` | |
| `GET /v1/tubs/:name/logs?service=&tail=` | |
| `DELETE /v1/tubs/:name?confirm=:name` | stops it and deletes its folder, data and images |
| `PUT /v1/tubs/:name/domain` (`{label?}`), `DELETE` | give the tub a public address `https://<label>.<domain>`, or take it down (see "Domains and routing") |
| `GET /v1/tunnel` | whether public addresses are on, the domain, and the tunnel's health |
| `GET /v1/auth-providers` | sign-in providers on this instance, the default, `.env` keys and wiring notes (see "Sign-in providers") |

How deploy works: unzip to staging, load `images/*.tar`, run `tub.yaml`
`init` if the tub has no `.env` (the notes example creates its secrets this
way), give it a host port, check it, then move it into place and start it.
The check refuses named volumes, bind mounts outside the tub, and host ports
another tub holds; privileged services and host networking are warnings.
Nothing is registered or changed when the check fails.

**Image names.** Every image a tub builds is renamed `tub-<name>-<service>`
in tubd's override, so two copies of one tub never share an image (the test
updates one copy and checks the other is unchanged). On export the image is
also tagged with the name the tub's own compose file uses, so
`docker compose up` outside tubd finds it. On deploy, an image that came in
the zip is retagged for the new tub and not rebuilt; a source-only zip is
built.

**The public port.** The override replaces the public service's `ports:`
with `!override` (Compose 2.24.4+) to map tubd's assigned port
(default range 20000-20999). The tub's other host ports (LAN services such as
MQTT) stay as the tub wrote them, and the check keeps them from colliding.

**Data folder ownership.** A tub's `data/` arrives owned by whoever unpacked
it. Services that write there take it over at start: the notes app's
entrypoint `chown`s its folder as root, then drops to the `node` user with
`su-exec`. Templates should say so.

Changes (deploy, export, start, stop, delete, publishing) run one at a time. Reads
(list, get, logs) don't wait for them, and each tub reports what tubd is
doing to it (`activity`: deploying, exporting, ...), so the dashboard stays
live through a long build.

Not built yet: the `tub_*` MCP tools, memory caps, digest pinning of
public images, and nightly export backups.

## Dashboard

Served by tubd on its own port (`/`), from `tubd/web`: plain HTML, CSS and
JavaScript, no build step, typechecked with `tsc -p web`. Shebang brand
(dark ground, Archivo vendored under the OFL so it works offline, sentence
case).

**Overview.** Standard (`#/standard`) shows the Stress-o-meter, one stack of
resource cards, tub shortcuts, activity, service health, web addresses and
mesh. The last three move alongside the deck when it has 1130 px available.
Problems come first, including warnings from hidden and core tubs. The tub
count covers the shortcuts shown. Service health counts individual services
across all tubs.

Advanced (`#/advanced`, also reached by old `#/widgets` bookmarks) uses
`GET /v1/stats` to rank tubs by the expanded card’s resource. The ranking
takes the place of service health. Account allowances appear below the deck.
The browser remembers the mode in `tubd.overview.mode`. Neither mode requests
widgets or layouts.

The meter takes the largest measured ratio of five-minute load to core
count, used memory to total memory and used space to capacity on the tubs
filesystem. Amber starts at 60% and red at 85%. The water stops rising at critical pressure.
The score can exceed 100%. Missing readings are excluded and labelled
unavailable. `GET /v1/stats?machine=1` returns machine readings and the
in-memory history, skipping container statistics and disk walks.

**The layout and the look.** A black frame holds the main icon rail
and the current page. The rail moves to the bottom on phones. A tub's
sections are a row of named tabs. On phones a button opens them as a menu.
Warning dots mark sections that need a look.
Activity opens in a drawer. Leaving a page with unsaved Files or Limits edits
asks first. Deploying under a name already in use says it replaces
that tub's code.

**Settings.** Six pages in a menu on the left: General, Account, Apps,
Network, Agents and Storage. Until 0.67 it was twelve tabs, four of them
under More and nine more sections folded inside others, one showing at a
time; Braven found it fragmented. A page is one scroll with a card
for each section, its rows split by thin lines, and what is used least sits
last. (Plain headings split only by space came first; Braven wanted each part
more separate. The cards alone still read as messy, because every row had the
same weight. So each card now leads with what people come for, `minorRow` makes
the rest smaller, and `moreRows` folds away history, prompts and setup used
once.) On a phone `#/settings` is the menu alone
and each page has a way back. A section keeps its own address
(`#/settings/github`), which opens its page there, and the address follows the
section being used. Only the page showing keeps its sections open, so
nothing else polls. `settingsPages` in `web/app.js` holds this.
Show the current connection, capacity or schedule first.

**Fleet** (`#/fleet`) is what connects this instance to other machines and
people, taken out of Settings and Network center so it is in one place. It has
four tabs. Overview draws how the devices connect and changes nothing: friends,
the owner's devices, then external services. It first went down to tubs, sites
and agents, which Braven found too messy. `fleetGraph` in `web/fleet-map.js`
works it out from what the other pages already read (agents' SSH, the fleet and
its leader, relay shares, the network's map, the ways out that tubs use), so it
needs no API of its own; what asks other machines is read every 30 seconds, the
rest every 6. Machines holds the list of machines and their agents, Connect,
House rules and the API key. The list replaced a map with one agent picked at a
time, which was hard to follow; an agent's switches are now in its popup. It
joins what several lists know of a machine into one row
(`oneEach` in `web/machines.js`): the machines agents run on, this instance,
its workers, the members of its direct fleet and the account's instances. Network holds the mesh and its map. Sharing holds what friends use; it is a feature that can be turned off (`src/modules/sharing/`), which shuts friends out and keeps every share. It is
built from the same sections as Settings (`settingsSections` with `fleet`),
with tabs in place of the menu (`tabs` in `settingsPages`). The old addresses
of its sections forward there (`FLEET_NAMES` in `route`). Desktop answers
Connect's buttons only at `#/fleet/connect`. Web addresses and app services set
up this instance alone, so they stay in Settings.

With more than one machine known, the page gets the bar that Tubs Desktop and
dash.tubs.dev have: the machine's name, a menu to the others, search and the
account (`web/nearby.js`, drawn by `web/fleet/bar.js`). It uses the lists that
Fleet reads, every two minutes, and knows names, pictures and where each one's
dashboard is. A worker opens at its own address, a member of the direct fleet at
the address its leader was given, and an instance of the account at
dash.tubs.dev. That is also where one with a private address opens when this
page isn't on that network. What can't be opened leads to Fleet's Machines. Each
address is a site of its own with its own sign-in, so a page can't act on
another machine. The browser keeps only that there were several, for a month, so
that the bar is there from the first moment and nothing moves.

The owner changes Connect and the fleet from any address the dashboard is
served at. Until 0.67 only localhost and the tailnet address could. That rule
checked where a request came from, never who sent it, and an owner signed in at
the public address could already open terminals. What still guards it: the
owner's own session (never an agent's key), the CSRF header and, to turn
Connect on, the Shebang account's approval, which returns to the same address
and the same session.

Connect has one switch, "Allow remote control". It was
two, visible in Fleet and remote control, which Braven saw as the same thing.
On asks for the `manage` scope and off sends `hide`. The server and Tubs
Desktop still know `show` and `revoke`, so a machine linked with visibility
only stays that way, shown as off, until someone turns the switch on.

**Remote control in a new setup.** The switch starts on in the wizard's first
step. It cannot be on without an approval from the owner's Shebang account and
the services terms, so leaving the step goes to Shebang once
(`POST /v1/connect/sign-in` with `back`, either `#/` or `#/welcome/2`).
Finishing setup is saved first. A declined or failed approval lands on the same
page with a note that remote control is off. Plain HTTP addresses cannot finish
a Shebang sign-in, so the step points to Connect there. `onboarded` decides
what is new: an existing machine is never offered the switch already on.
Run `node test/ui/remote-setup.ts` from `tubd/`.
Open setup forms in dialogs and fetch the agent code only when setup opens.
Keep the dashboard login and the services connection separate. Alerts had a
section here until Braven took it out; `GET` and `PUT /v1/alerts`,
`/v1/alerts/channels` and `tubs channel` still set them. General's calendar
counts changes by day from the whole of `activity.jsonl`
(`GET /v1/activity/days`), without scheduled snapshots or failures.
Run `node test/ui/settings.ts` from `tubd/` to exercise these flows.

**Inside a tub.** The header stacks service failures and out-of-memory events
above startup and throttling warnings, regardless of which reading arrives
first. Overview leads with the address to open, then what the tub is using,
each against its own limit, or as a quantity when it has none. Services and
recent changes follow. A tub can still provide its own widgets below. Usage
plots visitors and pageviews on the same scale. Focus a point and use the
arrow keys to compare dates.

**Adjusting limits.** Use a slider for resource caps, sparse disk growth
and snapshot settings. Each slider has a field for exact values. Steps are
finer at the low end so common sizes are easy to pick. Clear a cap or drag
to the left edge to remove it. The memory ceiling sets the range for soft
and reserved memory. Changing it keeps both values until the owner edits
them. Only Save or Raise sends the changes. Run `node test/ui/sliders.ts`
from `tubd/` to check these interactions against the mock.

Pages cross-fade with view transitions. A redraw never
flashes: content fades in once, the first time it arrives; after that only
words that changed move, rolling in place (the old up and out, the new in
from below, the other way when a number falls; `swap`, `renew` and
`setText` in `web/app.js`), and a part that is new rises in. Reduced motion
turns animation off. 0.30.1 came from an independent reviewer clicking through
every flow at desktop and phone sizes; `npm run shots` keeps each screen
and state it found in `test/ui/shots.ts`.

**Dashboards tubs make.** A tub can offer widgets for its own Overview
and declare additional pages. The fixed Overview supersedes the original
customizable grid on the home page.

- *Declared, drawn by the dashboard (Braven's choice over frames).* A tub
  lists widgets in tub.yaml (`widgets`, `pages`; `src/meta.ts`) and serves
  their data as JSON. Seven kinds: number, meter, list, chart, status, text,
  links. tubd shapes each answer into exactly what its kind draws
  (`shape()` in `src/widgets.ts`): text cut short, numbers checked, links
  http(s) only, the rest dropped. No tub code or markup reaches the
  dashboard, so its CSP stays as it is, every widget looks like the
  dashboard, and the iOS app can draw the same shapes natively. A tub's own
  page in a frame was the alternative: anything possible, but each tub would
  look different, the browser would need to reach the tub (awkward through
  the relay and on phones), and the phone could not draw it.
- *tubd fetches, not the browser.* `from: <service>[:<port>]/<path>`. tubd
  finds the service's container (compose labels; a service in the mesh
  sidecar's namespace is asked through the sidecar), joins one of the tub's
  own networks when it runs in Docker (`docker network connect`, as it does
  for the edge network), and GETs the path with no redirects, a 4 s limit and
  64 KB at most. Answers are kept for the widget's `every` (5 s or more), so
  several pages asking cost one request. The endpoint needs no sign-in: only
  tubd reaches it. tubd joins at the lowest gateway priority
  (`--gw-priority=-1`, Docker 28; src/docker-net.ts), as every join of
  tubd's or of an owner's proxy does: a container with several networks
  takes its default route from one of them, and a plain join could move
  tubd's onto the tub's network, sending its own traffic out that way and
  resetting the connections it was answering on its published port (seen
  with `browse` in 0.47.0). An older Docker joins as before. Joining a tub's network means that tub's containers can
  reach tubd's port too; they could already through the edge network when
  public, and every route there still needs a session or a key.
- *The owner's grid.* Twelve columns, six on a narrow screen, one on a
  phone; a widget is 1-12 columns by 1-8 rows, and a row is a minimum (taller
  content grows its row, nothing is cut). `arrangeable()` in `web/app.js`
  edits like a phone's home screen since 0.33.0 (Braven found the first version, with a
  grip and buttons on every cell, stiff): a long press or Customize starts
  editing, cells jiggle with their content still showing (bigger cells
  jiggle less), the whole cell is the handle (touch needs a short hold so a
  swipe still scrolls), the curved corner resizes, the minus removes, and
  arrow keys move the focused cell (Shift resizes). Add widget is a sheet:
  live previews of what is not there (the real widget drawn at real size
  and scaled), search, a list by source, and a page per widget whose pager
  shows each size it comes in (`sizes` on built-ins, `KIND_SIZES` for tub
  kinds). Done saves `PUT /v1/layouts/<scope>` (`.tubd/layouts.json`), and a grid put back
  to its default saves nothing (`DELETE`), so it keeps following the default.
  The dashboard uses `tub/<name>/glance` and `tub/<name>/x-<page>`. The
  old `overview` scope stays in storage for compatibility.
- *Where things start.* A widget with `show: [glance]` appears once. The
  layout’s `seen` list remembers it so removing it sticks.
- *Polled where seen.* A widget asks again at its own pace only while its
  section is open, the tab visible and no dialog up; changed values roll in
  place like every other redraw.

**History.** The history button opens two hours of CPU and memory plots.
`MachineSampler` samples /proc every 30 seconds and keeps data in memory
until restart. Gaps over 90 seconds break the line. The history dialog
keeps the interactive plots separate from the current readings. Disk usage
includes stopped tubs in the Advanced ranking.

**The shebang account, and the guide in files (0.32.0).** Braven, through
the shebang-services brief of 2026-12-02 (`platform/.plan/briefs/2026-12-02-tubs-shebang-account.md`
there): sherlock is now called the shebang account, it lives at
auth.shebang.pro, and a tub that signs people in with it must let them
manage the account from inside the app, at least signing out and deleting
it, the way app stores ask. tub.yaml names that page (`account:
/settings/account`); `auth: shebang` is an alias for `sherlock`, whose id
stays. The rule is checked on deploy, not when tub.yaml is read: a tub
already running keeps running, and the next deploy says what to add. With
`auth: default` the instance's default decides. The CLI reads tub.yaml line by
line and warns before uploading, but tubd's refusal is the one that counts.
deployment.yaml carries the page's full address as `auth.account` once
the tub has a public one, for the dashboard to link to. tubd's own frame
moved to auth.shebang.pro; `frame-src` keeps dash.shebang.pro until
shebang's phase 2 retires it, so an older frame still loads meanwhile.

The agent guide, 200 lines in a TypeScript string, became Markdown in
`guide/`: a checklist every agent reads first (`README.md`, under 60
lines), and topics read only before working on that area (accounts,
services, data, ui, commands, format). One copy serves three readers:
GitHub, tubd (`GET /v1/guide[/<topic>]`, with the instance's address and
version filled in; the image gets the folder through a compose
`additional_contexts`, since its build context is `tubd/`), and the npm
package (copied in on `prepack`), so `shebang-tubs guide` prints the
instance's copy when it can and the bundled one when it can't.
`docs/building-ui.md` became `guide/ui.md`.

**Disks (0.29.0, build order 9.2).** A new tub's data/ is a disk of its
own when the machine can give one (`src/disks.ts`): a **btrfs subvolume**
where the tubs folder is on btrfs (and tubd's state folder on the same
filesystem), with no size of its own and instant snapshots; otherwise a
**sparse ext4 file**, `.tubd/disks/<tub>.ext4`, as large as the filesystem
that holds it but taking only what is written (`discard` gives deleted
space back), whose maximum goes up while the tub runs (`truncate`, `losetup
-c`, online `resize2fs`); or a **plain folder** when the owner switches
disks off (Settings › Disks) or the machine can't. ZFS datasets are not
built: no ZFS host to test on; a ZFS host gets sparse files.
- *Where it is mounted.* Docker resolves a tub's bind mounts on the host,
  so the sparse disk is mounted on the host, at data/, by a systemd mount
  unit (`/etc/systemd/system/<escaped path>.mount`, `Options=loop,discard`,
  `Before=docker.service`), so after a reboot it is back before any
  container starts. The empty data/ under it is `chattr +i`: if a disk ever
  fails to mount, the tub's writes fail rather than start over on an empty
  folder (a database that silently re-initialises was the failure to avoid).
- *How tubd reaches the host.* Through short-lived helper containers, as for
  limits: `nsenter` into PID 1's mount namespace to run the host's own
  mkfs.ext4, mount, resize2fs, chattr and systemctl; and, for btrfs, an
  image tubd builds once (`tubd-btrfs-helper:1`, alpine with btrfs-progs and
  coreutils, since hosts often lack btrfs-progs) with the tubs and state
  folders bind-mounted.
- *The new privilege.* tubd's own bind mount of its folder in compose.yaml
  now has `propagation: rslave`, so mounts the host makes under it reach
  tubd's container; without it tubd would see an empty data/ under every
  disk (exports, snapshots, the Files panel). tubd checks for it
  (`/proc/self/mountinfo`) and keeps plain folders when it is missing. The
  helper containers themselves use nothing tubd's Docker socket did not
  already allow.
- *Which tubs.* New tubs, and an existing tub when the owner gives it one on
  its page (Disk) or an agent does (`PUT /v1/tubs/<name>/disk`, CLI `disk`):
  the tub stops, its data is copied with owners and modes kept (`cp -a` on
  the host; reflinks on btrfs), and it starts again. Back to a plain folder
  the same way. Deleting a tub removes its unit and its file or subvolume.
- *Snapshots, exports, moves.* data/ looks the same either way, so exports,
  imports and moves are unchanged (`data/lost+found`, ext4's own folder, is
  left out). Snapshot restores no longer remove data/ (it may be a mount
  point or a subvolume): they replace what it holds. On btrfs a snapshot
  keeps data/ as a read-only subvolume snapshot beside a small zip of
  restore/ and .env, taken at once while the tub runs (after the usual
  quiesce and export hook); restoring swaps a writable snapshot of it in,
  and downloading one builds the full zip then. Prune and delete remove the
  subvolumes.

**Limits (0.28.0, build order 9.3).** Each tub can be Off (the default:
no slice, Docker's defaults), Fair (`cpu.weight` and `io.weight` of its
slice: low 50, normal 100, high 200; nothing capped) or Capped (`cpu.max`
from cores, `memory.max`, `memory.high` as the soft ceiling, `memory.low` as
the reservation, `pids.max`; any left empty is uncapped). Every service of
the tub, its mesh sidecar too, gets `cgroup_parent:
tubs-<instance>-<tub>.slice` in tubd's override (`src/limits.ts`;
`-` inside names is escaped as `\x2d`, since systemd reads a dash as a
level: tubs.slice / tubs-<instance>.slice / the tub's), so one limit covers
the whole tub. Docker's systemd cgroup driver makes the slice; the limits
are systemd properties on it, set with `systemctl set-property --runtime`
on the host through a short-lived privileged helper container (`nsenter`
into PID 1's mount namespace). tubd's Docker socket already gives it this
much; nothing new is mounted. Writing the cgroup files directly was
rejected: systemd writes its own values back whenever it realises the slice.
Every property is set on every change, so switching modes leaves no old cap
behind, and all of it applies while the tub runs; only the first move into
the slice restarts the containers once. Off resets the properties at once
and leaves the slice at the next restart. Runtime properties end with a
reboot, so tubd sets them again on each start, deploy and its own start, and
deleting a tub reverts its slice. Usage on the tub's page comes from the
slice itself (`cpu.stat` sampled over half a second, `memory.current`,
`pids.current`, and from `memory.events` and `cpu.stat` how often the soft
ceiling slowed it, the kernel killed for memory, or the CPU cap held it
back), read through a read-only helper; the tubs page shows each limited
tub's mode and usage from `/v1/stats`. Only the systemd driver on cgroup v2
is supported; Docker's cgroupfs driver (Docker Desktop among others) says so
and keeps Off, until it can be tested. API `GET|PUT /v1/tubs/<name>/limits`,
CLI `limits`, both open to agents with a receipt.

**Console (0.26.0, build order 9.1).** Each service row has a terminal
button, and Logs on a tub's page shows the boot log under Since start. The terminal is xterm.js 6 (`web/vendor/xterm`, loaded only when one
opens) on a WebSocket to `GET /v1/tubs/<name>/terminal` (`src/terminal.ts`:
the server half of RFC 6455 the console needs, no dependency). tubd runs the
shell through the Docker Engine API on its socket, `POST
/containers/<id>/exec` with a TTY and then `/exec/<id>/start` upgraded to a
raw stream, so there is a real terminal (vim, top, colours, resizing through
`/exec/<id>/resize`) without native modules or `docker exec -it`. The shell
is bash if the image has it, else sh. Owner only: the upgrade takes the
session cookie and no key, must come from the dashboard's own origin (a
WebSocket carries cookies from any page and can't carry the CSRF header),
and is refused through a private dashboard's public address. Before the
socket the page asks `GET /v1/tubs/<name>/terminal?service=` over plain
HTTP whether one can open ({ok, reason}: the service runs, its image has
`/bin/sh`), because a refused WebSocket tells the page nothing. Each
terminal opened (or refused) is a receipt in Activity. Closing the dialog
sends end-of-input, as closing a terminal would; a program that ignores it
keeps running in the container until the container is recreated. xterm.js
makes inline `<style>` elements and style attributes, which tubd's CSP
refuses; `web/xterm-csp.js` sends the first into constructed stylesheets
(`adoptedStyleSheets`) and the second through `element.style`, so the policy
stays as strict as it was. The boot log (`GET /v1/tubs/<name>/boot`, agents
may read it) is every service's lines since the tub last started (the
earliest start among its containers), merged in time order from `docker
compose logs --timestamps`, with each service's start time and restart
count; the fold follows it every 3 seconds while open. Agents get no
terminal (see "The console and agents").

**Loading and settling (0.25.0, Braven: "if i click something and it
immediately says offline it looks like it failed, let it load first then say
the state").** Pages draw placeholders the shape of what is coming (tile and
line skeletons, the header's outline). After an action the page says what is
under way until tubd reports the new state: start and stop show
"Starting…"/"Stopping…" and keep the tile in place until the services agree
(`startStop`, at most 90 s); the mesh says "Joining…", then "Connecting…" until
the machine is seen online (90 s), never "Offline" first. Busy buttons spin,
busy switches turn their thumb into a spinner. Motion comes from motion.dev's
WAAPI build, bundled as `web/vendor/motion.js` (14 KB, loaded in the
background; until it has, things simply appear). The pitfalls behind these
rules are written up for tub builders in `guide/ui.md` and the agent
guide.

**Groups and tubs core (0.25.0).** Tags and groups live in
`.tubd/organize.json`, apart from state.json, so arranging never waits for a
deploy and a deploy never undoes it. Tag `core` files a tub in the "tubs core"
group with tubd's own containers (`GET /v1/core`: tubd and the tunnel
connectors, found by the `tubd.instance` label; logs and restart, not of tubd
itself); `hidden` files it under Hidden.

**Folders.** A group is shown as a folder, drawn like the CDN's, above the
tubs. `organize.json` also holds the order of the tiles (`main`, `hidden`,
`core`, `folder:<name>`), the folders kept open as sections and the folders'
colors, so every browser shows the same page. `main` lists folders and tubs
together; the page draws its folders first. An order saved in a browser by an earlier version
is handed over by the first browser to open the page. A folder exists while it
has tubs.

**Plain compose (0.25.0, Braven: "docker compose composes can be uploaded here
and run").** A folder without tub.yaml, or one compose file as the upload
body, gets a tub.yaml written by `src/compose-import.ts`: the compose file is
renamed compose.yaml, and services publishing a TCP port that is not a
database, broker, mail or TURN port become public. Plain named volumes are
bound by tubd's override to `data/volumes/<name>` (a local volume with
`type: none, o: bind`), so a project's data travels like a tub's; volumes
with a driver or `external` are still refused, as are the Docker socket and
host paths outside the folder; anonymous volumes and fixed `container_name`
are warnings; `/etc/localtime` binds pass.

**Marks (2026-11-26).** Tubbie, the mascot, wears a sailor's cap and, since
2026-11-27, a sailor's top: a white front, a navy collar with white stripes,
a sleeve down to a navy cuff that his flipper comes out of, and a neckerchief
knotted under the collar's point in his ribbons' colour. Releases are red
Tubbie (blue ribbons and neckerchief); betas are blue Tubbie (red) with a
Beta badge. The wordmark is text only, "shebang! tubs" with the "!" in
#EC3013 and the cap on the last "s" (red ribbons, blue on betas, plus a Beta
tag). A prerelease version (`0.25.0-beta.1`) makes tubd serve the beta marks
under the usual names (`/favicon.svg`, `/app-icon.png`,
`/brands/sailor-hat.svg`) and tag the page `data-channel="beta"`
(`src/web.ts`). Tubbie is the default picture on the sign-in page. The
sign-in background is a dot-matrix aquarium (`web/aquarium.js`: the scene
drawn one pixel per dot, each dot sized by its brightness; phones get finer
dots for the same scene; behind the dashboard it is off until someone turns it
on in Settings › General, for that browser only, kept in `tubs.aquarium`), with Tubbie
leaning back in the tub, cap on, collar and knot just above the water, eyes
shut. Small panes that can sit straight
on it are frosted, so fish never muddy their text. The full set, SVG and
PNG, is in `brand/`.

**Onboarding.** After the owner account is created, the dashboard walks the
owner through three steps, each skippable and each also in Settings:
public addresses (Connect Cloudflare; or a token), sign-in
for apps (which providers, the default), and connecting agents (instructions to
paste into an agent, copied with the API key filled in). Moving on with an
unsaved form is refused. Finishing or skipping writes `.tubd/onboarded`.

**Owner account (Q19, revised 2026-11-16 for 0.7.0).** One owner per
instance, who signs in with a password, a shebang account, or either.
Setup offers both: "Sign in with shebang" (OpenID Connect against sherlock,
authorization code with PKCE as a public client that tubd registers itself,
see `src/owner-shebang.ts`), or a user name and password. Since 0.30.0 the
shebang button is sherlock's own sign-in embedded in an iframe
(`<sherlock origin>/embed/signin`, `TUBD_SHERLOCK_EMBED`, default
https://dash.shebang.pro) with the same PKCE flow: tubd's
`/v1/owner/shebang/embed` builds the URL (its own parameter is `purpose`,
because the embed's theme takes `mode`), the frame says ready, its height
and where to go by postMessage, and the dashboard's CSP allows that one
origin in `frame-src`. Google, GitHub and Apple in the frame open a
popup on sherlock's own site and the frame collects the result itself, so the
dashboard needs nothing more for them (no popup messages, no extra CSP, and
any future `sandbox` would need `allow-popups`). The owner is matched on
sherlock's `sub`, never the email. Apple with Hide My Email makes a new
sherlock account (a `privaterelay.appleid.com` address) that matches nobody,
so that refusal says to connect Apple to the real account on sherlock. When the embed can't load, the plain button returns; Settings adds the
other later. Unlinking requires a local password. A Shebang-only owner
can choose a username and password together in Settings. The signed-in
owner sends `localUsername` with the new password to `/v1/owner/password`.
One write replaces the Shebang login, preserving the current session and
signing out the others. The services connection stays intact. There
is no setup code any more (Braven's call): whoever reaches an unclaimed
dashboard first claims it. That is safe because the dashboard binds
`127.0.0.1` unless told otherwise, setup is refused through the tunnel, and
the tunnel needs an owner to exist. Sign in with shebang only works where
sherlock will send people back: https (the Tailscale address, the public
address) or localhost. The flow's state is held in tubd for 10 minutes and
tied to the browser that started it by a `SameSite=Lax` cookie. Passwords: at least 10
characters, scrypt (N=2^15). Sessions: random 32-byte token in an
`HttpOnly; SameSite=Strict` cookie (`Secure` behind HTTPS), 30 days, stored
hashed, survive restarts; changing the password signs out every other
session. Ten failed sign-ins (password or shebang) from one address in 15
minutes lock that address out for the rest of the window.

**Tubs Desktop sessions.** Each direct dashboard uses a separate
persistent cookie store. With the dashboard in front and recent user
activity, Desktop can send `POST /v1/session/renew` with the current
owner cookie and `x-tubd-csrf: 1`. The route rejects requests carrying
an Origin header and rejects agent keys. It returns only the remaining
lifetime in seconds. After at least a day, tubd can extend the session to
30 days from now, capped at 90 days from the original sign-in. The cap
and sign-in method survive a restart. Neither a revoked cookie nor an
expired one can renew. Background Fleet checks do not renew sessions.

The Desktop account used to find machines has a separate lifetime.
Desktop uses Shebang's refresh token and the system keychain to keep
that account available across restarts. Hiding connected machines
pauses discovery while keeping the account signed in.

**Forgot password (2026-11-26).** The sign-in page offers "Forgot
password?" ("Forgot password, or shebang is down?" when a shebang account
is linked). It asks tubd to print a one-time code to its console (`docker
compose logs tubd`), never to the browser, so only someone who can read the
machine's logs can use it: the same trust as the host itself. The code is 8
characters, lasts 15 minutes, dies after five wrong tries (wrong tries also
count toward the sign-in lockout), and a new one can be asked for at most
every 30 seconds; asking again voids the last. Using it turns the owner
into a local account with the user name and password given, unlinks the
shebang account from signing in (it can be linked again in Settings), and
signs out every session. Shebang services are bound separately (the
services account and consent) and are left as they are. Both the request
and the recovery leave receipts.

Since 2026-12-04 the page leads with a command instead of the logs:
`docker compose exec tubd recover` (`src/recover.ts`) makes a code and
prints it in the terminal it was run from. It needs a shell on the machine,
the same trust again. The command leaves only the code's hash in
`.tubd/recovery.json`; tubd picks it up when a code is entered, and the
newest code wins, whichever way it was made. Printing to the logs stays as
a fallback for hosts where only the logs can be read.

**Receipts.** Every change anyone makes, the owner in the dashboard or an
agent with the API key, leaves a receipt in `.tubd/activity.jsonl`: who,
what in words ("Deployed notes"), whether it worked and why not, and how
long it took (`GET /v1/activity`). The dashboard prints a slip for each of
your own actions as it happens (working, then done or failed with the
time), prints agents' receipts as they arrive, and lists them all in the
Receipts drawer.

**CSRF.** Every request that changes something and isn't bearer-authenticated
must carry `x-tubd-csrf: 1`. A page on another origin can't add that header
without a CORS preflight, which tubd never grants. SameSite alone is not
enough: a tub on a sibling subdomain (`notes.shebang.pro` beside the
dashboard) counts as same-site.

| Route | Who | Does |
|---|---|---|
| `GET /v1/setup`, `POST /v1/setup` (`{code, username, password}`) | anyone | whether setup is needed; create the owner and sign in |
| `POST /v1/session` (`{username, password}`) | anyone | sign in |
| `GET /v1/session`, `GET /v1/instance` | key or owner | who is calling; version, tub address, port range |
| `DELETE /v1/session` | owner | sign out |
| `POST /v1/owner/password` (`{current, next}`) | owner | change password |
| `GET /v1/api-key`, `POST /v1/api-key/rotate` | owner | show or replace the API key; agents can't lock the owner out |
| `POST /v1/tunnel/login` | owner | Connect Cloudflare: the link to open (in `login.url`); public addresses turn on by themselves once the owner authorizes, and `GET /v1/tunnel` shows `login.state` (`waiting`, `setting-up`, `failed`) until then |
| `POST /v1/tunnel/connect` (`{returnTo}`), `POST /v1/tunnel/connect/finish` (`{code, state}`) | owner | the dormant OAuth sign-in: the consent URL; then the code from the relay page, answered with the domains to pick from |
| `PUT /v1/tunnel` (`{domain, token?}`), `DELETE /v1/tunnel` | owner | turn public addresses on (with a token, or the Cloudflare sign-in) or off; agents can publish tubs but not change the tunnel or its credential |
| `POST /v1/tubs/:name/clerk-claim` | owner | the tub's Clerk claim link, or `{claimed: true}` once used |
| `PUT /v1/auth-providers` (`{enabled, default, clerk?}`) | owner | connect sign-in providers; blank secrets keep the stored ones; `clerk.shared` picks an app per tub (false) or the owner's keys (true) |
| `POST /v1/onboarding` | owner | mark the first-run steps done (`GET /v1/instance` says `onboarded`) |

Reaching it from other machines: the install binds `127.0.0.1` by default;
set `TUBD_BIND=0.0.0.0` (and `TUBD_HOST_ADDRESS` to the LAN address) for
LAN access. Over plain HTTP on a LAN the cookie is not `Secure`; put the
dashboard behind HTTPS before exposing it beyond the LAN. "Sign in with
shebang" for the owner is built (0.7.0; see "Owner account").

### The monitoring front, Advanced behind it (0.49)

Phase D of the agent-companion direction (.plan/Plan.md): the dashboard is
mostly opened to watch, so its menus keep to that by default. The sidebar
lists Dashboard, Tubs and Alerts, then "Only you can do": Connect an agent,
Web addresses and Sign-in for your apps, the steps an agent cannot take for
the owner. (A tub's page has since dropped the switch: see "A tub's
sections".) A tub's menu listed At a glance, Services, Logs, Deploys and any pages the
tub made. (Settings had the switch too, until its six pages made room for
everything.)
An Advanced switch at the foot of each menu shows every screen again, as
before; it is a view on that browser (`localStorage` `tubs.advanced`), not
an instance setting, so it never takes anything away from an agent or
another browser. Nothing is removed: search (Ctrl K) still reaches every
screen, links into a hidden section (At a glance's Resources, a search
result) open it, and the section showing is always listed. Rejected: an
instance-wide mode in Settings (one person's preference would hide screens
from everyone), and a separate simple app (two dashboards to keep in step).

## tubs.dev, the web step and instance names (0.24.0)

Decided by Braven in chat on 2026-11-25.

- **tubs.dev for owners without a domain.** A Shebang service on Braven's
  domain. shebang services (`~/shebang-services`, `/v1/relay/...`) owns
  the names. Since shebang services 0.2.0 (2026-11-27) the relay runs on
  frp instead of one Cloudflare tunnel per instance: tubd runs frpc
  (`fatedier/frpc:v0.72.0`, container `tubd-<id>-tunnel-tubsdev` on the edge
  network, `TunnelConfig.relay`) with the configuration services hands out
  (`GET /v1/relay/<name>/frpc.toml`, written to `.tubd/frpc/frpc.toml`,
  owner-only; the folder is mounted so a rewritten file shows). After every
  route change (`PUT /v1/relay/<name>/routes`) tubd fetches it again and
  restarts frpc if it changed; tubd never builds the configuration or holds
  a Cloudflare credential for tubs.dev. Traffic goes visitor → Cloudflare →
  caddy and frps on shebang-sg1 → frpc → the tub, so it passes through
  Shebang's server (not stored); free proxies are capped at 10 Mbit/s.
  Visitors' addresses still arrive in CF-Connecting-IP (Cloudflare sets it;
  caddy takes Cloudflare's addresses only), so per-visitor sign-in lockouts
  work as before. Status comes from frps: healthy, inactive, or unknown;
  tubd shows frpc running with no addresses yet as idle ("Ready"). TCP/UDP
  ports on edge.tubs.dev (`PUT /v1/relay/<name>/ports`) are not used yet.
- **One level of names.** Dashboard `<name>.tubs.dev`, tubs
  `<label>-<name>.tubs.dev`: Universal SSL covers one wildcard level only.
  shebang services keeps a global hostname registry (first come first
  served), the reserved words (report, abuse, login, tubs, tub, auth,
  service, docs, api, www, shebang, chiambucket, braven, bravenchiam and
  more) and an offensive-word filter. tubd does not copy those lists; it
  asks (`GET /v1/relay/names/<name>`).
- **Order and roles.** A domain of the owner's own always sorts before
  tubs.dev, so it is the main domain whenever there is one; tubs.dev is
  then an extra. Without Shebang services there is no tubs.dev: LAN only.
- **Renaming while tubs.dev is connected is refused.** Every tubs.dev
  address carries the name; moving them all is not worth it yet.
- **Onboarding order:** Name, Services, Web addresses, Sign-in, GitHub,
  Agents. The web step asks "I have a domain name" or "I do NOT have a
  domain name". Without one: Shebang services off means LAN only; on but no
  account connected offers the connect; otherwise tubd checks the name and
  connects tubs.dev at once, or sends the owner back to the name step with
  shebang services' reason. With one (the step starts there): the
  Cloudflare setup, and a "Use tubs.dev too" switch when Shebang services
  are on and the account connected, which adds or removes tubs.dev at once
  for tubs' addresses. Choosing a domain after tubs.dev was connected
  disconnects tubs.dev, so the switch starts off.
- **Mobile connect replaced the second dashboard address** (2026-11-27,
  0.30.0). Each instance has a permanent UUID (`instance.json`, made once).
  Switching Mobile connect on (Settings › Web addresses, owner only,
  `PUT /v1/instance {mobileConnect}`, state at `GET /v1/mobile`) quietly
  creates a relay on the owner's shebang account named `m-<uuid without
  dashes>`, routes `m-<uuid>.tubs.dev` to the dashboard, and runs its own
  frpc connector (`tubd-<instance>-mobile`, `src/mobile.ts`) that carries
  only the dashboard. No name to choose, and renaming the instance doesn't
  move it. It is the phone app's way to each instance, and a way in when the
  owner's own address is down or blocked. Same sign-in and the same public
  or private setting as the main address; lockouts still count each visitor
  (the connector is a trusted proxy). It survives restarts; disconnecting
  Shebang services is refused while it is on. An instance that had the old
  `relayDashboard` switch on starts with Mobile connect on.
- **Each step's Next reads a grey Skip until the step is done** (services
  agreed and the account connected; a domain, or tubs.dev without one; a
  sign-in provider on; GitHub connected). Name is always done.
- **Shebang services consent is a switch, then the terms.** Turning it on
  opens the Shebang services terms; I agree saves the agreement, Cancel
  puts the switch back. The terms cover: tubs works without Shebang;
  acceptable use (no harming people, military use, social unrest,
  terrorism, pornography, abuse or anything illegal); owners are
  responsible for data in tubs they host, and Shebang is not; Sherlock only
  provides identity; analytics can be turned off per tub or entirely; and
  Shebang may ban or suspend an account's services on a suspected breach.
  While the switch is off the services are greyed out; turning it off after
  agreeing withdraws at once (refused while in use). In onboarding the
  account can be connected, and disconnected, right there.
- **Default name:** `<adjective>-tubs`, chosen once and kept in
  `instance.json` (`suggested`) until the owner names the instance;
  `TUBD_DASHBOARD_LABEL` still overrides it. Typed names are normalised:
  lowercase, spaces and underscores to dashes.

## Measured context (2026-11-13)

- v1's self-hosted Supabase stack (11 containers) idles at ~630 MB; the
  per-tub core (Postgres, PostgREST, GoTrue, Storage, Realtime) ~320 MB;
  Postgres alone ~67 MB. `docker stats`, idle.
- Image sizes: `supabase/postgres` 1.24 GB, `storage-api` 862 MB, the dash
  image 214 MB. Hence the default of bundling only a tub's own images.

## Spike results (2026-11-13)

Built `tubs/examples/notes` (standard shape: Node gateway + `supabase/postgres`
17.6.1.136 + GoTrue v2.197.0 + PostgREST v14.12) and `tools/tub.py`
(`export [--offline] [--encrypt]`, `import`). `tubs/examples/notes/test/roundtrip.sh`
starts a fresh tub, adds a user, a note (RLS-owned) and a file, exports plain
and encrypted, imports both as separate projects, and checks sign-in with the
original password, the same user id, the note, the file, anon denied, a wrong
password rejected, and a restart that keeps the data without re-restoring.
**PASS**, 2 m 50 s. Also checked by hand: the README's three commands alone
(no `tub.py`) bring the tub up with its data.

What it found:

- **Bind mounts hide image content.** A named volume is seeded from the
  image on first use; a bind-mounted folder is not. Mounting `./data/...`
  over `/etc/postgresql-custom` hid the image's config includes and Postgres
  refused to start. Mount only the file that must persist
  (`pgsodium_root.key`, generated by the tub's `init.mjs`). The compose lint
  should warn when a bind mount covers a non-empty image path.
- **The vault/pgsodium root key is state.** It must travel with the data or
  vault secrets become unreadable; it lives in `data/` and goes in the zip.
- **Copying v1's init SQL is not safe.** v1's `roles.sql` sets a password for
  `supabase_functions_admin`, which only exists with v1's edge-functions
  script; first-start setup failed halfway. Templates must list each init
  file a component needs.
- **Restore order for Supabase:** structure of app schemas (skipping the
  `public` schema entry the fresh database already has), then `auth` rows,
  then app rows, as the `supabase_admin` superuser with triggers paused,
  `--exit-on-error` on every step. Identity sequences carry over (the next
  note after import got id 2).
- **Sizes:** default zip 56 MB (the 167 MB app image compresses); encrypted
  54 MB; `--offline` 452 MB (adds `supabase/postgres` at 1.27 GB unpacked).
- **Encryption:** 7-Zip AES-256 with the README stored plain; 15 of 16
  entries encrypted; a wrong passphrase is refused; `.env` keeps mode 600.
  The passphrase goes to 7z on stdin, never argv. 7-Zip 24.09 was installed
  on the dev VM for this (`apt install 7zip`).
- **`COMPOSE_PROJECT_NAME`** overrides the file's `name:`, which is how two
  copies of one tub run side by side on one host.

Known gaps, for tubd: public images are pinned by tag, not yet by digest;
`data/files` must be writable by the container's user (uid 1000 here), which
can differ on another host; tubd's override needs Compose `!reset` to drop
the base file's `ports:`; `tub.py` errors are raw tracebacks.

## Agents control the host without the dashboard

**Decided by Braven, 2026-11-27. Not built, and later: not this week's
work.** An agent should be able to run the whole instance from the command
line, the owner saying yes or no from their phone, without anyone opening
the dashboard.

- **Requests for the owner.** When an agent needs something only the owner
  may do, it sends a request: what it wants, in tubd's words ("give tubs.dev
  address shop-home.tubs.dev to shop"), and why, in its own. The owner
  approves or denies it in the shebang tubs app (see "The phone app"), and the agent's
  call goes through or fails with the answer. This is agent sign-in's
  approval made general: the same pending list, the same short code, the
  same receipt either way.
- **Permissions granted once.** Per agent, the owner can say yes for good to
  a kind of action: "may manage domains", "may change instance settings",
  "may open a shell in tubs". An agent with the permission acts at once, with
  a receipt; one without it asks. Permissions are listed and taken back on
  the agent's row in Settings.
- **Host tools for agents.** `logs --follow`; `deploy --wait`, which returns
  once the tub is healthy or has failed, with the reason; machine and per-tub
  stats (CPU, memory, disk, network); cleaning up images no tub uses; and a
  shell, which is the console of item 9.1 over the API. **Built in 0.27.0,
  ahead of the rest (Braven moved the easy, useful parts first), all but the
  shell and network figures:** `GET /v1/tubs/<name>/logs?follow=1` streams
  `docker compose logs -f` until the caller hangs up; `GET
  /v1/tubs/<name>/wait` answers healthy (every service running, healthy
  where it has a check, or a one-shot that exited 0, for 5 s), failed (a
  failing health check, a restart during the wait, a non-zero exit; with
  the service's last 30 lines) or timeout, sending a space every 20 s until
  then because Cloudflare gives up on a request with no answer after 100 s;
  `GET /v1/stats` reads the host's /proc and the tubs folder's filesystem
  and sums `docker stats` per compose project, with each tub folder's size
  (`du`) and `docker system df`; `GET /v1/images` and `POST
  /v1/images/prune` only ever remove this instance's old builds (dangling
  images labelled with its compose prefix) and builds for tubs that are gone,
  never a pulled image, one a container uses, or another instance's on the
  same host. All open to agents now, with a receipt for prune; the CLI has
  `logs -f`, `deploy --wait`, `start --wait`, `stats`, `images [prune]`.
- **Still the owner's alone.** Approving agents and requests, keys,
  agreements (Shebang services), and anything that needs the owner's own
  browser sign-in (Cloudflare, GitHub, shebang). An agent can ask the owner
  to do one of these; it can never be granted it.

**The console and agents (0.26.0).** The dashboard's terminal is owner
only. Agents get no exec API: a shell in a tub can read every secret it
holds. If one comes, later, it goes behind the permission system above as
"may open a shell in tubs", off until the owner grants it. Reading is
different: the boot log is open to agents now, like `logs`.

## The phone app

**Decided by Braven, 2026-11-27.** A native iOS app, "shebang tubs", for the
owner: their tubs across every instance at a glance, and the requests waiting
for them, approved or denied with Face ID. Native (SwiftUI), with an Apple
developer account; Android may come later on the same API.

- **Two ways to sign in, neither through the dashboard.** With shebang: the
  app signs in to sherlock and finds the owner's instances through Shebang
  services. With a local account: the owner types the dashboard's address,
  their user name and password. There is no pairing step in the dashboard.
- **Shebang for the view across instances.** Shebang services lists the
  account's instances (`GET /v1/me/instances`, not built yet), and each
  instance is reached at its Mobile connect address, `m-<uuid>.tubs.dev`. The
  mesh plays no part; a phone can't join it without a VPN extension.
- **Its own API, not the dashboard's** (Braven: "mobile connect should have
  its own api not just a mirror of the dashboard"). `/mobile/v1/*`,
  `src/mobile-api.ts`, answered on every dashboard address, a private
  dashboard's too.

**Built in tubd, 2026-11-27** (`src/devices.ts`, `src/mobile-api.ts`,
`test/mobile-api.test.ts`):

- **Keys, not tokens.** The phone makes two P-256 keys in its Secure Enclave:
  *access* signs every call, *approve* signs each answer and only opens with
  Face ID. tubd keeps the public halves in `.tubd/devices.json` (mode 600).
  Nothing the phone sends works on its own, so the relay and Shebang's VPS,
  which see the traffic in the clear, can't act as the owner.
- **A signed call** carries `tubs-device`, `tubs-time` (ms) and
  `tubs-signature`: raw r||s over `tubs-mobile-v1`, the instance's UUID, the
  method, the path with its query, the time and the body's sha256, joined by
  newlines. An answer adds `tubs-approval` over `tubs-approval-v1`, the UUID,
  the request id, the decision and the same time. The time must be within 2
  minutes, and each signed message is accepted once. The once-check is keyed by
  the message, not the signature, because ECDSA signs one message many ways
  (`(r, n-s)` is valid too). The UUID in every message keeps a signature from
  being replayed at another instance.
- **Getting on.** `POST /mobile/v1/devices` with the two keys and a proof:
  the owner's password, or an ID token from sherlock for the app's client
  (`2982bc0b-61ed-4d84-be04-6dbf9cb49b75`, redirect
  `pro.shebang.tubs://oauth/callback`, `TUBD_MOBILE_CLIENT_ID` overrides,
  `off` disables). tubd checks the ES256 signature against sherlock's JWKS
  and checks iss, aud, an iat under 10 minutes old, sub = the owner's linked
  account, and nonce = base64url(sha256(access || approve)). sherlock thus
  vouches for these keys and no others: a stolen token can't put another
  phone on. Failures count towards the same lockout as dashboard sign-in. While the dashboard is
  private, a password is taken only from the owner's own network (like
  `POST /v1/session`); shebang works from anywhere.
- **What a phone can do:** `GET /mobile/v1/hello` (open: the instance and
  how its owner signs in), `GET /mobile/v1/overview` (tubs with a state:
  running, partial, unhealthy, stopped or busy; hidden tubs left out),
  `GET /mobile/v1/requests` and `POST /mobile/v1/requests/:id`, and
  `GET|DELETE /mobile/v1/devices/self`. Requests are agent sign-ins for now
  (`agent.<code>`); the owner's general requests join the same list. Each
  enrolment, answer and sign-out leaves a receipt naming the phone.
- **The owner's side:** `GET /v1/devices` and `DELETE /v1/devices/:id`
  (owner only). Recovering the owner account with a console code signs out
  every phone along with every session. Settings rows for phones aren't
  built yet.

**sherlock for native apps** (the services session, 2026-11-27): any
reverse-DNS scheme with a host is accepted as a redirect, so apps built on
tubs can do the same later. The redirect needs two slashes; GoTrue refuses
RFC 8252's single slash. The ID token comes only from the code exchange,
with the nonce unchanged. Refresh tokens rotate and don't expire. Sign-out
is `POST /auth/v1/logout?scope=local`; GoTrue has no RFC 7009 endpoint.

**App Store rules the app is shaped by:**

- **4.2 minimum functionality:** native screens on the mobile API, never the
  dashboard in a web view.
- **4.8 login services:** shebang and the local account are our own sign-in
  systems, but sherlock's page (dash.shebang.pro/signin, what the app's
  sign-in sheet shows) offers Google and GitHub, so review expects an
  equivalent private login. **Braven chose Sign in with Apple in sherlock
  (2026-11-27; it was planned already)** over hiding Google and GitHub, which
  would have locked out owners whose shebang account uses them. **Live on
  sherlock (2026-12-01):** the web sign-in uses the Services ID
  `pro.shebang.sherlock`, and sherlock also takes native Apple ID tokens for
  `pro.shebang.tubs`, so the app can later offer Apple's own button.
  Deleting a shebang account revokes its Apple tokens, as Apple requires.
  GoTrue's signed client secret renews itself at 170 days (Apple's limit is
  6 months).
- **5.1.1(v) account deletion:** the page has "No account? Create one", so an
  account can be made inside the app. The app's settings therefore link to
  dash.shebang.pro/account, whose "Delete account" deletes the account (a
  direct link to a web deletion flow is accepted). Deleting the account
  leaves an instance whose owner signs in only with shebang without a way
  in, until the console recovery code makes a local owner.
- **2.1 review:** reviewers need a working instance with some tubs, linked to
  a demo shebang account, given in the App Review notes. The services session
  makes that account once Braven agrees. Password sign-in there is behind
  Cloudflare Turnstile.
- **3.1.1 payments:** nothing is sold or upgraded in the app.
- **Privacy:** a privacy policy, the App Privacy answers in App Store
  Connect and a privacy manifest. The crypto is HTTPS and signatures only,
  so the export answer is no non-exempt encryption.
- **Push** carries only the owner's own pending requests, at most time
  sensitive. Critical alerts and background tricks (keeping a connection
  alive, a VPN for the mesh) are not used.

Next: Settings rows for phones; heartbeats from tubd and `GET
/v1/me/instances` on services; then the app (on Braven's Mac, Xcode); then
APNs pushes from services.

## Projects across instances (0.50)

**Built 2026-12-12** (Plan, phase E). One app spread over machines is several
tubs that give the same `project:` in tub.yaml, each still a plain folder,
deployed, exported and backed up on its own. Nothing splits a tub, so an
export runs whole with `docker compose up` anywhere. This takes the place of
Pods' one tub split with `x-place` (below), which stays unbuilt.

- **The mesh head keeps the projects.** Every instance in a project already
  shares the head its tubs joined (shebang's, one instance's own, or another
  head joined with a code), so that is where a machine's project lives:
  `project: {name, part, place}` on the hub's machine record. The machine
  sets it itself, with its own token: `PUT /hub/v1/node/project` (`{name:
  null}` leaves), and `GET /hub/v1/node/project` lists the project's parts
  on the account, with each one's place, machine, address and whether the
  head hears from it. tubd calls both with the token the tub's sidecar keeps
  in `state.json`, so the same call works on every kind of head, with no
  account key for a head joined with a code; this instance's own head
  answers in process.
- **Names.** In its config a machine in a project gets its siblings by part
  name (the tub's name) as well as by machine name: `notes-db` and
  `notes-db-office` both answer, at the bare name and under `mesh.internal`.
  The client needs no change: these are more records of the kind it already
  answers. Docker's resolver goes first, so a service of the tub's own
  compose file with the same name still wins. A part name that two machines
  share, or that is also some machine's name, gets no record: it would
  point at the wrong one. The project lists it under `clashes`, and each
  part stays reachable by its machine name.
- **tubd tells the head**, not the sidecar: after a deploy, after a tub joins
  or leaves the mesh, and at start, again every 15 s for up to 5 minutes
  while a sidecar is still joining. What it told is kept in memory only (a
  hash of token, head and project): a sidecar that joins again with a new
  token is told again, and telling the head what it already knows changes
  nothing. A head from before projects answers 404, and is then left alone
  for an hour; the project shows this instance's parts and says why the rest
  are missing.
- **A part with no web service** (a database) joins the mesh through its
  first service when it is in a project, so it needs no `public:` and gets no
  LAN port.
- **API and tools.** `GET /v1/projects` and `GET /v1/projects/<project>`
  (actions `projects.list`, `project.get`), CLI `projects [project]`, and the
  same as MCP tools. Read-only: a project changes by editing tub.yaml and
  deploying.
- **Dashboard.** The Tubs page lists projects above the tubs, each a small
  map, and a tub in one says "Part of <project>". A project's page
  (`#/project/<name>`) draws each instance as a blob holding its parts,
  joined to the next by a strand (an SVG blur and alpha threshold melt the
  circles together), and lists the parts: where each runs, its state, and
  the name the others reach it by.

Rejected: instances telling each other directly (a trust to set up for every
pair, and addresses written into overrides that go stale until the next
deploy); shebang services as the registry (only for shebang's hub, never an
own head); the sidecar client carrying the project (it drops fields it
doesn't know when it saves its state, and it would mean a new client on
every machine).

## Shared volumes (archived)

Built 2026-12-13 (tubd 0.51 and 0.52) and removed the same day in 0.53.0:
a project's parts shared a named volume through a Garage store tub on the
first instance to deploy, gateway tubs elsewhere, the rclone volume plugin
over FUSE and an AppArmor change on Ubuntu hosts. It worked (24 of 24 lab
checks) but had too many moving parts for what it gave. Braven's direction:
the agent building a tub arranges its own files, since the mesh already
joins the parts. The code is at tag `archive/shared-volumes`, and
.plan/Plan.md (phase F) keeps the record and the F0 measurements.

## Tub leaders and fleet services

Full Tubs hosts the ordinary controller. Remote control keeps the Desktop
tools for managing other machines. A **Tub leader**
coordinates membership, shared defaults and available services. A **node**
can host the same apps. A role has no bearing on SSH, sudo, app control,
whether a dashboard is public or whether an app should start. The separate
Pods proposal below concerns distributing an app.

Nobody picks a role. `FleetLeader.pickRole` gives one when a machine joins
through Connect: a machine that stays on can lead and host shared services, a
laptop follows, and a role from before is kept. Several servers are all
leaders, and Connect elects one. A machine whose tubs are already on an older
account's Mesh gets no role, because following a leader would change their
addresses. Creating a direct invitation makes a machine the leader, and the
invitation says whether the other one may take over. `POST /v1/leader` still
takes `action: role`. Extra public addresses through a leader's proxy are
under **Fleet → Network**, once a leader offers one.

- **Connect.** Approved controllers open an outbound coordination channel
  separate from remote control. The account service keeps the directory
  and revision history. It prefers an up-to-date leader copy for reads,
  tries the next approved leader on failure and can use its own backup.
  It elects the leader among online machines that can take over by
  themselves, preferring ones that stay on. The owner can name one.
  Only machines that can lead receive the saved roster and four opt-in
  preferences.
  A visible-only device can run this channel. Existing grants without a
  role continue working.
- **Direct.** A leader issues a single-use private HTTPS invitation for
  30 minutes. The joining controller registers its own verification key
  and signs subsequent peer requests. A normal invitation can only enroll
  a node. Allowing a backup leader explicitly permits a replica. Set a
  reachable backup address for existing members to reach it. A standby
  can serve members for up to 24 hours from its last replication. The
  primary handles membership. Separate changes to defaults can need
  conflict resolution. A direct fleet does not require Connect.
- **Routing.** `fleet-routing.ts` selects Mesh and proxy providers
  independently. It checks availability every 15 seconds, confirms
  failures and recovery, cools down failed routes for 90 seconds, and
  discards late results after a provider is withdrawn. User machines
  come before the authorized hosted Mesh fallback. Explicitly selected
  heads and disabled Mesh stay as configured. Before switching active
  workloads, `mesh-switch.ts` checks new enrollment and preserves the
  previous configuration for recovery. Stopped workloads stay stopped.
- **Publishing.** Hosting a Mesh head or adding an app address still
  needs owner action. A capable leader can offer its reverse proxy.
  `fleet-proxy.ts` and `fleet-tunnel.ts` issue short-lived tickets and
  tunnel only eligible public apps selected by the owner. The upstream
  is chosen on the node. A leader address supplements the original web
  address. No DNS record or private app is silently published.

See `test/fleet-direct.test.ts`, `test/fleet-routing.test.ts` and the
Docker exercises `node test/fleet-mesh-docker.ts --outage` and
`node test/fleet-proxy-docker.ts` from `tubd/`. Run the matching broker
suite with `npm run test:leaders` in the sibling services checkout.

## Pods

**Decided by Braven, 2026-11-27. Not built.** Several instances that run
tubs together.

- **Names.** Each tubd instance is a **tubbie**. A group of them is a
  **pod**, as a group of dolphins is a pod, and the hub is the **pod
  leader**. Not a Kubernetes pod: nothing here schedules containers onto a
  cluster; a pod is a handful of the owner's own machines that agree on which
  of them runs what.
- **One tub across tubbies.** A tub's services can run on different
  tubbies and still be one tub: the part that needs the office network (a
  printer, a door controller) runs at the office, the rest at home. It has
  one name, one history, one export.
- **Mesh for traffic, star for decisions.** Parts talk over the tubs mesh:
  direct connections, Shebang's relay when they can't. Who runs what is a
  star: the desired state lives with the pod leader, and every tubbie runs
  its own parts by itself. If the leader is down, everything keeps running;
  only changes wait. The leader is Shebang services first; a self-hosted
  tubd may take the role later. The owner's main agent talks to the leader
  only, never to each tubbie.
- **Placement in compose.yaml.** `x-place: <tubbie>` on a service. Plain
  Docker Compose ignores `x-` keys, so an exported tub still runs whole on
  one machine.
- **What can't split.** Services that share a volume or a network
  namespace (`network_mode: service:…`, the mesh sidecar) stay on one
  tubbie; a placement that splits them is refused, naming the pair.
- **Names across tubbies.** Service names resolve across tubbies over the
  mesh, so `db:5432` still works when db runs elsewhere. Parts that talk
  constantly belong together: relayed traffic is capped at 10 Mbit/s.
- **Export and import.** The leader pauses every part, each tubbie exports
  its share, and the leader merges them into one ordinary tub zip, with the
  placement kept in deployment.yaml. An import puts everything on one
  machine or spreads it out again.
- **A tubbie offline.** The tub runs without that part, and the dashboard
  and the API say which part is missing and where it should be.
- **Layout as a file.** A pod file describes the tubbies and what runs
  where; `shebang-tubs plan` shows the difference from what runs and
  `shebang-tubs apply` makes it so, as Terraform does, except the pod keeps
  it true all the time, not only when someone runs apply. Terraform itself
  was rejected: its state file lives with whoever runs it, and with agents,
  GitHub pushes and the dashboard all changing things it would drift at once.
  A thin Terraform provider over the leader's API can come later.

## Build order

1. **Restore spike** (riskiest piece first). **Done 2026-11-13; see
   "Spike results".** Hand-build a standard-template
   tub, sign a user in, export, import into a fresh folder, and confirm the
   user can still sign in, both under tubd-style steps and with plain
   `docker compose up`. The open risk: restoring the `auth` schema into a
   fresh `supabase/postgres` before GoTrue runs its own migrations.
2. tubd core: deploy/export/start/stop/logs/remove over HTTP, with the
   check. **Done 2026-11-13; see "tubd" and "Testing".**
3. Dashboard with the local owner account (Q19). **Done 2026-11-13; see
   "Dashboard".**
4. Cloudflare Tunnel and per-tub domains (Q18), on every instance. **Built
   2026-11-16; see "Domains and routing". Not yet tried against the real
   Cloudflare API.**
5. Sign-in for tubs that opt in: sherlock, Clerk or custom, connected once
   in onboarding. **Built 2026-11-16; see "Sign-in providers". Not yet tried
   against the real providers.** Connecting by sign-in instead of keys:
   **built the same day; see "Connecting accounts"; Connect Cloudflare uses
   cloudflared's login since 0.6.0.** "Sign in with shebang" for the owner:
   **built in 0.7.0; see "Owner account". Not yet tried against the real
   sherlock.**
6. Shebang services (MQTT, TURN) for tubs that opt in. **Built and running
   2026-11-23; see "Shebang services".** Connect has not yet been tried with
   a real sign-in; tubd's client is checked against the real service API.
7. MCP `tub_*` tools and the template notes.
8. Nightly export backups.
9. **Tubs closer to a VM** (Braven's call 2026-11-27: build slowly, in this
   order; the console and the disk matter most; limits stay optional, so an
   owner can keep running everything without caps). Not built.
   1. **Console.** An "Open terminal" on any service of a tub (`docker exec`
      behind a terminal in the page), and a boot log for the whole tub since
      it last started, like a VM's serial console. Nothing new on the host.
      **Built in 0.26.0, owner only; see "Console" under Dashboard.**
   2. **A disk per tub that grows as it is used.** `data/` on a disk of its
      own: a btrfs subvolume or ZFS dataset where the filesystem has them (no
      size unless a quota is set, which can be raised or dropped while it
      runs; snapshots in under a second without stopping the tub), otherwise
      one sparse file mounted with `discard` (only written data takes space;
      a large maximum, raised while it runs; copied with sparse-aware tools),
      and the plain folder when switched off. The tub sees the same `data/`
      either way. Mounting needs a new host privilege for tubd. Braven's host
      keeps tubs on ext4, so the sparse file there. **Built in 0.29.0 (btrfs
      and sparse; ZFS not yet), on testtub only until Braven decides on the
      privilege; see "Disks" under Dashboard.**
   3. **Limits, per tub: Off, Fair or Capped.** All services of a tub share
      one cgroup (`cgroup_parent`), so a limit covers the whole tub. Off is
      today. Fair caps nothing: `cpu.weight` and `io.weight` only, so an idle
      machine is all the tub's, and under contention each tub gets its share
      and a runaway one can't starve the rest. Capped is a fixed-size box:
      `cpu.max`, `memory.max`, `pids.max`, with `memory.high` as a soft
      ceiling (slowed, not killed) and `memory.low` as a reservation. All of
      them change while the tub runs. Fair as the default is suggested, not
      decided. **Built in 0.28.0, Off by default (Braven to decide on Fair);
      see "Limits" under Dashboard.**
   4. **Power states.** Pause freezes every process with its memory and
      Resume continues at once (`docker pause`). Hibernating to disk with
      CRIU checkpoints later, if ever: experimental. **Pause and Resume built
      in 0.27.0** (`POST /v1/tubs/<name>/power/pause|resume`, CLI `pause` and
      `resume`, a Paused state in its own blue on the card and the page).
      Not `/pause`, which since 0.12 takes a tub off the web and keeps it
      running; in the dashboard that one moved into More as "Take off the
      web". A paused tub's containers can't be stopped, removed or recreated
      by Docker, so every compose action that would (stop, up, down, an
      export's run) unpauses it first: a paused tub still stops, updates and
      deletes. Hibernation stays later.
   5. **Boots the same anywhere.** Images pinned by digest, always carried on
      a move, services started in dependency order, and the tub up only when
      every health check passes.
   6. **Devices.** A tub names the devices it needs in `tub.yaml` (a USB
      serial device, a GPU) by stable id (`/dev/serial/by-id/...`); on a
      machine without one, tubd says which is missing.
   7. **Isolated.** A per-tub switch to run under gVisor (`runsc`): a kernel
      of its own in user space, no KVM needed, slower for some apps. For
      code the owner doesn't trust.
10. **Agents control the host without the dashboard** (see that section).
    Later, not built. Requests the owner approves in the mobile app (itself
    later), permissions granted
    once per agent, then the host tools: `logs --follow`, `deploy --wait`,
    stats, image clean-up, and the shell (9.1 over the API, behind the
    permission).
11. **Pods** (see that section). Not built. Tubbies, a pod leader on Shebang
    services, `x-place` per service, names across the mesh, merged exports,
    then the pod file with `plan` and `apply`.
12. **People on one instance** (Braven's call 2026-12-04: planned, not
    built). Today an instance has one owner ("Owner account"). The owner
    invites other people, each signing in with their own password or shebang
    account, and gives each one a role:
    - **Admin**: everything the owner can do except remove the owner or
      hand over the instance.
    - **Trusted friend**: deploys, updates and runs their own tubs, and the
      tubs the owner shares with them; no host settings, connected accounts,
      disks or limits.
    - **Guest**: opens the tubs shared with them and sees whether they are
      running; changes nothing.
    - Possibly more: a **viewer** who also reads logs and stats, and a
      **per-tub collaborator** who can deploy and use the console on one tub
      only.

    Roles are per instance, with sharing per tub on top. Open questions:
    whether a tub's own sign-in ("Sign-in providers") should let these people
    in by their instance role; what an agent signed in for a person may do
    (no more than that person); and whether code from people other than the
    owner should run under gVisor by default (Q1, and "Not now" on tubs from
    untrusted users).

## Testing

- `cd tubd && npm test`: unit tests for the tub.yaml parser, the check, the
  override file, port allocation and `.env` merging; owner setup, sign-in,
  sessions, lockout and key rotation (`test/auth.test.ts`); and the HTTP
  layer against a stub store: who may call what, the CSRF header, cookies,
  dashboard files and one-time downloads, and that every form pattern
  compiles with the `v` flag browsers use (`test/api.test.ts`); the
  Cloudflare client and tunnel handling against an in-memory Cloudflare API
  (`test/edge.test.ts`); sign-in providers against in-memory sherlock,
  Clerk and Auth0 APIs, the tub.yaml `auth` section and `.env` updates
  (`test/providers.test.ts`), with Connect Cloudflare (PKCE, single-use
  state, one refresh for many callers, revoke) and Connect Auth0 and Clerk
  apps per tub against the same stand-ins; Connect Cloudflare's login
  (the link, the long poll, a replaced or expired link, a key that can't
  read zones or can't do enough); the dashboard's route and record; and
  sign-in lockouts per visitor behind cloudflared; the owner account with
  no setup code, shebang linking and unlinking, Sign in with shebang over
  HTTP against an in-memory sherlock (a callback works once, only in the
  browser that started it; other accounts refused), and receipts for every
  change, failures included (`test/owner.test.ts`). 85 tests. `npm run typecheck` checks the server and
  the dashboard script.
- `node tubd/test/edge-docker.ts`: public addresses against real Docker with
  the in-memory Cloudflare API: deploys the notes example, turns the tunnel
  on (the real cloudflared image starts on the edge network), makes notes
  public and checks a container on the edge network reaches
  `http://tub-notes:3000` but not the tub's other services, that the tub sees
  `TUB_PUBLIC_URL`, the routes and the record; moves the address, redeploys,
  makes it private, turns the tunnel off and checks everything is gone;
  then Connect Cloudflare turns it back on by itself once the (stand-in)
  login hands over a certificate, and a tub published after that is
  reachable. 2026-11-16: PASS, and again for 0.5.0 and 0.6.0.
- `node tubd/test/visits-docker.ts`: a visitor asks for a page again and again
  while counting is turned off and on, going where the tunnel's routes say
  and hearing of new ones a second late: no visit may fail.
- `node tubd/test/auth-docker.ts`: sign-in against real Docker with the
  in-memory providers: deploys notes with `auth: sherlock` (credentials in
  `.env`, the tub's own secrets kept, a warning that compose.yaml ignores
  them), redeploys (same client), makes it public (a new sherlock client
  with the https callback), switches to Auth0 (its own application with
  both callbacks; Auth0 can't be turned off while used), makes it private
  (callbacks edited in place), switches to Clerk (its own Clerk app; the
  Auth0 application deleted; `state.json` mode 600), redeploys (same Clerk
  app), claims it (the link forgotten once used), deletes it.
  2026-11-16: PASS, and again after connecting accounts (0.5.0).
- `node tubd/test/disk-docker.ts`: disks against real Docker and the host:
  a sparse disk for a new tub (mounted by its unit, seen by tubd, written by
  the tub, its maximum raised while it serves pages, snapshot and restore
  through the mount point, an export with data/ and without lost+found, to a
  folder and back, and deleting it removes the unit and the file), then on
  a throwaway btrfs disk file a subvolume with an instant snapshot, a
  restore and a download. 2026-11-27: PASS.
- `node tubd/test/limits-docker.ts`: limits against real Docker and the
  host's systemd: Fair moves the containers into the tub's slice once and
  sets the weights; Capped changes the caps with no restart (start times
  unchanged) and the pids cap stops a fork bomb; a stop and start keeps
  them; Off resets every file; deleting reverts the slice. Checked against
  the host's own cgroup files. 2026-11-27: PASS.
- `node tubd/test/console-docker.ts`: the console against real Docker:
  deploys a plain compose file, reads its boot log (every service, in
  order, since the start), opens a terminal through the Engine API, runs a
  command, checks `stty size` before and after a resize and the exit code,
  and that a stopped service and an image with no shell are refused with the
  reason. 2026-11-27: PASS.
- `tubd/test/e2e.sh`: builds and starts tubd in Docker, then through the
  API deploys the notes example from source, adds a user, a note and a file,
  exports plain and encrypted zips, deploys each as a new tub and checks the
  user signs in with the same id and sees the same data, refuses a wrong or
  missing passphrase, redeploys changed code (data kept, new code live, the
  copy unchanged), refuses a tub with a named volume, runs the plain zip with
  only `unzip`, `docker load` and `docker compose`, and checks delete needs
  `?confirm=` and removes the folder and image. 4 to 5 minutes.
  2026-11-13: PASS on 4 of 5 runs. The one failure (an encrypted export
  that wasn't encrypted, before the test checked export status codes) wasn't
  reproduced; the test now prints the API's error if it happens again.
  After the dashboard work: PASS. After public addresses (0.3.0,
  2026-11-16): PASS. After sign-in providers (0.4.0, same day): PASS. After connecting
  accounts (0.5.0, same day): PASS. After owner sign-in and receipts (0.7.0): PASS.
  0.7.1 (2026-11-18): a code update now recreates every container
  (`up --force-recreate`); before, a service whose definition didn't change
  kept the old, deleted files it bind-mounts (found with nginx configs in the
  chiambucket archive tubs). Step 5 now checks the db sees the updated
  roles.sql: PASS, and FAIL with the fix switched off. Same day: the dashboard
  accepts request headers up to 64 KB (Node's 16 KB default answered 431 to
  browsers carrying large shebang.pro sign-in cookies).
- Dashboard, by hand in a browser (Playwright) against a real instance,
  2026-11-13: setup with the logged code, deploy the notes zip by upload,
  tub page with services and logs, encrypted export downloaded through the
  one-time link (entries encrypted except the guide; the server copy gone
  after download), settings and API key, sign out, wrong password refused,
  sign in, delete. Not automated yet. 2026-11-16, against the in-memory
  Cloudflare API: Settings with a wrong token (the error names the
  permissions), turn on, tunnel health, a reserved name and a name with
  someone else's record refused, make public, make private, delete a public
  tub, turn off when the tunnel was already deleted in Cloudflare. Same day,
  onboarding from a fresh instance: owner account, then the three steps (turn
  on the tunnel; Clerk with a wrong secret refused, then saved and made the
  default; Auth0 saved; agent instructions), finish, and moving on with an
  unsaved form refused. Same day, connecting accounts against stand-ins for
  Cloudflare's consent page, Auth0's activation page and Clerk's claim page:
  Connect Cloudflare there and back through the relay page, pick the
  domain, turn on; a declined consent reported; Connect Auth0 (code shown,
  approved in the other tab, connected without losing unsaved changes);
  Claim in Clerk (opens the link, then "Claimed it? Check" clears it); the
  relay forwarding home addresses and refusing others, `javascript:`
  included. For 0.7.0, against a stand-in sherlock: setup with Sign in
  with shebang, linking shebang to a local owner, signing out and in; the
  tub list, a tub page, Stop with its receipt slip, the Receipts drawer
  with an agent's failed deploy; the sign-in page and the tub list at phone
  width.

## Not now

Tubs from untrusted users; domains other than `shebang.pro` on Braven's
instance; public non-web
ports on this instance; migrating v1 apps into tubs. (Multi-host placement
was here until 2026-11-27; it is now Pods, item 11 of the build order.)
