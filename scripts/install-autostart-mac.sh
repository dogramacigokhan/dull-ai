#!/usr/bin/env bash
# Installs a LaunchAgent (com.dull.server) that runs the Dull server through its supervisor (server/supervisor.mjs, the
# same as `bun start`) while you are logged in on this Mac; launchd starts it again if the supervisor dies.
# Runs as you (agents need your Claude login and your git/tools). Re-run to update; --remove to uninstall.
# Run it from Terminal, not from a Dull task: replacing the agent stops the server that task runs in.
# Several servers on this Mac: give each its own --label (e.g. com.dull.server.work; logs in ~/Library/Logs/<label>) and
# set PORT, DULL_DATA and DULL_SECRETS_DIR, e.g.
#   PORT=4281 DULL_DATA=~/dull-work-data DULL_SECRETS_DIR=~/creds/dull-work scripts/install-autostart-mac.sh --label com.dull.server.work
set -euo pipefail

LABEL=com.dull.server
REMOVE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remove) REMOVE=1 ;;
    --label) LABEL="${2:-}"; shift ;;
    --label=*) LABEL="${1#--label=}" ;;
    *) echo "Usage: $0 [--label <launchd label, default com.dull.server>] [--remove]" >&2; exit 2 ;;
  esac
  shift
done
[[ "$LABEL" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "A label is letters, digits, dots, hyphens or underscores: $LABEL" >&2; exit 2; }
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
if [[ "$LABEL" == com.dull.server ]]; then LOGS="$HOME/Library/Logs/dull"; else LOGS="$HOME/Library/Logs/$LABEL"; fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[[ "$(uname)" == Darwin ]] || { echo "macOS only (Windows: scripts/install-autostart.ps1, Linux: scripts/install-autostart-linux.sh)." >&2; exit 1; }

unload() {
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || return 0
  launchctl bootout "$DOMAIN/$LABEL" || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || return 0; sleep 1; done
}

if [[ -n "$REMOVE" ]]; then
  unload
  rm -f "$PLIST"
  echo "Removed $LABEL."
  exit 0
fi

command -v bun >/dev/null || { echo "bun not found on PATH: install it first (https://bun.sh)." >&2; exit 1; }
# The real binary, not a version manager's shim, which may not work without its shell setup.
BUN="$(bun -e 'console.log(process.execPath)')"
[[ -d "$ROOT/server/node_modules/express" ]] || { echo "Run 'bun run install:all' first." >&2; exit 1; }
# launchd starts jobs with a bare PATH: keep your login shell's (git, gh, your CLIs), plus bun's own folder. The
# markers keep whatever the shell's rc files print out of it.
LOGIN_OUT="$("${SHELL:-/bin/zsh}" -lc 'printf "__DULL_PATH__%s__DULL_END__" "$PATH"' 2>/dev/null </dev/null || true)"
LOGIN_PATH=""
if [[ "$LOGIN_OUT" == *__DULL_PATH__*__DULL_END__* ]]; then
  LOGIN_PATH="${LOGIN_OUT##*__DULL_PATH__}"
  LOGIN_PATH="${LOGIN_PATH%%__DULL_END__*}"
fi
RUN_PATH="$(dirname "$BUN"):${LOGIN_PATH:-$PATH}"

xml() { printf %s "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
# Dull's settings set in this shell are kept too (e.g. DULL_HOST=127.0.0.1 scripts/install-autostart-mac.sh); on a
# re-run, the ones not set in this shell keep their value from the installed plist.
installed() { /usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:$1" "$PLIST" 2>/dev/null || true; }
ENV_XML="<key>PATH</key><string>$(xml "$RUN_PATH")</string>"
for v in PORT DULL_HOST DULL_DATA DULL_SECRETS_DIR; do
  val="${!v:-}"
  if [[ -z "$val" && -f "$PLIST" ]]; then val="$(installed "$v")"; fi
  if [[ -n "$val" ]]; then ENV_XML+="<key>$v</key><string>$(xml "$val")</string>"; fi
done

mkdir -p "$LOGS" "$(dirname "$PLIST")"
cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$(xml "$BUN")</string><string>$(xml "$ROOT/server/supervisor.mjs")</string></array>
  <key>WorkingDirectory</key><string>$(xml "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>$ENV_XML</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$(xml "$LOGS/out.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOGS/err.log")</string>
</dict>
</plist>
EOF
plutil -lint "$PLIST" >/dev/null

unload
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Installed and started $LABEL. Logs: $LOGS/{out,err}.log"
REMOVE_CMD="$0 --remove"
[[ "$LABEL" == com.dull.server ]] || REMOVE_CMD="$0 --label $LABEL --remove"
echo "Restart: launchctl kickstart -k $DOMAIN/$LABEL   Remove: $REMOVE_CMD"
