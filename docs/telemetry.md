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

Stage tubd.json, tubd.json.sig and tubd.tar.gz under /data/releases/VERSION on
Shebang Telemetry before publishing in Internal. Never put these files on a
GitHub release. Updates in parts, described below, use GitHub's latest release.
If that release lacks tubs.signed.json, instances have no list. For news only,
publish an announcement without a version. Each archive is for one platform and
must be no larger than 2 GiB compressed. The updater needs free space on disk
for temporary files.

Configure the external runner as in ops/example.json with dashboard enabled,
a fresh backup, enabled target hosts, the pinned public key and this value for
daemons.feeds.stable.

- https://telemetry.shebang.pro/v1/tubs/stable/tubd.json

Keep daemons.enabled false for manual installs. Run the existing tubs-ops
timer. It checks every five minutes. Telemetry polling is independent. Test
on a disposable Docker host with both local image tags available using
`node ops/upgrade-docker.mjs OLD_TAG NEW_TAG FEED_URL PUBLIC_KEY_FILE`.
The lab checks failed health verification, signed download, Docker load,
version change, repeat suppression and rollback.

## Publishing an update in parts

Each update on this repository's GitHub releases includes a signed list, `tubs.signed.json`, and one file for each part that changed. Keep using the steps above for the external updater until it is retired. Its files go to Shebang Telemetry only. All steps below are manual.

To publish a stable version, here 0.69.0:

1. Merge and push everything. Use two Linux machines, one amd64 and one arm64, both with Docker and Node 22.19 or later. Check out the same commit on both machines with no uncommitted changes. Keep the folders below outside the checkout.
2. On both machines, download the currently published list. Skip this step for the very first update.

   ```bash
   gh release download --repo New-Kringster/shebang-tubs --pattern tubs.signed.json --dir ../previous
   ```
3. Run the build on both machines. It runs the tests of tubd and the mesh and builds the parts that changed for each machine's architecture. Omit `--previous` for the very first update. `--parts dashboard,core` builds only the listed parts that changed and keeps the published versions of all other parts.

   ```bash
   node ops/build-update.mjs stable 0.69.0 ../build --previous ../previous/tubs.signed.json
   ```
4. Copy both `build` folders to the machine with the signing key, next to its own checkout of that commit. Name them `amd64` and `arm64`, then combine them. If only the dashboard or the addresses changed, one build is enough. Sign its folder.

   ```bash
   node ops/join-update.mjs ../update ../amd64 ../arm64
   ```
5. Sign the update. The command hashes and reopens every file before signing.

   ```bash
   node ops/sign-update.mjs ../update PATH_TO_KEY
   ```
6. Publish the update. Without the version, the command only shows what it would publish.

   ```bash
   node ops/publish-update.mjs ../update
   node ops/publish-update.mjs ../update 0.69.0
   ```

If publishing stops halfway, run the command again. It resumes from the draft. You can't publish a public version again. Use the next version number.

Run one publish at a time, on one machine. Before each upload, the command checks that the release is still a draft. It checks that no newer release has come out before it makes the release public and again before it moves the nightly list. A second publish can still get through between a check and the `gh` command that follows it. It could replace a file in a release that just went public or put an older version ahead of a newer one. If this happens, publish again with the next version number.

If the current release has no list, the command compares the update with the newest public release that has one. If no release in the channel has a list, nothing is published until you remove those releases or turn them into drafts. If only the `nightly` release lacks a list, publish the newest nightly again to restore it.

**What stays on Braven's machine:** the private stable key. Nobody else has it. Run `node ops/make-key.mjs stable FILE` once to create the key in a file only its owner can read. The command prints the public key for `tubd/src/parts/keys.ts`. Keep a copy of the private key offline. Never put the private file in the repository, on GitHub, on an instance or in a chat. Only `sign-update.mjs` reads it.

Follow the same steps for a nightly build, using `nightly` and its own key. In step 2, use `gh release download nightly`. A nightly lasts 14 days instead of 90. Use the same `--stamp YYYYMMDDHHMMSS` in UTC on both machines. Publish the nightly without specifying its version. After publishing, the command removes nightlies older than 14 days unless the current list still points to them.

Three files in `ops/` control the build:

- `needs.json`: specifies the oldest version of another part that a part works with, for example `{"gateway":{"core":"0.69.0"}}`. The build stops if this requirement is not met.
- `rebuild.json`: forces a part to rebuild even if its source hasn't changed, for example to use a fixed base image `{"head":"2027-01-04 node:22-alpine"}`. Change the line to rebuild the part again. Removing the line also counts as a change. The relay uses the core's image, so a line for `relay` also needs a line for `core`.
- `old-keys.json`: a channel's old key and the only list it can still open. Review changes to it as carefully as changes to `tubd/src/parts/keys.ts`. See below.

