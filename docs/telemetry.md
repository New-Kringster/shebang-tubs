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
contributes nothing. Visits themselves are counted and kept on the owner's machine.

Tagged pages use the existing analytics counts. For untagged pages, traffic
analytics counts successful HTML GETs excluding detected bots. Traffic totals use hourly buckets and the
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

Each update on this repository's GitHub releases includes a signed list, `tubs.signed.json`, and one file for each part that changed. Keep using the steps above for the external updater until it is retired. Its files go to Shebang Telemetry only.

The `Update` workflow (`.github/workflows/update.yml`) builds updates on GitHub, always from `main`. Review changes to it as carefully as changes to `tubd/src/parts/keys.ts`.

### Nightly

The workflow runs every night at 18:23 UTC, 02:23 in Singapore. It builds the parts that changed since the last nightly. It runs the tests and the lab, then signs and publishes the update. It stops early when nothing changed. A nightly list lasts 14 days. When fewer than 7 days remain, the workflow publishes a fresh list with the same parts.

Run this command to start a nightly now. Add `-f parts=dashboard,core` if you want only some of the changed parts.

```bash
gh workflow run update.yml --repo New-Kringster/shebang-tubs -f channel=nightly
```

The workflow takes the version from `tubd/package.json`, increments the minor number and adds the run time. If a run fails, start a new one. GitHub disables the schedule after 60 days of inactivity in the repository. Turn it on again under Actions.

### Stable

The workflow builds a stable version and stops at a draft. Only you can sign and publish it. This example uses 0.69.0.

1. Merge everything into `main`, then start the build. Add `-f parts=dashboard,core` to build only those parts and keep the published versions of all others.

   ```bash
   gh workflow run update.yml --repo New-Kringster/shebang-tubs -f channel=stable -f version=0.69.0
   gh run list --repo New-Kringster/shebang-tubs --workflow update.yml --limit 5
   ```
2. After the run finishes, get the commit and the unsigned list's hash from the run log. Use the ID of the run you started.

   ```bash
   gh run view RUN_ID --repo New-Kringster/shebang-tubs --log | grep '^join.*tubs.json of 0.69.0'
   ```
3. Go to the machine with the stable key. Use a clean checkout. Make sure `../update` doesn't exist yet. Replace COMMIT and HASH with the values from step 2. The block stops at the first command that fails. If it does, don't sign. Delete `../update` before you run the block again. If you chose parts in step 1, add the same `--parts dashboard,core` to `check-update.mjs`.

   ```bash
   (
     set -euo pipefail
     git fetch origin
     git checkout --detach COMMIT
     gh release download v0.69.0 --repo New-Kringster/shebang-tubs --dir ../update
     echo "HASH  ../update/tubs.json" | sha256sum --check
     node ops/check-update.mjs ../update 0.69.0
     node ops/sign-update.mjs ../update PATH_TO_KEY
   )
   ```

   The hash confirms that the draft list matches the run's output. The signing command checks every other file against its hash in the list.
4. Publish the update. Without the version, the command only shows what it would publish.

   ```bash
   node ops/publish-update.mjs ../update
   node ops/publish-update.mjs ../update 0.69.0
   ```

If you don't want a draft, delete it on the website.

### By hand

Use this when GitHub Actions is down. Use two Linux machines, one amd64 and one arm64. Both need Docker, its buildx plugin and Node 22.19 or later. Use a clean checkout of the same commit on both. Keep the folders outside the checkout.

1. On both machines, download the published list and build. For the very first update, skip the download and omit `--previous`. `--parts dashboard,core` works as above.

   ```bash
   gh release download --repo New-Kringster/shebang-tubs --pattern tubs.signed.json --dir ../previous
   node ops/build-update.mjs stable 0.69.0 ../build --previous ../previous/tubs.signed.json
   ```
2. Copy both `build` folders to the machine with the key. Name them `amd64` and `arm64`.
3. Make sure `../update` doesn't exist yet. Then join, check and sign the update. This block also stops at the first command that fails. If it does, don't sign. Delete `../update` before you run the block again. If you chose parts in step 1, add the same `--parts` to `check-update.mjs`. If `gateway-clients.tar.gz` is not the same in both, the machines had different Go images. Get the digest with `docker buildx imagetools inspect golang:1.27-alpine`, then build again on both with `--go golang:1.27-alpine@sha256:DIGEST`. After signing, follow step 4 above to publish the update.

   ```bash
   (
     set -euo pipefail
     node ops/join-update.mjs ../update ../amd64 ../arm64
     node ops/check-update.mjs ../update 0.69.0
     node ops/sign-update.mjs ../update PATH_TO_KEY
   )
   ```

For a nightly, replace `stable` with `nightly`. Download with `gh release download nightly`. Use the same `--stamp YYYYMMDDHHMMSS` in UTC on both machines. `check-update.mjs` takes the full version, such as `0.70.0-nightly.20270104180000`. Publish without a version. GitHub holds the only copy of the nightly key, so this works only with a new key.

