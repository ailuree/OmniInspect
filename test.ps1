$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
uv run --locked --default-index https://pypi.org/simple pytest -q
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Push-Location web
try {
    npm.cmd ci
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm.cmd run typecheck
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm.cmd run build
    exit $LASTEXITCODE
} finally { Pop-Location }
