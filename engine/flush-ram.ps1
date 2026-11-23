# WinPurge - Instant Live Physical RAM & Working Set Washer (engine/flush-ram.ps1)
$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"
$WarningPreference = "SilentlyContinue"

$osBefore = Get-CimInstance Win32_OperatingSystem
$totalMB = [Math]::Round($osBefore.TotalVisibleMemorySize / 1024, 0)
$freeBeforeMB = [Math]::Round($osBefore.FreePhysicalMemory / 1024, 0)
$usedBeforeMB = $totalMB - $freeBeforeMB
$procsBefore = 0
$beforeProcs = @([System.Diagnostics.Process]::GetProcesses())
try {
    $procsBefore = $beforeProcs.Count
} finally {
    foreach ($bp in $beforeProcs) {
        if ($null -ne $bp) { try { $bp.Dispose() } catch {} }
    }
}

# 1. Kill known background parasite processes (including RobloxPlayerBeta if idling in tray/background)
$parasites = @(
    "Widgets",
    "WidgetService",
    "YourPhone",
    "PhoneExperienceHost",
    "GameBarPresenceWriter",
    "MicrosoftEdgeUpdate",
    "RobloxPlayerBeta"
)
$killedCount = 0
foreach ($pName in $parasites) {
    $running = @(Get-Process -Name $pName -ErrorAction SilentlyContinue)
    try {
        $targets = if ($pName -eq "RobloxPlayerBeta") {
            @($running | Where-Object { $_.MainWindowHandle -eq [IntPtr]::Zero -or [string]::IsNullOrWhiteSpace($_.MainWindowTitle) })
        } else {
            $running
        }
        foreach ($proc in $targets) {
            try {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                $killedCount++
            } catch {}
        }
    } finally {
        foreach ($proc in $running) {
            if ($null -ne $proc) { try { $proc.Dispose() } catch {} }
        }
    }
}

# 2. Native Win32 EmptyWorkingSet & SetProcessWorkingSetSize across all processes
$code = @"
using System;
using System.Runtime.InteropServices;

public class RamWasher {
    [DllImport("psapi.dll", SetLastError = true)]
    public static extern bool EmptyWorkingSet(IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetProcessWorkingSetSize(IntPtr hProcess, IntPtr dwMinimumWorkingSetSize, IntPtr dwMaximumWorkingSetSize);
}
"@

Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue

# 3. Clear File Explorer idle cached working set first
$explorerProcs = @(Get-Process -Name "explorer" -ErrorAction SilentlyContinue)
try {
    foreach ($ep in $explorerProcs) {
        try {
            if ($ep.Handle -ne [IntPtr]::Zero) {
                [void][RamWasher]::SetProcessWorkingSetSize($ep.Handle, [IntPtr]::new(-1), [IntPtr]::new(-1))
                [void][RamWasher]::EmptyWorkingSet($ep.Handle)
            }
        } catch {}
    }
} finally {
    foreach ($ep in $explorerProcs) {
        if ($null -ne $ep) { try { $ep.Dispose() } catch {} }
    }
}

# 4. Trim working sets across all accessible processes
$trimmedProcs = 0
$allProcs = @([System.Diagnostics.Process]::GetProcesses())
try {
    foreach ($proc in $allProcs) {
        try {
            if ($proc.Handle -ne [IntPtr]::Zero) {
                [void][RamWasher]::SetProcessWorkingSetSize($proc.Handle, [IntPtr]::new(-1), [IntPtr]::new(-1))
                if ([RamWasher]::EmptyWorkingSet($proc.Handle)) {
                    $trimmedProcs++
                }
            }
        } catch {}
    }
} finally {
    foreach ($proc in $allProcs) {
        if ($null -ne $proc) { try { $proc.Dispose() } catch {} }
    }
}

# 5. Low-level .NET Garbage Collection & Finalizer flush (full compacting collection)
try {
    [System.Runtime.GCSettings]::LargeObjectHeapCompactionMode = [System.Runtime.GCLargeObjectHeapCompactionMode]::CompactOnce
    [System.GC]::Collect([System.GC]::MaxGeneration, [System.GCCollectionMode]::Forced, $true, $true)
    [System.GC]::WaitForPendingFinalizers()
    [System.GC]::Collect([System.GC]::MaxGeneration, [System.GCCollectionMode]::Forced, $true, $true)
} catch {
    [System.GC]::Collect()
    [System.GC]::WaitForPendingFinalizers()
}

Start-Sleep -Milliseconds 350

$osAfter = Get-CimInstance Win32_OperatingSystem
$freeAfterMB = [Math]::Round($osAfter.FreePhysicalMemory / 1024, 0)
$usedAfterMB = $totalMB - $freeAfterMB
$freedMB = [Math]::Max(0, ($freeAfterMB - $freeBeforeMB))
$procsAfter = 0
$afterProcs = @([System.Diagnostics.Process]::GetProcesses())
try {
    $procsAfter = $afterProcs.Count
} finally {
    foreach ($ap in $afterProcs) {
        if ($null -ne $ap) { try { $ap.Dispose() } catch {} }
    }
}

[ordered]@{
    totalMB         = [int]$totalMB
    usedBeforeMB    = [int]$usedBeforeMB
    usedAfterMB     = [int]$usedAfterMB
    freeBeforeMB    = [int]$freeBeforeMB
    freeAfterMB     = [int]$freeAfterMB
    freedMB         = [int]$freedMB
    trimmedProcs    = [int]$trimmedProcs
    killedParasites = [int]$killedCount
    procsBefore     = [int]$procsBefore
    procsAfter      = [int]$procsAfter
} | ConvertTo-Json -Compress
