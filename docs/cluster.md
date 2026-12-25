# Cluster operations in tubd 0.65 and CLI 0.54

Use the controller with an owner session or a full-access key. Upgrade participating workers to 0.65 first. Pair workers using the existing fleet commands. A worker control connection never enrolls an app in mesh.

## Place stateless replicas

```sh
tubs cluster plan web 1 512 1024
tubs cluster place web ./compose.yaml 2 1 512 1024
tubs cluster
tubs cluster status web
tubs cluster serve web 8080
```

The optional final three numbers are minimum idle CPU cores, available memory in MiB and free disk in MiB. They filter a live sample and do not reserve resources. Each eligible worker scores by its scarcest resource in units of one core, 512 MiB RAM and 1 GiB disk. Placement picks distinct workers, skips occupied names and waits for each deployment to settle. It records successful copies on disk. If a later copy fails, inspect the named worker and the pool before retrying. No automatic delete or overwrite occurs.

Each replica has independent local storage. Use this for interchangeable HTTP services. Do not replicate an embedded database, queue consumer with single-writer assumptions, scheduled job, or a bundle containing data that must remain unique.

The CLI serves HTTP on 127.0.0.1 while the command runs. Run it where the paired workers' mesh IPs and published app ports are reachable. An HTTPS-only worker URL does not imply a reachable mesh app port. Health comes from worker container states and Docker health checks. Configure application health checks in Compose. The proxy refreshes membership on demand every three seconds, skips unavailable and unhealthy replicas and distributes requests round-robin. It retries bodyless GET and HEAD on connection failure before headers arrive. Writes are never replayed. If no healthy route remains, the proxy returns 503. No app is automatically created elsewhere during a partition. The controller and proxy are single points of availability.

`tubs cluster forget web --confirm web` unregisters the pool. It leaves worker tubs and their data in place. Manage them through fleet. Unregister a pool before detaching one of its workers.

## Move a private tub

```sh
tubs cluster move notes SOURCE_WORKER_ID DESTINATION_WORKER_ID --confirm notes
```

Plan a maintenance window. Stop concurrent changes. Use a healthy private tub without external addresses, mesh, automatic deploys, linked auth providers, scheduled tasks, anonymous volumes, export hooks or excluded paths. Only portable tub contents travel, including data and .env. Host settings, snapshots, history and outside databases stay on the source. The normal upload limit of 4 GiB applies. The destination must be able to pull any referenced registry images.

The controller takes down source containers while retaining the tub folder and named volumes, transfers a temporary export over the paired connections, imports into an unused name and waits for health. The original stays stopped after success. If an error occurs before submission the controller attempts to restart the original. After submission the destination may already be writing. Inspect both workers before deciding which copy to run. Do not start the original until the destination is stopped and any newer writes are accounted for.

## Share small objects across replicas

`tubs cluster key assets --confirm assets` creates or rotates a collection key. Treat the returned token as a secret and distribute it only to the intended apps through their secret settings. Use HTTPS or the private encrypted mesh to reach the controller. No owner credential is required in the app.

Send the token as a Bearer credential to `/v1/shared/assets/KEY`. Keys contain 1–100 letters, digits, underscores or hyphens. GET returns bytes and an ETag. PUT with If-None-Match set to * creates a new object. To replace or delete, send PUT or DELETE with If-Match set to the exact ETag from GET. Re-read after a 412 conflict. Retry a 409 busy response. Each collection holds up to 256 objects of 1 MiB each. Objects are stored on the controller under .tubd/shared-objects. Back up this directory with the rest of the controller state.

`tubs cluster revoke assets --confirm assets` disables the key and keeps the objects. This is an application-level object API. It does not mount a shared filesystem or replicate controller storage.

## Back up and recover a cluster

Use a trusted CLI machine with space for all exports. Supply a long random passphrase in TUBS_BACKUP_SECRET through a secret manager. Keep a separate recoverable copy of the secret. Use encrypted transport to the controller. The CLI encrypts the inventory and individual payloads with AES-256-GCM and a key derived with scrypt. A backup includes secrets such as app environment files.

```sh
tubs cluster backup ./snapshot-01 --passphrase-env TUBS_BACKUP_SECRET
tubs cluster verify ./snapshot-01 --passphrase-env TUBS_BACKUP_SECRET
```

Choose a new directory each time. Pause writes and deployments when consistency matters. The controller inventories paired workers and local tubs, pool membership and controller shared objects. An unavailable worker fails the backup. Exports run sequentially, so there is no common snapshot time. Normal export hooks, exclusions and quiescing apply. Protect external databases, excluded data, registry images, controller configuration, accounts, pairing credentials, collection keys and mesh policies separately. Schedule runs and retention externally. Copy the complete directory off site and verify there. Verification authenticates every file offline. Test application recovery periodically on isolated infrastructure.

