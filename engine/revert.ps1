# WinPurge - Restore Windows Performance Defaults (engine/revert.ps1)
param(
    [Parameter(Mandatory=$true)][string]$LogFile,
    [string]$BackupFile = "",
    [switch]$DryRun,
    [switch]$ShowTerminal
)

$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"

$script:SuccessCount = 0
$script:FailedCount = 0
$script:TotalSteps = 16
$script:StepIndex = 0
$script:IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$script:LastRegError = ""

function Write-JobEvent {
    param(
        [string]$Type = "info",
        [string]$Message = "",
        [int]$Progress = -1
    )
    if ($Type -eq "success") { $script:SuccessCount++ }
    elseif ($Type -eq "error") { $script:FailedCount++ }

    $ts = (Get-Date).ToString("HH:mm:ss")
    $evt = @{
        ts         = $ts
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
                $c = if ($script:FailedCount -gt 0) { "Yellow" } else { "Green" }
                Write-Host "`n================================================================================" -ForegroundColor $c
                Write-Host "  $Message" -ForegroundColor $c
                Write-Host "================================================================================" -ForegroundColor $c
            }
            default   { Write-Host "[$ts] [$tag] $Message" -ForegroundColor Gray }
        }
    } else {
        Write-Output $evt
    }
}

function Next-Pct {
    $script:StepIndex++
    return [Math]::Min(96, [int](($script:StepIndex / $script:TotalSteps) * 92) + 4)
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

function Convert-BackupRegValue($RawVal, [string]$RegType) {
    $validType = Resolve-ValidRegValueKind $RegType
    switch ($validType) {
        "DWord"       { return (ConvertTo-SafeDword $RawVal) }
        "QWord"       {
            if ($null -eq $RawVal) { return [int64]0 }
            if ($RawVal -is [string] -and $RawVal.Trim() -match '^0x[0-9a-fA-F]+$') {
                $u64 = [Convert]::ToUInt64($RawVal.Trim().Substring(2), 16)
                return [BitConverter]::ToInt64([BitConverter]::GetBytes($u64), 0)
            }
            return [int64]$RawVal
        }
        "Binary"      {
            if ($RawVal -is [byte[]]) { return $RawVal }
            if ($null -eq $RawVal) { return [byte[]]@() }
            return [byte[]]@($RawVal | ForEach-Object { [byte]$_ })
        }
        "MultiString" {
            if ($null -eq $RawVal) { return [string[]]@() }
            return [string[]]@($RawVal | ForEach-Object { [string]$_ })
        }
        default       {
            if ($null -eq $RawVal) { return "" }
            return [string]$RawVal
        }
    }
}

function Set-RegSafe([string]$RegPath, [string]$Name, $Value, [string]$Type = "DWord") {
    $script:LastRegError = ""
    if ($DryRun) { return $true }
    $regKey = $null
    try {
        Ensure-HkcrDrive $RegPath
        $validType = Resolve-ValidRegValueKind $Type
        $kindEnum = [Microsoft.Win32.RegistryValueKind]::$validType
        $typedVal = Convert-BackupRegValue $Value $validType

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
        return $true
    } catch {
        $script:LastRegError = $_.Exception.Message
        return $false
    } finally {
        if ($null -ne $regKey) { $regKey.Dispose() }
    }
}

function Remove-RegValSafe([string]$RegPath, [string]$Name) {
    $script:LastRegError = ""
    if ($DryRun) { return $true }
    $regKey = $null
    try {
        Ensure-HkcrDrive $RegPath
        if (-not (Test-Path -LiteralPath $RegPath)) { return $true }
        $regKey = Open-WritableRegKey $RegPath $false
        if ($null -eq $regKey) { return $true }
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
            $regKey.DeleteValue($matchedName, $false)
        }
        return $true
    } catch {
        $script:LastRegError = $_.Exception.Message
        return $false
    } finally {
        if ($null -ne $regKey) { $regKey.Dispose() }
    }
}

