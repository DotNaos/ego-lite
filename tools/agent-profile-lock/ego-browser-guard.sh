#!/bin/bash
# ego-browser wrapper that locks agents out of the work profile.
#
# Installed as ~/.local/bin/ego-browser (the path agents and Remote Space call).
# Every `ego-browser nodejs` script gets one import of guard.mjs prepended, on
# the same line as the script's first line, so line numbers stay unchanged.
# The guard only lets task spaces use the allowed (private/agent) profiles.
# `import` (copying browser profiles in) is refused; read-only commands pass.
#
# Oli can still run the unwrapped binary by its full path:
#   ~/.local/share/ego/active_version_dir/Helpers/ego-browser
set -euo pipefail

GUARD_HOME="${EGO_AGENT_GUARD_HOME:-$HOME/.local/share/ego-agent-guard}"
REAL="${EGO_AGENT_GUARD_REAL:-$HOME/.local/share/ego/active_version_dir/Helpers/ego-browser}"
GUARD_MODULE="$GUARD_HOME/guard.mjs"

refuse() {
	echo "[ego-agent-guard] $*" >&2
	echo "[ego-agent-guard] Agents may only use the private/agent ego lite profile; the work profile is locked." >&2
	exit 64
}

[ -x "$REAL" ] || refuse "real ego-browser binary not found at $REAL"
[ -f "$GUARD_MODULE" ] || refuse "guard module missing at $GUARD_MODULE; reinstall tools/agent-profile-lock"
self="$(cd "$(dirname "$0")" && pwd -P)/$(basename "$0")"
real_resolved="$(cd "$(dirname "$REAL")" && pwd -P)/$(basename "$REAL")"
[ "$self" != "$real_resolved" ] || refuse "EGO_AGENT_GUARD_REAL points at the wrapper itself"

# The prelude awaits the guard before any agent code runs. Static imports in
# the script are hoisted above it, which is fine: they cannot reach the
# browser before top-level code runs.
case "$GUARD_MODULE" in
*[!A-Za-z0-9/._-]*) refuse "guard path must not need URL escaping: $GUARD_MODULE" ;;
esac
PRELUDE="await (await import(\"file://$GUARD_MODULE\")).install(globalThis);"

# Split global options (before the subcommand) from the subcommand.
globals=()
while [ $# -gt 0 ]; do
	case "$1" in
	--ego-server-name=*)
		globals+=("$1")
		shift
		;;
	--ego-server-name)
		[ $# -ge 2 ] || refuse "--ego-server-name needs a value"
		globals+=("$1" "$2")
		shift 2
		;;
	--sdk-path | --sdk-path=*)
		# A custom SDK could skip the guard.
		refuse "--sdk-path is not allowed for agents"
		;;
	*) break ;;
	esac
done

cmd="${1:-}"
case "$cmd" in
nodejs)
	shift
	if [ $# -eq 0 ]; then
		script="$(cat)"
		# set -e and pipefail pass the real binary's failure status through.
		printf '%s%s\n' "$PRELUDE" "$script" | "$REAL" ${globals[@]+"${globals[@]}"} nodejs
		exit 0
	fi
	case "$1" in
	-e | --eval)
		[ $# -eq 2 ] || refuse "nodejs $1 takes exactly one script argument"
		exec "$REAL" ${globals[@]+"${globals[@]}"} nodejs "$1" "$PRELUDE$2"
		;;
	--eval=*)
		[ $# -eq 1 ] || refuse "nodejs --eval= takes no further arguments"
		exec "$REAL" ${globals[@]+"${globals[@]}"} nodejs -e "$PRELUDE${1#--eval=}"
		;;
	-h | --help)
		exec "$REAL" ${globals[@]+"${globals[@]}"} nodejs "$@"
		;;
	*)
		refuse "unsupported nodejs arguments; pass the script on stdin or with -e"
		;;
	esac
	;;
import)
	shift
	if [ "${1:-}" = "list" ] && [ $# -eq 1 ]; then
		exec "$REAL" ${globals[@]+"${globals[@]}"} import list
	fi
	refuse "importing browser profiles is not allowed for agents"
	;;
"" | help | skill | upgrade | -h | --help | -v | --version)
	exec "$REAL" ${globals[@]+"${globals[@]}"} "$@"
	;;
*)
	# Unknown or future subcommands may reach profiles; fail closed.
	refuse "subcommand '$cmd' is not on the agent allowlist"
	;;
esac
