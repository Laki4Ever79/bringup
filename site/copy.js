// The Copy buttons beside the two commands (index.html). Without this script the buttons stay hidden and the commands
// are plain text to select. A file of its own so the page's CSP can say script-src 'self' (no inline scripts).
const status = document.getElementById("copy-status")
for (const b of document.querySelectorAll("[data-copy]")) {
	const code = document.getElementById(b.dataset.copy)
	if (!code) continue
	b.hidden = false
	b.setAttribute("aria-label", `Copy the command: ${code.textContent}`)
	let timer = 0
	b.addEventListener("click", async () => {
		let ok = true
		try {
			await navigator.clipboard.writeText(code.textContent)
		} catch {
			ok = false
			// No clipboard (an insecure origin, a denied permission): select the command so Ctrl+C copies it.
			const range = document.createRange()
			range.selectNodeContents(code)
			const sel = getSelection()
			sel.removeAllRanges()
			sel.addRange(range)
		}
		b.textContent = ok ? "Copied" : "Selected: copy it now"
		b.classList.toggle("done", ok)
		if (status) status.textContent = ok ? "Command copied" : "Command selected; copy it with your keyboard"
		clearTimeout(timer)
		timer = setTimeout(() => { b.textContent = "Copy"; b.classList.remove("done") }, 2000)
	})
}
