# Building apps on shebang tubs

This instance: {{url}} (tubd {{version}}).

Use the shebang-tubs command line tool for everything. It holds your key;
never ask the owner for a key and never print one. Run it as `{{cli}}`;
wherever this guide writes `shebang-tubs <command>`, that is what it means.

```
{{cli}} login {{url}} --connect <code>   # once, with the code in the owner's text
{{cli}} rules                     # the owner's house rules (also below)
{{cli}} guide <topic>             # a topic below
{{cli}} help                      # every command
{{cli}} actions                   # everything you may do here
```

No connect code? `login {{url}} --no-wait` prints a link for the owner to approve.
Anything the dashboard does, you can do with `do <action>` or MCP, within your access (topic `commands`).

{{rules}}

## Every tub, before you deploy

A page or a few, its files and small functions: a site (topic `sites`).
From nothing? `shebang-tubs new` lists starters that already pass this list.

- [ ] One folder: `compose.yaml` that runs with plain `docker compose up`, and
      `tub.yaml` with `name`, the `public` service and its container port, and
      an `icon`.
- [ ] All state inside the folder: bind mounts like `./data/db`, or plain named
      volumes. No host paths, Docker socket, external or driver volumes.
- [ ] No hardcoded address, port or domain. Read `/run/tub/deployment.yaml`, or
      `TUB_PUBLIC_URL` with a default for running without shebang.
- [ ] Secrets come from `init` in tub.yaml: a command that writes `.env` with
      fresh values. Nothing secret in the code.
- [ ] Export and restore work: a database has an `export` service that dumps
      into `restore/`, and a `restore` service that loads it on first start.
- [ ] Sign-in with the shebang account (`auth: shebang`) needs an account page
      with at least sign-out and account deletion, named in tub.yaml as
      `account: /settings/account`; tubd refuses the deploy without it.
- [ ] The UI uses the owner's design system if they set one (topic `ui`),
      shows only states it has read, has placeholders while loading, works
      at 390 px wide, respects reduced motion, and puts data in as text.
- [ ] Deploy with `shebang-tubs deploy <folder> --wait` and read what it says;
      then `shebang-tubs browse <tub>` and fix what it lists.
- [ ] To put it online: `shebang-tubs domain <tub>` gives it its https address.

## Topics

| Topic | Read it before you work on |
|---|---|
| `sites` | a page and its files, with small functions: no compose.yaml |
| `accounts` | sign-in for the app's users, the shebang account frames and API |
| `services` | MQTT, TURN, webhook inbox, mesh projects (run `mesh <tub> on` on each part) |
| `data` | databases, volumes, export and restore, snapshots, disks |
| `ui` | the app's pages, and the owner's design system |
| `commands` | deploying, logs, addresses, limits, files, GitHub, access, MCP, the raw API |
| `format` | tub.yaml, IPv6 (listen on `::` with dual stack), deployment.yaml, widgets |

`shebang-tubs guide <topic>` or `GET {{url}}/v1/guide/<topic>` prints one.
Read a topic file before you work on that area.
