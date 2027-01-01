#!/usr/bin/env bash
# Publish the latest main commit of pi-session-sync into /opt/pi-session-sync.
#
# Lives in the repo so the deploy rules are versioned; it is installed at
# /usr/local/bin/pi-session-sync-deploy. It is triggered on demand right
# after each merge (systemctl start pi-session-sync-deploy.service).
# A run fetches origin/main and exits untouched
# when $APP_DIR/.deployed-rev already names that commit. Otherwise it builds
# the clone first and only then swaps dist/, pwa/, src/, bin/ and package.json
# into the app directory, restarts pi-session-sync.service, waits for /health
# and records the deployed revision. A failed build leaves the running version
# serving and the revision unrecorded, so the next tick retries it.
set -euo pipefail

SRC_DIR="${PI_SYNC_SRC_DIR:-/opt/pi-session-sync-src}"
APP_DIR="${PI_SYNC_APP_DIR:-/opt/pi-session-sync}"
DEPLOY_KEY="${PI_SYNC_DEPLOY_KEY:-$HOME/.ssh/id_ed25519_pi_session_sync}"
NODE_BIN_DIR="${PI_SYNC_NODE_BIN_DIR:-$HOME/.local/share/pi-node/current/bin}"
export PATH="$NODE_BIN_DIR:$PATH"
export GIT_SSH_COMMAND="ssh -i $DEPLOY_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes"

cd "$SRC_DIR"
git fetch --quiet origin main
remote_rev="$(git rev-parse origin/main)"
deployed_rev="$(cat "$APP_DIR/.deployed-rev" 2>/dev/null || true)"
if [ "$deployed_rev" = "$remote_rev" ]; then
  echo "up to date: $remote_rev"
  exit 0
fi

# A commit that keeps failing is retried on a 15-minute window instead of
# rebuilding on every two-minute tick.
if [ "$(cat "$APP_DIR/.failed-rev" 2>/dev/null || true)" = "$remote_rev" ] \
  && [ "$(date +%s)" -lt "$(cat "$APP_DIR/.failed-until" 2>/dev/null || echo 0)" ]; then
  echo "skipping $remote_rev: failed recently, retrying later"
  exit 0
fi

# The clone is a scratch build tree: a failed build must leave no dirty file
# behind, and must not mark the revision as deployed (that file is the only
# record of what is live, written after the health check). A failure inside
# the swap below rolls the live directories back before exiting.
swapping=0
deploying=0
on_exit() {
  rc=$?
  if [ "$swapping" = 1 ]; then rollback; fi
  git -C "$SRC_DIR" restore --source=HEAD -- client/src/version.ts 2>/dev/null || true
  if [ "$rc" -ne 0 ] && [ "$deploying" = 1 ]; then
    echo "$remote_rev" > "$APP_DIR/.failed-rev"
    echo "$(( $(date +%s) + 900 ))" > "$APP_DIR/.failed-until"
  fi
}
trap on_exit EXIT

echo "deploying ${deployed_rev:-none} -> $remote_rev"
deploying=1
git checkout --quiet --detach --force "$remote_rev"

# Determine whether any backend/daemon/extension files changed since the
# currently deployed commit. The daemon reads pwa/ files fresh from disk on
# every request, so frontend-only updates hot-swap pwa/ without restarting
# pi-session-sync.service (keeping all running Pi sessions and subagents alive).
needs_backend_restart=1
if [ -n "$deployed_rev" ] && git cat-file -e "${deployed_rev}^{commit}" 2>/dev/null; then
  changed_files="$(git diff --name-only "$deployed_rev" "$remote_rev")"
  if [ -n "$changed_files" ] && ! printf '%s\n' "$changed_files" | grep -qE '^(src/|bin/|package\.json$|package-lock\.json$|tsconfig\.json$)'; then
    needs_backend_restart=0
  fi
fi

