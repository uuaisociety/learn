#!/usr/bin/env bash
# Plan §7: this repository is PUBLIC (AGPL). The private plan, evals, deploy manifests, runbooks, legal drafts
# and secrets belong in the private `ops` repo. Fail if any of them is tracked here.
# Usage: public-repo-guard.sh   (run from the repository root; checks every tracked file)
set -euo pipefail

forbidden='^(docs/plan[^/]*|eval/.*|ops/.*|runbooks/.*|legal/.*|backup/.*|loadtest/.*|status/.*|www/.*|deploy/(compose|k8s|quarry|promote)/.*)$'
secrets='(^|/)\.env($|\.)|(^|/)secrets/.*\.env$|(^|/)[^/]+\.env$'
secrets_ok='\.env\.example$'

found=0
while IFS= read -r f; do
  if [[ "$f" =~ $forbidden ]]; then
    echo "::error file=$f::private path in the public app repo (plan §7): $f"
    found=1
  elif [[ "$f" =~ $secrets && ! "$f" =~ $secrets_ok ]]; then
    echo "::error file=$f::env file tracked in the public app repo: $f"
    found=1
  fi
done < <(git ls-files)

if [ "$found" -ne 0 ]; then
  echo "Move these files to the private ops repo (plan §7) and remove them from this one." >&2
  exit 1
fi
echo "public-repo guard: ok"
