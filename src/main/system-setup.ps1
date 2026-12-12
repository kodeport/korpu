# Körpü "Tam rejim" setup. Runs elevated (one UAC prompt), started by the app.
#   install:   copies the agent scripts to "C:\Program Files\Korpu Agent" (administrators-only), records
#              which Korpu.exe may talk to the agent and registers the "Korpu Agent" task (SYSTEM, at startup).
#   uninstall: removes all of that.
param(
  [ValidateSet('install', 'uninstall')][string]$Action = 'install',
  [string]$Source,
  [string]$ClientPath,
  [string]$Result
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:ProgramFiles 'Korpu Agent'
$task = 'Korpu Agent'
$key = 'HKLM:\SOFTWARE\Korpu'

function Write-Result($obj) {
  if ($Result) { $obj | ConvertTo-Json -Compress | Set-Content -LiteralPath $Result -Encoding UTF8 }
}

function Stop-Agent {
  try { Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue } catch { }
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*korpu-agent.ps1*' } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch { } }
}

try {
  Stop-Agent
  if ($Action -eq 'install') {
    if (-not $Source -or -not (Test-Path -LiteralPath (Join-Path $Source 'agent.cs'))) { throw "Agent files not found in '$Source'" }
    if (-not $ClientPath -or -not (Test-Path -LiteralPath $ClientPath)) { throw "Client '$ClientPath' not found" }
    if (Test-Path -LiteralPath $dir) {
      $item = Get-Item -LiteralPath $dir -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$dir is a link" }
    }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    # Program Files permissions are inherited: only administrators and SYSTEM can change these files.
    foreach ($f in 'agent.cs', 'injector.cs', 'korpu-agent.ps1') {
      Copy-Item -LiteralPath (Join-Path $Source $f) -Destination (Join-Path $dir $f) -Force
    }
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name ClientPath -Value ([IO.Path]::GetFullPath($ClientPath))
    Set-ItemProperty -Path $key -Name AgentVersion -Value '1'

    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arg = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dir\korpu-agent.ps1`" -Mode supervisor"
    $action = New-ScheduledTaskAction -Execute $ps -Argument $arg
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
      -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
      -Description 'Körpü: UAC və kilid ekranını uzaqdan göstərir və idarə edir (Tam rejim).' -Force | Out-Null
    Start-ScheduledTask -TaskName $task
    Write-Result @{ ok = $true }
  } else {
    try { Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction Stop } catch { }
    if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key -Recurse -Force }
    if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
    Write-Result @{ ok = $true }
  }
} catch {
  Write-Result @{ ok = $false; error = $_.Exception.Message }
  exit 1
}
