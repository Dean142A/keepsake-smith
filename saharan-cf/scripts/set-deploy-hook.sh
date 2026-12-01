#!/usr/bin/env bash
# Store the Workers Builds deploy hook, without typing into a hidden prompt.
#
#   scripts/set-deploy-hook.sh              # reads the clipboard (macOS)
#   scripts/set-deploy-hook.sh < hook.txt   # or from a file / pipe
#
# `wrangler secret put` prompts with masked input, and a paste into that prompt
# can arrive truncated -- which is how a 90-character URL ended up stored as
# something that would not parse. This pipes the value straight through and,
# more usefully, checks the shape BEFORE storing it, so a bad paste is caught
# here rather than discovered later as a 502 from the admin.
#
# The URL is never echoed: its id is the credential.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -t 0 ]; then
  command -v pbpaste >/dev/null || { echo "No clipboard tool; pipe the URL in instead." >&2; exit 1; }
  VALUE="$(pbpaste)"
  SOURCE="clipboard"
else
  VALUE="$(cat)"
  SOURCE="stdin"
fi

# Strip every kind of whitespace, including the newline a copy often carries.
VALUE="$(printf '%s' "$VALUE" | tr -d '[:space:]')"
LEN=${#VALUE}

echo "read ${LEN} characters from ${SOURCE}"

if [ "$LEN" -eq 0 ]; then
  echo "Nothing there. Copy the hook URL first." >&2
  exit 1
fi

EXPECTED='^https://api\.cloudflare\.com/client/v4/workers/builds/deploy_hooks/[0-9a-zA-Z-]+$'
if ! printf '%s' "$VALUE" | grep -qE "$EXPECTED"; then
  echo >&2
  echo "That does not look like a Workers Builds deploy hook." >&2
  echo >&2
  echo "  expected: https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/<id>" >&2
  echo "  got:      ${LEN} characters starting \"$(printf '%s' "$VALUE" | cut -c1-8)\"" >&2
  echo >&2
  echo "Create one at: Workers & Pages -> saharanstyles -> Settings -> Builds" >&2
  echo "               -> Deploy Hooks -> Create (name it, branch main), then copy." >&2
  echo >&2
  echo "Nothing was stored." >&2
  exit 1
fi

echo "shape looks right (${LEN} chars, api.cloudflare.com, deploy_hooks/<id>)"
printf '%s' "$VALUE" | npx wrangler secret put DEPLOY_HOOK_URL
echo
echo "Stored. Now click \"Rebuild the site now\" in /login-access/."
