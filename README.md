# WinPurge

**Pure native Windows 10/11 desktop debloater, disk cleaner, Microsoft Edge remover, and real-time hardware optimizer built with Rust (`Slint` 1.18 Fluent + `FemtoVG` + `lucide-slint`) and PowerShell.**

WinPurge compiles to a single standalone executable (`WinPurge.exe`) with **zero WebView2, zero `WebView2Loader.dll`, zero browser/Chromium, and zero Node/React runtime**. Because WinPurge no longer depends on WebView2, even the Edge WebView2 shared runtime (~1.12 GB) is unlocked and removable from inside the app.

---

## Features

### 1. Adaptive Hardware Profiling (`engine/profile.ps1`)
- Detects CPU vendor/architecture (Intel Core/Ultra, AMD Ryzen, X3D dual-CCD), GPU (NVIDIA, AMD, Intel), RAM capacity/speed, OS drive media (NVMe, SATA SSD, HDD), active NIC type (Ethernet vs Wi-Fi), and chassis form factor (Desktop vs Laptop, avoiding USB-UPS desktop false positives).
- **AMD Dual-CCD X3D protection**: Preserves Balanced power plan and core parking on `7900X3D`, `7950X3D`, `9900X3D`, and `9950X3D`.
- **Smart `svchost.exe` split threshold**: Scales `SvcHostSplitThresholdInKB` to installed RAM for systems with 8 GB+ RAM.
- **Storage & network-aware defaults**: Keeps `SysMain` on HDDs, skips Nagle overrides on Wi-Fi, and keeps desktop acrylic blur enabled on high-RAM discrete GPU systems.

### 2. Real-Time 1 Hz Telemetry (`engine/live-daemon.ps1` + Rust)
- Streams 1 Hz `.NET` PerformanceCounter, NIC throughput, storage, and process metrics directly over an in-process Rust channel to native Slint SVG area charts (`CPU`, `Memory`, `Disk`, `Network`, `GPU`, and `Battery`).
- Uses `nvidia-smi.exe` streaming in Rust for NVIDIA GPUs with automatic fallback to Windows PDH GPU Engine counters for AMD/Intel GPUs.
- Locale-independent counter resolution via `PdhLookupPerfNameByIndex` and `Perflib\009`.

### 3. Microsoft Edge, WebView2 & Bloatware Removal (`engine/execute.ps1`)
- Removes Edge browser binaries, `EdgeCore`, `EdgeUpdate` services/tasks (scoped strictly to `MicrosoftEdge*` / `\Microsoft\Edge*`), and local user data.
- **WebView2 unlocked**: The native binary sets `WINPURGE_HOST_WEBVIEW2=0` and `hostedInWebView2: false`, so `edge-webview2` can be selected and removed (note: other desktop apps such as Xbox, Widgets, Office add-ins, or Discord login helpers may rely on it).
- Verifies actual removal results (including `-AllUsers` and provisioned packages when elevated) before reporting success.

### 4. Disk Cache Cleaner
- Cleans DirectX/GPU shader caches, Recycle Bin (all ready fixed drives), Windows Update downloads (automatically restarting any stopped Update services in `finally`), package manager caches, temp directories, crash dumps, Explorer thumbnails, and Prefetch/Delivery Optimization.
- Refuses to recurse into symlinks/junctions (`FileAttributes::ReparsePoint`).
- Marks `C:\Windows\Logs` / `Panther` (`space-logs`) as optional (`Advanced`) so servicing/upgrade diagnostics are not cleared by default.

### 5. Safety & Reversibility (`engine/revert.ps1`)
- Optional Windows System Restore Point (`WinPurge Pre-Debloat`) before applying changes.
- Atomic, incremental pre-change snapshots saved to `%LOCALAPPDATA%\WinPurge\jobs\backup_<jobId>.json` (registry values/types, created ancestor keys, service start types, power plan GUID + AC PCIe ASPM/USB Selective Suspend indexes, hibernation state).
- `engine/revert.ps1` restores backed-up values cleanly and warns on any corrupt/unreadable backup file.

---

## Running & Building

