[CmdletBinding()]
param([switch]$Rebuild)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$state = Join-Path $PSScriptRoot '.runtime'
New-Item -ItemType Directory -Path $state -Force | Out-Null
$pidFile = Join-Path $state 'services.json'
if (Test-Path -LiteralPath $pidFile) { throw 'Service record exists. Run stop.ps1 before restarting.' }
foreach ($port in @(3017,8017)) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Port $port already in use" }
}
uv sync --locked --python 3.12 --default-index https://pypi.org/simple
if ($LASTEXITCODE) { throw 'Python dependency setup failed' }
Push-Location web
try {
    if ($Rebuild -or !(Test-Path 'node_modules/next/dist/bin/next')) {
        npm.cmd ci
        if ($LASTEXITCODE) { throw 'npm ci failed' }
    }
    if ($Rebuild -or !(Test-Path '.next/BUILD_ID')) {
        npm.cmd run build
        if ($LASTEXITCODE) { throw 'Next.js build failed' }
    }
} finally { Pop-Location }
function Launch($name,$exe,$cliArgs,$dir){
    $proc = Start-Process -FilePath $exe -ArgumentList $cliArgs -WorkingDirectory $dir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $state "$name.out.log") -RedirectStandardError (Join-Path $state "$name.err.log")
    return [pscustomobject]@{ Name=$name; Id=$proc.Id; StartFileTime=$proc.StartTime.ToFileTimeUtc().ToString() }
}
$services = @()
try {
    $python = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
    $services += Launch 'api' $python '-m uvicorn backend.main:app --host 127.0.0.1 --port 8017' $PSScriptRoot
    $services += Launch 'web' (Get-Command node.exe).Source 'node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3017' (Join-Path $PSScriptRoot 'web')
    $services | ConvertTo-Json | Set-Content -LiteralPath $pidFile -Encoding utf8
    for ($i=0; $i -lt 45; $i++) {
        try {
            $health = Invoke-RestMethod 'http://127.0.0.1:3017/api/health' -TimeoutSec 2
            if ($health.status -eq 'ok') { Write-Host "OmniInspect http://127.0.0.1:3017   Logs: $state"; return }
        } catch {}
        Start-Sleep -Seconds 1
    }
    throw "Health check failed. Inspect logs in $state"
} catch {
    if ($services.Count -gt 0) {
        $services | ConvertTo-Json | Set-Content -LiteralPath $pidFile -Encoding utf8
        & (Join-Path $PSScriptRoot 'stop.ps1')
    }
    throw
}
