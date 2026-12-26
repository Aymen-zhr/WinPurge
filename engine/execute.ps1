# WinPurge - Privileged Execution Engine (engine/execute.ps1)
param(
    [Parameter(Mandatory=$true)][string]$JobFile,
    [Parameter(Mandatory=$true)][string]$LogFile,
    [switch]$ShowTerminal
)

$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"

$script:TotalFreed = [int64]0
$script:CurrentProgress = 0
$script:SuccessCount = 0
$script:FailedCount = 0
$script:IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$script:LastRegError = ""
$lockHint = if ($script:IsAdmin) { "locked by a running process or protected by TrustedInstaller" } else { "requires Administrator" }

if (-not ("MoveFileHelper" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class MoveFileHelper {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool MoveFileEx(string lpExistingFileName, string lpNewFileName, uint dwFlags);
}
"@ -ErrorAction SilentlyContinue
}

function Get-LockHint([int]$ScheduledReboot = 0) {
    if ($script:IsAdmin) {
        if ($ScheduledReboot -gt 0) {
            return "locked by a running process  -  scheduled for deletion on reboot"
        }
        return "locked by a running process or protected by TrustedInstaller"
    }
    return "requires Administrator"
}

$script:BackupFile = ""
$script:BackupRegSeen = @{}
$script:BackupSvcSeen = @{}
$script:BackupCreatedKeySeen = @{}
$script:BackupData = [ordered]@{
    jobId       = ""
    createdAt   = (Get-Date).ToString("o")
    registry    = New-Object System.Collections.Generic.List[object]
    createdKeys = New-Object System.Collections.Generic.List[string]
    services    = New-Object System.Collections.Generic.List[object]
    powerPlan   = $null
    hibernation = $null
}

function Initialize-BackupContext([string]$JobFilePath) {
    $jobsDir = $null
    if (-not [string]::IsNullOrWhiteSpace($JobFilePath)) {
        $candDir = Split-Path -Parent $JobFilePath
        if (-not [string]::IsNullOrWhiteSpace($candDir)) {
            $jobsDir = $candDir
        }
    }
    if ([string]::IsNullOrWhiteSpace($jobsDir)) {
        $repoRoot = Split-Path -Parent $PSScriptRoot
        $jobsDir = Join-Path $repoRoot ".jobs"
    }
    if (-not (Test-Path -LiteralPath $jobsDir)) {
        New-Item -ItemType Directory -Path $jobsDir -Force -ErrorAction SilentlyContinue | Out-Null
    }
    $jId = [System.IO.Path]::GetFileNameWithoutExtension($JobFilePath)
    if ([string]::IsNullOrWhiteSpace($jId)) {
        $jId = "job_$(Get-Date -Format 'yyyyMMddHHmmss')"
    }
    $script:BackupData.jobId = $jId
    $script:BackupFile = Join-Path $jobsDir "backup_${jId}.json"
}

function Backup-RegVal([string]$RegPath, [string]$Name) {
    if ($dryRun -or [string]::IsNullOrWhiteSpace($RegPath)) { return }
    $valName = if ($Name -eq "(Default)") { "" } else { [string]$Name }
    $dedupeKey = "$($RegPath.ToLowerInvariant())|$($valName.ToLowerInvariant())"
    if ($script:BackupRegSeen.ContainsKey($dedupeKey)) { return }
    $script:BackupRegSeen[$dedupeKey] = $true

    $existed = $false
    $origVal = $null
    $origType = $null
    try {
        if (Test-Path -LiteralPath $RegPath -ErrorAction SilentlyContinue) {
            $regKey = Get-Item -LiteralPath $RegPath -ErrorAction SilentlyContinue
            if ($null -ne $regKey) {
                $existingNames = @($regKey.GetValueNames())
                $matchedName = $null
                foreach ($vn in $existingNames) {
                    if ([string]::Equals([string]$vn, $valName, [System.StringComparison]::OrdinalIgnoreCase)) {
                        $matchedName = [string]$vn
                        break
                    }
                }
                if ($null -ne $matchedName) {
                    $existed = $true
                    $kind = $regKey.GetValueKind($matchedName)
                    $origType = $kind.ToString()
                    $raw = $regKey.GetValue($matchedName, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                    if ($kind -eq [Microsoft.Win32.RegistryValueKind]::Binary -and $null -ne $raw) {
                        $origVal = @([byte[]]$raw | ForEach-Object { [int]$_ })
                    } elseif ($kind -eq [Microsoft.Win32.RegistryValueKind]::MultiString -and $null -ne $raw) {
                        $origVal = @([string[]]$raw)
                    } else {
                        $origVal = $raw
                    }
                }
            }
        }
    } catch {}

    $null = $script:BackupData.registry.Add([ordered]@{
        path    = $RegPath
        name    = $Name
        existed = [bool]$existed
        value   = $origVal
        type    = $origType
    })
}

function Backup-CreatedRegKey([string]$RegPath) {
    if ($dryRun -or [string]::IsNullOrWhiteSpace($RegPath)) { return }
    $curr = $RegPath.TrimEnd('\')
    $toAdd = New-Object System.Collections.Generic.List[string]
    while (-not [string]::IsNullOrWhiteSpace($curr) -and $curr -match '^[^\\]+:\\.+') {
        $k = $curr.ToLowerInvariant()
        if ($script:BackupCreatedKeySeen.ContainsKey($k)) { break }
        if (Test-Path -LiteralPath $curr -ErrorAction SilentlyContinue) { break }
        $script:BackupCreatedKeySeen[$k] = $true
        $null = $toAdd.Add($curr)
        $parent = Split-Path -Path $curr -Parent
        if ([string]::IsNullOrWhiteSpace($parent) -or $parent -eq $curr) { break }
        $curr = $parent.TrimEnd('\')
    }
    foreach ($added in $toAdd) {
        $null = $script:BackupData.createdKeys.Add($added)
    }
}

function Backup-ServiceState([string]$ServiceName) {
    if ($dryRun -or [string]::IsNullOrWhiteSpace($ServiceName)) { return }
    $k = $ServiceName.ToLowerInvariant()
    if ($script:BackupSvcSeen.ContainsKey($k)) { return }
    $script:BackupSvcSeen[$k] = $true

    try {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -eq $svc) { return }
        $svcReg = "HKLM:\SYSTEM\CurrentControlSet\Services\$ServiceName"
        $props = Get-ItemProperty -LiteralPath $svcReg -ErrorAction SilentlyContinue
        $startDword = if ($props -and $null -ne $props.Start) { [int]$props.Start } else { 3 }
        $delayed = if ($props -and $null -ne $props.DelayedAutoStart) { [int]$props.DelayedAutoStart } else { 0 }
        $null = $script:BackupData.services.Add([ordered]@{
            name             = $ServiceName
            existed          = $true
            start            = $startDword
            delayedAutoStart = $delayed
            status           = [string]$svc.Status
        })
    } catch {}
}

function Save-BackupSnapshot {
    if ($dryRun -or [string]::IsNullOrWhiteSpace($script:BackupFile)) { return }
    $hasEntries = ($script:BackupData.registry.Count -gt 0) -or
                  ($script:BackupData.createdKeys.Count -gt 0) -or
                  ($script:BackupData.services.Count -gt 0) -or
                  ($null -ne $script:BackupData.powerPlan) -or
                  ($null -ne $script:BackupData.hibernation)
    if (-not $hasEntries) { return }
    try {
        $payload = [ordered]@{
            jobId       = $script:BackupData.jobId
            createdAt   = $script:BackupData.createdAt
            registry    = @($script:BackupData.registry)
            createdKeys = @($script:BackupData.createdKeys)
            services    = @($script:BackupData.services)
            powerPlan   = $script:BackupData.powerPlan
            hibernation = $script:BackupData.hibernation
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        $jsonText = $payload | ConvertTo-Json -Depth 6
        $tmpFile = "$($script:BackupFile).tmp"
        [System.IO.File]::WriteAllText($tmpFile, $jsonText, $utf8NoBom)
        if ([System.IO.File]::Exists($script:BackupFile)) {
            [System.IO.File]::Replace($tmpFile, $script:BackupFile, $null)
        } else {
            [System.IO.File]::Move($tmpFile, $script:BackupFile)
        }
    } catch {
        try {
            if ($tmpFile -and [System.IO.File]::Exists($tmpFile)) {
                [System.IO.File]::Delete($tmpFile)
            }
        } catch {}
    }
}

function Write-JobEvent {
    param(
        [string]$Type = "info",
        [string]$Message = "",
        [int]$Progress = -1,
        [int64]$AddFreed = 0
    )
    if ($Progress -ge 0) { $script:CurrentProgress = $Progress }
    if ($AddFreed -gt 0) { $script:TotalFreed += $AddFreed }

    if ($Type -eq "success") { $script:SuccessCount++ }
    elseif ($Type -eq "error") { $script:FailedCount++ }

    $ts = (Get-Date).ToString("HH:mm:ss")
    $evt = @{
        ts         = $ts
        type       = $Type
        msg        = $Message
        progress   = $script:CurrentProgress
        freedBytes = $script:TotalFreed
    } | ConvertTo-Json -Compress

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    for ($attempt = 0; $attempt -lt 6; $attempt++) {
        $fs = $null
        $sw = $null
        try {
            $fs = [System.IO.File]::Open($LogFile, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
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

    if ($ShowTerminal) {
        $tag = $Type.ToUpper().PadRight(7)
        switch ($Type) {
            "step"    { Write-Host "`n[$ts] [$tag] $Message" -ForegroundColor Cyan }
            "success" { Write-Host "[$ts] [$tag] $Message" -ForegroundColor Green }
            "warn"    { Write-Host "[$ts] [$tag] $Message" -ForegroundColor Yellow }
            "error"   { Write-Host "[$ts] [$tag] $Message" -ForegroundColor Red }
            "done"    {
                $doneColor = if ($script:FailedCount -gt 0) { "Yellow" } else { "Green" }
                Write-Host "`n================================================================================" -ForegroundColor $doneColor
                Write-Host "  $Message" -ForegroundColor $doneColor
                Write-Host "================================================================================" -ForegroundColor $doneColor
            }
            default   { Write-Host "[$ts] [$tag] $Message" -ForegroundColor Gray }
        }
    } else {
        Write-Output $evt
    }
}

function Write-OpResult {
    param(
        [bool]$Ok,
        [string]$OkMsg,
        [string]$FailMsg,
        [int]$Progress = -1
    )
    if ($Ok) {
        Write-JobEvent -Type "success" -Message $OkMsg -Progress $Progress
    } elseif (-not $script:IsAdmin) {
        Write-JobEvent -Type "error" -Message "$FailMsg (Access Denied  -  run as Administrator)" -Progress $Progress
    } else {
        $detail = if (-not [string]::IsNullOrWhiteSpace($script:LastRegError)) { $script:LastRegError } else { "Protected by Windows or file in use" }
        Write-JobEvent -Type "error" -Message "$FailMsg ($detail)" -Progress $Progress
    }
}

function Get-SafeDirSize([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path)) { return [int64]0 }
    try {
        if (-not (Test-Path -LiteralPath $Path -ErrorAction SilentlyContinue)) { return [int64]0 }
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
        if ($null -eq $item) { return [int64]0 }
        if (-not $item.PSIsContainer) { return [int64]$item.Length }
        $sum = (Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
        if ($null -eq $sum) { return [int64]0 }
        return [int64]$sum
    } catch {
        return [int64]0
    }
}

function Grant-PathAccess([string]$Path, [bool]$IsDirectory) {
    if (-not $script:IsAdmin -or [string]::IsNullOrWhiteSpace($Path)) { return }
    try {
        & takeown.exe /F "$Path" /A 2>&1 | Out-Null
        & icacls.exe "$Path" /grant "*S-1-5-32-544:F" /C /Q 2>&1 | Out-Null
    } catch {}
}

function Register-PendingDelete([string]$Path) {
    if (-not $script:IsAdmin -or [string]::IsNullOrWhiteSpace($Path)) { return $false }
    try {
        if ("MoveFileHelper" -as [type]) {
            if ([MoveFileHelper]::MoveFileEx($Path, $null, 4)) {
                return $true
            }
        }
    } catch {}
    try {
        $smKey = "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager"
        $existing = @()
        $prop = Get-ItemProperty -LiteralPath $smKey -Name "PendingFileRenameOperations" -ErrorAction SilentlyContinue
        if ($prop -and $null -ne $prop.PendingFileRenameOperations) {
            $existing = @($prop.PendingFileRenameOperations)
        }
        $ntPath = if ($Path.StartsWith("\??\")) { $Path } else { "\??\$Path" }
        $updated = [string[]]($existing + @($ntPath, ""))
        Set-ItemProperty -LiteralPath $smKey -Name "PendingFileRenameOperations" -Value $updated -Type MultiString -Force -ErrorAction Stop
        return $true
    } catch {
        return $false
    }
}

function Remove-ReparsePointItem([System.IO.FileSystemInfo]$Item) {
    if ($null -eq $Item) { return $true }
    $p = $Item.FullName
    $isDir = (($Item.Attributes -band [System.IO.FileAttributes]::Directory) -ne 0)
    try {
        if ($isDir) {
            [System.IO.Directory]::Delete($p, $false)
        } else {
            [System.IO.File]::Delete($p)
        }
        return $true
    } catch {
        if ($script:IsAdmin) {
            Grant-PathAccess $p $isDir
            try {
                if ($isDir) {
                    [System.IO.Directory]::Delete($p, $false)
                } else {
                    [System.IO.File]::Delete($p)
                }
                return $true
            } catch {}
        }
    }
    return (-not (Test-Path -LiteralPath $p -ErrorAction SilentlyContinue))
}

function Remove-SingleFileSafe([string]$FilePath) {
    try {
        $attrs = [System.IO.File]::GetAttributes($FilePath)
        if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            [System.IO.File]::Delete($FilePath)
            return (-not [System.IO.File]::Exists($FilePath))
        }
        if (($attrs -band ([System.IO.FileAttributes]::ReadOnly -bor [System.IO.FileAttributes]::Hidden -bor [System.IO.FileAttributes]::System)) -ne 0) {
            [System.IO.File]::SetAttributes($FilePath, [System.IO.FileAttributes]::Normal)
        }
        [System.IO.File]::Delete($FilePath)
    } catch {
        if ($script:IsAdmin) {
            Grant-PathAccess $FilePath $false
            try {
                [System.IO.File]::SetAttributes($FilePath, [System.IO.FileAttributes]::Normal)
                [System.IO.File]::Delete($FilePath)
            } catch {}
        }
    }
    return (-not [System.IO.File]::Exists($FilePath))
}

function Clear-DirectoryTree {
    param(
        [string]$CurrentPath,
        [bool]$DeleteSelf,
        [System.Collections.Generic.List[string]]$LockedFiles,
        [System.Collections.Generic.List[string]]$LockedDirs
    )
    if ([string]::IsNullOrWhiteSpace($CurrentPath)) { return }
    try {
        $attrs = [System.IO.File]::GetAttributes($CurrentPath)
    } catch {
        return
    }

    $isReparse = (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
    $isDir = (($attrs -band [System.IO.FileAttributes]::Directory) -ne 0)

    # Never recurse into symlinks or junctions; delete only the reparse point itself if requested
    if ($isReparse) {
        if ($DeleteSelf) {
            try {
                if ($isDir) {
                    [System.IO.Directory]::Delete($CurrentPath, $false)
                } else {
                    [System.IO.File]::Delete($CurrentPath)
                }
            } catch {
                if ($script:IsAdmin) {
                    Grant-PathAccess $CurrentPath $isDir
                    try {
                        if ($isDir) { [System.IO.Directory]::Delete($CurrentPath, $false) }
                        else { [System.IO.File]::Delete($CurrentPath) }
                    } catch {}
                }
            }
        }
        return
    }

    if (-not $isDir) {
        if ($DeleteSelf -and (-not (Remove-SingleFileSafe $CurrentPath))) {
            $null = $LockedFiles.Add($CurrentPath)
        }
        return
    }

    $dirInfo = New-Object System.IO.DirectoryInfo($CurrentPath)
    $entries = $null
    try {
        $entries = $dirInfo.GetFileSystemInfos()
    } catch {
        if ($script:IsAdmin) {
            Grant-PathAccess $CurrentPath $true
            try {
                $entries = $dirInfo.GetFileSystemInfos()
            } catch {
                $entries = $null
            }
        }
    }

    if ($null -ne $entries) {
        foreach ($entry in $entries) {
            $eAttrs = $entry.Attributes
            $eReparse = (($eAttrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
            $eDir = (($eAttrs -band [System.IO.FileAttributes]::Directory) -ne 0)

            if ($eReparse) {
                if (-not (Remove-ReparsePointItem $entry)) {
                    if ($eDir) { $null = $LockedDirs.Add($entry.FullName) }
                    else { $null = $LockedFiles.Add($entry.FullName) }
                }
            } elseif ($eDir) {
                Clear-DirectoryTree -CurrentPath $entry.FullName -DeleteSelf $true -LockedFiles $LockedFiles -LockedDirs $LockedDirs
            } else {
                if (-not (Remove-SingleFileSafe $entry.FullName)) {
                    $null = $LockedFiles.Add($entry.FullName)
                }
            }
        }
    }

    if ($DeleteSelf -and [System.IO.Directory]::Exists($CurrentPath)) {
        $dirDeleted = $false
        try {
            if (($attrs -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {
                [System.IO.File]::SetAttributes($CurrentPath, [System.IO.FileAttributes]::Normal)
            }
            [System.IO.Directory]::Delete($CurrentPath, $false)
            $dirDeleted = $true
        } catch {
            if ($script:IsAdmin) {
                Grant-PathAccess $CurrentPath $true
                try {
                    [System.IO.Directory]::Delete($CurrentPath, $false)
                    $dirDeleted = $true
                } catch {}
            }
        }
        if (-not $dirDeleted -and [System.IO.Directory]::Exists($CurrentPath)) {
            $null = $LockedDirs.Add($CurrentPath)
        }
    }
}

function Remove-ForceDirectory([string]$TargetPath, [bool]$DryRun, [bool]$KeepRoot = $false) {
    if (-not (Test-Path -LiteralPath $TargetPath -ErrorAction SilentlyContinue)) {
        return @{ freed = [int64]0; remaining = [int64]0; ok = $true; before = [int64]0; lockedFiles = @(); scheduledReboot = 0 }
    }
    $beforeSize = Get-SafeDirSize $TargetPath
    if ($DryRun) {
        return @{ freed = [int64]$beforeSize; remaining = [int64]0; ok = $true; before = [int64]$beforeSize; lockedFiles = @(); scheduledReboot = 0 }
    }

    $lockedFiles = New-Object System.Collections.Generic.List[string]
    $lockedDirs = New-Object System.Collections.Generic.List[string]
    try {
        Clear-DirectoryTree -CurrentPath $TargetPath -DeleteSelf (-not $KeepRoot) -LockedFiles $lockedFiles -LockedDirs $lockedDirs
    } catch {}

    $scheduledReboot = 0
    if ($script:IsAdmin -and ($lockedFiles.Count -gt 0 -or $lockedDirs.Count -gt 0)) {
        foreach ($lf in $lockedFiles) {
            if (Register-PendingDelete $lf) { $scheduledReboot++ }
        }
        foreach ($ld in $lockedDirs) {
            [void](Register-PendingDelete $ld)
        }
    }

    $afterSize = Get-SafeDirSize $TargetPath
    $freed = [Math]::Max([int64]0, [int64]($beforeSize - $afterSize))
    $stillExists = Test-Path -LiteralPath $TargetPath -ErrorAction SilentlyContinue

    if ($KeepRoot) {
        $ok = ($beforeSize -eq 0) -or ($freed -gt 0) -or ($afterSize -lt 1048576)
    } else {
        $ok = ($beforeSize -eq 0) -or (-not $stillExists) -or ($afterSize -lt 1048576)
    }

    return @{
        freed           = [int64]$freed
        remaining       = [int64]$afterSize
        ok              = [bool]$ok
        before          = [int64]$beforeSize
        lockedFiles     = @($lockedFiles.ToArray())
        scheduledReboot = [int]$scheduledReboot
    }
}

function ConvertTo-SafeDword($Val) {
    if ($null -eq $Val) { return [int]0 }
    if ($Val -is [int]) { return $Val }
    if ($Val -is [uint32]) { return [BitConverter]::ToInt32([BitConverter]::GetBytes($Val), 0) }
    if ($Val -is [string]) {
        $s = $Val.Trim()
        if ([string]::IsNullOrWhiteSpace($s)) {
            throw "Empty string cannot be converted to DWord"
        }
        if ($s -match '^0x[0-9a-fA-F]+$') {
            $u = [Convert]::ToUInt64($s.Substring(2), 16)
            if ($u -gt [int]::MaxValue -and $u -le [uint32]::MaxValue) {
                return [BitConverter]::ToInt32([BitConverter]::GetBytes([uint32]$u), 0)
            }
            return [int]$u
        }
        $n = [int64]$s
    } else {
        $n = [int64]$Val
    }
    if ($n -gt [int]::MaxValue -and $n -le [uint32]::MaxValue) {
        return [BitConverter]::ToInt32([BitConverter]::GetBytes([uint32]$n), 0)
    }
    return [int]$n
}

function Resolve-ValidRegValueKind([string]$Type) {
    switch -Regex ([string]$Type) {
        '^String$'       { return "String" }
        '^ExpandString$' { return "ExpandString" }
        '^Binary$'       { return "Binary" }
        '^DWord$'        { return "DWord" }
        '^MultiString$'  { return "MultiString" }
        '^QWord$'        { return "QWord" }
        default          { return "String" }
    }
}

function ConvertTo-TypedRegValue($Value, [string]$ValidType) {
    switch ($ValidType) {
        "DWord"       { return (ConvertTo-SafeDword $Value) }
        "QWord"       {
            if ($null -eq $Value) { return [int64]0 }
            if ($Value -is [string] -and $Value.Trim() -match '^0x[0-9a-fA-F]+$') {
                $u64 = [Convert]::ToUInt64($Value.Trim().Substring(2), 16)
                return [BitConverter]::ToInt64([BitConverter]::GetBytes($u64), 0)
            }
            return [int64]$Value
        }
        "Binary"      {
            if ($Value -is [byte[]]) { return $Value }
            if ($null -eq $Value) { return [byte[]]@() }
            return [byte[]]@($Value | ForEach-Object { [byte]$_ })
        }
        "MultiString" {
            if ($null -eq $Value) { return [string[]]@() }
            return [string[]]@($Value | ForEach-Object { [string]$_ })
        }
        "ExpandString" {
            if ($null -eq $Value) { return "" }
            return [string]$Value
        }
        default {
            if ($null -eq $Value) { return "" }
            return [string]$Value
        }
    }
}

function Ensure-HkcrDrive([string]$RegPath) {
    if ($RegPath -like "HKCR:*") {
        if (-not (Get-PSDrive -Name "HKCR" -ErrorAction SilentlyContinue)) {
            New-PSDrive -PSProvider Registry -Root HKEY_CLASSES_ROOT -Name HKCR -ErrorAction SilentlyContinue | Out-Null
        }
    }
}

function Open-WritableRegKey([string]$RegPath, [bool]$Create = $true) {
    $p = [string]$RegPath
    if ($p -like "Microsoft.PowerShell.Core\Registry::*") {
        $p = $p.Substring("Microsoft.PowerShell.Core\Registry::".Length)
    } elseif ($p -like "Registry::*") {
        $p = $p.Substring("Registry::".Length)
    }
    $hive = $null
    $subKey = ""
    if ($p -match '^(?:HKLM:\\|HKLM:|HKEY_LOCAL_MACHINE\\?)(.*)$') {
        $hive = [Microsoft.Win32.Registry]::LocalMachine
        $subKey = $Matches[1]
    } elseif ($p -match '^(?:HKCU:\\|HKCU:|HKEY_CURRENT_USER\\?)(.*)$') {
        $hive = [Microsoft.Win32.Registry]::CurrentUser
        $subKey = $Matches[1]
    } elseif ($p -match '^(?:HKCR:\\|HKCR:|HKEY_CLASSES_ROOT\\?)(.*)$') {
        $hive = [Microsoft.Win32.Registry]::ClassesRoot
        $subKey = $Matches[1]
    } elseif ($p -match '^(?:HKU:\\|HKU:|HKEY_USERS\\?)(.*)$') {
        $hive = [Microsoft.Win32.Registry]::Users
        $subKey = $Matches[1]
    } elseif ($p -match '^(?:HKCC:\\|HKCC:|HKEY_CURRENT_CONFIG\\?)(.*)$') {
        $hive = [Microsoft.Win32.Registry]::CurrentConfig
        $subKey = $Matches[1]
    } else {
        throw "Unsupported registry hive path: $RegPath"
    }
    $subKey = $subKey.TrimStart('\')
    if ($Create) {
        return $hive.CreateSubKey($subKey, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree)
    }
    return $hive.OpenSubKey($subKey, $true)
}

function Set-RegVal([string]$RegPath, [string]$Name, $Value, [string]$Type = "DWord", [bool]$DryRun = $false) {
    $script:LastRegError = ""
    if ($DryRun) { return $true }
    $regKey = $null
    try {
        Ensure-HkcrDrive $RegPath
        Backup-RegVal $RegPath $Name
        $validType = Resolve-ValidRegValueKind $Type
        $kindEnum = [Microsoft.Win32.RegistryValueKind]::$validType
        $typedVal = ConvertTo-TypedRegValue $Value $validType

        if (-not (Test-Path -LiteralPath $RegPath -ErrorAction SilentlyContinue)) {
            Backup-CreatedRegKey $RegPath
        }
        $regKey = Open-WritableRegKey $RegPath $true
        if ($null -eq $regKey) {
            throw "Failed to open or create registry key: $RegPath"
        }

        $targetName = if ($Name -eq "(Default)" -or $null -eq $Name) { "" } else { [string]$Name }
        $existingNames = @($regKey.GetValueNames())
        $matchedName = $null
        foreach ($vn in $existingNames) {
            if ([string]::Equals([string]$vn, $targetName, [System.StringComparison]::OrdinalIgnoreCase)) {
                $matchedName = [string]$vn
                break
            }
        }
        if ($null -ne $matchedName) {
            $existingKind = $regKey.GetValueKind($matchedName)
            if ($existingKind -ne $kindEnum) {
                $regKey.DeleteValue($matchedName, $false)
            }
        }

        $regKey.SetValue($targetName, $typedVal, $kindEnum)
        Save-BackupSnapshot
        return $true
    } catch {
        $script:LastRegError = $_.Exception.Message
        return $false
    } finally {
        if ($null -ne $regKey) { $regKey.Dispose() }
    }
}

function Disable-SystemService([string]$ServiceName, [bool]$DryRun = $false) {
    if ($DryRun) { return $true }
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -eq $svc) { return $true }
    try {
        Backup-ServiceState $ServiceName
        if ($svc.Status -eq "Running") {
            Stop-Service -Name $ServiceName -Force -ErrorAction Stop
        }
        Set-Service -Name $ServiceName -StartupType Disabled -ErrorAction Stop
        Save-BackupSnapshot
        return $true
    } catch {
        return $false
    }
}

function Remove-AppxWithUnlock([string]$Pattern, [bool]$DryRun = $false, [string[]]$ExcludePatterns = @()) {
    $pkgs = @(Get-AppxPackage -Name "*$Pattern*" -ErrorAction SilentlyContinue | Where-Object {
        $n = $_.Name
        $excluded = $false
        foreach ($ex in $ExcludePatterns) {
            if ($n -like $ex) { $excluded = $true; break }
        }
        -not $excluded
    })
    $totalRemoved = 0
    $failedCount = 0
    $freed = [int64]0
    $provOk = $true
    $allUsersOk = $script:IsAdmin
    $userSid = ([System.Security.Principal.WindowsIdentity]::GetCurrent()).User.Value

    foreach ($pkg in $pkgs) {
        $pSize = if ($pkg.InstallLocation) { Get-SafeDirSize $pkg.InstallLocation } else { [int64]0 }
        if ($DryRun) {
            $freed += $pSize
            $totalRemoved++
            continue
        }
        # Unlock NonRemovable packages via EndOfLife registry key (requires Admin for HKLM)
        try {
            $eolUser = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Appx\AppxAllUserStore\EndOfLife\$userSid\$($pkg.PackageFullName)"
            $eolSys  = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Appx\AppxAllUserStore\EndOfLife\S-1-5-18\$($pkg.PackageFullName)"
            New-Item -Path $eolUser -Force -ErrorAction SilentlyContinue | Out-Null
            New-Item -Path $eolSys -Force -ErrorAction SilentlyContinue | Out-Null
        } catch {}

        Remove-AppxPackage -Package $pkg.PackageFullName -ErrorAction SilentlyContinue
        if ($script:IsAdmin) {
            Remove-AppxPackage -Package $pkg.PackageFullName -AllUsers -ErrorAction SilentlyContinue
            $stillPresent = Get-AppxPackage -AllUsers -Name $pkg.Name -ErrorAction SilentlyContinue | Where-Object { $_.PackageFullName -eq $pkg.PackageFullName }
        } else {
            $stillPresent = Get-AppxPackage -Name $pkg.Name -ErrorAction SilentlyContinue | Where-Object { $_.PackageFullName -eq $pkg.PackageFullName }
        }
        if ($null -eq $stillPresent) {
            $freed += $pSize
            $totalRemoved++
        } else {
            $failedCount++
        }
    }

    if (-not $DryRun) {
        if ($script:IsAdmin) {
            $provPkgs = @(Get-AppxProvisionedPackage -Online -ErrorAction SilentlyContinue | Where-Object {
                $dn = $_.DisplayName
                if ($dn -notlike "*$Pattern*") { return $false }
                foreach ($ex in $ExcludePatterns) {
                    if ($dn -like $ex) { return $false }
                }
                return $true
            })
            foreach ($pp in $provPkgs) {
                try {
                    Remove-AppxProvisionedPackage -Online -PackageName $pp.PackageName -ErrorAction Stop | Out-Null
                } catch {
                    $provOk = $false
                }
            }
        } else {
            $provOk = $false
        }
    }
    return @{ count = $totalRemoved; failed = $failedCount; freed = $freed; ok = ($failedCount -eq 0); allUsersOk = [bool]$allUsersOk; provisionedOk = [bool]$provOk }
}

# Read Job Config
if (-not (Test-Path -LiteralPath $JobFile)) {
    Write-JobEvent -Type "error" -Message "Job manifest file not found: $JobFile" -Progress 100
    exit 1
}

$job = Get-Content -LiteralPath $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json
$dryRun = [bool]$job.dryRun
$createRestore = [bool]$job.createRestorePoint
$isWebView2Host = ($env:WINPURGE_HOST_WEBVIEW2 -eq '1') -or ([bool]$job.hostedInWebView2)
Initialize-BackupContext $JobFile
$edgeItems = @($job.edge)
$spaceItems = @($job.space)
$bloatItems = @($job.bloat)
$perfItems = @($job.performance)
$tweakItems = @($job.tweaks)

$hasParams = ($null -ne $job.PSObject.Properties["params"]) -and ($null -ne $job.params)
$targetSvcKB = 0
$powerPlanMode = ""
$bloatTargets = @()
$hasStartupBloatParam = $false
$hwCpuShort = ""
$hwGpuShort = ""
$hwRamLabel = ""
$hwDiskName = ""
$hwNicName  = ""

if ($hasParams) {
    if ($null -ne $job.params.PSObject.Properties["svcHostSplitKB"] -and $job.params.svcHostSplitKB) {
        $targetSvcKB = [int]$job.params.svcHostSplitKB
    }
    if ($null -ne $job.params.PSObject.Properties["powerPlanMode"] -and -not [string]::IsNullOrWhiteSpace([string]$job.params.powerPlanMode)) {
        $powerPlanMode = [string]$job.params.powerPlanMode
    }
    if ($null -ne $job.params.PSObject.Properties["startupBloatNames"] -and $null -ne $job.params.startupBloatNames) {
        $hasStartupBloatParam = $true
        $bloatTargets = @($job.params.startupBloatNames | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
    }
    if ($null -ne $job.params.PSObject.Properties["hwLabels"] -and $null -ne $job.params.hwLabels) {
        $lbl = $job.params.hwLabels
        if ($lbl.cpuShort) { $hwCpuShort = [string]$lbl.cpuShort }
        if ($lbl.gpuShort) { $hwGpuShort = [string]$lbl.gpuShort }
        if ($lbl.ramLabel) { $hwRamLabel = [string]$lbl.ramLabel }
        if ($lbl.diskName) { $hwDiskName = [string]$lbl.diskName }
        if ($lbl.nicName)  { $hwNicName  = [string]$lbl.nicName }
    }
}

$needLiveDefaults = ($targetSvcKB -le 0) -or [string]::IsNullOrWhiteSpace($powerPlanMode) -or
                    (-not $hasStartupBloatParam) -or [string]::IsNullOrWhiteSpace($hwCpuShort) -or
                    [string]::IsNullOrWhiteSpace($hwGpuShort) -or [string]::IsNullOrWhiteSpace($hwRamLabel) -or
                    [string]::IsNullOrWhiteSpace($hwDiskName) -or [string]::IsNullOrWhiteSpace($hwNicName)

if ($needLiveDefaults) {
    $profileScript = Join-Path $PSScriptRoot "profile.ps1"
    if (Test-Path -LiteralPath $profileScript) {
        . $profileScript
        $liveHw = Get-WinPurgeHardwareSnapshot
        $liveProfile = Build-WinPurgeAdaptiveProfile -Hardware $liveHw
        if ($targetSvcKB -le 0) { $targetSvcKB = [int]$liveProfile.params.svcHostSplitKB }
        if ([string]::IsNullOrWhiteSpace($powerPlanMode)) { $powerPlanMode = [string]$liveProfile.params.powerPlanMode }
        if (-not $hasStartupBloatParam -and $null -ne $liveProfile.params.startupBloatNames) {
            $bloatTargets = @($liveProfile.params.startupBloatNames)
        }
        if ([string]::IsNullOrWhiteSpace($hwCpuShort)) { $hwCpuShort = [string]$liveProfile.params.hwLabels.cpuShort }
        if ([string]::IsNullOrWhiteSpace($hwGpuShort)) { $hwGpuShort = [string]$liveProfile.params.hwLabels.gpuShort }
        if ([string]::IsNullOrWhiteSpace($hwRamLabel)) { $hwRamLabel = [string]$liveProfile.params.hwLabels.ramLabel }
        if ([string]::IsNullOrWhiteSpace($hwDiskName)) { $hwDiskName = [string]$liveProfile.params.hwLabels.diskName }
        if ([string]::IsNullOrWhiteSpace($hwNicName))  { $hwNicName  = [string]$liveProfile.params.hwLabels.nicName }
    }
}
if ($targetSvcKB -le 0) { $targetSvcKB = 3670016 }
if ([string]::IsNullOrWhiteSpace($powerPlanMode)) { $powerPlanMode = "ultimate" }
if ([string]::IsNullOrWhiteSpace($hwCpuShort)) { $hwCpuShort = "CPU" }
if ([string]::IsNullOrWhiteSpace($hwGpuShort)) { $hwGpuShort = "GPU" }
if ([string]::IsNullOrWhiteSpace($hwRamLabel)) { $hwRamLabel = "System RAM" }
if ([string]::IsNullOrWhiteSpace($hwDiskName)) { $hwDiskName = "System Drive" }
if ([string]::IsNullOrWhiteSpace($hwNicName))  { $hwNicName  = "Active NIC" }

$isAdmin = $script:IsAdmin
$totalTasks = [Math]::Max(1, ($edgeItems.Count + $spaceItems.Count + $bloatItems.Count + $perfItems.Count + $tweakItems.Count + ($(if ($createRestore) { 1 } else { 0 }))))
$completedTasks = 0

if ($ShowTerminal) {
    try {
        $Host.UI.RawUI.WindowTitle = "WinPurge // Administrator PowerShell Terminal"
    } catch {}
    Clear-Host
    Write-Host "================================================================================" -ForegroundColor Cyan
    Write-Host "  WINPURGE // LIVE EXECUTION TERMINAL" -ForegroundColor Cyan
    Write-Host "  Mode: $(if ($dryRun) { 'DRY-RUN SIMULATION' } else { 'LIVE EXECUTION' })  |  Admin Privileges: $isAdmin  |  Tasks: $totalTasks" -ForegroundColor White
    Write-Host "================================================================================" -ForegroundColor Cyan
}

$modeLabel = if ($dryRun) { "[DRY-RUN SIMULATION]" } else { "[LIVE EXECUTION]" }
Write-JobEvent -Type "step" -Message "$modeLabel Starting WinPurge Engine (Admin: $isAdmin)..." -Progress 3

function Step-Progress {
    $script:completedTasks++
    $pct = [Math]::Min(96, [int](($script:completedTasks / $totalTasks) * 92) + 4)
    return $pct
}

$sysDriveNoSlash = if ($env:SystemDrive) { $env:SystemDrive.TrimEnd('\') } else { [System.IO.Path]::GetPathRoot($env:SystemRoot).TrimEnd('\') }
$sysDriveRoot = "$sysDriveNoSlash\"

# 0. System Restore Point
if ($createRestore) {
    $p = Step-Progress
    if ($dryRun) {
        Write-JobEvent -Type "info" -Message "$modeLabel Would create Windows System Restore Point 'WinPurge Pre-Debloat'" -Progress $p
    } elseif (-not $isAdmin) {
        Write-JobEvent -Type "warn" -Message "Skipping System Restore Point (requires Administrator privileges)." -Progress $p
    } else {
        Write-JobEvent -Type "step" -Message "Creating Windows System Restore Point 'WinPurge Pre-Debloat'..." -Progress $p
        try {
            Enable-ComputerRestore -Drive $sysDriveRoot -ErrorAction Stop
            Checkpoint-Computer -Description "WinPurge Pre-Debloat" -RestorePointType "MODIFY_SETTINGS" -ErrorAction Stop
            Write-JobEvent -Type "success" -Message "System Restore Point created (or verified within 24h window)." -Progress $p
        } catch {
            Write-JobEvent -Type "warn" -Message "Could not create System Restore Point (System Protection disabled or 24h cooldown)." -Progress $p
        }
    }
}

# 1. Microsoft Edge & "Its Shit" Annihilator
if ($edgeItems.Count -gt 0) {
    Write-JobEvent -Type "step" -Message "$modeLabel Engaging Microsoft Edge Annihilator ($($edgeItems.Count) modules)..."

    $killList = @("msedge", "MicrosoftEdgeUpdate", "elevation_service", "identity_helper", "pwahelper", "chredge", "MicrosoftEdge")
    $wvHostProcs = @("msedgewebview2", "SearchHost", "Widgets", "WindowsWidgetService", "PhoneExperienceHost", "msteams", "CrossDeviceService", "ShellExperienceHost")
    if (($edgeItems -contains "edge-webview2") -and (-not $isWebView2Host)) {
        $killList += $wvHostProcs
    }

    if (-not $dryRun) {
        foreach ($svc in @("edgeupdate", "edgeupdatem", "MicrosoftEdgeElevationService")) {
            Stop-Service -Name $svc -Force -ErrorAction SilentlyContinue
            & sc.exe stop $svc 2>&1 | Out-Null
        }
        foreach ($proc in $killList) {
            Stop-Process -Name $proc -Force -ErrorAction SilentlyContinue
            & taskkill.exe /F /IM "$proc.exe" /T 2>&1 | Out-Null
        }
    }

    $edgeBase86 = "${env:ProgramFiles(x86)}\Microsoft"

    foreach ($eId in $edgeItems) {
        $p = Step-Progress
        switch ($eId) {
            "edge-browser" {
                $edgeAppPath = "$edgeBase86\Edge"
                Write-JobEvent -Type "info" -Message "$modeLabel Removing Microsoft Edge Browser & side-by-side versions..." -Progress $p
                if (-not $dryRun) {
                    $csKey = "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\ClientState\{56EB18F8-B008-4CBD-B6D2-8C97FE7E9062}"
                    [void](Set-RegVal $csKey "ExperimentationAndConfigurationServiceControl" 0 "DWord" $false)
                    [void](Set-RegVal $csKey "AllowUninstall" 1 "DWord" $false)
                    $edgeUninstKey = "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft Edge"
                    Backup-RegVal $edgeUninstKey "NoRemove"
                    Remove-ItemProperty -Path $edgeUninstKey -Name "NoRemove" -ErrorAction SilentlyContinue
                    Save-BackupSnapshot

                    $setups = @(Get-ChildItem "$edgeAppPath\Application\*\Installer\setup.exe" -ErrorAction SilentlyContinue)
                    foreach ($s in $setups) {
                        Start-Process -FilePath $s.FullName -ArgumentList "--uninstall --system-level --verbose-logging --force-uninstall" -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue
                    }
                    foreach ($proc in $killList) {
                        Stop-Process -Name $proc -Force -ErrorAction SilentlyContinue
                        & taskkill.exe /F /IM "$proc.exe" /T 2>&1 | Out-Null
                    }
                }
                $res = Remove-ForceDirectory "$edgeBase86\Edge" $dryRun $false
                $appxRes = Remove-AppxWithUnlock "Microsoft.MicrosoftEdge" $dryRun @("*DevToolsClient*", "*WebView*")

                if (-not $dryRun) {
                    $shortcuts = @(
                        "$env:PUBLIC\Desktop\Microsoft Edge.lnk",
                        "$env:USERPROFILE\Desktop\Microsoft Edge.lnk",
                        "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Microsoft Edge.lnk",
                        "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Microsoft Edge.lnk",
                        "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Microsoft Edge.lnk"
                    )
                    foreach ($lnk in $shortcuts) {
                        if (Test-Path $lnk) { Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue }
                    }
                }
                $mb = [Math]::Round($res.freed / 1MB, 1)
                if ($res.ok) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Nuked Microsoft Edge Browser binaries & shortcuts (Freed $mb MB)" -Progress $p -AddFreed $res.freed
                } else {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    $hint = Get-LockHint $res.scheduledReboot
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to delete $edgeAppPath (Access denied or file in use; $remMb MB remaining  -  $hint)" -Progress $p -AddFreed $res.freed
                }
            }

            "edge-core" {
                $edgeCorePath = "$edgeBase86\EdgeCore"
                Write-JobEvent -Type "info" -Message "$modeLabel Purging Microsoft EdgeCore redundant engine..." -Progress $p
                $res = Remove-ForceDirectory $edgeCorePath $dryRun $false
                $mb = [Math]::Round($res.freed / 1MB, 1)
                if ($res.ok) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Purged EdgeCore folder (Freed $mb MB)" -Progress $p -AddFreed $res.freed
                } else {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    $hint = Get-LockHint $res.scheduledReboot
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to delete $edgeCorePath (Access denied or file in use; $remMb MB remaining  -  $hint)" -Progress $p -AddFreed $res.freed
                }
            }

            "edge-update" {
                $edgeUpdatePath = "$edgeBase86\EdgeUpdate"
                Write-JobEvent -Type "info" -Message "$modeLabel Terminating EdgeUpdate services, scheduled tasks & daemon..." -Progress $p
                $svcOk = $true
                if (-not $dryRun) {
                    foreach ($svc in @("edgeupdate", "edgeupdatem", "MicrosoftEdgeElevationService")) {
                        if (Get-Service -Name $svc -ErrorAction SilentlyContinue) {
                            Stop-Service -Name $svc -Force -ErrorAction SilentlyContinue
                            & sc.exe stop $svc 2>&1 | Out-Null
                            & sc.exe config $svc start= disabled 2>&1 | Out-Null
                            & sc.exe delete $svc 2>&1 | Out-Null
                            if ($LASTEXITCODE -ne 0 -and (Get-Service -Name $svc -ErrorAction SilentlyContinue)) {
                                $svcOk = $false
                            }
                        }
                    }
                    Get-ScheduledTask -ErrorAction SilentlyContinue |
                        Where-Object { $_.TaskName -like "MicrosoftEdge*" -or $_.TaskPath -like "\Microsoft\Edge*" } |
                        Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue
                }
                $res = Remove-ForceDirectory $edgeUpdatePath $dryRun $false
                $mb = [Math]::Round($res.freed / 1MB, 1)
                if ($res.ok -and $svcOk) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Removed EdgeUpdate services, tasks & folder (Freed $mb MB)" -Progress $p -AddFreed $res.freed
                } else {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    $hint = Get-LockHint $res.scheduledReboot
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to completely remove EdgeUpdate/services ($remMb MB remaining  -  $hint)" -Progress $p -AddFreed $res.freed
                }
            }

            "edge-userdata" {
                $edgeUserDataPath = "$env:LOCALAPPDATA\Microsoft\Edge"
                Write-JobEvent -Type "info" -Message "$modeLabel Purging Edge Local AppData cache & telemetry profile..." -Progress $p
                $res = Remove-ForceDirectory $edgeUserDataPath $dryRun $false
                $mb = [Math]::Round($res.freed / 1MB, 1)
                if ($res.ok) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleared Edge Local User Data & caches (Freed $mb MB)" -Progress $p -AddFreed $res.freed
                } else {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    $hint = Get-LockHint $res.scheduledReboot
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to delete $edgeUserDataPath ($remMb MB remaining  -  $hint)" -Progress $p -AddFreed $res.freed
                }
            }

            "edge-lock" {
                Write-JobEvent -Type "info" -Message "$modeLabel Applying Anti-Reinstall Registry Locks & Update Blockers..." -Progress $p
                $keepWv2Policy = ($isWebView2Host) -or (-not ($edgeItems -contains "edge-webview2"))
                $ok = (Set-RegVal "HKLM:\SOFTWARE\Microsoft\EdgeUpdate" "DoNotUpdateToEdgeWithChromium" 1 "DWord" $dryRun) -and
                      (Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "InstallDefault" 0 "DWord" $dryRun) -and
                      (Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "Install{56EB18F8-B008-4CBD-B6D2-8C97FE7E9062}" 0 "DWord" $dryRun) -and
                      (Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "Update{56EB18F8-B008-4CBD-B6D2-8C97FE7E9062}" 0 "DWord" $dryRun) -and
                      (Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "CreateDesktopShortcutDefault" 0 "DWord" $dryRun) -and
                      (Set-RegVal "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdateDev" "AllowUninstall" 1 "DWord" $dryRun)
                if ($keepWv2Policy) {
                    $ok = $ok -and
                          (Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "Install{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" 1 "DWord" $dryRun) -and
                          (Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "Update{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" 1 "DWord" $dryRun)
                }
                Write-OpResult $ok "$modeLabel Applied Edge anti-reinstall registry locks (DoNotUpdateToEdgeWithChromium=1)" "$modeLabel Failed to apply Edge anti-reinstall HKLM registry locks" $p
            }

            "edge-webview2" {
                if ($isWebView2Host) {
                    Write-JobEvent -Type "warn" -Message "$modeLabel Skipped WebView2 Runtime removal because WinPurge is currently running inside a WebView2 native window." -Progress $p
                    continue
                }
                $edgeWebViewPath = "$edgeBase86\EdgeWebView"
                Write-JobEvent -Type "warn" -Message "$modeLabel Purging Microsoft Edge WebView2 Runtime (Scorched-Earth)..." -Progress $p
                if (-not $dryRun) {
                    foreach ($wvProc in $wvHostProcs) {
                        Stop-Process -Name $wvProc -Force -ErrorAction SilentlyContinue
                        & taskkill.exe /F /IM "$wvProc.exe" /T 2>&1 | Out-Null
                    }
                    Start-Sleep -Milliseconds 250
                    [void](Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "Install{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" 0 "DWord" $false)
                    [void](Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" "Update{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" 0 "DWord" $false)
                }
                $res = Remove-ForceDirectory $edgeWebViewPath $dryRun $false
                $mb = [Math]::Round($res.freed / 1MB, 1)
                $hasRemaining = (-not $dryRun) -and (($res.remaining -gt 0) -or ($res.lockedFiles.Count -gt 0) -or (Test-Path -LiteralPath $edgeWebViewPath -ErrorAction SilentlyContinue))
                if (-not $hasRemaining) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Purged EdgeWebView2 Runtime (Freed $mb MB)" -Progress $p -AddFreed $res.freed
                } elseif ($script:IsAdmin) {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    Write-JobEvent -Type "warn" -Message "$modeLabel Purged EdgeWebView2 Runtime (Freed $mb MB; $remMb MB locked by Windows shell  -  scheduled for deletion on reboot)" -Progress $p -AddFreed $res.freed
                } else {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    $hint = Get-LockHint $res.scheduledReboot
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to delete $edgeWebViewPath (Access denied or file in use; $remMb MB remaining  -  $hint)" -Progress $p -AddFreed $res.freed
                }
            }
        }
    }
}

# 2. Free Disk Space & Cache Categories
if ($spaceItems.Count -gt 0) {
    Write-JobEvent -Type "step" -Message "$modeLabel Running Disk Space & Cache Cleaner ($($spaceItems.Count) categories)..."

    foreach ($sId in $spaceItems) {
        $p = Step-Progress
        switch ($sId) {
            "space-d3dscache" {
                $res = Remove-ForceDirectory "$env:LOCALAPPDATA\D3DSCache" $dryRun $true
                $mb = [Math]::Round($res.freed / 1MB, 1)
                if ($res.ok) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned DirectX Shader Cache (Freed $mb MB)" -Progress $p -AddFreed $res.freed
                } else {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    Write-JobEvent -Type "warn" -Message "$modeLabel Partially cleaned DirectX Shader Cache (Freed $mb MB; $remMb MB in use)" -Progress $p -AddFreed $res.freed
                }
            }
            "space-nvidia" {
                $r1 = Remove-ForceDirectory "$env:LOCALAPPDATA\NVIDIA\DXCache" $dryRun $true
                $r2 = Remove-ForceDirectory "$env:LOCALAPPDATA\NVIDIA\GLCache" $dryRun $true
                $r3 = Remove-ForceDirectory "$env:ProgramData\NVIDIA Corporation\Downloader" $dryRun $true
                $r4 = Remove-ForceDirectory "$env:LOCALAPPDATA\AMD\DxCache" $dryRun $true
                $r5 = Remove-ForceDirectory "$env:LOCALAPPDATA\AMD\GLCache" $dryRun $true
                $r6 = Remove-ForceDirectory "$env:LOCALAPPDATA\Intel\ShaderCache" $dryRun $true
                $freed = $r1.freed + $r2.freed + $r3.freed + $r4.freed + $r5.freed + $r6.freed
                $allOk = $r1.ok -and $r2.ok -and $r3.ok -and $r4.ok -and $r5.ok -and $r6.ok
                $mb = [Math]::Round($freed / 1MB, 1)
                if ($allOk) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned GPU Shader & Driver Caches ($hwGpuShort) (Freed $mb MB)" -Progress $p -AddFreed $freed
                } else {
                    $remMb = [Math]::Round(($r1.remaining + $r2.remaining + $r3.remaining + $r4.remaining + $r5.remaining + $r6.remaining) / 1MB, 1)
                    Write-JobEvent -Type "warn" -Message "$modeLabel Partially cleaned GPU Shader & Driver Caches (Freed $mb MB; $remMb MB in use)" -Progress $p -AddFreed $freed
                }
            }
            "space-recyclebin" {
                $fixedRoots = @([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [System.IO.DriveType]::Fixed -and $_.IsReady } | ForEach-Object { $_.Name.TrimEnd('\') })
                if ($fixedRoots.Count -eq 0) { $fixedRoots = @($sysDriveNoSlash) }
                $before = [int64]0
                foreach ($dr in $fixedRoots) { $before += Get-SafeDirSize "$dr\`$Recycle.Bin" }
                if (-not $dryRun) {
                    Clear-RecycleBin -Force -ErrorAction SilentlyContinue
                    foreach ($dr in $fixedRoots) { [void](Remove-ForceDirectory "$dr\`$Recycle.Bin" $false $true) }
                }
                $after = [int64]0
                if (-not $dryRun) {
                    foreach ($dr in $fixedRoots) { $after += Get-SafeDirSize "$dr\`$Recycle.Bin" }
                }
                $freed = [Math]::Max([int64]0, [int64]($before - $after))
                $mb = [Math]::Round($freed / 1MB, 1)
                Write-JobEvent -Type "success" -Message "$modeLabel Emptied Windows Recycle Bin (Freed $mb MB)" -Progress $p -AddFreed $freed
            }
            "space-winupdate" {
                $stoppedWuSvcs = @()
                try {
                    if (-not $dryRun) {
                        foreach ($wuSvc in @("wuauserv", "bits", "UsoSvc", "DoSvc")) {
                            $svcObj = Get-Service -Name $wuSvc -ErrorAction SilentlyContinue
                            if ($null -ne $svcObj -and $svcObj.Status -eq "Running") {
                                Stop-Service -Name $wuSvc -Force -ErrorAction SilentlyContinue
                                $stoppedWuSvcs += $wuSvc
                            }
                        }
                    }
                    $res = Remove-ForceDirectory "$env:SystemRoot\SoftwareDistribution\Download" $dryRun $true
                } finally {
                    foreach ($wuSvc in $stoppedWuSvcs) {
                        Start-Service -Name $wuSvc -ErrorAction SilentlyContinue
                    }
                }
                $mb = [Math]::Round($res.freed / 1MB, 1)
                if ($res.ok) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned Windows Update Download Cache (Freed $mb MB)" -Progress $p -AddFreed $res.freed
                } elseif ($script:IsAdmin) {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    Write-JobEvent -Type "warn" -Message "$modeLabel Partially cleaned Windows Update Download Cache (Freed $mb MB; $remMb MB held by an active Windows Update rollup until reboot)" -Progress $p -AddFreed $res.freed
                } else {
                    $remMb = [Math]::Round($res.remaining / 1MB, 1)
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to clean Windows Update Download Cache ($remMb MB remaining  -  requires Administrator)" -Progress $p -AddFreed $res.freed
                }
            }
            "space-devcaches" {
                $r1 = Remove-ForceDirectory "$env:LOCALAPPDATA\npm-cache" $dryRun $true
                $r2 = Remove-ForceDirectory "$env:LOCALAPPDATA\pip\Cache" $dryRun $true
                $r3 = Remove-ForceDirectory "$env:LOCALAPPDATA\SquirrelTemp" $dryRun $true
                $r4 = Remove-ForceDirectory "$env:LOCALAPPDATA\NuGet\v3-cache" $dryRun $true
                $freed = $r1.freed + $r2.freed + $r3.freed + $r4.freed
                $allOk = $r1.ok -and $r2.ok -and $r3.ok -and $r4.ok
                $mb = [Math]::Round($freed / 1MB, 1)
                if ($allOk) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned Package Manager & Installer Caches (Freed $mb MB)" -Progress $p -AddFreed $freed
                } else {
                    $remMb = [Math]::Round(($r1.remaining + $r2.remaining + $r3.remaining + $r4.remaining) / 1MB, 1)
                    Write-JobEvent -Type "warn" -Message "$modeLabel Partially cleaned Package Manager Caches (Freed $mb MB; $remMb MB in use)" -Progress $p -AddFreed $freed
                }
            }
            "space-temp" {
                $r1 = Remove-ForceDirectory "$env:TEMP" $dryRun $true
                $r2 = Remove-ForceDirectory "$env:SystemRoot\Temp" $dryRun $true
                $freed = $r1.freed + $r2.freed
                $allOk = $r1.ok -and $r2.ok
                $mb = [Math]::Round($freed / 1MB, 1)
                if ($allOk) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned User & System Temp Directories (Freed $mb MB)" -Progress $p -AddFreed $freed
                } else {
                    $remMb = [Math]::Round(($r1.remaining + $r2.remaining) / 1MB, 1)
                    Write-JobEvent -Type "warn" -Message "$modeLabel Partially cleaned Temp Directories (Freed $mb MB; $remMb MB locked by running apps)" -Progress $p -AddFreed $freed
                }
            }
            "space-logs" {
                $r1 = Remove-ForceDirectory "$env:SystemRoot\Logs" $dryRun $true
                $r2 = Remove-ForceDirectory "$env:SystemRoot\Panther" $dryRun $true
                $freed = $r1.freed + $r2.freed
                $mb = [Math]::Round($freed / 1MB, 1)
                if ($r1.ok -and $r2.ok) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned Windows CBS, DISM & Panther Logs (Freed $mb MB)" -Progress $p -AddFreed $freed
                } else {
                    $remMb = [Math]::Round(($r1.remaining + $r2.remaining) / 1MB, 1)
                    $hint = Get-LockHint ($r1.scheduledReboot + $r2.scheduledReboot)
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to clean Windows Logs ($remMb MB remaining  -  $hint)" -Progress $p -AddFreed $freed
                }
            }
            "space-dumps" {
                $r1 = Remove-ForceDirectory "$env:LOCALAPPDATA\CrashDumps" $dryRun $true
                $r2 = Remove-ForceDirectory "$env:ProgramData\Microsoft\Windows\WER" $dryRun $true
                $r3 = Remove-ForceDirectory "$env:SystemRoot\Minidump" $dryRun $true
                $freed = $r1.freed + $r2.freed + $r3.freed
                $allOk = $r1.ok -and $r2.ok -and $r3.ok
                $mb = [Math]::Round($freed / 1MB, 1)
                if ($allOk) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned Crash Dumps & Error Reports (Freed $mb MB)" -Progress $p -AddFreed $freed
                } else {
                    $remMb = [Math]::Round(($r1.remaining + $r2.remaining + $r3.remaining) / 1MB, 1)
                    Write-JobEvent -Type "warn" -Message "$modeLabel Partially cleaned Crash Dumps & Error Reports (Freed $mb MB; $remMb MB remaining)" -Progress $p -AddFreed $freed
                }
            }
            "space-thumbs" {
                $thumbs = @(Get-ChildItem "$env:LOCALAPPDATA\Microsoft\Windows\Explorer\thumbcache_*.db" -Force -ErrorAction SilentlyContinue)
                $freed = [int64]0
                foreach ($t in $thumbs) {
                    $len = $t.Length
                    if ($dryRun) {
                        $freed += $len
                    } else {
                        Remove-Item -LiteralPath $t.FullName -Force -ErrorAction SilentlyContinue
                        if (-not (Test-Path -LiteralPath $t.FullName)) { $freed += $len }
                    }
                }
                $mb = [Math]::Round($freed / 1MB, 1)
                Write-JobEvent -Type "success" -Message "$modeLabel Cleaned Explorer Thumbnail Caches (Freed $mb MB)" -Progress $p -AddFreed $freed
            }
            "space-prefetch" {
                $r1 = Remove-ForceDirectory "$env:SystemRoot\Prefetch" $dryRun $true
                $r2 = Remove-ForceDirectory "$env:SystemRoot\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache" $dryRun $true
                $freed = $r1.freed + $r2.freed
                $mb = [Math]::Round($freed / 1MB, 1)
                if ($r1.ok -and $r2.ok) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Cleaned Prefetch & Delivery Optimization Caches (Freed $mb MB)" -Progress $p -AddFreed $freed
                } else {
                    $remMb = [Math]::Round(($r1.remaining + $r2.remaining) / 1MB, 1)
                    $hint = Get-LockHint ($r1.scheduledReboot + $r2.scheduledReboot)
                    Write-JobEvent -Type "error" -Message "$modeLabel FAILED to clean Prefetch & Delivery Optimization ($remMb MB remaining  -  $hint)" -Progress $p -AddFreed $freed
                }
            }
        }
    }
}

# 3. Windows Slop & Bloatware Apps
if ($bloatItems.Count -gt 0) {
    Write-JobEvent -Type "step" -Message "$modeLabel Removing Windows Slop & Bloatware Packages ($($bloatItems.Count) selected)..."

    $patternMap = @{
        "onedrive-win32"      = "OneDrive.Win32"
        "outlook-new"         = "Microsoft.OutlookForWindows"
        "mail-calendar"       = "microsoft.windowscommunicationsapps"
        "get-help"            = "Microsoft.GetHelp"
        "people-app"          = "Microsoft.People"
        "your-phone"          = "Microsoft.YourPhone"
        "cross-device"        = "MicrosoftWindows.CrossDevice"
        "copilot-app"         = "Microsoft.Copilot"
        "core-ai"             = "MicrosoftWindows.Client.CoreAI"
        "widgets-web"         = "MicrosoftWindows.Client.WebExperience"
        "clipchamp"           = "Clipchamp.Clipchamp"
        "bing-news"           = "Microsoft.BingNews"
        "bing-weather"        = "Microsoft.BingWeather"
        "office-hub"          = "Microsoft.MicrosoftOfficeHub"
        "solitaire"           = "Microsoft.MicrosoftSolitaireCollection"
        "feedback-hub"        = "Microsoft.WindowsFeedbackHub"
        "maps-app"            = "Microsoft.WindowsMaps"
        "teams-personal"      = "MicrosoftTeams"
        "zune-music"          = "Microsoft.ZuneMusic"
        "xbox-gaming-overlay" = "Microsoft.XboxGamingOverlay"
        "xbox-game-overlay"   = "Microsoft.XboxGameOverlay"
        "xbox-tcui"           = "Microsoft.Xbox.TCUI"
        "xbox-identity"       = "Microsoft.XboxIdentityProvider"
        "xbox-speech"         = "Microsoft.XboxSpeechToTextOverlay"
        "win-camera"          = "Microsoft.WindowsCamera"
    }

    foreach ($bId in $bloatItems) {
        $p = Step-Progress
        if ($bId -eq "onedrive-win32") {
            Write-JobEvent -Type "info" -Message "$modeLabel Uninstalling Microsoft OneDrive & removing binaries..." -Progress $p
            $odPath = "$env:LOCALAPPDATA\Microsoft\OneDrive"
            $beforeSize = Get-SafeDirSize $odPath
            $odOk = $true
            if (-not $dryRun) {
                Stop-Process -Name "OneDrive*" -Force -ErrorAction SilentlyContinue
                & taskkill.exe /F /IM "OneDrive.exe" /T 2>&1 | Out-Null
                $setup64 = "$env:SystemRoot\SysWOW64\OneDriveSetup.exe"
                $setup32 = "$env:SystemRoot\System32\OneDriveSetup.exe"
                $localSetup = @(Get-ChildItem "$odPath\*\OneDriveSetup.exe" -ErrorAction SilentlyContinue | Select-Object -First 1)
                if ($localSetup.Count -gt 0) {
                    Start-Process -FilePath $localSetup[0].FullName -ArgumentList "/uninstall" -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue
                } elseif (Test-Path $setup64) {
                    Start-Process -FilePath $setup64 -ArgumentList "/uninstall" -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue
                } elseif (Test-Path $setup32) {
                    Start-Process -FilePath $setup32 -ArgumentList "/uninstall" -WindowStyle Hidden -Wait -ErrorAction SilentlyContinue
                }
                $odDirRes = Remove-ForceDirectory $odPath $false $false
                if (-not $odDirRes.ok) { $odOk = $false }
                [void](Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\OneDrive" "DisableFileSyncNGSC" 1 "DWord" $false)
                Backup-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" "OneDrive"
                Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "OneDrive" -ErrorAction SilentlyContinue
                Save-BackupSnapshot
                [void](Set-RegVal "HKCU:\Software\Classes\CLSID\{018D5C66-4533-4307-9B53-224DE2ED1FE6}" "System.IsPinnedToNameSpaceTree" 0 "DWord" $false)
                [void](Set-RegVal "HKCU:\Software\Classes\Wow6432Node\CLSID\{018D5C66-4533-4307-9B53-224DE2ED1FE6}" "System.IsPinnedToNameSpaceTree" 0 "DWord" $false)
            }
            $freed = if ($dryRun) { $beforeSize } else { [Math]::Max([int64]0, $beforeSize - (Get-SafeDirSize $odPath)) }
            $mb = [Math]::Round($freed / 1MB, 1)
            if ($odOk) {
                Write-JobEvent -Type "success" -Message "$modeLabel Uninstalled Microsoft OneDrive & unpinned from Explorer (Freed $mb MB)" -Progress $p -AddFreed $freed
            } else {
                Write-JobEvent -Type "warn" -Message "$modeLabel Partially removed OneDrive (Freed $mb MB; some files locked until reboot)" -Progress $p -AddFreed $freed
            }
        } elseif ($patternMap.ContainsKey($bId)) {
            $pat = $patternMap[$bId]
            $res = Remove-AppxWithUnlock $pat $dryRun
            $mb = [Math]::Round($res.freed / 1MB, 1)
            if ($res.ok) {
                $scopeNote = if ($dryRun) {
                    "would remove & deprovision from image"
                } elseif ($res.provisionedOk) {
                    "removed & deprovisioned from image"
                } else {
                    "removed for current user (run as Administrator to deprovision)"
                }
                Write-JobEvent -Type "success" -Message "$modeLabel Package '$pat' $scopeNote (Freed $mb MB)" -Progress $p -AddFreed $res.freed
            } else {
                Write-JobEvent -Type "error" -Message "$modeLabel Failed to fully remove package '$pat' ($($res.failed) package(s) still present)" -Progress $p -AddFreed $res.freed
            }
        }
    }
}

# 3.5. RAM, GPU/Graphics & PC Efficiency Optimizations
if ($perfItems.Count -gt 0) {
    Write-JobEvent -Type "step" -Message "$modeLabel Applying RAM, $hwGpuShort GPU & $hwCpuShort Efficiency Optimizations ($($perfItems.Count) selected)..."

    foreach ($perfId in $perfItems) {
        $p = Step-Progress
        switch ($perfId) {
            "perf-hags" {
                $ok = Set-RegVal "HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" "HwSchMode" 2 "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Enabled Hardware-Accelerated GPU Scheduling (HwSchMode=2 for $hwGpuShort)" "$modeLabel Failed to enable HAGS (HwSchMode=2)" $p
            }
            "perf-mpo" {
                $ok = Set-RegVal "HKLM:\SOFTWARE\Microsoft\Windows\Dwm" "OverlayTestMode" 5 "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Disabled DWM Multi-Plane Overlay (OverlayTestMode=5) to fix $hwGpuShort stutter & alt-tab lag" "$modeLabel Failed to set DWM OverlayTestMode=5" $p
            }
            "perf-gpu-prio" {
                $gKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games"
                $ok = (Set-RegVal $gKey "GPU Priority" 8 "DWord" $dryRun) -and
                      (Set-RegVal $gKey "Priority" 6 "DWord" $dryRun) -and
                      (Set-RegVal $gKey "Scheduling Category" "High" "String" $dryRun) -and
                      (Set-RegVal $gKey "SFIO Priority" "High" "String" $dryRun)
                Write-OpResult $ok "$modeLabel Boosted MMCSS Games Profile (GPU Priority=8, Thread Priority=6, Scheduling=High)" "$modeLabel Failed to boost MMCSS Games GPU Priority" $p
            }
            "perf-transparency" {
                $ok = Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" "EnableTransparency" 0 "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Disabled Windows Desktop Acrylic/Mica Blur GPU & VRAM overhead" "$modeLabel Failed to disable desktop transparency" $p
            }
            "perf-fso" {
                $ok = (Set-RegVal "HKCU:\System\GameConfigStore" "GameDVR_FSEBehaviorMode" 2 "DWord" $dryRun) -and
                      (Set-RegVal "HKCU:\System\GameConfigStore" "GameDVR_HonorUserFSEBehaviorMode" 1 "DWord" $dryRun) -and
                      (Set-RegVal "HKCU:\System\GameConfigStore" "GameDVR_FSEBehavior" 2 "DWord" $dryRun) -and
                      (Set-RegVal "HKCU:\System\GameConfigStore" "GameDVR_DXGIHonorFSEWindowsCompatible" 1 "DWord" $dryRun)
                Write-OpResult $ok "$modeLabel Disabled Windows Fullscreen Optimizations for lower input latency" "$modeLabel Failed to disable Fullscreen Optimizations" $p
            }
            "perf-svchost" {
                $ok = Set-RegVal "HKLM:\SYSTEM\CurrentControlSet\Control" "SvcHostSplitThresholdInKB" $targetSvcKB "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Set SvcHostSplitThresholdInKB=$targetSvcKB ($hwRamLabel) to merge split svchost.exe processes" "$modeLabel Failed to set SvcHostSplitThresholdInKB=$targetSvcKB" $p
            }
            "perf-ndu" {
                $ok = Set-RegVal "HKLM:\SYSTEM\CurrentControlSet\Services\Ndu" "Start" 4 "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Disabled Ndu.sys Network Data Usage Driver (Start=4) to stop non-paged RAM leak" "$modeLabel Failed to disable Ndu.sys driver" $p
            }
            "perf-sysmain" {
                $ok = Disable-SystemService "SysMain" $dryRun
                Write-OpResult $ok "$modeLabel Stopped & Disabled SysMain (Superfetch) background RAM preloader" "$modeLabel Failed to stop/disable SysMain service" $p
            }
            "perf-startup-edge" {
                $ok = $true
                if (-not $dryRun) {
                    try {
                        $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
                        $props = Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue
                        if ($props) {
                            foreach ($prop in $props.PSObject.Properties) {
                                if ($prop.Name -like "MicrosoftEdgeAutoLaunch*" -or $prop.Name -like "GoogleChromeAutoLaunch*") {
                                    Backup-RegVal $runKey $prop.Name
                                    Remove-ItemProperty -Path $runKey -Name $prop.Name -ErrorAction Stop
                                }
                            }
                        }
                    } catch {
                        $ok = $false
                    }
                    Save-BackupSnapshot
                }
                Write-OpResult $ok "$modeLabel Removed secret Edge & Chrome/Brave background startup pre-launchers from HKCU\Run" "$modeLabel Failed to remove startup browser pre-launchers" $p
            }
            "perf-startup-bloat" {
                $ok = $true
                $removedNames = @()
                if (-not $dryRun -and $bloatTargets.Count -gt 0) {
                    try {
                        $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
                        $props = Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue
                        foreach ($bName in $bloatTargets) {
                            if ($props -and $null -ne $props.PSObject.Properties[$bName]) {
                                Backup-RegVal $runKey $bName
                                Remove-ItemProperty -Path $runKey -Name $bName -ErrorAction Stop
                                $removedNames += $bName
                            }
                        }
                        if ($removedNames -contains "RobloxPlayerBeta") {
                            Stop-Process -Name "RobloxPlayerBeta" -Force -ErrorAction SilentlyContinue
                        }
                    } catch {
                        $ok = $false
                    }
                    Save-BackupSnapshot
                }
                $bloatSummary = if ($dryRun -and $bloatTargets.Count -gt 0) {
                    "$modeLabel Would remove startup tray bloat ($($bloatTargets -join ', ')) from HKCU\Run"
                } elseif ($removedNames.Count -gt 0) {
                    "$modeLabel Removed startup tray bloat ($($removedNames -join ', ')) from HKCU\Run"
                } else {
                    "$modeLabel Verified no detected tray bloat remains in HKCU\Run"
                }
                Write-OpResult $ok $bloatSummary "$modeLabel Failed to remove startup tray bloat" $p
            }
            "perf-wsearch" {
                $ok = Disable-SystemService "WSearch" $dryRun
                Write-OpResult $ok "$modeLabel Stopped & Disabled Windows Search background disk indexer (WSearch)" "$modeLabel Failed to stop/disable WSearch service" $p
            }
            "perf-powerplan" {
                $ok = $true
                if (-not $dryRun -and $null -eq $script:BackupData.powerPlan) {
                    $prevGuid = ""
                    $activeRaw = (& powercfg.exe /getactivescheme 2>&1) -join " "
                    if ($activeRaw -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
                        $prevGuid = $Matches[1]
                    }
                    $prevPciAspm = $null
                    $prevUsbSuspend = $null
                    try {
                        $pciQ = (& powercfg.exe /query 381b4222-f694-41f0-9685-ff5bb260df2e SUB_PCIEXPRESS ee12f906-d277-404b-b6da-e5fa1a576df5 2>$null) -join "`n"
                        if ($pciQ -match 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)') {
                            $prevPciAspm = [Convert]::ToInt32($Matches[1], 16)
                        }
                        $usbQ = (& powercfg.exe /query 381b4222-f694-41f0-9685-ff5bb260df2e 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 2>$null) -join "`n"
                        if ($usbQ -match 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)') {
                            $prevUsbSuspend = [Convert]::ToInt32($Matches[1], 16)
                        }
                    } catch {}
                    $script:BackupData.powerPlan = [ordered]@{
                        previousActiveGuid = $prevGuid
                        createdSchemeGuids = @()
                        reusedSchemeGuid   = $null
                        prevBalancedPciAspm    = $prevPciAspm
                        prevBalancedUsbSuspend = $prevUsbSuspend
                    }
                }
                if ($powerPlanMode -eq "ac-balanced") {
                    if (-not $dryRun) {
                        & powercfg.exe /setactive 381b4222-f694-41f0-9685-ff5bb260df2e 2>&1 | Out-Null
                        if ($LASTEXITCODE -ne 0) { $ok = $false }
                        & powercfg.exe /setacvalueindex SCHEME_CURRENT SUB_PCIEXPRESS ee12f906-d277-404b-b6da-e5fa1a576df5 0 2>&1 | Out-Null
                        & powercfg.exe /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0 2>&1 | Out-Null
                        & powercfg.exe /setactive SCHEME_CURRENT 2>&1 | Out-Null
                        if ($LASTEXITCODE -ne 0) { $ok = $false }
                        Save-BackupSnapshot
                    }
                    Write-OpResult $ok "$modeLabel Tuned Balanced AC Power Plan for $hwCpuShort (AC PCIe ASPM & USB Selective Suspend Off; DC battery savings preserved)" "$modeLabel Failed to tune Balanced AC Power Plan" $p
                } else {
                    if (-not $dryRun) {
                        $existingUltGuid = $null
                        $listLines = @(& powercfg.exe /list 2>&1)
                        foreach ($line in $listLines) {
                            if ($line -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
                                $candGuid = $Matches[1]
                                $isUlt = ($line -match 'Ultimate Performance') -or ($candGuid -ieq 'e9a42b02-d5df-448d-aa00-03f14749eb61')
                                if (-not $isUlt) {
                                    $schemeReg = "HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\$candGuid"
                                    $fn = (Get-ItemProperty -LiteralPath $schemeReg -Name "FriendlyName" -ErrorAction SilentlyContinue).FriendlyName
                                    if ($fn -and ($fn -match 'powrprof\.dll,-19|Ultimate Performance')) {
                                        $isUlt = $true
                                    }
                                }
                                if ($isUlt) {
                                    $existingUltGuid = $candGuid
                                    break
                                }
                            }
                        }

                        if ($existingUltGuid) {
                            $script:BackupData.powerPlan.reusedSchemeGuid = $existingUltGuid
                            & powercfg.exe /setactive $existingUltGuid 2>&1 | Out-Null
                            if ($LASTEXITCODE -ne 0) { $ok = $false }
                        } else {
                            $dupOut = (& powercfg.exe -duplicatescheme e9a42b02-d5df-448d-aa00-03f14749eb61 2>&1) -join " "
                            if ($dupOut -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
                                $newGuid = $Matches[1]
                                $script:BackupData.powerPlan.createdSchemeGuids = @($script:BackupData.powerPlan.createdSchemeGuids) + @($newGuid)
                                & powercfg.exe /setactive $newGuid 2>&1 | Out-Null
                                if ($LASTEXITCODE -ne 0) { $ok = $false }
                            } else {
                                & powercfg.exe /setactive 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c 2>&1 | Out-Null
                                if ($LASTEXITCODE -ne 0) { $ok = $false }
                            }
                        }
                        & powercfg.exe /setacvalueindex SCHEME_CURRENT SUB_PCIEXPRESS ee12f906-d277-404b-b6da-e5fa1a576df5 0 2>&1 | Out-Null
                        & powercfg.exe /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0 2>&1 | Out-Null
                        & powercfg.exe /setactive SCHEME_CURRENT 2>&1 | Out-Null
                        if ($LASTEXITCODE -ne 0) { $ok = $false }
                        Save-BackupSnapshot
                    }
                    Write-OpResult $ok "$modeLabel Unlocked & Activated Ultimate Performance Power Plan for $hwCpuShort (PCIe ASPM & USB Selective Suspend Off)" "$modeLabel Failed to activate Ultimate Performance Power Plan" $p
                }
            }
            "perf-throttling" {
                $mmKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"
                $ok = (Set-RegVal $mmKey "SystemResponsiveness" 10 "DWord" $dryRun) -and
                      (Set-RegVal $mmKey "NetworkThrottlingIndex" -1 "DWord" $dryRun)
                Write-OpResult $ok "$modeLabel Reduced CPU Background Reservation (SystemResponsiveness=10) & Disabled Network Throttling (FFFFFFFF)" "$modeLabel Failed to update CPU/Network throttling registry keys" $p
            }
            "perf-win32prio" {
                $ok = Set-RegVal "HKLM:\SYSTEM\CurrentControlSet\Control\PriorityControl" "Win32PrioritySeparation" 38 "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Optimized Win32PrioritySeparation=38 (0x26 Short Quantum Foreground Boost)" "$modeLabel Failed to set Win32PrioritySeparation=38" $p
            }
            "perf-timer" {
                $ok = Set-RegVal "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\kernel" "GlobalTimerResolutionRequests" 1 "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Enabled Global High-Precision Timer Resolution (GlobalTimerResolutionRequests=1)" "$modeLabel Failed to set GlobalTimerResolutionRequests=1" $p
            }
            "perf-ntfs" {
                $ok = $true
                if (-not $dryRun) {
                    $fsRegPath = "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem"
                    Backup-RegVal $fsRegPath "NtfsDisable8dot3NameCreation"
                    Backup-RegVal $fsRegPath "NtfsDisableLastAccessUpdate"
                    $ok83 = Set-RegVal $fsRegPath "NtfsDisable8dot3NameCreation" 1 "DWord" $false
                    & fsutil.exe behavior set disablelastaccess 1 2>&1 | Out-Null
                    $okLa = ($LASTEXITCODE -eq 0)
                    if (-not $okLa) {
                        $okLa = Set-RegVal $fsRegPath "NtfsDisableLastAccessUpdate" 1 "DWord" $false
                    }
                    & fsutil.exe behavior set disable8dot3 1 2>&1 | Out-Null
                    if ($LASTEXITCODE -ne 0 -and -not $ok83) { $ok83 = $false }
                    $ok = ($okLa -and $ok83)
                }
                Write-OpResult $ok "$modeLabel Optimized $hwDiskName NTFS (Disabled LastAccess timestamps & 8.3 legacy short names)" "$modeLabel Failed to optimize storage NTFS settings" $p
            }
            "perf-network-nagle" {
                $ok = $true
                $ethGuids = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
                $excludeNicRx = 'Wi-Fi|Wireless|WLAN|802\.11|Bluetooth|Virtual|VPN|Hyper-V|VMware|VirtualBox|Loopback|TAP|TUN|WireGuard|RNDIS|PPP|WAN Miniport'
                try {
                    $physAdapters = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object {
                        $_.Status -eq 'Up' -and
                        (-not $_.Virtual) -and
                        ($_.MediaType -eq '802.3' -or $_.PhysicalMediaType -eq '802.3') -and
                        ($_.InterfaceDescription -notmatch $excludeNicRx) -and
                        ($_.Name -notmatch $excludeNicRx)
                    })
                    foreach ($pa in $physAdapters) {
                        if ($pa.InterfaceGuid) {
                            $null = $ethGuids.Add(([string]$pa.InterfaceGuid).Trim())
                        }
                    }
                } catch {
                    try {
                        $cimNics = @(Get-CimInstance Win32_NetworkAdapter -Filter "PhysicalAdapter = TRUE AND NetConnectionStatus = 2" -ErrorAction SilentlyContinue)
                        foreach ($cn in $cimNics) {
                            if ($cn.GUID -and ($cn.AdapterTypeID -eq 0 -or $cn.AdapterType -match 'Ethernet') -and ($cn.Name -notmatch $excludeNicRx)) {
                                $null = $ethGuids.Add(([string]$cn.GUID).Trim())
                            }
                        }
                    } catch {}
                }

                if ($ethGuids.Count -eq 0) {
                    Write-JobEvent -Type "warn" -Message "$modeLabel No active physical Ethernet adapter detected  -  skipped Nagle's Algorithm override" -Progress $p
                } else {
                    $matchedCount = 0
                    $ifaces = @(Get-ChildItem "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces" -ErrorAction SilentlyContinue)
                    foreach ($ifc in $ifaces) {
                        if ($ethGuids.Contains($ifc.PSChildName)) {
                            $rA = Set-RegVal $ifc.PSPath "TcpAckFrequency" 1 "DWord" $dryRun
                            $rB = Set-RegVal $ifc.PSPath "TCPNoDelay" 1 "DWord" $dryRun
                            if (-not ($rA -and $rB)) { $ok = $false }
                            else { $matchedCount++ }
                        }
                    }
                    if ($matchedCount -eq 0 -and $ok) {
                        Write-JobEvent -Type "warn" -Message "$modeLabel Active physical Ethernet interface GUID not found in TCP/IP registry  -  skipped Nagle override" -Progress $p
                    } else {
                        Write-OpResult $ok "$modeLabel Disabled Nagle's Algorithm (TcpAckFrequency=1, TCPNoDelay=1) on active physical Ethernet ($hwNicName)" "$modeLabel Failed to disable Nagle's Algorithm on active physical Ethernet" $p
                    }
                }
            }
            "perf-mouse-raw" {
                $ok = (Set-RegVal "HKCU:\Control Panel\Mouse" "MouseSpeed" "0" "String" $dryRun) -and
                      (Set-RegVal "HKCU:\Control Panel\Mouse" "MouseThreshold1" "0" "String" $dryRun) -and
                      (Set-RegVal "HKCU:\Control Panel\Mouse" "MouseThreshold2" "0" "String" $dryRun)
                if ($ok -and -not $dryRun) {
                    try {
                        if (-not ("WinPurgeMouse" -as [type])) {
                            Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinPurgeMouse {
    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, int[] pvParam, uint fWinIni);
}
"@ -ErrorAction SilentlyContinue
                        }
                        [void][WinPurgeMouse]::SystemParametersInfo(0x0004, 0, [int[]]@(0, 0, 0), 3)
                    } catch {}
                }
                Write-OpResult $ok "$modeLabel Enabled 1:1 Raw Mouse Input (Disabled Windows Pointer Acceleration)" "$modeLabel Failed to apply 1:1 Raw Mouse Input" $p
            }
        }
    }
}

# 4. Privacy, AI, Telemetry & UI Tweaks
if ($tweakItems.Count -gt 0) {
    Write-JobEvent -Type "step" -Message "$modeLabel Applying AI, Privacy & UI Tweaks ($($tweakItems.Count) selected)..."

    foreach ($tId in $tweakItems) {
        $p = Step-Progress
        switch ($tId) {
            "tweak-copilot" {
                $okCu = Set-RegVal "HKCU:\Software\Policies\Microsoft\Windows\WindowsCopilot" "TurnOffWindowsCopilot" 1 "DWord" $dryRun
                $okBtn = Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" "ShowCopilotButton" 0 "DWord" $dryRun
                $okLm = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsCopilot" "TurnOffWindowsCopilot" 1 "DWord" $dryRun
                Write-OpResult ($okCu -and $okBtn -and $okLm) "$modeLabel Disabled Windows Copilot & Taskbar AI Button" "$modeLabel Failed to apply machine-wide Windows Copilot policy" $p
            }
            "tweak-recall" {
                $ok1 = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsAI" "DisableAIDataAnalysis" 1 "DWord" $dryRun
                $ok2 = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsAI" "TurnOffSavingSnapshots" 1 "DWord" $dryRun
                $ok3 = Set-RegVal "HKCU:\Software\Policies\Microsoft\Windows\WindowsAI" "DisableAIDataAnalysis" 1 "DWord" $dryRun
                if ($ok1 -and -not $dryRun) {
                    & DISM.exe /Online /Disable-Feature /FeatureName:Recall /NoRestart 2>&1 | Out-Null
                }
                Write-OpResult ($ok1 -and $ok2 -and $ok3) "$modeLabel Disabled Windows Recall & AI Screen Snapshots" "$modeLabel Failed to disable Windows Recall HKLM policies" $p
            }
            "tweak-telemetry" {
                $ok1 = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\DataCollection" "AllowTelemetry" 0 "DWord" $dryRun
                $ok2 = Set-RegVal "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\DataCollection" "AllowTelemetry" 0 "DWord" $dryRun
                $ok3 = Disable-SystemService "DiagTrack" $dryRun
                $ok4 = Disable-SystemService "dmwappushservice" $dryRun
                Write-OpResult ($ok1 -and $ok2 -and $ok3 -and $ok4) "$modeLabel Blocked Windows Telemetry (AllowTelemetry=0) & disabled DiagTrack" "$modeLabel Failed to block Windows Telemetry / DiagTrack" $p
            }
            "tweak-bing-start" {
                $ok = (Set-RegVal "HKCU:\Software\Policies\Microsoft\Windows\Explorer" "DisableSearchBoxSuggestions" 1 "DWord" $dryRun) -and
                      (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Search" "BingSearchEnabled" 0 "DWord" $dryRun) -and
                      (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Search" "CortanaConsent" 0 "DWord" $dryRun)
                Write-OpResult $ok "$modeLabel Removed Bing Web Search & Suggestions from Start Menu" "$modeLabel Failed to remove Bing Web Search from Start Menu" $p
            }
            "tweak-consumer-ads" {
                $cdm = "HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager"
                $okCu = (Set-RegVal $cdm "SilentInstalledAppsEnabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal $cdm "SystemPaneSuggestionsEnabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal $cdm "SoftLandingEnabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal $cdm "RotatingLockScreenOverlayEnabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal $cdm "SubscribedContent-338389Enabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal $cdm "SubscribedContent-310093Enabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" "Start_IrisRecommendations" 0 "DWord" $dryRun)
                $okLm = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent" "DisableWindowsConsumerFeatures" 1 "DWord" $dryRun
                Write-OpResult ($okCu -and $okLm) "$modeLabel Blocked Silent Promo App Installs, Start Menu Ads & Lock Screen Tips" "$modeLabel Failed to set HKLM DisableWindowsConsumerFeatures policy" $p
            }
            "tweak-widgets" {
                if (-not $dryRun) {
                    Stop-Process -Name "Widgets*" -Force -ErrorAction SilentlyContinue
                }
                [void](Remove-AppxWithUnlock "MicrosoftWindows.Client.WebExperience" $dryRun)
                $okCu = Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" "TaskbarDa" 0 "DWord" $dryRun
                $okLm = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Dsh" "AllowNewsAndInterests" 0 "DWord" $dryRun
                $webExpCount = @(Get-AppxPackage -Name "*MicrosoftWindows.Client.WebExperience*" -ErrorAction SilentlyContinue).Count
                $ucpdRunning = ((Get-Service -Name "UCPD" -ErrorAction SilentlyContinue).Status -eq "Running")

                if ($dryRun) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Would remove Windows Widgets package (WebExperience) and apply TaskbarDa=0 / AllowNewsAndInterests=0 policy" -Progress $p
                } elseif ($okCu -and $okLm) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Disabled Taskbar Widgets & MSN News Feed Daemon" -Progress $p
                } elseif ($webExpCount -eq 0) {
                    Write-JobEvent -Type "success" -Message "$modeLabel Windows Widgets package (WebExperience) removed/absent; Windows 11 UCPD protects TaskbarDa/Dsh from direct PowerShell writes (toggle Settings > Personalization > Taskbar > Widgets > Off if the icon still appears)" -Progress $p
                } elseif ($script:IsAdmin -and $ucpdRunning) {
                    Write-JobEvent -Type "warn" -Message "$modeLabel Windows 11 UCPD driver blocked PowerShell from editing TaskbarDa/AllowNewsAndInterests; disable Widgets via Settings > Personalization > Taskbar > Widgets > Off or Group Policy (gpedit.msc)" -Progress $p
                } else {
                    Write-OpResult $false "$modeLabel Disabled Taskbar Widgets & MSN News Feed Daemon" "$modeLabel Failed to disable Windows Widgets" $p
                }
            }
            "tweak-ad-id" {
                $okCu = (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\AdvertisingInfo" "Enabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Privacy" "TailoredExperiencesWithDiagnosticDataEnabled" 0 "DWord" $dryRun)
                $okLm = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\System" "PublishUserActivities" 0 "DWord" $dryRun
                Write-OpResult ($okCu -and $okLm) "$modeLabel Disabled Windows Advertising ID & Tailored Experiences" "$modeLabel Failed to set HKLM PublishUserActivities=0 policy" $p
            }
            "tweak-bg-apps" {
                $ok = (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications" "GlobalUserDisabled" 1 "DWord" $dryRun) -and
                      (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Search" "BackgroundAppGlobalToggle" 0 "DWord" $dryRun)
                Write-OpResult $ok "$modeLabel Disabled UWP Store Apps from running in the background" "$modeLabel Failed to disable background UWP Store apps" $p
            }
            "tweak-gamedvr" {
                $okCu = (Set-RegVal "HKCU:\System\GameConfigStore" "GameDVR_Enabled" 0 "DWord" $dryRun) -and
                        (Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\GameDVR" "AppCaptureEnabled" 0 "DWord" $dryRun)
                $okLm = Set-RegVal "HKLM:\SOFTWARE\Policies\Microsoft\Windows\GameDVR" "AllowGameDVR" 0 "DWord" $dryRun
                Write-OpResult ($okCu -and $okLm) "$modeLabel Disabled Background GameDVR Screen Recording" "$modeLabel Failed to set HKLM AllowGameDVR=0 policy" $p
            }
            "tweak-classic-menu" {
                $ok = $true
                if (-not $dryRun) {
                    try {
                        $clsidPath = "HKCU:\Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\InprocServer32"
                        Backup-CreatedRegKey "HKCU:\Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}"
                        Backup-CreatedRegKey $clsidPath
                        Backup-RegVal $clsidPath "(Default)"
                        $ok = Set-RegVal $clsidPath "(Default)" "" "String" $false
                    } catch {
                        $ok = $false
                    }
                }
                Write-OpResult $ok "$modeLabel Enabled Classic Full Windows Context Menu" "$modeLabel Failed to enable Classic Context Menu" $p
            }
            "tweak-file-ext" {
                $ok = Set-RegVal "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" "HideFileExt" 0 "DWord" $dryRun
                Write-OpResult $ok "$modeLabel Enabled file extensions in File Explorer" "$modeLabel Failed to enable file extensions" $p
            }
            "tweak-hibernation" {
                $ok = $true
                if (-not $dryRun) {
                    $hiberEnabledVal = (Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\Power" -Name "HibernateEnabled" -ErrorAction SilentlyContinue).HibernateEnabled
                    $wasHiberOn = ($hiberEnabledVal -eq 1) -or (Test-Path -LiteralPath "$sysDriveNoSlash\hiberfil.sys" -ErrorAction SilentlyContinue)
                    $script:BackupData.hibernation = [ordered]@{
                        modified   = $true
                        wasEnabled = [bool]$wasHiberOn
                    }
                    & powercfg.exe /h off 2>&1 | Out-Null
                    if ($LASTEXITCODE -ne 0) { $ok = $false }
                    Save-BackupSnapshot
                }
                Write-OpResult $ok "$modeLabel Disabled Hibernation (powercfg /h off)" "$modeLabel Failed to disable Hibernation" $p
            }
        }
    }
}

Save-BackupSnapshot

$totalGb = [Math]::Round($script:TotalFreed / 1GB, 2)
$totalMb = [Math]::Round($script:TotalFreed / 1MB, 1)
$sizeText = if ($totalGb -ge 1) { "$totalGb GB ($totalMb MB)" } else { "$totalMb MB" }
Write-JobEvent -Type "done" -Message "$modeLabel Completed ($($script:SuccessCount) succeeded, $($script:FailedCount) failed) | Disk Space Reclaimed: $sizeText" -Progress 100

if ($ShowTerminal) {
    if ($script:FailedCount -gt 0) {
        Write-Host ""
        $promptMsg = if ($script:IsAdmin) {
            "Some operations reported errors (locked or Windows-protected items). Press Enter to close"
        } else {
            "Some operations failed (requires Administrator). Press Enter to close"
        }
        Read-Host $promptMsg | Out-Null
    } else {
        Start-Sleep -Seconds 3
    }
}
