#!/usr/bin/env bash
# Runs on the API server. Releases one commit of main, and goes back to the
# previous one if the new one does not come up.
#   deploy-server.sh <full commit id>
set -euo pipefail

sha=${1:-}
app_dir=${APP_DIR:-/var/www/aivil-api}
port=${PORT:-3002}

[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "Give the full 40-character commit id to deploy." >&2; exit 2; }
cd "$app_dir"
previous=$(git rev-parse HEAD)
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "The server copy has local changes. Nothing was changed." >&2; exit 2; }
git fetch --quiet origin main
git merge-base --is-ancestor "$sha" origin/main || { echo "That commit is not on main. Nothing was changed." >&2; exit 2; }

healthy() {
  for _ in $(seq 1 "${HEALTH_TRIES:-15}"); do
    sleep "${HEALTH_WAIT:-2}"
    # /test answers 200 either way, so read what it says about the database.
    curl -fsS --max-time 5 "http://127.0.0.1:$port/test" 2>/dev/null | grep -q '"db":"connected"' && return 0
  done
  return 1
}

release() {
  git checkout --quiet --detach "$1" &&
  npm ci --omit=dev --no-audit --no-fund &&
  pm2 restart aivil-api --update-env &&
  healthy
}

if release "$sha"; then
  echo "Deployed $sha (was $previous)."
  exit 0
fi

echo "The release failed. Going back to $previous." >&2
if release "$previous"; then
  echo "Rolled back to $previous." >&2
else
  echo "ROLLBACK FAILED. The server needs attention now." >&2
fi
exit 1
