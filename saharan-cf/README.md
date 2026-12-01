# saharanstyles — semi-static Cloudflare rebuild

Migration of the LocalWP site `saharan` (WordPress 7.0.4, hello-elementor +
Elementor Pro + Jet suite) to Workers + Static Assets + D1 + R2, on the Free plan.

Canonical host: **https://www.saharanstyles.com** (zone already on Cloudflare;
apex redirects to www). At the time of migration both apex and www returned
HTTP 526 — the DNS was proxied at a dead origin, so nothing was being served.

## Layout

```
schema/      D1 migrations (0001 tables, 0002 FTS5 search index)
seeds/       generated INSERTs — regenerate, don't hand-edit
scripts/     one-off migration tooling + R2 upload
src/         Worker and site source
```

## Content pipeline

The source database is read from a *copy*, never from the live LocalWP install:

```
LocalWP app/sql/local.sql
  -> throwaway MySQL        (scripts/*, see "Reading the source" below)
  -> JSON export            scripts/export-mysql.sh
  -> D1 seed SQL            scripts/convert.mjs
  -> verified locally       scripts/seed-local.sh
```

### Reading the source

The dump is loaded into a scratch MySQL so the client's Local install is left
alone (starting it would run WP upgrade routines and regenerate Elementor CSS):

```bash
MYSQLD="$HOME/Library/Application Support/Local/lightning-services/mysql-8.0.35+4/bin/darwin-arm64/bin/mysqld"
"$MYSQLD" --no-defaults --initialize-insecure --datadir=/tmp/wpmig/data
"$MYSQLD" --no-defaults --datadir=/tmp/wpmig/data --socket=/tmp/wpmig/s.sock --skip-networking &
mysql --socket=/tmp/wpmig/s.sock -uroot -e "CREATE DATABASE saharan CHARACTER SET utf8mb4"
mysql --socket=/tmp/wpmig/s.sock -uroot saharan < ~/Local\ Sites/saharan/app/sql/local.sql
```

Keep the socket path under ~100 characters or mysqld refuses to start.

### Export, convert, verify

```bash
scripts/export-mysql.sh /tmp/wpmig/s.sock saharan /tmp/wpmig/export
node scripts/fetch-remote-media.mjs /tmp/wpmig/export /tmp/wpmig/remote-media
node scripts/convert.mjs /tmp/wpmig/export \
    ~/Local\ Sites/saharan/app/public/wp-content/uploads \
    /tmp/wpmig/remote-media seeds
scripts/seed-local.sh                     # schema + seeds into SQLite, with checks
node scripts/verify-media.mjs seeds \
    ~/Local\ Sites/saharan/app/public/wp-content/uploads /tmp/wpmig/remote-media
```

`seed-local.sh` asserts no foreign-key violations, no orphaned terms or
comments, and no surviving `saharan.local` or `googleusercontent` URLs, then
runs an FTS5 query. `verify-media.mjs` checks every `/media/` reference in the
shipped HTML against the R2 upload manifest.

Current state: **58 posts/pages, 180 terms, 409 media rows, 0 comments**,
1115 R2 objects, 273 of 287 media references resolvable.

### Media that cannot be migrated

14 images are referenced by post bodies but the files are absent from the
WordPress copy — they are already broken on the source site:

```
2024/11/march-💤_this-month-was-so-busyyyyy-I-wish-I-could-post-at-least-30-pics.jpeg
2025/08/image-1.png
2025/09/Revelers-playing-the-pool-table-game-at-the-New-Afrika-Shrine-in-Ikeja-area-of-Lagos.-c-Andrew-Esiebo-1024x683.jpg
2025/11/image-1.png            2025/11/image-4-768x1024.jpeg
2025/11/image-7-682x1024.jpeg  2026/01/G9l1El1XgAIszvm-819x1024.jpeg
2026/01/image-8-816x1024.jpeg  2026/01/image-9-819x1024.jpeg
2026/01/image-11.jpeg          2026/02/image-3-1024x1024.jpeg
2026/02/image-13-1024x682.jpeg 2026/03/image-2.jpeg
2026/03/image-3-576x1024.jpeg
```

