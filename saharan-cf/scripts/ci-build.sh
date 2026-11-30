#!/usr/bin/env bash
# The build Workers Builds runs. Set it as the project's build command:
#
#   bash scripts/ci-build.sh
#
# Pulls the content out of D1, regenerates the site, and leaves dist/ for
# `wrangler deploy` to upload as static assets.
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME="${D1_NAME:-saharanstyles}"
SNAPSHOT="${SNAPSHOT:-.build/d1.sqlite}"
mkdir -p "$(dirname "$SNAPSHOT")"

echo "==> exporting $DB_NAME from D1"
# A SQL dump, replayed into a local SQLite file: the generator only ever reads
# a .sqlite, so the build needs no D1 binding and no network beyond this step.
npx wrangler d1 export "$DB_NAME" --remote --output ".build/d1.sql"
rm -f "$SNAPSHOT"
sqlite3 "$SNAPSHOT" < ".build/d1.sql"

# Which paths are stale? The Worker queues them when a post is published.
# An empty queue, or FULL_BUILD=1, means regenerate everything.
ONLY_ARGS=()
if [ "${FULL_BUILD:-0}" != "1" ]; then
  while IFS= read -r path; do
    [ -n "$path" ] && ONLY_ARGS+=(--only "$path")
  done < <(sqlite3 "$SNAPSHOT" "SELECT DISTINCT path FROM rebuild_queue WHERE done_at IS NULL;")
fi

if [ ${#ONLY_ARGS[@]} -gt 0 ] && [ -d dist ]; then
  echo "==> incremental build: ${#ONLY_ARGS[@]} path(s)"
  node src/build/build.mjs --db "$SNAPSHOT" --out dist "${ONLY_ARGS[@]}"
else
  echo "==> full build"
  node src/build/build.mjs --db "$SNAPSHOT" --out dist --clean
fi

# Mark the queue drained. Done after the build so a failed build retries them.
npx wrangler d1 execute "$DB_NAME" --remote \
  --command "UPDATE rebuild_queue SET done_at = datetime('now') WHERE done_at IS NULL;" >/dev/null

echo "==> dist/ ready ($(find dist -name '*.html' | wc -l | tr -d ' ') pages)"
