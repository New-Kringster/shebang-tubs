# shebang-tubs

The command line AI agents use to work with a shebang tubs instance (tubd, a
self-hosted app runner). The agent logs in once, the owner approves it in the
tubd dashboard, and from then on the agent runs commands without ever seeing
the key.

It needs Node 20 or later and has no dependencies.

## Log in

Every instance serves the copy that matches it, so run it from there:

```sh
npx -y https://tubs.example.com/cli.tgz login https://tubs.example.com
```

The dashboard's "Connect an agent" text names the exact version
(`/cli/<version>.tgz`); the tool then suggests commands the same way it was run.

The command prints a short code and a link, then waits:

```
  Code:  B C D F - G H J K
  Link:  https://tubs.example.com/#/approve/BCDF-GHJK

Send this link to the owner of Home tubs and wait for them to approve "agent@laptop". The code expires in 10 minutes.
Waiting for approval...
```

The agent sends the link to its owner. The owner opens it, checks the code
matches and approves. The command then finishes:

```
Logged in to Home tubs (https://tubs.example.com) as agent@laptop. Key tubs_9f3a2… saved to ~/.config/shebang-tubs/credentials.json.
```

If the owner declines, or the code expires (after `expires_in`, usually 10
minutes), the command stops with a message and exits 1.

Some agent tools only show a command's output once it ends. Then run
`login <url> --no-wait`, which prints the code and link and exits, send the
link, and run `login <url>` again: it carries on with the same code and waits
for the approval.

Options: `--name <name>` sets the name the owner sees (default
`user@hostname`). `--open` also opens the link in a browser on this machine;
by default nothing is opened, since agents usually run headless.

## Where the key lives

`$XDG_CONFIG_HOME/shebang-tubs/credentials.json`, which is
`~/.config/shebang-tubs/credentials.json` unless `XDG_CONFIG_HOME` is set.
The folder is mode 0700 and the file 0600, and the file is replaced in one
rename, so it is never half written. It can hold several instances; the last
one logged in to is the default, and `--url <url>` picks another.

The CLI never prints a key. `status` shows the first 10 characters.

Logging in again to the same instance revokes the key it replaces. `logout`
revokes the key on the instance and removes it from the file.

## Commands

Run any of these as `npx -y <instance>/cli/<version>.tgz <command>`. Every command
takes `--url <url>` to pick a saved instance. JSON answers print as indented
JSON on stdout; errors go to stderr with exit code 1, and usage mistakes exit 2.