The HTML still points at `/media/<path>`, so re-uploading any of them to the
same key in R2 makes it resolve with no content change.

## Things the source data forced us to handle

- **Windows-1252 bytes in utf8mb4 columns.** ~2270 occurrences across the 51
  posts — mostly apostrophes (`0x92`), curly quotes (`0x93`/`0x94`) and em
  dashes (`0x97`), plus accented latin-1 letters. `repairEncoding()` in
  `scripts/lib/wp.mjs` decodes valid UTF-8 greedily and falls back to cp1252
  for stray high bytes. Without it the export is not even valid JSON.
- **183 images hotlinked from Google Docs** across 32 of the 51 posts, never
  uploaded to the media library. `fetch-remote-media.mjs` pulls them down,
  de-duplicates by SHA-256 and files them under `rescued/` in R2. Those Google
  CDN links expire without warning, so this was time-sensitive.
- **829 of 835 comments are `shorturl.fm` link spam** held for moderation. The
  converter keeps the 6 real ones and reports the rest as left behind.
- **Rank Math was inactive**, so there are no per-post SEO titles to inherit
  (2 descriptions exist, nothing else). Titles are generated from the templates
  in the `settings` table instead.
- **The MySQL client negotiates latin1 by default**, which silently turned
  every character outside it into a literal `?` — Yoruba diacritics such as
  `KÍLẸ̀ŃTÀR` among them. The export forces `--default-character-set=utf8mb4`.
  This is separate from, and in addition to, the cp1252 repair above.
- **23 SVGs** in the library. R2 will not infer their type, so the upload script
  sets `image/svg+xml` explicitly.
- **No genuine comments exist.** Of 835 rows: 818 are unapproved spam (Binance
  referral and shorturl.fm link drops) and 17 are pingbacks/trackbacks — the 6
  "approved" ones are the site linking to itself. Verified: zero comments that
  are not a pingback and contain no URL. Nothing is imported; every row is kept
  in `seeds/_rejected-comments.json` for review. The source database is intact.
- **Stale Rank Math primary categories** on 4 posts pointed at deleted terms;
  the converter clears them and says which.
- **Pre-existing character loss.** Some Yoruba diacritics were already destroyed
  upstream and are stored as literal `?` (e.g. `KÍL???TÀR`). Encoding repair
  cannot recover these — they need re-typing by an editor.

### Images that were already broken

Ten posts point at uploads that are absent from the WordPress copy as well, so
there is nothing to re-upload: an editor has to replace them. Checked against
the live site, 14 of 505 media URLs 404:

| Post | Missing |
|---|---|
| why-did-everyone-hate-ourland-2025-and-was-it-that-bad | 3 |
| fashion-and-fascism-how-authoritarian-regimes-dress-their-citizens | 2 |
| exploring-lagos-fashion-week-through-a-physiologists-eyes | 2 |
| a-night-at-nocturna-dancing-until-dawn-in-calabar | 1 |
| fela-kuti-afrobeat-rebellion-comes-home-to-lagos | 1 |
| inside-the-student-led-protests-rocking-edo-state | 1 |
| meet-gabriella-nasky-jonaski-the-stylist-behind-the-viral-looks-from-raindance | 1 |
| nigerians-on-why-they-love-temu-so-much | 1 |
| nothing-is-sexier-than-a-girl-who-looks-coked-up | 1 |
| what-even-is-a-gtco-fashion-weekend | 1 |

`npm run check:media` regenerates this: it walks every `/media/` URL in `dist/`
(`src`, `href` and each candidate in a `srcset`) and reports the ones that do
not answer 200, with the page each is in. It is a report, not a gate — a build
that failed on an image inherited from WordPress would block publishing for
something the publisher cannot fix from the admin.

## Building the site

Zero dependencies: the generator is plain Node using `node:sqlite`, so a full
build of 232 files takes well under a second and Workers Builds minutes stay
cheap. There is no framework to install.