if [ "$needs_backend_restart" = 0 ]; then
  echo "frontend-only change detected: updating pwa/ without restarting pi-session-sync.service"
  (cd client && npm ci --no-audit --no-fund && npm run deploy)

  stage="$APP_DIR/.stage"
  rm -rf "$stage"
  mkdir -p "$stage"
  cp -a pwa "$stage/pwa"

  rollback() {
    if [ -d "$APP_DIR/pwa.old" ]; then
      rm -rf "$APP_DIR/pwa"
      mv "$APP_DIR/pwa.old" "$APP_DIR/pwa"
    fi
    rm -rf "$stage"
  }

  swapping=1
  if [ ! -e "$APP_DIR/pwa" ] && [ -e "$APP_DIR/pwa.old" ]; then
    mv "$APP_DIR/pwa.old" "$APP_DIR/pwa"
  fi
  rm -rf "$APP_DIR/pwa.old"
  mv "$APP_DIR/pwa" "$APP_DIR/pwa.old"
  mv "$stage/pwa" "$APP_DIR/pwa"
  rm -rf "$stage"
  swapping=0

  if ! curl -fsS --retry 5 --retry-delay 1 --retry-connrefused http://127.0.0.1:42771/health >/dev/null; then
    echo "health check failed after frontend hot-swap of $remote_rev; rolling back pwa/ and restarting $SERVICE" >&2
    swapping=1
    rollback
    swapping=0
    systemctl restart "$SERVICE" || true
    exit 1
  fi
  rm -rf "$APP_DIR/pwa.old"
  echo "hot-swapped frontend $remote_rev (zero sessions restarted)"
else
  npm ci --no-audit --no-fund
  npm run build
  (cd client && npm ci --no-audit --no-fund && npm run deploy)

  stage="$APP_DIR/.stage"
  rm -rf "$stage"
  mkdir -p "$stage/bin"
  cp -a dist "$stage/dist"
  cp -a pwa "$stage/pwa"
  cp -a src "$stage/src"
  install -m755 bin/pi-session-sync "$stage/bin/pi-session-sync"

  rollback() {
    for entry in dist pwa src bin; do
      if [ -d "$APP_DIR/$entry.old" ]; then
        rm -rf "$APP_DIR/$entry"
        mv "$APP_DIR/$entry.old" "$APP_DIR/$entry"
      fi
    done
    if [ -f "$APP_DIR/package.json.old" ]; then
      mv "$APP_DIR/package.json.old" "$APP_DIR/package.json"
    fi
    rm -rf "$stage"
    sudo /usr/bin/systemctl restart pi-session-sync.service || true
  }

  swapping=1
  for entry in dist pwa src bin; do
    # Heal a live path left missing by a previous partial swap before touching it.
    if [ ! -e "$APP_DIR/$entry" ] && [ -e "$APP_DIR/$entry.old" ]; then
      mv "$APP_DIR/$entry.old" "$APP_DIR/$entry"
    fi
    rm -rf "$APP_DIR/$entry.old"
    mv "$APP_DIR/$entry" "$APP_DIR/$entry.old"
    mv "$stage/$entry" "$APP_DIR/$entry"
  done
  cp -a "$APP_DIR/package.json" "$APP_DIR/package.json.old"
  install -m644 package.json "$APP_DIR/package.json"
  rm -rf "$stage"
  swapping=0

  if ! sudo /usr/bin/systemctl restart pi-session-sync.service \
    || ! curl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:42771/health >/dev/null; then
    echo "deploy of $remote_rev failed its health check; restoring the previous version" >&2
    swapping=1
    rollback
    swapping=0
    exit 1
  fi
  rm -rf "$APP_DIR/dist.old" "$APP_DIR/pwa.old" "$APP_DIR/src.old" "$APP_DIR/bin.old" "$APP_DIR/package.json.old"
  echo "deployed $remote_rev"
fi

# Self-update: the running copy is the old inode, so replacing it is safe.
# Recording the revision comes after it, so a failed install is retried.
if ! cmp -s scripts/vps-deploy.sh /usr/local/bin/pi-session-sync-deploy; then
  sudo /usr/bin/install -m755 "$SRC_DIR/scripts/vps-deploy.sh" /usr/local/bin/pi-session-sync-deploy
  echo "deploy script updated"
fi
echo "$remote_rev" > "$APP_DIR/.deployed-rev"
deploying=0
rm -f "$APP_DIR/.failed-rev" "$APP_DIR/.failed-until"
# A merge may have landed while this run built: re-check origin/main and
# re-run so back-to-back merges are not coalesced into this snapshot.
git fetch --quiet origin main
if [ "$(git rev-parse origin/main)" != "$remote_rev" ]; then exec "$0"; fi
