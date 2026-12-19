# Requirements — WinPurge V2 Complete Re-Organized Animated Crimson & Obsidian UI

## R1: Complete Information Architecture Reorganization ("Everything in Its Place")
- **R1.1 Top Command Bar (`header.command-topbar`)**:
  - Consolidate branding (`/logo.png`, `WinPurge`), Admin Elevation pill (`#adminBadge` clickable when non-admin), live 1Hz mini-telemetry ticker (`CPU`, `GPU`, `RAM`, `Health`), and global app utilities (`Rescan`, `Execution Log`, `Execution Options` `[popover]`, `Theme Toggle`) into a unified 52px command bar.
  - Move `Restore Point`, `Live Terminal`, and `Dry-Run` switches out of the permanent footer bar into `#safetySettingsPopover` triggered cleanly from the Command Bar with a live safety status badge (`Safe` / `Dry-Run` / `Direct`).
- **R1.2 Categorized Navigation Rail (`aside.rail-sidebar`)**:
  - Separate navigation into 3 clean domain groups with subtle category micro-headers:
    - **Overview & Telemetry**: `Command Center` (`#tab-home`), `Live Telemetry` (`#tab-health`)
    - **Tune & Privacy**: `Hardware Tuning` (`#tab-perf`), `Privacy & System UI` (`#tab-tweaks` — promoted out of buried sub-tab into a first-class destination, deprecating `#subNavTabs`)
    - **Purge & Reclaim**: `Bloatware Apps` (`#tab-bloat`), `Edge Removal` (`#tab-edge`), `Disk Cleanup` (`#tab-space`)
  - Keep compact Hardware Spec Card (`CPU`, `GPU`, `RAM`, `SSD`, `Board`) anchored cleanly at rail bottom; remove redundant sidebar telemetry strip & bottom tool cluster now housed in Top Command Bar.
- **R1.3 Contextual Queue Staging Pill (`#batchQueueDock`)**:
  - Hide the bottom footer completely when `selectedCount === 0` (clean unobstructed canvas on Overview & Live Telemetry).
  - Smoothly slide up a floating obsidian-crimson Staging Bar when `selectedCount > 0`, displaying queued breakdown (`N selected across X modules · Y GB to free`), `[Clear]`, and `[Execute Selected]`.
- **R1.4 De-duplicated Command Center (`#tab-home`) & Responsive Layout Fix**:
  - Replace 3 competing action patterns with a clear 2-part hierarchy:
    1. **System Hero Deck**: Adaptive Hardware Profile card (left) + Live PC Health Radial Gauge & Unified 1-Click `Optimize PC` action (right).
    2. **Domain Health & Quick-Jump Matrix + Storage Reclaim Bar**: Concise 4-card actionable domain summary (`Hardware Tuning`, `Privacy & UI`, `Bloatware & Edge`, `Disk Space`) linking cleanly into each dedicated view without duplicate sliders/paragraphs.
  - Fix `.profile-banner-main` narrow-screen height inflation bug (`flex: 1 1 22rem` -> CSS Grid / `flex: 1 1 auto`) so compact viewports (`< 46rem`) have zero multi-hundred-pixel vertical gaps.

## R2: Upgraded Crimson Blood & Obsidian HUD Visual System
- **R2.1**: Layered dark obsidian surfaces (`#000000` canvas with subtle top-left crimson radial depth, `#050507` rail, directional `#0d0c0f -> #070709` cards, inset specular rim-light `rgba(255,255,255,0.05)` and crimson border accents `#8f0a1e` / `#dc143c`).
- **R2.2**: Strict WCAG 2.1 AA verification in both Dark (Crimson Blood & Obsidian) and Light (Alabaster & Deep Crimson `#9f1239`) modes: >= 4.5:1 text contrast, >= 3:1 control borders, focus outlines (`:focus-visible`), and non-color indicators alongside color tones.
- **R2.3**: Unified technical Lucide-proportioned inline SVG icons (`1.75px` stroke, crisp `round` caps) + `font-variant-numeric: tabular-nums` across all telemetry readouts, gauges, and badges.
- **R2.4**: Preserve existing `WinPurge.exe` and `public/logo.png` crimson hexagonal shield emblem from `e7c0d64`.

## R3: Cohesive Native Animation & Physics Engine
- **R3.1 Directional View Transitions**: Tab switching triggers `document.startViewTransition({ update, types: [direction] })` (`forward` / `backward`) with subtle vertical+opacity cross-morph and mandatory post-transition focus routing (`transition.finished.finally(...)`).
- **R3.2 Anchored Active Tab Indicator**: Left rail active bar smoothly glides along `--active-nav` using CSS Anchor Positioning (`position-anchor`, `anchor(self-start)` / `anchor(self-end)`) + spring `linear()` easing, with `@supports not (position-anchor: --active-nav)` left-border fallback.
- **R3.3 Spring Micro-Interactions & Intrinsic Accordions**: `linear()` spring curves (`--spring-snappy`) on buttons, switches, filter pills, and hover states; `interpolate-size: allow-keywords` for `<details>` (`#healthProfileDetails`) and `[Why]` expandable notes.
- **R3.4 Staggered Reveals & Living Telemetry**: `sibling-index()` CSS cascade (with `!CSS.supports` JS fallback) staggered card entrance capped cleanly for responsiveness; smooth SVG arc gauge animation + live 1Hz pulse indicator + WAAPI ripple/scan feedback on Rescan / Free RAM / Execute.
- **R3.5 Top-Layer Dialog & Popover Transitions**: `@starting-style` + `overlay` + `transition-behavior: allow-discrete` + `closeTopLayer()` fallback for `#consoleModal`, `#revertConfirmDialog`, and `#safetySettingsPopover`.
- **R3.6 Reduced-Motion Compliance**: Wrap spatial/transform motion inside `@media (prefers-reduced-motion: no-preference)`, cancel view-transition pseudo animations under `prefers-reduced-motion: reduce`, and keep instant opacity transitions without global `0.01ms` hacks.

## R4: Verification & Live Desktop Quality Gate
- **R4.1**: `node --check public/app.js` + automated DOM ID / API contract integrity check passes with zero regressions.
- **R4.2**: Live Chromium multi-viewport visual & interaction inspection across all 7 domain views, popover, modals, dark/light themes, narrow width (`640px` & `1280x860`), and `prefers-reduced-motion: reduce` emulation.
- **R4.3**: Clean single-window desktop verification via `WinPurge.exe` (rebuild only if launcher/resources change; assets live-served from `public/`).
