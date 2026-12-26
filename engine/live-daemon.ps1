# WinPurge - Warm 1Hz .NET Telemetry Streamer (engine/live-daemon.ps1)
param(
    [int]$IntervalMs = 1000,
    [switch]$IncludePdhGpu
)

$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"

try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}

Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction SilentlyContinue
Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue

if (-not ("WinPurgePdhLookup" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class WinPurgePdhLookup {
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    public static extern int PdhLookupPerfNameByIndex(
        string szMachineName,
        uint dwNameIndex,
        StringBuilder szNameBuffer,
        ref uint pcchNameBufferSize
    );

    public static string LookupLocalName(uint index) {
        uint size = 256;
        StringBuilder sb = new StringBuilder((int)size);
        int status = PdhLookupPerfNameByIndex(null, index, sb, ref size);
        if (status == unchecked((int)0x800007D2) && size > 0) {
            sb = new StringBuilder((int)size);
            status = PdhLookupPerfNameByIndex(null, index, sb, ref size);
        }
        if (status == 0 && sb.Length > 0) {
            return sb.ToString();
        }
        return null;
    }
}
"@ -ErrorAction SilentlyContinue
}

# Build English -> Index map from Perflib\009 for locale-independent PerformanceCounter resolution
$script:EnPerfIndexMap = New-Object 'System.Collections.Generic.Dictionary[string, System.Collections.Generic.List[uint32]]' ([System.StringComparer]::OrdinalIgnoreCase)
$script:LocalPerfFallbackMap = $null
$script:ResolvedCatCache = @{}
$script:ResolvedCounterCache = @{}
$script:CatObjCache = @{}

try {
    $enCounters = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Perflib\009" -Name "Counter" -ErrorAction SilentlyContinue).Counter
    if ($null -ne $enCounters -and $enCounters.Length -ge 2) {
        for ($i = 0; $i -lt ($enCounters.Length - 1); $i += 2) {
            [uint32]$idxVal = 0
            if ([uint32]::TryParse([string]$enCounters[$i], [ref]$idxVal)) {
                $enName = [string]$enCounters[$i + 1]
                if (-not [string]::IsNullOrWhiteSpace($enName)) {
                    $list = $null
                    if (-not $script:EnPerfIndexMap.TryGetValue($enName, [ref]$list)) {
                        $list = New-Object 'System.Collections.Generic.List[uint32]'
                        $script:EnPerfIndexMap[$enName] = $list
                    }
                    $list.Add($idxVal)
                }
            }
        }
    }
} catch {}

function Get-LocalPerfNameByIndex([uint32]$Index) {
    try {
        if ("WinPurgePdhLookup" -as [type]) {
            $name = [WinPurgePdhLookup]::LookupLocalName($Index)
            if (-not [string]::IsNullOrWhiteSpace($name)) { return $name }
        }
    } catch {}
    if ($null -eq $script:LocalPerfFallbackMap) {
        $script:LocalPerfFallbackMap = @{}
        try {
            $locCounters = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Perflib\CurrentLanguage" -Name "Counter" -ErrorAction SilentlyContinue).Counter
            if ($null -ne $locCounters -and $locCounters.Length -ge 2) {
                for ($i = 0; $i -lt ($locCounters.Length - 1); $i += 2) {
                    [uint32]$idxVal = 0
                    if ([uint32]::TryParse([string]$locCounters[$i], [ref]$idxVal)) {
                        $script:LocalPerfFallbackMap[$idxVal] = [string]$locCounters[$i + 1]
                    }
                }
            }
        } catch {}
    }
    if ($script:LocalPerfFallbackMap.ContainsKey($Index)) {
        return [string]$script:LocalPerfFallbackMap[$Index]
    }
    return $null
}

function Resolve-PerfCategory([string]$EnglishCategory) {
    if ([string]::IsNullOrWhiteSpace($EnglishCategory)) { return $EnglishCategory }
    if ($script:ResolvedCatCache.ContainsKey($EnglishCategory)) {
        return $script:ResolvedCatCache[$EnglishCategory]
    }
    try {
        if ([System.Diagnostics.PerformanceCounterCategory]::Exists($EnglishCategory)) {
            $script:ResolvedCatCache[$EnglishCategory] = $EnglishCategory
            return $EnglishCategory
        }
    } catch {}

    $indices = $null
    if ($script:EnPerfIndexMap.TryGetValue($EnglishCategory, [ref]$indices)) {
        foreach ($idx in $indices) {
            $locName = Get-LocalPerfNameByIndex $idx
            if (-not [string]::IsNullOrWhiteSpace($locName)) {
                try {
                    if ([System.Diagnostics.PerformanceCounterCategory]::Exists($locName)) {
                        $script:ResolvedCatCache[$EnglishCategory] = $locName
                        return $locName
                    }
                } catch {}
            }
        }
    }
    $script:ResolvedCatCache[$EnglishCategory] = $EnglishCategory
    return $EnglishCategory
}

function Get-PerfCategoryObject([string]$LocalizedCategory) {
    if ($script:CatObjCache.ContainsKey($LocalizedCategory)) {
        return $script:CatObjCache[$LocalizedCategory]
    }
    try {
        $cat = New-Object System.Diagnostics.PerformanceCounterCategory($LocalizedCategory)
        $script:CatObjCache[$LocalizedCategory] = $cat
        return $cat
    } catch {
        return $null
    }
}

function Resolve-PerfCounter([string]$LocalizedCategory, [string]$EnglishCounter, $CategoryObj = $null) {
    if ([string]::IsNullOrWhiteSpace($LocalizedCategory) -or [string]::IsNullOrWhiteSpace($EnglishCounter)) { return $EnglishCounter }
    $cacheKey = "$LocalizedCategory|$EnglishCounter"
    if ($script:ResolvedCounterCache.ContainsKey($cacheKey)) {
        return $script:ResolvedCounterCache[$cacheKey]
    }
    $cat = if ($null -ne $CategoryObj) { $CategoryObj } else { Get-PerfCategoryObject $LocalizedCategory }
    if ($null -ne $cat) {
        try {
            if ($cat.CounterExists($EnglishCounter)) {
                $script:ResolvedCounterCache[$cacheKey] = $EnglishCounter
                return $EnglishCounter
            }
        } catch {}
        $indices = $null
        if ($script:EnPerfIndexMap.TryGetValue($EnglishCounter, [ref]$indices)) {
            foreach ($idx in $indices) {
                $locCounter = Get-LocalPerfNameByIndex $idx
                if (-not [string]::IsNullOrWhiteSpace($locCounter)) {
                    try {
                        if ($cat.CounterExists($locCounter)) {
                            $script:ResolvedCounterCache[$cacheKey] = $locCounter
                            return $locCounter
                        }
                    } catch {}
                }
            }
        }
    }
    $script:ResolvedCounterCache[$cacheKey] = $EnglishCounter
    return $EnglishCounter
}

function New-SafeCounter {
    param(
        [string]$CategoryName,
        [string]$CounterName,
        [string]$InstanceName
    )
    try {
        $locCat = Resolve-PerfCategory $CategoryName
        $locCounter = Resolve-PerfCounter $locCat $CounterName
        if ([string]::IsNullOrEmpty($InstanceName)) {
            return New-Object System.Diagnostics.PerformanceCounter($locCat, $locCounter)
        }
        $instToUse = $InstanceName
        if ($InstanceName -eq "_Total") {
            $cat = Get-PerfCategoryObject $locCat
            if ($null -ne $cat) {
                try {
                    $insts = @($cat.GetInstanceNames())
                    if ($insts.Count -gt 0 -and ($insts -notcontains "_Total")) {
                        $fallbackInst = $insts | Where-Object { $_ -like "*Total*" } | Select-Object -First 1
                        if ($fallbackInst) { $instToUse = $fallbackInst }
                    }
                } catch {}
            }
        }
        return New-Object System.Diagnostics.PerformanceCounter($locCat, $locCounter, $instToUse)
    } catch {
        return $null
    }
}

function Read-SafeCounter {
    param(
        $Counter,
        [double]$Fallback = 0.0
    )
    if ($null -eq $Counter) { return $Fallback }
    try {
        $val = [double]$Counter.NextValue()
        if ([double]::IsNaN($val) -or [double]::IsInfinity($val)) { return $Fallback }
        return $val
    } catch {
        return $Fallback
    }
}

function Get-ActiveNics {
    try {
        return @(
            [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
                Where-Object {
                    $_.OperationalStatus -eq [System.Net.NetworkInformation.OperationalStatus]::Up -and
                    $_.NetworkInterfaceType -ne [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback -and
                    $_.NetworkInterfaceType -ne [System.Net.NetworkInformation.NetworkInterfaceType]::Tunnel
                }
        )
    } catch {
        return @()
    }
}

# One-time hardware & PerformanceCounter initialization
$compInfo = $null
try { $compInfo = New-Object Microsoft.VisualBasic.Devices.ComputerInfo } catch {}
$ramTotalMB = if ($compInfo -and $compInfo.TotalPhysicalMemory -gt 0) {
    [int][Math]::Round($compInfo.TotalPhysicalMemory / 1MB, 0)
} else {
    16384
}

$cpuTotalCounter = New-SafeCounter "Processor" "% Processor Time" "_Total"
$coreCounters = New-Object System.Collections.Generic.List[object]
try {
    $procCatName = Resolve-PerfCategory "Processor"
    $procCat = Get-PerfCategoryObject $procCatName
    if ($null -ne $procCat) {
        $coreNames = @(
            $procCat.GetInstanceNames() |
                Where-Object { $_ -ne "_Total" -and $_ -notlike "*Total*" } |
                Sort-Object {
                    $parsed = 0
                    if ([int]::TryParse($_, [ref]$parsed)) { $parsed } else { [int]::MaxValue }
                }, { $_ }
        )
        foreach ($inst in $coreNames) {
            $cc = New-SafeCounter "Processor" "% Processor Time" $inst
            if ($null -ne $cc) {
                $null = $coreCounters.Add($cc)
            }
        }
    }
} catch {}

$memAvailCounter    = New-SafeCounter "Memory" "Available MBytes" $null
$memCacheCounter    = New-SafeCounter "Memory" "Cache Bytes" $null
$memCommitCounter   = New-SafeCounter "Memory" "Committed Bytes" $null
$memLimitCounter    = New-SafeCounter "Memory" "Commit Limit" $null
$memNonPagedCounter = New-SafeCounter "Memory" "Pool Nonpaged Bytes" $null

$diskActiveCounter  = New-SafeCounter "PhysicalDisk" "% Disk Time" "_Total"
$diskReadCounter    = New-SafeCounter "PhysicalDisk" "Disk Read Bytes/sec" "_Total"
$diskWriteCounter   = New-SafeCounter "PhysicalDisk" "Disk Write Bytes/sec" "_Total"

$sysThreadsCounter  = New-SafeCounter "System" "Threads" $null

# Prime rate-based PerformanceCounters once
$null = Read-SafeCounter $cpuTotalCounter 0.0
foreach ($cc in $coreCounters) { $null = Read-SafeCounter $cc 0.0 }
$null = Read-SafeCounter $memAvailCounter 0.0
$null = Read-SafeCounter $memCacheCounter 0.0
$null = Read-SafeCounter $memCommitCounter 0.0
$null = Read-SafeCounter $memLimitCounter 0.0
$null = Read-SafeCounter $memNonPagedCounter 0.0
$null = Read-SafeCounter $diskActiveCounter 0.0
$null = Read-SafeCounter $diskReadCounter 0.0
$null = Read-SafeCounter $diskWriteCounter 0.0
$null = Read-SafeCounter $sysThreadsCounter 0.0

# Prime NIC byte counters & stopwatch
$prevNicStats = @{}
foreach ($nic in (Get-ActiveNics)) {
    try {
        $ipStats = $nic.GetIPStatistics()
        $prevNicStats[$nic.Id] = @{
            rx = [int64]$ipStats.BytesReceived
            tx = [int64]$ipStats.BytesSent
        }
    } catch {}
}
$netStopwatch = [System.Diagnostics.Stopwatch]::StartNew()

# Optional PDH GPU initialization (for AMD/Intel GPUs without nvidia-smi)
$gpuEngCat = $null
$gpuMemCat = $null
$prevGpuEngData = $null
$gpuUtilCounterName = "Utilization Percentage"
$gpuDedCounterName = "Dedicated Usage"
if ($IncludePdhGpu) {
    try {
        $gpuEngCatName = Resolve-PerfCategory "GPU Engine"
        if ([System.Diagnostics.PerformanceCounterCategory]::Exists($gpuEngCatName)) {
            $gpuEngCat = New-Object System.Diagnostics.PerformanceCounterCategory($gpuEngCatName)
            $gpuUtilCounterName = Resolve-PerfCounter $gpuEngCatName "Utilization Percentage" $gpuEngCat
            $prevGpuEngData = $gpuEngCat.ReadCategory()
        }
    } catch {
        $gpuEngCat = $null
        $prevGpuEngData = $null
    }
    try {
        $gpuMemCatName = Resolve-PerfCategory "GPU Adapter Memory"
        if ([System.Diagnostics.PerformanceCounterCategory]::Exists($gpuMemCatName)) {
            $gpuMemCat = New-Object System.Diagnostics.PerformanceCounterCategory($gpuMemCatName)
            $gpuDedCounterName = Resolve-PerfCounter $gpuMemCatName "Dedicated Usage" $gpuMemCat
        }
    } catch {
        $gpuMemCat = $null
    }
}

$sysDriveLetter = if ($env:SystemDrive) { $env:SystemDrive.TrimEnd('\').ToUpperInvariant() } else { "C:" }
if ($IntervalMs -lt 250) { $IntervalMs = 250 }

# Brief prime interval so first emitted frame reports real CPU/Disk/Network/GPU rates
[System.Threading.Thread]::Sleep(250)

try {
    while ($true) {
        $tSample = [System.Diagnostics.Stopwatch]::StartNew()

        # 1. CPU & Per-Core Utilization
        $cpuLoadPct = [Math]::Round([Math]::Min(100.0, [Math]::Max(0.0, (Read-SafeCounter $cpuTotalCounter 0.0))), 1)
        $corePctList = New-Object 'System.Collections.Generic.List[int]'
        foreach ($cc in $coreCounters) {
            $coreVal = [int][Math]::Min(100, [Math]::Max(0, [Math]::Round((Read-SafeCounter $cc 0.0), 0)))
            $null = $corePctList.Add($coreVal)
        }

        # 2. Memory
        $availFallbackMB = if ($compInfo) { [double]($compInfo.AvailablePhysicalMemory / 1MB) } else { 6000.0 }
        $ramFreeMB       = [int][Math]::Max(0, [Math]::Round((Read-SafeCounter $memAvailCounter $availFallbackMB), 0))
        $ramUsedMB       = [Math]::Max(0, $ramTotalMB - $ramFreeMB)
        $ramUsedPct      = if ($ramTotalMB -gt 0) {
            [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(($ramUsedMB / $ramTotalMB) * 100.0, 0)))
        } else {
            0
        }
        $cacheMB        = [int][Math]::Max(0, [Math]::Round((Read-SafeCounter $memCacheCounter 0.0) / 1MB, 0))
        $committedMB    = [int][Math]::Max(0, [Math]::Round((Read-SafeCounter $memCommitCounter 0.0) / 1MB, 0))
        $commitLimitMB  = [int][Math]::Max(0, [Math]::Round((Read-SafeCounter $memLimitCounter 0.0) / 1MB, 0))
        $nonPagedPoolMB = [int][Math]::Max(0, [Math]::Round((Read-SafeCounter $memNonPagedCounter 0.0) / 1MB, 0))

        # 3. Storage & Fixed Drives
        $diskActivePct = [int][Math]::Min(100, [Math]::Max(0, [Math]::Round((Read-SafeCounter $diskActiveCounter 0.0), 0)))
        $diskReadMBps  = [Math]::Round([Math]::Max(0.0, (Read-SafeCounter $diskReadCounter 0.0) / 1MB), 2)
        $diskWriteMBps = [Math]::Round([Math]::Max(0.0, (Read-SafeCounter $diskWriteCounter 0.0) / 1MB), 2)

        $drivesList = New-Object System.Collections.Generic.List[object]
        $sysDiskTotal = [int64]0
        $sysDiskFree  = [int64]0
        $sysDiskUsed  = [int64]0
        $sysDiskPct   = 0
        $foundSysDrive = $false

        try {
            $fixedDrives = @([System.IO.DriveInfo]::GetDrives() | Where-Object {
                $_.DriveType -eq [System.IO.DriveType]::Fixed -and $_.IsReady
            })
            foreach ($d in $fixedDrives) {
                try {
                    $dLetter = $d.Name.TrimEnd('\')
                    $dTotal  = [int64]$d.TotalSize
                    $dFree   = [int64]$d.AvailableFreeSpace
                    $dUsed   = [Math]::Max([int64]0, $dTotal - $dFree)
                    $dPct    = if ($dTotal -gt 0) {
                        [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(($dUsed / [double]$dTotal) * 100.0, 0)))
                    } else {
                        0
                    }
                    $dLabel = if ([string]::IsNullOrWhiteSpace($d.VolumeLabel)) { "Local Disk" } else { [string]$d.VolumeLabel }

                    $null = $drivesList.Add(@{
                        letter     = $dLetter
                        label      = $dLabel
                        totalBytes = $dTotal
                        freeBytes  = $dFree
                        usedBytes  = $dUsed
                        usedPct    = $dPct
                    })

                    if ($dLetter.ToUpperInvariant() -eq $sysDriveLetter -or -not $foundSysDrive) {
                        $sysDiskTotal = $dTotal
                        $sysDiskFree  = $dFree
                        $sysDiskUsed  = $dUsed
                        $sysDiskPct   = $dPct
                        if ($dLetter.ToUpperInvariant() -eq $sysDriveLetter) {
                            $foundSysDrive = $true
                        }
                    }
                } catch {}
            }
        } catch {}

        # 4. Network Throughput (delta over active UP non-loopback/non-tunnel NICs)
        $elapsedSec = $netStopwatch.Elapsed.TotalSeconds
        $netStopwatch.Restart()
        $deltaRxBytes = [int64]0
        $deltaTxBytes = [int64]0
        $nextNicStats = @{}

        foreach ($nic in (Get-ActiveNics)) {
            try {
                $ipStats = $nic.GetIPStatistics()
                $curRx = [int64]$ipStats.BytesReceived
                $curTx = [int64]$ipStats.BytesSent
                if ($prevNicStats.ContainsKey($nic.Id)) {
                    $prev = $prevNicStats[$nic.Id]
                    $drx = $curRx - [int64]$prev.rx
                    $dtx = $curTx - [int64]$prev.tx
                    if ($drx -gt 0) { $deltaRxBytes += $drx }
                    if ($dtx -gt 0) { $deltaTxBytes += $dtx }
                }
                $nextNicStats[$nic.Id] = @{ rx = $curRx; tx = $curTx }
            } catch {}
        }
        $prevNicStats = $nextNicStats

        $rxKBps = if ($elapsedSec -gt 0.05) { [Math]::Round(($deltaRxBytes / 1024.0) / $elapsedSec, 1) } else { 0.0 }
        $txKBps = if ($elapsedSec -gt 0.05) { [Math]::Round(($deltaTxBytes / 1024.0) / $elapsedSec, 1) } else { 0.0 }

        # 5. Processes (top 5 RAM) & Thread count
        $procCount = 0
        $fallbackThreads = 0
        $needFallbackThreads = ($null -eq $sysThreadsCounter)
        $topProcsList = New-Object System.Collections.Generic.List[object]

        try {
            $procs = [System.Diagnostics.Process]::GetProcesses()
            $procCount = $procs.Count
            $procSnap = New-Object System.Collections.Generic.List[object] ($procCount)
            foreach ($p in $procs) {
                try {
                    $null = $procSnap.Add([PSCustomObject]@{
                        name = $p.ProcessName
                        ws   = $p.WorkingSet64
                    })
                    if ($needFallbackThreads) {
                        try { $fallbackThreads += $p.Threads.Count } catch {}
                    }
                } catch {}
                try { $p.Dispose() } catch {}
            }
            foreach ($tp in ($procSnap | Sort-Object ws -Descending | Select-Object -First 5)) {
                $null = $topProcsList.Add(@{
                    name = $tp.name
                    mb   = [Math]::Round($tp.ws / 1MB, 1)
                })
            }
        } catch {}

        $threadCount = if ($null -ne $sysThreadsCounter) {
            [int][Math]::Max(0, [Math]::Round((Read-SafeCounter $sysThreadsCounter 0.0), 0))
        } else {
            $fallbackThreads
        }

        # 6. Battery Status (~0ms)
        $batteryObj = $null
        try {
            $pwr = [System.Windows.Forms.SystemInformation]::PowerStatus
            $noBatteryFlag = [System.Windows.Forms.BatteryChargeStatus]::NoSystemBattery
            $hasBattery = ($pwr.BatteryChargeStatus -ne $noBatteryFlag) -and (($pwr.BatteryChargeStatus -band $noBatteryFlag) -eq 0)
            if ($hasBattery) {
                $pct = [int][Math]::Min(100, [Math]::Max(0, [Math]::Round([double]$pwr.BatteryLifePercent * 100.0, 0)))
                $isChargingFlag = (($pwr.BatteryChargeStatus -band [System.Windows.Forms.BatteryChargeStatus]::Charging) -ne 0)
                $isOnline = ($pwr.PowerLineStatus -eq [System.Windows.Forms.PowerLineStatus]::Online)
                $batStatus = if ($isChargingFlag) {
                    "Charging"
                } elseif ($isOnline) {
                    "Plugged In"
                } else {
                    "Discharging"
                }
                $batteryObj = @{
                    pct      = $pct
                    charging = [bool]($isChargingFlag -or $isOnline)
                    status   = $batStatus
                }
            }
        } catch {
            $batteryObj = $null
        }

        # 7. Optional PDH GPU fallback (for AMD/Intel GPUs without nvidia-smi)
        $pdhLoadPct = $null
        $pdhVramUsedMB = $null
        if ($IncludePdhGpu) {
            if ($null -ne $gpuEngCat) {
                try {
                    $currGpuEngData = $gpuEngCat.ReadCategory()
                    if ($null -ne $prevGpuEngData -and $prevGpuEngData.Contains($gpuUtilCounterName) -and $currGpuEngData.Contains($gpuUtilCounterName)) {
                        $u1 = $prevGpuEngData[$gpuUtilCounterName]
                        $u2 = $currGpuEngData[$gpuUtilCounterName]
                        $byEngine = @{}
                        foreach ($k in $u2.Keys) {
                            if ($u1.Contains($k)) {
                                try {
                                    $v = [System.Diagnostics.CounterSample]::Calculate($u1[$k].Sample, $u2[$k].Sample)
                                    if ($v -gt 0) {
                                        $bucket = if ($k -match '(luid_0x[0-9a-fA-F]+_0x[0-9a-fA-F]+).*_engtype_([A-Za-z0-9_]+)') {
                                            "$($Matches[1])|$($Matches[2])"
                                        } else {
                                            "default"
                                        }
                                        if (-not $byEngine.ContainsKey($bucket)) { $byEngine[$bucket] = 0.0 }
                                        $byEngine[$bucket] += $v
                                    }
                                } catch {}
                            }
                        }
                        $maxEngPct = 0.0
                        foreach ($val in $byEngine.Values) {
                            if ($val -gt $maxEngPct) { $maxEngPct = $val }
                        }
                        $pdhLoadPct = [Math]::Round([Math]::Min(100.0, [Math]::Max(0.0, $maxEngPct)), 1)
                    }
                    $prevGpuEngData = $currGpuEngData
                } catch {
                    $prevGpuEngData = $null
                }
            }
            if ($null -ne $gpuMemCat) {
                try {
                    $currGpuMemData = $gpuMemCat.ReadCategory()
                    if ($currGpuMemData.Contains($gpuDedCounterName)) {
                        $dedBytes = [int64]0
                        foreach ($entry in $currGpuMemData[$gpuDedCounterName].Values) {
                            $dedBytes += [int64]$entry.Sample.RawValue
                        }
                        $pdhVramUsedMB = [int][Math]::Max(0, [Math]::Round($dedBytes / 1MB, 0))
                    }
                } catch {}
            }
        }

        $tSample.Stop()

        $frame = @{
            timestamp = (Get-Date).ToString("o")
            sampleMs  = [int]$tSample.ElapsedMilliseconds
            cpu       = @{
                loadPct      = $cpuLoadPct
                perCorePct   = [int[]]$corePctList.ToArray()
                processCount = [int]$procCount
                threadCount  = [int]$threadCount
            }
            gpu       = @{
                hasLiveSmi    = $false
                pdhLoadPct    = $pdhLoadPct
                pdhVramUsedMB = $pdhVramUsedMB
            }
            memory    = @{
                totalMB        = $ramTotalMB
                usedMB         = $ramUsedMB
                freeMB         = $ramFreeMB
                usedPct        = $ramUsedPct
                availableMB    = $ramFreeMB
                cacheMB        = $cacheMB
                committedMB    = $committedMB
                commitLimitMB  = $commitLimitMB
                nonPagedPoolMB = $nonPagedPoolMB
            }
            storage   = @{
                osDriveLetter = $sysDriveLetter
                totalBytes    = $sysDiskTotal
                usedBytes     = $sysDiskUsed
                freeBytes     = $sysDiskFree
                usedPct       = $sysDiskPct
                activePct     = $diskActivePct
                readMBps      = $diskReadMBps
                writeMBps     = $diskWriteMBps
                drives        = [object[]]$drivesList.ToArray()
            }
            network   = @{
                rxKBps = $rxKBps
                txKBps = $txKBps
            }
            topProcesses = [object[]]$topProcsList.ToArray()
            battery      = $batteryObj
        }

        $json = $frame | ConvertTo-Json -Compress -Depth 5
        try {
            [Console]::Out.WriteLine($json)
            [Console]::Out.Flush()
        } catch [System.IO.IOException] {
            break
        } catch [System.ObjectDisposedException] {
            break
        }

        $sleepMs = [Math]::Max(150, $IntervalMs - [int]$tSample.ElapsedMilliseconds)
        [System.Threading.Thread]::Sleep($sleepMs)
    }
} finally {
    foreach ($c in @($cpuTotalCounter, $memAvailCounter, $memCacheCounter, $memCommitCounter, $memLimitCounter, $memNonPagedCounter, $diskActiveCounter, $diskReadCounter, $diskWriteCounter, $sysThreadsCounter)) {
        if ($null -ne $c) { try { $c.Dispose() } catch {} }
    }
    foreach ($cc in $coreCounters) {
        if ($null -ne $cc) { try { $cc.Dispose() } catch {} }
    }
}
