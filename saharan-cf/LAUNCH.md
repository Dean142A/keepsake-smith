# Launch checklist

Current state, 30 November 2026:

| | |
|---|---|
| Cloudflare account | `Deanogudejoker909@gmail.com's Account` |
| D1 `saharanstyles` | **created and seeded** — `29f9ba1f-2b7f-4c3d-a913-4326fdda86e6` |
| R2 `saharanstyles-media` | **blocked** — R2 is not enabled on the account |
| Worker | not deployed (needs the R2 bucket to exist) |
| DNS | unchanged; apex and www still return 526 |

D1 holds 57 published posts and pages, 409 media rows, 180 terms, 13 users and
314 redirects, and FTS5 search was verified against the remote database.

---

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
npx wrangler secret put SESSION_SECRET
```

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY
```

```bash
npx wrangler secret put DEPLOY_HOOK_URL
```

- **SESSION_SECRET** — any long random string.
- **TURNSTILE_SECRET_KEY** — from Cloudflare dashboard → Turnstile → add a
  widget for `saharanstyles.com`. It has two halves. The *secret* goes in this
  secret; the *site* key is public and goes in `wrangler.toml` under
  `[vars] TURNSTILE_SITE_KEY`, because the build needs it to render the widget.
  With no site key the widget is omitted and the Worker fails closed, so
  comments, the newsletter and the contact form all refuse submissions.
- **DEPLOY_HOOK_URL** — created in step 4; until then the admin's Publish
  button saves normally and reports "deploy hook not configured".

## 4. Workers Builds

Connecting the repository needs a GitHub OAuth grant, so it is a dashboard job.

**Dashboard → Workers & Pages → `saharanstyles` → Settings → Builds → Connect**

| Field | Value |
|---|---|
| Repository | `Dean142A/saharanstyles` (private) |
| Branch | `main` |
| Root directory | `/` — the repo root *is* the project |
| Build command | `bash scripts/ci-build.sh` |
| Deploy command | `npx wrangler deploy` |

**Then add one build variable, or the first build will fail.** The build reads
your content out of D1, and the credentials Workers Builds gives the *deploy*
step are not available to the *build* command:

| Variable | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | an API token with **D1:edit** on this account |

Create it at **My Profile → API Tokens → Create Token → Custom token**, scope
it to D1:edit, and add it as an encrypted build variable. Nothing needs to be
pasted anywhere else. If it is missing, the build stops with a message saying
exactly this rather than a stack trace.

Finally, copy the **deploy hook URL** the Builds page gives you into the
`DEPLOY_HOOK_URL` secret from step 3. That is what closes the loop: Publish in
the admin queues the stale paths and fires the hook.

`ci-build.sh` reads D1, drains `rebuild_queue` and regenerates only the stale
paths; with an empty queue or no `dist/` it does a full build. `FULL_BUILD=1`
forces one.

### Checking a build actually deployed

A green tick in the dashboard means the build finished, not that the Worker
changed. Compare the version id:

```bash
npx wrangler deployments list | tail -20
```

A Workers Build shows a **source other than "Unknown (deployment)"** — that
phrase means somebody ran `wrangler deploy` by hand. A new version id with a
build source, and an empty `rebuild_queue`, is the proof:

```bash
npx wrangler d1 execute saharanstyles --remote --command "SELECT count(*) AS pending FROM rebuild_queue WHERE done_at IS NULL;"
```

Note that connecting the repository does not build anything. Workers Builds
waits for the next push to the tracked branch, so the first run needs either a
commit or the dashboard's Retry button.

### Verified from a clean clone

The exact sequence Workers Builds runs — `git clone`, `npm ci`,
`bash scripts/ci-build.sh` — was tested against a fresh clone of the private
repo: 81 packages, 236 files, 228 pages. The only thing it needed that a clean
machine lacks is the API token above.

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

## 7. DNS cutover

**Do this only once step 6 passes.** It is the step that moves real visitors.

```bash
npx wrangler deploy --env production
```

That attaches `www.saharanstyles.com` and `saharanstyles.com` as custom
domains and updates the DNS records in the zone. The Worker redirects the apex
to `www` with a 301.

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
  `admin_email` once `RESEND_API_KEY` is set. There is no admin screen for
  reading them yet; until there is, they are one query away:
  `wrangler d1 execute saharanstyles --remote --command "SELECT * FROM contact_messages ORDER BY id DESC LIMIT 20;"`
- **Newsletter.** `/subscribe/` stores addresses in `settings` under
  `subscriber:<email>`. Nothing sends to them.
- **14 images** referenced by posts but absent from the WordPress copy; they
  are already broken on the source site. Listed in the README. Re-upload them
  to the same key in R2 and they resolve with no content change.
- **No comments were migrated.** All 835 source rows were spam or pingbacks.
  `seeds/_rejected-comments.json` keeps them if you want to look.
