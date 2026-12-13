# Shebang services: MQTT, TURN, email, the inbox and the mesh

Services shebang hosts for tubs, on the owner's shebang account. tubd offers
them only once the owner turns them on and agrees. `shebang-tubs services`
says whether they did; if not, build without them or ask the owner.

## Asking for them

```yaml
shebang: [mqtt, turn, email]   # or some of them
```

On deploy the tub gets an app of its own on the owner's account, and its
credentials land in `.env`: `SHEBANG_SERVICES_URL` and `SHEBANG_APP_KEY` for
the app, plus each service's own. Pass them on in compose.yaml. Never give
`SHEBANG_APP_KEY` or `MQTT_PASSWORD` to a browser.

## MQTT

Connect to `MQTT_URL` (mqtts://, TLS on 8883) from servers and devices, or
`MQTT_WS_URL` (wss://) from browsers, with `MQTT_USERNAME` and
`MQTT_PASSWORD`. The app can use only topics under `MQTT_TOPIC_PREFIX`
(`apps/<app id>/`); everything else is refused.

For a browser or a device, make a login of its own: `POST
$SHEBANG_SERVICES_URL/v1/mqtt/logins` with `Authorization: Bearer
$SHEBANG_APP_KEY` and `{label?, ttl? (seconds), topics? (filters relative to
the prefix, such as "rooms/42/#"), access? ("read" or "readwrite")}`. The
answer is `{username, password, wsUrl, topicPrefix}`. `DELETE
/v1/mqtt/logins/<username>` removes one. There is no traffic limit.

## TURN

For WebRTC. When a client is about to connect, the server side POSTs
`SHEBANG_TURN_URL` with `Authorization: Bearer $SHEBANG_APP_KEY` and `{ttl?}`
(seconds, default 3600), and passes the answer's `iceServers` to `new
RTCPeerConnection({ iceServers })`. Free accounts get 3 relayed sessions per
app at once, at 500 kbit/s each.

## Email

For mail the app sends: sign-in links, receipts, notices. The server side
POSTs `SHEBANG_EMAIL_URL` with `Authorization: Bearer $SHEBANG_APP_KEY` and
`{to, subject, text and/or html, replyTo?, fromName?}` (`to` is an address
or a list); the answer is `{id, sent, remainingToday}`. It goes out from
shebang's address as "<fromName or the tub's name> via shebang"; set
`replyTo` for replies. Free accounts reach 100 recipients a day, 10 per
message (approved accounts 2000); past that the answer is 429 with
`retryAfter` seconds, so queue and retry rather than drop. A 501 or 404 means
shebang has not turned email on yet: use the owner's own provider then,
through a shared key (`keys`). Nothing arrives yet: mail to the app is not
built.

## The webhook inbox

Always-on public URLs that keep every request, so Stripe, GitHub and bot
webhooks survive the machine being off. It is live in Shebang services, but
tubd can't give it to a tub yet: don't put `inbox` in `shebang:` until
`shebang-tubs services` lists it.

## The mesh

A private network across the owner's machines. When the owner switches it
on, every tub with a web app joins as a machine of its own and reaches the
owner's other mesh tubs by name: `<tub>-<instance>.tubs.internal`, or the
short name. An instance on shebang's mesh hub answers
`<tub>-<instance>.mesh.internal` too (`api GET /v1/mesh` gives each machine's
`dnsName`). Nothing in the tub changes for it, and there is no sign-in to
build. Use it for one tub calling another (an API, a database on another
machine) instead of a public address.

- `api GET /v1/mesh`: the machines on it.
- `api GET /v1/tubs/<tub>/mesh` and `api PUT /v1/tubs/<tub>/mesh '{"on":true}'`:
  one tub's machine.

Direct connections are unlimited. Traffic that has to go through shebang's
relay is limited to 10 Mbit/s per machine.

### Projects across instances

One app can run as several tubs, on this instance and on others joined to
the same mesh head: the part that needs the office network (a printer, a
door controller) at the office, the rest at home. Give every part the same
`project:` in its tub.yaml. Each part is still a plain tub of its own,
deployed, exported and backed up on its own.

On the mesh the parts then reach each other by tub name alone: a tub
`notes-db` on another instance answers at `notes-db` (and
`notes-db.mesh.internal`), so write `postgres://notes-db:5432/...` in the
app. A service of the tub's own compose.yaml with the same name answers
first. Two parts with the same tub name on different instances clash, and
neither answers by that name until one is renamed. A part joins the mesh
through its `public` service, or its first service when it has none (a
database part needs no `public`, and gets no LAN port).

- `projects`: every project here, each part with where it runs and whether
  the mesh head hears from it.
- `projects <project>`: one of them, with any clashes.

This needs the mesh hub (shebang's, this instance's own head, or another
head it joined), not the tubs mesh.

### Shared volumes

Parts of one project can share files, wherever each runs. Declare an
ordinary named volume in compose.yaml and list it under `shared:` in
tub.yaml, next to `project:`:

```yaml
# compose.yaml
services:
  web:
    volumes: ["uploads:/srv/uploads"]
volumes:
  uploads: {}
# tub.yaml
project: notes
shared:
  uploads: {}
```

Every part that does the same sees the same files at its own mount path.
Without tubs the folder still runs with `docker compose up`, and the volume
is just local.

- **Where the files live.** The first instance to deploy a part with a
  shared volume becomes the project's home: tubd runs a store tub there,
  `<project>-s3` (one S3 bucket named after the project, its data on a disk
  of its own). Other instances reach it over the mesh through a small
  gateway tub, `<project>-s3gw`. tubd makes, joins and removes both; you
  never deploy them.
- **Two ways in.** Each volume is mounted (a full local cache, so the app
  sees ordinary files; another instance sees a new file within a couple of
  seconds). The services that mount a shared volume also get
  `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE=true`, and the same as
  `AWS_*`, for apps that speak S3. A volume is the folder of the bucket
  named after it (`uploads/`). S3_ENDPOINT answers over the mesh, so it
  works from the tub's main service (the one on the mesh).
- **The home must be up.** While the mesh head can't reach the store, a
  deploy that needs the files is refused with a message naming the home,
  and the alert `share.unreachable` fires.
- **Not for databases.** A database wants its own volume on its own
  instance; share uploads, media and exports.
- `shares`: each project's shared volumes here, where they live, and the
  parts that mount them. `shares delete <project> --confirm <project>`:
  on the home, deletes the store and every file in it; elsewhere, only the
  gateway. Refused while a part still mounts them.

Shared volumes need the mesh switched on, on a mesh head. A part's
existing local volume becomes the shared one on its next deploy; its old
files stay in `data/volumes/<name>`, so copy them in if you need them.
