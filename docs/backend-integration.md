# Dashboard integration for tubd 0.62

See [the generated action catalogue](api.md) for field types and access groups.
All paths below use the existing authenticated API. A tub path starts with
`/v1/tubs/:name`. The examples use CLI 0.51.

## Public addresses

On a connected Cloudflare zone, add each missing address with
`POST /v1/tubs/:name/addresses`. Use the explicit zone in both requests.
The first address becomes the main address. Adding the second keeps the first.
A custom reservation for www still applies. Existing A, AAAA and CNAME records
that belong to someone else block publication.

```sh
tubs address notes @ example.org
tubs address notes www example.org
tubs redirect notes example.org apex
```

`PUT /v1/tubs/:name/redirect` takes `{ "domain": "example.org", "target": "apex" }`.
Use www for the reverse direction and off to clear the rule. Both addresses must
reach the same service. Tub info includes `redirect: { from, to }` when set.
One rule per tub. Maintenance takes priority. A 308 preserves the request
method, path and query. Clients may cache it.

## Databases and data retention

Offer the running Compose services and an explicit engine selection. Use
`GET /v1/tubs/:name/database/:service/:engine` for binary download. Restore
with a raw POST to the same path and `?confirm=<tub name>`. This requires
terminal and secret access. Prompt for a backup first. Only restore a trusted
dump from the matching engine. A restore can execute database commands.
There is no automatic rollback for MySQL, MariaDB or MongoDB.

```sh
tubs database notes db postgres export notes.dump
tubs database notes db postgres restore notes.dump --confirm notes
tubs retention notes 14
```

The service must include the native dump and restore programs. Postgres
uses POSTGRES_DB or its configured user database. MySQL and MariaDB use
MYSQL_DATABASE or MARIADB_DATABASE and root credentials. Mongo exports
all databases and replaces collections present in the archive. The HTTP
upload limit is 4 GiB. A proxy may impose a lower limit.

Send maxAgeDays to `PUT /v1/tubs/:name/snapshots/limits` or
`PUT /v1/snapshots/defaults`. Zero turns off expiry. Null restores inheritance
on one tub. Changing retention can remove old snapshots immediately. The
newest always stays.

## Limits

`PUT /v1/tubs/:name/limits` accepts mode container even when supported is
false (that flag reports systemd slice support). Each service gets its own
cpus, memory, memoryLow and pids settings. Omit memoryHigh. Running
containers are recreated. The response includes restarted. For a btrfs
disk, maxBytes on the existing disk endpoint sets a referenced-byte quota.
Enabling quota accounting affects the entire filesystem.

```sh
tubs limits notes container --memory 256M --pids 128
tubs disk notes --max 10G
tubs terminal-limits 4 15
```

GET and PUT `/v1/terminal/limits` use concurrent and idleMinutes. Both
are required on PUT. Zero means unlimited. New interactive terminals share
the instance cap. Only input resets idle time. HTTP 429 means the cap is full.

## Alert channels

POST one object to `/v1/alerts/channels` or use `tubs channel add private.json`.
Optional name and events apply to each format.

| format | Required fields |
| --- | --- |
| discord | url for a native Discord webhook |
| telegram | token for the bot, target for the chat ID as a string |
| pushover | token for the application, target for the user key |
| email | token for Resend, from for a verified sender, target for the recipient |

Keep credentials out of URLs, logs and browser storage. Reads redact URL
paths and credentials. Use the returned id for `POST /v1/alerts/channels/:id/test`.
Show the response's ok and status fields. A test sends a real message.

## Image scans

GET `/v1/tubs/:name/scan` returns nightly, running and, when available,
attempted, error and report. POST runs a scan. PUT accepts
`{ "nightly": true }` to opt into a daily scan from 02:00 UTC. Only one
scan runs at a time. Display a failed attempt separately from the last
successful report. For each entry in report.images, show services, image
digest, counts and total. The findings array contains at most 500 entries
per image. Use id, package, version, severity and optional fixed.
Scanning needs room for one image archive and a cached vulnerability database.

## Equal owners and mesh membership (0.61)

GET /v1/owners returns user names and creation times. POST the username
and password to the same route. DELETE /v1/owners/:username?confirm=:username
revokes that owner. Any owner can do this, including removing themselves
while another remains. The registered owner actions also work for agents
when the existing access mode is full. Scoped keys cannot manage owners.
Shared automation keys remain instance credentials. Rotate them separately
when someone who knew them leaves.

Each dashboard session has a personal password and linked shebang identity.
Changing a password leaves other owners signed in. Console recovery on a
multi-owner instance needs the existing name to recover. It still signs out
every session and phone. A legacy owner and existing sessions migrate on
load. Back up the private state before upgrading.

The instance mesh switch allows selected tubs to join. It no longer enrolls
new apps. A web port, a project name and placement on a managed worker
never imply membership. Show meshWanted from tub info for the requested
state and GET /v1/tubs/:name/mesh for the actual state. Set with PUT
{"on":true} or {"on":false}, or use tubs mesh NAME on or off. Existing
members are preserved because old records do not say why they joined.

## One controller and multiple workers (0.62)

Each server runs tubd with its own state directory and instance UUID. Keep
the dashboard on the controller. The worker only needs a reachable tubd API
over the host mesh. Bind the worker to its host mesh address with TUBD_BIND,
or use an HTTPS origin. Use the address reachable from the controller's tubd
container. Plain HTTP accepts literal addresses in 100.64.0.0/10 only. Use
that option only when traffic actually traverses the encrypted mesh.
Pairing never changes an app's network.

1. On a standalone worker, POST `/v1/fleet/pair`. Show code and expiresAt
   once. A new request replaces any outstanding code. The code expires after
   ten minutes and does not survive a worker restart.
2. On the controller, POST `/v1/fleet/workers` with url and code. A successful
   pairing gives the controller deployment authority. The worker accepts one
   controller. The controller stores the resulting per-worker credentials
   in private fleet.json. Neither credentials nor codes belong in UI storage.
3. GET `/v1/fleet` returns id, role, optional controller ID and workers.
   Each worker has id, url and online. Online workers include name, version
   and tubs. Offline workers have an error. Keep them visible. Combine with
   the controller's local `GET /v1/tubs`, keyed by instance ID and tub name.
4. POST `/v1/fleet/workers/:id/tubs/:name` with operation. The response wraps
   the worker reply in result. Supported operations are get, stats, logs,
   start, stop, pause, resume, redeploy, snapshot, scan, mesh, mesh-on and
   mesh-off. Only mesh-on requests a sidecar. The worker's own mesh switch
   must permit it. PUT the raw zip or plain Compose file to the same URL to
   deploy to that worker. Check status after a timeout before retrying.
5. DELETE `/v1/fleet/workers/:id?confirm=:id` detaches without stopping apps.
   A worker can independently revoke access with DELETE `/v1/fleet/controller`.
   If the worker cannot be reached, append &forget=1 on the controller and
   revoke locally on the worker before reconnecting it.

All fleet actions require the owner group. In the CLI, use an agent with
full access and the correct instance selected. Run `tubs fleet pair` on the
worker. On the controller use `tubs fleet add http://100.80.4.2:7070
--password-env PAIR_CODE`, then `tubs fleet` and
`tubs fleet WORKER_ID notes deploy notes.zip`. For a scoped instance use
the owner's dashboard session. The controller sends operations directly
to a selected worker. There is no automatic migration or failover.
