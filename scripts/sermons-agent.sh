#!/bin/sh
# The sermon library job as a background agent on this Mac (launchd):
#   sh scripts/sermons-agent.sh start | stop | status | log
# It starts at login and again after a crash; it pauses while the Mac sleeps, is offline or is on battery,
# and stops by itself when every sermon is done (or a paid run's budget is spent).
# A second agent sends new sermons to the server every hour (scripts/sync-sermons.sh).

set -e
HERE=$(cd "$(dirname "$0")/.." && pwd)
LABEL=com.holyai.sermons
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SYNC=com.holyai.sermons-sync
SYNC_PLIST="$HOME/Library/LaunchAgents/$SYNC.plist"
LOG="$HERE/data/sermons/log.txt"
case "$1" in
  start)
    mkdir -p "$HERE/data/sermons" "$HOME/Library/LaunchAgents"
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$(command -v node)</string><string>--env-file=.env</string><string>scripts/collect-sermons.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PLIST
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    cat > "$SYNC_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$SYNC</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>scripts/sync-sermons.sh</string></array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>3600</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$HERE/data/sermons/sync-log.txt</string>
  <key>StandardErrorPath</key><string>$HERE/data/sermons/sync-log.txt</string>
</dict></plist>
PLIST
    launchctl bootout "gui/$(id -u)/$SYNC" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$SYNC_PLIST"
    echo "started; progress: sh scripts/sermons-agent.sh status" ;;
  stop)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootout "gui/$(id -u)/$SYNC" 2>/dev/null || true
    rm -f "$PLIST" "$SYNC_PLIST"
    echo "stopped (finished sermons are kept; start again to carry on)" ;;
  status)
    cd "$HERE" && node --env-file=.env scripts/collect-sermons.ts status
    launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 && echo "agent: on" || echo "agent: off"
    tail -n 1 "$HERE/data/sermons/sync-log.txt" 2>/dev/null | sed 's/^/last sync: /' ;;
  log) tail -n 20 "$LOG" ;;
  *) echo "usage: sh scripts/sermons-agent.sh start|stop|status|log"; exit 1 ;;
esac
