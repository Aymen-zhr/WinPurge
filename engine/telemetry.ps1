# WinPurge - Fast Live Hardware Telemetry Snapshot (engine/telemetry.ps1)
$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"

function Parse-SmiNumber {
    param([string]$Raw)
    if ([string]::IsNullOrWhiteSpace($Raw)) { return $null }
    $clean = $Raw.Trim()
    if ($clean -match 'N/A|not\s+supported|err') { return $null }
    $val = 0.0
    if ([double]::TryParse($clean, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$val)) {
        return $val
    }
    return $null
}

function Get-NvidiaTelemetry {
    $smiPath = $null
    $cmd = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) {
        $smiPath = $cmd.Source
    } elseif (Test-Path "C:\Windows\System32\nvidia-smi.exe") {
        $smiPath = "C:\Windows\System32\nvidia-smi.exe"
    }

    if ($smiPath) {
        try {
            $rawLines = @(& $smiPath --query-gpu=name,temperature.gpu,utilization.gpu,utilization.memory,memory.used,memory.total,power.draw,power.limit,clocks.gr,clocks.mem,fan.speed,driver_version --format=csv,noheader,nounits 2>$null)
            $line = ($rawLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1)
            if ($line) {
                $parts = $line -split ',\s*'
                if ($parts.Count -ge 12) {
                    $tempVal    = Parse-SmiNumber $parts[1]
                    $gpuLoadVal = Parse-SmiNumber $parts[2]
                    $memCtrlVal = Parse-SmiNumber $parts[3]
                    $vramUsed   = Parse-SmiNumber $parts[4]
                    $vramTotal  = Parse-SmiNumber $parts[5]
                    $powerDraw  = Parse-SmiNumber $parts[6]
                    $powerLimit = Parse-SmiNumber $parts[7]
                    $clockGr    = Parse-SmiNumber $parts[8]
                    $clockMem   = Parse-SmiNumber $parts[9]
                    $fanPct     = Parse-SmiNumber $parts[10]

                    return @{
                        hasLiveSmi    = $true
                        name          = $parts[0].Trim()
                        tempC         = if ($null -ne $tempVal) { [Math]::Round($tempVal, 1) } else { $null }
                        loadPct       = if ($null -ne $gpuLoadVal) { [int][Math]::Round($gpuLoadVal, 0) } else { $null }
                        memCtrlPct    = if ($null -ne $memCtrlVal) { [int][Math]::Round($memCtrlVal, 0) } else { $null }
                        vramUsedMB    = if ($null -ne $vramUsed) { [int][Math]::Round($vramUsed, 0) } else { $null }
                        vramTotalMB   = if ($null -ne $vramTotal) { [int][Math]::Round($vramTotal, 0) } else { $null }
                        powerDrawW    = if ($null -ne $powerDraw) { [Math]::Round($powerDraw, 1) } else { $null }
                        powerLimitW   = if ($null -ne $powerLimit) { [Math]::Round($powerLimit, 1) } else { $null }
                        clockCoreMHz  = if ($null -ne $clockGr) { [int][Math]::Round($clockGr, 0) } else { $null }
                        clockMemMHz   = if ($null -ne $clockMem) { [int][Math]::Round($clockMem, 0) } else { $null }
                        fanPct        = if ($null -ne $fanPct) { [int][Math]::Round($fanPct, 0) } else { $null }
                        driverVersion = $parts[11].Trim()
                    }
                }
            }
        } catch {}
    }

    return @{
        hasLiveSmi = $false
        tempC      = $null
        loadPct    = $null
        memCtrlPct = $null
        vramUsedMB = $null
        powerDrawW = $null
        clockCoreMHz = $null
        clockMemMHz  = $null
        fanPct     = $null
    }
}

Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction SilentlyContinue
$compInfo  = New-Object Microsoft.VisualBasic.Devices.ComputerInfo

$procs = [System.Diagnostics.Process]::GetProcesses()
$procCount = $procs.Count
$procSnap = New-Object System.Collections.Generic.List[object] ($procCount)
foreach ($p in $procs) {
    try {
        $null = $procSnap.Add([PSCustomObject]@{
            name = $p.ProcessName
            ws   = $p.WorkingSet64
        })
    } catch {}
    try { $p.Dispose() } catch {}
}
$topProcsList = New-Object System.Collections.Generic.List[object]
foreach ($tp in ($procSnap | Sort-Object ws -Descending | Select-Object -First 5)) {
    $null = $topProcsList.Add(@{
        name = $tp.name
        mb   = [Math]::Round($tp.ws / 1MB, 1)
    })
}

