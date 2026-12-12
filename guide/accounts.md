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
PKCE (S256), scope `openid email profile`. The client is confidential, so
the server redeems the code with `client_secret_post`; never send the secret
to a browser. Redirects must be https, or `http://localhost`, so sign-in
works once the tub is public, or from the host itself.

Call it "shebang account" in the app ("Sign in with your shebang account").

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
page. `expect_sub` is the user id your app signed in.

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

### The account API

To build the account page yourself (or in a native app), call
`https://auth.shebang.pro/account/v1` with the person's shebang access token
as `Authorization: Bearer`. It covers the profile, email, password,
two-factor, sign-in methods, connected apps, sign-out and deletion. Sensitive
calls also need a `Shebang-Reauth` token from `POST /account/v1/reauth`.
Reference: https://docs.shebang.pro/account/account-api. A native app can
instead open `https://auth.shebang.pro/account` in a system browser sheet.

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
