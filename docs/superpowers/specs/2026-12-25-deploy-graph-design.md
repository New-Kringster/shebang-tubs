# Deploy graph

Approved by Braven on 2026-12-25. Look: [mockup](2026-12-25-deploy-graph-mockup.html).

## Why
Opening Deploys should answer "when was this deployed?" first and "from which branch?" second. Today the time is small grey text that turns into a date after a day, and previews sit in a separate list.

## Braven's decisions
- When it was deployed comes first: large, bold and relative ("10 mins ago").
- Branches are told apart by color, drawn like the git-flow picture Braven sent: solid dots, white lines, rounded splits and merges.
- Each dot is a deploy.
- The graph starts fading after three deploys.
- It has an HDR-like glow, and the version in production on main glows.
- Anything that isn't main is slightly dimmer, so the eye goes to main.
- Closed branches look like a shadow, and their text is barely readable until hovered.
- Hovering a row dims every other branch.
- The live dot wears a small slanted gold crown.
- Hovering an earlier build offers Revert, in red. Hovering a build newer than main's offers Publish.
- Popups are one short question, a Cancel with no border and the action's button, nothing else: Revert to "Add search"?

- Snapshots can be shown in the tree. They are hidden until a sliding switch at the top right, with a camera on its knob and no text, turns them on. It must not look like a button that takes a snapshot. Each is a camera in the tree and can be reverted to. Its text is either "Automatic snapshot" or "You made this snapshot".

- Astra (`gpt-6.3-astra`) writes the words on this screen: concise, short and straight to the point.

## Not in scope
A commit browser. Merging or creating branches on GitHub from Tubs. Starting copies of branches by itself.

## Approaches
1. **Each dot is a deploy. Chosen.** Every dot has a time, a log and a result, and tubs without GitHub get a graph too. A branch joins once it has been deployed.
2. Each dot is a commit. Rejected: most commits were never deployed, so the times get buried, and template tubs would have no graph.

## The screen
Everything below, unless listed above, is a proposal.

- **Heading:** the age of the live version, then Live, its branch and its message. A newer failure adds a red "The last deploy failed 5 mins ago". A running deploy adds "Deploying now".
- **Times** stay relative at any age ("18 days ago", "3 months ago") and update while the page is open. The exact date shows on hover and focus. This format is for this section only.
- **Rows** run newest first: dot, bold time, message, branch and state. Pressing a row opens its log, as now. The newest row of a running preview has Open.
- **Fade:** three rows unfaded, then three at 50%, 24% and 8%, lines included. "Show all N" shows everything unfaded. A row returns to full strength on hover or focus. There is no fade with three rows or fewer, or when the viewer asks for more contrast.
- **Main first:** rows, dots and the Not deployed list for other branches sit at 65% strength, on top of the fade, and their lines at 45%. Their buttons aren't dimmed, so they don't look disabled. Main's line is slightly thicker. Hover and focus bring a row to full strength, and more contrast turns the dimming off. A tub without GitHub is all main, so nothing dims.
- **Closed branches** (merged or closed) are shadows: a soft, blurred grey shape with no color, glow or crisp line, behind everything else, with grey text at 42% strength on top of the fade. Hover or keyboard focus brings the text and the branch's color back to full. When the viewer asks for more contrast, the text stays readable.
- **Revert:** a solid red button on hover, on any successful earlier main build. It uses the existing `tub.revert`: the code goes back, the data stays and a snapshot is taken first. It asks `Revert to "Add search"?` with Cancel and a red Revert.
- **Publish:** a white button on hover, on a branch's newest successful build when it is newer than the code that is live. After a revert, the main builds that were left behind offer Publish too. "Newer" compares when the live code was first deployed, so a revert doesn't hide a waiting preview.
- **Publish asks** `Publish "Tag filters in the sidebar"?` with Cancel and Publish. Both call `confirmDialog` with a title and a button and no `words`, in the plain style from the `plain-popups` branch. That style has no Cancel, so `confirmDialog` gains an option for one: plain grey text, no border or background, left of the action. Escape or a press outside still closes them. Build this after that branch is merged, or on top of it. An error shows in the popup only if it happens.
- **Snapshots:** the camera switch is off by default, slides, and lights mint when on, like the dashboard's other switches. It is remembered in that browser, is a `role="switch"` named "Snapshots", says "Show snapshots" or "Hide snapshots" on hover, and is hidden for a tub that keeps no data. Each snapshot is a small camera on main's line, in time order, in a shorter and quieter row with only its age and one of the two texts. "You made this snapshot" is for one the owner took by hand (`reason: manual`, `by: owner`). Everything else, including one an agent took, says "Automatic snapshot". Size, reason and note stay in the Snapshots section. The cameras have no glow and no branch color. Lines stop short of every dot and camera through a mask, never a filled shape behind it, so nothing shows when a row lights up on hover. The fade still counts builds, so a snapshot fades with the build above it.
- **Reverting to a snapshot** puts back the data, `.env` and the code that ran with it, so the app is as it was at that moment. The popup says `Revert app and data to 3 hours ago?`, since this one replaces data. A snapshot with no recorded code says `Revert data to 3 hours ago?` and restores data only. A safety snapshot is taken first, as now, so it can be undone.
- **The Snapshots section stays** for taking, downloading, deleting, data-only restores, retention and off-site copies.
- **No button** on the live build, failed or running builds, older builds of a branch, and closed branches.
- **Without a mouse:** both buttons show on keyboard focus, and are in the log that opens when a row is pressed, for phones.
- **Branch focus:** hovering or focusing a row lights its branch's line and that row's dot fully, and drops every other branch to 22% of its usual strength: dots, lines, rows, buttons and the Not deployed list. That includes main and its crown. A snapshot counts as main. The heading never dims. It eases over 180 ms, or at once with reduced motion, and goes back when the pointer leaves the graph.
- **Crown:** on the live dot only, in every tub. It is decoration, hidden from screen readers, since the word Live already says it. The line above the dot stops short of it. It moves to the new live dot after a deploy, revert or publish.
- **Colors:** the followed branch is always cyan. Others take a color from their name, moving to the next free one if it is in use. Red is only for failures. The branch name is always written too.
- **Glow:** follows the "Light" rules in `tide.css`: a hot core and a halo in the branch's color. Production has a white core, the widest halo and a slow pulse, and its time glows. If production is below the visible rows, the heading still shows it. No pulse with reduced motion and no halo with more contrast. This is a CSS glow, not true HDR brightness.
- **Failed:** a hollow dot in the branch's color with a red cross and the word Failed.
- **Not deployed:** branches with commits the followed branch lacks, latest change first, five shown and the rest behind a button. Each has a hollow dot, when it changed, and Preview.
- **Preview settings** (Check now, Fill, on and off) move into one menu at the top right, beside the camera switch.
- **Without GitHub:** the heading and one line of dots, with no branch names.
- **Phone:** time, message and branch stack beside narrower lanes. Past six lanes, older closed branches share a lane.

