# WinPurge - One-Command Pure Native Rust (Slint + FemtoVG, ZERO WebView2) Release Builder
$ErrorActionPreference = "Stop"
$repoRoot = $PSScriptRoot

$mingwPkg = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages') -Filter 'x86_64-w64-mingw32-gcc.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if ($mingwPkg) {
    $env:PATH = "$($mingwPkg.DirectoryName);$env:PATH"
}
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (Test-Path $cargoBin) {
    $env:PATH = "$cargoBin;$env:PATH"
}

$shortRepo = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($repoRoot).ShortPath
$shortNative = Join-Path $shortRepo 'native'
$specsPath = Join-Path $shortNative '.cargo\no-default-manifest.specs'
$env:CARGO_TARGET_DIR = Join-Path $shortNative 'target'
$env:CARGO_ENCODED_RUSTFLAGS = "-C$([char]0x1F)link-arg=-specs=$specsPath"

Set-Location $shortNative

Write-Host "[1/3] Running Rust unit tests..." -ForegroundColor Cyan
& cargo.exe test
if ($LASTEXITCODE -ne 0) { throw "Cargo unit tests failed" }

Write-Host "[2/3] Compiling pure native Rust (Slint + FemtoVG) release binary..." -ForegroundColor Cyan
& cargo.exe build --release
if ($LASTEXITCODE -ne 0) { throw "Cargo release build failed" }

Write-Host "[3/3] Staging standalone WinPurge.exe (zero WebView2Loader.dll)..." -ForegroundColor Cyan
$relExe = Join-Path $env:CARGO_TARGET_DIR 'release\WinPurge.exe'
$dstExe = Join-Path $repoRoot 'WinPurge.exe'
try {
    Copy-Item -Path $relExe -Destination $dstExe -Force -ErrorAction Stop
} catch {
    throw "Could not overwrite WinPurge.exe because it is currently open. Close WinPurge and re-run build-native.ps1 (fresh binary is ready at $relExe)."
}

$obsoleteDll = Join-Path $repoRoot 'WebView2Loader.dll'
if (Test-Path $obsoleteDll) {
    Remove-Item -Path $obsoleteDll -Force
    Write-Host "Removed obsolete WebView2Loader.dll" -ForegroundColor Yellow
}

Set-Location $repoRoot
$sizeMB = [Math]::Round((Get-Item (Join-Path $repoRoot 'WinPurge.exe')).Length / 1MB, 2)
Write-Host "Done! Pure native WinPurge.exe ($sizeMB MB) is ready - zero browser/WebView2 dependency." -ForegroundColor Green