function Ensure-HkcrDrive([string]$RegPath) {
    if ($RegPath -like "HKCR:*") {
        if (-not (Get-PSDrive -Name "HKCR" -ErrorAction SilentlyContinue)) {
            New-PSDrive -PSProvider Registry -Root HKEY_CLASSES_ROOT -Name HKCR -ErrorAction SilentlyContinue | Out-Null
        }
    }
}

function Restore-RegFromBackupEntry($Entry) {
    if ($null -eq $Entry) { return $true }
    $path = [string]$Entry.path
    $name = [string]$Entry.name
    Ensure-HkcrDrive $path
    if ([bool]$Entry.existed) {
        $rawType = if ($Entry.type) { [string]$Entry.type } else { "String" }
        if ($rawType -match '^(?i)(Unknown|None)$') {
            Write-JobEvent -Type "warn" -Message "$modeLabel Skipped restoring registry value '$name' at '$path' due to unsupported backup type '$rawType'." -Progress -1
            return $true
        }
        $regType = Resolve-ValidRegValueKind $rawType
        $typedVal = Convert-BackupRegValue $Entry.value $regType
        $targetName = if ($name -eq "" -or $name -eq "(Default)") { "(Default)" } else { $name }
        return (Set-RegSafe $path $targetName $typedVal $regType)
    } else {
        return (Remove-RegValSafe $path $name)
    }
}

function Restore-RegWithFallback([string]$RegPath, [string]$Name, $FallbackValue, [string]$FallbackType = "DWord", [bool]$RemoveIfNoBackup = $false) {
    $normName = if ($Name -eq "(Default)") { "" } else { [string]$Name }
    $k = "$($RegPath.ToLowerInvariant())|$($normName.ToLowerInvariant())"
    if ($script:BackupRegMap.ContainsKey($k)) {
        $script:ConsumedBackupReg[$k] = $true
        return (Restore-RegFromBackupEntry $script:BackupRegMap[$k])
    }
    if ($RemoveIfNoBackup) {
        return (Remove-RegValSafe $RegPath $Name)
    }
    return (Set-RegSafe $RegPath $Name $FallbackValue $FallbackType)
}

function Restore-ServiceState([string]$ServiceName, [int]$DefaultStart = 2, [int]$DefaultDelayed = 0, [bool]$StartIfRunningDefault = $true) {
    $script:LastRegError = ""
    if ($DryRun) { return $true }
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -eq $svc) { return $true }

    $k = $ServiceName.ToLowerInvariant()
    $targetStart = $DefaultStart
    $targetDelayed = $DefaultDelayed
    $shouldStart = $StartIfRunningDefault

    if ($script:BackupSvcMap.ContainsKey($k)) {
        $script:ConsumedBackupSvc[$k] = $true
        $bSvc = $script:BackupSvcMap[$k]
        if ($null -ne $bSvc.start) { $targetStart = [int]$bSvc.start }
        if ($null -ne $bSvc.delayedAutoStart) { $targetDelayed = [int]$bSvc.delayedAutoStart }
        $shouldStart = ([string]$bSvc.status -eq "Running")
    }

    try {
        $svcReg = "HKLM:\SYSTEM\CurrentControlSet\Services\$ServiceName"
        if ($targetStart -eq 2 -and $targetDelayed -eq 1) {
            & sc.exe config $ServiceName start= delayed-auto 2>&1 | Out-Null
            [void](Set-RegSafe $svcReg "Start" 2 "DWord")
            [void](Set-RegSafe $svcReg "DelayedAutoStart" 1 "DWord")
        } else {
            $startupMode = switch ($targetStart) {
                2 { "Automatic" }
                3 { "Manual" }
                4 { "Disabled" }
                default { "Automatic" }
            }
            Set-Service -Name $ServiceName -StartupType $startupMode -ErrorAction Stop
            if ($targetStart -eq 2) {
                [void](Set-RegSafe $svcReg "DelayedAutoStart" 0 "DWord")
            }
        }
        if ($shouldStart -and $targetStart -ne 4 -and $svc.Status -ne "Running") {
            Start-Service -Name $ServiceName -ErrorAction SilentlyContinue
        }
        return $true
    } catch {
        $script:LastRegError = $_.Exception.Message
        return $false
    }
}