## Behind it
- **Deploy records** (`deploy-log.ts`) gain optional `git: { branch, sha, at }`, and for a preview `base: { sha, at }`, the commit where the branch left the followed one. Old records without them still draw: the tub's own on the main line, a running preview's on its known branch.
- **Split point:** the main deploy of `base.sha`, or else the newest main deploy with a commit no later than `base.at`, or else the bottom of the graph.
- **Merge point:** the first successful main deploy after the merge. Until there is one, the branch stays open-ended and says Merged. A pull request closed without merging just ends and says Closed.
- **Keeping history:** `removeOne` deletes a preview's records today. They move under the parent's records instead, with how it ended and when. The last 10 ended branches are kept, 20 deploys each. Deleting the parent deletes them. Previews removed before this ships can't be recovered.
- **A first preview that fails** never becomes a tub, but its log exists under the preview's name. The graph finds it through the parent's `previewFailed`.
- **Previewing a branch:** `PreviewOf.pr` becomes optional, and every reader of it handles a branch. The copy is named `<tub>-<branch>`, shortened with a short hash so it fits and never clashes. It gets the same empty data, `.env.preview`, address and seed command as a pull request preview, and updates with new commits. It goes when stopped from its row's menu, or when the branch is merged or deleted. When the branch gets a pull request preview, that one takes over on the same lane.
- **Only branches in the followed repository** can be previewed this way. Forks keep today's rule.
- **Publishing a branch:** a new action, `tub.publish` (POST, apps group, like `tub.revert`), takes the id of the build the owner pressed, which names its branch and commit, and the version that was live when the page was drawn. tubd takes that commit's files from the preview's own history, or from GitHub if they are gone, and deploys them to the production tub through `deployStaged`, with its own `.env`, data and addresses, never the preview's. It refuses if that build failed, or if the live version changed since the page was drawn. A fork's build has no Publish button on the graph, since the popup has no room to say whose code it is.
- **GitHub is not changed by Publish.** `source.sha` stays at main's tip, as with a revert, so the next push to main deploys and replaces the published build unless the branch was merged. The new main dot gets a line from the branch, and the heading says "Published from tag-filters, until the next push to main", with the pull request linked. That is where this is explained, not in the popup.
- **After Publish or Revert** the tub's own `onFailure` choice applies, and a failure shows in the heading.
- **API:** `tub.deploy.graph` (GET `/v1/tubs/:name/deploy-graph`, read) returns branches, deploys and split and merge points. `tub.branches` (GET, read) returns the undeployed ones, asked from GitHub at most once a minute. `tub.branch.preview` and `tub.branch.preview.stop` are in the builds group. `tub.deploys` and `tub.previews` keep working.
- **Snapshots** need nothing new: the list is `tub.snapshots`, asked for only while the camera switch is on, and reverting is `tub.snapshot.restore` with `code: true` when the snapshot has a `code`. Previews take no snapshots, so all of them belong to main's line. A restore that changes the code is already logged as a deploy and becomes the live dot; a data-only one shows as its safety snapshot. As with other reverts, the next push to main deploys as usual.
- **GitHub unreachable:** the graph still draws from saved records. Only the Not deployed list says it could not be loaded.

## Checks
- Unit tests: lanes, splits, merges, colors and ages; history kept after a preview goes; old records; snapshots placed between builds, before the first and after the last; branch names that are long or clash.
- `node test/github-docker.ts` covers previewing, updating, merging and stopping a branch, publishing one, a push to main after a publish or revert, and refusing a stale or failed build.
- `npm test`, `npm run typecheck`, and the CLI tests if its commands change.
- Shots on desktop and phone: with GitHub, expanded, hovering Revert and Publish, all three questions, snapshots on, failed, deploying, empty, and a template tub. Update `DESIGN.md`, `docs/api.md` and the guide.
- Goes to `testtub` first. Braven's own instance is updated only when asked.