After losing the controller, provision a trusted replacement, configure owners and pair workers again. Fence old writers before restoring. Read the item numbers and original pool membership from verify. For example, if item 2 is an assets object and items 0 and 1 are web replicas, substitute actual worker IDs below.

```sh
tubs cluster restore ./snapshot-01 2 local --confirm assets --passphrase-env TUBS_BACKUP_SECRET
tubs cluster key assets --confirm assets
tubs cluster restore ./snapshot-01 0 WORKER_A --confirm web --passphrase-env TUBS_BACKUP_SECRET
tubs cluster restore ./snapshot-01 1 WORKER_B --confirm web --passphrase-env TUBS_BACKUP_SECRET
tubs cluster register web WORKER_A WORKER_B --confirm web
tubs cluster status web
```

Each restore authenticates the selected payload in a private temporary file before upload. Allow room for plaintext on the CLI machine. Use local for shared objects or a controller tub. Existing names and object keys are protected. Reuse surviving healthy replicas directly with register. Distribute rotated keys securely, check app data and health, and confirm mesh access is limited to jobs that need it before restoring traffic.

## Roll out application code

Run `tubs cluster roll web ./compose.yaml` with at least two healthy registered replicas. Configure meaningful health checks first. The controller removes one replica from proxy discovery, waits for the normal cache interval, rechecks remaining capacity and asks that worker to update. Long requests and clients connecting directly may still be interrupted. Use backward-compatible releases and database migrations.

On failure the rollout stops. The worker attempts to revert unhealthy code when the previous version is available and the deployment still matches. Check status and logs before retrying. Earlier successes stay deployed. Data and schema changes require separate recovery. Upgrade worker daemons and hosts separately.

## Inspect the fleet

Use `tubs cluster logs web` for replica logs, `tubs cluster metrics` for resource samples and `tubs cluster audit` for recent activity. Check each source for errors. These owner operations query live sources on demand. Use an external collector for historical trends, alerts and durable audit retention. Treat output as sensitive.

## Autonomous operations in tubd 0.66

The optional host runner in [ops](../ops/) works outside the controller container. It uses a Linux file lock to serialize runs. Run one scheduler for a controller, with a private state directory dedicated to that controller. Keep its machine and state available during daemon replacements. A daemon update can briefly interrupt the controller API. The runner has administrative privileges. Keep policies, service credentials, Docker contexts and state inaccessible to apps.

### Start with observation

Use Node 20.18+ or 22, Linux flock, 7z for drills, rclone for remote copies and Docker Compose V2 for daemon changes. Copy [example.json](../ops/example.json) to a private location. Set controller to an HTTPS origin or a loopback HTTP origin, id to the instance ID from GET /v1/fleet and state to a private absolute path. Keep all enabled fields false. Supply TUBS_OWNER_KEY through the environment using an existing full-access credential. A scoped key cannot run these owner actions. Keep scoped installations scoped unless you explicitly decide otherwise.

Run `node ops/tick.mjs /etc/tubs-ops/policy.json` once. Review health.html locally and inspect history.json in the state directory. Both contain private inventory. Each sample includes host CPU, memory and disk and per-tub CPU, memory, disk and network counters. Counters reset when containers are recreated. The dashboard keeps 288 samples, about a day at five-minute intervals. An optional TUBS_ALERT_URL accepts HTTPS JSON posts with a text field. Events include unhealthy services, missing hosts, capacity at 90 percent, failures and completed actions. Monitor the scheduler itself separately.

For unattended operation install the checkout under /opt/shebang-tubs, provision a dedicated tubs-ops user, provide /etc/tubs-ops/credentials as a root-only systemd environment file, and install both sample units from ops into /etc/systemd/system. Check the Node path, Docker permissions and rclone configuration for that user. Run systemctl daemon-reload and enable the timer with systemctl enable --now tubs-ops.timer. Stop the timer before manual maintenance and wait for any running service to finish. No timer is installed by the daemon.

### Backups

Set TUBS_BACKUP_SECRET and enable backup. The first run backs up immediately. everyHours sets the interval and keep counts successful local copies. Every run that creates a copy authenticates it. drillDays schedules a recovery drill through the restore code, testing the decrypted ZIPs with 7z without launching containers. Run application-level recovery tests separately. See the exclusions above, particularly instance credentials and external data. Back up daemon state separately before upgrading.

For S3 or another host, configure an rclone remote and add a remote field such as "vault:bucket/tubs" under backup. Uploads use immutable copies and a download check. Set retention on the remote independently. Failed checks never advance the success timestamp or prune older copies. The runner retries a pending upload from the same encrypted copy. Inspect a damaged pending copy before resetting its journal. Keep spare space for a full copy and temporary recovery files.

