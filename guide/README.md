# Building apps on shebang tubs

You're using {{url}} (tubd {{version}}). In this guide, `shebang-tubs` means
`{{cli}}`. The CLI keeps your key. Never print it or ask the owner for it.

```
{{cli}} login {{url}} --connect <code>   # once, with the owner's code
{{cli}} status                          # confirm the instance and agent
{{cli}} guide <topic>                   # topics below
{{cli}} help                            # available commands
```

Without a code, `login {{url}} --no-wait` prints an approval link.
Use `rules` for the owner's rules and `actions` for your access through `do` or MCP.

{{rules}}

## Choose a starting point
- For a shared workspace use `new whiteboard <folder>`. See `guide ui` for temporary agent keys.

- Publish static pages through CDN & Functions. For small functions with persistent KV use `new form <folder> --name <tub>`.
  Read `guide sites`. Keep `wrangler.json`, customize who can read submissions and let Tubs generate Compose.
- For local files, a database or a background worker use Compose. `new app <folder> --name <tub>` includes Postgres.
  In `tub.yaml` put `name: notes`, `icon: rocket` and `public: { service: app, port: 3000 }` on separate lines.
  Use your name and a library icon or file. Have the web service accept IPv4 on that container port (usually `0.0.0.0`). Tubs assigns the host port.
- For a stateless Dockerfile or app, use `deploy <folder> --name <tub> --wait` without adding `tub.yaml`.
  This gives no persistent volume. If you supply `tub.yaml` outside a Workers site, include Compose.

## Before you deploy

- Mount stored files in Compose, e.g. `volumes: ["./data:/app/data"]` for writes to `/app/data`, or use a named volume.
  Files in the container can survive stop/start and vanish on redeploy. Test with disposable data. Avoid absolute host paths and the Docker socket.
- Read `/run/tub/deployment.yaml` or `TUB_PUBLIC_URL` for addresses. Include a default for running on its own.
- Use `init` to generate secrets. A normal deploy skips `.env`. For supplied secrets use `--add-env <file>` outside the project.
- Databases need an `export` service to dump into `restore/` and a `restore` service to load it on first start.
- With `auth: shebang`, name the account page in tub.yaml (`account: /settings/account`). Include sign-out and account deletion.
- Follow the owner's design system. Render data as text, show loading states, respect reduced motion and test at 390 px.

## Deploy and verify

1. Run `list` first. An existing name updates that tub. Deploy only the app folder with `deploy <folder> --wait`. Check `pwd` before using `.`.
   For updates, add `--revert-on-failure` to roll back unhealthy code. Check errors and `logs <tub>` before retrying.
2. Test the main task at the deployed URL. For pages run `browse <tub>` and try the interaction. For APIs test status codes and data.
   For newest-first SQL lists with increasing IDs, use `ORDER BY created_at DESC, id DESC`. Test rapid writes from another client.
3. When asked to put it online, run `domain <tub>` and verify its HTTPS address before sharing it.

## Topics
| Topic | Read it before you work on |
|---|---|
| `sites` | CDN uploads, stateless functions and Workers projects with KV |
| `accounts` | sign-in for the app's users, the shebang account frames and API |
| `services` | MQTT, TURN, webhook inbox, mesh projects (run `mesh <tub> on` on each part) |
| `relay` | Host a private fleet relay or connect a node |
| `data` | databases, volumes, export and restore, snapshots, disks |
| `ui` | the app's pages, and the owner's design system |
| `commands` | deploying, logs, addresses, limits, files, GitHub, access, MCP, the raw API |
| `format` | tub.yaml, IPv6 (listen on `::` with dual stack), deployment.yaml, widgets |

`shebang-tubs guide <topic>` or `GET {{url}}/v1/guide/<topic>` prints one.
Read a topic file before you work on that area.
