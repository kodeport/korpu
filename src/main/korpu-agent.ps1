# Körpü system agent host. Installed to "C:\Program Files\Korpu Agent" by system-setup.ps1 and started by
# the "Korpu Agent" scheduled task as SYSTEM (-Mode supervisor), which launches -Mode agent per session.
param([string]$Mode = 'supervisor')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Add-Type -Path (Join-Path $here 'injector.cs'), (Join-Path $here 'agent.cs') -ReferencedAssemblies System.Drawing, System.Core
if ($Mode -eq 'agent') {
  [KorpuAgent]::Agent($here)
} else {
  $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $script = Join-Path $here 'korpu-agent.ps1'
  [KorpuAgent]::Supervisor($here, "`"$ps`" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`" -Mode agent")
}
