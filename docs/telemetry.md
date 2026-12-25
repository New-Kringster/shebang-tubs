# Shebang telemetry and announcements

Telemetry is optional, with or without Shebang services. It starts on for a
new instance, and the owner can turn it off in onboarding or in Settings →
Shebang services at any time. Nothing is sent until setup is finished, so the
choice is on screen first. `setup/install.mjs`, which can skip the wizard,
prints it instead.

An instance set up before this default keeps what it was doing: a saved choice
always wins, and without one telemetry stays on only if the owner had agreed
to Shebang services. That is decided once, on the first start.

The owner-authenticated PUT to /v1/telemetry accepts `{"enabled":true}` or
`{"enabled":false}`. `TUBD_TELEMETRY=off` blocks reporting at the server level.
When reporting is active, tubd sends one report per minute.

GET /v1/telemetry returns the owner's choice (`enabled`), whether the server
blocks it (`blocked`), whether reports are going out (`reporting`), the last
successful upload and feed timestamps in milliseconds, and the latest
release and announcements. The public feed refreshes on startup and every
15 minutes even when reporting is off. It sends no session or counters.
Setting `TUBD_SERVICES_URL=off` disables both. Feed items are informational.
Only the separate signed updater can apply a release.

Shebang services keep records of their own, whatever this choice is. Section 8
of the terms (`tubd/web/services-terms.js`) lists them for owners:

- Shebang account: sign-ins in the identity service's audit table and sessions,
  and failed attempts in its log.
- Relayed traffic: connections and daily bytes for each tubs.dev address and
  port in frps, and bytes for each app in TURN.
- Shebang MESH: flows through the hub and attempts it denied, kept 7 days
  (`HUB_FLOW_DAYS`).

Change that section when a service starts or stops recording something.

Reports contain a random per-process token, whole hours since tubd started,
number of participating tubs, five-minute pageviews and live visitors,
and 24-hour pageviews, visitors and requests. No tub names, URLs, account
identifiers, addresses or browser identifiers appear in the payload.
Shebang receives only totals across tubs. A tub excluded from analytics
contributes nothing. Web analytics settings still govern local collection.

Tagged pages use the existing analytics counts. For untagged pages, traffic
analytics counts successful HTML GETs excluding detected bots. Hosted tags
use the traffic log for five-minute views, which are unavailable and reported
as zero if traffic logging is off. Traffic totals use hourly buckets and the
live log retains up to 5,000 recent requests per tub. Page visitor counts from
traffic start when the new version starts recording page visits. Visitors
are estimates summed per tub with daily salts. Someone visiting two tubs or
crossing midnight can count twice. No cross-site tracking is added.

## One-click installation

The overview shows unread announcements and release notes under Notifications.
Opening the list marks the current feed as read in that browser. A public post
alone shows View release. Update Now appears when the external updater offers
a verified eligible version. One click queues that version for the next tick.
The dashboard may disconnect during restart. Check Settings → Updates for
history and rollback. The runner checks the signed version again before work.

For a clean release checkout, use a protected Ed25519 signing key and an empty
output directory. Run under Bash with pipefail so a failed export stops signing.

```bash
set -euo pipefail
version=0.68.0
dist=$(mktemp -d)
node ops/build-release.mjs stable "$version" "$dist/spec.json"
image=$(node -p "require('$dist/spec.json').image")
docker image save "$image" | gzip -1 > "$dist/tubd.tar.gz"
node ops/sign.mjs "$dist/spec.json" "$SIGNING_KEY" "$dist/tubd.json" "$dist/tubd.tar.gz"
echo "$dist"
```

Upload only tubd.json, tubd.json.sig and tubd.tar.gz as public assets on the
latest stable GitHub release, or stage those three files under
/data/releases/VERSION on Shebang Telemetry before publishing in Internal.
Publish an announcement without a version for news only. Use the same signed
files on both hosts if mirroring. Archives are platform-specific and limited
to 2 GiB compressed. The updater needs free temporary disk space.

Configure the external runner as in ops/example.json with dashboard enabled,
a fresh backup, enabled target hosts, the pinned public key and one of these
values for daemons.feeds.stable (no automatic source switching).

- https://telemetry.shebang.pro/v1/tubs/stable/tubd.json
- https://github.com/New-Kringster/shebang-tubs/releases/latest/download/tubd.json

Keep daemons.enabled false for manual installs. Run the existing tubs-ops
timer. It checks every five minutes. Telemetry polling is independent. Test
on a disposable Docker host with both local image tags available using
`node ops/upgrade-docker.mjs OLD_TAG NEW_TAG FEED_URL PUBLIC_KEY_FILE`.
The lab checks failed health verification, signed download, Docker load,
version change, repeat suppression and rollback.
