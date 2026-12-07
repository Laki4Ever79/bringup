#!/bin/sh
# Oposum's one-line installer for macOS and Linux (BRI-140): `curl -fsSL <studio>/install.sh | sh`.
# Studio serves this file with the placeholders filled in (cloud/installer.ts): the released bringup-mcp version, its
# own address, and the AI choices (src/setup/ai.ts INSTALL_AI_CHOICES). Read it before you run it; it does four things:
#   1. Finds Node 22 or newer. If there is none (or only an older one), it puts the official Node 22 from nodejs.org in
#      ~/.bringup/node, checked against the SHA-256 pinned in this script, and adds that folder to the front of your PATH in your
#      shell's startup file (one marked line). An older Node stays installed; ours just comes first.
#   2. Asks which AI you'll use and runs `bringup-mcp ai <choice>`: a key is typed at a hidden prompt and saved only to
#      ~/.bringup/.env, never printed, never in your shell history.
#   3. Runs `bringup-mcp connect`: your browser opens Studio, you approve, and this terminal keeps the link open.
#   4. Says how to undo all of it.
# No sudo, no admin: everything lands in your home folder. The whole body is one function, called on the last line, so
# a download cut short runs nothing.

main() {
	set -eu
	VERSION="__BRINGUP_VERSION__"
	STUDIO="__STUDIO_URL__"
	# The exact Node release and its SHA-256 per platform, pinned in Studio's release (cloud/node-pin.json): the download
	# is checked against these, not against a list from the same server.
	NODE_VERSION="__NODE_VERSION__"
	# Node's source: nodejs.org over HTTPS only (TLS 1.2 or newer), unless you set BRINGUP_NODE_DIST to a mirror yourself.
	if [ -n "${BRINGUP_NODE_DIST:-}" ]; then
		DIST="$BRINGUP_NODE_DIST/v$NODE_VERSION"
		FROM="your mirror $BRINGUP_NODE_DIST (BRINGUP_NODE_DIST)"
		fetch() { curl -fsSL "$1" -o "$2"; }
	else
		DIST="https://nodejs.org/dist/v$NODE_VERSION"
		FROM="nodejs.org"
		fetch() { curl -fsSL --proto '=https' --tlsv1.2 "$1" -o "$2"; }
	fi
	HOMEDIR="$HOME/.bringup"
	NODEDIR="$HOMEDIR/node"
	say() { printf '%s\n' "$*"; }
	die() { printf 'Oposum installer: %s\n' "$*" >&2; exit 1; }

	case "$VERSION" in *__*) die "this copy of the script wasn't filled in by Studio: use the command on $STUDIO/welcome" ;; esac
	command -v curl >/dev/null 2>&1 || die "curl is needed (it ran this script, so check your PATH)"
	command -v tar >/dev/null 2>&1 || die "tar is needed"

	# 1. Node 22 or newer.
	major() { "$1" -v 2>/dev/null | sed -n 's/^v\([0-9][0-9]*\)\..*/\1/p'; }
	have=""
	if command -v node >/dev/null 2>&1; then have=$(major node || true); fi
	if [ -n "$have" ] && [ "$have" -ge 22 ]; then
		say "Node $(node -v) found: using it."
	else
		[ -n "$have" ] && say "Node $(node -v) is older than 22: it stays installed; Oposum's Node 22 goes in front of it on your PATH."
		case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) die "this installer is for macOS and Linux; on Windows use install.ps1" ;; esac
		case "$(uname -m)" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) die "no Node build for $(uname -m): install Node 22 from nodejs.org, then run this again" ;; esac
		tmp=$(mktemp -d)
		trap 'rm -rf "$tmp"' EXIT
		sum=$(awk -v k="$os-$arch" '$1 == k { print $2 }' <<'SUMS'
__NODE_SUMS__
SUMS
)
		[ -n "$sum" ] || die "no Node $NODE_VERSION build pinned for $os-$arch: install Node 22 from nodejs.org, then run this again"
		file="node-v$NODE_VERSION-$os-$arch.tar.gz"
		say "Downloading Node $NODE_VERSION for $os-$arch from $FROM…"
		fetch "$DIST/$file" "$tmp/$file"
		if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$file" | cut -d' ' -f1); else got=$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1); fi
		[ "$got" = "$sum" ] || die "the Node download doesn't match its pinned checksum: nothing was installed"
		mkdir -p "$tmp/x" "$HOMEDIR"
		tar -xzf "$tmp/$file" -C "$tmp/x"
		rm -rf "$NODEDIR"
		mv "$tmp/x/${file%.tar.gz}" "$NODEDIR"
		PATH="$NODEDIR/bin:$PATH"
		export PATH
		# The one line that puts it on your PATH from now on, in your shell's startup file.
		case "$(basename "${SHELL:-sh}")" in
			zsh) rc="$HOME/.zshrc" ;;
			bash) if [ "$os" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
			*) rc="$HOME/.profile" ;;
		esac
		mark="# added by the Oposum installer"
		if ! grep -qF "$mark" "$rc" 2>/dev/null; then
			# shellcheck disable=SC2016 # the line keeps $HOME and $PATH for the shell to expand at each start
			printf '\nexport PATH="$HOME/.bringup/node/bin:$PATH" %s\n' "$mark" >> "$rc"
		fi
		say "Node $(node -v) is in $NODEDIR, and $rc puts it first on your PATH."
	fi

	# npx runs from ~/.bringup, never from the folder you started in: a project's own .npmrc or node_modules there must
	# not decide what runs.
	mkdir -p "$HOMEDIR"
	cd "$HOMEDIR"

	# 2. Your AI. The menu is Studio's own list; the choice runs bringup-mcp's own `ai` step.
	# A terminal to ask in: /dev/tty, when it opens (piped through sh, stdin is this script). Tried in a subshell: a
	# failed redirection on a builtin ends a POSIX shell outright.
	tty=""
	if ( : < /dev/tty ) 2>/dev/null; then tty=/dev/tty; fi
	choice="${BRINGUP_AI_CHOICE:-}"
	if [ -z "$choice" ]; then
		[ -n "$tty" ] || die "no terminal to ask in: set BRINGUP_AI_CHOICE, or run \`npx -y bringup-mcp@$VERSION ai\` yourself"
		say ""
		say "Which AI will Oposum's agents think with?"
		say "  0) Skip: choose later (no key yet? the welcome page shows how to get one)"
		n=0
		while IFS='	' read -r id label; do
			[ -n "$id" ] || continue
			n=$((n + 1))
			say "  $n) $label"
		done <<'CHOICES'
