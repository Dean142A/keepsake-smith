# Launch checklist

**The site is live at https://www.saharanstyles.com.** Current state,
1 December 2026:

| | |
|---|---|
| Cloudflare account | `Deanogudejoker909@gmail.com's Account` |
| D1 `saharanstyles` | created and seeded — `29f9ba1f-2b7f-4c3d-a913-4326fdda86e6` |
| R2 `saharanstyles-media` | created, 1115 objects, verified complete |
| Worker | deployed, serving both hostnames by zone route |
| DNS | untouched — the routes run the Worker before the dead origin is reached |
| Turnstile | widget created, both halves configured, forms gated |
| Admin | `/login-access/`; `/admin`, `/wp-admin` and `/wp-login.php` all 404 |

D1 holds 57 published posts and pages, 409 media rows, 180 terms, 13 users and
314 redirects. FTS5 search was verified against the remote database.

## What is still yours to do

The publishing pipeline is **done and proven end to end**: Publish in the
admin fires the hook, Workers Builds builds, and readers see it within about
half a minute. A push to `main` does the same. What is left is optional.

1. ~~**The deploy hook.**~~ Set and proven on 1 December: a POST to it queued
   a build at 08:08:01 and the new output was live at 08:08:27, 26 seconds
   later. The earlier failures were a clipboard that never held the hook —
   once it held a link to one of the site's own posts — not a truncating
   prompt, which is what I first blamed. `scripts/set-deploy-hook.sh --check`
   now says what is on the clipboard without storing it.
2. ~~**Workers Builds has never produced a deployment.**~~ Root cause found:
   the **Cloudflare Workers and Pages GitHub App was never installed** on the
   account. The Builds page showed a repository, but the GitHub half of the
   handshake had not completed, so no push event ever reached Cloudflare.

   What finally pinned it down was looking at GitHub rather than at the build:
   all 8 commits in the repository had `check-runs = 0` and `statuses = 0`.
   A connected build project posts a check run for every build it starts, pass
   or fail, so zero across an entire history is not a failing build — it is an
   absent connection. Hours went into reading it as a build problem first.

   ```bash
   gh api repos/Dean142A/saharanstyles/commits/main/check-runs --jq .total_count
   ```

   That is the one-line check if builds ever stop arriving again. The fix is
   **Settings → Builds → Connect** from the Cloudflare side, which installs the
   app as part of the flow; installing it from GitHub alone does not configure
   the project.
3. ~~**`BREVO_API_KEY`**~~ — **done and proven on 1 December.** Contact-form
   messages are emailed to `admin_email` through Brevo, sending as the
   verified `Saharan Styles <noreply@saharanstyles.com>`, with `replyTo` set
   to the reader so a reply in your mail client answers them.

   One thing to know if mail ever stops: the account had Brevo's **Authorised
   IPs** switched on, and it had to come off. A Worker calls Brevo from
   Cloudflare's edge, which has no fixed egress IP, so an allowlist cannot be
   satisfied — it would have refused every send while a test from a listed
   laptop passed. If that setting is ever turned back on, mail dies silently:
   messages still save, `emailed` just stays 0.

   `scripts/set-brevo-key.sh --check` re-verifies the key and prints the
   verified senders. **Messages → Send test email** proves the live path.

4. **Author portraits.** The Users screen takes them; none have been uploaded.
5. **Ten posts have images that were already broken on the WordPress site.**
   `npm run check:media` lists them. The files are missing from the uploads
   directory too, so they need replacing, not re-uploading.

One thing could not be checked from here: a form submission that actually
solves the Turnstile challenge. Completing a bot-detection challenge is not
something I will do. Everything either side of it is verified — the widget
renders on all three forms, a submission with no token is refused with 403,
the honeypot silently drops a filled decoy, and the per-IP rate limit trips at
three in ten minutes.

---

---

*Steps 1, 2, 5, 6 and 7 below are done. They are kept as the record of how the
account was set up, and as what to repeat if any of it has to be rebuilt.*

## 1. Enable R2 (yours to do, one time)

Everything else is blocked on this. `wrangler r2 bucket create` returns
`code: 10042 — Please enable R2 through the Cloudflare Dashboard`, because
activating R2 means accepting its terms and attaching a payment method, even
on the free tier. That approval has to be yours.

1. Open <https://dash.cloudflare.com/> → **R2 Object Storage**
2. Click through the activation prompt
3. No bucket needs creating by hand — the next step does it

Free tier: 10 GB storage, 1M class-A and 10M class-B operations a month. This
site needs ~230 MB and, with edge caching in front of `/media/*`, a small
fraction of the operations.

## 2. Create the bucket and deploy

```bash
cd saharan-cf
npx wrangler r2 bucket create saharanstyles-media
```

```bash
scripts/upload-media.sh saharanstyles-media \
  "$HOME/Local Sites/saharan/app/public/wp-content/uploads" \
  /tmp/wpmig/remote-media seeds/media-manifest.json
```

