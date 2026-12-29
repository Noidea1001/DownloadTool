param(
    [switch]$IncludeAI = $false
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$BinDir = Join-Path $BackendDir "bin"
$VenvDir = Join-Path $BackendDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "  OmniCut Setup — Local Media & NLE Environment" -ForegroundColor Cyan
Write-Host "====================================================" -ForegroundColor Cyan

# 1. Resolve optimal Python 3.11+ interpreter (prefer 3.11-3.13 for ML wheel support)
$PythonCmd = $null
$PythonArgs = @()

if (Get-Command py -ErrorAction SilentlyContinue) {
    foreach ($ver in @("-3.12", "-3.11", "-3.13")) {
        try {
            $out = & py $ver --version 2>$null
            if ($LASTEXITCODE -eq 0 -and $out) {
                $PythonCmd = "py"
                $PythonArgs = @($ver)
                Write-Host "[OK] Found Python via py launcher ($ver): $out" -ForegroundColor Green
                break
            }
        } catch {}
    }
}

if (-not $PythonCmd) {
    if (Get-Command python -ErrorAction SilentlyContinue) {
        $out = & python --version 2>&1
        $PythonCmd = "python"
        $PythonArgs = @()
        Write-Host "[OK] Found system Python: $out" -ForegroundColor Green
    } else {
        throw "Python 3.11+ is not installed or not in PATH. Please install Python 3.11-3.13."
    }
}

# 2. Verify Node.js & npm
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js is not installed or not in PATH."
}
$NodeVer = & node --version
$NpmVer = & npm --version
Write-Host "[OK] Found Node.js $NodeVer (npm $NpmVer)" -ForegroundColor Green

# 3. Create & populate Python virtual environment
if (-not (Test-Path $VenvPython)) {
    Write-Host "[..] Creating Python virtual environment at backend/.venv..." -ForegroundColor Yellow
    & $PythonCmd @PythonArgs -m venv $VenvDir
    if ($LASTEXITCODE -ne 0) { throw "Failed to create Python virtual environment." }
} else {
    Write-Host "[OK] Virtual environment already exists at backend/.venv" -ForegroundColor Green
}

Write-Host "[..] Installing backend Python packages..." -ForegroundColor Yellow
& $VenvPython -m pip install --upgrade pip --quiet
& $VenvPython -m pip install -r (Join-Path $BackendDir "requirements.txt")
if ($LASTEXITCODE -ne 0) { throw "Failed to install backend Python requirements." }

if ($IncludeAI) {
    Write-Host "[..] Installing local AI audio/subtitle packages (faster-whisper, demucs)..." -ForegroundColor Yellow
    & $VenvPython -m pip install faster-whisper demucs
    if ($LASTEXITCODE -ne 0) { throw "Failed to install AI packages." }
}

# 4. Verify or provision local FFmpeg + FFprobe binaries
if (-not (Test-Path $BinDir)) {
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
}

$FfmpegPath = $null
$SysFfmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ($SysFfmpeg) {
    $FfmpegPath = $SysFfmpeg.Source
    Write-Host "[OK] Found system FFmpeg: $FfmpegPath" -ForegroundColor Green
} elseif (Test-Path (Join-Path $BinDir "ffmpeg.exe")) {
    $FfmpegPath = Join-Path $BinDir "ffmpeg.exe"
    Write-Host "[OK] Found local bundled FFmpeg: $FfmpegPath" -ForegroundColor Green
} else {
    Write-Host "[..] FFmpeg not on global PATH. Provisioning local static FFmpeg + FFprobe..." -ForegroundColor Yellow
    $ProvisionScript = @"
import shutil, pathlib, static_ffmpeg
static_ffmpeg.add_paths()
ffmpeg_src = shutil.which('ffmpeg')
ffprobe_src = shutil.which('ffprobe')
bin_dir = pathlib.Path(r'$BinDir')
bin_dir.mkdir(parents=True, exist_ok=True)
if ffmpeg_src:
    shutil.copy2(ffmpeg_src, bin_dir / 'ffmpeg.exe')
if ffprobe_src:
    shutil.copy2(ffprobe_src, bin_dir / 'ffprobe.exe')
print('PROVISIONED:', bin_dir / 'ffmpeg.exe')
"@
    & $VenvPython -c $ProvisionScript
    if (Test-Path (Join-Path $BinDir "ffmpeg.exe")) {
        $FfmpegPath = Join-Path $BinDir "ffmpeg.exe"
        Write-Host "[OK] Provisioned FFmpeg to $FfmpegPath" -ForegroundColor Green
    } else {
        Write-Warning "Could not auto-provision FFmpeg. Install via 'winget install Gyan.FFmpeg'."
    }
}

# 5. Install Frontend Node Dependencies
if (Test-Path (Join-Path $FrontendDir "package.json")) {
    Write-Host "[..] Installing frontend Node dependencies..." -ForegroundColor Yellow
    Push-Location $FrontendDir
    try {
        & npm install
        if ($LASTEXITCODE -ne 0) { throw "npm install failed in frontend/" }
    } finally {
        Pop-Location
    }
    Write-Host "[OK] Frontend packages installed." -ForegroundColor Green
}

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "  OmniCut Setup Complete! Run 'npm run dev' to start" -ForegroundColor Green
Write-Host "====================================================" -ForegroundColor Cyan
