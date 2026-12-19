# WinPurge UI Redesign — Crimson Blood & Pitch Black Command Cockpit

**Date:** 2026-12-19  
**Target Scope:** `public/index.html`, `public/styles.css`, `public/app.js`, `public/logo.png`, `public/favicon.ico`, `WinPurge.ico`, and recompilation of `WinPurge.exe` (via `WinPurgeLauncher.cs`, no backend `engine/` or API contract changes).

---

## 1. Intent & Why

The user requested a **better, cleaner UI** styled around **Crimson Blood and Pitch Black**, executed via a GSD phased workflow using `modern-web-guidance` and available plugins/skills.

Baseline visual inspection at `1280x860` (`http://127.0.0.1:17420`) and full source inspection revealed concrete structural and visual defects that hurt clarity and polish:
1. **Color & Brand Mismatch**: Blue-slate dark surfaces (`#0f1115`, `#181b21`), teal accents (`#2dd4bf`), and a cyan shield emblem (`logo.png`) do not fit a pitch-black and crimson-blood cockpit.
2. **Cramped Overview Slot 4 & Conflicting Scores**: `.metric-cell-dual` stacks two separate bars (`Space to Free` and `PC Score`) in column 4 while columns 1–3 hold single metrics. Meanwhile, Overview shows `sys.healthScore` (optimization %) while the sidebar badge and PC Health gauge show `health.overallScore` (live hardware + system health %), creating two conflicting percentages on screen at once.
3. **Radar Label Clipping**: `patchRadarChart()` draws inside `viewBox="0 0 260 230"` (`cx=130, labelR=92`), causing the top-left `"Privacy 100%"` label to clip past `x = 0` as `"rivacy 100%"`.
4. **Orphan CPU Threads Matrix**: `renderPerCoreMatrix()` uses auto-fill tracks that place 10 threads on row 1 and leave 2 orphan threads (`T10`, `T11`) on row 2 next to 8 empty slots.
5. **Stacked Headers & Duplicated Row Copy on Performance**: Three stacked banners/bars push setting rows down the viewport, `"15 recommended"` wraps onto an orphan line, and each toggle row displays two near-identical multi-line paragraphs (gray description + green profile rationale repeating the same point).
6. **Ellipsis Truncations & Dead Whitespace**: Memory (`"161 processes · 50% u..."`), Storage (`"SanDisk X400 M.2 2280 2..."`), Network (`"Intel(R) Ethernet Co..."`), Sidebar (`RAM`/`SSD` labels tight against values), and full-width Network chart card (45% dead box on the right) all degrade visual restraint.
7. **Accessibility & Guidance Gaps**: Interactive borders use 11% `currentColor` (~1.2:1 contrast on pitch black vs WCAG 1.4.11 >= 3:1), disabled crimson danger buttons are dim on dark cards, `scrollbar-width: thin` narrows scrollbar targets, and root `<meta name="color-scheme">` lacks an instant pre-paint script to prevent FOUC when dark pitch-black is default.

---

## 2. Goals, Non-Goals & Anti-Goals

- **Goals**:
  - True Pitch Black (`#000000`) + Crimson Blood (`#c8102e` / `#dc143c` / `#ff4d63`) default theme, plus a crisp high-contrast Light mode (`#fafafa` + `#9f1239`) toggleable via `#btnThemeToggle`.
  - Clean, airy Command Cockpit hierarchy: zero clipped labels, zero redundant prose paragraphs, symmetrical metric & thread grids, subtle SVG gradient area charts, matching crimson shield icon/binary.
  - Strict WCAG 2.1 AA contrast (`>= 4.5:1` body text & button labels, `>= 3.0:1` interactive component borders, focus outlines, scrollbar thumbs, and data strokes).
- **Non-Goals**:
  - Changing backend scanning/execution behavior in `engine/*.ps1` or changing API routes in `server.js`.
  - Adding third-party CSS frameworks, icon fonts, or external JS charting libraries.
- **Anti-Goals**:
  - No neon glow slop, pulsing rainbow borders, oversized glassmorphism blur stacks, or decorative fake badges. Keep sharp obsidian matte precision and intentional crimson highlights.
  - Breaking any DOM IDs or 1Hz SSE in-place patching stability (`renderHealthTab` must keep mutating nodes in place).

---

## 3. Architecture & Exact Design Decisions

