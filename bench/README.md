# The benchmark: prompt to a public, working app

How far an agent gets from one request to an app anyone can open and use,
without a person stepping in. Run against tubs and against Coolify with the
same prompts, the same agent and the same closing words.

- **The agent:** Claude Code, headless, in a container (`agent/`) with no
  Docker socket and nothing of the host but its own folder.
- **What it is told:** what an owner would paste (for tubs, the dashboard's
  own "Connect an agent" text; for Coolify, its address and an API token),
  then the request from `prompts.ts`, then how to say it is done
  (`PUBLIC_URL:`) or stuck (`BLOCKED:`).
- **The owner's side** is played by `run.ts` and counted as touches: tubs'
  sign-in approval while the run goes, Coolify's token before it.
- **The score:** the prompt's own check, in a real browser against the
  address the agent reports (a guestbook entry survives a reload, a short link
  redirects, a chat message reaches a second browser, an upload is still in the
  gallery), plus time, cost, touches and frictions (commands against the
  target that failed and had to be got around).

## Running it

```
docker build -t tubs-bench-agent bench/agent
cd bench && npm install
BENCH_CLAUDE_TOKEN_FILE=<file with a claude setup-token token> \
  node run.ts --target tubs [--prompt guestbook] [--model sonnet] [--budget 5] [--minutes 40]
```

Results: `results/<run>.json` (committed). Transcripts and the check's
screenshot: `.runs/<run>/` (not committed). A failed check with a page that
looks right is reviewed by hand and recorded as such, never counted as a pass.