If `--parts` leaves out a changed gateway or head, the build names the files the new core no longer shares with it. The new core must work with the older gateway or head.

### Replacing a key

Instances trust only the public key their core was built with. The current list was signed with the old key. `ops/old-keys.json` lets the commands open that list alone. Enter the middle line of the old public key, the hash of the exact file (`sha256sum tubs.signed.json`) and whether the old key leaked. In the same commit, put the new public key in `tubd/src/parts/keys.ts`:

```json
{"nightly": {"key": "MIDDLE_LINE_OF_THE_OLD_PUBLIC_KEY", "sha256": "HASH_OF_THE_LAST_LIST", "leaked": true}}
```

`leaked` is required. Set it to `true` if anyone else could have had the key. The commands still check the signature and reject any other list signed with the old key. With `"leaked": true`, they use only the list's version. The next update must include a new build of every part. Review changes to `old-keys.json` as carefully as changes to `keys.ts`. Remove the entry after the next update.

**Nightly, after a leak.** Anyone with the key and access to the releases can replace a file, the list on `nightly` and the list on that version's release together. Comparing the copies proves nothing. Instances check every five minutes. Remove the list before you rebuild anything, in this order.

1. Stop the nightly job and cancel its runs. Delete its signing key from GitHub's secrets. Revoke every token and key that could change releases.
2. Save what's there now. You need it for steps 5, 6 and 9, and step 3 deletes it. If you start again later, use a new folder. These commands record every release, the time and hash of each file, and the list on `nightly`.

   ```bash
   mkdir ../leak
   gh release list --repo New-Kringster/shebang-tubs --limit 1000 --json tagName --jq '.[].tagName' | while read -r tag; do
     gh release view "$tag" --repo New-Kringster/shebang-tubs --json tagName,isDraft,isPrerelease,author,createdAt,publishedAt,assets >> ../leak/releases.json
   done
   gh release download nightly --repo New-Kringster/shebang-tubs --pattern tubs.signed.json --dir ../leak
   ```

   Note which nightlies you built. Note which came out or changed after the key could have leaked.
3. Delete `nightly`, every release with `-nightly.` in its tag, and every other release you didn't make. Include drafts. Never publish a draft you didn't make.

   ```bash
   gh release delete TAG --repo New-Kringster/shebang-tubs --yes --cleanup-tag
   gh release list --repo New-Kringster/shebang-tubs --limit 1000
   ```

   Even if the first command reports an error, use the second command to check. Continue when none of those releases appear on the list.
4. Check recent commits on `main` and the files in `.github/workflows`. A token that can change releases can often push commits too. Build only from commits you know.
5. Check the stable releases in `releases.json`. Stable instances reject a changed file because the stable key signed its hash. If a file changed, build a new stable version with every part, without `--previous`. Delete the changed release, then publish the new version.
6. Make a new key with `node ops/make-key.mjs nightly FILE`. Commit the new public key and the entry in `old-keys.json`. Include the hash of `../leak/tubs.signed.json` and `"leaked": true` in the entry. If `nightly` had no list, leave the entry out.
7. Build every part on both machines. Omit `--previous` and `--parts`. Join and sign with the new key.
8. List the releases again. If a nightly you didn't make is there, someone still has access: start again at step 1. If not, publish. If the command refuses because a release or list is already on GitHub, go back to step 3, whatever the message says. Then publish again. Never make a `nightly` draft public that you didn't make, even if the message suggests it.
9. Tell everyone with a nightly. Their instance still trusts the leaked key and rejects new nightlies. They must install the new nightly or a stable version by hand. Someone can swap a file and put it back. A release that looks right proves nothing. If an instance installed any nightly after the key could have leaked, someone else's code may have run there. Treat that machine as compromised. Replace the passwords and keys on it.
10. Give the nightly job the new key and start it again.

**Stable, planned.** Instances can update only if you sign the update that brings the new public key with the old key.

1. Make the new key. Commit the new public key and the entry in `old-keys.json` with the hash of the current list and `"leaked": false`. Build this version, here 0.70.0, from that commit.
2. Check out the preceding commit. From that checkout, sign and publish 0.70.0 with the old key. Only that checkout still accepts the old key.
3. Wait until your instances have 0.70.0. A new installation of 0.70.0 can't open its own list, so its sites and mesh wait for the next version.
4. Put the hash of the 0.70.0 list in `old-keys.json`. Build, sign and publish the next version as usual with the new key.

An instance that misses 0.70.0 refuses every later version. Update it by hand. If the stable key is lost or leaked, update every instance by hand. After a leak, set `"leaked": true` and build every part new. Never sign with a leaked key.