### A. Verified Color Token Architecture (`public/styles.css` & `public/index.html`)
- **Theme Initialization (FOUC-free)**: Keep `<meta name="color-scheme" content="dark light" />` with a tiny synchronous inline `<script>` right after it setting `document.documentElement.dataset.theme` (`'light'` only if explicitly saved in `localStorage['winpurge-theme']`, otherwise `'dark'`) and reflecting it in CSS via `:root:has(> head > meta[name="color-scheme"][content="dark"])` / `light` + `[data-theme]` overrides. Default = `dark` (Pitch Black + Crimson Blood).
- **Dark Theme Tokens (Pitch Black + Crimson Blood)**:
  - `--bg-canvas: #000000` (main viewport void)
  - `--bg-sidebar: #050507` (navigation rail)
  - `--bg-surface: #0a0a0d` (panel / setting group / chart card)
  - `--bg-hover: #120e10` (row / item hover)
  - `--bg-subtle: #181316` (pill, progress track, badge fill)
  - `--bg-log: #030304` (SVG chart backing, execution log)
  - `--text-primary: #f5f2f3` (17.77:1 on `#0a0a0d`)
  - `--text-secondary: #b4adb0` (8.99:1 on `#0a0a0d`)
  - `--text-muted: #8f8488` (5.48:1 on `#0a0a0d`)
  - `--border: #28191d` (structural card/row hairline separator)
  - `--border-control: #7a5a60` (3.26:1 on `#0a0a0d` — used on interactive inputs, search fields, checkboxes/switches, secondary buttons, slider/progress outlines)
  - `--accent: #c8102e` / `--accent-ink: #ffffff` (5.88:1) / `--accent-hover: #dc143c` (4.99:1)
  - `--accent-text: #ff4d63` (6.11:1 on `#0a0a0d`, 6.49:1 on `#000000` — text links, active nav icons, SVG sparklines & radar)
  - `--accent-glow: #e11d48` (4.21:1 non-text accent indicator / SVG gradient base)
  - `--danger: #ff6b7a` (7.19:1) / `--danger-fill: #991b1b` / `--danger-ink: #ffffff`
  - `--success: #4ade80` / `--warning: #fbbf24` (semantic status clarity distinguishable from crimson accent)
  - `--scrollbar-thumb: #756267` / `--scrollbar-track: #050507` (`scrollbar-width: auto` for accessible target size per `modern-web-guidance`)
- **Light Theme Tokens (Alabaster + Deep Crimson)**:
  - `--bg-canvas: #fafafa`, `--bg-sidebar: #f2eff0`, `--bg-surface: #ffffff`, `--bg-hover: #f5eff0`, `--bg-subtle: #ebe4e6`, `--bg-log: #f7f5f6`
  - `--text-primary: #0c090a`, `--text-secondary: #473e41`, `--text-muted: #594f52` (7.88:1)
  - `--border: #e0d6d9`, `--border-control: #8c7e82` (3.87:1)
  - `--accent: #9f1239`, `--accent-ink: #ffffff` (8.02:1), `--accent-hover: #881337`, `--accent-text: #9f1239`
  - `--danger: #991b1b`, `--success: #166534`, `--warning: #92400e`

### B. Layout & Component Decluttering Decisions
1. **Container Width & Sidebar Balance**:
   - Raise `.tab-panel` `max-inline-size` from `62rem` to `74rem` so `1280px+` screens breathe naturally.
   - Give `.sys-specs` (`CPU, GPU, RAM, SSD, Board`) clean column spacing (`gap: 0.75rem`) and concise formatted values (`16 GB DDR4-3200` / `SanDisk X400 256GB` via `formatShortModel`) with full strings in `title` so values never collide with labels.
2. **Overview Symmetrical 4-Column Strip + Dedicated Storage Ribbon**:
   - `.metric-strip-4` holds 4 single-metric cells of equal height and density:
     1. `CPU Load` (`#ovCpuVal`, `#ovCpuBar`, `#ovCpuSub`)
     2. `GPU` (`#ovGpuVal`, `#ovGpuBar`, `#ovGpuSub`)
     3. `Memory` (`#ramRatioText`, `#ramBarUsed`, compact `#ramSummarySub` like `161 procs · 50%` beside `Free RAM`)
     4. `PC Health` (`#healthScoreText` unified to `overallHealthScore`, matching `#navBadgeHealth`, `#healthBarScore`, `#healthDetailText` showing `Opt ${optScore}% · ${unappliedRecPerf} ready` + `Charts` link).
   - Directly below `.metric-strip-4`, add a sleek slim **System Drive & Space to Free bar** (`.reclaim-strip`) hosting `#totalReclaimValue`, `#diskBarUsed`, `#diskBarReclaim`, and `#diskSummarySub` horizontally with plenty of room so nothing wraps or truncates.
