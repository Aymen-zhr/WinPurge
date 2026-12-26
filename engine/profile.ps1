# WinPurge - Universal Hardware Intelligence & Adaptive Profile Engine (engine/profile.ps1)
# Dot-sourceable module exporting:
#   - Get-WinPurgeHardwareSnapshot
#   - Build-WinPurgeAdaptiveProfile

function Get-WinPurgeHardwareSnapshot {
    [CmdletBinding()]
    param()

    function ConvertTo-ShortCpuName([string]$RawName) {
        if ([string]::IsNullOrWhiteSpace($RawName)) { return "x64 Processor" }
        $s = ($RawName -replace '\s+', ' ').Trim()
        $s = $s -replace '\(R\)|\(TM\)|\(C\)', ''
        $s = $s -replace '^\d+(?:st|nd|rd|th)\s+Gen\s+', ''
        $s = $s -replace '^Intel\s+Core\s+(?=(?:i\d|m\d))', ''
        $s = $s -replace '^Intel\s+', ''
        $s = $s -replace '^AMD\s+', ''
        $s = $s -replace '\s+with\s+Radeon.*$', ''
        $s = $s -replace '\s+CPU\s+@.*$', ''
        $s = $s -replace '\s+@\s+[\d.]+\s*[GM]Hz.*$', ''
        $s = $s -replace '\s+\d+-Core\s+Processor$', ''
        $s = $s -replace '\s+Processor$', ''
        $s = ($s -replace '\s+', ' ').Trim()
        if ([string]::IsNullOrWhiteSpace($s)) { return ($RawName -replace '\s+', ' ').Trim() }
        return $s
    }

    function ConvertTo-ShortGpuName([string]$RawName) {
        if ([string]::IsNullOrWhiteSpace($RawName)) { return "DirectX GPU" }
        $s = ($RawName -replace '\s+', ' ').Trim()
        $s = $s -replace '\(R\)|\(TM\)|\(C\)', ''
        $s = $s -replace '^NVIDIA\s+GeForce\s+', ''
        $s = $s -replace '^NVIDIA\s+', ''
        $s = $s -replace '^AMD\s+Radeon\s+(?=RX\b|Pro\b|VII\b)', ''
        $s = $s -replace '^AMD\s+', ''
        $s = $s -replace '^Intel\s+', ''
        $s = $s -replace '\s+Laptop\s+GPU$', ' Laptop'
        $s = $s -replace '\s+Graphics$', ''
        $s = ($s -replace '\s+', ' ').Trim()
        if ([string]::IsNullOrWhiteSpace($s)) { return ($RawName -replace '\s+', ' ').Trim() }
        return $s
    }

    function Format-BoardName($BoardObj, $CompSysObj) {
        $mfg = ""
        $prod = ""
        if ($null -ne $BoardObj) {
            if ($BoardObj.Manufacturer) { $mfg = $BoardObj.Manufacturer.Trim() }
            if ($BoardObj.Product) { $prod = $BoardObj.Product.Trim() }
        }
        $mfgMap = @(
            @{ Pattern = 'Micro-Star'; Label = 'MSI' },
            @{ Pattern = 'ASUSTeK'; Label = 'ASUS' },
            @{ Pattern = 'Gigabyte'; Label = 'Gigabyte' },
            @{ Pattern = 'ASRock'; Label = 'ASRock' },
            @{ Pattern = 'Hewlett-Packard|^HP$'; Label = 'HP' },
            @{ Pattern = 'Dell'; Label = 'Dell' },
            @{ Pattern = 'LENOVO'; Label = 'Lenovo' },
            @{ Pattern = 'Acer'; Label = 'Acer' },
            @{ Pattern = 'EVGA'; Label = 'EVGA' },
            @{ Pattern = 'BIOSTAR'; Label = 'BIOSTAR' }
        )
        foreach ($m in $mfgMap) {
            if ($mfg -match $m.Pattern) {
                $mfg = $m.Label
                break
            }
        }
        if ($prod -match 'To be filled|Default string|O\.E\.M\.|Not Applicable') { $prod = "" }
        if ($mfg -match 'To be filled|Default string|O\.E\.M\.|Not Applicable') { $mfg = "" }

        if ([string]::IsNullOrWhiteSpace($prod) -and $null -ne $CompSysObj) {
            if ($CompSysObj.Manufacturer -and $CompSysObj.Manufacturer -notmatch 'To be filled|O\.E\.M\.') {
                $mfg = $CompSysObj.Manufacturer.Trim()
                foreach ($m in $mfgMap) {
                    if ($mfg -match $m.Pattern) { $mfg = $m.Label; break }
                }
            }
            if ($CompSysObj.Model -and $CompSysObj.Model -notmatch 'To be filled|O\.E\.M\.|System Product Name') {
                $prod = $CompSysObj.Model.Trim()
            }
        }

        if ($mfg -and $prod) {
            if ($prod.StartsWith($mfg, [System.StringComparison]::OrdinalIgnoreCase)) {
                return $prod
            }
            return "$mfg $prod".Trim()
        }
        if ($prod) { return $prod }
        if ($mfg) { return "$mfg Motherboard" }
        return "System Motherboard"
    }

    function Resolve-MediaType($PhysDiskObj) {
        if ($null -eq $PhysDiskObj) { return "HDD" }
        $mt = 0
        $bt = 0
        $spindle = $null
        $fn = ""
        if ($null -ne $PhysDiskObj.MediaType) { $mt = [int]$PhysDiskObj.MediaType }
        if ($null -ne $PhysDiskObj.BusType) { $bt = [int]$PhysDiskObj.BusType }
        if ($null -ne $PhysDiskObj.SpindleSpeed) { $spindle = [int]$PhysDiskObj.SpindleSpeed }
        if ($PhysDiskObj.FriendlyName) { $fn = [string]$PhysDiskObj.FriendlyName }

        if ($mt -eq 3) { return "HDD" }
        if ($mt -eq 4 -or $mt -eq 5) { return "SSD" }
        if ($bt -eq 17) { return "SSD" }
        if ($null -ne $spindle -and $spindle -gt 0) { return "HDD" }
        if ($fn -match '\bSSD\b|\bNVMe\b|Solid\s*State|M\.2|\bOptane\b') { return "SSD" }
        return "HDD"
    }

    function Resolve-BusType([int]$BusCode) {
        switch ($BusCode) {
            17 { return "NVMe" }
            11 { return "SATA" }
            7  { return "USB" }
            8  { return "RAID" }
            3  { return "ATA" }
            9  { return "iSCSI" }
            10 { return "SAS" }
            14 { return "Virtual" }
            15 { return "FileBackedVirtual" }
            default { return "Storage" }
        }
    }

    function Resolve-HealthStatus([int]$HealthCode) {
        switch ($HealthCode) {
            0 { return "Healthy" }
            1 { return "Warning" }
            2 { return "Unhealthy" }
            default { return "Healthy" }
        }
    }

    function Get-RegistryGpuVramBytes([string]$GpuName) {
        $best = [int64]0
        try {
            $classKey = "HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"
            $subKeys = @(Get-ChildItem -Path $classKey -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\d+$' })
            foreach ($sk in $subKeys) {
                $props = Get-ItemProperty -Path $sk.PSPath -ErrorAction SilentlyContinue
                if ($null -eq $props) { continue }
                $desc = [string]$props.DriverDesc
                if ([string]::IsNullOrWhiteSpace($desc)) { continue }
                if ($desc.Trim() -ne $GpuName.Trim() -and $desc -notlike "*$($GpuName.Trim())*") { continue }
                $rawMem = $props."HardwareInformation.qwMemorySize"
                if ($null -ne $rawMem) {
                    $bytes = [int64]0
                    if ($rawMem -is [byte[]] -and $rawMem.Length -ge 8) {
                        $bytes = [int64][BitConverter]::ToUInt64($rawMem, 0)
                    } elseif ($rawMem -is [byte[]] -and $rawMem.Length -ge 4) {
                        $bytes = [int64][BitConverter]::ToUInt32($rawMem, 0)
                    } else {
                        try {
                            if ($rawMem -is [int] -and $rawMem -lt 0) {
                                $bytes = [int64][BitConverter]::ToUInt32([BitConverter]::GetBytes($rawMem), 0)
                            } else {
                                $bytes = [int64]$rawMem
                            }
                        } catch { $bytes = [int64]0 }
                    }
                    if ($bytes -gt $best) { $best = $bytes }
                }
            }
        } catch {}
        return $best
    }

    # --- 1. Form Factor & Battery ---
    $compSys = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue | Select-Object -First 1
    $enclosures = @(Get-CimInstance Win32_SystemEnclosure -ErrorAction SilentlyContinue)
    $batteries = @(Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue)

    $laptopChassis = @(8, 9, 10, 11, 14, 30, 31, 32)
    $desktopChassis = @(3, 4, 5, 6, 7, 13, 15, 16)
    $chassisIsLaptop = $false
    $chassisIsDesktop = $false
    foreach ($enc in $enclosures) {
        if ($null -ne $enc.ChassisTypes) {
            foreach ($ct in @($enc.ChassisTypes)) {
                $ctInt = [int]$ct
                if ($laptopChassis -contains $ctInt) {
                    $chassisIsLaptop = $true
                    break
                }
                if ($desktopChassis -contains $ctInt) {
                    $chassisIsDesktop = $true
                }
            }
        }
        if ($chassisIsLaptop) { break }
    }

    $hasBattery = [bool]($batteries.Count -gt 0)
    $pcTypeIsMobile = ($null -ne $compSys -and [int]$compSys.PCSystemType -eq 2)
    $isLaptop = $pcTypeIsMobile -or $chassisIsLaptop -or ($hasBattery -and (-not $chassisIsDesktop))
    $formFactor = if ($isLaptop) { "Laptop" } else { "Desktop" }

    $batteryInfo = $null
    if ($hasBattery) {
        $bat = $batteries[0]
        $batCode = if ($null -ne $bat.BatteryStatus) { [int]$bat.BatteryStatus } else { 0 }
        $isCharging = [bool]($batCode -eq 2 -or $batCode -eq 6 -or $batCode -eq 7 -or $batCode -eq 8 -or $batCode -eq 9)
        $batStatusLabel = switch ($batCode) {
            1 { "Discharging" }
            2 { "AC Power" }
            3 { "Fully Charged" }
            4 { "Low" }
            5 { "Critical" }
            6 { "Charging" }
            7 { "Charging (High)" }
            8 { "Charging (Low)" }
            9 { "Charging (Critical)" }
            default { "Unknown" }
        }
        $batPct = if ($null -ne $bat.EstimatedChargeRemaining) {
            [int][Math]::Min(100, [Math]::Max(0, [int]$bat.EstimatedChargeRemaining))
        } else { 0 }
        $estMins = $null
        if ($null -ne $bat.EstimatedRunTime -and [int64]$bat.EstimatedRunTime -gt 0 -and [int64]$bat.EstimatedRunTime -lt 100000) {
            $estMins = [int]$bat.EstimatedRunTime
        }
        $batteryInfo = @{
            pct           = $batPct
            charging      = $isCharging
            status        = $batStatusLabel
            estimatedMins = $estMins
        }
    }

    # --- 2. Motherboard ---
    $boardObj = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
    $boardName = Format-BoardName $boardObj $compSys

    # --- 3. OS & Security ---
    $osObj = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue | Select-Object -First 1
    $osName = if ($osObj -and $osObj.Caption) { ($osObj.Caption -replace '\s+', ' ').Trim() } else { "Microsoft Windows" }
    $osBuild = if ($osObj -and $osObj.BuildNumber) { [int]$osObj.BuildNumber } else { 0 }
    $isWin11 = [bool]($osBuild -ge 22000)
    $isWin11_24H2 = [bool]($osBuild -ge 26100)

    $vbsStatus = 0
    try {
        $dg = Get-CimInstance -Namespace "root\Microsoft\Windows\DeviceGuard" -ClassName "Win32_DeviceGuard" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $dg -and $null -ne $dg.VirtualizationBasedSecurityStatus) {
            $vbsStatus = [int]$dg.VirtualizationBasedSecurityStatus
        }
    } catch { $vbsStatus = 0 }
    $vbsLabel = switch ($vbsStatus) {
        0 { "Off" }
        1 { "Enabled" }
        2 { "Running" }
        default { "Off" }
    }

    $defSvc = Get-Service -Name "WinDefend" -ErrorAction SilentlyContinue
    $defenderRunning = [bool]($null -ne $defSvc -and $defSvc.Status -eq "Running")
    $rebootPending = [bool]((Test-Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending" -ErrorAction SilentlyContinue) -or
                            (Test-Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired" -ErrorAction SilentlyContinue))

    $osInfo = @{
        name            = $osName
        build           = $osBuild
        isWin11         = $isWin11
        isWin11_24H2    = $isWin11_24H2
        vbsStatus       = $vbsStatus
        vbsLabel        = $vbsLabel
        defenderRunning = $defenderRunning
        rebootPending   = $rebootPending
    }

    # --- 4. CPU ---
    $cpuObj = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    $cpuRawName = if ($cpuObj -and $cpuObj.Name) { ($cpuObj.Name -replace '\s+', ' ').Trim() } else { "x64 Processor" }
    $cpuMfg = if ($cpuObj -and $cpuObj.Manufacturer) { [string]$cpuObj.Manufacturer } else { "" }
    $cpuVendor = if ($cpuRawName -match 'Intel' -or $cpuMfg -match 'GenuineIntel') {
        "Intel"
    } elseif ($cpuRawName -match 'AMD|Ryzen|Threadripper|EPYC|Athlon' -or $cpuMfg -match 'AuthenticAMD') {
        "AMD"
    } else {
        "Other"
    }
    $cpuCores = if ($cpuObj -and $cpuObj.NumberOfCores) { [int]$cpuObj.NumberOfCores } else { [int][Environment]::ProcessorCount }
    $cpuThreads = if ($cpuObj -and $cpuObj.NumberOfLogicalProcessors) { [int]$cpuObj.NumberOfLogicalProcessors } else { $cpuCores }
    $cpuMaxMHz = if ($cpuObj -and $cpuObj.MaxClockSpeed) { [int]$cpuObj.MaxClockSpeed } else { 0 }
    $cpuIsX3D = [bool]($cpuRawName -match 'X3D')
    $cpuIsDualCcdX3D = [bool]($cpuRawName -match '(7900X3D|7950X3D|9900X3D|9950X3D)')
    $cpuIsHybrid = [bool]($cpuVendor -eq 'Intel' -and (($cpuCores -gt 0 -and $cpuThreads -lt ($cpuCores * 2)) -or $cpuRawName -match 'Core\(TM\)\s+Ultra'))
    $cpuShort = ConvertTo-ShortCpuName $cpuRawName

    $cpuInfo = @{
        name          = $cpuRawName
        shortName     = $cpuShort
        vendor        = $cpuVendor
        cores         = $cpuCores
        threads       = $cpuThreads
        maxClockMHz   = $cpuMaxMHz
        isX3D         = $cpuIsX3D
        isDualCcdX3D  = $cpuIsDualCcdX3D
        isHybrid      = $cpuIsHybrid
    }

    # --- 5. GPU (Discrete-first selection) ---
    $rawGpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue)
    $excludedGpuRx = 'Microsoft Basic|Basic Display|Basic Render|Virtual|Parsec|Indirect|Remote|Mirage|Citrix|LuminonCore|Oculus|Spacedesk|IddSample'
    $filteredGpus = @($rawGpus | Where-Object { $_.Name -and $_.Name -notmatch $excludedGpuRx })
    if ($filteredGpus.Count -eq 0) {
        $filteredGpus = @($rawGpus | Where-Object { $_.Name -and $_.Name -notlike "*Basic*" })
    }
    if ($filteredGpus.Count -eq 0 -and $rawGpus.Count -gt 0) {
        $filteredGpus = @($rawGpus[0])
    }

    $hagsOsSupported = ($isWin11 -or $osBuild -ge 19041)
    $parsedGpus = @()
    foreach ($g in $filteredGpus) {
        $gName = ($g.Name -replace '\s+', ' ').Trim()
        $gVendor = if ($gName -match 'NVIDIA|GeForce|Quadro|RTX|GTX|Tesla') {
            "NVIDIA"
        } elseif ($gName -match 'AMD|Radeon|ATI') {
            "AMD"
        } elseif ($gName -match 'Intel|Arc|UHD|Iris|HD Graphics') {
            "Intel"
        } else {
            "Other"
        }

        $gDiscrete = $false
        if ($gVendor -eq "NVIDIA") {
            $gDiscrete = $true
        } elseif ($gVendor -eq "AMD") {
            if ($gName -match '\bRX\b|Radeon\s+Pro|Radeon\s+VII|\bR9\b|\bR7\b|\bXT\b' -and $gName -notmatch 'Radeon\(TM\)\s+Graphics|Radeon\s+Graphics|Vega\s+\d+\s+Graphics|\b[678]\d0M\b') {
                $gDiscrete = $true
            }
        } elseif ($gVendor -eq "Intel") {
            if ($gName -match '\bArc\b.*\b[AB]\d{3}') {
                $gDiscrete = $true
            }
        }

        $gHags = $false
        if ($hagsOsSupported) {
            if ($gVendor -eq "NVIDIA" -and $gName -match 'RTX\s*[2345]\d{3}|GTX\s*16\d{2}|RTX\s*A\d+|Quadro\s*RTX') {
                $gHags = $true
            } elseif ($gVendor -eq "AMD" -and $gName -match 'RX\s*[56789]\d{3}') {
                $gHags = $true
            } elseif ($gVendor -eq "Intel" -and $gName -match '\bArc\b') {
                $gHags = $true
            }
        }

        $adapterRamBytes = if ($null -ne $g.AdapterRAM -and [int64]$g.AdapterRAM -gt 0) { [int64]$g.AdapterRAM } else { [int64]0 }
        $regRamBytes = Get-RegistryGpuVramBytes $gName
        $vramBytes = if ($regRamBytes -gt $adapterRamBytes) { $regRamBytes } else { $adapterRamBytes }
        $vramMB = if ($vramBytes -gt 0) { [int][Math]::Round($vramBytes / 1MB, 0) } else { 0 }

        $refreshHz = if ($null -ne $g.CurrentRefreshRate -and [int]$g.CurrentRefreshRate -gt 0) { [int]$g.CurrentRefreshRate } else { $null }
        $drvVer = if ($g.DriverVersion) { [string]$g.DriverVersion } else { "" }

        $parsedGpus += @{
            name          = $gName
            shortName     = (ConvertTo-ShortGpuName $gName)
            vendor        = $gVendor
            isDiscrete    = [bool]$gDiscrete
            supportsHags  = [bool]$gHags
            vramMB        = $vramMB
            driverVersion = $drvVer
            refreshHz     = $refreshHz
        }
    }

    $sortedGpus = @($parsedGpus | Sort-Object -Property @{ Expression = { if ($_.isDiscrete) { 1 } else { 0 } }; Descending = $true }, @{ Expression = { $_.vramMB }; Descending = $true })
    $primaryGpu = if ($sortedGpus.Count -gt 0) {
        $sortedGpus[0]
    } else {
        @{
            name          = "DirectX GPU"
            shortName     = "DirectX GPU"
            vendor        = "Other"
            isDiscrete    = $false
            supportsHags  = $false
            vramMB        = 0
            driverVersion = ""
            refreshHz     = $null
        }
    }

    $gpuInfo = @{
        name          = $primaryGpu.name
        shortName     = $primaryGpu.shortName
        vendor        = $primaryGpu.vendor
        isDiscrete    = [bool]$primaryGpu.isDiscrete
        supportsHags  = [bool]$primaryGpu.supportsHags
        vramMB        = [int]$primaryGpu.vramMB
        driverVersion = $primaryGpu.driverVersion
        refreshHz     = $primaryGpu.refreshHz
        allGpus       = @($sortedGpus)
    }

    # --- 6. RAM ---
    $ramSticks = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction SilentlyContinue)
    $stickCount = $ramSticks.Count
    $osTotalBytes = if ($osObj -and $osObj.TotalVisibleMemorySize) { [int64]$osObj.TotalVisibleMemorySize * 1024 } else { [int64]0 }
    $stickBytesSum = [int64]0
    $ramSpeedMHz = 0
    $smbiosType = 0
    $perStickGBs = @()

    foreach ($st in $ramSticks) {
        if ($null -ne $st.Capacity -and [int64]$st.Capacity -gt 0) {
            $cap = [int64]$st.Capacity
            $stickBytesSum += $cap
            $perStickGBs += [int][Math]::Round($cap / 1GB, 0)
        }
        if ($ramSpeedMHz -eq 0) {
            if ($null -ne $st.ConfiguredClockSpeed -and [int]$st.ConfiguredClockSpeed -gt 0) {
                $ramSpeedMHz = [int]$st.ConfiguredClockSpeed
            } elseif ($null -ne $st.Speed -and [int]$st.Speed -gt 0) {
                $ramSpeedMHz = [int]$st.Speed
            }
        }
        if ($smbiosType -eq 0 -and $null -ne $st.SMBIOSMemoryType -and [int]$st.SMBIOSMemoryType -gt 0) {
            $smbiosType = [int]$st.SMBIOSMemoryType
        }
    }

    $ramTotalMB = if ($osObj -and $osObj.TotalVisibleMemorySize) {
        [int][Math]::Round($osObj.TotalVisibleMemorySize / 1024.0, 0)
    } elseif ($stickBytesSum -gt 0) {
        [int][Math]::Round($stickBytesSum / 1MB, 0)
    } else {
        0
    }

    $ramTotalGB = if ($stickBytesSum -gt 0) {
        [int][Math]::Round($stickBytesSum / 1GB, 0)
    } elseif ($osTotalBytes -gt 0) {
        [int][Math]::Round($osTotalBytes / 1GB, 0)
    } else {
        0
    }

    $ddrType = switch ($smbiosType) {
        24 { "DDR3" }
        26 { "DDR4" }
        30 { "LPDDR4" }
        34 { "DDR5" }
        35 { "LPDDR5" }
        default { "RAM" }
    }

    $speedSuffix = if ($ramSpeedMHz -gt 0) { "-$ramSpeedMHz" } else { "" }
    if ($stickCount -gt 0 -and $perStickGBs.Count -gt 0) {
        $uniqueSizes = @($perStickGBs | Select-Object -Unique)
        if ($uniqueSizes.Count -eq 1) {
            $configLabel = "$ramTotalGB GB (${stickCount}x$($uniqueSizes[0]) GB) ${ddrType}${speedSuffix}".Trim()
        } else {
            $configLabel = "$ramTotalGB GB ($stickCount sticks) ${ddrType}${speedSuffix}".Trim()
        }
    } else {
        $configLabel = "$ramTotalGB GB ${ddrType}${speedSuffix}".Trim()
    }

    $ramInfo = @{
        totalMB     = $ramTotalMB
        totalGB     = $ramTotalGB
        sticks      = $stickCount
        speedMHz    = $ramSpeedMHz
        ddrType     = $ddrType
        configLabel = $configLabel
    }

    # --- 7. Storage ---
    $physDisks = @(Get-CimInstance -Namespace "root/Microsoft/Windows/Storage" -ClassName "MSFT_PhysicalDisk" -ErrorAction SilentlyContinue)
    $partitions = @(Get-CimInstance -Namespace "root/Microsoft/Windows/Storage" -ClassName "MSFT_Partition" -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter })
    $logicalDisks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue | Sort-Object DeviceID)

    $physByDevId = @{}
    foreach ($pd in $physDisks) {
        if ($null -ne $pd.DeviceId) {
            $physByDevId[[string]$pd.DeviceId] = $pd
        }
    }

    $diskNumByLetter = @{}
    foreach ($pt in $partitions) {
        $dl = ([string]$pt.DriveLetter).Trim()
        if ($dl.Length -eq 1 -and $null -ne $pt.DiskNumber) {
            $diskNumByLetter["${dl}:".ToUpperInvariant()] = [string]$pt.DiskNumber
        }
    }

    $sysDrive = if ($env:SystemDrive) { $env:SystemDrive.Trim().ToUpperInvariant() } else { "C:" }
    $drivesList = @()
    $osDriveModel = "System Storage Drive"
    $osMediaType = "HDD"
    $osBusType = "Storage"
    $osHealthStatus = "Healthy"
    $osMatched = $false

    foreach ($ld in $logicalDisks) {
        $letter = ([string]$ld.DeviceID).Trim().ToUpperInvariant()
        $label = if ($ld.VolumeName) { $ld.VolumeName.Trim() } else { "Local Disk" }
        $totalB = if ($null -ne $ld.Size) { [int64]$ld.Size } else { [int64]0 }
        $freeB = if ($null -ne $ld.FreeSpace) { [int64]$ld.FreeSpace } else { [int64]0 }
        $usedB = [int64][Math]::Max([int64]0, [int64]($totalB - $freeB))
        $usedPct = if ($totalB -gt 0) { [int][Math]::Min(100, [Math]::Max(0, [Math]::Round(([double]$usedB / [double]$totalB) * 100, 0))) } else { 0 }

        $pd = $null
        if ($diskNumByLetter.ContainsKey($letter)) {
            $dNum = $diskNumByLetter[$letter]
            if ($physByDevId.ContainsKey($dNum)) {
                $pd = $physByDevId[$dNum]
            }
        }
        if ($null -eq $pd -and $physDisks.Count -gt 0 -and $letter -eq $sysDrive) {
            $pd = $physDisks[0]
        }

        $dMedia = Resolve-MediaType $pd
        $dBus = if ($null -ne $pd -and $null -ne $pd.BusType) { Resolve-BusType ([int]$pd.BusType) } else { "Storage" }
        $dHealth = if ($null -ne $pd -and $null -ne $pd.HealthStatus) { Resolve-HealthStatus ([int]$pd.HealthStatus) } else { "Healthy" }
        $dModel = if ($null -ne $pd -and $pd.FriendlyName) { $pd.FriendlyName.Trim() } else { $label }

        $drivesList += @{
            letter       = $letter
            label        = $label
            totalBytes   = $totalB
            freeBytes    = $freeB
            usedBytes    = $usedB
            usedPct      = $usedPct
            mediaType    = $dMedia
            busType      = $dBus
            healthStatus = $dHealth
        }

        if ($letter -eq $sysDrive) {
            $osDriveModel = $dModel
            $osMediaType = $dMedia
            $osBusType = $dBus
            $osHealthStatus = $dHealth
            $osMatched = $true
        }
    }

    if (-not $osMatched -and $physDisks.Count -gt 0) {
        $pd0 = $physDisks[0]
        $osDriveModel = if ($pd0.FriendlyName) { $pd0.FriendlyName.Trim() } else { "System Storage Drive" }
        $osMediaType = Resolve-MediaType $pd0
        $osBusType = if ($null -ne $pd0.BusType) { Resolve-BusType ([int]$pd0.BusType) } else { "Storage" }
        $osHealthStatus = if ($null -ne $pd0.HealthStatus) { Resolve-HealthStatus ([int]$pd0.HealthStatus) } else { "Healthy" }
    }

    $storageInfo = @{
        osDriveModel = $osDriveModel
        osMediaType  = $osMediaType
        osBusType    = $osBusType
        healthStatus = $osHealthStatus
        drives       = @($drivesList)
    }

    # --- 8. Network ---
    $virtNicRx = 'Virtual|Hyper-V|Bluetooth|TAP|TUN|WireGuard|ZeroTier|Tailscale|VMware|VirtualBox|Loopback|Npcap|WAN Miniport'
    $wifiRx = 'Wi-Fi|Wireless|802\.11|WLAN|Centrino'
    $wmiNics = @(Get-CimInstance Win32_NetworkAdapter -Filter "NetConnectionStatus=2 AND PhysicalAdapter=True" -ErrorAction SilentlyContinue | Where-Object { $_.Name -and $_.Name -notmatch $virtNicRx })

    $selectedNicName = "Network Adapter"
    $selectedConnType = "Ethernet"
    $selectedSpeedMbps = 0
    $selectedStatus = "Disconnected"

    if ($wmiNics.Count -gt 0) {
        $scoredNics = @($wmiNics | ForEach-Object {
            $nName = if ($_.Name) { $_.Name.Trim() } else { "Network Adapter" }
            $nConnId = if ($_.NetConnectionID) { $_.NetConnectionID.Trim() } else { "" }
            $isWifi = ($nName -match $wifiRx) -or ($nConnId -match $wifiRx)
            $spdBps = if ($null -ne $_.Speed -and [int64]$_.Speed -gt 0 -and [int64]$_.Speed -lt 1000000000000) { [int64]$_.Speed } else { [int64]0 }
            @{
                name      = $nName
                connType  = if ($isWifi) { "Wi-Fi" } else { "Ethernet" }
                speedMbps = if ($spdBps -gt 0) { [int][Math]::Round($spdBps / 1000000.0, 0) } else { 0 }
                priority  = if ($isWifi) { 0 } else { 1 }
            }
        } | Sort-Object -Property @{ Expression = { $_.priority }; Descending = $true }, @{ Expression = { $_.speedMbps }; Descending = $true })

        $topNic = $scoredNics[0]
        $selectedNicName = $topNic.name
        $selectedConnType = $topNic.connType
        $selectedSpeedMbps = [int]$topNic.speedMbps
        $selectedStatus = "Up"
    } else {
        $psNics = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceDescription -notmatch $virtNicRx })
        if ($psNics.Count -gt 0) {
            $scoredPs = @($psNics | ForEach-Object {
                $nName = if ($_.InterfaceDescription) { $_.InterfaceDescription.Trim() } else { $_.Name }
                $isWifi = ($nName -match $wifiRx) -or ($_.Name -match $wifiRx)
                $bps = if ($null -ne $_.TransmitLinkSpeed -and [int64]$_.TransmitLinkSpeed -gt 0) { [int64]$_.TransmitLinkSpeed } else { [int64]0 }
                @{
                    name      = $nName
                    connType  = if ($isWifi) { "Wi-Fi" } else { "Ethernet" }
                    speedMbps = if ($bps -gt 0) { [int][Math]::Round($bps / 1000000.0, 0) } else { 0 }
                    priority  = if ($isWifi) { 0 } else { 1 }
                }
            } | Sort-Object -Property @{ Expression = { $_.priority }; Descending = $true }, @{ Expression = { $_.speedMbps }; Descending = $true })

            $topNic = $scoredPs[0]
            $selectedNicName = $topNic.name
            $selectedConnType = $topNic.connType
            $selectedSpeedMbps = [int]$topNic.speedMbps
            $selectedStatus = "Up"
        }
    }

    $linkSpeedStr = if ($selectedSpeedMbps -ge 1000) {
        $gbps = $selectedSpeedMbps / 1000.0
        if ([Math]::Abs($gbps - [Math]::Round($gbps, 0)) -lt 0.05) {
            "$([int][Math]::Round($gbps, 0)) Gbps"
        } else {
            "$([Math]::Round($gbps, 1)) Gbps"
        }
    } elseif ($selectedSpeedMbps -gt 0) {
        "$selectedSpeedMbps Mbps"
    } else {
        "--"
    }

    $networkInfo = @{
        adapterName    = $selectedNicName
        connectionType = $selectedConnType
        linkSpeed      = $linkSpeedStr
        speedMbps      = $selectedSpeedMbps
        status         = $selectedStatus
    }

    # --- 9. Detected Tray Bloat in HKCU Run ---
    $bloatAllowlist = @(
        "RobloxPlayerBeta",
        "Free Download Manager",
        "OneDrive",
        "Teams",
        "ms-teams",
        "CCXProcess",
        "AdobeGCInvoker-1.0",
        "EpicGamesLauncher",
        "Spotify",
        "Skype",
        "Cortana",
        "BingWallpaperApp",
        "Opera Browser Assistant",
        "CCleaner Smart Cleaning"
    )
    $detectedTrayBloat = @()
    $runProps = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -ErrorAction SilentlyContinue
    if ($null -ne $runProps) {
        foreach ($prop in $runProps.PSObject.Properties) {
            if ($prop.Name -in $bloatAllowlist) {
                $detectedTrayBloat += [string]$prop.Name
            }
        }
    }

    return @{
        formFactor        = $formFactor
        hasBattery        = [bool]$hasBattery
        battery           = $batteryInfo
        boardName         = $boardName
        cpu               = $cpuInfo
        gpu               = $gpuInfo
        ram               = $ramInfo
        storage           = $storageInfo
        network           = $networkInfo
        os                = $osInfo
        detectedTrayBloat = @($detectedTrayBloat)
    }
}

