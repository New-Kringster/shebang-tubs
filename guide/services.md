# Shebang services: MQTT, TURN, email, the inbox and the mesh

For an owner-operated head, read `shebang-tubs guide relay`. A tub can use
`relay: [mqtt, turn]` without a Shebang account or beta access.

Services shebang hosts for tubs, on the owner's shebang account. tubd offers
them only once the owner turns them on and agrees. `shebang-tubs services`
says whether they did; if not, build without them or ask the owner. Agreeing
to the terms, or to new ones when they change, is the owner's to do in the
dashboard: never answer for them.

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

Set up a head in Settings > Mesh. On each participating instance, deploy the
tub, then run `mesh <tub> on` or use the switch in that tub’s settings.
This opts in only that tub. A project name, a public port and pairing a
worker with a controller all leave new tubs off the mesh.

- `mesh <tub>` shows its membership and mesh address. `mesh <tub> off` disconnects it.
- `api GET /v1/mesh` lists machines. Use the returned `dnsName` for a full name.
- `api PUT /v1/tubs/<tub>/mesh '{"on":true}'` also enables one tub.

Direct connections are unlimited. Traffic that has to go through shebang's
relay is limited to 10 Mbit/s per machine.

### Projects across instances

One app can run as several tubs, on this instance and on others joined to
the same mesh head: the part that needs the office network (a printer, a
door controller) at the office, the rest at home. Give every part the same
`project:` in its tub.yaml. Each part is still a plain tub of its own,
deployed, exported and backed up on its own.

After deploying both parts, run `mesh notes-db on` on the database instance
and `mesh notes-web on` on the web instance. Check `projects notes` on each.
Wait for both parts and test an actual request from one service to the other.
Joining can restart the main service. A recent handshake shows tunnel activity.
If the client cannot refresh DNS and rules, check its route to the head.

Use the service’s container port, for example `postgres://notes-db:5432/...`.
A Compose service with the same name takes precedence. If two parts share
a tub name across instances, neither gets the short alias until one is renamed.
The mesh uses the main `public` service or, for a private project part, the
first Compose service. That part needs no LAN port. Its mesh listener must
accept IPv4 even with `network: ipv6`. Use a dual-stack listener when it also
serves IPv6 neighbors. See `guide format`.

- `projects`: every project here, each part with where it runs and whether
  the mesh head hears from it.
- `projects <project>`: one of them, with any clashes.

Files that several parts need are yours to arrange: tubs doesn't copy or
mount them between instances. Keep them in one part and let the others
reach it by name over the mesh, for example through the app's own API or a
small S3 service in that part's compose.yaml.

This needs the mesh hub (shebang's, this instance's own head, or another
head it joined), not the tubs mesh.