1115 objects; allow 15–25 minutes. Add `--dry-run` first to see the plan.

```bash
npm run build && npx wrangler deploy
```

That publishes to `*.workers.dev` only. **No DNS changes, no traffic moved** —
this is the staging step, and the right place to check everything over.

## 3. Secrets

Each prompts for the value directly; nothing is pasted into a file or a shell
argument.

```bash
npx wrangler turnstile widget create "saharanstyles forms" \
  --domain saharanstyles.com --domain www.saharanstyles.com --mode managed --json
```

```bash
scripts/set-deploy-hook.sh
```

- **No session secret.** An admin session is an opaque 256-bit random token
  and only its SHA-256 is stored, so there is no signing key to set or rotate.
- **TURNSTILE_SECRET_KEY** — already done, and done from the CLI rather than
  the dashboard so neither half of the key pair was ever pasted anywhere. The
  command above prints both: pipe `.secret` into
  `npx wrangler secret put TURNSTILE_SECRET_KEY` and put `.sitekey` in
  `wrangler.toml` under `[vars] TURNSTILE_SITE_KEY` — it is public, it ships in
  every page, and the build reads it from there.
  With no secret the forms degrade to the honeypot and the per-IP rate limit
  rather than refusing every submission, and the dashboard says so.
- **DEPLOY_HOOK_URL** — created in step 4; until then the admin's Publish
  button saves normally and reports "deploy hook not configured".
  Copy the hook URL, then run `scripts/set-deploy-hook.sh` — it reads the
  clipboard (or stdin), checks the value really is a
  `api.cloudflare.com/.../workers/builds/deploy_hooks/<id>` URL and only then
  stores it. `wrangler secret put` prompts with masked input, and a long paste
  into that prompt can arrive truncated; the first attempt here stored 15
  characters of a 90-character URL and the failure only surfaced later as a
  502 from the admin. The script never echoes the value.

## 4. Workers Builds

### Where the code has to go

**This directory is not the repository Cloudflare builds from.** It lives at
`saharan-cf/` inside the `keepsake-smith` monorepo; Workers Builds watches
`Dean142A/saharanstyles`, where these same files sit at the *root*. The two
are joined by a `git subtree split`, nothing more.

So committing and pushing the monorepo publishes nothing. There is no error:
the push succeeds, and the live site simply stays where it was. Run this
instead, after committing:

```bash
scripts/push-deploy-repo.sh
```

It splits `saharan-cf/` out, refuses anything that is not a fast-forward, and
pushes to `saharanstyles` `main`. A build takes about 80 seconds.

This was worth a script because the failure is silent and looks exactly like a
broken pipeline from the inside — three pushes went to the monorepo on
2 December and produced no build, which read as Workers Builds being dead
again.

### Connecting it

Connecting the repository needs a GitHub OAuth grant, so it is a dashboard job.

**Dashboard → Workers & Pages → `saharanstyles` → Settings → Builds → Connect**

| Field | Value |
|---|---|
| Repository | `Dean142A/saharanstyles` (private) |
| Branch | `main` |
| Root directory | `/` — the repo root *is* the project |
| Build command | `npm run build` (which is `bash scripts/ci-build.sh`) |
| Deploy command | `npx wrangler deploy` |

**No build variables, no API token.** The build command needs no Cloudflare
credentials at all: it reads the published content from the running Worker over
HTTPS (`GET /api/export.json`), and Workers Builds authenticates the deploy
step itself.

That endpoint is public and deliberately narrow — published posts and pages,
their media, terms and bylines, which the static site already serves. No
drafts, no comments, no addresses, no `admin_email`. Each response is held in
the Cloudflare cache under a key containing `content_version`, which every
admin write bumps, so an open endpoint cannot be used to burn the Free plan's
D1 row budget: a request costs one row read unless the content has actually
changed. See `src/worker/routes/export.js`.

The one optional variable:

| Variable | Value |
|---|---|
| `TURNSTILE_SITE_KEY` | the public half of the Turnstile key pair |

`wrangler.toml` already holds it under `[vars]`; setting it as a build variable
too is only useful if you would rather not commit it.

Finally, copy the **deploy hook URL** the Builds page gives you and run
`scripts/set-deploy-hook.sh` (step 3). That is what closes the loop: Publish in
the admin records the stale paths and fires the hook.

Every CI build is a full rebuild. Regenerating 236 files from a 1 MB snapshot
takes about a second, which is nothing beside container start and `npm ci`, and
it cannot leave a page stale because the rebuild queue missed an edge. The
queue is kept as an audit trail — the admin's Rebuild panel lists it — and the
Worker closes it out when it fires the hook. `--only` still exists in the
generator for local work.

### Checking a build actually deployed

Two checks, in order. Did a build run at all:

```bash
gh api repos/Dean142A/saharanstyles/commits/main/check-runs \
  --jq '.check_runs[0] | {status, conclusion}'
```

And did its output reach readers:

```bash
curl -s https://www.saharanstyles.com/build-info.json
```

