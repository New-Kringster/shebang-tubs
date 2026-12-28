# Sign-in and accounts

How the people who use a tub sign in to it. This is separate from the owner
signing in to the dashboard.

## Choosing a provider

`shebang-tubs auth-providers` lists what the owner connected and how to
wire each one. Put one in tub.yaml:

```yaml
auth: shebang                      # or clerk, custom, or default (the owner's choice)
account: /settings/account         # required with the shebang account; see below
```

or, with callback paths other than `/auth/callback`:

```yaml
auth: { provider: shebang, callbacks: [/auth/callback, /login/done], login: /login }
```

`login` is the page that starts sign-in, where a test sign-in begins (below).

On deploy tubd writes the tub's credentials into its `.env` and keeps the
callback addresses right as the tub's address changes. Pass them on in
compose.yaml:

| Provider | In `.env` |
|---|---|
| `shebang` (also called `sherlock`) | `SHEBANG_AUTH_ISSUER`, `SHEBANG_AUTH_CLIENT_ID`, `SHEBANG_AUTH_CLIENT_SECRET` |
| `clerk` | `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` |
| `custom` | `TUB_AUTH_SECRET` (you build sign-in yourself) |

Every tub also gets `TUB_AUTH_PROVIDER`. The shebang account is one of the
Shebang services: until the owner agrees to them it is blocked, so use
clerk or custom then.

## The shebang account

People sign in with their shebang account, the one account they use across
shebang apps. It is OpenID Connect against `SHEBANG_AUTH_ISSUER`
(`https://auth.shebang.pro/auth/v1`; discovery at
`<issuer>/.well-known/openid-configuration`): the authorization code flow with
PKCE (S256), scope `openid profile`. The client is confidential, so
the server redeems the code with `client_secret_post`; never send the secret
to a browser. Redirects must be https, or `http://localhost`, so sign-in
works once the tub is public, or from the host itself.

Call it "shebang account" in the app ("Sign in with your shebang account").

### What the app gets

The ID token and userinfo provide three things about a person:

- `sub`: their ID, and the key for your own user record.
- `name`: can be `null` or missing. Two people can have the same name. Until
  shebang accounts change (see Suites below), `name` can be the person's email
  if they have no name. Check that it isn't an email before showing it to
  others.
- `picture`: the address of their picture. Can be `null` or missing.

Don't ask for the person's email, rely on it or use it to find them. If the
app must email people, ask for an address in the app and confirm it there. If
older code finds people by email, start saving their `sub` alongside their
email at each sign-in.

Don't compare `sub` values across apps. The same person can have a different
`sub` in each app. Use a suite to recognise them across apps.

After shebang accounts change, pictures will come from
`https://auth.shebang.pro/oauth/avatar/...`. If your page has a content
security policy, allow `https://auth.shebang.pro` in `img-src`. Refresh tokens
issued before the change will stop working, so start sign-in again if a
refresh is refused. See the full list of changes at
https://docs.shebang.pro/account#the-switch-to-app-only-ids.

### Suites: the same person in several tubs

Tubs on one instance that name the same suite can recognise the same person:

```yaml
auth: { provider: shebang, suite: Postcard suite }
```

Use a name people know, 1 to 60 characters long. They'll see it when they sign
in ("Other apps in Postcard suite can recognise you."). tubd creates the
suite, adds and removes tubs as you deploy them, and turns it off when the
last tub drops `suite`. Deleting the last tub leaves the suite on, but the
owner can turn it off at auth.shebang.pro/account. Each tub needs a public
address and Shebang services connected in Settings. If a tub gets its first
public address after a deploy, it joins on the next deploy. Previews never
join a suite.

Keep all tubs in a suite on one instance. Each instance knows only its own
tubs, so a copy on another instance can push the others out of the suite. Only
tubs that name the suite belong to it. Apps added by hand are removed. A tub
and its copy (`import --name`) count as one app. Both belong to the suite
while either names it. They can't be in two suites.

You can set up a suite now. Until an upcoming change to shebang accounts,
nobody is asked for consent and `suite_id` is absent. After the change, people
who agree get an extra ID, `suite_id`, alongside `sub` in the ID token and
userinfo. It's the same in every tub in the suite.

- Store `suite_id` alongside `sub`. Use only `suite_id` to match people across
  your tubs. Never use it as an account key.
- Save `suite_id` at each sign-in, replacing the stored value if it differs.
  It can change, for example when you rename the suite.
- `suite_id` can be missing even after the change. It's sent only after the
  person agrees and can disappear at any time. The app must work without it.
- When `suite_id` is missing, treat the accounts as belonging to different
  people. Don't show or share the link between them, and don't delete
  anything.

Renaming a suite asks everyone for consent again. If the suite has two or more
tubs, a new name starts a new suite because tubs are deployed one at a time.
The first tub deployed with the new name starts the new suite. The others join
as you deploy them, and the old suite ends. Everyone gets a different
`suite_id`. The old and new `suite_id` values don't match, so you can't match
a person across two tubs until they've signed in to both again. A suite of one
tub, or of a tub and its copy, keeps its `suite_id`s when renamed.