# Load backup JSON(s) from .jobs/ if present
$script:BackupFilesLoaded = New-Object System.Collections.Generic.List[string]
$script:BackupRegMap = @{}
$script:ConsumedBackupReg = @{}
$script:BackupCreatedKeys = New-Object System.Collections.Generic.List[string]
$script:BackupSvcMap = @{}
$script:ConsumedBackupSvc = @{}
$script:BackupPrevPlanGuid = ""
$script:BackupPrevPciAspm = $null
$script:BackupPrevUsbSuspend = $null
$script:BackupHadPowerPlan = $false
$script:BackupCreatedSchemes = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$script:BackupHibernation = $null

$candidateBackups = @()
if (-not [string]::IsNullOrWhiteSpace($BackupFile) -and (Test-Path -LiteralPath $BackupFile)) {
    $candidateBackups = @(Get-Item -LiteralPath $BackupFile -ErrorAction SilentlyContinue)
} else {
    $repoRoot = Split-Path -Parent $PSScriptRoot
    $searchDirs = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($LogFile)) {
        $logParent = Split-Path -Parent $LogFile
        if (-not [string]::IsNullOrWhiteSpace($logParent)) {
            $null = $searchDirs.Add($logParent)
        }
    }
    $repoJobs = Join-Path $repoRoot ".jobs"
    if (-not ($searchDirs -contains $repoJobs)) {
        $null = $searchDirs.Add($repoJobs)
    }
    $localAppJobs = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "WinPurge\jobs"
    if (-not ($searchDirs -contains $localAppJobs)) {
        $null = $searchDirs.Add($localAppJobs)
    }
    $seenBackupPaths = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $collected = New-Object System.Collections.Generic.List[System.IO.FileInfo]
    foreach ($sDir in $searchDirs) {
        if (Test-Path -LiteralPath $sDir) {
            $found = @(
                Get-ChildItem -LiteralPath $sDir -Filter "backup_*.json" -File -ErrorAction SilentlyContinue |
                    Where-Object { $_.Name -notlike "*.reverted.json" }
            )
            foreach ($fi in $found) {
                if ($seenBackupPaths.Add($fi.FullName)) {
                    $null = $collected.Add($fi)
                }
            }
        }
    }
    $candidateBackups = @($collected | Sort-Object CreationTimeUtc, LastWriteTimeUtc)
}

foreach ($bf in $candidateBackups) {
    try {
        $bObj = Get-Content -LiteralPath $bf.FullName -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        if ($null -eq $bObj) { continue }
        $null = $script:BackupFilesLoaded.Add($bf.FullName)

        if ($null -ne $bObj.registry) {
            foreach ($r in @($bObj.registry)) {
                if ($null -eq $r -or [string]::IsNullOrWhiteSpace([string]$r.path)) { continue }
                $rName = if ([string]$r.name -eq "(Default)") { "" } else { [string]$r.name }
                $rk = "$(([string]$r.path).ToLowerInvariant())|$($rName.ToLowerInvariant())"
                if (-not $script:BackupRegMap.ContainsKey($rk)) {
                    $script:BackupRegMap[$rk] = $r
                }
            }
        }
        if ($null -ne $bObj.createdKeys) {
            foreach ($ck in @($bObj.createdKeys)) {
                if (-not [string]::IsNullOrWhiteSpace([string]$ck) -and -not ($script:BackupCreatedKeys -contains [string]$ck)) {
                    $null = $script:BackupCreatedKeys.Add([string]$ck)
                }
            }
        }
        if ($null -ne $bObj.services) {
            foreach ($s in @($bObj.services)) {
                if ($null -eq $s -or [string]::IsNullOrWhiteSpace([string]$s.name)) { continue }
                $sk = ([string]$s.name).ToLowerInvariant()
                if (-not $script:BackupSvcMap.ContainsKey($sk)) {
                    $script:BackupSvcMap[$sk] = $s
                }
            }
        }
        if ($null -ne $bObj.powerPlan) {
            $script:BackupHadPowerPlan = $true
            if ([string]::IsNullOrWhiteSpace($script:BackupPrevPlanGuid) -and -not [string]::IsNullOrWhiteSpace([string]$bObj.powerPlan.previousActiveGuid)) {
                $script:BackupPrevPlanGuid = [string]$bObj.powerPlan.previousActiveGuid
            }
            if ($null -eq $script:BackupPrevPciAspm -and $null -ne $bObj.powerPlan.PSObject.Properties["prevBalancedPciAspm"] -and $null -ne $bObj.powerPlan.prevBalancedPciAspm) {
                $script:BackupPrevPciAspm = [int]$bObj.powerPlan.prevBalancedPciAspm
            }
            if ($null -eq $script:BackupPrevUsbSuspend -and $null -ne $bObj.powerPlan.PSObject.Properties["prevBalancedUsbSuspend"] -and $null -ne $bObj.powerPlan.prevBalancedUsbSuspend) {
                $script:BackupPrevUsbSuspend = [int]$bObj.powerPlan.prevBalancedUsbSuspend
            }
            if ($null -ne $bObj.powerPlan.createdSchemeGuids) {
                foreach ($cg in @($bObj.powerPlan.createdSchemeGuids)) {
                    if (-not [string]::IsNullOrWhiteSpace([string]$cg)) {
                        $null = $script:BackupCreatedSchemes.Add(([string]$cg).Trim())
                    }
                }
            }
        }
        if ($null -eq $script:BackupHibernation -and $null -ne $bObj.hibernation) {
            $script:BackupHibernation = $bObj.hibernation
        }
    } catch {
        Write-JobEvent -Type "warn" -Message "Skipped unreadable/corrupt backup file '$($bf.Name)': $($_.Exception.Message)" -Progress 3
    }
}

