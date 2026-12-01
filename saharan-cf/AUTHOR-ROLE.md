# Scoping the admin to the author

Agreed 1 December, to be built overnight. Not started.

## Why this is not just hiding menu items

Every read endpoint in `src/worker/routes/admin-api.js` is currently
unguarded, and `listPosts` has no author filter. Verified:

| Endpoint | Role check | Scoped to the author |
|---|---|---|
| `GET /posts` | none | no — an author sees everyone's drafts |
| `GET /media` | none | no — the whole library |
| `GET /comments` | none | no — **including every commenter's email address** |
| `GET /terms` | none | n/a |
| `GET /users` | none | no — every colleague's email address |
| `GET /summary` | none | no — site-wide counts |

So the menu is cosmetic. An author who knows the URLs, or opens the network
tab, reads all of it today. **The API is the fix; the menu follows.**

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

Open question for the morning: should an author see the *category list* to
tag their own post? The editor sidebar needs it, so the API has to allow
reading term names even when the screen is hidden. Planned: keep `GET /terms`
available to any signed-in user, hide only the management screen.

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
