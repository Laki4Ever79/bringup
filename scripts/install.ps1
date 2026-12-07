# Oposum's one-line installer for Windows (BRI-140): `irm <studio>/install.ps1 | iex` in PowerShell.
# Studio serves this file with the placeholders filled in (cloud/installer.ts): the released bringup-mcp version, its
# own address, and the AI choices (src/setup/ai.ts INSTALL_AI_CHOICES). Read it before you run it; it does four things:
#   1. Finds Node 22 or newer. If there is none (or only an older one), it puts the official Node 22 from nodejs.org in
#      %LOCALAPPDATA%\bringup\node, checked against the SHA-256 pinned in this script, and puts that folder first on your user
#      PATH. An older Node stays installed; ours just comes first.
#   2. Asks which AI you'll use and runs `bringup-mcp ai <choice>`: a key is typed at a hidden prompt and saved only to
#      %USERPROFILE%\.bringup\.env, never printed, never in your PowerShell history.
#   3. Runs `bringup-mcp connect`: your browser opens Studio, you approve, and this window keeps the link open.
#   4. Says how to undo all of it.
# No admin: everything lands in your own folders. The whole body is one function, called on the last line, so a
# download cut short runs nothing.

function Install-Oposum {
	$ErrorActionPreference = "Stop"
	$Version = "__BRINGUP_VERSION__"
	$Studio = "__STUDIO_URL__"
	# The exact Node release and its SHA-256 per platform, pinned in Studio's release (cloud/node-pin.json): the download
	# is checked against these, not against a list from the same server.
	$NodeVersion = "__NODE_VERSION__"
	$NodeSums = @{}
	@'
__NODE_SUMS__
'@ -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { $p = $_.Trim() -split " ", 2; $NodeSums[$p[0]] = $p[1] }
	# Node's source: nodejs.org over HTTPS, unless you set BRINGUP_NODE_DIST to a mirror yourself.
	if ($env:BRINGUP_NODE_DIST) { $Dist = "$($env:BRINGUP_NODE_DIST)/v$NodeVersion"; $From = "your mirror $($env:BRINGUP_NODE_DIST) (BRINGUP_NODE_DIST)" }
	else { $Dist = "https://nodejs.org/dist/v$NodeVersion"; $From = "nodejs.org"; [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 }
	$BringupDir = Join-Path $env:USERPROFILE ".bringup"
	$NodeDir = Join-Path $env:LOCALAPPDATA "bringup\node"
	$Choices = @'
__AI_CHOICES__
'@ -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { $p = $_.TrimEnd("`r") -split "`t", 2; [pscustomobject]@{ Id = $p[0]; Label = $p[1] } }

	if ($Version -like "*__*") { throw "This copy of the script wasn't filled in by Studio: use the command on $Studio/welcome" }

	# 1. Node 22 or newer.
	$have = $null
	$node = Get-Command node -ErrorAction SilentlyContinue
	if ($node) { if ((& node -v) -match '^v(\d+)\.') { $have = [int]$Matches[1] } }
	if ($have -and $have -ge 22) {
		Write-Host "Node $(& node -v) found: using it."
	} else {
		if ($have) { Write-Host "Node $(& node -v) is older than 22: it stays installed; Oposum's Node 22 goes in front of it on your PATH." }
		$arch = switch ($env:PROCESSOR_ARCHITECTURE) { "AMD64" { "x64" } "ARM64" { "arm64" } default { throw "No Node build for $($env:PROCESSOR_ARCHITECTURE): install Node 22 from nodejs.org, then run this again" } }
		$tmp = Join-Path ([IO.Path]::GetTempPath()) ("oposum-" + [guid]::NewGuid())
		New-Item -ItemType Directory -Path $tmp | Out-Null
		try {
			$sum = $NodeSums["win-$arch"]
			if (-not $sum) { throw "No Node $NodeVersion build pinned for win-$($arch): install Node 22 from nodejs.org, then run this again" }
			$file = "node-v$NodeVersion-win-$arch.zip"
			Write-Host "Downloading Node $NodeVersion for win-$arch from $From..."
			$zip = Join-Path $tmp $file
			Invoke-WebRequest -UseBasicParsing "$Dist/$file" -OutFile $zip
			if ((Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower() -ne $sum) { throw "The Node download doesn't match its pinned checksum: nothing was installed" }
			Expand-Archive -Path $zip -DestinationPath $tmp
			if (Test-Path $NodeDir) { Remove-Item -Recurse -Force $NodeDir }
			New-Item -ItemType Directory -Path (Split-Path $NodeDir) -Force | Out-Null
			Move-Item (Join-Path $tmp ($file -replace '\.zip$', '')) $NodeDir
		} finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
		# Your user PATH from now on (no admin), and this window's PATH now.
		$sep = [IO.Path]::PathSeparator
		if ($IsWindows -or $env:OS -eq "Windows_NT") {
			# Read and written raw, so entries like %USERPROFILE%\bin stay as they were (not expanded), and written back with
			# the kind it had: a plain string stays plain, so a literal %NAME% in it doesn't start expanding.
			$key = Get-Item -LiteralPath "HKCU:\Environment"
			$userPath = $key.GetValue("Path", "", "DoNotExpandEnvironmentNames")
			$kind = if ($key.GetValueNames() -contains "Path") { $key.GetValueKind("Path") } else { "ExpandString" }
			if (-not (($userPath -split ";") -contains $NodeDir)) {
				Set-ItemProperty -LiteralPath "HKCU:\Environment" -Name Path -Type $kind -Value (($NodeDir + ";" + $userPath).TrimEnd(";"))
				# Tell open programs the PATH changed (new windows read it anyway).
				[Environment]::SetEnvironmentVariable("OPOSUM_PATH_BUMP", "1", "User"); [Environment]::SetEnvironmentVariable("OPOSUM_PATH_BUMP", $null, "User")
			}
			# Windows puts the system PATH before yours: an older Node installed for all users still comes first in new windows.
			if ($have) { Write-Host "Note: if your older Node was installed for all users, it still comes first in new windows (Windows puts the system PATH before yours). Use $NodeDir\npx.cmd there, or update Node from nodejs.org." }
		}
		$env:PATH = "$NodeDir$sep$env:PATH"
		Write-Host "Node $(& node -v) is in $NodeDir, first on your user PATH."
	}
	# npx.cmd, not npx: PowerShell's default policy blocks npx's .ps1 shim.
	$npx = "npx.cmd"

	# npx runs from %USERPROFILE%\.bringup, never from the folder you started in: a project's own .npmrc or node_modules
	# there must not decide what runs.
	New-Item -ItemType Directory -Path $BringupDir -Force | Out-Null
	Push-Location $BringupDir
	try {

	# 2. Your AI. The menu is Studio's own list; the choice runs bringup-mcp's own `ai` step.
	$choice = $env:BRINGUP_AI_CHOICE
	if (-not $choice) {
		Write-Host ""
		Write-Host "Which AI will Oposum's agents think with?"
		Write-Host "  0) Skip: choose later (no key yet? the welcome page shows how to get one)"
		for ($i = 0; $i -lt $Choices.Count; $i++) { Write-Host ("  {0}) {1}" -f ($i + 1), $Choices[$i].Label) }
		$pick = Read-Host "Type a number"
		if ($pick -notmatch '^\d+$' -or [int]$pick -gt $Choices.Count) { throw "`"$pick`" isn't one of the numbers: run this again" }
		$choice = if ([int]$pick -eq 0) { "skip" } else { $Choices[[int]$pick - 1].Id }
	}
	# It reaches npx.cmd, where cmd's special characters would count.
	if ($choice -cnotmatch '^[a-z][a-z0-9-]*\z') { throw "`"$choice`" isn't a choice" }
	$later = "run it later: npx.cmd -y bringup-mcp@$Version ai <choice> (the welcome page lists them)"
	if ($choice -eq "skip") { Write-Host "No AI chosen yet: $later" }
	else {
		& $npx -y "bringup-mcp@$Version" ai $choice
		# Not fatal: the machine still links, and the AI can be chosen at any time.
		if ($LASTEXITCODE -ne 0) { Write-Host "The AI step didn't finish: $later" }
	}

	# 3. Link this machine to Studio (it stays open, listening for Studio).
	Write-Host ""
	Write-Host "To undo: delete $NodeDir and $env:USERPROFILE\.bringup, and remove $NodeDir from your user PATH (Settings > Environment variables)."
	# BRINGUP_NO_CONNECT=1: set up now, link later (a headless machine, or CI).
	if ($env:BRINGUP_NO_CONNECT -eq "1") { Write-Host "Link this machine later: npx.cmd -y bringup-mcp@$Version connect --url $Studio"; return }
	Write-Host "Now linking this machine to Studio: approve in the browser page it opens. Keep this window open while you design."
	& $npx -y "bringup-mcp@$Version" connect --url $Studio
	} finally { Pop-Location }
}

Install-Oposum
