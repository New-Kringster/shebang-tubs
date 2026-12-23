# Shebang telemetry and announcements

Turning on Shebang services requires telemetry. With services off, an owner
can opt in separately in onboarding or Settings → Shebang services. This
standalone choice defaults to off and survives restarts. Turning services
off restores the standalone choice.

The owner-authenticated PUT to /v1/telemetry accepts `{"enabled":true}` or
`{"enabled":false}`. Disabling returns 409 while services are enabled.
`TUBD_TELEMETRY=off` blocks reporting at the server level in either mode.
When reporting is active, tubd sends one report per minute.

GET /v1/telemetry returns whether telemetry is required, the effective choice and reporting state,
last successful upload and feed timestamps in milliseconds, and the latest
release and announcements. The public feed refreshes on startup and every
15 minutes even when reporting is off. It sends no session or counters.
Setting `TUBD_SERVICES_URL=off` disables both. Feed items are informational.
Only the separate signed updater can apply a release.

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