### Good to know

If publishing stops halfway, run the command again. It resumes from the draft. You can't publish a public version again. Use the next version number.

The workflow runs one update at a time for each channel. One more run can queue per channel. If you start another, GitHub cancels the queued run. Publish by hand on one machine at a time, one update at a time. Never publish by hand while the workflow runs. Before each upload, the command checks that the release is still a draft. Before making the release public, it checks for newer releases. It checks again before moving the nightly list. A second publish can still get through between a check and the `gh` command that follows it. It could replace a file in a release that just went public or put an older version ahead of a newer one. If this happens, publish again with the next version number.

If a file in `.github/workflows` changed on `main` after a run began, GitHub may refuse to create or publish the release. It returns error 403 or 404. Start a new run. The workflow can't get the required permission. If GitHub refuses when you publish a stable version yourself, run `gh auth refresh -h github.com -s workflow` and publish again.

If the current release has no list, the command compares the update with the newest public release that has one. If no release in the channel has a list, nothing is published until you remove those releases or turn them into drafts. If only the `nightly` release lacks a list, publish the newest nightly again to restore it.

**Keep the private stable key on Braven's machine.** Nobody else has it. Run `node ops/make-key.mjs stable FILE` once to create the key in a file only its owner can read. The command prints the public key for `tubd/src/parts/keys.ts`. Put it there as one string, with `\n` after each of its three lines. Keep a copy of the private key offline. Never put the private file in the repository, on GitHub, on an instance or in a chat. Only `sign-update.mjs` reads it.

**Keep the private nightly key on GitHub.** Store it as the secret `NIGHTLY_KEY` in the `nightly` environment. Only the `nightly` job in the `Update` workflow can read it, and only on `main`. Never save it as a repository secret. Every workflow on every branch can read repository secrets.

A stable list lasts 90 days. After publishing a nightly, the command removes nightlies older than 14 days unless the current list still points to them.

Three files in `ops/` control the build:

- `needs.json`: specifies the oldest version of another part that a part works with, for example `{"gateway":{"core":"0.69.0"}}`. The build stops if this requirement is not met.
- `rebuild.json`: forces a part to rebuild even if its source hasn't changed, for example to use a fixed base image `{"head":"2027-01-04 node:22-alpine"}`. Change the line to rebuild the part again. Removing the line also counts as a change. The relay uses the core's image, so a line for `relay` also needs a line for `core`. A line doesn't reach a relay that is already running: its owner is asked to restart it only when an update changes the relay's own files or the version of Node.
- `old-keys.json`: a channel's old key and the only list it can still open. Review changes to it as carefully as changes to `tubd/src/parts/keys.ts`. See below.

If `--parts` leaves out a changed gateway or head, the build names the files the new core no longer shares with it. The new core must work with the older gateway or head.

### Replacing a key

Instances trust only the public key their core was built with. The current list was signed with the old key. `ops/old-keys.json` lets the commands open that list alone. Hash the exact list file with `sha256sum tubs.signed.json`. Enter the middle line of the old public key, the hash and whether the old key leaked. In the same commit, put the new public key in `tubd/src/parts/keys.ts`:

```json
{"nightly": {"key": "MIDDLE_LINE_OF_THE_OLD_PUBLIC_KEY", "sha256": "HASH_OF_THE_LAST_LIST", "leaked": true}}
```

`leaked` is required. Set it to `true` if anyone else could have had the key. The commands still check the signature and reject any other list signed with the old key. With `"leaked": true`, they use only the list's version. The next update must include a new build of every part. Review changes to `old-keys.json` as carefully as changes to `keys.ts`. Remove the entry after the next update.

**Nightly, after a leak.** Anyone with the key and release access can replace a file and both lists at once. One list is on `nightly` and the other is on that version's release. Comparing the copies proves nothing. Instances check every five minutes. Remove the list before you rebuild anything. Follow these steps in order.

1. Stop the `Update` workflow. Cancel all unfinished runs of that workflow. Delete the secret `NIGHTLY_KEY`. The `nightly` job uses it to sign updates. Revoke every token and key that could change releases.

   ```bash
   gh workflow disable update.yml --repo New-Kringster/shebang-tubs
   gh run list --workflow update.yml --repo New-Kringster/shebang-tubs
   gh run cancel RUN_ID --repo New-Kringster/shebang-tubs
   gh secret delete NIGHTLY_KEY --env nightly --repo New-Kringster/shebang-tubs
   ```
