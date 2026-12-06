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

# Register a `subq` provider in OpenCode's config so the same models run
# with OpenCode's file/shell tools (the chat bridge above has no tools).
# The key is referenced as {env:SUBQ_API_KEY}; Velum passes the key saved
# in its SubQ settings to OpenCode launches, so no second copy is stored.
# Merges into an existing opencode.json, keeping other providers/settings.
$merge = @'
const fs = require("fs");
const path = require("path");
const dir = path.join(process.env.USERPROFILE, ".config", "opencode");
const file = path.join(dir, "opencode.json");
fs.mkdirSync(dir, { recursive: true });
let config = {};
if (fs.existsSync(file)) {
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    console.error(`OpenCode config exists but is not plain JSON; left untouched: ${file}`);
    process.exit(0);
  }
}
config.provider = config.provider || {};
config.provider.subq = {
  npm: "@ai-sdk/openai-compatible",
  name: "SubQ (direct API)",
  options: { baseURL: "https://api.subq.ai/v1", apiKey: "{env:SUBQ_API_KEY}" },
  models: {
    "subq-savant-1.4": { name: "SubQ Savant 1.4" },
    "subq-savant-latest": { name: "SubQ Savant (latest)" },
  },
};
fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
console.log(`Registered subq provider in ${file}`);
'@
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
    $merge | & $node.Source -
} else {
    Write-Host 'Node.js not found; skipped OpenCode provider registration (the bridge needs Node too).'
}

Write-Host 'Next: open Velum Code, choose the SubQ provider, and paste your API key (SubQ API key button).'
Write-Host 'For file/shell tools with SubQ models, pick the OpenCode provider and model subq/subq-savant-1.4.'
& (Join-Path $target 'subq.ps1') --version