function Write-Op([bool]$Ok, [string]$OkMsg, [string]$FailMsg) {
    $p = Next-Pct
    if ($Ok) {
        Write-JobEvent -Type "success" -Message $OkMsg -Progress $p
    } elseif (-not $script:IsAdmin) {
        Write-JobEvent -Type "error" -Message "$FailMsg (Access Denied  -  run as Administrator)" -Progress $p
    } else {
        $detail = if (-not [string]::IsNullOrWhiteSpace($script:LastRegError)) { $script:LastRegError } else { "Protected by Windows or file in use" }
        Write-JobEvent -Type "error" -Message "$FailMsg ($detail)" -Progress $p
    }
    $script:LastRegError = ""
}

$isAdmin = $script:IsAdmin
$modeLabel = if ($DryRun) { "[DRY-RUN SIMULATION]" } else { "[LIVE REVERT]" }

if ($ShowTerminal) {
    try { $Host.UI.RawUI.WindowTitle = "WinPurge // Restore Windows Defaults" } catch {}
    Clear-Host
    Write-Host "================================================================================" -ForegroundColor Cyan
    Write-Host "  WINPURGE // RESTORE WINDOWS PERFORMANCE DEFAULTS" -ForegroundColor Cyan
    Write-Host "  Mode: $(if ($DryRun) { 'DRY-RUN SIMULATION' } else { 'LIVE REVERT' })  |  Admin Privileges: $isAdmin" -ForegroundColor White
    Write-Host "================================================================================" -ForegroundColor Cyan
}

Write-JobEvent -Type "step" -Message "$modeLabel Restoring Windows performance registry and service defaults..." -Progress 3
if ($script:BackupFilesLoaded.Count -gt 0) {
    Write-JobEvent -Type "info" -Message "$modeLabel Loaded $($script:BackupFilesLoaded.Count) backup snapshot(s) for exact state restoration." -Progress 4
}

