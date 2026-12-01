#!/bin/bash
# Install (or heal) the ego lite agent profile lock for the current user.
#
#   tools/agent-profile-lock/install.sh            install files, policy, link, launchd heal job
#   tools/agent-profile-lock/install.sh --heal     only re-point ~/.local/bin/ego-browser (launchd)
#   tools/agent-profile-lock/install.sh --status   show what is installed and the allowed profiles
#
# ego lite rewrites ~/.local/bin/ego-browser when it updates. The launchd job
# watches that path and re-points it at the wrapper, so the lock survives
# updates. The guard files live outside ~/.local/bin so updates never touch them.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd -P)"
GUARD_HOME="${EGO_AGENT_GUARD_HOME:-$HOME/.local/share/ego-agent-guard}"
POLICY_DIR="$HOME/.config/ego-agent-guard"
LINK="$HOME/.local/bin/ego-browser"
WRAPPER="$GUARD_HOME/ego-browser"
LABEL="net.os-home.ego-agent-guard"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

heal() {
	if [ "$(readlink "$LINK" 2>/dev/null || true)" != "$WRAPPER" ]; then
		mkdir -p "$(dirname "$LINK")"
		ln -sfn "$WRAPPER" "$LINK.ego-agent-guard.tmp"
		mv -f "$LINK.ego-agent-guard.tmp" "$LINK"
		echo "[ego-agent-guard] re-pointed $LINK -> $WRAPPER"
	fi
}

status() {
	echo "link:    $LINK -> $(readlink "$LINK" 2>/dev/null || echo '(not a link)')"
	echo "wrapper: $WRAPPER $([ -x "$WRAPPER" ] && echo ok || echo MISSING)"
	echo "policy:  $POLICY_DIR/policy.json"
	cat "$POLICY_DIR/policy.json" 2>/dev/null || echo "  (none: fallback = all profiles not named like work)"
	if [ -f "$PLIST" ]; then
		launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 && echo "launchd: $LABEL loaded" || echo "launchd: $LABEL NOT loaded"
	fi
}

case "${1:-}" in
--heal)
	heal
	exit 0
	;;
--status)
	status
	exit 0
	;;
"") ;;
*)
	echo "usage: $0 [--heal|--status]" >&2
	exit 64
	;;
esac

mkdir -p "$GUARD_HOME" "$POLICY_DIR"
install -m 0644 "$SRC/guard.mjs" "$GUARD_HOME/guard.mjs"
install -m 0755 "$SRC/ego-browser-guard.sh" "$WRAPPER"
install -m 0755 "$SRC/install.sh" "$GUARD_HOME/install.sh"
if [ ! -f "$POLICY_DIR/policy.json" ]; then
	install -m 0644 "$SRC/policy.example.json" "$POLICY_DIR/policy.json"
	echo "[ego-agent-guard] wrote $POLICY_DIR/policy.json; check the profile ids with --status"
fi
heal

if [ "$(uname -s)" = "Darwin" ]; then
	mkdir -p "$(dirname "$PLIST")"
	cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$GUARD_HOME/install.sh</string><string>--heal</string></array>
  <key>WatchPaths</key>
  <array><string>$HOME/.local/bin</string><string>$HOME/.local/share/ego</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>300</integer>
  <key>StandardErrorPath</key><string>$HOME/.local/state/ego-agent-guard.log</string>
  <key>StandardOutPath</key><string>$HOME/.local/state/ego-agent-guard.log</string>
</dict>
</plist>
PLIST
	mkdir -p "$HOME/.local/state"
	launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
	launchctl bootstrap "gui/$(id -u)" "$PLIST"
fi
status
