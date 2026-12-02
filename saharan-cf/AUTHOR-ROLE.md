# Scoping the admin to the author

Agreed 1 December. **Built and deployed 2 December**, except Google sign-in,
which is still blocked on an OAuth client only the account owner can create
(see the last section).

Verified by signing in as a real author account against the running Worker,
not by reading the code: every withheld endpoint answers 403, the scoped ones
return only that author's rows, and a colleague's draft is 404 by id — the
post list being filtered is not on its own enough, and was checked separately.

## Why this was not just hiding menu items

Every read endpoint in `src/worker/routes/admin-api.js` was unguarded, and
`listPosts` had no author filter. As found:

| Endpoint | Role check | Scoped to the author |
|---|---|---|
| `GET /posts` | none | no — an author sees everyone's drafts |
| `GET /media` | none | no — the whole library |
| `GET /comments` | none | no — **including every commenter's email address** |
| `GET /terms` | none | n/a |
| `GET /users` | none | no — every colleague's email address |
| `GET /summary` | none | no — site-wide counts |

So the menu was cosmetic: an author who knew the URLs, or opened the network
tab, read all of it. The API was fixed first and the menu follows it.

Measured after the change, admin vs author:

```
GET /comments        200   403      GET /summary     200  200 (own figures only)
GET /messages        200   403      GET /posts       200  200 (own posts only)
GET /subscribers     200   403      GET /media       200  200 (whole library)
GET /users           200   403      GET /terms       200  200 (read-only below editor)
GET /settings        200   403
GET /deploy          200   403
```

And by id, as an author against a colleague's draft: `GET` 404, revisions
404, `PUT` 403, `DELETE` 404. Editing another person's profile is 403; their
own is 200; promoting themselves to admin is 403.

## What an author should see

Roles are ranked in `src/worker/lib/auth.js`: admin 3, editor 2, author 1,
subscriber 0.

| Screen | admin | editor | author |
|---|---|---|---|
| Dashboard | everything | everything | their own work only |
| Posts | all | all | their own only |
| Pages | yes | yes | **hidden** |
| Media | all | all | their own uploads only |
| Comments | yes | yes | **hidden** |
| Categories | yes | yes | **hidden** (still pickable in the editor) |
| Messages | yes | yes | **hidden** |
| Sign-ups | yes | yes | **hidden** |
| Users | yes | read-only | **hidden**, except their own profile |
| Settings | yes | **hidden** | **hidden** |

Settled after the first pass, on the client's instruction — both of these
were scoped too tightly and have been widened:

**The media library is shared.** It was briefly an author's own uploads only.
That is wrong for a newsroom: pictures come from whoever has them, so an
author scoped to their own files cannot illustrate their own story. Every
signed-in writer now sees the whole library. What stays scoped is *changing*
a file — renaming or deleting someone else's upload is 403, and the tile
shows "Added by someone else" with its controls disabled rather than offering
a button that would fail.

**Authors see Categories & Tags.** The screen is visible to anyone who can
write, and read-only below `publish`: no Add form, no Delete links. They can
see the sections they are filing under and what each already holds. Adding a
*category* needs `publish` in the API too, since a new section changes the
nav and the archives; a *tag* is a keyword anyone writing may coin, as in
WordPress.

## The work

1. **Guard and scope the API first.** Every `GET` gets a capability check.
   `listPosts`, `GET /media` and `GET /summary` take an author filter when
   `!can(user, 'publish')`. `GET /comments`, `/messages`, `/subscribers`,
   `/settings`, `/users` require their existing capability — several do not
   check at all today.
2. **Scope the per-id routes too.** `GET /posts/:id` already refuses someone
   else's post on write but not on read. Media and revisions need the same.
3. **Hide the menu items** by role, from `state.me.role`. Cosmetic, last.
4. **Author dashboard**: their posts, their drafts, comments awaiting review
   *on their posts*, and nothing site-wide.
5. **Remove "Rebuild the site now".** Publishing already fires the deploy
   hook; the button is a developer affordance that invites a client to press
   something they should not have to think about. `npm run publish:site`
   stays for the developer. Decide whether the Publishing panel keeps its
   "up to date / behind" line — recommended yes, it is information, not a
   control.
6. **Tests**: sign in as an author and confirm each hidden screen 403s at the
   API, not merely that the link is gone.

## Sign in with Google — blocked on credentials

Wanted for authors. Needs an OAuth client created in Google Cloud Console
(authorised redirect `https://www.saharanstyles.com/login-access/google`),
which produces a client ID and a client secret. **Neither can be created
from here** — they need a Google account with billing-free project access.

Once they exist: client ID goes in `wrangler.toml` under `[vars]`, the
secret via a validating script like `scripts/set-brevo-key.sh`.

Design notes for when it is built:
- Match on a *verified* Google email against `users.email`, and only sign in
  an account that already exists. Never create one from a Google login, or
  anyone with a Google account and a guessed address gets in.
- Keep password sign-in working alongside it.
- `users.email` is not unique and two migrated accounts share an address, so
  match the same way `login()` already disambiguates, and refuse rather than
  guess if it is still ambiguous.
- Subscribers stay blocked, the same as password sign-in.

## Password reset over Brevo

Built 2 December. There was no way back in for someone who forgot their
password — an administrator ran `scripts/set-password.mjs` from a laptop.
Fine for two accounts, untenable for a masthead, and it is the real pain
Google sign-in was being considered for.

`POST /forgot` → emailed link → `POST /reset`. Three decisions worth keeping:

- **`/forgot` gives one answer, always.** Unknown account, no email on file,
  subscriber role, rate limit hit, Brevo down — the identical 200. Anything
  else turns the form into a way to ask the site which addresses have
  accounts.
- **The token rides in the URL fragment**, `#reset=<token>`, not the query
  string. A fragment never reaches a server, so the token stays out of the
  edge logs, out of any Referer, out of analytics. The page reads it in JS
  and strips it from the address bar before doing anything else.
- **Only `sha256(token)` is stored**, as with sessions. A dump of
  `password_resets` cannot be replayed as a reset.

Rows are *retired* (`invalidated_at`), never deleted on supersede: the
per-account rate limit counts rows in the last hour, and deleting them would
pin that count at one and cancel the limit out. Swept after 24 hours.

Caps: 3 per account per hour, 10 per IP per hour. TTL 60 minutes, single use.
A successful reset drops every session that account holds — someone resetting
may be doing it because the old password leaked — and sends a second mail
saying the password changed, which is the only thing that would warn an owner
about a reset they did not ask for.

Measured against the live Worker:

```
unknown account / real account   identical 200, row created only for the real one
good token      /reset/check     200 with the account name
junk, expired, reused token      400 "expired or already been used"
password under 12 characters     400
after reset: old password        401      new password  200
                 live session    401      (all sessions dropped)
5 requests in a row              3 rows, 1 live   (cap holds)
subscriber asks for a link       0 rows, same 200
```

Still outstanding: the admin's **Add user** screen shows a generated password
once on screen. Emailing it instead would reuse all of this, and is the
obvious next step when the 11 migrated writers are brought in.