# 1. Power plan -> Balanced (or backed-up non-Ultimate plan), restore Balanced PCIe ASPM & USB Suspend, and clean up created Ultimate Performance schemes
$script:LastRegError = ""
$okPlan = $true
$cleanedSchemes = 0
if (-not $DryRun) {
    $balancedGuid = "381b4222-f694-41f0-9685-ff5bb260df2e"
    $protectedGuids = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($pg in @(
        "381b4222-f694-41f0-9685-ff5bb260df2e", # Balanced
        "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c", # High performance
        "a1841308-3541-4fab-bc81-f71556f20b4a", # Power saver
        "e9a42b02-d5df-448d-aa00-03f14749eb61"  # Built-in Ultimate template
    )) { $null = $protectedGuids.Add($pg) }

    $targetPlanGuid = $balancedGuid
    if (-not [string]::IsNullOrWhiteSpace($script:BackupPrevPlanGuid) -and ($script:BackupPrevPlanGuid -match '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')) {
        $prevReg = "HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\$($script:BackupPrevPlanGuid)"
        $prevFn = (Get-ItemProperty -LiteralPath $prevReg -Name "FriendlyName" -ErrorAction SilentlyContinue).FriendlyName
        $prevIsUlt = ($prevFn -and ($prevFn -match 'powrprof\.dll,-19|Ultimate Performance')) -or ($script:BackupCreatedSchemes.Contains($script:BackupPrevPlanGuid))
        if (-not $prevIsUlt) {
            $targetPlanGuid = $script:BackupPrevPlanGuid
        }
    }

    $planOut = (& powercfg.exe /setactive $targetPlanGuid 2>&1) -join " "
    if ($LASTEXITCODE -ne 0) {
        if ($targetPlanGuid -ne $balancedGuid) {
            $planOut = (& powercfg.exe /setactive $balancedGuid 2>&1) -join " "
        }
        if ($LASTEXITCODE -ne 0) {
            $okPlan = $false
            $script:LastRegError = if (-not [string]::IsNullOrWhiteSpace($planOut)) { $planOut.Trim() } else { "powercfg exited with code $LASTEXITCODE" }
        }
    }

    # Restore Balanced AC PCIe ASPM & AC USB Selective Suspend (exact backed-up value, or defaults only when restoring Balanced)
    if ($targetPlanGuid -ieq $balancedGuid -or $script:BackupHadPowerPlan) {
        $pciTarget = if ($null -ne $script:BackupPrevPciAspm) { [int]$script:BackupPrevPciAspm } else { 1 }
        $usbTarget = if ($null -ne $script:BackupPrevUsbSuspend) { [int]$script:BackupPrevUsbSuspend } else { 1 }
        & powercfg.exe /setacvalueindex $balancedGuid SUB_PCIEXPRESS ee12f906-d277-404b-b6da-e5fa1a576df5 $pciTarget 2>&1 | Out-Null
        & powercfg.exe /setacvalueindex $balancedGuid 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 $usbTarget 2>&1 | Out-Null
        & powercfg.exe /setactive SCHEME_CURRENT 2>&1 | Out-Null
    }

    # Clean up duplicated Ultimate Performance schemes
    $schemesToDelete = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($cg in $script:BackupCreatedSchemes) {
        if (-not $protectedGuids.Contains($cg)) { $null = $schemesToDelete.Add($cg) }
    }
    $listLines = @(& powercfg.exe /list 2>&1)
    foreach ($line in $listLines) {
        if ($line -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
            $candGuid = $Matches[1]
            if ($protectedGuids.Contains($candGuid)) { continue }
            $isUlt = ($line -match 'Ultimate Performance')
            if (-not $isUlt) {
                $schemeReg = "HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\$candGuid"
                $fn = (Get-ItemProperty -LiteralPath $schemeReg -Name "FriendlyName" -ErrorAction SilentlyContinue).FriendlyName
                if ($fn -and ($fn -match 'powrprof\.dll,-19|Ultimate Performance')) {
                    $isUlt = $true
                }
            }
            if ($isUlt) {
                $null = $schemesToDelete.Add($candGuid)
            }
        }
    }
    foreach ($delGuid in $schemesToDelete) {
        & powercfg.exe /delete $delGuid 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) { $cleanedSchemes++ }
    }
}
$planOkMsg = if ($cleanedSchemes -gt 0) {
    "$modeLabel Restored Balanced power plan, PCIe ASPM / USB suspend defaults, and removed $cleanedSchemes duplicate Ultimate scheme(s)"
} else {
    "$modeLabel Restored Balanced power plan and PCIe ASPM / USB suspend defaults"
}
Write-Op $okPlan $planOkMsg "$modeLabel Failed to restore Balanced power plan"