```bash
npm run build                      # full build into dist/
node src/build/build.mjs --out dist --only /some-post/ --only /category/culture/
```

`--only` writes just the listed paths. CI does not use it — see *Rebuilds*
below — but it makes a local one-page check instant.

Output: 227 HTML pages (51 posts, 5 pages, 10 category archives, 131 tag
archives, 11 author archives, all paginated 10 per page), plus `/feed/index.xml`
(25 items), `/sitemap.xml` (210 URLs), `robots.txt` and a 404 page.

### Matching the old design

The design only ever existed as Elementor/Jet JSON, so it was reproduced by
rendering the WordPress site from an APFS clone of the install against a throw
away MySQL, then reading computed styles rather than guessing:

| | |
|---|---|
| body | `#FDF7EE` — set in the Customizer's Additional CSS, not the kit |
| text / prose | `#333333` / `#575757` |
| kit palette | `#000000`, `#424242`, `#7A7A7A`, `#363636` |
| links | `#3A49FF` |
| dark bands | `#151515` |
| type | Helvetica, weights 300/400/500/600, no webfonts |
| container | 1140 / 1024 / 767 |
| buttons | 1px solid, square corners, 15px 35px, inverts on hover |

42 Elementor stylesheets become one 280-line sheet; the homepage went from
171 KB to 30 KB.

Two behaviours worth knowing:

- **The hero is pinned by category.** The editor puts a post in the one-member
  `TOP` category and it becomes the homepage hero. The build honours that and
  falls back to the newest post.
- **"This Issue's Contributors"** showed the placeholder name "Damon Brown"
  four times in the original. It is populated with real authors instead.

### Where the rebuild deliberately differs

- **Article measure.** The Elementor layout puts a 1015px column of 13.6px text
  beside an empty 425px gutter — about 140 characters per line. The type tokens
  and colours are kept, but the column is centred at 760px. Set `--measure` to
  `1015px` in `src/site/styles.css` to reproduce the original exactly.
- **Headings.** Imported bodies contain their own `<h1>`s; those are demoted to
  `<h2>` so each page has exactly one `<h1>`.
- **Reading time** is computed. The source template printed a hardcoded
  "16 mins" on every single post.
- **Mobile hero.** The overlay caption did not fit a 16:9 crop at 375px (a
  285px body inside a 211px hero, spilling into the masthead). Below 767px the
  image keeps a 4:5 ratio and the caption sits beneath it.

## The Worker

`src/worker/` — plain JavaScript, no build step beyond wrangler's own bundling.

| Route | What it does |
|---|---|
| `/media/*` | streams R2, edge-cached so repeat hits cost no class-B op |
| `/api/search` | D1 FTS5, bm25-ranked, with `snippet()` highlighting |
| `/api/comments` | GET approved, POST new ones as **pending** |
| `/api/subscribe` | newsletter signups, held in `settings` |
| `/api/login-access/*` | the dashboard's API, session-gated |
| `/login-access/*` | the dashboard shell |
| `/feed`, `/feed/` | serves the generated `/feed/index.xml` |
| anything else | static asset, else a redirect lookup, else the 404 page |

Static pages never invoke the Worker. The exception is `/`, which is in
`run_worker_first` because WordPress's legacy URLs carry their meaning in the
query string (`/?p=123`, `/?s=term`) and asset matching ignores query strings.

### Auth

PBKDF2-SHA256 (210k iterations, WebCrypto). WordPress phpass hashes are not
migrated, so each account that needs access gets a password set:

```bash
node scripts/set-password.mjs deanogude --remote
```

The password is read from the terminal without echoing, so it stays out of
your shell history. Session cookies are HttpOnly/Secure/SameSite=Lax and only
the SHA-256 of the token is stored, so a dump of `sessions` cannot be replayed.