`builtAt` is written by the build itself, so a timestamp later than your last
hand deploy is proof the pipeline ran the whole way through. The admin
dashboard shows the same thing in words.

**Do not use `wrangler deployments list` for this.** A Workers Build deploys
by running `npx wrangler deploy`, so its deployment is listed exactly like a
hand deploy — `Source: Unknown (deployment)`, authored by the account owner.
Reading that phrase as "somebody deployed by hand" is wrong, and it cost
hours here: it made a working build look like no build at all.

Connecting the repository does not build anything by itself. Workers Builds
waits for the next push to the tracked branch, so the first run needs a commit
or the dashboard's Retry button.

### Verified from a clean clone

The exact sequence Workers Builds runs — `git clone`, `npm ci`,
`bash scripts/ci-build.sh` — was tested against a fresh clone of the private
repo: 81 packages, 236 files, 228 pages. It needs nothing a clean machine
lacks — Node, a network route to the site, and no credentials.

## 5. Set a password

```bash
node scripts/set-password.mjs deanogude --remote
```

Only `deanogude` is an administrator — that is how the roles stood in
WordPress. Everyone else, including the author of 37 of the 51 posts, is a
`subscriber` and cannot sign in. Promote whoever should be writing:

```bash
npx wrangler d1 execute saharanstyles --remote --command "UPDATE users SET role='editor' WHERE login='Chinazam Ikechi-Uko';"
```

## 6. Check it on the workers.dev URL

Before touching DNS:

- [ ] Homepage hero is the post in the **TOP** category
- [ ] A post renders with its images (they come from R2 now)
- [ ] Category, tag and author archives, and page 2 of each
- [ ] Search returns results — `/search/?q=lagos`
- [ ] Post a test comment; it stays hidden until approved in `/login-access/`
- [ ] `/login-access/` — sign in, edit a post, upload an image, publish
- [ ] `/feed/`, `/sitemap.xml`, `/robots.txt`
- [ ] A few redirects: `/wp-admin/`, `/?p=984`, `/?s=fashion`, `/wp-sitemap.xml`
- [ ] 404 page on a made-up URL

## 7. DNS cutover — not what happened

This step was planned as custom domains and was **not used**. Attaching one
was refused with code 100117 ("already has externally managed DNS records"):
both hostnames have proxied records pointing at the dead WordPress origin, and
a custom domain would have meant deleting them first.

Zone routes in `wrangler.toml` do the job with **no DNS change at all**.
Cloudflare matches the route at the edge and runs the Worker before the
request is ever proxied to the origin, so the dead origin is simply never
reached. Rolling back is removing the route; the DNS is untouched throughout.

```bash
npx wrangler deploy
```

Two things make this lower-risk than a normal cutover: both hostnames
currently return **526** with a dead origin, so there is no working site to
break; and the old permalink structure was already `/%postname%/`, so every
post keeps its exact URL.

Rolling back means removing the custom domains from the Worker in the
dashboard; the DNS records revert to whatever they pointed at before.

### After the cutover

```bash
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://saharanstyles.com/
```

- [ ] Apex 301s to `https://www.saharanstyles.com/`
- [ ] `https://www.saharanstyles.com/` serves the site over valid TLS
- [ ] Spot-check five post URLs against the old sitemap
- [ ] `/login-access/` reachable and the session cookie sticks (it is `Secure`, so it
      only works over HTTPS — this is the first place it is exercised for real)

## 8. Search Console

1. <https://search.google.com/search-console> → add property
   `https://www.saharanstyles.com` (verify by DNS TXT — the zone is already on
   Cloudflare, so this is quick)
2. Submit `https://www.saharanstyles.com/sitemap.xml` (210 URLs)
3. Request indexing for the homepage
4. Watch Coverage for a fortnight

Worth knowing: the domain has been serving **526 errors for some time**, so
Google has likely dropped most pages. Expect reindexing to take weeks rather
than days, and do not read early "not indexed" reports as a migration fault.

The old site exposed `/wp-sitemap.xml`, and the old footer linked
`/sitemap_index.xml`; both 301 to `/sitemap.xml`.

## 9. Things deliberately left out

- **Contact form delivery.** `/api/contact` stores every message in the
  `contact_messages` table, so nothing is lost. It only *emails* them on to
  `admin_email` once `BREVO_API_KEY` is set. There is no admin screen for
  reading them yet; until there is, they are one query away:
  `wrangler d1 execute saharanstyles --remote --command "SELECT * FROM contact_messages ORDER BY id DESC LIMIT 20;"`
- **Newsletter.** `/subscribe/` stores addresses in `settings` under
  `subscriber:<email>`. Nothing sends to them.
- **14 images** referenced by posts but absent from the WordPress copy; they
  are already broken on the source site. Listed in the README. Re-upload them
  to the same key in R2 and they resolve with no content change.
- **No comments were migrated.** All 835 source rows were spam or pingbacks.
  `seeds/_rejected-comments.json` keeps them if you want to look.
