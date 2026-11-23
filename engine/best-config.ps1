# WinPurge - Best Configuration One-Shot Runner (engine/best-config.ps1)
# Adaptive optimal profile auto-tuned for detected PC hardware
param(
    [switch]$DryRun,
    [switch]$IncludeEdge,
    [switch]$IncludeSpace,
    [switch]$IncludeBloat,
    [switch]$UserOnly
)

$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"

$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$rand = Get-Random -Minimum 1000 -Maximum 9999
$jobId = "bestcfg_${stamp}_${rand}"
$repoRoot = Split-Path -Parent $PSScriptRoot
$jobsDir = Join-Path $repoRoot ".jobs"
if (-not (Test-Path -LiteralPath $jobsDir)) {
    New-Item -ItemType Directory -Path $jobsDir -Force | Out-Null
}
$jobFile = Join-Path $jobsDir "${jobId}.json"
$logFile = Join-Path $jobsDir "${jobId}.log"

$profileScript = Join-Path $PSScriptRoot "profile.ps1"
if (-not (Test-Path -LiteralPath $profileScript)) {
    @{
        success     = $false
        dryRun      = [bool]$DryRun
        logFile     = $logFile
        eventCount  = 0
        lastMessage = "Adaptive profile module not found: $profileScript"
    } | ConvertTo-Json -Compress
    exit 1
}

. $profileScript
$hw = Get-WinPurgeHardwareSnapshot
$profile = Build-WinPurgeAdaptiveProfile -Hardware $hw

$perfIds = @($profile.recommendedPerfIds)
$tweakIds = @($profile.recommendedTweakIds)

[string[]]$edgeIds = @()
if ($IncludeEdge) {
    $edgeIds = @("edge-browser", "edge-core", "edge-update", "edge-userdata", "edge-lock")
}

[string[]]$spaceIds = @()
if ($IncludeSpace) {
    $spaceIds = @(
        "space-d3dscache",
        "space-nvidia",
        "space-recyclebin",
        "space-winupdate",
        "space-devcaches",
        "space-temp",
        "space-logs",
        "space-dumps",
        "space-thumbs",
        "space-prefetch"
    )
}

[string[]]$bloatIds = @()
if ($IncludeBloat) {
    $bloatIds = @(
        "onedrive-win32",
        "outlook-new",
        "mail-calendar",
        "get-help",
        "people-app",
        "your-phone",
        "cross-device",
        "copilot-app",
        "core-ai",
        "widgets-web",
        "clipchamp",
        "bing-news",
        "bing-weather",
        "office-hub",
        "solitaire",
        "feedback-hub",
        "maps-app",
        "teams-personal"
    )
}

$manifest = @{
    dryRun             = [bool]$DryRun
    createRestorePoint = $true
    edge               = $edgeIds
    space              = $spaceIds
    bloat              = $bloatIds
    performance        = $perfIds
    tweaks             = $tweakIds
    params             = $profile.params
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$manifestJson = $manifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($jobFile, $manifestJson, $utf8NoBom)
[System.IO.File]::WriteAllText($logFile, "", $utf8NoBom)

$execScript = Join-Path $PSScriptRoot "execute.ps1"
if (-not (Test-Path -LiteralPath $execScript)) {
    @{
        success     = $false
        dryRun      = [bool]$DryRun
        logFile     = $logFile
        eventCount  = 0
        lastMessage = "Execution engine not found: $execScript"
    } | ConvertTo-Json -Compress
    exit 1
}

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin -and -not $DryRun -and -not $UserOnly) {
    try {
        $argList = @(
            '-NoProfile',
            '-ExecutionPolicy', 'Bypass',
            '-File', "`"$execScript`"",
            '-JobFile', "`"$jobFile`"",
            '-LogFile', "`"$logFile`""
        )
        $proc = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList $argList -ErrorAction Stop
        if ($null -eq $proc) {
            throw "Elevated process handle was null."
        }
    } catch {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $execScript -JobFile $jobFile -LogFile $logFile 2>$null | Out-Null
    }
} else {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $execScript -JobFile $jobFile -LogFile $logFile 2>$null | Out-Null
}

$events = @()
if (Test-Path -LiteralPath $logFile) {
    $lines = Get-Content -LiteralPath $logFile -Encoding UTF8 -ErrorAction SilentlyContinue
    foreach ($line in $lines) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $clean = $line.TrimStart([char]0xFEFF).Trim()
        $idx = $clean.IndexOf('{')
        if ($idx -ge 0) {
            try {
                $parsed = $clean.Substring($idx) | ConvertFrom-Json -ErrorAction Stop
                if ($null -ne $parsed) {
                    $events += $parsed
                }
            } catch {}
        }
    }
}

$lastMsg = if ($events.Count -gt 0) { [string]$events[-1].msg } else { "" }

@{
    success     = $true
    dryRun      = [bool]$DryRun
    profileId   = $profile.id
    profileName = $profile.name
    logFile     = $logFile
    eventCount  = $events.Count
    lastMessage = $lastMsg
} | ConvertTo-Json -Compress