# 2. Hardware-Accelerated GPU Scheduling (HwSchMode)
$okHags = Restore-RegWithFallback "HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" "HwSchMode" $null "DWord" $true
Write-Op $okHags "$modeLabel Restored Hardware-Accelerated GPU Scheduling (HwSchMode) default" "$modeLabel Failed to restore HwSchMode default"

# 3. DWM Multi-Plane Overlay (OverlayTestMode)
$okMpo = Restore-RegWithFallback "HKLM:\SOFTWARE\Microsoft\Windows\Dwm" "OverlayTestMode" $null "DWord" $true
Write-Op $okMpo "$modeLabel Restored DWM Multi-Plane Overlay (MPO) default" "$modeLabel Failed to restore DWM OverlayTestMode default"

# 4. Fullscreen Optimizations (FSO overrides)
$gKey = "HKCU:\System\GameConfigStore"
$okFso = (Restore-RegWithFallback $gKey "GameDVR_FSEBehaviorMode" $null "DWord" $true) -and
         (Restore-RegWithFallback $gKey "GameDVR_FSEBehavior" $null "DWord" $true) -and
         (Restore-RegWithFallback $gKey "GameDVR_DXGIHonorFSEWindowsCompatible" $null "DWord" $true) -and
         (Restore-RegWithFallback $gKey "GameDVR_HonorUserFSEBehaviorMode" $null "DWord" $true)
Write-Op $okFso "$modeLabel Restored Windows 11 Fullscreen Optimizations default" "$modeLabel Failed to restore Fullscreen Optimizations default"

# 5. SystemResponsiveness = 20, NetworkThrottlingIndex = 10
$mmKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile"
$okMm = (Restore-RegWithFallback $mmKey "SystemResponsiveness" 20 "DWord") -and (Restore-RegWithFallback $mmKey "NetworkThrottlingIndex" 10 "DWord")
Write-Op $okMm "$modeLabel Restored SystemResponsiveness and NetworkThrottlingIndex defaults" "$modeLabel Failed to restore Multimedia SystemProfile defaults"

# 6. MMCSS Games Task defaults (including GPU Priority)
$gamesKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games"
$okGames = (Restore-RegWithFallback $gamesKey "GPU Priority" 8 "DWord") -and
           (Restore-RegWithFallback $gamesKey "Priority" 2 "DWord") -and
           (Restore-RegWithFallback $gamesKey "Scheduling Category" "Medium" "String") -and
           (Restore-RegWithFallback $gamesKey "SFIO Priority" "Normal" "String")
Write-Op $okGames "$modeLabel Restored MMCSS Games scheduler defaults (GPU Priority, Priority=2, Medium)" "$modeLabel Failed to restore MMCSS Games defaults"

# 7. Win32PrioritySeparation = 2
$okW32 = Restore-RegWithFallback "HKLM:\SYSTEM\CurrentControlSet\Control\PriorityControl" "Win32PrioritySeparation" 2 "DWord"
Write-Op $okW32 "$modeLabel Restored Win32PrioritySeparation default" "$modeLabel Failed to restore Win32PrioritySeparation"

# 8. Remove GlobalTimerResolutionRequests
$okTimer = Restore-RegWithFallback "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\kernel" "GlobalTimerResolutionRequests" $null "DWord" $true
Write-Op $okTimer "$modeLabel Restored GlobalTimerResolutionRequests default" "$modeLabel Failed to restore GlobalTimerResolutionRequests"

# 9. Restore SvcHostSplitThresholdInKB = 3670016
$okSvc = Restore-RegWithFallback "HKLM:\SYSTEM\CurrentControlSet\Control" "SvcHostSplitThresholdInKB" 3670016 "DWord"
Write-Op $okSvc "$modeLabel Restored SvcHostSplitThresholdInKB default" "$modeLabel Failed to restore SvcHostSplitThresholdInKB"

# 10. Restore Ndu Start = 2
$okNdu = Restore-RegWithFallback "HKLM:\SYSTEM\CurrentControlSet\Services\Ndu" "Start" 2 "DWord"
Write-Op $okNdu "$modeLabel Restored Ndu service Start default" "$modeLabel Failed to restore Ndu driver start type"

