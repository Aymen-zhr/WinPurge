# WinPurge - Restore Microsoft Edge WebView2 Evergreen Runtime (engine/restore-webview2.ps1)
# Unlocks WebView2 policy keys (while keeping Edge Browser blocked), clears orphaned pv key if folder is missing,
# and installs the official Microsoft Edge WebView2 Evergreen Runtime required by Tauri native windows.

$ErrorActionPreference = "Stop"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$wv2ExeFound = Get-ChildItem "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application" -Filter "msedgewebview2.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if ($wv2ExeFound) {
    Write-Output "WEBVIEW2_ALREADY_PRESENT: $($wv2ExeFound.FullName)"
    exit 0
}

if (-not $isAdmin) {
    $selfPath = $MyInvocation.MyCommand.Path
    $p = Start-Process -FilePath "powershell.exe" -Verb RunAs -Wait -PassThru -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $selfPath)
    exit $p.ExitCode
}

# 1. Allow WebView2 Runtime ({F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}) while keeping Edge Browser ({56EB18F8-...}) blocked
$polKey = "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate"
if (-not (Test-Path -LiteralPath $polKey)) {
    New-Item -Path $polKey -Force | Out-Null
}
Set-ItemProperty -LiteralPath $polKey -Name "Install{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -Value 1 -Type DWord -Force
Set-ItemProperty -LiteralPath $polKey -Name "Update{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -Value 1 -Type DWord -Force

# 2. Clear orphaned WebView2 registration key if EdgeWebView directory was deleted
$orphanKeys = @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\ClientState\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    "HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    "HKCU:\Software\Microsoft\EdgeUpdate\ClientState\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
)
foreach ($ok in $orphanKeys) {
    if (Test-Path -LiteralPath $ok) {
        Remove-Item -LiteralPath $ok -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# 3. Download, verify Authenticode signature, and silently install official Microsoft Edge WebView2 Evergreen Bootstrapper
$bootstrapper = Join-Path $env:TEMP "MicrosoftEdgeWebview2Setup.exe"
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $bootstrapper -UseBasicParsing
    $sig = Get-AuthenticodeSignature -FilePath $bootstrapper
    if ($null -eq $sig -or $sig.Status -ne "Valid" -or ($sig.SignerCertificate.Subject -notmatch "Microsoft Corporation")) {
        throw "Downloaded WebView2 bootstrapper failed Authenticode signature verification (Status: $($sig.Status))."
    }
    $proc = Start-Process -FilePath $bootstrapper -ArgumentList @("/silent", "/install") -Wait -PassThru
    exit $proc.ExitCode
} finally {
    if (Test-Path -LiteralPath $bootstrapper) {
        Remove-Item -LiteralPath $bootstrapper -Force -ErrorAction SilentlyContinue
    }
}
