#!/usr/bin/env bash
# Start the local dashboard (with Apple Reminders) automatically when you log in.
#   scripts/login-agent.sh install     install and start now
#   scripts/login-agent.sh uninstall   stop and remove
#   scripts/login-agent.sh status      show whether it is running
# Logs: ~/Library/Logs/home-dashboard.log
set -euo pipefail

LABEL="local.home-dashboard"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/home-dashboard.log"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8090}"
DOMAIN="gui/$(id -u)"

install() {
  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
  # Compile the exporter now, so the login run doesn't have to.
  mkdir -p "$ROOT/.bin" && swiftc -O "$ROOT/scripts/export-reminders.swift" -o "$ROOT/.bin/export-reminders"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$ROOT/run-local.sh</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key><string>$PORT</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "Installed. Dashboard: http://localhost:$PORT  (log: $LOG)"
}

uninstall() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed."
}

status() {
  launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "state =|pid =" || echo "Not running."
}

case "${1:-}" in
  install) install ;;
  uninstall) uninstall ;;
  status) status ;;
  *) echo "usage: $0 install|uninstall|status"; exit 1 ;;
esac
