# Agent summon: implementation plan

**Goal:** an agent can put a real card, or a short flow, in front of the owner.
**Spec:** docs/superpowers/specs/2026-12-28-agent-summon-design.md
**How:** built in one session, test first, then reviewed on the whole branch.

## Constraints

- Actions live in the registry; `docs/api.md` is regenerated (`npm run docs`).
- Text from an agent reaches the page only through `h()`.
- Popups follow DESIGN.md: a title, one line, one glowing button.
- Words people read are reviewed by GPT-6.3 Astra.

## Review focus

- Two dashboards open: answering in one closes the other.
- A reload or a trip to Cloudflare mid-flow: the flow resumes at the same step.
- The owner is typing, or has a popup open: nothing covers it.
- An agent is revoked while its request is open: the request goes.
- The agent asks for a card its access covers: refused, with the action named.

## Tasks

- [ ] 1. `tubd/src/summon.ts`: `Summons` (`create`, `pending`, `get`, `wait`, `answer`, `cancel`) and `readSteps`. Test: `tubd/test/summon.test.ts`.
- [ ] 2. `tubd/src/summon-cards.ts` (`CARDS`, `judge`) and `tubd/src/actions/catalog/ui.ts` (`ui.cards`, `ui.show`, `ui.request.get`, `ui.request.cancel`, `ui.requests`, `ui.request.answer`), wired in `main.ts`. Tested over HTTP and MCP in the same file.
- [ ] 3. `web/app.js`: `settingsSections(only, again)` out of `showSettings`, `tubCard(name, id)`, GitHub's code flow usable inside another popup.
- [ ] 4. `web/summon.js`: the popup, the bar and `#/ask/<id>`. Tests: `tubd/test/ui/summon.ts`, and new screens in `screens.ts`.
- [ ] 5. `shebang-tubs show`, the guide, MCP's instructions and DESIGN.md.
- [ ] 6. Review, full checks, testtub, before and after videos, merge.
