$ErrorActionPreference = 'Stop'
$pidFile = Join-Path $PSScriptRoot '.runtime/services.json'
if (!(Test-Path -LiteralPath $pidFile)) { return }
foreach ($entry in @(Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json)) {
    $proc = Get-Process -Id $entry.Id -ErrorAction SilentlyContinue
    if ($proc -and $proc.StartTime.ToUniversalTime().ToString('o') -eq $entry.Started) {
        # Windows venv launchers can spawn a child interpreter that owns the socket.
        $descendants = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($entry.Id)")
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        foreach ($child in $descendants) {
            $liveChild = Get-CimInstance Win32_Process -Filter "ProcessId=$($child.ProcessId)" -ErrorAction SilentlyContinue
            if ($liveChild -and $liveChild.CreationDate -eq $child.CreationDate) { Stop-Process -Id $child.ProcessId -Force -ErrorAction SilentlyContinue }
        }
    }
}
Remove-Item -LiteralPath $pidFile
