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

function Test-RegularFile([string]$PathToCheck) {
    if ([string]::IsNullOrWhiteSpace($PathToCheck)) { return $false }
    if (-not (Test-Path -LiteralPath $PathToCheck -PathType Leaf)) { return $false }
    try {
        $item = Get-Item -LiteralPath $PathToCheck -Force -ErrorAction Stop
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            return $false
        }
        return $true
    } catch {
        return $false
    }
}

function Resolve-PortNumber([string]$RawPort) {
    $parsed = 0
    if (-not [string]::IsNullOrWhiteSpace($RawPort) -and
        [int]::TryParse($RawPort.Trim(), [ref]$parsed) -and
        $parsed -ge 1 -and $parsed -le 65535) {
        return $parsed
    }
    return 17420
}

function Test-IsUacCancelledException($Exception) {
    $curr = $Exception
    while ($null -ne $curr) {
        if ($curr -is [System.ComponentModel.Win32Exception] -and $curr.NativeErrorCode -eq 1223) {
            return $true
        }
        $curr = $curr.InnerException
    }
    return $false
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

$repoRoot = Split-Path -Parent $PSScriptRoot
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

        if (-not (Test-RegularFile $targetScript)) {
            Append-JobEvent -LogPath $logFile -Type "error" -Message "Launcher error: target script not found or invalid." -Progress 100
            exit 2
        }

        $allowedExecute = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "execute.ps1"))
        $allowedRevert  = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "revert.ps1"))
        $targetFull     = [System.IO.Path]::GetFullPath($targetScript)
        $isAllowed = [string]::Equals($targetFull, $allowedExecute, [System.StringComparison]::OrdinalIgnoreCase) -or
                     [string]::Equals($targetFull, $allowedRevert, [System.StringComparison]::OrdinalIgnoreCase)
        if (-not $isAllowed) {
            Append-JobEvent -LogPath $logFile -Type "error" -Message "Launcher error: target script is not an allowlisted engine script." -Progress 100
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
                if (Test-IsUacCancelledException $_.Exception) {
                    $warnMsg = "UAC Administrator prompt was cancelled $emDash running accessible user-level operations only (Edge & HKLM system tweaks will report Access Denied)"
                } else {
                    $errDetail = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { "Unknown elevation error" }
                    $warnMsg = "Failed to elevate via UAC ($errDetail) $emDash running accessible user-level operations only (Edge & HKLM system tweaks will report Access Denied)"
                }
                Append-JobEvent -LogPath $logFile -Type "warn" -Message $warnMsg -Progress 3
                if ($useTerminal) {
                    $fallbackProc = Start-Process -FilePath "powershell.exe" -WindowStyle Normal -Wait -PassThru -ArgumentList $argLine
                    if ($null -ne $fallbackProc) {
                        exit $fallbackProc.ExitCode
                    }
                    exit 0
                } else {
                    $ErrorActionPreference = "SilentlyContinue"
                    $global:LASTEXITCODE = 0
                    & $targetFull @splatParams
                    exit 0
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
            $global:LASTEXITCODE = 0
            & $targetFull @splatParams
            exit 0
        }
    }

    "relaunch-exe" {
        $exePath = [string]$env:WINPURGE_RELAUNCH_EXE
        if (-not (Test-RegularFile $exePath)) {
            exit 2
        }
        $expectedExe = [System.IO.Path]::GetFullPath((Join-Path $repoRoot "WinPurge.exe"))
        $exeFull     = [System.IO.Path]::GetFullPath($exePath)
        if (-not [string]::Equals($exeFull, $expectedExe, [System.StringComparison]::OrdinalIgnoreCase)) {
            exit 2
        }
        $portNum = Resolve-PortNumber $env:WINPURGE_PORT
        $argLine = Quote-WinArg "--port=$portNum"
        Start-Process -FilePath $exeFull -ArgumentList $argLine | Out-Null
        exit 0
    }

    "relaunch-node" {
        $nodeExe = [string]$env:WINPURGE_NODE_EXE
        if ([string]::IsNullOrWhiteSpace($nodeExe)) {
            $nodeExe = "node.exe"
        } elseif (-not [string]::Equals($nodeExe, "node.exe", [System.StringComparison]::OrdinalIgnoreCase)) {
            if (-not (Test-RegularFile $nodeExe)) {
                exit 2
            }
            $nodeLeaf = [System.IO.Path]::GetFileName($nodeExe)
            if (-not [string]::Equals($nodeLeaf, "node.exe", [System.StringComparison]::OrdinalIgnoreCase)) {
                exit 2
            }
        }

        $serverJs = [string]$env:WINPURGE_SERVER_JS
        if (-not (Test-RegularFile $serverJs)) {
            exit 2
        }
        $expectedServer = [System.IO.Path]::GetFullPath((Join-Path $repoRoot "server.js"))
        $serverFull     = [System.IO.Path]::GetFullPath($serverJs)
        if (-not [string]::Equals($serverFull, $expectedServer, [System.StringComparison]::OrdinalIgnoreCase)) {
            exit 2
        }

        $portNum = Resolve-PortNumber $env:WINPURGE_PORT
        $argLine = (Quote-WinArg $serverFull) + " " + (Quote-WinArg "--port=$portNum") + " --open"
        Start-Process -FilePath $nodeExe -Verb RunAs -WindowStyle Hidden -ArgumentList $argLine | Out-Null
        exit 0
    }

    default {
        exit 1
    }
}
