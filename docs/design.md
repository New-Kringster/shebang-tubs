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
| Q2 | Where do a tub's users live? | With the sign-in provider the tub uses: sherlock (shebang accounts, the default for prototypes), Clerk or Auth0, chosen per tub in tub.yaml from the ones the owner connected (revised 2026-11-16, see "Sign-in providers"). Opt-in per tub. A tub may still run its own auth. |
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
| Q15 | Where does shebang tubs live? | Its own repo, `shebang-tubs` (this one), public and MIT-licensed like `shebang-mcp`. `sherbang` keeps v1 and later the standalone auth service. |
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
| **Auth0** | "Connect Auth0" (a sign-in; tubd makes itself the application below), or by hand a Machine to Machine application for the Management API with `create:clients`, `read:clients`, `update:clients`, `delete:clients`, `read:connections`, `update:connections` | creates a `regular_web` application (marked `client_metadata.shebang-tub`), enables it on every connection the tenant has, keeps its callbacks current, deletes it with the tub | `AUTH0_DOMAIN`, `AUTH0_ISSUER_BASE_URL`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` |
| **Clerk** (on by default) | nothing; or one Clerk application's publishable and secret keys | without keys: creates a Clerk application of the tub's own through Clerk's keyless API (a development instance, unowned until the owner claims it from the tub's page). With keys: hands every tub those keys, so tubs share that application and its users | `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` |

Every provider also sets `TUB_AUTH_PROVIDER`. tubd checks credentials when
they are saved (Clerk: a Backend API call with the secret key, and the two
keys from the same instance; Auth0: a Management API token, then listing
clients and connections) and keeps them in `.tubd/auth-providers.json`
(mode 600). `GET /v1/auth-providers` shows agents what is on, the default,
the `.env` keys and a short wiring guide per provider; never a secret. A
provider tubs use can't be turned off.

**In tub.yaml** an agent writes `auth: <provider>` or `auth: default`, or
`auth: {provider: auth0, callbacks: [/login/callback]}` (callback paths;
default `/auth/callback`). It needs a public service. On deploy, after the
check passes, tubd gives the tub credentials and writes them into its
`.env`; the agent passes them to its service in `compose.yaml` (deploy warns
when it doesn't). Callback URLs are each of the tub's addresses (its public
address, then its LAN address) plus each path. When the addresses change
(made public, moved, made private, tunnel off), tubd updates them: Auth0
edits the application; sherlock can't edit a client, so tubd registers a
new one and rewrites the `.env` keys; Clerk handles callbacks itself.
sherlock only sends users back to https addresses or `http://localhost`, so
a LAN-only tub gets sherlock credentials once it is public. A redeploy keeps
the credentials. Changing provider makes new ones and deletes the old Auth0
application. A failed deploy deletes an application it just created.

Credentials travel in the zip with the rest of `.env` (Q6). An imported tub
gets fresh credentials on its new instance, since the old ones point at
the old addresses and, for Auth0, the old tenant. sherlock identities stay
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
shebang: [mqtt, turn]   # or one of them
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
  `MQTT_TOPIC_PREFIX`, for TURN `SHEBANG_TURN_URL`, into its `.env`. Secrets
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

## Connecting accounts

Decided 2026-11-16 (Braven: "click on a link to login and it gets the api
keys"): connecting a provider is a sign-in, not a hunt for API keys. Pasting
keys stays available under "Use an API token instead" and "Enter keys
instead".

| Account | How | What tubd keeps |
|---|---|---|
| **Cloudflare** | "Connect Cloudflare" (0.6.0): the login `cloudflared tunnel login` uses. tubd shows a `dash.cloudflare.com/argotunnel?callback=https://login.cloudflareaccess.org/<key>` link; the owner picks the domain and clicks Authorize; Cloudflare makes an API token for that account and zone ("Cloudflare Tunnel API Token" in their profile) and leaves it at the callback, where tubd long-polls for it (`<key>` is 32 random bytes only tubd knows). tubd then turns public addresses on by itself. No OAuth client to register, no redirect back. | the token, zone and account from the certificate, in `.tubd/tunnel.json`. Turning public addresses off can't delete the token (it can't manage tokens); the dashboard says where to delete it. |
| **Auth0** | "Connect Auth0": the device flow of the Auth0 CLI's public client (`2iZo3Uczt5LFHacKdM0zzgUO2eG2uDjT`, as `auth0 login` does). The owner opens the link, checks the code, picks a tenant and accepts. tubd asks only for `read:clients create:clients delete:clients create:client_grants`. | nothing of the owner's: with their short-lived token tubd creates its own Machine to Machine application (`shebang tubs (tubd-<id>)`, `client_metadata.shebang-tubd`), grants it the six scopes in the table above, deletes the one an earlier Connect made, and keeps that application's credentials. |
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

