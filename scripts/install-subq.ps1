# Install the SubQ bridge CLI where Velum Code looks for providers
# (%USERPROFILE%\.local\bin is on Velum's provider search path).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-subq.ps1
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\providers\subq'
$target = Join-Path $env:USERPROFILE '.local\bin'
New-Item -ItemType Directory -Force $target | Out-Null
Copy-Item (Join-Path $source 'subq.mjs') $target -Force
Copy-Item (Join-Path $source 'subq.ps1') $target -Force
Write-Host "Installed subq bridge to $target"
Write-Host 'Next: open Velum Code, choose the SubQ provider, and paste your API key (SubQ API key button).'
& (Join-Path $target 'subq.ps1') --version
