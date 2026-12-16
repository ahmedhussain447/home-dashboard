#!/usr/bin/env bash
# Run the dashboard on your Mac with Apple Reminders included.
#   ./run-local.sh          then open http://localhost:8080
# Every 5 minutes it refreshes market and news data and exports your reminders.
# Reminders stay on this machine (data/reminders.json is git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8080}"

# Compile the Reminders exporter once (and again whenever the source changes).
EXPORTER=.bin/export-reminders
if [[ ! -x $EXPORTER || scripts/export-reminders.swift -nt $EXPORTER ]]; then
  mkdir -p .bin && swiftc -O scripts/export-reminders.swift -o "$EXPORTER"
fi

refresh() {
  node scripts/fetch-data.mjs >/dev/null 2>&1 || echo "[$(date +%H:%M)] market/news refresh failed"
  if "$EXPORTER" > data/reminders.json.tmp 2>reminders.log; then
    mv data/reminders.json.tmp data/reminders.json
  else
    rm -f data/reminders.json.tmp
    echo "[$(date +%H:%M)] reminders export failed (see reminders.log). Check System Settings → Privacy & Security → Reminders."
  fi
}

refresh
echo "Dashboard: http://localhost:$PORT   (Ctrl+C to stop)"
( while sleep 300; do refresh; done ) &
LOOP=$!
trap 'kill $LOOP 2>/dev/null' EXIT
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1