**Roles came across exactly as WordPress had them**, which is worth knowing:
only `deanogude` is an administrator. Every other account — including
Chinazam Ikechi-Uko, who wrote 37 of the 51 posts — is a `subscriber` in the
source database, and subscribers cannot sign in to this admin. Promote whoever
should be writing:

```bash
npx wrangler d1 execute saharanstyles --remote \
  --command "UPDATE users SET role='editor' WHERE login='Chinazam Ikechi-Uko';"
```

### Comments

Nothing is ever published without a human approving it. A submission must pass
Turnstile, a honeypot field, and a 3-per-10-minutes-per-IP limit, and lands as
`pending`. Comments render client-side, so approving one shows up immediately
with no rebuild.

### The admin

`/login-access/` is a dependency-free SPA that follows wp-admin: the same dark menu,
the same blue, list tables with row actions, the Classic Editor layout with a
Publish box, featured image, and category/tag checklists. Screens: Dashboard,
Posts, Media, Pages, Comments, Categories &amp; Tags, Users.

Uploads go straight to R2. SVG is deliberately rejected on upload — the
migrated library holds 23 from Elementor, but accepting new ones means
accepting active content; existing SVGs are served with a sandboxing CSP.

## What the admin can do

Shaped on WordPress, because the brief was that the client should not have to
relearn anything.

| | |
|---|---|
| **Editing** | Visual and Text tabs, media library, featured image, excerpt, SEO fields, permalink |
| **Publishing** | Draft / pending / publish / private, an editable publish date, and scheduling |
| **Revisions** | The last 20 saves per post, restorable |
| **Preview** | Drafts render on demand from the database, using the build's own templates |
| **Lists** | Search, bulk actions, status tabs with counts, Trash |
| **People** | Add and delete contributors, reassign a post's author, change your own password |
| **Settings** | Title, tagline, posts per page, admin email, sender, title template, menu |

### Scheduling

A post with a future *Publish at* parks as a draft; a cron trigger every
fifteen minutes publishes anything due and fires one build for the batch.

A static site has no page until a build writes it, so a schedule needs a
clock — that is the whole reason for the cron. The column is `publish_at`
rather than WordPress's `future` status: `status` carries a CHECK constraint,
SQLite cannot alter one, and adding a value would mean rebuilding a live
table along with its foreign keys and FTS triggers.

### Preview

`/preview/<id>` renders an unpublished post from D1 through
`src/build/templates.mjs` — the same module the build uses, which works
because it imports nothing and so runs under both Node and Workers. What an
editor checks is what readers will get.

Signed-in only, `noindex`, and the session is checked before the post is
looked up, so it cannot be used to find out which ids exist.

### The navigation menu

Editable in Settings as `Label = /path/` lines. Blank falls back to the four
sections in the design. It used to be a literal in `build.mjs`, so adding a
section meant a code change and a developer.

## Adding people

**Users → Add New** creates a contributor: name, username, email, byline and
role. Leave *Give them a password* unticked for someone who only needs a
byline on their stories — an account that cannot sign in is the safer default
and is what most contributors need.

Tick it, or use **New password** on an existing row, and the Worker generates
one and shows it **once**. It is stored only as a PBKDF2 hash, so nothing can
read it back; losing it means issuing another. Sixteen characters from a
31-character alphabet with 0/O and 1/l/I removed — about 79 bits, drawn with
rejection sampling so no letter is likelier than another.

Issuing a new password also deletes that person's sessions. A password changed
because it leaked has to actually lock the holder out, and a live session
would otherwise outlast it.

`scripts/set-password.mjs <username> --remote` still exists and is the better
route when someone wants to choose their own, since it never travels.

## Deleting things

Everything the admin lists can be deleted, and what that means differs by
kind, because the consequences do.

