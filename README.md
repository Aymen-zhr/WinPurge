# WinPurge ⚡

**Standalone Windows 10/11 Debloater, Disk Space Cleaner, Microsoft Edge Annihilator & Real-Time Hardware Optimizer.**

[![Windows 10/11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?logo=windows)](https://microsoft.com/windows)
[![Node.js](https://img.shields.io/badge/Node.js-v18+-339933?logo=node.js)](https://nodejs.org)
[![PowerShell](https://img.shields.io/badge/PowerShell-5.1+-5391fe?logo=powershell)](https://microsoft.com/powershell)
[![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE)

WinPurge is a native desktop utility designed to strip away Windows bloatware, permanently eradicate Microsoft Edge and its telemetry residue, reclaim gigabytes of hidden system caches, and tune your hardware (CPU, GPU, RAM, Disk, Network) dynamically based on your exact PC configuration.

---

## 🚀 Key Features

### 1. 🛡️ Adaptive Hardware Profiling (`engine/profile.ps1`)
* Automatically detects your exact CPU (Intel Core, Ultra, AMD Ryzen, X3D dual-CCD), GPU (NVIDIA RTX/GTX, AMD Radeon, Intel ARC), RAM capacity, storage media (NVMe, SATA SSD, HDD), and chassis (Desktop vs Laptop).
* **Safe AMD Dual-CCD X3D Protection**: Preserves Balanced power plan and driver core-parking on Ryzen 7900X3D, 7950X3D, 9900X3D, and 9950X3D to protect 3D V-Cache cache allocation.
* **Smart RAM SvcHost Splitting**: Scales `SvcHostSplitThresholdInKB` according to physical RAM (16 GB, 32 GB, 64 GB+) to reduce background process overhead while preventing thrashing.
* **SSD/NVMe Storage Optimization**: Safely disables NTFS LastAccess writes and legacy 8.3 short-name creation; adjusts SysMain only on solid-state drives.

### 2. ⚡ Real-Time 1Hz Telemetry & Health Engine (`engine/live-daemon.ps1`)
* Warm `.NET` PerformanceCounter + NIC bytes delta + DriveInfo loop streaming 1Hz live metrics in 11–18 ms.
* Multi-vendor GPU engine: Direct `nvidia-smi` telemetry with automatic fallback to Windows PDH GPU Engine counters (`GPU Engine`, `Dedicated Usage`).
* **Non-English Locale Safe**: Resolves counter names dynamically via `pdh.dll` index mappings (`Perflib\009`), supporting all non-English Windows language packs.
* Real-time 60-second interactive SVG sparklines with hover crosshairs, per-core CPU load matrix, top memory hogs, drive gauges, and 6-pillar radar health score.

### 3. 🔪 Deep Microsoft Edge Annihilator
* Completely nukes Edge Browser, EdgeCore runtime, EdgeUpdate services (`edgeupdate`, `edgeupdatem`, `MicrosoftEdgeElevationService`), scheduled tasks, and local user data.
* Applies registry locks (`DoNotUpdateToEdgeWithChromium = 1`) so Windows Update never re-downloads or restores Edge.
* Optional scorched-earth **WebView2 Runtime** purger with process tree termination and `PendingFileRenameOperations` / `MoveFileEx(MOVEFILE_DELAY_UNTIL_REBOOT)` for kernel-locked DLLs.

### 4. 🧹 Deep Disk Space & Cache Reclamation
* Deep cleaning for User Temp, Windows Temp, SoftwareDistribution Download cache, Delivery Optimization, DirectX shader caches, NVIDIA/AMD/Intel GPU shader caches, crash dumps, and Recycle Bin.
* **Symlink / Junction Protection**: Validates `[System.IO.FileAttributes]::ReparsePoint` before file removal; never recurses into directory links or junctions.
* **File-by-file resilient traversal**: Locked in-use files never abort deleting remaining unlocked sibling files.

### 5. 🛡️ System Safety & 1-Click Revert Defaults
* **Automatic System Restore Point**: Automatically creates a Windows System Restore Point (`WinPurge Pre-Debloat`) before applying changes.
* **Pre-Change Snapshot**: Saves exact pre-change registry values, types, and service states to `.jobs/backup_<jobId>.json`.
* **1-Click Restore**: `engine/revert.ps1` cleanly reverses all applied optimizations back to Windows default state.

---

## 🖥️ Running WinPurge

### Option 1: Standalone Launcher (Recommended)
Double-click **`WinPurge.exe`** or **`Launch-WinPurge.bat`**.
* Auto-prompts for Administrator privileges (UAC).
* Starts the local backend engine silently.
* Launches an isolated desktop application window with its own isolated profile (`--user-data-dir`).

### Option 2: CLI / Developer Mode
```bash
# Start server and open interface
npm start
```

---

## 🏗️ Architecture

```
deb/
├── WinPurge.exe           # Standalone elevated C# launcher executable
├── WinPurgeLauncher.cs    # Launcher source with UAC elevation & isolated runtime
├── WinPurge.ico           # Application icon resource
├── Launch-WinPurge.bat    # Convenient batch launch script
├── server.js              # Node.js backend: SSE hub, CSRF/token auth, job manager
├── package.json           # Project manifest
├── engine/
│   ├── scan.ps1           # Full system scanner & hardware inspection
│   ├── profile.ps1        # Universal adaptive hardware profile builder
│   ├── execute.ps1        # Debloat, cleaning & optimization execution engine
│   ├── revert.ps1         # Complete 1-click restore engine
│   ├── flush-ram.ps1      # Working set memory washer & parasite cleaner
│   ├── live-daemon.ps1    # 1Hz high-frequency telemetry daemon
│   └── telemetry.ps1      # Snapshot hardware telemetry provider
└── public/
    ├── index.html         # Modern Web Guidance desktop interface
    ├── styles.css         # Clean dark/light theme, hairline cards, responsive grid
    ├── app.js             # Real-time state manager & in-place DOM patcher
    └── logo.png           # High-resolution WinPurge shield emblem
```

---

## 🔒 Security & Privacy

* **Localhost Loopback Only**: The backend strictly binds to `127.0.0.1:17420` and rejects foreign host headers (DNS rebinding protection).
* **CSRF Token Header**: All mutating operations (`/api/execute`, `/api/best-config`, `/api/revert`, `/api/flush-ram`) require an in-memory session token (`X-WinPurge-Token`) verified with timing-safe comparison.
* **No Telemetry / No Tracking**: WinPurge sends zero external analytics, pings, or telemetry.

---

## 📄 License

MIT License. Free to use, modify, and distribute.