| Command | What it does |
| --- | --- |
| `login <url> [--connect <code>] [--name n] [--no-wait] [--open] [--no-ssh]` | Signs in using the owner's connect code or requests approval and saves the agent key. Also sets up SSH between the owner's machines, unless `--no-ssh`. |
| `ssh` | The owner's other machines, and whether this agent may open each. |
| `ssh <machine> [command...]` | Opens a shell there, or runs a command, as the owner's account. Pipe files through it: `cat f \| … ssh mac 'cat > f'`. |
| `ssh setup [--port n]` | Rarely needed: SSH sets itself up at `login`, or after the first command from an agent that signed in earlier. Turns it back on after `ssh off`, or names another SSH port. |
| `ssh off` | Takes this machine's line out of `~/.ssh/authorized_keys` and keeps it out, so agents can't open this account. |
| `logout [url]` | Revokes the saved key on the instance and forgets it. |
| `status` or `whoami` | Shows the instance, the agent name and the key's first characters. Exits 1 when signed out. |
| `guide` | How tubs work, in markdown. Read it first. |
| `instance` | The instance's version, host address, port range and services. |
| `list` | Every tub and the state of its services. |
| `get <tub>` | One tub. |
| `health <tub> [--timeout s]` | Checks an existing tub without changing it. Prints the health result and exits 1 on failure or timeout. Defaults to 30 seconds. Test the URL separately. |
| `deploy <dir> [--name n] [--passphrase-env VAR] [--wait [--timeout s]] [--revert-on-failure]` | Uses `--name`, then `tub.yaml`, then a Workers site's `wrangler.json` or `wrangler.jsonc`. Use `--name` for a plain Compose project or a standalone Dockerfile. |
| `redeploy <tub> [--no-cache] [--wait] [--revert-on-failure]` | Rebuilds the current code and refreshes registry images. Keeps locally provisioned site images. |
| `new [<starter> <folder> [--name n]]` | Writes a starter, ready to deploy, into a new folder with the tub's name filled in: `page` (a one-page site), `form` (a site with a form whose entries a function keeps in KV), `app` (a web app with Postgres, export and restore wired). Alone, lists them. No instance or login needed. |
| `dev <dir> [--port 8787] [--host 127.0.0.1]` | Runs a local Workers site with automatic reload. npm fetches workerd on first use. Use `--port 0` for a free port and wait for the printed URL before testing. |
| `logs <tub> [--service s] [--tail n] [--follow]` | Recent logs, as text. `--follow` (`-f`) keeps printing new lines until Ctrl-C. |
| `start <tub> [--wait [--timeout s]]` | Starts a tub. |
| `stop <tub>` | Stops a tub. |
| `pause <tub>` | Freezes every process of the tub with its memory (`docker pause`). It keeps its port and addresses but answers nothing. |
| `resume <tub>` | Lets a paused tub carry on where it was, at once. |
| `stats [tub]` | CPU, memory and disk for the machine and every tub (or one), and what Docker keeps on disk. |
| `limits <tub> [off \| fair [--priority p] \| capped [--cpus n] [--memory s] [--memory-high s] [--memory-low s] [--pids n]]` | The tub's limits and usage, or sets them while it runs. Off: none (the default). Fair: caps nothing; under contention the tub gets its share of CPU and disk (`--priority low\|normal\|high`). Capped: a fixed box; `--memory-high` is a soft ceiling (slowed, not killed) and `--memory-low` a reservation. Sizes like `512M` or `2G`. |
| `disk <tub> [on \| off] [--max 500G]` | The tub's disk: a btrfs subvolume, a sparse disk of its own, or a plain folder, with what it holds and takes. `on` gives it a disk of its own and `off` a plain folder (the data is copied, with the tub stopped meanwhile); `--max` raises a sparse disk's maximum while it runs. |
| `images [prune]` | Images tubd can clean up: old builds of this instance's tubs and builds for tubs that are gone. `prune` removes them. Pulled images and anything a container uses are never touched. |
| `delete <tub> --confirm <tub>` | Deletes a tub and all its data. |
| `export <tub> [--template] [--offline] [--passphrase-env VAR] [-o file]` | Downloads the tub as a zip, to `./<tub>.tub.zip` or `./<tub>-template.tub.zip`. |
| `import <zip> [--name n] [--passphrase-env VAR] [--wait [--timeout s]]` | Makes a new tub from an export zip as it is, with its data, dumps and `.env` (`deploy` carries code only). The name defaults to the file's; an existing tub is refused. |
| `deployment <tub>` | The tub's per-deployment config on this instance. |
| `history <tub> [--limit n]` | The tub's code versions, newest first. |
| `revert <tub> <version>` | Puts an earlier code version back. The data stays, and a snapshot is taken first. |
| `snapshots <tub>` | The tub's data snapshots. |
| `snapshot <tub> [--note text]` | Takes a snapshot of the data now. |
| `restore <tub> <id> [--code]` | Puts a snapshot's data back; `--code` also puts back the code it ran. |
| `domain <tub> [label] [--domain d]` | Gives the tub a public address, `https://<label>.<domain>`. |
| `undomain <tub>` | Takes the tub's public addresses down. |
| `files <tub> [path]` | Lists one folder of the tub. |
| `cat <tub> <path>` | Prints one file of the tub. |
| `put-file <tub> <path> <localfile>` | Replaces a config file of the tub with a local file (`-` reads stdin). |
| `icon <tub> <name> [--color '#rrggbb']` | Sets the tub's icon from the icon library. A path to a PNG, SVG, JPEG, WebP or GIF uploads that image. |
| `github` | The GitHub connection. |
| `github repos [q]` | The owner's repositories. |
| `github create <name> [--public] [--description d]` | Creates a repository, private unless `--public`. |
| `source <tub> <owner/repo> [--branch b] [--dir d]` | Makes the tub follow a GitHub repository. |
| `unsource <tub>` | Stops following it. The tub keeps its code. |
| `check <tub> [--force]` | Asks GitHub now and deploys a new commit. |
| `services` | Shebang services (MQTT, TURN): whether they are connected and how tubs use them. |
| `auth-providers` | The sign-in providers tubs can use and how to wire each. |
| `activity` | Every change, by the owner or an agent, newest first. |
| `api <METHOD> <path> [json \| @file]` | Calls any API path with the saved key. |
| `help [command]` | Usage, or one command's usage. `<command> --help` works too. |

### Waiting for a deploy

`deploy --wait`, `redeploy --wait` and `start --wait` return once the tub
is up or has failed. Up means every service is
running, healthy where it has a health check, or a one-shot that finished
with 0, and stays so for a few seconds. Failed means a service fails its
health check, keeps restarting or exits with an error. The output is the
deploy's JSON with a `health` field: `{state: healthy | failed | timeout,
reason, service, logs}`, where `logs` holds the failed service's last
lines. The exit code is 1 unless it is healthy. `--timeout` is in seconds
(default 300). On a code update, `--revert-on-failure` also waits.
If Tubs restores the previous release, the failed update still exits 1.

### What deploy uploads

`deploy` zips the folder in memory and uploads it. It leaves out `data/`,
`restore/`, `images/`, `.env` and `deployment.yaml` at the top of the folder,
and `.git/` and `node_modules/` anywhere. Symlinks are skipped with a warning.
The CLI stops before upload if its sign-in directory would be included.
A `.tubignore` file in the folder can leave out more: one path prefix per
line, relative to the folder, with `#` comments. A zip over 1 GB is refused.

### Passphrases

Encrypted tubs need a passphrase for `deploy` and `export`. Put it in an
environment variable and pass that variable's name with `--passphrase-env`.
The CLI never reads a passphrase from the command line.

## Environment variables

| Variable | Use |
| --- | --- |
| `SHEBANG_TUBS_URL` | The instance to use. With `SHEBANG_TUBS_KEY` too, the credentials file is not read. Alone, it picks a saved instance. |
| `SHEBANG_TUBS_KEY` | The key to use instead of the saved one. |
| `XDG_CONFIG_HOME` | Where the credentials folder goes (default `~/.config`). |

## License

MIT
