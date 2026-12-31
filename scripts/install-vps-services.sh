#!/usr/bin/env bash
# Installs the VPS-side services versioned in service/ (idempotent):
# - Ressy persona: overlay + sync script (generates the persona file and the
#   ~/.pi/agent/APPEND_SYSTEM.md symlink, resilient to gentle-pi updates).
# - Engram meditation: daily (light) + weekly (deep) systemd --user timers
#   running one-shot Pi sessions that merge/supersede stale memory topics and
#   report proposals (never edit AGENTS.md/skills on their own).
# - User linger so systemd --user timers survive logout and boot.
#
# Run it on the VPS from the deployed clone:
#   ~/pi-session-sync-src/scripts/install-vps-services.sh
# (or /opt/pi-session-sync-src/scripts/install-vps-services.sh)

set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.pi/agent/bin:$HOME/.local/share/pi-node/current/bin:/usr/local/bin:/usr/bin:/bin"

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE_DIR="$REPO_DIR/service"

mkdir -p "$HOME/.local/share/meditation/prompts" \
  "$HOME/.local/bin" \
  "$HOME/.config/systemd/user" \
  "$HOME/.pi/agent/personas" \
  "$HOME/meditation/reports" \
  "$HOME/meditation/logs" \
  "$HOME/.local/share/seo-routine" \
  "$HOME/seo-routine/reports" \
  "$HOME/seo-routine/logs"

# Meditation: prompts + runner + units.
install -m644 "$SERVICE_DIR/meditation/prompts/daily.md" "$HOME/.local/share/meditation/prompts/daily.md"
install -m644 "$SERVICE_DIR/meditation/prompts/weekly.md" "$HOME/.local/share/meditation/prompts/weekly.md"
install -m755 "$SERVICE_DIR/meditation/meditation-run" "$HOME/.local/bin/meditation-run"
# SEO routine (every other day): prompt + runner + units.
install -m644 "$SERVICE_DIR/seo-routine/prompt.md" "$HOME/.local/share/seo-routine/prompt.md"
install -m755 "$SERVICE_DIR/seo-routine/seo-routine-run" "$HOME/.local/bin/seo-routine-run"
for unit in meditation-daily.service meditation-daily.timer meditation-weekly.service meditation-weekly.timer seo-routine.service seo-routine.timer; do
  install -m644 "$SERVICE_DIR/systemd/$unit" "$HOME/.config/systemd/user/$unit"
done

# Ressy persona: overlay (source of truth) + sync, then generate + link.
install -m644 "$SERVICE_DIR/ressy/ressy.overlay.md" "$HOME/.pi/agent/personas/ressy.overlay.md"
install -m755 "$SERVICE_DIR/ressy/sync-ressy-persona" "$HOME/.local/bin/sync-ressy-persona"
"$HOME/.local/bin/sync-ressy-persona"

# Linger: systemd --user (and its timers) must survive logout/boot.
if ! loginctl show-user "$USER" -p Linger --value 2>/dev/null | grep -qx yes; then
  sudo -n loginctl enable-linger "$USER" 2>/dev/null || loginctl enable-linger "$USER"
fi

systemctl --user daemon-reload
systemctl --user enable --now meditation-daily.timer meditation-weekly.timer seo-routine.timer

echo "installed: meditation + SEO timers + Ressy persona (linger=$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo unknown))"
systemctl --user list-timers meditation-daily.timer meditation-weekly.timer seo-routine.timer --no-pager || true

# Advisory only: a non-neutral base persona mode must not abort the install
# after linger/timers are already in place.
"$HOME/.local/bin/sync-ressy-persona" --check || echo "WARN: persona check reported drift/mode issues (see above); timers installed anyway"