# 11. Restore EnableTransparency = 1
$okTrans = Restore-RegWithFallback "HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" "EnableTransparency" 1 "DWord"
Write-Op $okTrans "$modeLabel Restored desktop transparency default" "$modeLabel Failed to restore desktop transparency"

# 12. Restore Mouse defaults
$okMouse = (Restore-RegWithFallback "HKCU:\Control Panel\Mouse" "MouseSpeed" "1" "String") -and
           (Restore-RegWithFallback "HKCU:\Control Panel\Mouse" "MouseThreshold1" "6" "String") -and
           (Restore-RegWithFallback "HKCU:\Control Panel\Mouse" "MouseThreshold2" "10" "String")
if ($okMouse -and -not $DryRun) {
    try {
        $mProps = Get-ItemProperty -LiteralPath "HKCU:\Control Panel\Mouse" -ErrorAction SilentlyContinue
        $mSpd = if ($mProps -and $null -ne $mProps.MouseSpeed) { [int]$mProps.MouseSpeed } else { 1 }
        $mT1  = if ($mProps -and $null -ne $mProps.MouseThreshold1) { [int]$mProps.MouseThreshold1 } else { 6 }
        $mT2  = if ($mProps -and $null -ne $mProps.MouseThreshold2) { [int]$mProps.MouseThreshold2 } else { 10 }
        if (-not ("WinPurgeMouseRevert" -as [type])) {
            Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinPurgeMouseRevert {
    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, int[] pvParam, uint fWinIni);
}
"@ -ErrorAction SilentlyContinue
        }
        [void][WinPurgeMouseRevert]::SystemParametersInfo(0x0004, 0, [int[]]@($mT1, $mT2, $mSpd), 3)
    } catch {}
}
Write-Op $okMouse "$modeLabel Restored Windows mouse acceleration settings" "$modeLabel Failed to restore mouse settings"

# 13. Re-enable SysMain (Automatic) & WSearch (Automatic Delayed Start)
$okSysMain = Restore-ServiceState "SysMain" 2 0 $true
$okWSearch = Restore-ServiceState "WSearch" 2 1 $true
Write-Op ($okSysMain -and $okWSearch) "$modeLabel Restored SysMain (Automatic) & WSearch (Automatic Delayed Start) services" "$modeLabel Failed to restore SysMain / WSearch services"

# 14. Restore NTFS (NtfsDisableLastAccessUpdate & NtfsDisable8dot3NameCreation)
$fsReg = "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem"
$laKey = "$($fsReg.ToLowerInvariant())|ntfsdisablelastaccessupdate"
$d83Key = "$($fsReg.ToLowerInvariant())|ntfsdisable8dot3namecreation"
$okNtfs = $true
if ($script:BackupRegMap.ContainsKey($laKey)) {
    $okNtfs = (Restore-RegWithFallback $fsReg "NtfsDisableLastAccessUpdate" $null "DWord" $false) -and $okNtfs
} elseif (-not $DryRun) {
    & fsutil.exe behavior set disablelastaccess 2 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        $okNtfs = (Set-RegSafe $fsReg "NtfsDisableLastAccessUpdate" 0 "DWord") -and $okNtfs
    }
}
if ($script:BackupRegMap.ContainsKey($d83Key)) {
    $okNtfs = (Restore-RegWithFallback $fsReg "NtfsDisable8dot3NameCreation" $null "DWord" $false) -and $okNtfs
} elseif (-not $DryRun) {
    & fsutil.exe behavior set disable8dot3 2 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        $okNtfs = (Set-RegSafe $fsReg "NtfsDisable8dot3NameCreation" 2 "DWord") -and $okNtfs
    }
}
Write-Op $okNtfs "$modeLabel Restored NTFS defaults (NtfsDisableLastAccessUpdate & NtfsDisable8dot3NameCreation)" "$modeLabel Failed to restore NTFS FileSystem defaults"

