# WinPurge - Live System, Slop, Edge, RAM & GPU Efficiency Scanner (engine/scan.ps1)
$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"

. (Join-Path $PSScriptRoot "profile.ps1")
$hw = Get-WinPurgeHardwareSnapshot
$profile = Build-WinPurgeAdaptiveProfile -Hardware $hw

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

function Get-GlobSize([string]$Pattern) {
    try {
        $sum = (Get-ChildItem -Path $Pattern -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
        if ($null -eq $sum) { return [int64]0 }
        return [int64]$sum
    } catch {
        return [int64]0
    }
}

# 1. System, RAM, CPU, GPU & Admin Status
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
$cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
$powerRaw = (& powercfg.exe /getactivescheme 2>$null) -join " "

$boardName = $hw.boardName
$ramSpeedMHz = [int]$hw.ram.speedMHz
$diskModel = if ($hw.storage.osDriveModel) {
    "$($hw.storage.osDriveModel) ($($hw.storage.osMediaType))"
} else {
    "Primary Drive ($($hw.storage.osMediaType))"
}

$ramTotalMB = if ($hw.ram.totalMB -gt 0) { [int]$hw.ram.totalMB } elseif ($os) { [int][Math]::Round($os.TotalVisibleMemorySize / 1024, 0) } else { 0 }
$ramFreeMB  = if ($os) { [int][Math]::Round($os.FreePhysicalMemory / 1024, 0) } else { 0 }
$ramUsedMB  = [Math]::Max(0, $ramTotalMB - $ramFreeMB)
$allProcs   = @(Get-Process -ErrorAction SilentlyContinue)
$topRamProcs = @($allProcs | Sort-Object WorkingSet64 -Descending | Select-Object -First 8 | ForEach-Object {
    @{
        name = $_.ProcessName
        mb   = [Math]::Round($_.WorkingSet64 / 1MB, 1)
    }
})

$sysDriveLetter = if ($env:SystemDrive) { $env:SystemDrive.Trim().ToUpperInvariant() } else { "C:" }
$osDriveEntry = @($hw.storage.drives | Where-Object { $_.letter -eq $sysDriveLetter } | Select-Object -First 1)
if ($osDriveEntry.Count -eq 0 -and $hw.storage.drives.Count -gt 0) {
    $osDriveEntry = @($hw.storage.drives[0])
}
$osDiskTotal = if ($osDriveEntry.Count -gt 0) { [int64]$osDriveEntry[0].totalBytes } else { [int64]0 }
$osDiskFree  = if ($osDriveEntry.Count -gt 0) { [int64]$osDriveEntry[0].freeBytes } else { [int64]0 }
$osDiskUsed  = if ($osDriveEntry.Count -gt 0) { [int64]$osDriveEntry[0].usedBytes } else { [int64]0 }

$powerPlanName = "Balanced"
if ($powerRaw -match '\(([^)]+)\)\s*$') {
    $powerPlanName = $Matches[1]
}

$sysInfo = @{
    isAdmin       = [bool]$isAdmin
    osName        = $hw.os.name
    osBuild       = if ($hw.os.build -gt 0) { [string]$hw.os.build } elseif ($os) { [string]$os.BuildNumber } else { "" }
    computerName  = $env:COMPUTERNAME
    userName      = $env:USERNAME
    cpuName       = $hw.cpu.name
    gpuName       = $hw.gpu.name
    boardName     = $boardName
    ramSpeedMHz   = [int]$ramSpeedMHz
    diskModel     = $diskModel
    healthScore   = 50
    powerPlan     = $powerPlanName
    ramTotalMB    = $ramTotalMB
    ramUsedMB     = $ramUsedMB
    ramFreeMB     = $ramFreeMB
    processCount  = $allProcs.Count
    topRamProcs   = $topRamProcs
    diskTotal     = $osDiskTotal
    diskFree      = $osDiskFree
    diskUsed      = $osDiskUsed
    osDriveLetter = $sysDriveLetter
}

# 2. Microsoft Edge & "Its Shit" Deep Inspection
$edgeBase86 = "${env:ProgramFiles(x86)}\Microsoft"
$edgeAppPath = "$edgeBase86\Edge"
$edgeCorePath = "$edgeBase86\EdgeCore"
$edgeUpdatePath = "$edgeBase86\EdgeUpdate"
$edgeWebViewPath = "$edgeBase86\EdgeWebView"
$edgeUserDataPath = "$env:LOCALAPPDATA\Microsoft\Edge"

$edgeAppSize = Get-SafeDirSize $edgeAppPath
$edgeCoreSize = Get-SafeDirSize $edgeCorePath
$edgeUpdateSize = Get-SafeDirSize $edgeUpdatePath
$edgeWebViewSize = Get-SafeDirSize $edgeWebViewPath
$edgeUserDataSize = Get-SafeDirSize $edgeUserDataPath

$edgeVersions = @()
if (Test-Path "$edgeAppPath\Application" -ErrorAction SilentlyContinue) {
    $edgeVersions = @(Get-ChildItem "$edgeAppPath\Application" -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^\d+\.' } | ForEach-Object { $_.Name })
}

$edgeServices = @(Get-Service -Name "edgeupdate", "edgeupdatem", "MicrosoftEdgeElevationService" -ErrorAction SilentlyContinue | ForEach-Object {
    @{
        name      = $_.Name
        status    = $_.Status.ToString()
        startType = $_.StartType.ToString()
    }
})

$edgeTasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue |
    Where-Object { $_.TaskName -like "MicrosoftEdge*" -or $_.TaskPath -like "\Microsoft\Edge*" } |
    ForEach-Object {
        @{
            name  = $_.TaskName
            state = $_.State.ToString()
        }
    })

$edgeRunningProcs = @(Get-Process -Name "msedge*", "MicrosoftEdge*" -ErrorAction SilentlyContinue).Count

$doNotUpdateReg = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\EdgeUpdate" -Name "DoNotUpdateToEdgeWithChromium" -ErrorAction SilentlyContinue).DoNotUpdateToEdgeWithChromium
$policyBlockReg = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate" -Name "InstallDefault" -ErrorAction SilentlyContinue).InstallDefault
$edgeLocked = ($doNotUpdateReg -eq 1) -or ($policyBlockReg -eq 0)

$edgeAppxInstalled = $null -ne (Get-AppxPackage -Name "*MicrosoftEdge*" -ErrorAction SilentlyContinue | Where-Object { $_.NonRemovable -eq $false })

$edgeComponents = @(
    @{
        id          = "edge-browser"
        name        = "Microsoft Edge Browser (Application)"
        path        = $edgeAppPath
        size        = $edgeAppSize
        installed   = ($edgeAppSize -gt 1048576) -or $edgeAppxInstalled
        recommended = $true
        danger      = "safe"
        description = "Main Edge browser executables, side-by-side version folders ($($edgeVersions -join ', ')), Desktop/Taskbar pins, and UWP stub packages."
    },
    @{
        id          = "edge-core"
        name        = "Microsoft EdgeCore Redundant Engine"
        path        = $edgeCorePath
        size        = $edgeCoreSize
        installed   = ($edgeCoreSize -gt 1048576)
        recommended = $true
        danger      = "safe"
        description = "Massive duplicate Chromium engine binaries stored in Program Files (x86)\Microsoft\EdgeCore that normal uninstallers leave behind."
    },
    @{
        id          = "edge-update"
        name        = "EdgeUpdate Daemon, 3 Services & Scheduled Tasks"
        path        = $edgeUpdatePath
        size        = $edgeUpdateSize
        installed   = ($edgeUpdateSize -gt 0) -or ($edgeServices.Count -gt 0) -or ($edgeTasks.Count -gt 0)
        recommended = $true
        danger      = "safe"
        description = "Kills and removes edgeupdate, edgeupdatem, MicrosoftEdgeElevationService, and background scheduled tasks that silently resurrect Edge."
    },
    @{
        id          = "edge-userdata"
        name        = "Edge Local User Data, Cache & Bing Shopping Telemetry"
        path        = $edgeUserDataPath
        size        = $edgeUserDataSize
        installed   = ($edgeUserDataSize -gt 0)
        recommended = $true
        danger      = "safe"
        description = "Purges %LOCALAPPDATA%\Microsoft\Edge background profile caches, preloaded MSN/Shopping assets, and crash reports."
    },
    @{
        id          = "edge-lock"
        name        = "Anti-Reinstall Registry Locks & Update Blockers"
        path        = "HKLM:\SOFTWARE\Policies\Microsoft\EdgeUpdate"
        size        = [int64]0
        installed   = (-not $edgeLocked)
        recommended = $true
        danger      = "safe"
        description = "Applies DoNotUpdateToEdgeWithChromium=1, Group Policy EdgeUpdate blocks, and DMA region uninstall unlocks so Windows Update never reinstalls Edge."
    },
    @{
        id          = "edge-webview2"
        name        = "Microsoft Edge WebView2 Runtime (Scorched-Earth Option)"
        path        = $edgeWebViewPath
        size        = $edgeWebViewSize
        installed   = ($edgeWebViewSize -gt 1048576)
        recommended = $false
        danger      = "warning"
        description = "Embedded Edge rendering runtime. WARNING: Removing WebView2 frees 1.7+ GB, but some apps (Windows Widgets, Xbox app, Office add-ins) require it."
    }
)

# 3. Free Disk Space & Cache Categories
$spaceCategories = @(
    @{
        id          = "space-d3dscache"
        name        = "DirectX Shader Cache (D3DSCache)"
        category    = "GPU & Gaming Caches"
        path        = "$env:LOCALAPPDATA\D3DSCache"
        size        = Get-SafeDirSize "$env:LOCALAPPDATA\D3DSCache"
        recommended = $true
        requiresAdmin = $false
        description = "Compiled DirectX shader cache from old and current games/apps. Windows automatically rebuilds only active shaders on launch."
    },
    @{
        id          = "space-nvidia"
        name        = "GPU Shader & Driver Caches ($($hw.gpu.vendor))"
        category    = "GPU & Gaming Caches"
        path        = $(switch ($hw.gpu.vendor) {
            "AMD"   { "$env:LOCALAPPDATA\AMD\DxCache" }
            "Intel" { "$env:LOCALAPPDATA\Intel\ShaderCache" }
            default { "$env:LOCALAPPDATA\NVIDIA\DXCache" }
        })
        size        = (Get-SafeDirSize "$env:LOCALAPPDATA\NVIDIA\DXCache") + (Get-SafeDirSize "$env:LOCALAPPDATA\NVIDIA\GLCache") + (Get-SafeDirSize "C:\ProgramData\NVIDIA Corporation\Downloader") + (Get-SafeDirSize "$env:LOCALAPPDATA\AMD\DxCache") + (Get-SafeDirSize "$env:LOCALAPPDATA\AMD\GLCache") + (Get-SafeDirSize "$env:LOCALAPPDATA\Intel\ShaderCache")
        recommended = $true
        requiresAdmin = $false
        description = "Accumulated $($hw.gpu.vendor) DirectX/OpenGL shader caches and leftover GPU driver packages."
    },
    @{
        id          = "space-recyclebin"
        name        = "Windows Recycle Bin (All Partitions)"
        category    = "System Storage"
        path        = "C:\`$Recycle.Bin"
        size        = Get-SafeDirSize "C:\`$Recycle.Bin"
        recommended = $true
        requiresAdmin = $false
        description = "Permanently empties deleted files sitting in C:\`$Recycle.Bin."
    },
    @{
        id          = "space-winupdate"
        name        = "Windows Update Download Cache"
        category    = "Windows Slop Caches"
        path        = "$env:SystemRoot\SoftwareDistribution\Download"
        size        = Get-SafeDirSize "$env:SystemRoot\SoftwareDistribution\Download"
        recommended = $true
        requiresAdmin = $true
        description = "Leftover downloaded Windows Update packages (.cab/.esd) sitting in SoftwareDistribution\Download."
    },
    @{
        id          = "space-devcaches"
        name        = "Package Manager & Installer Caches (npm, pip, Squirrel)"
        category    = "App & Dev Caches"
        path        = "$env:LOCALAPPDATA\npm-cache"
        size        = (Get-SafeDirSize "$env:LOCALAPPDATA\npm-cache") + (Get-SafeDirSize "$env:LOCALAPPDATA\pip\Cache") + (Get-SafeDirSize "$env:LOCALAPPDATA\SquirrelTemp") + (Get-SafeDirSize "$env:LOCALAPPDATA\NuGet\v3-cache")
        recommended = $true
        requiresAdmin = $false
        description = "Cached tarballs and wheels from npm, pip, NuGet, and Squirrel app updaters."
    },
    @{
        id          = "space-temp"
        name        = "User & System Temporary Files (%TEMP% & C:\Windows\Temp)"
        category    = "System Storage"
        path        = "$env:TEMP"
        size        = (Get-SafeDirSize "$env:TEMP") + (Get-SafeDirSize "$env:SystemRoot\Temp")
        recommended = $true
        requiresAdmin = $false
        description = "Orphaned temporary files, installer unpack folders, and stale runtime locks."
    },
    @{
        id          = "space-logs"
        name        = "Windows CBS, DISM & Setup Logs"
        category    = "Windows Slop Caches"
        path        = "$env:SystemRoot\Logs"
        size        = (Get-SafeDirSize "$env:SystemRoot\Logs") + (Get-SafeDirSize "$env:SystemRoot\Panther")
        recommended = $false
        requiresAdmin = $true
        description = "Component-Based Servicing (CBS), Windows servicing logs, and OS upgrade Panther logs. Optional: keep if troubleshooting Windows Update or setup errors."
    },
    @{
        id          = "space-dumps"
        name        = "Crash Dumps & Windows Error Reporting (WER)"
        category    = "Windows Slop Caches"
        path        = "$env:LOCALAPPDATA\CrashDumps"
        size        = (Get-SafeDirSize "$env:LOCALAPPDATA\CrashDumps") + (Get-SafeDirSize "$env:ProgramData\Microsoft\Windows\WER") + (Get-SafeDirSize "$env:SystemRoot\Minidump")
        recommended = $true
        requiresAdmin = $false
        description = "Application memory dumps (.dmp) and queued telemetry error reports."
    },
    @{
        id          = "space-thumbs"
        name        = "Explorer Thumbnail Databases"
        category    = "System Storage"
        path        = "$env:LOCALAPPDATA\Microsoft\Windows\Explorer"
        size        = Get-GlobSize "$env:LOCALAPPDATA\Microsoft\Windows\Explorer\thumbcache_*.db"
        recommended = $true
        requiresAdmin = $false
        description = "Bloated thumbcache_*.db files in File Explorer."
    },
    @{
        id          = "space-prefetch"
        name        = "Windows Prefetch & Delivery Optimization Cache"
        category    = "Windows Slop Caches"
        path        = "$env:SystemRoot\Prefetch"
        size        = (Get-SafeDirSize "$env:SystemRoot\Prefetch") + (Get-SafeDirSize "C:\Windows\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache")
        recommended = $true
        requiresAdmin = $true
        description = "Stale application prefetch traces and peer-to-peer Windows Update Delivery Optimization cache."
    }
)

# 4. Windows Slop & Bloatware Apps Scanner
$installedAppx = @{}
Get-AppxPackage -ErrorAction SilentlyContinue | Where-Object { $_.IsFramework -eq $false } | ForEach-Object {
    $installedAppx[$_.Name] = $_
}

$bloatCatalog = @(
    @{
        id          = "onedrive-win32"
        pattern     = "OneDrive.Win32"
        name        = "Microsoft OneDrive (Client + Explorer Pin + 660MB Binaries)"
        category    = "Cloud & Nagware"
        recommended = $true
        isWin32     = $true
        description = "Completely uninstalls OneDrive client, deletes %LOCALAPPDATA%\Microsoft\OneDrive binaries, removes Explorer sidebar pin, and blocks auto-reinstall."
    },
    @{
        id          = "outlook-new"
        pattern     = "Microsoft.OutlookForWindows"
        name        = "New Outlook for Windows (Web-Wrapper Adware)"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Microsoft's forced WebView2 mail client with inbox ads and cloud account harvesting."
    },
    @{
        id          = "mail-calendar"
        pattern     = "microsoft.windowscommunicationsapps"
        name        = "Legacy Windows Mail & Calendar"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Deprecated UWP Mail and Calendar apps that run background sync tasks."
    },
    @{
        id          = "get-help"
        pattern     = "Microsoft.GetHelp"
        name        = "Microsoft Get Help"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Useless built-in support chatbot window that redirects to Bing."
    },
    @{
        id          = "people-app"
        pattern     = "Microsoft.People"
        name        = "Microsoft People"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Legacy contact bar integration integrated into taskbar and Mail."
    },
    @{
        id          = "your-phone"
        pattern     = "Microsoft.YourPhone"
        name        = "Phone Link (YourPhone Background Sync)"
        category    = "Cloud & Nagware"
        recommended = $true
        description = "Constantly running background daemon for linking Android/iOS phones to Windows."
    },
    @{
        id          = "cross-device"
        pattern     = "MicrosoftWindows.CrossDevice"
        name        = "Cross-Device Experience Host"
        category    = "Cloud & Nagware"
        recommended = $true
        description = "Background companion package for mobile device integration and continuity nagging."
    },
    @{
        id          = "copilot-app"
        pattern     = "Microsoft.Copilot"
        name        = "Microsoft Copilot App"
        category    = "AI & Recall Slop"
        recommended = $true
        description = "Standalone Copilot AI web-wrapper app pinned to taskbar and Start."
    },
    @{
        id          = "core-ai"
        pattern     = "MicrosoftWindows.Client.CoreAI"
        name        = "Windows 11 CoreAI & Recall Components"
        category    = "AI & Recall Slop"
        recommended = $true
        description = "Windows 11 24H2 system AI workload host and Recall background infrastructure."
    },
    @{
        id          = "widgets-web"
        pattern     = "MicrosoftWindows.Client.WebExperience"
        name        = "Windows Widgets & MSN Tabloid Feed"
        category    = "Cloud & Nagware"
        recommended = $true
        description = "Taskbar weather/news widget board that spawns background WebView2 processes to show MSN clickbait."
    },
    @{
        id          = "clipchamp"
        pattern     = "Clipchamp.Clipchamp"
        name        = "Clipchamp Video Editor"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Freemium cloud video editor pre-bundled with Windows 11."
    },
    @{
        id          = "bing-news"
        pattern     = "Microsoft.BingNews"
        name        = "MSN News / Microsoft Start"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Preinstalled MSN news feed app."
    },
    @{
        id          = "bing-weather"
        pattern     = "Microsoft.BingWeather"
        name        = "MSN Weather"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Preinstalled MSN weather app with programmatic ads."
    },
    @{
        id          = "office-hub"
        pattern     = "Microsoft.MicrosoftOfficeHub"
        name        = "Microsoft 365 (Office) Subscription Nag Hub"
        category    = "Cloud & Nagware"
        recommended = $true
        description = "Preinstalled portal that nags you to buy Microsoft 365 subscriptions."
    },
    @{
        id          = "solitaire"
        pattern     = "Microsoft.MicrosoftSolitaireCollection"
        name        = "Microsoft Solitaire Collection"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Ad-riddled preinstalled card game with premium subscription upsells."
    },
    @{
        id          = "feedback-hub"
        pattern     = "Microsoft.WindowsFeedbackHub"
        name        = "Windows Feedback Hub"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Telemetry and diagnostic feedback collection app."
    },
    @{
        id          = "maps-app"
        pattern     = "Microsoft.WindowsMaps"
        name        = "Windows Maps"
        category    = "Microsoft Slop"
        recommended = $true
        description = "Deprecated offline/online Bing Maps UWP client."
    },
    @{
        id          = "teams-personal"
        pattern     = "MicrosoftTeams"
        name        = "Microsoft Teams (Personal Chat)"
        category    = "Cloud & Nagware"
        recommended = $true
        description = "Consumer Teams chat client auto-started on Windows login."
    },
    @{
        id          = "zune-music"
        pattern     = "Microsoft.ZuneMusic"
        name        = "Windows Media Player (Zune Music)"
        category    = "Optional Apps"
        recommended = $false
        description = "Modern UWP Groove/Media Player app. Keep if you use it to play local audio/video."
    },
    @{
        id          = "xbox-gaming-overlay"
        pattern     = "Microsoft.XboxGamingOverlay"
        name        = "Xbox Game Bar (XboxGamingOverlay)"
        category    = "Xbox & Gaming"
        recommended = $false
        description = "Win+G gaming overlay and screen recorder. Keep if you use Game Pass or Xbox party chat."
    },
    @{
        id          = "xbox-game-overlay"
        pattern     = "Microsoft.XboxGameOverlay"
        name        = "Xbox Game Overlay Companion"
        category    = "Xbox & Gaming"
        recommended = $false
        description = "Background overlay helper for Xbox UWP titles."
    },
    @{
        id          = "xbox-tcui"
        pattern     = "Microsoft.Xbox.TCUI"
        name        = "Xbox Live In-Game Experience (TCUI)"
        category    = "Xbox & Gaming"
        recommended = $false
        description = "Xbox Live UI integration for Microsoft Store games."
    },
    @{
        id          = "xbox-identity"
        pattern     = "Microsoft.XboxIdentityProvider"
        name        = "Xbox Identity Provider"
        category    = "Xbox & Gaming"
        recommended = $false
        description = "Authentication provider for Xbox Live / Game Pass games. Do NOT remove if you play Game Pass games."
    },
    @{
        id          = "xbox-speech"
        pattern     = "Microsoft.XboxSpeechToTextOverlay"
        name        = "Xbox Speech-To-Text Overlay"
        category    = "Xbox & Gaming"
        recommended = $false
        description = "Voice transcription service for Xbox party accessibility."
    },
    @{
        id          = "win-camera"
        pattern     = "Microsoft.WindowsCamera"
        name        = "Windows Camera"
        category    = "Optional Apps"
        recommended = $false
        description = "Built-in webcam utility."
    }
)

$oneDrivePath = "$env:LOCALAPPDATA\Microsoft\OneDrive"
$oneDriveSize = Get-SafeDirSize $oneDrivePath
$oneDriveInstalled = (Test-Path "$oneDrivePath\OneDrive.exe" -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\Microsoft OneDrive\OneDrive.exe" -ErrorAction SilentlyContinue) -or ($oneDriveSize -gt 5242880)

$bloatItems = @()
foreach ($entry in $bloatCatalog) {
    if ($entry.isWin32) {
        $bloatItems += @{
            id          = $entry.id
            pattern     = $entry.pattern
            name        = $entry.name
            category    = $entry.category
            installed   = [bool]$oneDriveInstalled
            size        = [int64]$oneDriveSize
            recommended = [bool]$entry.recommended
            description = $entry.description
        }
    } else {
        $pkg = $installedAppx[$entry.pattern]
        $isInst = ($null -ne $pkg)
        $pkgSize = [int64]0
        if ($isInst -and $pkg.InstallLocation) {
            $pkgSize = Get-SafeDirSize $pkg.InstallLocation
        }
        $bloatItems += @{
            id          = $entry.id
            pattern     = $entry.pattern
            name        = $entry.name
            category    = $entry.category
            installed   = [bool]$isInst
            size        = [int64]$pkgSize
            recommended = [bool]$entry.recommended
            description = $entry.description
        }
    }
}

# 5. RAM, GPU/Graphics & PC Efficiency Optimizations Live State
$hagsOn = ((Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" -Name "HwSchMode" -ErrorAction SilentlyContinue).HwSchMode -eq 2)
$mpoFixed = ((Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\Dwm" -Name "OverlayTestMode" -ErrorAction SilentlyContinue).OverlayTestMode -eq 5)
$gamesProfile = Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games" -ErrorAction SilentlyContinue
$gpuPrioOn = ($gamesProfile."Scheduling Category" -eq "High") -and ($gamesProfile.Priority -eq 6)
$transparencyOff = ((Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" -Name "EnableTransparency" -ErrorAction SilentlyContinue).EnableTransparency -eq 0)
$fsoOff = ((Get-ItemProperty -Path "HKCU:\System\GameConfigStore" -Name "GameDVR_FSEBehaviorMode" -ErrorAction SilentlyContinue).GameDVR_FSEBehaviorMode -eq 2)

$svcSplitVal = (Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control" -Name "SvcHostSplitThresholdInKB" -ErrorAction SilentlyContinue).SvcHostSplitThresholdInKB
$svcSplitNum = if ($null -ne $svcSplitVal) { [int64]$svcSplitVal } else { [int64]3670016 }
$svcSplitOn = ($svcSplitNum -ge ([int]([Math]::Max(3670016, $profile.params.svcHostSplitKB * 0.9))))
$nduVal = (Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Services\Ndu" -Name "Start" -ErrorAction SilentlyContinue).Start
$nduOff = ($nduVal -eq 4)
$sysMainSvc = Get-Service -Name "SysMain" -ErrorAction SilentlyContinue
$sysMainOff = ($null -eq $sysMainSvc) -or ($sysMainSvc.Status -ne "Running" -and $sysMainSvc.StartType -eq "Disabled")
$wSearchSvc = Get-Service -Name "WSearch" -ErrorAction SilentlyContinue
$wSearchOff = ($null -eq $wSearchSvc) -or ($wSearchSvc.Status -ne "Running" -and $wSearchSvc.StartType -eq "Disabled")

$runProps = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -ErrorAction SilentlyContinue
$hasBrowserStartup = $false
if ($runProps) {
    foreach ($p in $runProps.PSObject.Properties) {
        if ($p.Name -like "MicrosoftEdgeAutoLaunch*" -or $p.Name -like "GoogleChromeAutoLaunch*") {
            $hasBrowserStartup = $true
        }
    }
}
$hasTrayBloatStartup = ($hw.detectedTrayBloat.Count -gt 0)

$activePlanGuid = ""
if ($powerRaw -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') {
    $activePlanGuid = $Matches[1]
}
$activePlanFriendly = ""
if ($activePlanGuid) {
    $activePlanFriendly = [string](Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\$activePlanGuid" -Name "FriendlyName" -ErrorAction SilentlyContinue).FriendlyName
}
$powerPlanPerf = ($powerPlanName -like "*Ultimate*" -or $powerPlanName -like "*High*") -or
                 ($activePlanGuid -ieq "e9a42b02-d5df-448d-aa00-03f14749eb61") -or
                 ($activePlanGuid -ieq "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c") -or
                 ($activePlanFriendly -match 'powrprof\.dll,-19|Ultimate Performance|powrprof\.dll,-12|High performance')
$mmProfile = Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile" -ErrorAction SilentlyContinue
$throttleOff = ($mmProfile.SystemResponsiveness -le 10) -and ($mmProfile.NetworkThrottlingIndex -eq -1 -or $mmProfile.NetworkThrottlingIndex -eq 4294967295)
$win32PrioVal = (Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\PriorityControl" -Name "Win32PrioritySeparation" -ErrorAction SilentlyContinue).Win32PrioritySeparation
$win32PrioOn = ($win32PrioVal -eq 38)

$timerVal = (Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\kernel" -Name "GlobalTimerResolutionRequests" -ErrorAction SilentlyContinue).GlobalTimerResolutionRequests
$timerOn = ($timerVal -eq 1)

$fsProps = Get-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -ErrorAction SilentlyContinue
$ntfsOptOn = ($fsProps.NtfsDisableLastAccessUpdate -in @(1, 3, 2147483649, 2147483651, -2147483647, -2147483645)) -and ($fsProps.NtfsDisable8dot3NameCreation -eq 1)

$nagleOff = $false
$ethProbeSucceeded = $false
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
    $ethProbeSucceeded = $true
    foreach ($pa in $physAdapters) {
        if ($pa.InterfaceGuid) { $null = $ethGuids.Add(([string]$pa.InterfaceGuid).Trim()) }
    }
} catch {
    try {
        $cimNics = @(Get-CimInstance Win32_NetworkAdapter -Filter "PhysicalAdapter = TRUE AND NetConnectionStatus = 2" -ErrorAction Stop)
        $ethProbeSucceeded = $true
        foreach ($cn in $cimNics) {
            if ($cn.GUID -and ($cn.AdapterTypeID -eq 0 -or $cn.AdapterType -match 'Ethernet') -and ($cn.Name -notmatch $excludeNicRx)) {
                $null = $ethGuids.Add(([string]$cn.GUID).Trim())
            }
        }
    } catch {}
}
if ($ethProbeSucceeded -and $ethGuids.Count -eq 0) {
    $nagleOff = $false
} else {
    $tcpInterfaces = @(Get-ChildItem "HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces" -ErrorAction SilentlyContinue)
    $matchedEth = 0
    foreach ($ifc in $tcpInterfaces) {
        if ($ethGuids.Count -gt 0 -and -not $ethGuids.Contains($ifc.PSChildName)) { continue }
        if (-not $ethProbeSucceeded) { continue }
        $ipProps = Get-ItemProperty $ifc.PSPath -ErrorAction SilentlyContinue
        if ($ipProps -and ($ipProps.DhcpIPAddress -or $ipProps.IPAddress)) {
            $matchedEth++
            if ($ipProps.TcpAckFrequency -eq 1 -and $ipProps.TCPNoDelay -eq 1) {
                $nagleOff = $true
            } else {
                $nagleOff = $false
                break
            }
        }
    }
    if ($matchedEth -eq 0) { $nagleOff = $false }
}

$mouseProps = Get-ItemProperty -Path "HKCU:\Control Panel\Mouse" -ErrorAction SilentlyContinue
$rawMouseOn = ($mouseProps.MouseSpeed -eq "0") -and ($mouseProps.MouseThreshold1 -eq "0") -and ($mouseProps.MouseThreshold2 -eq "0")

$gpuCat = "GPU & Graphics ($($hw.gpu.shortName))"
$ramCat = "RAM & Memory ($($hw.ram.totalGB) GB)"
$cpuCat = "CPU & Latency ($($hw.cpu.shortName))"
$gpuLabel = $hw.gpu.shortName
$cpuLabel = $hw.cpu.shortName
$ramGBLabel = "$($hw.ram.totalGB) GB"
$diskShortLabel = if ($hw.storage.osDriveModel) { "$($hw.storage.osDriveModel) ($($hw.storage.osMediaType))" } else { "System $($hw.storage.osMediaType)" }
$nicLabel = $hw.network.adapterName
$connTypeLabel = $hw.network.connectionType
$targetSvcKB = [int]$profile.params.svcHostSplitKB
$trayBloatText = if ($hw.detectedTrayBloat.Count -gt 0) { $hw.detectedTrayBloat -join ", " } else { "none detected" }
$osLabel = if ($hw.os.isWin11_24H2) { "Windows 11 24H2" } elseif ($hw.os.isWin11) { "Windows 11" } else { "Windows 10" }

$performance = @(
    @{
        id          = "perf-hags"
        name        = "Enable Hardware-Accelerated GPU Scheduling (HAGS for $gpuLabel)"
        category    = $gpuCat
        applied     = [bool]$hagsOn
        recommended = $true
        impact      = if ($hw.gpu.vendor -eq 'NVIDIA') { "HIGH GPU / DLSS FG" } else { "LOW GPU LATENCY" }
        description = "Sets HwSchMode=2 so your $($hw.gpu.name) manages its own VRAM scheduling directly, reducing CPU overhead."
    },
    @{
        id          = "perf-mpo"
        name        = "Fix $($hw.gpu.vendor) DWM Stutter & Alt-Tab Lag (Disable Multi-Plane Overlay)"
        category    = $gpuCat
        applied     = [bool]$mpoFixed
        recommended = $false
        impact      = "TROUBLESHOOT ONLY"
        description = "Optional: On modern $gpuLabel drivers, keeping MPO ON enables lower-latency Hardware Independent Flip in borderless games. Only enable this if you experience alt-tab black screens or browser flicker."
    },
    @{
        id          = "perf-gpu-prio"
        name        = "Boost MMCSS Games GPU Priority (8) & High Thread Scheduling"
        category    = $gpuCat
        applied     = [bool]$gpuPrioOn
        recommended = $true
        impact      = "HIGH FPS / 1% LOWS"
        description = "Upgrades Windows Multimedia Class Scheduler for Games from 'Medium / Priority 2' to 'High / Priority 6 / GPU Priority 8 / SFIO High'."
    },
    @{
        id          = "perf-transparency"
        name        = "Disable Desktop Acrylic & Mica Blur GPU/VRAM Overhead"
        category    = $gpuCat
        applied     = [bool]$transparencyOff
        recommended = $true
        impact      = "VRAM & DWM SAVER"
        description = "Sets EnableTransparency=0 so Desktop Window Manager (dwm.exe) stops burning $gpuLabel shader clocks and VRAM on blurred taskbar/window backgrounds."
    },
    @{
        id          = "perf-fso"
        name        = "Disable Windows Fullscreen Optimizations (Raw Exclusive Fullscreen)"
        category    = $gpuCat
        applied     = [bool]$fsoOff
        recommended = $false
        impact      = "LEGACY DX9/11 ONLY"
        description = "Optional: On $osLabel, keeping Fullscreen Optimizations ON enables modern Flip-Model latency and VRR/G-Sync. Only enable if an older game stutters."
    },
    @{
        id          = "perf-svchost"
        name        = "Merge svchost.exe Process Split for $ramGBLabel RAM (SvcHostSplitThreshold)"
        category    = $ramCat
        applied     = [bool]$svcSplitOn
        recommended = $true
        impact      = "-600 MB IDLE RAM"
        description = "Current threshold is $svcSplitNum KB. Target for $ramGBLabel RAM is $targetSvcKB KB to merge 80+ split svchost.exe processes and cut RAM overhead."
    },
    @{
        id          = "perf-ndu"
        name        = "Disable Ndu.sys Network Data Usage Driver (Non-Paged RAM Leak Fix)"
        category    = $ramCat
        applied     = [bool]$nduOff
        recommended = $true
        impact      = "STOPS RAM LEAK"
        description = "Sets Ndu service Start=4. Ndu.sys causes progressive non-paged pool memory leaks over long uptimes."
    },
    @{
        id          = "perf-sysmain"
        name        = "Disable SysMain (Superfetch) Background RAM Preloader"
        category    = $ramCat
        applied     = [bool]$sysMainOff
        recommended = $true
        impact      = if ($hw.storage.osMediaType -eq 'HDD') { "KEEP ON FOR HDD" } else { "FREES RAM & SSD I/O" }
        description = if ($hw.storage.osMediaType -eq 'HDD') { "Your OS drive ($diskShortLabel) is a mechanical HDD, so keeping SysMain enabled helps cache cold app launches." } else { "Stops and disables the SysMain service so Windows stops pre-filling your $ramGBLabel RAM and churning background $($hw.storage.osBusType) reads." }
    },
    @{
        id          = "perf-startup-edge"
        name        = "Kill Secret Browser Startup Pre-Launchers (Edge & Chrome/Brave Background)"
        category    = $ramCat
        applied     = (-not $hasBrowserStartup)
        recommended = $true
        impact      = "-500 MB BOOT RAM"
        description = "Removes MicrosoftEdgeAutoLaunch and GoogleChromeAutoLaunch (--no-startup-window) from HKCU\...\Run so browsers don't silently spawn in RAM at boot."
    },
    @{
        id          = "perf-startup-bloat"
        name        = "Remove Background Tray Vampires from Startup ($($hw.detectedTrayBloat.Count) Detected)"
        category    = $ramCat
        applied     = (-not $hasTrayBloatStartup)
        recommended = $true
        impact      = "FASTER BOOT"
        description = if ($hw.detectedTrayBloat.Count -gt 0) { "Removes detected background startup bloat ($trayBloatText) from auto-starting in your RAM on every login." } else { "Checks HKCU\...\Run for non-essential tray updaters and startup vampires (none currently detected)." }
    },
    @{
        id          = "perf-wsearch"
        name        = "Disable Windows Search Background Disk Indexer (WSearch)"
        category    = $ramCat
        applied     = [bool]$wSearchOff
        recommended = $false
        impact      = "ZERO DISK CHURN"
        description = "Optional: Stops WSearch background indexing daemon (~80-200 MB RAM + continuous $($hw.storage.osMediaType) I/O). File search still works, just without background content indexing."
    },
    @{
        id          = "perf-powerplan"
        name        = if ($profile.params.powerPlanMode -eq 'ac-balanced') { "Tune AC Power Plan for $cpuLabel (Keep Laptop Battery Balanced)" } else { "Unlock & Activate Ultimate Performance Power Plan ($cpuLabel)" }
        category    = $cpuCat
        applied     = [bool]$powerPlanPerf
        recommended = $true
        impact      = if ($profile.params.powerPlanMode -eq 'ac-balanced') { "OPTIONAL AC TWEAK" } else { "MAX CPU BOOST" }
        description = if ($profile.params.powerPlanMode -eq 'ac-balanced') { "Laptop detected (currently '$powerPlanName'). Keeps Balanced power scheme for battery life and disables PCIe ASPM & USB Selective Suspend only on AC power." } else { "Your CPU is currently on '$powerPlanName'. Unlocks Windows Ultimate Performance scheme (e9a42b02-d5df-448d-aa00-03f14749eb61) to eliminate core parking and frequency scaling lag on $cpuLabel." }
    },
    @{
        id          = "perf-throttling"
        name        = "Remove 20% CPU Background Reservation & Network Packet Throttling"
        category    = $cpuCat
        applied     = [bool]$throttleOff
        recommended = $true
        impact      = "LOW LATENCY / PING"
        description = "Changes SystemResponsiveness from 20% to 10% (safe MMCSS floor that keeps voice/audio smooth) and disables NetworkThrottlingIndex (FFFFFFFF) for lower latency."
    },
    @{
        id          = "perf-win32prio"
        name        = "Optimize Win32PrioritySeparation (0x26 Short Quantum Foreground Boost)"
        category    = $cpuCat
        applied     = [bool]$win32PrioOn
        recommended = $true
        impact      = "SNAPPY FRAMETIMES"
        description = "Sets Win32PrioritySeparation=38 (0x26) for short variable thread quanta with a 3:1 CPU time boost for your active foreground window/game."
    },
    @{
        id          = "perf-timer"
        name        = "Enable Global High-Precision Timer Resolution ($osLabel Gaming Fix)"
        category    = $cpuCat
        applied     = [bool]$timerOn
        recommended = $true
        impact      = if ($hw.formFactor -eq 'Laptop') { "BATTERY COST" } else { "0.5ms TIMER FIX" }
        description = "Sets GlobalTimerResolutionRequests=1 in Session Manager\kernel so $osLabel honors high-resolution 0.5ms timer requests across all threads for consistent frame pacing on $cpuLabel."
    },
    @{
        id          = "perf-ntfs"
        name        = "Optimize Storage Filesystem ($($hw.storage.osBusType) $($hw.storage.osMediaType) - Disable LastAccess & 8.3)"
        category    = $ramCat
        applied     = [bool]$ntfsOptOn
        recommended = $true
        impact      = "FASTER $($hw.storage.osMediaType) I/O"
        description = "Disables NTFS LastAccess timestamp writes (NtfsDisableLastAccessUpdate) and legacy 8.3 DOS short-name generation (NtfsDisable8dot3NameCreation=1) on your $diskShortLabel."
    },
    @{
        id          = "perf-network-nagle"
        name        = "Disable Nagle's Algorithm for Low-Ping Gaming ($connTypeLabel)"
        category    = $cpuCat
        applied     = [bool]$nagleOff
        recommended = $true
        impact      = if ($connTypeLabel -eq 'Ethernet') { "LOWER GAME PING" } else { "WI-FI SKIPPED" }
        description = "Sets TcpAckFrequency=1 and TCPNoDelay=1 on your active $nicLabel ($connTypeLabel) interface to disable TCP packet coalescing and eliminate ACK buffering spikes."
    },
    @{
        id          = "perf-mouse-raw"
        name        = "1:1 Raw Mouse Input (Disable Windows Pointer Acceleration)"
        category    = $cpuCat
        applied     = [bool]$rawMouseOn
        recommended = $true
        impact      = "1:1 AIM PRECISION"
        description = "Sets MouseSpeed=0, MouseThreshold1=0, and MouseThreshold2=0 in HKCU\Control Panel\Mouse to disable Windows pointer acceleration curve for true 1:1 mouse aim."
    }
)
foreach ($pItem in $performance) {
    $pItem.recommended = ($profile.recommendedPerfIds -contains $pItem.id)
    $pItem.reason      = if ($profile.reasons.ContainsKey($pItem.id)) { $profile.reasons[$pItem.id] } else { "" }
}

# 6. Privacy, AI, Telemetry & UI Tweaks Live State
$copilotOff = ((Get-ItemProperty -Path "HKCU:\Software\Policies\Microsoft\Windows\WindowsCopilot" -Name "TurnOffWindowsCopilot" -ErrorAction SilentlyContinue).TurnOffWindowsCopilot -eq 1)
$recallOff = ((Get-ItemProperty -Path "HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsAI" -Name "DisableAIDataAnalysis" -ErrorAction SilentlyContinue).DisableAIDataAnalysis -eq 1) -or ((Get-ItemProperty -Path "HKCU:\Software\Policies\Microsoft\Windows\WindowsAI" -Name "DisableAIDataAnalysis" -ErrorAction SilentlyContinue).DisableAIDataAnalysis -eq 1)
$bingOff = ((Get-ItemProperty -Path "HKCU:\Software\Policies\Microsoft\Windows\Explorer" -Name "DisableSearchBoxSuggestions" -ErrorAction SilentlyContinue).DisableSearchBoxSuggestions -eq 1)
$telemetryOff = ((Get-ItemProperty -Path "HKLM:\SOFTWARE\Policies\Microsoft\Windows\DataCollection" -Name "AllowTelemetry" -ErrorAction SilentlyContinue).AllowTelemetry -eq 0)
$consumerAdsOff = ((Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager" -Name "SilentInstalledAppsEnabled" -ErrorAction SilentlyContinue).SilentInstalledAppsEnabled -eq 0) -and ((Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager" -Name "SystemPaneSuggestionsEnabled" -ErrorAction SilentlyContinue).SystemPaneSuggestionsEnabled -eq 0)
$widgetsTaskbarVal = (Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" -Name "TaskbarDa" -ErrorAction SilentlyContinue).TaskbarDa
$widgetsPolicyVal  = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Policies\Microsoft\Dsh" -Name "AllowNewsAndInterests" -ErrorAction SilentlyContinue).AllowNewsAndInterests
$widgetsPkgPresent = $installedAppx.ContainsKey("MicrosoftWindows.Client.WebExperience")
$widgetsOff = ($widgetsTaskbarVal -eq 0) -or ($widgetsPolicyVal -eq 0) -or (-not $widgetsPkgPresent)
$adIdOff = ((Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\AdvertisingInfo" -Name "Enabled" -ErrorAction SilentlyContinue).Enabled -eq 0)
$bgAppsOff = ((Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications" -Name "GlobalUserDisabled" -ErrorAction SilentlyContinue).GlobalUserDisabled -eq 1)
$classicMenuOn = [bool](Test-Path "HKCU:\Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\InprocServer32" -ErrorAction SilentlyContinue)
$showExtOn = ((Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced" -Name "HideFileExt" -ErrorAction SilentlyContinue).HideFileExt -eq 0)
$hiberOff = -not (Test-Path "$sysDriveLetter\hiberfil.sys" -ErrorAction SilentlyContinue)
$gameDvrOff = ((Get-ItemProperty -Path "HKCU:\System\GameConfigStore" -Name "GameDVR_Enabled" -ErrorAction SilentlyContinue).GameDVR_Enabled -eq 0)

$tweaks = @(
    @{
        id          = "tweak-copilot"
        name        = "Disable Windows Copilot & Taskbar AI Button"
        category    = "AI & Recall Slop"
        applied     = [bool]$copilotOff
        recommended = $true
        description = "Blocks Windows Copilot via User & Machine Group Policy and hides the taskbar Copilot icon."
    },
    @{
        id          = "tweak-recall"
        name        = "Disable Windows Recall & AI Screen Snapshots"
        category    = "AI & Recall Slop"
        applied     = [bool]$recallOff
        recommended = $true
        description = "Sets DisableAIDataAnalysis=1 and TurnOffSavingSnapshots=1 so Windows never records AI screenshots of your desktop."
    },
    @{
        id          = "tweak-telemetry"
        name        = "Kill Windows Telemetry, DiagTrack & dmwappushservice"
        category    = "Privacy & Telemetry"
        applied     = [bool]$telemetryOff
        recommended = $true
        description = "Sets AllowTelemetry=0 and disables Connected User Experiences and Telemetry (DiagTrack) background services."
    },
    @{
        id          = "tweak-bing-start"
        name        = "Remove Bing Web Search & Suggestions from Start Menu"
        category    = "Search & Ads"
        applied     = [bool]$bingOff
        recommended = $true
        description = "Makes Windows Start Menu search 100% local and instant by disabling Bing web queries and search box ads."
    },
    @{
        id          = "tweak-consumer-ads"
        name        = "Block Silent Promo App Installs, Start Ads & Lock Screen Tips"
        category    = "Search & Ads"
        applied     = [bool]$consumerAdsOff
        recommended = $true
        description = "Disables ContentDeliveryManager silent installs (Candy Crush/TikTok/Spotify) and Start menu 'Recommended' ads."
    },
    @{
        id          = "tweak-widgets"
        name        = "Disable Taskbar Widgets & MSN News Feed Daemon"
        category    = "Search & Ads"
        applied     = [bool]$widgetsOff
        recommended = $true
        description = "Removes MicrosoftWindows.Client.WebExperience (Widgets package) and disables TaskbarDa/AllowNewsAndInterests where permitted by Windows 11."
    },
    @{
        id          = "tweak-ad-id"
        name        = "Disable Windows Advertising ID & Tailored Experiences"
        category    = "Privacy & Telemetry"
        applied     = [bool]$adIdOff
        recommended = $true
        description = "Revokes your cross-app Windows Advertising tracking ID and disables diagnostic-based personalized ads."
    },
    @{
        id          = "tweak-bg-apps"
        name        = "Stop Store/UWP Apps from Running in Background Forever"
        category    = "Performance"
        applied     = [bool]$bgAppsOff
        recommended = $true
        description = "Sets GlobalUserDisabled=1 for BackgroundAccessApplications to free RAM and CPU wakeups."
    },
    @{
        id          = "tweak-gamedvr"
        name        = "Disable Background GameDVR Screen Recording"
        category    = "Performance"
        applied     = [bool]$gameDvrOff
        recommended = $true
        description = "Turns off background DVR video buffer recording (GameDVR_Enabled=0) to reduce frame stutter and GPU overhead."
    },
    @{
        id          = "tweak-classic-menu"
        name        = "Restore Classic Full Right-Click Context Menu"
        category    = "UI & Explorer"
        applied     = [bool]$classicMenuOn
        recommended = $true
        description = "Replaces Windows 11's slow, truncated 'Show more options' menu with the instant full classic context menu."
    },
    @{
        id          = "tweak-file-ext"
        name        = "Always Show File Extensions in File Explorer"
        category    = "UI & Explorer"
        applied     = [bool]$showExtOn
        recommended = $true
        description = "Sets HideFileExt=0 so file types (.exe, .bat, .dll) are never hidden."
    },
    @{
        id          = "tweak-hibernation"
        name        = "Disable Hibernation (Prevent Multi-GB hiberfil.sys)"
        category    = "Performance"
        applied     = [bool]$hiberOff
        recommended = $true
        description = "Runs powercfg /h off so Windows doesn't reserve multi-GB $($hw.storage.osMediaType) space for hiberfil.sys."
    }
)
foreach ($tItem in $tweaks) {
    $tItem.recommended = ($profile.recommendedTweakIds -contains $tItem.id)
    $tItem.reason      = if ($profile.reasons.ContainsKey($tItem.id)) { $profile.reasons[$tItem.id] } else { "" }
}

# 7. Calculate Overall PC Health & Optimization Score (0-100)
$recPerfTotal   = @($performance | Where-Object { $_.recommended }).Count
$recPerfApplied = @($performance | Where-Object { $_.recommended -and $_.applied }).Count
$perfScore      = if ($recPerfTotal -gt 0) { ($recPerfApplied / $recPerfTotal) * 45.0 } else { 45.0 }

$recTweakTotal   = @($tweaks | Where-Object { $_.recommended }).Count
$recTweakApplied = @($tweaks | Where-Object { $_.recommended -and $_.applied }).Count
$tweakScore      = if ($recTweakTotal -gt 0) { ($recTweakApplied / $recTweakTotal) * 30.0 } else { 30.0 }

$recEdgeInstalled = @($edgeComponents | Where-Object { $_.recommended -and $_.installed }).Count
$edgeScore        = if ($recEdgeInstalled -eq 0) { 15.0 } else { [Math]::Max(0.0, 15.0 - ($recEdgeInstalled * 3.0)) }

$totalCacheBytes = [int64]0
$recCacheBytes = [int64]0
foreach ($sc in $spaceCategories) {
    $totalCacheBytes += [int64]$sc.size
    if ($sc.recommended) { $recCacheBytes += [int64]$sc.size }
}
$cacheGB    = $recCacheBytes / 1GB
$cacheScore = if ($cacheGB -le 0.25) { 10.0 } elseif ($cacheGB -ge 4.0) { 0.0 } else { [Math]::Max(0.0, 10.0 * (1.0 - ($cacheGB / 4.0))) }

$sysInfo["healthScore"] = [int][Math]::Min(100, [Math]::Max(0, [Math]::Round($perfScore + $tweakScore + $edgeScore + $cacheScore, 0)))

# 8. Live Hardware Health Telemetry & 6-Pillar Subsystem Scores
function Parse-ScanSmiNumber {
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

function Get-ScanGpuTelemetry {
    param($HwGpu)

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
                    $tempVal    = Parse-ScanSmiNumber $parts[1]
                    $gpuLoadVal = Parse-ScanSmiNumber $parts[2]
                    $memCtrlVal = Parse-ScanSmiNumber $parts[3]
                    $vramUsed   = Parse-ScanSmiNumber $parts[4]
                    $vramTotal  = Parse-ScanSmiNumber $parts[5]
                    $powerDraw  = Parse-ScanSmiNumber $parts[6]
                    $powerLimit = Parse-ScanSmiNumber $parts[7]
                    $clockGr    = Parse-ScanSmiNumber $parts[8]
                    $clockMem   = Parse-ScanSmiNumber $parts[9]
                    $fanPct     = Parse-ScanSmiNumber $parts[10]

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

    $fallbackVramMB = if ($HwGpu -and $HwGpu.vramMB -gt 0) { [int]$HwGpu.vramMB } else { $null }
    return @{
        hasLiveSmi    = $false
        name          = if ($HwGpu -and $HwGpu.name) { [string]$HwGpu.name } else { "DirectX GPU" }
        tempC         = $null
        loadPct       = $null
        memCtrlPct    = $null
        vramUsedMB    = $null
        vramTotalMB   = $fallbackVramMB
        powerDrawW    = $null
        powerLimitW   = $null
        clockCoreMHz  = $null
        clockMemMHz   = $null
        fanPct        = $null
        driverVersion = if ($HwGpu -and $HwGpu.driverVersion) { [string]$HwGpu.driverVersion } else { $null }
    }
}

$allProcPerf = @(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -ErrorAction SilentlyContinue)
$perfCpu     = $allProcPerf | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
$perCorePct  = @($allProcPerf | Where-Object { $_.Name -and $_.Name -ne '_Total' } | Sort-Object {
    $n = 0
    if ([int]::TryParse([string]$_.Name, [ref]$n)) { $n } else { 9999 }
}, Name | ForEach-Object {
    [int][Math]::Min(100, [Math]::Max(0, $_.PercentProcessorTime))
})
$perfMem   = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction SilentlyContinue
$perfDisk  = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'" -ErrorAction SilentlyContinue
$netAll    = @(Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue | Where-Object { $_.CurrentBandwidth -gt 0 })
$defenderRunning = [bool]$hw.os.defenderRunning
$rebootPending   = [bool]$hw.os.rebootPending

$startupCount = 0
foreach ($rp in @("HKCU:\Software\Microsoft\Windows\CurrentVersion\Run", "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run")) {
    $runObj = Get-ItemProperty $rp -ErrorAction SilentlyContinue
    if ($runObj) {
        $startupCount += @($runObj.PSObject.Properties | Where-Object { $_.Name -notlike "PS*" }).Count
    }
}

$cpuLoadPct = if ($null -ne $perfCpu -and $null -ne $perfCpu.PercentProcessorTime) {
    [int]$perfCpu.PercentProcessorTime
} elseif ($null -ne $cpu -and $null -ne $cpu.LoadPercentage) {
    [int]$cpu.LoadPercentage
} else {
    0
}
$cpuLoadPct = [Math]::Min(100, [Math]::Max(0, $cpuLoadPct))

$uptimeMinutes = if ($os -and $os.LastBootUpTime) {
    [int][Math]::Max(0, [Math]::Round(((Get-Date) - $os.LastBootUpTime).TotalMinutes, 0))
} else {
    0
}

$ramUsedPct = if ($ramTotalMB -gt 0) {
    [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(($ramUsedMB / $ramTotalMB) * 100, 0)))
} else {
    0
}
$nonPagedPoolMB = if ($perfMem) { [int][Math]::Round($perfMem.PoolNonpagedBytes / 1MB, 0) } else { 0 }

$diskTotalBytes = [int64]$sysInfo.diskTotal
$diskFreeBytes  = [int64]$sysInfo.diskFree
$diskUsedBytes  = [int64]$sysInfo.diskUsed
$diskUsedPct    = if ($diskTotalBytes -gt 0) {
    [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(($diskUsedBytes / $diskTotalBytes) * 100, 0)))
} else {
    0
}
$diskHealthStatus = if ($hw.storage.healthStatus) { [string]$hw.storage.healthStatus } else { "Healthy" }
$diskOpStatus     = if ($diskHealthStatus -eq "Healthy") { "OK" } else { $diskHealthStatus }

$netPerf = $null
if ($hw.network.adapterName -and $netAll.Count -gt 0) {
    $cleanDesc = $hw.network.adapterName -replace '\(', '[' -replace '\)', ']' -replace '[#/\\]', '_'
    $netPerf = $netAll | Where-Object { $_.Name -eq $cleanDesc } | Select-Object -First 1
}
if (-not $netPerf -and $netAll.Count -gt 0) {
    $netPerf = $netAll | Select-Object -First 1
}

$gpuTel = Get-ScanGpuTelemetry -HwGpu $hw.gpu

$perfAppliedMap = @{}
$perfRecMap = @{}
foreach ($pItem in $performance) {
    $perfAppliedMap[$pItem.id] = [bool]$pItem.applied
    $perfRecMap[$pItem.id]     = [bool]$pItem.recommended
}

# Subsystem Scores (0..100 each)
$cpuScore = 100
if ($cpuLoadPct -ge 85) { $cpuScore -= 20 } elseif ($cpuLoadPct -ge 70) { $cpuScore -= 10 }
if ($perfRecMap["perf-powerplan"] -and -not $powerPlanPerf) { $cpuScore -= 15 }
foreach ($id in @("perf-throttling", "perf-win32prio", "perf-timer", "perf-network-nagle", "perf-mouse-raw")) {
    if ($perfRecMap[$id] -and -not $perfAppliedMap[$id]) { $cpuScore -= 4 }
}
$cpuScore = [int][Math]::Min(100, [Math]::Max(0, $cpuScore))

$gpuScore = 100
if ($null -ne $gpuTel.tempC) {
    if ($gpuTel.tempC -ge 88) { $gpuScore -= 35 }
    elseif ($gpuTel.tempC -ge 80) { $gpuScore -= 18 }
    elseif ($gpuTel.tempC -ge 72) { $gpuScore -= 8 }
}
if ($null -ne $gpuTel.vramTotalMB -and $gpuTel.vramTotalMB -gt 0 -and $null -ne $gpuTel.vramUsedMB) {
    $vramRatio = $gpuTel.vramUsedMB / [double]$gpuTel.vramTotalMB
    if ($vramRatio -ge 0.90) { $gpuScore -= 15 }
    elseif ($vramRatio -ge 0.80) { $gpuScore -= 8 }
}
foreach ($id in @("perf-hags", "perf-gpu-prio", "perf-transparency")) {
    if ($perfRecMap[$id] -and -not $perfAppliedMap[$id]) { $gpuScore -= 8 }
}
$gpuScore = [int][Math]::Min(100, [Math]::Max(0, $gpuScore))

$memScore = 100
if ($ramUsedPct -ge 92) { $memScore -= 35 }
elseif ($ramUsedPct -ge 85) { $memScore -= 22 }
elseif ($ramUsedPct -ge 75) { $memScore -= 12 }
elseif ($ramUsedPct -ge 65) { $memScore -= 5 }
if ($nonPagedPoolMB -gt 1024) { $memScore -= 12 }
foreach ($id in @("perf-svchost", "perf-ndu", "perf-sysmain", "perf-startup-edge", "perf-startup-bloat")) {
    if ($perfRecMap[$id] -and -not $perfAppliedMap[$id]) { $memScore -= 5 }
}
$memScore = [int][Math]::Min(100, [Math]::Max(0, $memScore))

$storScore = 100
if (-not [string]::IsNullOrWhiteSpace($diskHealthStatus) -and $diskHealthStatus -ne "Healthy") {
    $storScore -= 45
}
if ($diskUsedPct -ge 95) { $storScore -= 35 }
elseif ($diskUsedPct -ge 90) { $storScore -= 22 }
elseif ($diskUsedPct -ge 80) { $storScore -= 12 }
elseif ($diskUsedPct -ge 70) { $storScore -= 5 }
if ($perfRecMap["perf-ntfs"] -and -not $perfAppliedMap["perf-ntfs"]) { $storScore -= 8 }
if ($cacheGB -gt 2.0) { $storScore -= 8 } elseif ($cacheGB -gt 0.5) { $storScore -= 4 }
$storScore = [int][Math]::Min(100, [Math]::Max(0, $storScore))

$cleanScore = 100
$cleanScore -= [Math]::Min(60, ($recEdgeInstalled * 12))
$recBloatInstalled = @($bloatItems | Where-Object { $_.recommended -and $_.installed }).Count
$cleanScore -= [Math]::Min(30, ($recBloatInstalled * 5))
if ($startupCount -gt 10) { $cleanScore -= 10 } elseif ($startupCount -gt 6) { $cleanScore -= 5 }
$cleanScore = [int][Math]::Min(100, [Math]::Max(0, $cleanScore))

$privScore = 100
if (-not $defenderRunning) { $privScore -= 25 }
$recTweakUnapplied = @($tweaks | Where-Object { $_.recommended -and -not $_.applied }).Count
$privScore -= [Math]::Min(50, ($recTweakUnapplied * 5))
if ($rebootPending) { $privScore -= 5 }
$privScore = [int][Math]::Min(100, [Math]::Max(0, $privScore))

$overallHealthScore = [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(($cpuScore + $gpuScore + $memScore + $storScore + $cleanScore + $privScore) / 6.0, 0)))

$top5Processes = @($topRamProcs | Select-Object -First 5 | ForEach-Object {
    @{
        name = $_.name
        mb   = $_.mb
    }
})

$healthPayload = @{
    overallScore = $overallHealthScore
    subsystems = @{
        cpu         = $cpuScore
        gpu         = $gpuScore
        memory      = $memScore
        storage     = $storScore
        cleanliness = $cleanScore
        privacy     = $privScore
    }
    cpu = @{
        name          = $hw.cpu.name
        loadPct       = $cpuLoadPct
        perCorePct    = @($perCorePct)
        clockMHz      = if ($cpu) { [int]$cpu.CurrentClockSpeed } else { 0 }
        maxClockMHz   = [int]$hw.cpu.maxClockMHz
        cores         = [int]$hw.cpu.cores
        threads       = [int]$hw.cpu.threads
        processCount  = $allProcs.Count
        uptimeMinutes = $uptimeMinutes
    }
    gpu = $gpuTel
    memory = @{
        totalMB        = $ramTotalMB
        usedMB         = $ramUsedMB
        freeMB         = $ramFreeMB
        usedPct        = $ramUsedPct
        speedMHz       = $ramSpeedMHz
        availableMB    = if ($perfMem) { [int]$perfMem.AvailableMBytes } else { $ramFreeMB }
        cacheMB        = if ($perfMem) { [int][Math]::Round($perfMem.CacheBytes / 1MB, 0) } else { 0 }
        committedMB    = if ($perfMem) { [int][Math]::Round($perfMem.CommittedBytes / 1MB, 0) } else { 0 }
        commitLimitMB  = if ($perfMem) { [int][Math]::Round($perfMem.CommitLimit / 1MB, 0) } else { 0 }
        nonPagedPoolMB = $nonPagedPoolMB
    }
    storage = @{
        osDriveLetter     = $sysDriveLetter
        model             = $diskModel
        healthStatus      = $diskHealthStatus
        operationalStatus = $diskOpStatus
        totalBytes        = $diskTotalBytes
        usedBytes         = $diskUsedBytes
        freeBytes         = $diskFreeBytes
        junkBytes         = $totalCacheBytes
        usedPct           = $diskUsedPct
        activePct         = if ($perfDisk) { [int][Math]::Min(100, [Math]::Max(0, $perfDisk.PercentDiskTime)) } else { 0 }
        readMBps          = if ($perfDisk) { [Math]::Round($perfDisk.DiskReadBytesPersec / 1MB, 2) } else { 0 }
        writeMBps         = if ($perfDisk) { [Math]::Round($perfDisk.DiskWriteBytesPersec / 1MB, 2) } else { 0 }
        drives            = @($hw.storage.drives)
    }
    network = @{
        name           = $hw.network.adapterName
        connectionType = $hw.network.connectionType
        linkSpeed      = $hw.network.linkSpeed
        status         = $hw.network.status
        rxKBps         = if ($netPerf) { [Math]::Round($netPerf.BytesReceivedPersec / 1KB, 1) } else { 0 }
        txKBps         = if ($netPerf) { [Math]::Round($netPerf.BytesSentPersec / 1KB, 1) } else { 0 }
    }
    battery      = $hw.battery
    topProcesses = @($top5Processes)
    os = @{
        defenderRunning = [bool]$defenderRunning
        rebootPending   = [bool]$rebootPending
        startupCount    = $startupCount
        uptimeMinutes   = $uptimeMinutes
        powerPlan       = $powerPlanName
        junkBytes       = $totalCacheBytes
        vbsStatus       = [int]$hw.os.vbsStatus
        vbsLabel        = [string]$hw.os.vbsLabel
    }
}

$result = @{
    timestamp   = (Get-Date).ToString("o")
    system      = $sysInfo
    hardware    = $hw
    profile     = $profile
    health      = $healthPayload
    edge        = @{
        versions     = $edgeVersions
        runningProcs = $edgeRunningProcs
        services     = $edgeServices
        tasks        = $edgeTasks
        locked       = [bool]$edgeLocked
        components   = $edgeComponents
    }
    space       = $spaceCategories
    bloat       = $bloatItems
    performance = $performance
    tweaks      = $tweaks
}

$result | ConvertTo-Json -Compress -Depth 6
