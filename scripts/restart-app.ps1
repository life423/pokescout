param([switch]$StopOnly)
# Stops whatever is serving localhost:3019 and starts the updated app in dev mode.
$root = Split-Path -Parent $PSScriptRoot
$log = Join-Path $root "output\restart-log.txt"
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
"Restart at $(Get-Date)" | Out-File $log
$listeners = Get-NetTCPConnection -LocalPort 3019 -State Listen -ErrorAction SilentlyContinue
if (-not $listeners) { "Nothing was running on port 3019." | Tee-Object -FilePath $log -Append }
foreach ($id in ($listeners.OwningProcess | Sort-Object -Unique)) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
    "Stopping PID $id : $($p.CommandLine)" | Tee-Object -FilePath $log -Append
    Stop-Process -Id $id -Force
}
Start-Sleep -Seconds 2
if ($StopOnly) { exit 0 }
"Starting npm run search:dev in $root" | Tee-Object -FilePath $log -Append
Start-Process cmd.exe -ArgumentList "/k", "cd /d `"$root`" && npm run search:dev" -WorkingDirectory $root
