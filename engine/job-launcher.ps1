# WinPurge - Static Environment-Driven Job & Relaunch Launcher (engine/job-launcher.ps1)
# Invoked strictly with: powershell.exe -NoProfile -ExecutionPolicy Bypass -File engine\job-launcher.ps1
# Reads all inputs from WINPURGE_* environment variables; never uses Invoke-Expression.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Quote-WinArg([string]$Value) {
    if ($null -eq $Value) { return '""' }
    if ($Value.Length -gt 0 -and $Value -notmatch '[\s"]') { return $Value }
    $escaped = $Value -replace '(\\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

function Append-JobEvent([string]$LogPath, [string]$Type, [string]$Message, [int]$Progress) {
    if ([string]::IsNullOrWhiteSpace($LogPath)) { return }
    $evt = @{
        ts         = (Get-Date).ToString("HH:mm:ss")
        type       = $Type
        msg        = $Message
        progress   = $Progress
        freedBytes = [int64]0
    } | ConvertTo-Json -Compress

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    for ($attempt = 0; $attempt -lt 6; $attempt++) {
        $fs = $null
        $sw = $null
        try {
            $fs = [System.IO.File]::Open($LogPath, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
            $sw = New-Object System.IO.StreamWriter($fs, $utf8NoBom)
            $sw.WriteLine($evt)
            break
        } catch {
            if ($attempt -lt 5) {
                Start-Sleep -Milliseconds 30
            }
        } finally {
            if ($null -ne $sw) { $sw.Dispose() }
            elseif ($null -ne $fs) { $fs.Dispose() }
        }
    }
}

$kind = [string]$env:WINPURGE_LAUNCH_KIND

switch ($kind) {
    "job" {
        $targetScript = [string]$env:WINPURGE_TARGET_SCRIPT
        $jobFile      = [string]$env:WINPURGE_JOB_FILE
        $logFile      = [string]$env:WINPURGE_LOG_FILE
        $dryRun       = ($env:WINPURGE_DRY_RUN -eq "1")
        $showTerminal = ($env:WINPURGE_SHOW_TERMINAL -eq "1")
        $needsAdmin   = ($env:WINPURGE_NEEDS_ADMIN -eq "1")
        $detach       = ($env:WINPURGE_DETACH -eq "1")

        if ([string]::IsNullOrWhiteSpace($targetScript) -or -not (Test-Path -LiteralPath $targetScript -PathType Leaf)) {
            Append-JobEvent -LogPath $logFile -Type "error" -Message "Launcher error: target script not found." -Progress 100
            exit 2
        }

        $rootFull = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\') + '\'
        $targetFull = [System.IO.Path]::GetFullPath($targetScript)
        if (-not $targetFull.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase) -or
            -not $targetFull.EndsWith(".ps1", [System.StringComparison]::OrdinalIgnoreCase)) {
            Append-JobEvent -LogPath $logFile -Type "error" -Message "Launcher error: target script is outside engine directory." -Progress 100
            exit 2
        }

        $useTerminal = (-not $dryRun) -and ($showTerminal -or $detach)
        $childArgs = New-Object System.Collections.Generic.List[string]
        $null = $childArgs.Add("-NoProfile")
        $null = $childArgs.Add("-ExecutionPolicy")
        $null = $childArgs.Add("Bypass")
        $null = $childArgs.Add("-File")
        $null = $childArgs.Add($targetFull)

        $splatParams = @{}
        if (-not [string]::IsNullOrWhiteSpace($jobFile)) {
            $null = $childArgs.Add("-JobFile")
            $null = $childArgs.Add($jobFile)
            $splatParams["JobFile"] = $jobFile
        }
        if (-not [string]::IsNullOrWhiteSpace($logFile)) {
            $null = $childArgs.Add("-LogFile")
            $null = $childArgs.Add($logFile)
            $splatParams["LogFile"] = $logFile
        }
        if ([string]::IsNullOrWhiteSpace($jobFile) -and $dryRun) {
            $null = $childArgs.Add("-DryRun")
            $splatParams["DryRun"] = $true
        }
        if ($useTerminal) {
            $null = $childArgs.Add("-ShowTerminal")
            $splatParams["ShowTerminal"] = $true
        }

        $argLine = ($childArgs | ForEach-Object { Quote-WinArg $_ }) -join " "
        $winStyle = if ($useTerminal) { "Normal" } else { "Hidden" }

        if ($needsAdmin) {
            try {
                Append-JobEvent -LogPath $logFile -Type "info" -Message "Requesting Administrator privileges (UAC prompt)..." -Progress 2
                $proc = Start-Process -FilePath "powershell.exe" -Verb RunAs -WindowStyle $winStyle -Wait -PassThru -ArgumentList $argLine
                if ($null -ne $proc) {
                    exit $proc.ExitCode
                }
                exit 0
            } catch {
                $emDash = [char]0x2014
                $warnMsg = "UAC Administrator prompt was cancelled $emDash running accessible user-level operations only (Edge & HKLM system tweaks will report Access Denied)"
                Append-JobEvent -LogPath $logFile -Type "warn" -Message $warnMsg -Progress 3
                if ($useTerminal) {
                    $fallbackProc = Start-Process -FilePath "powershell.exe" -WindowStyle Normal -Wait -PassThru -ArgumentList $argLine
                    if ($null -ne $fallbackProc) {
                        exit $fallbackProc.ExitCode
                    }
                    exit 0
                } else {
                    $ErrorActionPreference = "SilentlyContinue"
                    & $targetFull @splatParams
                    exit $LASTEXITCODE
                }
            }
        } elseif ($useTerminal) {
            $proc = Start-Process -FilePath "powershell.exe" -WindowStyle Normal -Wait -PassThru -ArgumentList $argLine
            if ($null -ne $proc) {
                exit $proc.ExitCode
            }
            exit 0
        } else {
            $ErrorActionPreference = "SilentlyContinue"
            & $targetFull @splatParams
            exit $LASTEXITCODE
        }
    }

    "relaunch-exe" {
        $exePath = [string]$env:WINPURGE_RELAUNCH_EXE
        if ([string]::IsNullOrWhiteSpace($exePath) -or -not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
            exit 2
        }
        Start-Process -FilePath $exePath | Out-Null
        exit 0
    }

    "relaunch-node" {
        $nodeExe = [string]$env:WINPURGE_NODE_EXE
        if ([string]::IsNullOrWhiteSpace($nodeExe)) {
            $nodeExe = "node.exe"
        } elseif ($nodeExe.Contains("\") -or $nodeExe.Contains("/")) {
            if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) {
                exit 2
            }
        }

        $serverJs = [string]$env:WINPURGE_SERVER_JS
        if ([string]::IsNullOrWhiteSpace($serverJs) -or -not (Test-Path -LiteralPath $serverJs -PathType Leaf)) {
            exit 2
        }

        $portNum = 17420
        if (-not [string]::IsNullOrWhiteSpace($env:WINPURGE_PORT)) {
            $parsed = 0
            if ([int]::TryParse($env:WINPURGE_PORT, [ref]$parsed) -and $parsed -ge 1 -and $parsed -le 65535) {
                $portNum = $parsed
            }
        }

        $argLine = (Quote-WinArg $serverJs) + " " + (Quote-WinArg "--port=$portNum") + " --open"
        Start-Process -FilePath $nodeExe -Verb RunAs -WindowStyle Hidden -ArgumentList $argLine | Out-Null
        exit 0
    }

    default {
        exit 1
    }
}
