# Databases, data and export

A tub moves: to another domain, another machine, a friend's instance. What
makes that work is that everything it keeps is inside its folder, and its
export can be loaded somewhere else.

## Where state lives

- Bind mounts inside the folder, like `./data/db:/var/lib/postgresql/data`.
- Or plain named volumes. tubd keeps them in `data/volumes/<name>`, so they
  travel too.
- Refused: external volumes, volumes with a driver, the Docker socket, and
  host paths outside the folder. So are other files outside it that
  compose.yaml names (`include`, `extends`, `env_file`, `secrets`, `configs`,
  `build`), links that lead out of it, and services with `provider`.
- A deploy replaces everything but `data/`, `restore/` and `.env`, so
  anything that should last goes in the code or under `data/`.
- For newest-first lists, break timestamp ties with a sequence. With an
  increasing integer ID, use `ORDER BY created_at DESC, id DESC`. Check
  two entries written in the same second after reloading the page.

## Secrets

`init` in tub.yaml is a command run in the tub folder when the tub arrives
without a `.env`. It writes `.env` with fresh secrets (database passwords,
signing keys). compose.yaml reads them with `${NAME:?run with the tub's .env}`
so a missing one fails loudly. Credentials tubd gives (sign-in, services) are
added to the same `.env` on deploy.

## Export and restore

`shebang-tubs export <tub>` zips the code, `data/`, `restore/` and `.env`.
`--template` zips the code only, to share: a copy deployed from it starts
empty with its own secrets.

A database's live files don't copy safely while it runs, so a tub with one
does it in two parts:

- an `export` service with `profiles: [tub-export]` that dumps the database
  into `./restore` (tubd runs it on export, never otherwise);
- a `restore` service (`restart: "no"`) that loads `./restore` on first
  start, or the starting schema on a fresh tub, and never runs twice. The
  app `depends_on` it with `condition: service_completed_successfully`.

In tub.yaml:

```yaml
export:
  quiesce: [app]       # stopped while the dumps and files are copied, so they match
  exclude: [data/db]   # live files the zip carries another way (the dumps)
```

The notes example (`examples/notes` in the repository) and the `app`
starter (`shebang-tubs new app <folder>`) do all of this with Postgres.

## Moving a tub with its data

`deploy` carries code only: `data/`, `restore/` and `.env` stay where they
are, so a redeploy can never overwrite live data, and a new tub deployed
from a folder starts empty. To move a tub, or copy it, with its data:

```
shebang-tubs export notes                       # writes notes.tub.zip
shebang-tubs import notes.tub.zip --name notes2 --wait
```

`import` makes a new tub from the zip as it is (with `--url` for another
instance); its `restore` service loads the dumps on first start.

## Snapshots and history

- Snapshots of `data/` are taken before every deploy and on a schedule.
  Take one before anything risky: `snapshot <tub> --note "before migrating"`.
  `snapshots <tub>` lists them; `restore <tub> <id>` brings one back
  (`--code` restores the code it ran too).
- Off-site copies: `do offsite.set endpoint=<url> region=<r> bucket=<b>
  accessKeyId=<id> secretAccessKey=<secret> passphrase=<p> on=true` copies
  every snapshot to an S3-compatible bucket (S3, R2, B2, MinIO), encrypted
  with the passphrase; `do offsite.test` checks it and `do offsite.sync`
  copies the ones already taken. The owner keeps the passphrase somewhere
  else too: a copy can't be read without it. `do offsite.list` shows the
  copies; `do tub.offsite.pull name=<tub> id=<id>` fetches one back as a
  snapshot to restore. A copy that fails alerts.
- Every deploy, saved file and icon change is a version: `history <tub>`,
  and `revert <tub> <version>` (the data stays).

## Disks

Each new tub's `data/` is a disk of its own where the machine can: a btrfs
subvolume, or a sparse file that takes only what is written. `disk <tub>`
shows it, and `disk <tub> --max 500G` raises a sparse disk's maximum while it
runs. `data/` looks the same either way: nothing in a tub changes for it.
