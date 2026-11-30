#!/usr/bin/env bash
# The build Workers Builds runs. Set it as the project's build command:
#
#   bash scripts/ci-build.sh
#
# Pulls the content out of D1, regenerates the site, and leaves dist/ for
# `wrangler deploy` to upload as static assets.
#
# Node is the only requirement — the SQL dump is replayed through node:sqlite
# rather than the sqlite3 CLI, which the build image may not ship.
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME="${D1_NAME:-saharanstyles}"
# The generator renders the Turnstile widget only when it has the public site
# key; wrangler.toml holds it under [vars], Workers Builds exposes it as env.
export TURNSTILE_SITE_KEY="${TURNSTILE_SITE_KEY:-}"
WORK="${WORK:-.build}"
SNAPSHOT="$WORK/d1.sqlite"
mkdir -p "$WORK"

# Not `wrangler d1 export`: it refuses any database with a virtual table, and
# posts_fts is FTS5. fetch-content.mjs reads the content tables with SELECTs.
echo "==> reading $DB_NAME from D1"
node scripts/fetch-content.mjs "$SNAPSHOT"

# Which paths are stale? The Worker queues them when a post is published.
# An empty queue, or FULL_BUILD=1, means regenerate everything.
ONLY_ARGS=()
if [ "${FULL_BUILD:-0}" != "1" ] && [ -d dist ]; then
  while IFS= read -r path; do
    [ -n "$path" ] && ONLY_ARGS+=(--only "$path")
  done < <(node scripts/fetch-content.mjs --queue-only)
fi

if [ ${#ONLY_ARGS[@]} -gt 0 ]; then
  echo "==> incremental build: $(( ${#ONLY_ARGS[@]} / 2 )) path(s)"
  node src/build/build.mjs --db "$SNAPSHOT" --out dist "${ONLY_ARGS[@]}"
else
  echo "==> full build"
  node src/build/build.mjs --db "$SNAPSHOT" --out dist --clean
fi

# Mark the queue drained. Done after the build so a failed build retries them.
npx wrangler d1 execute "$DB_NAME" --remote -y \
  --command "UPDATE rebuild_queue SET done_at = datetime('now') WHERE done_at IS NULL;" >/dev/null

echo "==> dist/ ready ($(find dist -name '*.html' | wc -l | tr -d ' ') pages)"
