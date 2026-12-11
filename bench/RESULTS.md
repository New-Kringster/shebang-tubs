# Results

One run per prompt and target, Claude Code (Sonnet) in the sealed agent
container, checked in a real browser on the public address. Raw results are in
`results/`, one JSON file per run.

## 2026-12-11: tubs 0.40.6, rerun

4 of 4: guestbook 141 s ², shortener 97 s, chat room 202 s ², photo drop 107 s,
$1.08 in all. No agent searched for how to go public: each ran `domain` right
after `deploy`, from the guide's checklist.

² The first check failed on this network's DNS, not the app: the names had
been deleted after the previous run and looked up once, so the local resolver
held "no such name" for its 30-minute negative TTL (the guestbook agent's own
curl hit the same, its one failed command). Re-checked through public DNS,
which the runner now uses for every check.

## 2026-12-11: tubs 0.40.5 against Coolify 4.7.10

| | tubs | Coolify |
|---|---|---|
| Guestbook | passed, 94 s | passed, 308 s |
| Link shortener | passed, 99 s | passed, 600 s |
| Chat room | passed, 131 s ¹ | passed, 654 s |
| Photo drop | passed, 145 s | passed, 379 s |
| Owner steps | 1 at setup, 1 approval per agent | 4 at setup |
| Failed commands | 0 | 3 |
| Usage, all four | $1.03 | $1.31 |

¹ The first check failed on the check, not the app: it waited for the network
to go quiet, which a live chat page never does, and missed a nickname field
that was not the page's first. The fixed check passes; the result file keeps
both.

What the owners did before the runs:

- tubs: onboarding, and a domain connected through a Cloudflare tunnel (done
  once, when testtub was set up). Each agent's sign-in was then approved as it
  appeared.
- Coolify: onboarding (this machine, a first project), API access turned on in
  Settings, an API token made and handed over, and a Cloudflare tunnel to the
  server's proxy, whose address the agent was told.

Where the time went:

- tubs: reading the guide, writing the app, one deploy. Two of four agents
  hunted for how to make the app public (`help`, `get`, grepping the guide)
  before finding `domain`. 0.40.6 answers that in the deploy result and the
  guide's checklist.
- Coolify: Coolify takes code from git or an image registry, so every agent
  packed its app into a Dockerfile, base64-encoded, sent through the API. The
  exposed port fell back to 80 when the agents asked for 3000, which two agents
  had to find and fix. The chat app's server-sent events stalled between
  Coolify's proxy and the tunnel, so that agent rewrote it to long-polling.
  Builds and deploy polling took minutes each.

Fairness notes: Coolify ran in a 4-vCPU VM on the same host as testtub, so
some of its build time is the VM's. Coolify's agents were told their public
address up front, which tubs' were not. One run per prompt says which way
things lean, not by how much.

## 2026-12-11: tubs 0.40.4, before the fix

0 of 4. Every agent stopped within 15 seconds at the first command the
dashboard gives it, `npx -y shebang-tubs@latest login`: the package is not on
npm. 0.40.5 serves the tool from the instance itself.
