$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$FrontendDir = Join-Path $RepoRoot "frontend"

Write-Host "Starting OmniCut Desktop Development Environment..." -ForegroundColor Cyan
Push-Location $FrontendDir
try {
    & npm run dev
} finally {
    Pop-Location
}
