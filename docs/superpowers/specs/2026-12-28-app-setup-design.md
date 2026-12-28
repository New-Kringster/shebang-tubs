# Apps set up on first launch

Approved by Braven on 2026-12-28, with one change to agent requests: "questions
should be handled by the harness, i dont want users to need to login to tubs to
answer questions, tubs is only for inputing settings and stuff, the app setup
does not need this limitation".

**Why.** Apps will be published for other people to install. An app that needs
a key or a decision should ask for it on first launch, in the same popup agents
use, not fail to start or show a list of variable names.

## Agents ask in their own chat

`ui.show` keeps two kinds of step: `card` and `secret`. `choice`, `text` and
`todo` are refused, and the refusal says to ask in the agent's own chat.

## Setup

- `tub.yaml` gains `setup`: up to 12 steps, one at a time. `choice`, `text` and
  `secret` name the .env `key` they fill. `todo` is something done elsewhere.
  `card` is one of `github`, `services` or `tub-addresses`. A step can be
  `required`.
- `needs` keys with no step of their own come last, together in one step. Apps
  with only `needs`, the catalogue's included, get a setup without a change.
- Only what is missing is asked: a key with a value, or a card already done, is
  not. With nothing to ask there is no popup.
- A **new** app with a required step open is deployed but not started. It shows
  as **Needs setup** and starts after the last step. With only optional steps
  it starts at once, unless the owner installed it (the catalogue, an upload,
  a repository), which asks first. Nothing (a restart of the machine, a new address, the mesh) starts an
  app that is waiting.
- Each answer is saved as it is given. Closing keeps them; **Finish setup** on
  the app's page opens the rest.
- An agent that installs an app fills in what it knows with `tub.env.set`. The
  popup waits in the bar for a minute, so the agent can finish first.
  `tub.start` is refused while a required step is open.
- An **update** that adds a required key is refused as before and the old
  version keeps running. The owner is now asked for the key. An app that
  follows GitHub then updates by itself.
- Previews and apps a fleet controller places keep today's refusal: nobody
  sits in front of them. A required `todo` or `card` can't be checked there, so
  it gives a warning instead.
- A compose file that insists on a value (`${KEY:?}`) is checked with a
  stand-in until its owner gives it.
- **The last answer deploys the app again**, with the real values: checked,
  given its ports, built and started. Nothing read or built before that is
  kept, sent in an export or started. If it fails, the app stays off, its page
  says **Couldn't start after setup**, and **Start** tries again. So does a
  corrected value set with `--apply`.
- An optional answer that goes into the image of a running app builds it again.
  A stopped app stays stopped, and is built when it next starts.

## Keys and apps by other people

Any app that lists `STRIPE_SECRET_KEY` in `needs` gets the owner's shared key
of that name. For an app from the catalogue, or from a GitHub repository the
owner can't push to, tubd no longer does that. Setup asks "Use your saved key"
instead. What is typed in setup goes to that app only. A new value for a shared
key reaches such an app only if the owner gave it that key. A preview of a
fork's pull request and an export of such an app count as somebody else's too.

Whose code it is belongs to the repository an app follows, and becomes the
app's own once that code runs. When somebody else's version takes the place of
the owner's, the shared keys the app had are taken out, and its setup asks for
the ones it needs. An app from before this keeps the shared keys it has and
their new values, and gets no others unasked.

A folder an agent deploys counts as the owner's own, whoever wrote it: tubd
can't tell. Publishing, when it exists, must mark what it installs.

## Limits

- Only the signed-in owner answers. Agents use `tub.env.set`.
- An app's words are shown as text, and the popup always names the app. Links
  are https and show their host. A `text` step can't fill a key named like a
  secret, so nothing private is typed in the open.

## Approaches

1. **tubd draws it from `tub.yaml` (chosen).** One look, works before the app
   can run, travels with the app however it is published.
2. Each app builds its own setup page. Every one differs, and an app that
   can't start without a key can't ask for it.
3. An agent walks the owner through it. Needs an agent for every install.

## Not included

Publishing itself, setup for an app's own users, and Desktop's or the phone
app's own screens.
