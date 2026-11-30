#!/usr/bin/env bash
# Upload the media library to R2, preserving the WordPress year/month layout so
# the keys match the /media/<path> URLs baked into the converted post HTML.
#
# Requires `npx wrangler login` to have been run. No API tokens are handled here.
#
# Usage: scripts/upload-media.sh <bucket> <uploads-dir> <remote-media-dir> <manifest.json> [--dry-run]
set -euo pipefail

BUCKET="${1:?bucket name}"
UPLOADS="${2:?uploads dir}"
REMOTE="${3:?remote-media dir}"
MANIFEST="${4:?media-manifest.json}"
DRY="${5:-}"
CONCURRENCY="${CONCURRENCY:-8}"

content_type() {
  case "${1##*.}" in
    jpg|jpeg) echo image/jpeg ;;
    png)      echo image/png ;;
    gif)      echo image/gif ;;
    webp)     echo image/webp ;;
    # Explicit, because R2 will not infer it and the library holds 23 SVGs.
    svg)      echo image/svg+xml ;;
    avif)     echo image/avif ;;
    pdf)      echo application/pdf ;;
    *)        echo application/octet-stream ;;
  esac
}
export -f content_type

put_one() { # put_one <local-file> <r2-key>
  local file="$1" key="$2"
  if [ ! -f "$file" ]; then echo "  MISSING $file" >&2; return 0; fi
  if [ -n "${DRY_RUN:-}" ]; then echo "  would put $key ($(content_type "$key"))"; return 0; fi
  "${WRANGLER:-npx wrangler}" r2 object put "${BUCKET_NAME}/${key}" \
      --file "$file" \
      --content-type "$(content_type "$key")" \
      --cache-control "public, max-age=31536000, immutable" \
      --remote >/dev/null 2>&1 \
    && echo "  ok  $key" \
    || { echo "  FAIL $key" >&2; return 1; }
}
export -f put_one

export BUCKET_NAME="$BUCKET"
[ "$DRY" = "--dry-run" ] && export DRY_RUN=1

# Build a NUL-separated "<local-path>\0<r2-key>" work list. NUL rather than
# tabs or newlines because the uploads live under "~/Local Sites/", so the
# paths contain spaces and xargs would otherwise split them mid-path.
WORK=$(mktemp)
trap 'rm -f "$WORK"' EXIT
node -e '
  const fs = require("fs");
  const m = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const [uploads, remote] = process.argv.slice(3);
  const out = [];
  for (const k of m.uploads) out.push(`${uploads}/${k}`, k);
  for (const k of m.rescued) out.push(`${remote}/files/${k.replace(/^rescued\//, "")}`, k);
  fs.writeFileSync(process.argv[1], out.join("\0") + "\0");
' "$WORK" "$MANIFEST" "$UPLOADS" "$REMOTE"

TOTAL=$(( $(tr -cd '\0' < "$WORK" | wc -c | tr -d ' ') / 2 ))
echo "uploading $TOTAL objects to r2://$BUCKET (concurrency $CONCURRENCY)${DRY_RUN:+ [dry run]}"

# shellcheck disable=SC2016
xargs -0 -P "$CONCURRENCY" -n 2 bash -c 'put_one "$0" "$1"' < "$WORK" || true

echo "done"
