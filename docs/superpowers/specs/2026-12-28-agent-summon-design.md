# Agents bring a card to the owner

Approved by Braven on 2026-12-28.

**Why.** When something needs the owner, such as signing in to GitHub, an agent
can only say where to find it. The owner should see the exact card at once,
without looking for it. Anything the agent can do itself, it does.

## What it does

- An agent names a card and gives a one-line reason (`ui.show`). The real card
  opens as a popup in the dashboard. Every Settings section and a tub's
  settings are cards.
- A flow is one popup with up to eight steps, one at a time: `card` and
  `secret`. (`choice`, `text` and `todo` went the same day: agents ask in their
  own chat. See the app setup design.)
- tubd refuses a card when the agent's own access covers what the card does,
  and names the actions to run. Two things get past that: access the agent
  doesn't have, and work only a person can finish (approving on GitHub, a
  credential only the owner holds) that is still to do.
- When an agent can do part of a card, it is refused unless `needs` names the
  action on that card it can't do.
- The owner hears of a request only when it reaches them. A refused one leaves
  no notice and no line in the activity.
- The popup opens by itself in an open dashboard within seconds. It waits in
  the bar at the top while the owner is typing, has another popup open, or
  closed this agent's last request within ten minutes.
- The agent gets a link (`#/ask/<id>`) to give the owner when no dashboard is
  open, and reads the result: `waiting`, `open`, `done`, `closed` or
  `expired`, with each step done or skipped.

## Limits

- An agent never supplies markup, field types of its own or a label for a
  password. The popup always names the agent. A `text` step that asks for a
  password or a code is refused.
- A `secret` goes from the popup to Shared keys. The result says only that it
  was saved. An agent allowed to see secrets can still read a tub's `.env`
  after the key reaches it, as before.
- A step's answer is written once, so two open dashboards can't overwrite each
  other. A `secret` never replaces a shared key that exists already.
- Only a signed-in owner can list or answer requests, even when agents have
  full access.
- One request at a time for each agent. Requests last 30 minutes and live in
  memory, so a restart of tubd forgets them.

## Approaches

1. **The real card in a popup (chosen).** Nothing to keep in step, and flows
   can mix cards with questions. Needs `showSettings` split so a card can be
   built alone.
2. Open Settings and highlight the card. Smaller, but it takes the owner off
   their page and can't run several steps.
3. Let agents send their own UI. Most freedom, and a misled agent could fake a
   sign-in.

## Not included

The phone app and Tubs Desktop's own screens. Desktop shows a machine's
dashboard, so the popup appears there when that machine is open.
