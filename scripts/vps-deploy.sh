#!/usr/bin/env bash
# Publish the latest main commit of pi-session-sync into /opt/pi-session-sync.
#
# Lives in the repo so the deploy rules are versioned; it is installed at
# /usr/local/bin/pi-session-sync-deploy, where pi-session-sync-deploy.timer
# runs it every two minutes. A run fetches origin/main and exits untouched
# when HEAD already matches. Otherwise it builds the clone first and only
# then swaps dist/, pwa/, src/, bin/ and package.json into the app directory,
# restarts pi-session-sync.service and waits for /health. A failure before the
# swap leaves the running version serving.
set -euo pipefail

SRC_DIR="${PI_SYNC_SRC_DIR:-/opt/pi-session-sync-src}"
APP_DIR="${PI_SYNC_APP_DIR:-/opt/pi-session-sync}"
DEPLOY_KEY="${PI_SYNC_DEPLOY_KEY:-$HOME/.ssh/id_ed25519_pi_session_sync}"
NODE_BIN_DIR="${PI_SYNC_NODE_BIN_DIR:-$HOME/.local/share/pi-node/current/bin}"
export PATH="$NODE_BIN_DIR:$PATH"
export GIT_SSH_COMMAND="ssh -i $DEPLOY_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"

cd "$SRC_DIR"
git fetch --quiet origin main
local_rev="$(git rev-parse HEAD)"
remote_rev="$(git rev-parse origin/main)"
if [ "$local_rev" = "$remote_rev" ]; then
  echo "up to date: $local_rev"
  exit 0
fi

echo "deploying $local_rev -> $remote_rev"
git checkout --quiet --detach "$remote_rev"
npm ci --no-audit --no-fund
npm run build
(cd client && npm ci --no-audit --no-fund && npm run deploy)
# stamp-version rewrites the tracked version.ts; the clone stays clean.
git restore client/src/version.ts

stage="$APP_DIR/.stage"
rm -rf "$stage"
mkdir -p "$stage/bin"
cp -a dist "$stage/dist"
cp -a pwa "$stage/pwa"
cp -a src "$stage/src"
cp -a package.json "$stage/package.json"
install -m755 bin/pi-session-sync "$stage/bin/pi-session-sync"

for entry in dist pwa src bin; do
  rm -rf "$APP_DIR/$entry.old"
  mv "$APP_DIR/$entry" "$APP_DIR/$entry.old"
  mv "$stage/$entry" "$APP_DIR/$entry"
  rm -rf "$APP_DIR/$entry.old"
done
install -m644 package.json "$APP_DIR/package.json"
rm -rf "$stage"

sudo systemctl restart pi-session-sync.service
curl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:42771/health >/dev/null
echo "deployed $remote_rev"

# Self-update: the running copy is the old inode, so replacing it is safe.
if ! cmp -s scripts/vps-deploy.sh /usr/local/bin/pi-session-sync-deploy; then
  sudo install -m755 scripts/vps-deploy.sh /usr/local/bin/pi-session-sync-deploy
  echo "deploy script updated"
fi