| | Deleting it does |
|---|---|
| **Posts, pages** | moves to the **Trash**, which takes it off the public site and rebuilds. From the Trash tab: **Restore** (as a draft) or **Delete permanently**, which also takes its comments. |
| **Media** | refuses while a post or a byline still points at it, naming each one; confirming again forces it. Removes the R2 object *and* every WordPress-era derivative listed in `sizes`. |
| **Users** | asks what happens to their posts first — reassign to another author, or trash them. Refuses deleting yourself, or the last administrator who can sign in. Their sessions cascade, so they are signed out immediately. |
| **Categories, tags** | removes the label. A post left with no category at all gets Uncategorized, which cannot itself be deleted. |
| **Comments, messages, sign-ups** | deleted outright; they have nothing downstream. |

Two rules shaped this. Nothing a publisher can click **once** destroys
writing — posts take two deliberate steps and sit recoverable in between.
And a delete that changes a published page triggers a rebuild, so the live
site stops showing it immediately rather than whenever the next build runs.

Deleting an author is the one with a hidden edge: `posts.author_id` is
`ON DELETE SET NULL`, so doing it carelessly would strip the byline off every
article they wrote and leave readers looking at "by —". The API refuses with
a 409 listing the other authors until it is told which one inherits the work.

## Rebuilds

Publishing in the admin records the affected paths in `rebuild_queue` and fires
the Workers Builds deploy hook. Editing one post queues **14 paths** (the post,
its category and author archives, their page 2s, the homepage, `/all/`, the
feed and the sitemap).

CI then does a **full rebuild** regardless. Generating all 236 files from the
snapshot takes about a second — noise beside container start and `npm ci` — so
driving the build from the queue would trade nothing measurable for the risk of
leaving a page stale whenever the queue missed an edge. The queue stays as an
audit trail, shown in the admin's Rebuild panel, and the Worker closes it out
when it fires the hook.

Set this as the Workers Builds build command:

```bash
bash scripts/ci-build.sh
```

### The build needs no credentials

Workers Builds authenticates the *deploy* step but gives the *build* command
nothing. A build that read D1 with `wrangler d1 execute --remote` would
therefore need its own `CLOUDFLARE_API_TOKEN` as a build variable — a
long-lived account token, stored in a dashboard, in exchange for content that
is already public.

Instead the build reads `GET /api/export.json` from the running Worker:
published posts and pages, their media, terms and bylines. No drafts, no
comments, no addresses, no `admin_email`; the allow-lists in
`src/worker/routes/export.js` are the boundary. So the build needs Node and a
network route and nothing else, locally or in CI.

D1 reads are metered, so each response is held in the Cloudflare cache under a
key containing `content_version` — bumped centrally by every admin write. A
request costs one row read; only a real content change can force a full scan,
and a visitor cannot vary the cache key. `robots.txt` disallows `/api/` and the
response carries `X-Robots-Tag: noindex`.

`scripts/fetch-content.mjs --via-wrangler` still reads D1 directly for anyone
logged in with `wrangler login`, which is the only way to build *drafts*.

**`wrangler d1 export` is not usable either way.** It refuses any database
holding a virtual table — `posts_fts` is FTS5 — and fails with *"cannot export
databases with virtual tables"*. The snapshot has no FTS table at all: search
runs in the Worker against D1, and the generator never queries it. Replaying it
through `node:sqlite` also means it does not matter whether the build image
ships the `sqlite3` binary.

### Telling whether the build actually ran

Every build writes `/build-info.json` — when it ran, and the `content_version`
it was built from. The admin dashboard reads it through the `ASSETS` binding
and compares it against the current version in D1, so the Publishing panel
says either "Up to date" or "The live site is behind, last built N hours ago".

This exists because the failure it catches is invisible otherwise. A deploy
hook pointed at a Workers Builds project that is not connected to the
repository answers 200 and starts nothing: the admin says "rebuilding", and
the site never changes. That is exactly the state this project has been in.

### Verified

Building from the export reproduces the previous build byte for byte: deploying
it uploaded **1 changed file of 236**, and that file is `/feed/index.xml`, whose
`<lastBuildDate>` is the current time.

## Cloudflare setup

Run `npx wrangler login` first. Nothing here needs an API token pasted anywhere.

