# Velum Code bridge launcher for SubQ. Runs the Node bridge next to this file.
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'subq.mjs'
if (-not (Test-Path $script)) {
    [Console]::Error.WriteLine("SubQ bridge script missing: $script")
    exit 1
}
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    [Console]::Error.WriteLine('Node.js was not found. Install Node.js, then refresh providers.')
    exit 1
}
& $node.Source $script @args
exit $LASTEXITCODE
