#!/usr/bin/env bash
# Store the Brevo API key as a Worker secret.
#
#   scripts/set-brevo-key.sh              # reads the clipboard (macOS)
#   scripts/set-brevo-key.sh < key.txt    # or from a file / pipe
#   scripts/set-brevo-key.sh --check      # verify it, store nothing
#
# The key is checked against Brevo before it is stored, by calling
# GET /v3/account with it. A key that is wrong, revoked or for the wrong
# account fails here, in front of you, rather than three days later as a
# contact-form message that quietly never arrived.
#
# It also lists the account's verified senders, because that is the one thing
# Brevo's send documentation does not tell you: mail from an address that is
# not verified is refused, and `mail_from` in settings has to be one of these.
#
# The key is never echoed, never passed as an argument, and never reaches the
# process list: curl reads both the URL and the header from a config file on
# stdin, and wrangler reads the value from a pipe.
set -euo pipefail
cd "$(dirname "$0")/.."

CHECK_ONLY=0
[ "${1:-}" = "--check" ] && { CHECK_ONLY=1; shift; }

# Read stdin only when it really carries something -- a pipe or a file
# redirect. `[ -t 0 ]` alone is not enough: run from a tool or a cron job,
# stdin is neither a terminal nor a pipe, and `cat` waits forever.
if [ -p /dev/stdin ] || [ -f /dev/stdin ]; then
  KEY="$(cat)"; SOURCE="stdin"
elif command -v pbpaste >/dev/null; then
  KEY="$(pbpaste)"; SOURCE="clipboard"
else
  echo "No clipboard tool here; pipe the key in instead:" >&2
  echo "  scripts/set-brevo-key.sh < key.txt" >&2
  exit 1
fi

KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
[ -n "$KEY" ] || { echo "Nothing in the $SOURCE. Copy the key first." >&2; exit 1; }

# Shape first, so an obviously-wrong paste does not become an API call.
case "$KEY" in
  xkeysib-*) ;;
  http*)  echo "That is a URL, not an API key -- the clipboard still has something else." >&2; exit 1 ;;
  *)      echo "Brevo v3 keys start with \"xkeysib-\"; this one does not." >&2
          echo "Get it from Brevo -> SMTP & API -> API keys." >&2
          exit 1 ;;
esac
echo "read a key from the $SOURCE (${#KEY} characters, xkeysib- prefix)"

ask() {  # ask <path>  -- key goes via a curl config file, never via argv
  printf 'url = "https://api.brevo.com/v3/%s"\nheader = "api-key: %s"\nheader = "accept: application/json"\n' \
    "$1" "$KEY" | curl -sS -K - -w '\n%{http_code}'
}

echo "==> checking the key against Brevo"
ACCOUNT="$(ask account)"
STATUS="$(printf '%s' "$ACCOUNT" | tail -n1)"
BODY="$(printf '%s' "$ACCOUNT" | sed '$d')"

if [ "$STATUS" != "200" ]; then
  echo >&2
  echo "Brevo rejected the key (HTTP $STATUS)." >&2
  printf '%s' "$BODY" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const j=JSON.parse(s);console.error("  "+(j.code?j.code+": ":"")+(j.message||s));}catch{console.error("  "+s.slice(0,200));}});' >&2 || true
  echo >&2
  echo "Nothing was stored." >&2
  exit 1
fi

printf '%s' "$BODY" | node -e '
let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{
  const a=JSON.parse(s);
  console.log(`    account: ${a.companyName||"(no company name)"} <${a.email}>`);
  const plan=(a.plan||[]).map(p=>`${p.type}${p.credits!=null?" ("+p.credits+" credits)":""}`).join(", ");
  if (plan) console.log(`    plan:    ${plan}`);
});'

echo "==> verified senders (mail_from must be one of these)"
SENDERS="$(ask senders)"
printf '%s' "$SENDERS" | sed '$d' | node -e '
let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{
  let j; try { j=JSON.parse(s); } catch { console.log("    (could not read the sender list)"); return; }
  const list=j.senders||[];
  if (!list.length) { console.log("    none yet -- add one in Brevo -> Senders, or mail will be refused"); return; }
  for (const x of list) console.log(`    ${x.active?"[active]  ":"[inactive]"} ${x.name} <${x.email}>`);
});' || echo "    (sender list unavailable)"

if [ "$CHECK_ONLY" = "1" ]; then
  echo
  echo "--check: nothing stored."
  exit 0
fi

echo "==> storing"
printf '%s' "$KEY" | npx wrangler secret put BREVO_API_KEY
echo
echo 'Stored. Set mail_from to one of the verified senders above if the default'
echo '(noreply@saharanstyles.com) is not among them, then send a test from'
echo 'the admin: /login-access/#/messages -> "Send test email".'