### Stateless pools

Enable only interchangeable services. Populate members from GET /v1/cluster/services, mapping each worker ID to the exact createdAt string. New identities require re-enrollment. Review and archive the previous NAME.policy.json before changing membership and set the new baseline version. Never enroll single writers, queues with unique consumers or stateful replicas. A missing worker stays registered and rejoins on healthy probes. Standby capacity must already be deployed. No disks are moved and no new mesh membership is requested.

Each run can change one replica per enabled pool. The cooldown defaults to ten minutes. An unreachable host can trigger waking an existing standby. A reachable unhealthy replica can be restarted with heal. Disabling a policy before an intentional stop prevents healing it. The scale thresholds use the mean app CPU percentage of one core. Balance can wake a less loaded standby before draining a busy host. Add worker IDs to maintenance to drain enrolled replicas. Wait for standby or an insufficient-capacity alert before taking a host offline. Remove IDs to make them eligible again. Unmanaged jobs require separate maintenance.

Limits use the existing worker quota format. Allow one spare above min when changing quotas. Container limits apply per service container. Use capped mode on compatible cgroup hosts for a whole-tub budget. To manage manually, POST /v1/cluster/manage/NAME/WORKER with createdAt, minimum and operation (wake, sleep, heal or quota with limits). A standby stays out of routing until a successful wake. Check the worker after any interrupted drain.

### Agent-managed projects

The controller assigns a set of **stateless** pools to each project once. Use the project name from tub.yaml. Assignment is explicit so an app cannot claim another project's privileges through its metadata. Mesh enrollment is unnecessary. Remove the assigned names from the top-level pools section. Add a projects section to the private runner configuration, for example

```json
{
  "projects": {
    "notes": {
      "file": "/etc/tubs-projects/notes.json",
      "pools": {
        "web": {
          "minimum": 2, "maxCpus": 2, "maxMemoryMiB": 1024,
          "current": "1.0.0",
          "publicKey": "/etc/tubs-ops/web.pub",
          "feeds": {
            "stable": "/srv/releases/stable/web.json",
            "nightly": "/srv/releases/nightly/web.json"
          }
        },
        "search": {}
      }
    }
  }
}
```

Give each project agent write access only to its own policy file. Keep the parent directory, grant, signing keys and scheduler state under administrator control. The runner needs read access. Avoid checkout paths writable by untrusted contributors. The controller accepts only known settings, pins the observed deployment identities on first use, and rejects ambiguous assignments. A pool without a trusted feed keeps manual releases. An agent cannot supply another origin, feed, key or backup destination. Configure remote on the grant if required, with a separate prefix per project.

The agent initializes the policy once, choosing healing explicitly. Use off for projects that must stay stopped after a failure. Omit the last argument for Stable (Beta).

```sh
node ops/project.mjs /etc/tubs-projects/notes.json notes on nightly
```

The next scheduled run discovers worker IDs and sets the default minimum to two replicas or the current count if smaller. Maximum is the current pool size. Scaling, balancing, daily encrypted backups, seven local copies and weekly recovery drills are enabled. Supply the backup secret before enabling the policy. Project backups include assigned replicas and pool membership. Shared objects, other workloads and the daemon upgrade backup stay under cluster administration. The project file can override any default for a named service. For example

```json
{
  "project": "notes",
  "defaults": {"heal": true, "channel": "stable", "window": [18,20], "alertPercent": 85},
  "services": {
    "web": {"channel":"nightly","limits":{"cpus":1,"memoryMiB":512},"min":2,"max":3},
    "search": {"heal":false,"updates":false,"scale":false,"balance":false}
  },
  "backup": {"enabled":true,"everyHours":12,"keep":14,"drillDays":7}
}
```

Other overrides include enabled, cooldownMinutes, high, low, memoryMiB for placement and maintenance as an array of assigned worker IDs. Healing controls both restarting unhealthy replicas and waking spares for failures. Explicit maintenance and changes to desired capacity can still wake spares. Set enabled to false to suspend replica changes. For replacements, inspect the new identities, archive project-NAME/enrollment.json and the affected NAME.policy.json, then let the runner enroll again. Use a new backup directory or resolve pending backups before changing project membership.

### Release feeds

Build from committed HEAD with Docker Compose. Run the nightly command in nightly CI against the next planned version and the stable command for approved releases. Each writes a new unsigned manifest and tags a local image. Nightly appends a UTC timestamp. The builder verifies the embedded version. Nothing is pushed automatically.