The owner can turn a suite off at auth.shebang.pro/account. This never stops a
deploy. If a deploy tries to change the suite, it reports that the suite is
off. Don't try to get around this. Once the owner lets agents turn the suite
back on, the next change to its tubs turns it on. Remove `suite` from one tub,
deploy it, put `suite` back and deploy again.

When the owner releases an app at auth.shebang.pro/account, the app also leaves
its suite. To rejoin, remove `suite` from the tub and deploy. Then put it back
and deploy until the suite note disappears.

Reference: https://docs.shebang.pro/account/suites.

### Required: sign-in and an account page

A tub on the shebang account must have, in its own UI:

1. sign-in with the shebang account, and
2. an account page where a signed-in person can at least sign out and delete
   their account. Name its path in tub.yaml as `account:`.

tubd refuses the deploy without `account:`, and the CLI warns before it
uploads. tubd puts the full address in deployment.yaml as `auth.account`, so
the dashboard can link to it. Clerk and custom sign-in are not affected.

### Test it signed in, yourself

Don't ask the owner to sign in for you. `shebang-tubs test-login <tub>`
gives a link that signs a browser in as a test user of this app alone (no
email, no password, gone in a day). Open it within five minutes in a
headless browser, or `curl -sSL -c jar -b jar "<url>"`. It starts at the
page that starts sign-in, then follows the app's own sign-in to the
callback and ends signed in. Name that page in tub.yaml (`auth: {provider:
shebang, login: /login}`; default `/`), or pass `--start /path`. The same
test user comes back each time, so its data stays; `--fresh` makes a new
one. It works once the tub has its https address. `shebang-tubs browse <tub>
--signed-in` does all of this for you and checks the signed-in pages too.

### The frames

The quickest way to do both is shebang's frames. Load the helper from the
issuer's host and allow that host in the page's Content-Security-Policy
(`script-src`, `connect-src` and `frame-src https://auth.shebang.pro`):

```js
const BASE = new URL(SHEBANG_AUTH_ISSUER).origin; // https://auth.shebang.pro
const { mountSignIn, mountAccount } = await import(`${BASE}/embed/shebang-account.js`);
```

Sign-in: build an ordinary authorization URL (client id, redirect URI,
state, PKCE challenge) on `${BASE}/embed/signin` instead of the authorize
endpoint, and mount it. The frame sends the browser to your redirect URI
with `code` and `state`; your server redeems the code with the secret.

```js
mountSignIn(el, { src: signinUrl, origin: BASE, theme: { layout: 'plain', mode: 'auto' }, onRedirect: (url) => (location.href = url) });
```

The account page: no PKCE and no secret, so the URL goes straight in the
page. `expect_sub` is the `sub` your app got for the person who is signed
in, never an ID from another app.

```js
const src = new URL(`${BASE}/embed/account`);
src.search = new URLSearchParams({ client_id, origin: location.origin, expect_sub: user.sub });
mountAccount(el, { src: src.href, origin: BASE, theme: { layout: 'split', mode: 'auto' }, onSignedOut: () => signOutOfApp() });
```

The account frame always shows "Sign out" and "Delete account". Deleting
links to auth.shebang.pro/account, so the frame never deletes anything in
your page. It shares its session with the sign-in frame, so someone who just
signed in is already signed in there. When `signed-out` arrives, sign them
out of the app too. Theme tokens (`mode`, `layout`, `accent`, `font` and so on)
work in both frames.

A complete working tub, with a server that redeems the code, is
`platform/examples/account-tub` in the shebang-services repository. Frame
reference: https://docs.shebang.pro/account/account-frame.

### No account screens of your own

Use the account frame for all account settings. Don't use the account API
(`https://auth.shebang.pro/account/v1`) to build screens for the profile,
email, password or sign-in methods. Apps will lose access to that part of the
API. Replace any existing screens with the frame. In a native app, open
`https://auth.shebang.pro/account` in a system browser sheet instead.

## Clerk

Clerk SDKs read `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`. Frameworks
that expose keys to the browser want them renamed (for example
`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`): map them in compose.yaml. Unless the
owner connected one Clerk application for every tub, each tub gets its own
development application, which the owner can claim from the tub's page.
Clerk handles callbacks itself, so tub.yaml callbacks are ignored. Don't use
Clerk's keyless mode: the keys are already there.

## Custom

Build sign-in into the tub. Keep users and sessions in the tub's own
database (your own tables, or a library such as Better Auth or Auth.js), so
they travel when the tub is exported. Sign session cookies or tokens with
`TUB_AUTH_SECRET`, which belongs to this tub alone and survives updates and
exports. Hash passwords with argon2id or scrypt, and set cookies `HttpOnly`,
`Secure` and `SameSite=Lax`. Say in the tub's README how the first user is
made.
