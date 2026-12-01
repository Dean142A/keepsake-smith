#!/usr/bin/env bash
# Store the Workers Builds deploy hook, without typing into a hidden prompt.
#
#   scripts/set-deploy-hook.sh              # reads the clipboard (macOS)
#   scripts/set-deploy-hook.sh < hook.txt   # or from a file / pipe
#   scripts/set-deploy-hook.sh --check      # say what is there, store nothing
#
# `wrangler secret put` prompts with masked input, so you cannot see what you
# stored until something fails much later -- in this project, as a bare 502
# from the admin, a day after the fact. This checks the value first and says
# what it found when it refuses.
#
# What it reports is the shape, never the value: the id in the URL is the
# credential, so ids are masked before anything is printed. Knowing it was a
# link to one of your own posts is the fact that unsticks you; the id is not.
set -euo pipefail
cd "$(dirname "$0")/.."

CHECK_ONLY=0
[ "${1:-}" = "--check" ] && { CHECK_ONLY=1; shift; }

# Read stdin only when it is really carrying something -- a pipe or a file
# redirect. `[ -t 0 ]` alone is not enough in either direction: run from a
# tool or a cron job, stdin is neither a terminal nor a pipe, and `cat` sits
# there forever waiting for an EOF that never comes.
if [ -p /dev/stdin ] || [ -f /dev/stdin ]; then
  VALUE="$(cat)"; SOURCE="stdin"
elif command -v pbpaste >/dev/null; then
  VALUE="$(pbpaste)"; SOURCE="clipboard"
else
  echo "No clipboard tool here; pipe the URL in instead:" >&2
  echo "  scripts/set-deploy-hook.sh < hook.txt" >&2
  exit 1
fi

# Strip every kind of whitespace, including the newline a copy often carries.
VALUE="$(printf '%s' "$VALUE" | tr -d '[:space:]')"
[ -n "$VALUE" ] || { echo "Nothing in the $SOURCE. Copy the hook URL first." >&2; exit 1; }

# Node does the parsing: shell string-matching on URLs is how you end up
# accepting https://api.cloudflare.com.evil.example/.
VERDICT="$(printf '%s' "$VALUE" | node -e '
let v = ""; process.stdin.on("data", (c) => (v += c)).on("end", () => {
  v = v.trim();
  let u;
  try { u = new URL(v); } catch { return say("unparseable", `${v.length} characters, not a URL`); }
  // Mask anything that could be the secret half before printing. Path words
  // are spelled out: masking "deploy_hooks" too made the one line that is
  // supposed to tell you what you copied say nothing useful.
  const KNOWN = /^(deploy_hooks|deploy_hook|webhooks|accounts|workers|services|client|builds|scripts|pages|production)$/;
  const mask = (s) => s.replace(/[0-9a-zA-Z_-]{12,}/g, (w) => (KNOWN.test(w) ? w : "<id>"));
  const where = `${u.protocol}//${u.hostname}${mask(u.pathname)}${mask(u.search)}`;
  if (u.protocol !== "https:") return say("bad-scheme", where);
  if (u.hostname !== "api.cloudflare.com") return say("wrong-host", where);
  // The path is only a hint: Cloudflare has shipped more than one shape for
  // this URL, so an unexpected one is worth mentioning, not worth refusing.
  const odd = !/deploy_hook/.test(u.pathname + u.search);
  say(odd ? "ok-unusual" : "ok", where);
});
function say(code, detail) { console.log(code + "\t" + detail); }
')"

CODE="${VERDICT%%	*}"
SHAPE="${VERDICT#*	}"

case "$CODE" in
  ok)         echo "looks right: $SHAPE" ;;
  ok-unusual) echo "host is right, path is not the one I expected: $SHAPE"
              echo "Storing it anyway -- only the host matters for safety." ;;
  *)
    echo >&2
    case "$CODE" in
      unparseable) echo "That is not a URL at all ($SHAPE)." >&2 ;;
      bad-scheme)  echo "That is not an https URL: $SHAPE" >&2 ;;
      wrong-host)  echo "That points at ${SHAPE}, which is not Cloudflare." >&2
                   echo "A copy that did not take leaves whatever you copied before -- often" >&2
                   echo "the page you were last looking at." >&2 ;;
    esac
    echo >&2
    echo "The hook lives at: Workers & Pages -> saharanstyles -> Settings -> Builds" >&2
    echo "                   -> Deploy Hooks -> Create (name it, branch main)" >&2
    echo "Then use the copy button next to it rather than selecting the text." >&2
    echo >&2
    echo "Nothing was stored." >&2
    exit 1 ;;
esac

if [ "$CHECK_ONLY" = "1" ]; then
  echo "--check: nothing stored."
  exit 0
fi

printf '%s' "$VALUE" | npx wrangler secret put DEPLOY_HOOK_URL
echo
echo 'Stored. Open /login-access/ -- the Publishing panel will say whether the'
echo 'live site is up to date, and "Rebuild the site now" should move it.'
