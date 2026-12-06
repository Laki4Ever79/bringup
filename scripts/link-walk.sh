#!/usr/bin/env bash
# The loopback link in a real browser (lead-2, 3 Dec 2026): `login` from this checkout against a live Studio, the
# approve in your own Chrome or Firefox (your profile, signed in), the 303 back to 127.0.0.1 under the page's
# form-action. Everything Oposum writes goes to a throwaway HOME that is removed after: your real ~/.bringup and agent
# configs are never touched. The test link is revoked at the end (logout).
#   scripts/link-walk.sh [chrome|firefox] [https://studio.oposum.dev]
# What to watch: the browser opens Studio's /link page (sign in if asked), you press Approve, the tab shows "This
# machine is linked". If it never does (blocked), the command falls back to a code after 3 minutes: note that, it's
# the finding.
set -euo pipefail
browser="${1:-chrome}"
url="${2:-https://studio.oposum.dev}"
here="$(cd "$(dirname "$0")/.." && pwd)"
case "$browser" in
	chrome) open_with="$(command -v google-chrome || command -v google-chrome-stable || command -v chromium || command -v chromium-browser || true)" ;;
	firefox) open_with="$(command -v firefox || true)" ;;
	*) echo "usage: $0 [chrome|firefox] [studio url]" >&2; exit 2 ;;
esac
[ -n "$open_with" ] || { echo "no $browser found on PATH" >&2; exit 2; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home/.bringup" "$tmp/bin"
# The browser runs as you (your HOME, your profile); only Oposum's own files go to the throwaway HOME.
printf '#!/bin/sh\nHOME=%q exec %q "$@"\n' "$HOME" "$open_with" > "$tmp/bin/xdg-open"
chmod +x "$tmp/bin/xdg-open"
run() {
	env HOME="$tmp/home" BRINGUP_HOME="$tmp/home/.bringup" XDG_CONFIG_HOME="$tmp/home/.config" \
		BRINGUP_STUDIO_TOKEN_FILE="$tmp/home/.bringup/studio.json" PATH="$tmp/bin:$PATH" \
		node "$here/bin/bringup-mcp.js" "$@"
}
echo "== link-walk: $browser → $url (throwaway HOME $tmp/home)"
start=$(date +%s)
run login --url "$url"
echo "== linked after $(( $(date +%s) - start )) s; token file present: $([ -f "$tmp/home/.bringup/studio.json" ] && echo yes || echo no) (not shown)"
run logout || true
echo "== logged out: the test link is revoked; the throwaway HOME is removed"