**Trade-offs.** Connect Auth0 borrows the Auth0 CLI's client, so Auth0's
consent page says "Auth0 CLI"; Auth0 offers no device flow to other
applications for the Management API. Clerk's keyless applications are
development instances (Clerk's development banner and limits) until claimed
and moved to production in Clerk.

## The dashboard on the internet

Off by default: the dashboard listens on `127.0.0.1`, and Braven's instance
reaches the tailnet only, through `tailscale serve`. With
`TUBD_DASHBOARD_LABEL=tub` (Braven's instance), tubd also publishes the
dashboard at `https://tub.<domain>` as soon as the tunnel is on: its own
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

Only each tub's public service joins the edge network, so cloudflared can't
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
  .tubd/auth-providers.json  sign-in providers, the default, Clerk keys and Auth0 credentials (mode 600)
  .tubd/state.json        also each tub's sign-in client and unused Clerk claim link (mode 600)
  .tubd/onboarded         present once the owner finished or skipped the first-run steps
  .tubd/staging/, exports/
```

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
case). The look (0.7.0) is a light table: state is light (a lamp per tub and
per service that glows teal, amber or scarlet, or sits dark when stopped),
the primary action glows, every press flares, and every action prints a
receipt slip. On wide-gamut screens the lights use P3 colours, and on HDR
screens they bloom further; elsewhere they fall back to sRGB. Pages cross-fade
with view transitions. Reduced motion turns the animation off. Pages: tubs list; one tub (status, addresses, make public or
private, services, logs, start or stop, export, update code, delete with the
name typed to confirm); deploy dialog with upload progress and the check's
issues on failure; settings (change password, show, copy or replace the API
key, turn public addresses on or off and see the tunnel's health, sign-in
providers, instance details).

**Onboarding.** After the owner account is created, the dashboard walks the
owner through three steps, each skippable and each also in Settings:
public addresses (Connect Cloudflare; or a token), sign-in
for apps (which providers, Connect Auth0, the default), and connecting agents (instructions to
paste into an agent, copied with the API key filled in). Moving on with an
unsaved form is refused. Finishing or skipping writes `.tubd/onboarded`.

**Owner account (Q19, revised 2026-11-16 for 0.7.0).** One owner per
instance, who signs in with a password, a shebang account, or either.
Setup offers both: "Sign in with shebang" (OpenID Connect against sherlock,
authorization code with PKCE as a public client that tubd registers itself,
see `src/owner-shebang.ts`), or a user name and password; Settings adds the
other later, and unlinking shebang needs a password to fall back on. There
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
| `POST`, `GET /v1/auth-providers/auth0/connect` | owner | start Connect Auth0 (`{state, url, code}`); its progress (`waiting`, `connected`, `failed`) |
| `POST /v1/tubs/:name/clerk-claim` | owner | the tub's Clerk claim link, or `{claimed: true}` once used |
| `PUT /v1/auth-providers` (`{enabled, default, clerk?, auth0?}`) | owner | connect sign-in providers; blank secrets keep the stored ones; `clerk.shared` picks an app per tub (false) or the owner's keys (true) |
| `POST /v1/onboarding` | owner | mark the first-run steps done (`GET /v1/instance` says `onboarded`) |

Reaching it from other machines: the install binds `127.0.0.1` by default;
set `TUBD_BIND=0.0.0.0` (and `TUBD_HOST_ADDRESS` to the LAN address) for
LAN access. Over plain HTTP on a LAN the cookie is not `Secure`; put the
dashboard behind HTTPS before exposing it beyond the LAN. "Sign in with
shebang" for the owner is built (0.7.0; see "Owner account").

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
5. Sign-in for tubs that opt in: sherlock, Clerk or Auth0, connected once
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
ports on this instance; multi-host placement (a tub moves between hosts by
export and import when this is needed); migrating v1 apps into tubs.
