#!/usr/bin/env bash
# Installs a systemd user service (dull-server) that runs the Dull server through its supervisor (server/supervisor.mjs, the
# same as `bun start`) while you are logged in, or from boot with lingering (`loginctl enable-linger $USER`); systemd starts
# it again if the supervisor dies. Runs as you (agents need your Claude login and your git/tools). Re-run to update;
# --remove to uninstall. Logs: journalctl --user -u dull-server -f
# Run it from a terminal, not from a Dull task: replacing the service stops the server that task runs in.
# Several servers on this computer: give each its own --name and set PORT, DULL_DATA and DULL_SECRETS_DIR, e.g.
#   PORT=4281 DULL_DATA=~/dull-work-data DULL_SECRETS_DIR=~/creds/dull-work scripts/install-autostart-linux.sh --name dull-server-work
set -euo pipefail

NAME=dull-server
REMOVE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remove) REMOVE=1 ;;
    --name) NAME="${2:-}"; shift ;;
    --name=*) NAME="${1#--name=}" ;;
    *) echo "Usage: $0 [--name <service name, default dull-server>] [--remove]" >&2; exit 2 ;;
  esac
  shift
done
[[ "$NAME" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "A name is letters, digits, dots, hyphens or underscores: $NAME" >&2; exit 2; }
[[ "$(uname)" == Linux ]] || { echo "Linux only (macOS: scripts/install-autostart-mac.sh, Windows: scripts/install-autostart.ps1)." >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemctl not found: this script needs systemd." >&2; exit 1; }
[[ "$(id -u)" != 0 ]] || { echo "Run it as your own user, not as root or with sudo." >&2; exit 1; }

UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/$NAME.service"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -n "$REMOVE" ]]; then
  systemctl --user disable --now "$NAME" 2>/dev/null || true
  rm -f "$UNIT"
  systemctl --user daemon-reload
  echo "Removed $NAME."
  exit 0
fi

command -v bun >/dev/null || { echo "bun not found on PATH: install it first (https://bun.sh)." >&2; exit 1; }
# The real binary, not a version manager's shim, which may not work without its shell setup.
BUN="$(bun -e 'console.log(process.execPath)')"
[[ -d "$ROOT/server/node_modules/express" ]] || { echo "Run 'bun run install:all' first." >&2; exit 1; }
# systemd starts user services with a short PATH: keep your login shell's (git, gh, your CLIs), plus bun's own folder. The
# markers keep whatever the shell's rc files print out of it.
LOGIN_OUT="$("${SHELL:-/bin/bash}" -lc 'printf "__DULL_PATH__%s__DULL_END__" "$PATH"' 2>/dev/null </dev/null || true)"
LOGIN_PATH=""
if [[ "$LOGIN_OUT" == *__DULL_PATH__*__DULL_END__* ]]; then
  LOGIN_PATH="${LOGIN_OUT##*__DULL_PATH__}"
  LOGIN_PATH="${LOGIN_PATH%%__DULL_END__*}"
fi
RUN_PATH="$(dirname "$BUN"):${LOGIN_PATH:-$PATH}"

# A unit value: double-quoted, backslash and double quote escaped, % doubled (systemd specifiers); for ExecStart $ doubled too.
q() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g')"; }
qx() { q "$1" | sed -e 's/\$/$$/g'; }
# Dull's settings set in this shell are kept too (e.g. DULL_HOST=127.0.0.1 scripts/install-autostart-linux.sh); on a re-run,
# the ones not set in this shell keep their value from the installed unit.
installed() { [[ -f "$UNIT" ]] && sed -n "s/^Environment=\"$1=\(.*\)\"\$/\1/p" "$UNIT" | head -n 1 || true; }
ENV_LINES="Environment=$(q "PATH=$RUN_PATH")"
for v in PORT DULL_HOST DULL_DATA DULL_SECRETS_DIR; do
  val="${!v:-}"
  if [[ -z "$val" ]]; then val="$(installed "$v")"; val="${val//%%/%}"; fi
  if [[ -n "$val" ]]; then ENV_LINES+=$'\n'"Environment=$(q "$v=$val")"; fi
done

mkdir -p "$UNIT_DIR"
cat >"$UNIT" <<EOF
[Unit]
Description=Dull server ($NAME)

[Service]
Type=simple
WorkingDirectory=$(printf '%s' "$ROOT" | sed 's/%/%%/g')
$ENV_LINES
ExecStart=$(qx "$BUN") $(qx "$ROOT/server/supervisor.mjs")
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable "$NAME" >/dev/null
systemctl --user restart "$NAME"
echo "Installed and started $NAME ($UNIT). Logs: journalctl --user -u $NAME -f"
if ! loginctl show-user "$(id -un)" -p Linger 2>/dev/null | grep -q 'Linger=yes'; then
  echo "It runs while you are logged in. To keep it running after you log out, and start it at boot: loginctl enable-linger $(id -un) (may need sudo)."
fi
REMOVE_CMD="$0 --remove"
[[ "$NAME" == dull-server ]] || REMOVE_CMD="$0 --name $NAME --remove"
echo "Restart: systemctl --user restart $NAME   Remove: $REMOVE_CMD"
