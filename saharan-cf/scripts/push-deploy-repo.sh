#!/usr/bin/env bash
#
# Publish this directory to the repository Workers Builds actually watches.
#
# This project lives at saharan-cf/ inside the `keepsake-smith` monorepo, but
# Cloudflare builds from a *different* repository, `Dean142A/saharanstyles`,
# where these files sit at the root. Committing and pushing the monorepo does
# nothing at all: Cloudflare never sees it, no build runs, no check run
# appears, and the live site simply stays where it was. That is not a visible
# failure anywhere -- the push succeeds, the monorepo's own CI may even go
# green -- which is exactly why it is worth a script instead of a paragraph
# somebody has to remember.
#
#   scripts/push-deploy-repo.sh            publish HEAD
#   scripts/push-deploy-repo.sh --dry-run  show what would be pushed
#
# A build takes about 80 seconds end to end. Check it with:
#   gh api repos/Dean142A/saharanstyles/commits/main/check-runs --jq '.check_runs[0]|{status,conclusion}'
#   curl -s https://www.saharanstyles.com/build-info.json

set -euo pipefail

DEPLOY_REPO="https://github.com/Dean142A/saharanstyles.git"
DEPLOY_BRANCH="main"
PREFIX="saharan-cf"

cd "$(git rev-parse --show-toplevel)"

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is not clean. Commit first — the split publishes commits," >&2
  echo "not your working directory, so uncommitted edits would be left behind." >&2
  exit 1
fi

echo "Splitting $PREFIX/ out of $(git rev-parse --abbrev-ref HEAD)…"
# No --rejoin. It speeds later splits up by leaving a merge commit behind on
# the working branch, and this history has never carried one; adding it now
# would put a commit in the monorepo that nobody asked for.
SPLIT=$(git subtree split --prefix="$PREFIX" 2>/dev/null | tail -1)
[ -n "$SPLIT" ] || { echo "subtree split produced nothing" >&2; exit 1; }

REMOTE=$(git ls-remote "$DEPLOY_REPO" "refs/heads/$DEPLOY_BRANCH" | cut -f1)
echo "  split:  $SPLIT"
echo "  remote: ${REMOTE:-(empty branch)}"

if [ "$SPLIT" = "$REMOTE" ]; then
  echo "Already published — nothing to push."
  exit 0
fi

# Refuse anything that is not a fast-forward rather than offering --force.
# Someone else's publish is the likeliest reason, and overwriting it silently
# is how work disappears.
if [ -n "$REMOTE" ] && ! git merge-base --is-ancestor "$REMOTE" "$SPLIT"; then
  echo "Refusing: $DEPLOY_BRANCH is not an ancestor of this split." >&2
  echo "The deploy repo has commits this history does not. Reconcile by hand." >&2
  exit 1
fi

if [ "${1:-}" = "--dry-run" ]; then
  echo "Would push $SPLIT -> $DEPLOY_BRANCH"
  git log --oneline "${REMOTE:+$REMOTE..}$SPLIT"
  exit 0
fi

git push "$DEPLOY_REPO" "$SPLIT:$DEPLOY_BRANCH"
echo
echo "Pushed. A build takes about 80 seconds."