__AI_CHOICES__
CHOICES
		printf 'Type a number: '
		read -r pick < /dev/tty
		# Digits only: the number picks a line, and nothing else reaches sed.
		case "$pick" in ''|*[!0-9]*) die "\"$pick\" isn't one of the numbers: run this again" ;; esac
		[ "$pick" = 0 ] && choice=skip
		[ "$pick" = 0 ] || choice=$(sed -n "${pick}p" <<'CHOICES' | cut -f1
__AI_CHOICES__
CHOICES
)
		[ -n "$choice" ] || die "\"$pick\" isn't one of the numbers: run this again"
	fi
	case "$choice" in [a-z]*) ;; *) die "\"$choice\" isn't a choice" ;; esac
	case "$choice" in *[!a-z0-9-]*) die "\"$choice\" isn't a choice" ;; esac
	later="run it later: npx -y bringup-mcp@$VERSION ai <choice> (the welcome page lists them)"
	if [ "$choice" = skip ]; then
		say "No AI chosen yet: $later"
	elif [ -n "$tty" ] && npx -y "bringup-mcp@$VERSION" ai "$choice" < /dev/tty; then :
	elif [ -z "$tty" ] && npx -y "bringup-mcp@$VERSION" ai "$choice" < /dev/null; then :
	else
		# Not fatal: the machine still links, and the AI can be chosen at any time.
		say "The AI step didn't finish: $later"
	fi

	# 3. Link this machine to Studio (it stays open, listening for Studio).
	say ""
	# Real board builds run KiCad (and any missing tool) in Docker: say so once, never install it here.
	command -v docker > /dev/null 2>&1 || say "For real boards, install Docker too: https://docs.docker.com/get-docker/ (designs skip the steps that need it until then)."
	say "To undo: delete $HOMEDIR (Node, your AI setting, the link) and the line marked \"added by the Oposum installer\" in your shell's startup file."
	# BRINGUP_NO_CONNECT=1: set up now, link later (a headless machine, or CI).
	if [ "${BRINGUP_NO_CONNECT:-}" = 1 ]; then say "Link this machine later: npx -y bringup-mcp@$VERSION connect --url $STUDIO"; return 0; fi
	say "Now linking this machine to Studio: approve in the browser page it opens. Keep this terminal open while you design."
	# Its input: the terminal, never the rest of this script (piped through sh, stdin is the script).
	if [ -n "$tty" ]; then npx -y "bringup-mcp@$VERSION" connect --url "$STUDIO" < /dev/tty; else npx -y "bringup-mcp@$VERSION" connect --url "$STUDIO" < /dev/null; fi
}

main "$@"
