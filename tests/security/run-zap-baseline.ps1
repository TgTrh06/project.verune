param(
  [string]$WebTarget = "http://host.docker.internal:8080",
  [string]$ApiOpenApiTarget = "http://host.docker.internal:8081/api/docs-json",
  [string]$OutputDir = "docs/qa/evidence/full-suite/security",
  [string]$ZapImage = "zaproxy/zap-stable:latest",
  [switch]$SkipApiScan
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$AbsOutDir = Join-Path $RepoRoot $OutputDir
New-Item -ItemType Directory -Force -Path $AbsOutDir | Out-Null

Write-Host "=== OWASP ZAP Baseline Scan (Web) ===" -ForegroundColor Cyan
Write-Host "Target: $WebTarget"
Write-Host "Output: $AbsOutDir"

# Run ZAP passive baseline against Web + Nginx proxy
docker run --rm `
  --add-host=host.docker.internal:host-gateway `
  -v "${AbsOutDir}:/zap/wrk:rw" `
  $ZapImage `
  zap-baseline.py -t $WebTarget -J zap-report.json -r zap-report.html -I -m 2

$WebExit = $LASTEXITCODE
Write-Host "ZAP Web baseline exited with code $WebExit"

if (-not $SkipApiScan) {
  Write-Host "`n=== OWASP ZAP API Scan (OpenAPI Passive Check) ===" -ForegroundColor Cyan
  Write-Host "OpenAPI Target: $ApiOpenApiTarget"
  # Safe baseline/passive API scan (-S disables active scan rules so we stay strictly non-destructive)
  docker run --rm `
    --add-host=host.docker.internal:host-gateway `
    -v "${AbsOutDir}:/zap/wrk:rw" `
    $ZapImage `
    zap-api-scan.py -t $ApiOpenApiTarget -f openapi -S -J zap-api-report.json -r zap-api-report.html -I

  $ApiExit = $LASTEXITCODE
  Write-Host "ZAP API passive scan exited with code $ApiExit"
}

Write-Host "`nSaved reports under: $AbsOutDir" -ForegroundColor Green
Get-ChildItem -Path $AbsOutDir -Filter "zap-*" | Select-Object Name, Length, LastWriteTime
