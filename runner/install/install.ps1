# Dull runner installer for Windows, PowerShell 5 or newer (docs/RUNNER.md). A Dull server serves it with its address filled in:
#   irm http://<server>:4280/runner/install.ps1 | iex
#   (?profile=<name>: another runner on this computer, for another server; ?url=<address>: the address the runner uses)
# It checks Bun 1.3+ and git, then downloads the runner's bootstrap from the server and runs it with Bun: the runner's code in
# %USERPROFILE%\dull-runner (\dull-runner-<profile>), the dull-runner command in %USERPROFILE%\.local\bin, its config (kept
# when there is one). Run it again to update or repair.
& {
  $ErrorActionPreference = 'Stop'
  $DullUrl = __DULL_URL__
  $DullProfile = __DULL_PROFILE__

  # Bun installed, but this window doesn't have it on PATH yet (its installer sets PATH for new windows).
  if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    $own = Join-Path $env:USERPROFILE '.bun\bin'
    if (Test-Path (Join-Path $own 'bun.exe')) { $env:Path = "$own;$env:Path" }
  }
  if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    Write-Host "Dull's runner needs Bun 1.3 or newer (https://bun.sh). Install it with:"
    Write-Host '  powershell -c "irm bun.sh/install.ps1 | iex"'
    Write-Host 'then open a new PowerShell window and run this installer again.'
    return
  }
  $bunVersion = "$(& bun --version)".Trim()
  $parsed = $null
  if (-not [version]::TryParse(($bunVersion -replace '[^0-9.].*$', ''), [ref]$parsed) -or $parsed -lt [version]'1.3') {
    Write-Host "Bun $bunVersion is too old: Dull's runner needs 1.3 or newer. Update it with:"
    Write-Host '  bun upgrade'
    return
  }
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "Dull's runner needs Git for Windows (it also brings the Git Bash that script steps use). Install it with:"
    Write-Host '  winget install --id Git.Git -e'
    Write-Host 'then open a new PowerShell window and run this installer again.'
    return
  }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('dull-runner-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $boot = Join-Path $tmp 'bootstrap.mjs'
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$DullUrl/runner/bootstrap.mjs" -OutFile $boot
    } catch {
      Write-Host "Couldn't download $DullUrl/runner/bootstrap.mjs ($($_.Exception.Message)): is the Dull server running there?"
      return
    }
    $bunArgs = @($boot, '--url', $DullUrl)
    if ($DullProfile) { $bunArgs += @('--profile', $DullProfile) }
    & bun @bunArgs
    if ($LASTEXITCODE -ne 0) { Write-Host "The installer stopped (exit code $LASTEXITCODE)." }
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
}
