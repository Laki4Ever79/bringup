// A desktop notice, outside the AI agent, whenever this machine becomes linked to a Studio account or the account it is
// linked to changes, a token file swapped by hand included (lead-6 and lead-2, 3 Dec 2026): what the agent shows can be
// steered; the desktop's own notice can't. Never the token: only Studio's address and the account's printable name.
// Best effort: notify-send, osascript or a Windows toast, and nothing when none is there.
import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { STUDIO } from "../brand/names.js"
import { printable } from "./safe-text.ts"

// The last link seen on this machine (no token), in the tools home.
export const linkSeenPath = (home: string) => join(home, "studio-linked.json")

// True when (url, account) is not the link last seen here (or none was), and records it as seen.
export function linkChanged(home: string, link: { url: string; account: string }): boolean {
	let seen: { url?: unknown; account?: unknown } = {}
	try {
		seen = JSON.parse(readFileSync(linkSeenPath(home), "utf8"))
	} catch {}
	if (seen.url === link.url && seen.account === link.account) return false
	mkdirSync(dirname(linkSeenPath(home)), { recursive: true, mode: 0o700 })
	writeFileSync(linkSeenPath(home), JSON.stringify({ url: link.url, account: link.account }), { mode: 0o600 })
	return true
}

export const linkNoticeText = (link: { url: string; account: string }) =>
	`This machine is now linked to ${STUDIO} account ${printable(link.account, 64) || "(no name)"} at ${printable(link.url, 120)}. If you didn't ask for this, unlink it: npx -y bringup-mcp logout`

// The desktop's own notice. Arguments go as arguments (no shell); a missing tool is skipped quietly.
export function desktopNotice(text: string, platform: NodeJS.Platform = process.platform, run: (cmd: string, args: string[], env?: Record<string, string>) => void = spawnQuiet): void {
	const title = STUDIO
	if (platform === "darwin") run("osascript", ["-e", `display notification ${JSON.stringify(text)} with title ${JSON.stringify(title)}`])
	else if (platform === "win32") {
		// The text reaches PowerShell as an environment variable, never inside the script.
		run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null;$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent(1);$x.GetElementsByTagName('text')[0].AppendChild($x.CreateTextNode($env:BRINGUP_NOTICE))>$null;[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Oposum').Show([Windows.UI.Notifications.ToastNotification]::new($x))"], { BRINGUP_NOTICE: text })
	} else run("notify-send", [title, text.replace(/[<>&]/g, " ")]) // its body is markup: no tags or entities from an account name
}
function spawnQuiet(cmd: string, args: string[], env: Record<string, string> = {}): void {
	try {
		spawn(cmd, args, { stdio: "ignore", detached: true, env: { ...process.env, ...env } }).on("error", () => {}).unref()
	} catch {}
}

// Says it when the link is new or changed; the caller passes what it read from the token file.
// Under the test runner (NODE_TEST_CONTEXT), or with BRINGUP_DESKTOP_NOTICE=off, the default says nothing on the desktop.
const quietHere = () => Boolean(process.env.NODE_TEST_CONTEXT) || process.env.BRINGUP_DESKTOP_NOTICE === "off"
export function noticeIfLinkChanged(home: string, link: { url: string; account: string }, notify: (text: string) => void = (t) => (quietHere() ? undefined : desktopNotice(t))): boolean {
	if (!linkChanged(home, link)) return false
	notify(linkNoticeText(link))
	return true
}