$sysDriveLetter = if ($env:SystemDrive) { $env:SystemDrive.TrimEnd('\').ToUpperInvariant() } else { "C:" }
$drivesList = New-Object System.Collections.Generic.List[object]
$diskTotalBytes = [int64]0
$diskFreeBytes  = [int64]0
$diskUsedBytes  = [int64]0
$diskUsedPct    = 0
$foundSysDrive  = $false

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
                $diskTotalBytes = $dTotal
                $diskFreeBytes  = $dFree
                $diskUsedBytes  = $dUsed
                $diskUsedPct    = $dPct
                if ($dLetter.ToUpperInvariant() -eq $sysDriveLetter) {
                    $foundSysDrive = $true
                }
            }
        } catch {}
    }
} catch {}

if (-not $foundSysDrive -and $drivesList.Count -eq 0) {
    try {
        $driveC = New-Object System.IO.DriveInfo($sysDriveLetter.Substring(0, 1))
        $diskTotalBytes = [int64]$driveC.TotalSize
        $diskFreeBytes  = [int64]$driveC.AvailableFreeSpace
        $diskUsedBytes  = [Math]::Max([int64]0, $diskTotalBytes - $diskFreeBytes)
        $diskUsedPct    = if ($diskTotalBytes -gt 0) { [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(($diskUsedBytes / $diskTotalBytes) * 100, 0))) } else { 0 }
    } catch {}
}

$perfCpu   = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -ErrorAction SilentlyContinue
$perfMem   = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction SilentlyContinue
$perfDisk  = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'" -ErrorAction SilentlyContinue
$netPerf   = Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue | Where-Object { $_.CurrentBandwidth -gt 0 } | Select-Object -First 1

$cpuLoadPct = if ($null -ne $perfCpu -and $null -ne $perfCpu.PercentProcessorTime) {
    [int][Math]::Min(100, [Math]::Max(0, $perfCpu.PercentProcessorTime))
} else {
    0
}

$ramTotalMB = if ($compInfo -and $compInfo.TotalPhysicalMemory -gt 0) {
    [int][Math]::Round($compInfo.TotalPhysicalMemory / 1MB, 0)
} else {
    16384
}
$ramFreeMB = if ($perfMem -and $null -ne $perfMem.AvailableMBytes) {
    [int]$perfMem.AvailableMBytes
} elseif ($compInfo) {
    [int][Math]::Round($compInfo.AvailablePhysicalMemory / 1MB, 0)
} else {
    6000
}
$ramUsedMB  = [Math]::Max(0, $ramTotalMB - $ramFreeMB)
$ramUsedPct = if ($ramTotalMB -gt 0) { [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(($ramUsedMB / $ramTotalMB) * 100, 0))) } else { 0 }

$gpuInfo = Get-NvidiaTelemetry

$payload = @{
    timestamp = (Get-Date).ToString("o")
    cpu = @{
        loadPct      = $cpuLoadPct
        processCount = $procCount
    }
    gpu = $gpuInfo
    memory = @{
        totalMB        = $ramTotalMB
        usedMB         = $ramUsedMB
        freeMB         = $ramFreeMB
        usedPct        = $ramUsedPct
        availableMB    = $ramFreeMB
        cacheMB        = if ($perfMem) { [int][Math]::Round($perfMem.CacheBytes / 1MB, 0) } else { 0 }
        committedMB    = if ($perfMem) { [int][Math]::Round($perfMem.CommittedBytes / 1MB, 0) } else { 0 }
        commitLimitMB  = if ($perfMem) { [int][Math]::Round($perfMem.CommitLimit / 1MB, 0) } else { 0 }
        nonPagedPoolMB = if ($perfMem) { [int][Math]::Round($perfMem.PoolNonpagedBytes / 1MB, 0) } else { 0 }
    }
    storage = @{
        totalBytes = $diskTotalBytes
        usedBytes  = $diskUsedBytes
        freeBytes  = $diskFreeBytes
        usedPct    = $diskUsedPct
        activePct  = if ($perfDisk) { [int][Math]::Min(100, [Math]::Max(0, $perfDisk.PercentDiskTime)) } else { 0 }
        readMBps   = if ($perfDisk) { [Math]::Round($perfDisk.DiskReadBytesPersec / 1MB, 2) } else { 0 }
        writeMBps  = if ($perfDisk) { [Math]::Round($perfDisk.DiskWriteBytesPersec / 1MB, 2) } else { 0 }
        drives     = [object[]]$drivesList.ToArray()
    }
    network = @{
        rxKBps = if ($netPerf) { [Math]::Round($netPerf.BytesReceivedPersec / 1KB, 1) } else { 0 }
        txKBps = if ($netPerf) { [Math]::Round($netPerf.BytesSentPersec / 1KB, 1) } else { 0 }
    }
    topProcesses = [object[]]$topProcsList.ToArray()
}

$payload | ConvertTo-Json -Compress -Depth 5
