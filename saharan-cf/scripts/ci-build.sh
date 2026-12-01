#!/usr/bin/env bash
# The build Workers Builds runs. Set it as the project's build command:
#
#   bash scripts/ci-build.sh
#
# It needs Node and nothing else: no Cloudflare API token, no `wrangler login`,
# no build secrets. The published content comes from the running Worker's
# /api/export.json (see src/worker/routes/export.js), and Workers Builds
# authenticates the deploy step itself.
#
# Every CI build is a full rebuild. Generating the whole site takes a couple of
# seconds, which is nothing beside container start, so the alternative -- an
# incremental build driven by the rebuild queue -- would trade that for the risk
# of leaving a page stale whenever the queue missed an edge. `--only` is still
# in the generator for local work.
set -euo pipefail
cd "$(dirname "$0")/.."

# The generator renders the Turnstile widget only when it has the public site
# key; wrangler.toml holds it under [vars], Workers Builds exposes it as env.
export TURNSTILE_SITE_KEY="${TURNSTILE_SITE_KEY:-}"
WORK="${WORK:-.build}"
SNAPSHOT="$WORK/d1.sqlite"
mkdir -p "$WORK"

echo "==> reading published content from the live Worker"
node scripts/fetch-content.mjs "$SNAPSHOT"

echo "==> full build"
node src/build/build.mjs --db "$SNAPSHOT" --out dist --clean

PAGES=$(find dist -name '*.html' | wc -l | tr -d ' ')
echo "==> dist/ ready ($PAGES pages)"

# A build that produced almost nothing would otherwise deploy an empty site
# over a working one. The real count is in the low hundreds.
if [ "$PAGES" -lt 20 ]; then
  echo "Refusing to deploy: only $PAGES pages were generated." >&2
  exit 1
fi
