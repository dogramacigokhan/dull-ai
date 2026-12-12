#!/bin/sh
# Dull runner installer for macOS and Linux (docs/RUNNER.md). A Dull server serves it with its address filled in:
#   curl -fsSL http://<server>:4280/runner/install.sh | sh
#   (?profile=<name>: another runner on this computer, for another server; ?url=<address>: the address the runner uses)
# It checks Bun 1.3+ and git, then downloads the runner's bootstrap from the server and runs it with Bun: the runner's code in
# ~/dull-runner (~/dull-runner-<profile>), the dull-runner command in ~/.local/bin, its config (kept when there is one).
# Run it again to update or repair. Never as root.
set -eu

DULL_URL=__DULL_URL__
DULL_PROFILE=__DULL_PROFILE__

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

[ "$(id -u)" != 0 ] || die "Run this as your own user, not as root or with sudo: the runner works with your projects, CLIs and logins."

# Bun installed, but this shell doesn't have it on PATH yet (its installer edits the rc file for new shells).
if ! command -v bun >/dev/null 2>&1 && [ -x "$HOME/.bun/bin/bun" ]; then PATH="$HOME/.bun/bin:$PATH"; fi
if ! command -v bun >/dev/null 2>&1; then
  say "Dull's runner needs Bun 1.3 or newer (https://bun.sh). Install it with:"
  say "  curl -fsSL https://bun.sh/install | bash"
  say "then open a new terminal and run this installer again."
  exit 1
fi
BUN_VERSION="$(bun --version 2>/dev/null || echo 0)"
major="${BUN_VERSION%%.*}"
rest="${BUN_VERSION#*.}"
minor="${rest%%.*}"
case "$major" in '' | *[!0-9]*) major=0 ;; esac
case "$minor" in '' | *[!0-9]*) minor=0 ;; esac
if [ "$major" -lt 1 ] || { [ "$major" -eq 1 ] && [ "$minor" -lt 3 ]; }; then
  say "Bun $BUN_VERSION is too old: Dull's runner needs 1.3 or newer. Update it with:"
  say "  bun upgrade"
  exit 1
fi

if ! git --version >/dev/null 2>&1; then
  if [ "$(uname)" = Darwin ]; then
    say "Dull's runner needs git. Install Apple's command line tools (they bring git) with:"
    say "  xcode-select --install"
  else
    say "Dull's runner needs git. Install it with your package manager, e.g.:"
    say "  sudo apt install git     (Debian, Ubuntu)"
    say "  sudo dnf install git     (Fedora)"
  fi
  say "then run this installer again."
  exit 1
fi

TMP="$(mktemp -d 2>/dev/null || mktemp -d -t dull-runner)"
trap 'rm -rf "$TMP"' EXIT INT TERM
BOOT="$TMP/bootstrap.mjs"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$DULL_URL/runner/bootstrap.mjs" -o "$BOOT" || die "Couldn't download $DULL_URL/runner/bootstrap.mjs: is the Dull server running there?"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$BOOT" "$DULL_URL/runner/bootstrap.mjs" || die "Couldn't download $DULL_URL/runner/bootstrap.mjs: is the Dull server running there?"
else
  die "Dull's runner installer needs curl or wget."
fi

# stdin from /dev/null: when this script comes through a pipe, nothing it starts may read the rest of it.
if [ -n "$DULL_PROFILE" ]; then
  bun "$BOOT" --url "$DULL_URL" --profile "$DULL_PROFILE" </dev/null
else
  bun "$BOOT" --url "$DULL_URL" </dev/null
fi
