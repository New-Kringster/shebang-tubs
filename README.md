# shebang tubs

Host apps built by agents, and move them anywhere. Each app is a **tub**: one
folder with a plain `compose.yaml`, its own database, files, secrets and any
other service it needs. A tub exports to one zip that runs on another shebang
tubs instance, or on any machine with Docker Compose, with its data intact.

Nothing is built in that you can't swap: a tub picks its own database, auth
and storage. For sign-in, sherlock (shebang accounts) and Clerk need no
setup and Auth0 takes one sign-in; after that agents add sign-in to any tub
without asking you for keys.

> Early. The tub format, tubd, its dashboard, public addresses through
> Cloudflare Tunnel and sign-in providers, connected by signing in, work and
> are tested against Docker and stand-ins for Cloudflare, Clerk and Auth0;
> not yet against the real services. MCP tools are next. See
> [docs/design.md](docs/design.md).

## Install

Needs Docker with Compose 2.24.4 or later.

```
git clone <this repo> shebang-tubs && cd shebang-tubs
TUBD_DIR=$HOME/tubs docker compose up -d
```

Open <http://localhost:7070> and create the owner account: Sign in with
shebang, or a user name and password (Settings adds the other later). Three optional steps follow: connect Cloudflare for public
addresses, choose sign-in providers, and copy instructions for your agents.
All three are in Settings later too. The dashboard deploys, exports, starts,
stops and deletes tubs, shows their logs, and holds the API key for your
agents.

tubd listens on `127.0.0.1:7070`; tubs get host ports from 20000-20999. To use
the dashboard from other machines on your network, start it with
`TUBD_BIND=0.0.0.0 TUBD_HOST_ADDRESS=<this machine's LAN address>`.

## Public addresses

Tubs are private until you publish them. To give them web addresses, you
need a domain on Cloudflare (the free plan is fine). No port forward,
reverse proxy or fixed IP:

1. In the dashboard (onboarding, or Settings > Public addresses), choose
   **Connect Cloudflare**.
2. In the Cloudflare tab that opens, pick your domain and click
   **Authorize**. Cloudflare makes the key tubd needs; tubd collects it,
   creates a tunnel and runs `cloudflared` next to your tubs. The dashboard
   shows public addresses on a few seconds later.
3. On a tub's page, choose Make public. It is live at
   `https://<name>.<your domain>` within a minute.

Or, under **Use an API token instead**, enter the domain and an API token
(My Profile > API Tokens > Create Token > Custom) with **Account >
Cloudflare Tunnel > Edit**, and **Zone > Zone > Read** and **Zone > DNS >
Edit** for your domain only.

To reach the dashboard itself from the internet, start tubd with
`TUBD_DASHBOARD_LABEL=<label>`: once the tunnel is on it is also at
`https://<label>.<your domain>`.

tubd only creates and deletes DNS records it made itself, and refuses a name
that already has a record. Agents can publish tubs with the API key
(`PUT /v1/tubs/<name>/domain`); only the owner can change the tunnel or its
credential.

## Sign-in for your apps

Choose in onboarding or Settings > Sign-in for your apps:

- **Sherlock**: people sign in with a shebang account. Nothing to set up;
  the default, and the quickest for prototypes. Works once a tub is public
  (or from the host itself, on `localhost`).
- **Clerk**: nothing to set up either. Each tub gets a Clerk application of
  its own; choose **Claim in Clerk** on the tub's page to take it into your
  Clerk account. Or give one Clerk application's keys and every tub shares
  it and its users.
- **Auth0**: choose **Connect Auth0**, check the code Auth0 shows, pick your
  tenant and accept. tubd sets itself up in that tenant and creates one
  Auth0 application per tub. (Or enter a Machine to Machine application's
  keys by hand; see docs/design.md for the permissions.)

An agent writes `auth: default` (or a provider) in the tub's `tub.yaml`;
tubd writes that tub's credentials into its `.env` on deploy and keeps the
callback URLs right as the tub's address changes.
`GET /v1/auth-providers` tells agents what is connected and how to wire it.

## MQTT and TURN for your apps

Shebang hosts an MQTT broker and a TURN server (for WebRTC) that tubs can
use. In Settings, choose **Connect shebang services** and sign in with your
shebang account. Then a tub that has `shebang: [mqtt, turn]` (or just one)
in its `tub.yaml` gets an app of its own on your account, with its MQTT
login, topic prefix and app key in its `.env`. The app makes more MQTT
logins (for browsers and devices) and TURN credentials with its key.
`GET /v1/services` tells agents how. Free accounts get 3 relayed TURN
sessions per app at once, at 500 kbit/s each; MQTT has no traffic limit.

## Use

```
KEY=tubd_...    # from the log, or Settings in the dashboard

# Deploy a tub: a new name imports it; an existing name updates its code and keeps its data.
(cd examples/notes && 7z a -tzip ../../notes.zip . '-x!data' '-x!restore' '-x!.env')
curl -X PUT --data-binary @notes.zip -H "authorization: Bearer $KEY" localhost:7070/v1/tubs/notes

# Export it (add "passphrase" to encrypt, "offline": true to bundle every image).
curl -X POST -d '{}' -H "authorization: Bearer $KEY" localhost:7070/v1/tubs/notes/export -o notes.tub.zip
```

Every export carries `HOW-TO-RUN.md`: unzip, `docker load` the images,
`docker compose up -d`. No shebang needed.

## What makes a folder a tub

- `compose.yaml` that runs with plain `docker compose up`.
- All persistent state under the tub folder (bind mounts like `./data/...`,
  never named volumes), so it travels in the zip.
- `tub.yaml` with the details only tubd reads: the public service and port,
  an `init` command that creates secrets, and how to export.
- If it has a database, a `restore` service that loads `restore/` on first
  start and an `export` service (profile `tub-export`) that writes it.

[examples/notes](examples/notes) is a complete one: Node, Supabase Postgres,
Supabase Auth and PostgREST.

## Develop

```
cd tubd && npm install
npm test          # unit and API tests
npm run typecheck # server and dashboard
test/e2e.sh       # full round trip in Docker, about 5 minutes
node test/edge-docker.ts  # public addresses in real Docker, fake Cloudflare API
node test/auth-docker.ts  # sign-in in real Docker, fake sherlock and Auth0
```

## License

MIT