function Build-WinPurgeAdaptiveProfile {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        $Hardware
    )

    # Pure helper: zero WMI/registry calls inside this function.
    $formFactor = if ($Hardware.formFactor) { [string]$Hardware.formFactor } else { "Desktop" }
    $isLaptop = ($formFactor -eq "Laptop")

    $cpuObj = $Hardware.cpu
    $cpuShort = if ($cpuObj -and $cpuObj.shortName) { [string]$cpuObj.shortName } elseif ($cpuObj -and $cpuObj.name) { [string]$cpuObj.name } else { "CPU" }
    $cpuVendor = if ($cpuObj -and $cpuObj.vendor) { [string]$cpuObj.vendor } else { "Other" }
    $cpuIsX3D = [bool]($cpuObj -and $cpuObj.isX3D)
    $cpuRawNameStr = if ($cpuObj -and $cpuObj.name) { [string]$cpuObj.name } else { $cpuShort }
    $cpuIsDualCcdX3D = [bool](($cpuObj -and $cpuObj.isDualCcdX3D) -or ($cpuRawNameStr -match '(7900X3D|7950X3D|9900X3D|9950X3D)') -or ($cpuShort -match '(7900X3D|7950X3D|9900X3D|9950X3D)'))
    $cpuIsHybrid = [bool]($cpuObj -and $cpuObj.isHybrid)

    $gpuObj = $Hardware.gpu
    $gpuShort = if ($gpuObj -and $gpuObj.shortName) { [string]$gpuObj.shortName } elseif ($gpuObj -and $gpuObj.name) { [string]$gpuObj.name } else { "GPU" }
    $gpuVendor = if ($gpuObj -and $gpuObj.vendor) { [string]$gpuObj.vendor } else { "Other" }
    $gpuDiscrete = [bool]($gpuObj -and $gpuObj.isDiscrete)
    $gpuSupportsHags = [bool]($gpuObj -and $gpuObj.supportsHags)

    $ramObj = $Hardware.ram
    $totalGB = if ($ramObj -and $null -ne $ramObj.totalGB -and [int]$ramObj.totalGB -gt 0) {
        [int]$ramObj.totalGB
    } elseif ($ramObj -and $null -ne $ramObj.totalMB -and [int]$ramObj.totalMB -gt 0) {
        [int][Math]::Round([int]$ramObj.totalMB / 1024.0, 0)
    } else {
        16
    }
    $ramDdr = if ($ramObj -and $ramObj.ddrType) { [string]$ramObj.ddrType } else { "RAM" }
    $ramSpeed = if ($ramObj -and $ramObj.speedMHz) { [int]$ramObj.speedMHz } else { 0 }
    $ramSpeedPart = if ($ramSpeed -gt 0) { "-$ramSpeed" } else { "" }
    $ramLabel = if ($ramObj -and $ramObj.configLabel) {
        [string]$ramObj.configLabel
    } else {
        "$totalGB GB ${ramDdr}${ramSpeedPart}"
    }

    $storObj = $Hardware.storage
    $osMediaType = if ($storObj -and $storObj.osMediaType) { [string]$storObj.osMediaType } else { "SSD" }
    $osBusType = if ($storObj -and $storObj.osBusType) { [string]$storObj.osBusType } else { "SATA" }
    $osDriveModel = if ($storObj -and $storObj.osDriveModel) { [string]$storObj.osDriveModel } else { "Primary Drive" }

    $netObj = $Hardware.network
    $connType = if ($netObj -and $netObj.connectionType) { [string]$netObj.connectionType } else { "Ethernet" }
    $nicName = if ($netObj -and $netObj.adapterName) { [string]$netObj.adapterName } else { $connType }
    $linkSpeed = if ($netObj -and $netObj.linkSpeed) { [string]$netObj.linkSpeed } else { "" }

    $osObj = $Hardware.os
    $isWin11 = if ($osObj -and $null -ne $osObj.isWin11) { [bool]$osObj.isWin11 } elseif ($osObj -and $null -ne $osObj.build) { [int]$osObj.build -ge 22000 } else { $true }
    $isWin11_24H2 = if ($osObj -and $null -ne $osObj.isWin11_24H2) { [bool]$osObj.isWin11_24H2 } elseif ($osObj -and $null -ne $osObj.build) { [int]$osObj.build -ge 26100 } else { $false }

    $startupBloatNames = if ($null -ne $Hardware.detectedTrayBloat) { @($Hardware.detectedTrayBloat) } else { @() }

    # --- Adaptive Rules ---
    $powerPlanMode = if ($isLaptop -or $cpuIsDualCcdX3D) { "ac-balanced" } else { "ultimate" }
    $svcHostSplitKB = if ($totalGB -ge 8) {
        [int][Math]::Min(134217728, $totalGB * 1024 * 1024)
    } else {
        3670016
    }

    $recSvchost = ($totalGB -ge 8)
    $recSysMain = ($osMediaType -ne "HDD")
    $recNagle = ($connType -eq "Ethernet")
    $recPowerPlan = ((-not $isLaptop) -and (-not $cpuIsDualCcdX3D))
    $recTimer = ((-not $isLaptop) -and $isWin11)
    $recHags = $gpuSupportsHags
    $recTransparency = (($totalGB -le 16) -or (-not $gpuDiscrete))
    $recHibernation = (-not $isLaptop)

    $recommendedPerfIds = @()
    if ($recHags)         { $recommendedPerfIds += "perf-hags" }
    $recommendedPerfIds += "perf-gpu-prio"
    if ($recTransparency) { $recommendedPerfIds += "perf-transparency" }
    if ($recSvchost)      { $recommendedPerfIds += "perf-svchost" }
    $recommendedPerfIds += "perf-ndu"
    if ($recSysMain)      { $recommendedPerfIds += "perf-sysmain" }
    $recommendedPerfIds += "perf-startup-edge"
    $recommendedPerfIds += "perf-startup-bloat"
    if ($recPowerPlan)    { $recommendedPerfIds += "perf-powerplan" }
    $recommendedPerfIds += "perf-throttling"
    $recommendedPerfIds += "perf-win32prio"
    if ($recTimer)        { $recommendedPerfIds += "perf-timer" }
    $recommendedPerfIds += "perf-ntfs"
    if ($recNagle)        { $recommendedPerfIds += "perf-network-nagle" }
    $recommendedPerfIds += "perf-mouse-raw"

    $recommendedTweakIds = @(
        "tweak-copilot",
        "tweak-recall",
        "tweak-telemetry",
        "tweak-bing-start",
        "tweak-consumer-ads",
        "tweak-widgets",
        "tweak-ad-id",
        "tweak-bg-apps",
        "tweak-gamedvr",
        "tweak-classic-menu",
        "tweak-file-ext"
    )
    if ($recHibernation) { $recommendedTweakIds += "tweak-hibernation" }

    # --- Profile Identity ---
    if ($totalGB -lt 8) {
        $profileId = "low-ram-safe"
        $profileName = "Low-RAM Safe Optimization Profile (${totalGB} GB)"
        $profileTagline = "Preserves Windows svchost isolation while clearing memory leaks and background bloat for ${totalGB} GB RAM."
    } elseif ($osMediaType -eq "HDD") {
        $profileId = "legacy-hdd-safe"
        $profileName = "HDD-Safe Low-Overhead Profile"
        $profileTagline = "Keeps SysMain read caching active for your mechanical HDD while optimizing $cpuShort responsiveness and privacy."
    } elseif ($isLaptop) {
        if ($gpuDiscrete) {
            $profileId = "laptop-performance"
            $profileName = "Laptop Performance & Battery-Safe Profile ($gpuShort)"
            $profileTagline = "Tuned for $cpuShort + $gpuShort on mobile power: boosts GPU/thread priority without sacrificing battery sleep or hibernation."
        } else {
            $profileId = "laptop-efficiency"
            $profileName = "Laptop Balanced Efficiency Profile"
            $profileTagline = "Maximizes responsiveness and memory headroom for $cpuShort + $gpuShort while preserving battery C-states and sleep."
        }
    } else {
        if ($gpuDiscrete) {
            $profileId = "desktop-gaming"
            $profileName = "Desktop Gaming / $gpuShort Profile"
            $profileTagline = "Ultra-low latency & peak frame pacing tuned for $cpuShort, $gpuShort, $ramLabel, and $osBusType $osMediaType."
        } else {
            $profileId = "desktop-workstation"
            $profileName = "Desktop Workstation Efficiency Profile"
            $profileTagline = "Clean desktop responsiveness and memory tuning for $cpuShort, $ramLabel, and $osBusType $osMediaType."
        }
    }

    # --- Badges ---
    $netBadge = if ($linkSpeed -and $linkSpeed -ne "--") { "$connType $linkSpeed" } else { $connType }
    $gpuBadge = if ($gpuVendor -ne "Other" -and $gpuShort -notmatch "^$gpuVendor") { "$gpuVendor $gpuShort" } else { $gpuShort }
    $badges = @(
        $formFactor,
        $cpuShort,
        $gpuBadge,
        $ramLabel,
        "$osMediaType ($osBusType)",
        $netBadge
    )

    # --- Decisions Summary ---
    $decisions = @(
        @{
            area   = "Power Plan"
            choice = if ($cpuIsDualCcdX3D) {
                "Balanced (Dual-CCD 3D V-Cache Safe)"
            } elseif ($powerPlanMode -eq "ultimate") {
                "Ultimate Performance (Desktop AC)"
            } else {
                "Balanced + AC Link Tuning (Battery Safe)"
            }
            reason = if ($cpuIsDualCcdX3D) {
                "AMD dual-CCD X3D CPU ($cpuShort) detected: keeps Windows Balanced active so the AMD 3D V-Cache driver core parking steers games onto the V-Cache CCD."
            } elseif ($powerPlanMode -eq "ultimate") {
                "Desktop power delivery lets $cpuShort sustain peak boost clocks with zero core parking."
            } else {
                "Laptop battery detected: preserves Balanced DC power savings while disabling PCIe/USB suspend on AC."
            }
        },
        @{
            area   = "Memory Split"
            choice = if ($recSvchost) { "Merge svchost.exe ($totalGB GB = $svcHostSplitKB KB)" } else { "Keep Default 3.5 GB Split (3670016 KB)" }
            reason = if ($recSvchost) {
                "$totalGB GB RAM comfortably supports merging 80+ background services into fewer svchost.exe containers."
            } else {
                "Under 8 GB RAM detected: keeping Windows service isolation prevents a single service crash from affecting others."
            }
        },
        @{
            area   = "Storage Caching"
            choice = if ($recSysMain) { "Disable SysMain + Tune NTFS ($osMediaType)" } else { "Keep SysMain On (HDD Cache) + Tune NTFS" }
            reason = if ($recSysMain) {
                "Your OS drive ($osDriveModel) is an $osBusType $osMediaType, so Superfetch preloading adds unnecessary background I/O."
            } else {
                "Mechanical HDD ($osDriveModel) benefits from SysMain/Superfetch sequential read caching."
            }
        },
        @{
            area   = "Network TCP"
            choice = if ($recNagle) { "Disable Nagle's Algorithm (Ethernet)" } else { "Keep Default Wi-Fi TCP Framing" }
            reason = if ($recNagle) {
                "Wired $connType ($nicName) benefits from immediate TCP packet dispatch with zero 200ms ACK coalescing."
            } else {
                "Active connection is $connType ($nicName): disabling Nagle over wireless links can worsen packet loss and air-time jitter."
            }
        },
        @{
            area   = "GPU Scheduling"
            choice = if ($recHags) { "Enable HAGS + MMCSS High ($gpuShort)" } else { "MMCSS High Priority Only (Keep HAGS Default)" }
            reason = if ($recHags) {
                "$gpuShort supports Hardware-Accelerated GPU Scheduling on Windows $(if ($isWin11) { '11' } else { '10' }) for lower render latency."
            } else {
                "$gpuShort does not benefit from or support HAGS on this OS build; keeping default WDDM scheduling avoids instability."
            }
        },
        @{
            area   = "Hibernation"
            choice = if ($recHibernation) { "Disable hiberfil.sys (Reclaim Disk Space)" } else { "Keep Hibernation Enabled (Laptop Sleep)" }
            reason = if ($recHibernation) {
                "Desktop system does not rely on battery-critical hibernation, reclaiming multi-GB capacity on $osDriveModel."
            } else {
                "Laptop battery present: keeping hiberfil.sys protects critical-battery hibernation and Modern Standby."
            }
        }
    )

    # --- Per-Item Tailored Reasons ---
    $bloatDescList = if ($startupBloatNames.Count -gt 0) { ($startupBloatNames -join ", ") } else { "non-essential tray updaters" }
    $cpuExtraNote = if ($cpuIsHybrid) { " (hybrid P/E-core scheduling aware)" } elseif ($cpuIsX3D) { " (3D V-Cache latency friendly)" } else { "" }

    $reasons = @{
        "perf-hags"          = if ($recHags) { "Recommended for $gpuShort on Windows $(if ($isWin11) { '11' } else { '10' }) to offload VRAM scheduling from $cpuShort and lower render queue latency." } else { "Optional/Skipped: $gpuShort does not require or support Hardware-Accelerated GPU Scheduling on this system." }
        "perf-mpo"           = "Optional troubleshooting toggle only: keep Multi-Plane Overlay enabled on modern $gpuShort drivers for lower-latency borderless flip unless you see flicker."
        "perf-gpu-prio"      = "Recommended for $gpuShort to raise MMCSS Games GPU Priority (8) and thread scheduling above background apps."
        "perf-transparency"  = if ($recTransparency) { "Recommended to stop Desktop Window Manager (dwm.exe) from spending $gpuShort shaders and $ramDdr bandwidth on acrylic blur." } else { "Optional on high-RAM discrete systems: disables DWM blur overhead for minimal extra headroom." }
        "perf-fso"           = "Optional legacy toggle: keeping Fullscreen Optimizations enabled on Windows $(if ($isWin11_24H2) { '11 24H2' } elseif ($isWin11) { '11' } else { '10' }) preserves Flip-Model latency and VRR/G-Sync."
        "perf-svchost"       = if ($recSvchost) { "Recommended for $totalGB GB RAM: raises SvcHostSplitThresholdInKB to $svcHostSplitKB KB to merge 80+ split service processes." } else { "Skipped on ${totalGB} GB RAM: retains default 3.5 GB service isolation threshold for system stability." }
        "perf-ndu"           = "Recommended for all Windows builds to stop the Ndu.sys network meter driver from leaking non-paged pool memory over long uptimes."
        "perf-sysmain"       = if ($recSysMain) { "Recommended for your $osBusType $osMediaType ($osDriveModel): SSD random reads make Superfetch RAM preloading redundant." } else { "Skipped on HDD ($osDriveModel): keeps SysMain enabled so mechanical drive app launches stay cached." }
        "perf-startup-edge"  = "Recommended on $ramLabel to stop Edge and Chromium background pre-launchers from claiming RAM at login."
        "perf-startup-bloat" = if ($startupBloatNames.Count -gt 0) { "Recommended: detected $bloatDescList in HKCU\Run auto-starting silently in your RAM." } else { "Recommended hygiene check: clears known tray updaters from HKCU\Run when present." }
        "perf-wsearch"       = "Optional power-user toggle: keeps Windows Search indexed unless you prefer zero background disk indexing."
        "perf-powerplan"     = if ($cpuIsDualCcdX3D) { "Skipped on Dual-CCD X3D ($cpuShort): keeps Balanced power plan active to protect AMD 3D V-Cache driver core parking between cache and frequency CCDs." } elseif ($recPowerPlan) { "Recommended on Desktop ($cpuShort): unlocks Ultimate Performance and prevents core parking during load spikes$cpuExtraNote." } else { "Optional on Laptop: keeps Balanced power plan intact while tuning AC-only PCIe/USB savings when plugged in." }
        "perf-throttling"    = "Recommended for $cpuShort and $nicName to lower MMCSS background reserve from 20% to 10% and disable network multimedia throttling."
        "perf-win32prio"     = "Recommended for $cpuShort$cpuExtraNote to prioritize active foreground windows and games with short variable quanta (0x26)."
        "perf-timer"         = if ($recTimer) { "Recommended on Windows 11 Desktop ($cpuShort): keeps high-resolution 0.5ms timer requests honored for consistent frame pacing." } else { "Optional on $(if ($isLaptop) { 'Laptop (preserves deeper CPU C-states for battery life)' } else { 'Windows 10 (not required)' })." }
        "perf-ntfs"          = "Recommended for $osDriveModel ($osMediaType) to eliminate unnecessary LastAccess metadata writes and legacy 8.3 short-name generation."
        "perf-network-nagle" = if ($recNagle) { "Recommended on wired Ethernet ($nicName): disables TCP ACK bundling for lower online game ping." } else { "Skipped on $connType ($nicName): keeping Nagle enabled avoids wireless retransmission overhead." }
        "perf-mouse-raw"     = "Recommended for 1:1 mouse precision without Windows Enhance Pointer Precision acceleration."

        "tweak-copilot"      = "Recommended to disable Copilot background web wrappers and reclaim taskbar/RAM overhead."
        "tweak-recall"       = "Recommended to disable Windows AI Recall snapshots and background screen indexing."
        "tweak-telemetry"    = "Recommended to turn off DiagTrack diagnostics and background telemetry uploads on $cpuShort."
        "tweak-bing-start"   = "Recommended so Start Menu search stays 100% local and instant without web queries."
        "tweak-consumer-ads" = "Recommended to stop Windows from silently installing promoted Store apps and Start ads."
        "tweak-widgets"      = "Recommended to kill the MSN Widgets WebView2 feed process running silently in RAM."
        "tweak-ad-id"        = "Recommended to revoke cross-app Windows advertising tracking and tailored diagnostic prompts."
        "tweak-bg-apps"      = "Recommended on $ramLabel to block idle Store/UWP apps from waking CPU cores and consuming RAM."
        "tweak-gamedvr"      = "Recommended for $gpuShort to stop background GameDVR video encoding from causing frame-time spikes."
        "tweak-classic-menu" = "Recommended on Windows 11 to restore the instant full classic right-click menu."
        "tweak-file-ext"     = "Recommended security & productivity default so real file extensions (.exe, .bat) are always visible."
        "tweak-hibernation"  = if ($recHibernation) { "Recommended on Desktop to remove multi-GB hiberfil.sys from $osDriveModel." } else { "Skipped on Laptop: keeps hibernation intact so low-battery sleep and lid-close resume safely." }
    }

    return @{
        id                  = $profileId
        name                = $profileName
        tagline             = $profileTagline
        badges              = @($badges)
        decisions           = @($decisions)
        params              = @{
            svcHostSplitKB    = $svcHostSplitKB
            powerPlanMode     = $powerPlanMode
            gpuVendor         = $gpuVendor
            startupBloatNames = @($startupBloatNames)
            hwLabels          = @{
                cpuShort = $cpuShort
                gpuShort = $gpuShort
                ramLabel = $ramLabel
                diskName = $osDriveModel
                nicName  = $nicName
            }
        }
        recommendedPerfIds  = @($recommendedPerfIds)
        recommendedTweakIds = @($recommendedTweakIds)
        reasons             = $reasons
    }
}
