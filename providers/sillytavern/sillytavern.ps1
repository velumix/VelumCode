# Velum Code bridge launcher for SillyTavern. Runs the Node bridge next to this file.
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'sillytavern.mjs'
if (-not (Test-Path $script)) {
    [Console]::Error.WriteLine("SillyTavern bridge script missing: $script")
    exit 1
}
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    [Console]::Error.WriteLine('Node.js was not found. Install Node.js, then refresh providers.')
    exit 1
}
& $node.Source $script @args
exit $LASTEXITCODE