3. **Performance & Tweaks Copy Hygiene (Builder Ruling — Zero `engine/` Changes)**:
   - Consolidate `.inline-telemetry-bar` and `.perf-profile-note` on `#tab-perf` into a clean slim summary strip where the `N recommended` badge stays right-aligned on the same flex row (never an orphan block below).
   - Eliminate duplicated `description` + `reason` multi-line walls strictly inside `public/app.js` (`renderPerfTab`, `renderTweaksTab`) without modifying `engine/*.ps1`:
     - Show **one** primary `.setting-desc` line per row so every setting stays compact (Title + Badges line, then single crisp line).
     - When `item.recommended` is `true`, render `item.description` as the visible line and attach non-empty `item.reason` via a subtle `data-tooltip` / `Why` info icon button (`aria-label` + native `title` + click-to-toggle inline note) instead of printing a second green paragraph beneath every row.
     - When `item.recommended` is `false` (hardware-skipped or troubleshooting toggle like Dual-CCD X3D, HDD SysMain, Wi-Fi Nagle, MPO, FSO), display `item.reason` as the primary `.setting-reason-inline` warning line (and put `item.description` inside the `Why` info trigger), preserving safety visibility in 2 lines.
   - Keep disabled buttons legible (`opacity: 0.58` with higher-contrast crimson border/text).
4. **PC Health Charts & Visualizations (`public/app.js`, `public/styles.css`)**:
   - **Header**: Concise subtitle (`formatShortHardwareLine`) so it stays on 1 clean line next to controls at `1280x860`.
   - **Radar Chart (`patchRadarChart`)**: Expand `viewBox="0 0 320 244"` (`cx=160, cy=122, maxR=68, labelR=88`) so `"Privacy 100%"` and all 6 axis labels fit comfortably with >= 16 SVG units margin on every side.
   - **Per-Thread CPU Matrix (`renderPerCoreMatrix`)**: Calculate symmetrical column count in JS (`cols = n <= 8 ? n : n <= 12 ? 6 : n <= 16 ? 8 : n <= 24 ? 12 : 16`) and pass via `--core-cols` inline CSS variable so 12 threads render as a crisp **6×2** grid, 16 as **8×2**, 24 as **12×2** with zero orphaned slots.
   - **Interactive 60s SVG Charts (`patchInteractiveChart`)**: Add per-chart `<defs><linearGradient id="grad-${safeId}">` crimson gradient fills (`0.28` -> `0.0`), refined dotted horizontal baseline grid, smooth round-capped primary strokes, and clean hover tooltip positioning.
   - **Network Real-Time Card (`health-chart-card-net`)**: When full width (desktops without battery card), stack the 4-column `chart-meta-grid` (`grid-template-columns: repeat(4, minmax(0, 1fr))`) neatly below the full-width chart instead of leaving an empty 45% right column. Shorten Drive/Adapter display strings cleanly with `title` tooltip.
5. **Crimson Blood & Obsidian Brand Assets**:
   - Generate a crisp minimalist obsidian & blood-crimson geometric shield emblem via `image-generator` -> save to `public/logo.png` (512x512 PNG) and convert to 256x256 PNG-in-ICO at `WinPurge.ico` and `public/favicon.ico`.
   - Recompile `WinPurge.exe` with `csc.exe /win32icon:WinPurge.ico`. (Check `WinPurgeLauncher.cs`: already clean C# 5 launcher, no hardcoded cyan colors, only needs recompile to pick up updated `WinPurge.ico`).

---

## 4. Verification Strategy

1. **Syntax & Static Integrity**: `node --check public/app.js`, WCAG contrast calculation check via Node script across all dark/light token pairs, and 100% DOM ID match verification (`public/index.html` vs `public/app.js`).
2. **Compilation**: `csc.exe` rebuild of `WinPurge.exe` with updated `WinPurge.ico` (`exit 0`).
3. **Live Browser Visual QA (`1280x860` & narrow width)**: Capture and inspect live screenshots across Overview, PC Health (top + bottom), Performance, Microsoft Edge, Disk Cleanup, and Apps & Privacy in **Pitch Black + Crimson Blood** AND toggled **Light mode**, verifying:
   - Zero radar label clipping (`Privacy 100%` fully visible)
   - Symmetric 4-card metric strip & 6×2 CPU core grid
   - Unified `PC Health` score between Overview and Sidebar
   - Readable contrast & non-truncated sublabels
   - Live 1Hz SSE chart updates and zero console errors.