```sh
node ops/build-release.mjs stable 0.66.0 stable-spec.json
node ops/build-release.mjs nightly 0.66.1 nightly-spec.json
```

For distribution, push the image to the trusted registry and set image to its immutable registry digest before signing. Use feeds.stable and feeds.nightly for the two URLs or paths. The signer includes the channel and beta label. The runner rejects a mismatched feed even under the same signing key. Switching back to stable waits for a newer stable version.

Use a trusted release pipeline. Give the runner only the Ed25519 public key. Keep the private signing key on the publishing side. Each feed is one JSON document and a detached binary signature at the same path plus .sig. Use absolute local paths or HTTPS. Use separate stable and nightly feeds. The signature covers target, version, expiry and content identity. Example daemon release input follows.

```json
{"target":"tubd","channel":"stable","version":"0.66.1","expires":"2027-01-01T00:00:00Z","security":true,"image":"registry.example/tubd@sha256:REPLACE_WITH_64_HEX_DIGITS"}
```

For a GitHub release or Docker image update, have CI prepare a deployable Compose file with immutable image digests or a tub ZIP. Set target to the pool name, version to the app version and bundle to the artifact URL or absolute path. Sign the final artifact with the release tool. Publish the artifact, JSON and signature together. Use separate keys per feed when possible.

```sh
node ops/sign.mjs daemon-spec.json signing.pem tubd.json
node ops/sign.mjs app-spec.json signing.pem web.json ./compose.yaml
```

Set updates.current to the installed app version on first enrollment. Enable updates only for pools that should roll automatically. Keep other delivery systems disabled for those replicas. Signed bundles drive pool updates. Individual unpooled apps retain their existing GitHub deployment settings. The runner does not watch mutable registry tags. Standbys wake before rolling an app. Scaling can return them to standby afterward.

Stable (Beta) accepts numeric X.Y.Z releases. Nightly (Beta) accepts X.Y.Z-nightly.N releases, where N increases with each build. Both channels support an optional exact pin field. Migrate any old beta or pinned channel setting to one of these two names. UTC hour windows are start-inclusive and end-exclusive, including overnight. The default is 02–04 UTC. Security patch releases may start outside the window. Major upgrades always require approve set to the exact version. Downgrades are refused. A failed app version is recorded in NAME.policy.json. Inspect all replicas before clearing failed or publishing a newer fixed version.

### Daemon upgrades

Enable daemons and each managed host explicitly. Use an individual Docker context, exact Compose project, environment file and ordered Compose files for each. Paths refer to the runner machine. Remote Docker must receive the same absolute host bind paths as the original installation. Keep configurations identical except for the overriding image. Test on a disposable installation first. An air-gapped feed can use a preloaded full sha256 image ID.

A fresh encrypted backup is required. Workers go first, one daemon per run. All paired workers must report the target version before the controller changes. A pinned or excluded worker can therefore hold back the controller. Only the tubd service is recreated. The runner checks image, instance identity, health, package version and controller connectivity. Failed replacements attempt to restore the tagged previous image. Database migrations must be backward compatible. A pending journal triggers recovery on the next run, even if the release feed is down. Investigate blocked.json before retrying a failed release. Preserve rollback tags and the generated HOST-ID.compose.json override. Include this final override in subsequent manual Compose operations to keep the selected version.

## Settings → Updates in tubd 0.67

An owner can configure the controller and its enrolled workers from the dashboard. Preferences persist on the controller while the external updater is offline. Add `"dashboard": true` to the runner configuration as in [example.json](../ops/example.json). The runner must have an existing full-access key, trusted feeds and host configuration. Its next successful run publishes the available version, project choices and history. The dashboard marks the runner offline after 15 minutes without a report. Keep signing keys and Docker access on the runner.

The saved channel, automatic switch and UTC window override the runner defaults. Only specifically enabled hosts participate. Check for updates requests a signed feed check on the next tick. Update now requests that exact release outside the normal window. The runner still requires a recent encrypted cluster backup, connected workers, healthy pools and any configured major-version approval. Each run replaces at most one host, workers first. Changing the offered version invalidates the request. Cancelling clears a queued operation but cannot undo a replacement already under way.

Roll back pauses automatic daemon updates and restores the previous image of the most recently changed host. The runner verifies the running and retained image IDs before replacement. Leave the rollback tags intact. The operation does not revert application data. If the restored version predates these APIs, turn off dashboard integration on the runner and manage it from its host until the controller is upgraded again.

Project overrides affect the release channel of assigned pools with trusted feeds. Follow agent clears the override. Manual suppresses automatic releases for that pool. The dashboard cannot enable a disabled project or change its feed URL, key or backup destination. The last 20 updater events are retained in the private runner state.