2. Save the current release records. You need these records and the nightly list for steps 5, 6 and 9. In step 3 you delete the affected releases. These commands record every release, including drafts, and each file's time and hash. If `../leak` exists or anything can't be saved, they stop. If they stop, don't go on to step 3. Use a new folder or try again.

   ```bash
   (
     set -euo pipefail
     mkdir ../leak
     gh api --paginate 'repos/New-Kringster/shebang-tubs/releases?per_page=100' --jq '.[]' > ../leak/releases.json
     echo "Saved: $(wc -l < ../leak/releases.json)"
     echo "On GitHub: $(gh release list --repo New-Kringster/shebang-tubs --limit 1000 | wc -l)"
   )
   ```

   Go on only if both numbers are the same. Then save the list on `nightly`. If GitHub says the release or file is missing, `nightly` has no list. In that case, you can continue. After any other error, try again.

   ```bash
   gh release download nightly --repo New-Kringster/shebang-tubs --pattern tubs.signed.json --dir ../leak
   ```

   Note which nightlies you built. Note which came out or changed after the key could have leaked.
3. Delete `nightly`, every release with `-nightly.` in its tag, and every other release you didn't make. Include drafts. Never publish a draft you didn't make. If a draft has the same tag as a good release, delete the draft on the website. `gh` could delete the good release.

   ```bash
   gh release delete TAG --repo New-Kringster/shebang-tubs --yes --cleanup-tag
   gh release list --repo New-Kringster/shebang-tubs --limit 1000
   ```

   Even if the first command reports an error, use the second command to check. Continue when none of those releases appear on the list.
4. Check recent commits on `main` and the files in `.github/workflows`. A token that can change releases can often push commits too. Build only from commits you know.
5. Check each stable release. Compare each file's `digest` in `releases.json` with its `sha256` in the signed list. Run these commands to check the files.

   ```bash
   gh release download v0.69.0 --repo New-Kringster/shebang-tubs --dir ../leak/v0.69.0
   node ops/publish-update.mjs ../leak/v0.69.0
   ```

   If the output names that version and ends with `nothing was published`, every file matches what you signed. If the output says the list expired, compare the hashes yourself. Any other message means that a file changed. Stable instances reject a changed file because the stable key signed its hash. Delete that release. "Latest" points to an older version until a new one is out. Build the new stable version after step 6, never before. That ensures it includes the new nightly key. Build every part by hand, without `--previous`.
6. Make a new key with `node ops/make-key.mjs nightly FILE`. Commit the new public key and the entry in `old-keys.json`. Include the hash of `../leak/tubs.signed.json` and `"leaked": true` in the entry. If `nightly` had no list, leave the entry out.
7. Build every part by hand, on both machines. Omit `--previous` and `--parts`. Join and sign with the new key.
8. List the releases again. If you see a nightly you didn't make, start again at step 1. Someone still has access. If you see no such nightly, publish. If the command refuses because a release or list is already on GitHub, start again at step 1 unless you made that release. This applies whatever the message says. If it is yours, delete it and publish again. Never publish a `nightly` draft you didn't make, even if the message suggests it.
9. Warn everyone running a nightly. Their instance still trusts the leaked key and rejects new nightlies. They must install the new nightly or a stable version by hand. Someone can swap a file and put it back. A release that looks right proves nothing. If an instance installed any nightly after the key could have leaked, someone else's code may have run there. Treat that machine as compromised. Replace the passwords and keys on it.
10. Give the `nightly` job the new key. Restart the workflow, then delete the file.

    ```bash
    gh secret set NIGHTLY_KEY --env nightly --repo New-Kringster/shebang-tubs < FILE
    gh workflow enable update.yml --repo New-Kringster/shebang-tubs
    rm FILE
    ```

**Stable, planned.** Instances can update only if you use the old key to sign the update that includes the new public key.

1. Make the new key. Commit the new public key and the entry in `old-keys.json` with the hash of the current list and `"leaked": false`. Use the workflow to build this version (0.70.0 here) from that commit. Omit `-f parts`. Only a new core includes the new key.
2. Check the draft using the run's commit. Then check out the previous commit and sign with the old key. That commit is the last one that accepts the old key. Get the commit and the hash as in step 2 of "Stable". The block checks and signs the draft. It stops at the first command that fails. If it does, don't sign. Delete `../update` before you run the block again. After signing, publish from the same checkout, as in step 4 of "Stable".

   ```bash
   (
     set -euo pipefail
     git fetch origin
     git checkout --detach COMMIT
     gh release download v0.70.0 --repo New-Kringster/shebang-tubs --dir ../update
     echo "HASH  ../update/tubs.json" | sha256sum --check
     node ops/check-update.mjs ../update 0.70.0
     git checkout --detach COMMIT~1
     node ops/sign-update.mjs ../update PATH_TO_OLD_KEY
   )
   ```
3. Wait until your instances have 0.70.0. A new installation of 0.70.0 can't open its own list, so its sites and mesh wait for the next version.
4. Put the hash of the 0.70.0 list in `old-keys.json`. Build, sign and publish the next version as usual with the new key.

An instance that misses 0.70.0 refuses every later version. Update it by hand. If the stable key is lost or leaked, update every instance by hand. After a leak, set `"leaked": true` and rebuild every part. Never sign with a leaked key.
