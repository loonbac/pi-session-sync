#!/usr/bin/env bash
# One-time provisioning of the VPS auto-deploy (idempotent; run as loonbac).
#
# Creates the read-only deploy key and the clone at /opt/pi-session-sync-src,
# installs scripts/vps-deploy.sh at /usr/local/bin/pi-session-sync-deploy and
# the systemd service+timer that run it every two minutes. The key has to be
# registered on GitHub once, from a machine with gh logged in:
#   gh repo deploy-key add ~/.ssh/id_ed25519_pi_session_sync.pub \
#     --title "vps-hostbrr auto-deploy" --allow-write=false
set -euo pipefail

SRC_DIR="${PI_SYNC_SRC_DIR:-/opt/pi-session-sync-src}"
KEY="$HOME/.ssh/id_ed25519_pi_session_sync"
REPO_URL="git@github.com:loonbac/pi-session-sync.git"

mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
if [ ! -f "$KEY" ]; then
  ssh-keygen -t ed25519 -N "" -C "vps-hostbrr pi-session-sync auto-deploy" -f "$KEY" >/dev/null
  echo "created $KEY"
fi
if ! ssh-keygen -F github.com >/dev/null 2>&1; then
  scanned="$(ssh-keyscan -t ed25519 github.com 2>/dev/null)"
  actual="$(printf '%s\n' "$scanned" | ssh-keygen -lf - | awk '{print $2}')"
  if [ "$actual" != "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU" ]; then
    echo "github.com host key fingerprint mismatch (got '$actual'); refusing to trust it" >&2
    exit 1
  fi
  printf '%s\n' "$scanned" >> "$HOME/.ssh/known_hosts"
fi
echo "deploy key (register read-only on GitHub):"
cat "$KEY.pub"

if [ ! -d "$SRC_DIR/.git" ]; then
  sudo mkdir -p "$SRC_DIR"
  sudo chown "$(id -u):$(id -g)" "$SRC_DIR"
  if ! GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes" git clone --quiet "$REPO_URL" "$SRC_DIR"; then
    echo "clone failed: register the deploy key above on GitHub (read-only) and rerun this script" >&2
    exit 1
  fi
else
  if ! GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes" git -C "$SRC_DIR" fetch --quiet origin main; then
    echo "fetch failed: is the deploy key above still registered on GitHub (read-only)?" >&2
    exit 1
  fi
  git -C "$SRC_DIR" checkout --quiet --detach --force origin/main
fi

sudo install -m755 "$SRC_DIR/scripts/vps-deploy.sh" /usr/local/bin/pi-session-sync-deploy

sudo tee /etc/systemd/system/pi-session-sync-deploy.service >/dev/null <<'UNIT'
[Unit]
Description=Deploy the latest main of pi-session-sync to /opt/pi-session-sync
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=loonbac
Group=loonbac
Environment=HOME=/home/loonbac
ExecStart=/usr/local/bin/pi-session-sync-deploy
UNIT

# No poll timer on purpose: deploys trigger immediately after each merge
# (`systemctl start pi-session-sync-deploy.service`), so a change is live
# in seconds instead of waiting for a tick. The service stays oneshot.

sudo tee /etc/sudoers.d/pi-session-sync-deploy >/dev/null <<UNIT
$(id -un) ALL=(root) NOPASSWD: /usr/bin/systemctl restart pi-session-sync.service, /usr/bin/systemctl start pi-session-sync-deploy.service, /usr/bin/install -m755 $SRC_DIR/scripts/vps-deploy.sh /usr/local/bin/pi-session-sync-deploy
UNIT
sudo chmod 440 /etc/sudoers.d/pi-session-sync-deploy

sudo tee /etc/systemd/system/pi-session-sync-deploy.timer >/dev/null <<'UNIT'
[Unit]
Description=Reconcile pi-session-sync deploy hourly (safety net; normal deploys trigger immediately after each merge)

[Timer]
OnBootSec=1min
OnCalendar=hourly
AccuracySec=5min
Unit=pi-session-sync-deploy.service

[Install]
WantedBy=timers.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now pi-session-sync-deploy.timer
echo "auto-deploy armed (manual trigger: sudo systemctl start pi-session-sync-deploy.service)"
