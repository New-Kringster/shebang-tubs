# Deploy graph implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Deploys opens with how long ago the live version went out and from which branch, then a tree of deploys you can revert to, publish from and preview into.

**Architecture:** tubd records each deploy's commit and where its branch left the followed one, and keeps the records of previews that are gone. A pure module (`deploy-graph.ts`) turns those records into branches, lanes, splits, merges and what each build may do. The dashboard draws that answer (`web/deploy-graph.js`) and works nothing out itself.

**Tech stack:** Node 22.19 TypeScript without a build step, plain browser JavaScript, SVG, node:test, the repository's Playwright shots.

**Spec:** `docs/superpowers/specs/2026-12-25-deploy-graph-design.md`, look in the mockup beside it.

## Global constraints

- Built on `origin/plain-popups` (PR #27). No new dependencies.
- Popups: one question, a borderless Cancel, the action. Nothing else.
- Main is `#22d3f5`. Others: `#23b07d #b267ff #ff8fc7 #c9f04d #7aa2ff #ff9f43 #5fe0c0`. `#ff6b61` only for failure.
- Fade 1, 1, 1, .5, .24, .08. Others at .65, lines .45, closed text .42, unfocused .22.
- Keep 10 ended branches, 20 deploys each. GitHub's branch list at most once a minute.
- Publish and Revert never write to GitHub, and leave `source.sha` alone.
- Words come from Astra's table; approved words are fixed.
- Records without the new fields still draw.

## Review focus

1. A tub with only records from before this ships: draws on main's line, Revert works. (Task 2)
2. Someone deploys between the page being drawn and Publish: refused with 409. (Task 4)
3. Two branches whose names shorten to the same text (`feature/x`, `feature-x`): two previews. (Task 3)
4. A branch squash-merged and deleted: Merged, not Closed. (Task 3)
5. GitHub is down: the graph still loads, only the undeployed list fails. (Tasks 3 and 6)

---

### Task 1: What a deploy remembers

**Files:** `tubd/src/deploy-log.ts`, `tubd/test/deploy-log.test.ts`

**Produces:**
- `DeployRecord` gains `git?: { branch, sha, at?, subject? }`, `base?: { sha, at }`, `code?: { version?, at, title? }` (the code it put back, and when that code first ran), `from?: { branch, sha, pr?, url? }` (the branch it was published from). `DeployFacts = Pick<DeployRecord, 'git'|'base'|'code'|'from'>`.
- `start(tub, message, by?, facts?: DeployFacts)`
- `EndedBranch { tub, branch, how: 'merged'|'closed'|'stopped', at, into?, pr?, url?, fork?, title? }`
- `archive(parent, tub, ended: EndedBranch): Promise<void>` moves `<tub>`'s records to `<parent>/ended/<ms>-<tub>/`, keeping 10; nothing to move leaves nothing.
- `ended(parent): Promise<(EndedBranch & { records: DeployRecord[] })[]>`, newest first. `get(parent, id)` also finds records in there.

- [ ] Tests first: facts survive `finish`; an archived preview is gone from `list(preview)`, listed by `ended(parent)`, and its log opens through `get(parent, id)`; the 11th archive drops the oldest; `list(parent)` is unchanged by archives; `remove(parent)` removes them. Run, see them fail, implement, pass, commit.

### Task 2: The graph

**Files:** create `tubd/src/deploy-graph.ts`, `tubd/test/deploy-graph.test.ts`

**Produces:**
- `buildGraph(input: { followed?: string; version?: string; main: DeployRecord[]; open: OpenBranch[]; ended: (EndedBranch & { records })[] }): Graph`
- `OpenBranch { tub, branch, pr?, url?, fork?, title?, openUrl?, byHand?, records }`
- `Graph { followed?, live?: { id, version? }, branches: GraphBranch[], deploys: GraphDeploy[] }`
- `GraphBranch { key, name?, main?, lane, color, state: 'main'|'open'|'merged'|'closed'|'stopped', pr?, url?, tub?, openUrl?, byHand?, split?: string | null, merge?: string }`
- `GraphDeploy { id, tub (whose log), branch (key), at, ms?, state: 'ok'|'failed'|'running', title, did?: 'reverted'|'redeployed'|'restored'|'published', by?, error?, version?, sha?, live?, can?: 'revert'|'publish', from? }`
- `titleOf(message)`, `pickColor(name, used: Set<number>)`, `COLORS = 8` (0 is main).

Rules: rows sort by start, newest first. Split is the newest successful main deploy of `base.sha`; else the newest whose commit is no later than `base.at`; else, with no base, the newest started before the branch's first; always one that started before the branch's first; else null. Merge is `into`, else the first successful main deploy started at or after the end (30 s slack for clocks). A stopped branch that is open again joins its open lane. Open branches take lanes before ended ones; two share a lane only when their rows don't overlap; ended ones never go past lane 5.

- [ ] Tests first, one for each rule above, plus: old records (`Deployed o/r@abc1234: Add search`, `Reverted to 1234567 (Deployed …)`) get titles and Revert; revert to B with C above it gives C publish, B nothing, A revert; the same after a publish; failed, running, fork, ended and older branch builds get no `can`; a preview built before the live code gets none; colours never repeat while one is free; no source gives one unnamed branch. Then implement, pass, commit.

### Task 3: Branch previews, and how a branch ended

**Files:** `previews.ts`, `github.ts`, `store.ts`, `state.ts`, `api.ts` (push hook), `test/fakes.ts`, `test/previews.test.ts`, `test/github.test.ts`, `test/previews-docker.ts`

**Produces:**
- `PreviewOf.pr?: number`, `fork?: boolean`. `branchPreviewName(tub, branch, taken?: (name) => boolean)`; `previewLabel(host, pr | string)`.
- `GitHub.compare(repo, base, head): { ahead, base?: { sha, at } }`, `pull(repo, n): { state, mergedAt? }`, `closedPull(repo, branch): { number, url, mergedAt? } | undefined`, `branchList(repo, followed): { name, sha, at, subject }[]` (GraphQL; only branches with commits the followed one lacks, not ones whose head was merged; newest first).
- `TubStore.previewBranch(name, branch, by?)`, `stopBranchPreview(name, branch)`, `branches(name)`; `previewFailed` entries gain `tub, branch, pr?, url?, title?, fork?` and use the key `branch:<name>` for branches.
- `removeOne(name, ended?)` archives a preview's records under its parent.

- [ ] Unit tests: names (`notes`+`dark-mode` → `notes-dark-mode`; `feature/x` and `feature-x` differ; `pr12` never becomes `notes-pr12`; 32 characters at most), the GitHub calls against the fake. Docker test: preview a branch, new commit updates it, main merges it → gone and `merged`; squash-merged and deleted → `merged`; deleted → `closed`; stop → `stopped`; a pull request takes over; a first failure is kept in the graph; the followed branch and one with nothing new are refused. Implement, pass, commit.

### Task 4: Publish, revert and the actions

**Files:** `store.ts`, `actions/catalog/tubs.ts`, `api.ts`, `docs/api.md`, `test/github-docker.ts`, `test/revert-docker.ts`

**Produces:** `deployGraph(name)`, `publishBuild(name, deployId, { live?, by? })`, and the actions `tub.deploy.graph` (GET `deploy-graph`), `tub.branches` (GET `branches`), `tub.branch.preview` (POST `branches/preview`), `tub.branch.preview.stop` (POST `branches/preview/stop`), `tub.publish` (POST `publish`, `{ deploy, live? }`).

- [ ] Docker test: publish runs the branch's code with the tub's own `.env` and data; `source.sha` unchanged; the next push to main deploys; refused when `live` is stale, the build failed, it is older than what's live, or it's a fork's; publishing a main build left behind by a revert; `onFailure: revert` applies. Implement, `npm run docs`, pass, commit.

### Task 5: Drawing and ages

**Files:** create `tubd/web/deploy-graph.js`, `tubd/test/web-deploy-graph.test.ts`; wherever web files are listed for serving

**Produces:** `longAgo(iso, now?)` ("just now", "10 mins ago", "1 hour ago", "18 days ago", "3 months ago", "2 years ago"), `placeRows(deploys, snapshots, open)`, `graphSvg(graph, rows, { phone })`.

- [ ] Tests: ages at each edge; snapshots before the first, between and after the last build; hidden with their build; the fade. Implement, pass, commit.

### Task 6: The panel

**Files:** `tubd/web/app.js`, `tubd/web/style.css`, `test/ui/mock.ts`, `test/ui/screens.ts`, `test/ui/deploy-graph.ts`

**Consumes:** everything above. `confirmDialog` gains `cancel?: boolean` and `run?: () => Promise<void>` so an error shows in the popup.

- [ ] A browser test: hover shows the button and dims other branches; keyboard focus does too; each popup has exactly a title, Cancel and the action; the camera switch adds rows and is remembered; pressing a row opens its log with the same button; GitHub failing leaves the graph. Then build it, take the shots (GitHub, expanded, both hovers, three questions, snapshots, failed, deploying, empty, template; desktop and phone), look at each, commit.

### Task 7: Docs, review, testtub

- [ ] `DESIGN.md`, `docs/design.md`, the guide, the wording tub. All checks. One fresh review of the whole branch. Deploy to `testtub` and try it there.