# 15. Restore / Remove TcpAckFrequency & TCPNoDelay on TCP/IP interfaces
$okNagle = $true
$ifaces = @(Get-ChildItem "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces" -ErrorAction SilentlyContinue)
foreach ($ifc in $ifaces) {
    if (-not (Restore-RegWithFallback $ifc.PSPath "TcpAckFrequency" $null "DWord" $true)) { $okNagle = $false }
    if (-not (Restore-RegWithFallback $ifc.PSPath "TCPNoDelay" $null "DWord" $true)) { $okNagle = $false }
}
Write-Op $okNagle "$modeLabel Restored/removed TcpAckFrequency & TCPNoDelay overrides on TCP/IP interfaces" "$modeLabel Failed to restore TCP/IP Nagle defaults"

# 16. Restore remaining backed-up registry entries, keys, services & hibernation from .jobs/backup_*.json
$okExtra = $true
$extraCount = 0
foreach ($rk in @($script:BackupRegMap.Keys)) {
    if ($script:ConsumedBackupReg.ContainsKey($rk)) { continue }
    $entry = $script:BackupRegMap[$rk]
    if (-not (Restore-RegFromBackupEntry $entry)) { $okExtra = $false }
    else { $extraCount++ }
}
if (-not $DryRun -and $script:BackupCreatedKeys.Count -gt 0) {
    foreach ($ck in ($script:BackupCreatedKeys | Sort-Object { $_.Length } -Descending)) {
        try {
            Ensure-HkcrDrive $ck
            if (Test-Path -LiteralPath $ck -ErrorAction SilentlyContinue) {
                $kItem = Get-Item -LiteralPath $ck -ErrorAction SilentlyContinue
                if ($null -ne $kItem -and $kItem.SubKeyCount -eq 0 -and $kItem.ValueCount -eq 0) {
                    Remove-Item -LiteralPath $ck -Force -ErrorAction SilentlyContinue
                }
            }
        } catch {}
    }
}
foreach ($sk in @($script:BackupSvcMap.Keys)) {
    if ($script:ConsumedBackupSvc.ContainsKey($sk)) { continue }
    $svcName = [string]$script:BackupSvcMap[$sk].name
    if (-not (Restore-ServiceState $svcName 3 0 $false)) { $okExtra = $false }
    else { $extraCount++ }
}
if ($null -ne $script:BackupHibernation -and [bool]$script:BackupHibernation.modified -and [bool]$script:BackupHibernation.wasEnabled -and -not $DryRun) {
    & powercfg.exe /h on 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { $okExtra = $false }
    else { $extraCount++ }
}
if ($script:BackupFilesLoaded.Count -gt 0) {
    Write-Op $okExtra "$modeLabel Restored $extraCount additional backed-up tweak/service/hibernation setting(s)" "$modeLabel Failed to restore some backed-up settings"
    if ($okExtra -and $script:FailedCount -eq 0 -and -not $DryRun) {
        foreach ($bfPath in $script:BackupFilesLoaded) {
            try {
                $revertedPath = [System.IO.Path]::ChangeExtension($bfPath, ".reverted.json")
                if (Test-Path -LiteralPath $revertedPath) { Remove-Item -LiteralPath $revertedPath -Force -ErrorAction SilentlyContinue }
                Move-Item -LiteralPath $bfPath -Destination $revertedPath -Force -ErrorAction SilentlyContinue
            } catch {}
        }
    } elseif ($script:FailedCount -gt 0 -and -not $DryRun) {
        $warnPct = [Math]::Min(99, [int](($script:StepIndex / $script:TotalSteps) * 92) + 4)
        $emDash = [char]0x2014
        Write-JobEvent -Type "warn" -Message "Retained backup snapshot(s) in .jobs/ because $($script:FailedCount) step(s) failed $emDash re-run Restore Defaults as Administrator to complete full restoration." -Progress $warnPct
    }
} else {
    $p = Next-Pct
    Write-JobEvent -Type "info" -Message "$modeLabel No .jobs/backup_*.json snapshot found; applied standard Windows defaults." -Progress $p
}

Write-JobEvent -Type "done" -Message "$modeLabel Restored Windows performance defaults ($($script:SuccessCount) succeeded, $($script:FailedCount) failed). Restart PC to apply kernel changes." -Progress 100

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
