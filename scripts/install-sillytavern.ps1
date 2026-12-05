# Install the SillyTavern bridge CLI where Velum Code looks for providers
# (%USERPROFILE%\.local\bin is on Velum's provider search path).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-sillytavern.ps1
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\providers\sillytavern'
$target = Join-Path $env:USERPROFILE '.local\bin'
New-Item -ItemType Directory -Force $target | Out-Null
Copy-Item (Join-Path $source 'sillytavern.mjs') $target -Force
Copy-Item (Join-Path $source 'sillytavern.ps1') $target -Force
Write-Host "Installed sillytavern bridge to $target"
Write-Host 'Next: start SillyTavern (default http://127.0.0.1:8000), connect a Chat Completion API there, then choose SillyTavern in Velum Code.'
& (Join-Path $target 'sillytavern.ps1') --version