```bash
npx wrangler d1 create saharanstyles          # paste the id into wrangler.toml
npx wrangler r2 bucket create saharanstyles-media

# schema, then seeds
npx wrangler d1 migrations apply saharanstyles --remote
for f in seeds/*.sql; do npx wrangler d1 execute saharanstyles --remote --file "$f"; done

# media (dry run first)
scripts/upload-media.sh saharanstyles-media \
  ~/Local\ Sites/saharan/app/public/wp-content/uploads \
  /tmp/wpmig/remote-media seeds/media-manifest.json --dry-run
```

Secrets, set with `wrangler secret put`:

| Name | Used for |
|---|---|
| `TURNSTILE_SECRET_KEY` | spam protection on the comment, contact and newsletter forms |
| `DEPLOY_HOOK_URL` | Workers Builds hook, fired by Publish (use `scripts/set-deploy-hook.sh`) |
| `BREVO_API_KEY` | contact form mail, via Brevo (Workers cannot send mail directly) |

There is deliberately **no session-signing secret**. An admin session is an
opaque 256-bit random token and only its SHA-256 is stored, so a dump of the
sessions table cannot be replayed as a login and there is no key to rotate.

The widget itself was created with `wrangler turnstile widget create`, so both
halves of the key pair came straight out of the CLI and the secret was piped
into `wrangler secret put` without ever being displayed. The public half sits
in `wrangler.toml` under `[vars]`, which is where the build reads it from —
Workers Builds does not put `[vars]` into the build command's environment.

With `TURNSTILE_SECRET_KEY` set the forms fail closed. With it absent they
**degrade** rather than close: the honeypot and the per-IP rate limit still
apply, and the admin dashboard says plainly that spam protection is off. That
is deliberate — nothing those forms accept is published without a person
approving it, so an unprotected form means spam in a moderation queue, while a
closed one means a reader who cannot reach the publication at all.

### Proving mail works, without a session

The admin's **Send test email** button is the everyday check. To exercise the
real path -- the Worker on Cloudflare's edge, the real secret, the real
database -- without an admin password:

```bash
npx wrangler dev --remote --port 8788 --var ALLOW_FORMS_WITHOUT_TURNSTILE:true
curl -X POST http://localhost:8788/api/contact \
  --form-string "name=Check" --form-string "email=you@example.com" \
  --form-string "message=End-to-end check."
npx wrangler d1 execute saharanstyles --remote \
  --command "SELECT name, emailed FROM contact_messages ORDER BY id DESC LIMIT 1"
```

`emailed = 1` means Brevo accepted it. `--remote` runs the Worker on the edge
against the live bindings, and the Turnstile bypass is a flag on that dev
session only -- it is not in `wrangler.toml` and cannot reach the deployed
Worker. Delete the test row afterwards.

This is how the Brevo setup was verified. It is worth more than a send from a
laptop, because the question is whether *the Worker* can reach Brevo: the
account had `Authorised IPs` switched on, which would have refused every send
from Cloudflare's edge while a local test from an allowlisted machine passed.

### Publishing without the dashboard

`npm run publish:site` rebuilds from the live content and deploys. It is the
same two steps Workers Builds runs, so it is the fallback whenever the deploy
hook or the repository connection is not working.

## Local development

```bash
npx wrangler d1 execute saharanstyles --local --file schema/0001_init.sql
npx wrangler d1 execute saharanstyles --local --file schema/0002_fts.sql
for f in seeds/00*.sql; do npx wrangler d1 execute saharanstyles --local --file "$f"; done
npm run build
npx wrangler dev --local --port 8099
```

If an upload run drops a few objects — a handful usually time out — find and
re-send them without repeating the whole upload:

```bash
node scripts/verify-r2.mjs seeds/media-manifest.json \
  "$HOME/Local Sites/saharan/app/public/wp-content/uploads" /tmp/wpmig/remote-media --fix
```

Local D1 and R2 live in `.wrangler/state` and need no login. R2 starts empty,
so media 404s until you push a few objects with
`wrangler r2 object put ... --local`.