### Run
Launch **`WinPurge.exe`** (or **`Launch-WinPurge.bat`**). Release builds embed a `requireAdministrator` manifest and icon directly via `windres.exe` and open straight into a pure native Windows window.

### Build from Source
```powershell
.\build-native.ps1
```
This runs:
1. `cargo test` in `native/` (all 11 unit tests)
2. `cargo build --release` in `native/` (pure `Slint` + `FemtoVG`, LTO, stripped, MinGW specs workaround)
3. Stages `WinPurge.exe` in the repository root and removes any obsolete `WebView2Loader.dll`.

### Quick Shortcuts
- **`Ctrl+K`**: Open Quick Find across all 71 settings, apps, and pages.
- **Settings**: Switch between Pitch Black, Crimson Red & Ice White/Steel Silver (dark) and Ice White & Crimson (light), export/import `.json` presets (1 MB limit), toggle dry run / restore point / live terminal, and restore Windows defaults.
- **Immediate live startup telemetry**: Hardware KPI plates (`CPU`, `Memory`, `Disk I/O`, `GPU`) and the Live Inspector stream live readings within ~1s while `engine/scan.ps1` finishes scanning.

---

## Architecture

```text
deb/
├── WinPurge.exe              # Built standalone pure native executable (gitignored)
├── Launch-WinPurge.bat       # Convenience launcher for WinPurge.exe
├── build-native.ps1          # One-command test, release build & staging script
├── native/                   # Pure native Rust + Slint desktop app
│   ├── Cargo.toml            # slint 1.18, lucide-slint, rfd, serde_json, windows-sys
│   ├── build.rs              # Compiles Slint Fluent UI + Lucide, embeds icon.ico & manifest
│   ├── assets/               # App icon (icon.ico / icon.png)
│   ├── ui/                   # Windows 11 Fluent 2 UI (Settings / Winhance style)
│   │   ├── theme.slint       # Mica charcoal/light tokens, Segoe UI & Crimson accent
│   │   ├── components.slint  # WinNavItem, SettingsToggleRow, WinhanceItemRow, Fluent controls
│   │   ├── views.slint       # Home, Live Sensors, Modules & Settings
│   │   ├── dialogs.slint     # Quick Find, Review, Activity Log & Restore Defaults dialogs
│   │   └── main.slint        # NavigationView shell, content pane & staging action bar
│   └── src/
│       ├── main.rs           # Slint entry point & Rust bridge to backend/catalog
│       ├── backend.rs        # PowerShell runner, nvidia-smi, job log streaming, elevation
│       └── catalog.rs        # 71-entry catalog, presets, scoring, quick find
└── engine/                   # PowerShell execution & telemetry engine
    ├── scan.ps1              # System, bloat, cache & optimization scanner
    ├── profile.ps1           # Hardware intelligence & adaptive profile builder
    ├── execute.ps1           # Atomic-backup execution engine
    ├── revert.ps1            # Snapshot-aware restore defaults engine
    ├── live-daemon.ps1       # 1 Hz telemetry streamer
    ├── flush-ram.ps1         # Working set trimmer & idle parasite cleaner
    ├── job-launcher.ps1      # Env-driven allowlisted job launcher
    └── restore-webview2.ps1  # Authenticode-verified WebView2 repair helper
```

---

## Security & Privacy

- **Zero network telemetry**: No analytics, update checks, or external calls during normal operation. (`engine/restore-webview2.ps1` only runs if manually invoked to repair WebView2 and verifies Microsoft's Authenticode signature before executing.)
- **No `Invoke-Expression`**: All PowerShell invocations use `-NoProfile -ExecutionPolicy Bypass -File` with environment variables and allowlisted engine scripts.
- **No embedded browser**: Zero WebView2, Chromium, IPC web server, or HTTP listener.

---

- **UI Design**: Windows 11 Fluent 2 design language (embedded OFL `Geist` & `Geist Mono` static fonts, Mica charcoal/light surfaces, native `DWMWA_SYSTEMBACKDROP_TYPE` titlebar, smooth Fluent motion, restrained Crimson accent).

## License

MIT License.
