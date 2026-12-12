# Registers a Windows scheduled task that starts the Dull server at logon through its supervisor
# (server/supervisor.mjs: restarts on request and after crashes); the task restarts the supervisor if that dies.
# Runs as the current user (agents need your Claude login and your git/tools). Re-run to update: it ends the running server
# and starts it again with the new settings. -Stop ends the server until the next logon (Start-ScheduledTask starts it
# again); -Remove ends it and uninstalls. Install and -Remove also remove the pre-Dull task "Routines Server" when it is there.
# Run it from your own PowerShell, not from a Dull task: it ends the server that task runs in.
# Several servers on this PC: give each its own -Name, and set PORT, DULL_DATA and DULL_SECRETS_DIR (and DULL_HOST) in this
# PowerShell first, e.g.  $env:PORT = 4281; $env:DULL_DATA = "C:\Dull\work-data"; $env:DULL_SECRETS_DIR = "$HOME\creds\dull-work"
# The task keeps them; on a re-run, the ones not set in this PowerShell keep their installed value.
# It only ends, replaces or removes Dull's own tasks (in Task Scheduler's top folder): another program's task of that
# name is left alone.
param([switch]$Remove, [switch]$Stop, [string]$Name = "Dull Server")
$root = Split-Path -Parent $PSScriptRoot

# A task by name in Task Scheduler's top folder (exactly one; a same-named task in a subfolder isn't looked at), only when
# it is Dull's: its action runs Dull's supervisor (from any copy of Dull) or works in this copy's server folder (the
# pre-Dull task). $null when there is none; another program's task of that name is left alone, with a warning, or stops
# the script (-Refuse: an install would replace it).
function Get-DullTask([string]$taskName, [switch]$Refuse) {
  $task = Get-ScheduledTask -TaskPath "\" -TaskName $taskName -ErrorAction SilentlyContinue
  if (-not $task) { return $null }
  $a = @($task.Actions)[0]
  $dir = "$($a.WorkingDirectory)".TrimEnd("\")
  if ("$($a.Execute) $($a.Arguments)" -match "supervisor\.mjs" -or ($dir -and $dir -eq (Join-Path $root "server"))) { return $task }
  $why = "The scheduled task '$taskName' isn't Dull's (it doesn't run server\supervisor.mjs)"
  if ($Refuse) { throw "${why}: give this server another -Name." }
  Write-Warning "${why}: left it alone."
  return $null
}

# Ends the server a running task started: the task's own process (as Task Scheduler records it, checked to be the task's
# program) and everything under it (supervisor, server, agents). Ending only the task would leave the supervisor running.
function Stop-Server($task) {
  if (-not $task -or $task.State -ne "Running") { return }
  $path = $task.TaskPath + $task.TaskName
  $exe = Split-Path -Leaf "$($task.Actions[0].Execute)"
  $sched = New-Object -ComObject Schedule.Service
  $sched.Connect()
  $ended = $false
  foreach ($run in @($sched.GetRunningTasks(1))) {
    if ($run.Path -ne $path) { continue }
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$run.EnginePID)"
    if ($p -and $p.Name -eq $exe) { taskkill.exe /PID $p.ProcessId /T /F | Out-Null; $ended = $true }
  }
  Stop-ScheduledTask -TaskPath $task.TaskPath -TaskName $task.TaskName -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 40 -and (Get-ScheduledTask -TaskPath $task.TaskPath -TaskName $task.TaskName).State -eq "Running"; $i++) {
    Start-Sleep -Milliseconds 250
  }
  if ($ended) { "Stopped the server '$($task.TaskName)' ran." }
  else { Write-Warning "Couldn't find the server '$($task.TaskName)' runs: if it still runs, end its bun.exe in Task Manager." }
}

$existing = Get-DullTask $Name -Refuse:(-not ($Stop -or $Remove))
if ($Stop) {
  if ($existing -and $existing.State -eq "Running") { Stop-Server $existing } else { "No Dull server '$Name' is running." }
  return
}
$legacyName = "Routines Server" # pre-Dull (the app was called Routines until 2026-11-20)
$legacy = if ($Name -ne $legacyName) { Get-DullTask $legacyName }
if ($Remove) {
  foreach ($t in @($legacy, $existing) | Where-Object { $_ }) {
    Stop-Server $t
    Unregister-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName -Confirm:$false
    "Removed '$($t.TaskName)'."
  }
  return
}
if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { throw "bun not found on PATH: install it (https://bun.sh), then open a new PowerShell." }
$bun = (& bun -e "console.log(process.execPath)").Trim() # bun.exe itself, not a shim that cmd.exe can't run
if (-not (Test-Path (Join-Path $root "server\node_modules\express"))) { throw "Run 'bun run install:all' first." }

# Dull's settings from this PowerShell, else the installed task's (a re-run keeps them).
$installed = if ($existing) { "$($existing.Actions[0].Arguments)" } else { "" }
$sets = ""
$values = @{}
foreach ($v in "PORT", "DULL_HOST", "DULL_DATA", "DULL_SECRETS_DIR") {
  $val = [Environment]::GetEnvironmentVariable($v)
  if (-not $val -and $installed -match ('set "' + $v + '=([^"]*)"')) { $val = $Matches[1] }
  if ($val) {
    if ($val -match '["%]') { throw "$v can't hold a double quote or a percent sign: $val" }
    $sets += "set `"$v=$val`" && "
    $values[$v] = $val
  }
}
$port = if ($values["PORT"]) { $values["PORT"] } else { "4280" }
$data = if ($values["DULL_DATA"]) { $values["DULL_DATA"] } else { Join-Path $root "data" }
$log = Join-Path $data "server.log"
New-Item -ItemType Directory -Force $data | Out-Null
$cmd = "/c `"$sets`"$bun`" supervisor.mjs >> `"$log`" 2>&1`""
$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument $cmd -WorkingDirectory (Join-Path $root "server")
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -MultipleInstances IgnoreNew

# The running server (and a pre-Dull task's) ends first: the new one needs the port, and a running task ignores a new start.
foreach ($t in @($legacy, $existing) | Where-Object { $_ }) { Stop-Server $t }
if ($legacy) { Unregister-ScheduledTask -TaskPath $legacy.TaskPath -TaskName $legacyName -Confirm:$false; "Removed the pre-Dull task '$legacyName'." }
Register-ScheduledTask -TaskPath "\" -TaskName $Name -Action $action -Trigger $trigger -Settings $settings -Description "Dull agent server (port $port)" -Force | Out-Null
Start-ScheduledTask -TaskPath "\" -TaskName $Name
"Registered and started '$Name' (port $port). Log: $log"
