# WinPurge Crimson Blood & Pitch Black Cockpit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign WinPurge's desktop UI into an ultra-clean Pitch Black (`#000000`) & Crimson Blood (`#c8102e` / `#ff4d63`) Command Cockpit with matching emblem/icon, zero label/chart clipping, de-duplicated copy, WCAG 2.1 AA contrast, and intact 1Hz real-time telemetry.

**Architecture:** Keep the vanilla HTML/CSS/JS SPA and Node backend API contracts unchanged. Refactor `public/index.html` and `public/styles.css` using `@layer`, `light-dark()`, `:has()`, container queries, and verified WCAG token pairs; update `public/app.js` chart SVG geometry, core grid distribution, score consistency, and progressive disclosure of rationale copy without editing `engine/*.ps1`; regenerate brand logo/icon via `image-generator` and recompile `WinPurge.exe`.

**Tech Stack:** Vanilla HTML5, CSS3 (`@layer`, `color-mix(in oklab, ...)`, `light-dark()`, native `<dialog>`, `<search>`, `<progress>`, `switch`), ES2022 DOM/SVG JS, .NET C# `csc.exe` 4.8.

**Spec:** `docs/superpowers/specs/2026-12-19-crimson-cockpit-ui-design.md`

## Global Constraints
- Preserve all existing DOM IDs referenced by `public/app.js` event listeners and telemetry updaters (`checkServerCapabilities`, `updateTelemetryCounters`, `renderHealthTab`, etc.).
- Preserve 1Hz SSE in-place DOM patching (`renderHealthTab`, `patchInteractiveChart`, `patchRadarChart`, `patchMetaGrid`, `patchSubsystemsList`, `renderPerCoreMatrix`) — zero full-container `innerHTML` rebuilds per 1Hz tick.
- Preserve CSRF token (`X-WinPurge-Token` via `apiPost`) and WAI-ARIA `role="tablist"` / `role="tab"` / `role="tabpanel"` keyboard navigation.
- Do NOT modify any file under `engine/` or change API routes in `server.js`.
- Every color pair must meet WCAG 2.1 AA: `>= 4.5:1` for normal text and button ink; `>= 3.0:1` for interactive control borders (`--border-control`), focus indicators, scrollbar thumbs (`scrollbar-width: auto`), and SVG chart strokes.

## Review Focus
- FOUC or Light-mode leakage on initial load when Windows OS is in Light Mode -> verified by synchronous `<head>` theme script setting `data-theme` and `<meta name="color-scheme">` to `'dark'` unless `'light'` is stored, plus Playwright/Chromium load check.
- Missing DOM IDs or broken click bindings across `#tab-home`, `#tab-health`, `#tab-perf`, `#tab-edge`, `#tab-space`, `#tab-bloat`, `#consoleModal`, `#revertConfirmDialog` -> verified by Node static cross-check of all `document.getElementById` calls vs `public/index.html` + live Chromium interaction test.
- Chart hover tooltip coordinate shift or gradient ID collisions when multiple charts render in `#tab-health` -> verified by unique `chartGrad-${safeId}` defs and live mouse-hover check.
- Radar label clipping on 6–12 character localized/status labels (`Privacy 100%`) -> verified by expanding SVG `viewBox="0 0 320 244"` (`cx=160, cy=122, maxR=68, labelR=88`) and bounding-box check in live Chromium.
- Thread count variation (4, 6, 8, 12, 16, 24, 32 threads) leaving ragged orphan rows in `.core-matrix` -> verified by `computeCoreGridCols(threads)` unit test and live 12-thread render (`6x2`).

---

### Task 1: Crimson Blood & Obsidian Brand Emblem + Binary Recompile

**Files:**
- Modify/Replace: `public/logo.png`, `public/favicon.ico`, `WinPurge.ico`
- Recompile: `WinPurge.exe` (from `WinPurgeLauncher.cs`)

**Interfaces:**
- Produces: `512x512` `public/logo.png`, `256x256` valid ICO files (`public/favicon.ico`, `WinPurge.ico`), recompiled `WinPurge.exe` with embedded `/win32icon:WinPurge.ico`.

- [ ] **Step 1: Generate crimson-blood & obsidian shield emblem (`image-generator` -> `public/logo.png`)**
  Generate a crisp geometric obsidian black shield emblem with glowing blood-crimson (`#dc143c` / `#ff3b52`) stylized lightning/pulse slash on pitch black background, square 1:1, clean flat vector/minimal hardware-utility style with zero text.

- [ ] **Step 2: Pack `public/logo.png` into PNG-in-ICO `WinPurge.ico` & `public/favicon.ico` and compile `WinPurge.exe`**
  Write a clean Node script to crop/resize to crisp 512x512 PNG (`public/logo.png`) and wrap valid 256x256 PNG-in-ICO headers into `WinPurge.ico` and `public/favicon.ico`. Recompile via:
  `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /optimize+ /win32icon:WinPurge.ico /out:WinPurge.exe WinPurgeLauncher.cs`

- [ ] **Step 3: Verify binary & icon validity**
  Check `csc.exe` exit code `0`, verify `.ico` header magic `00 00 01 00` via .NET `[System.Drawing.Icon]` extraction from `WinPurge.exe`, and verify `public/logo.png` & `public/favicon.ico` file sizes.

- [ ] **Step 4: Commit Task 1**
  `git add public/logo.png public/favicon.ico WinPurge.ico WinPurge.exe`
  `git commit -m "feat(brand): crimson blood shield emblem and recompiled WinPurge.exe"`

---

### Task 2: HTML Structure Cleanup & Pitch Black + Crimson Blood CSS System

**Files:**
- Modify: `public/index.html`
- Modify: `public/styles.css`

**Interfaces:**
- Produces:
  - FOUC-free `<meta name="color-scheme" content="dark light" />` + inline `<script>` setting `data-theme` and `<meta>` before first paint.
  - Symmetrical 4-cell `.metric-strip-4` (`#ovCpuVal`, `#ovGpuVal`, `#ramRatioText`, `#healthScoreText`) AND dedicated `.reclaim-strip` beneath it containing `#totalReclaimValue`, `#diskBarUsed`, `#diskBarReclaim`, `#diskSummarySub`.
  - Clean inline rationale toggle styles (`.setting-why-btn`, `.setting-why-note[hidden]`, `.setting-reason-inline`), `--core-cols` CSS var support on `.core-matrix`, full-width `.health-chart-card-net` horizontal metadata grid, `scrollbar-width: auto`, and full Pitch Black + Crimson Blood / Light Crimson WCAG AA token system.

- [ ] **Step 1: Write CSS & DOM contract verification script (run to confirm current baseline lacks crimson tokens / reclaim-strip)**
  Verify `#000000` canvas, `--border-control`, `.reclaim-strip`, and `scrollbar-width: auto` checks fail before edits.

- [ ] **Step 2: Update `public/index.html`**
  - Add inline pre-paint FOUC script right after `<meta name="color-scheme" content="dark light" />`.
  - Refactor Overview `.metric-strip-4` into 4 equal single-metric cells (`CPU`, `GPU`, `Memory`, `PC Health`) and move `#totalReclaimValue`, `#diskBarUsed`, `#diskBarReclaim`, `#diskSummarySub` into `.reclaim-strip` immediately below `.metric-strip-4`.
  - Streamline `#tab-perf` context header (remove extra vertical padding bloat so filter pills & rows sit higher).
  - Keep every existing DOM ID verbatim.

- [ ] **Step 3: Rewrite/Update `public/styles.css` under `modern-web-guidance`**
  - Define `@layer reset, tokens, base, layout, components, utilities;` with Pitch Black (`#000000`, `#050507`, `#0a0a0d`, `#181316`, `#030304`) + Crimson Blood (`#c8102e`, `#dc143c`, `#ff4d63`, `#e11d48`) dark defaults and Alabaster + Deep Crimson (`#9f1239`) light mode tokens.
  - Ensure `--border-control` (`#7a5a60` dark / `#8c7e82` light) >= 3.0:1 on inputs, buttons, switches, filters; `--scrollbar-thumb: #756267` (`3.59:1`) with `scrollbar-width: auto`; legible `.btn-danger:disabled`.
  - Expand `.tab-panel` `max-inline-size: 74rem`, improve `.sys-specs` column gap (`0.75rem`), add `--core-cols` to `.core-matrix`, refine `.health-chart-card-net` full-width grid, style `.setting-why-btn` & `.reclaim-strip` & SVG gradient classes, and preserve `@media (forced-colors: active)`.

- [ ] **Step 4: Run CSS/HTML validation & WCAG contrast check**
  Run Node check confirming zero unclosed CSS blocks, zero `scrollbar-width: thin`, all `modern-web-guidance` tokens valid, and all contrast pairs >= 4.5:1 (text/button) / >= 3.0:1 (controls).

- [ ] **Step 5: Commit Task 2**
  `git add public/index.html public/styles.css`
  `git commit -m "feat(ui): pitch black and crimson blood layout and accessible token system"`

---

### Task 3: Telemetry Consistency, Chart Fixes & Copy Hygiene (`public/app.js`)

**Files:**
- Modify: `public/app.js`

**Interfaces:**
- Consumes: All DOM IDs from `public/index.html` and CSS custom properties / classes from `public/styles.css`.
- Produces: FOUC-synced theme toggle (`<meta name="color-scheme">` + `storage` sync), unified `PC Health` score (`overallHealthScore`), compact copy helpers (`shortNicName`, `formatCompactDisk`, `formatShortHardwareLine`), single-line setting rows with progressive `[Why]` / `[Details]` disclosure, `320x244` unclipped radar SVG, symmetric `--core-cols` matrix, and SVG `<linearGradient>` sparkline fills.

- [ ] **Step 1: Write unit verification script for `app.js` helpers, DOM ID coverage, and SVG geometry bounds**
  Check `computeCoreGridCols`, radar coordinate margins (`x in [16, 304]`), and 100% DOM ID matching between `app.js` and `index.html`.

- [ ] **Step 2: Update Theme, Hardware Formatting & Score Unification in `public/app.js`**
  - Sync `<meta name="color-scheme">` in `applyTheme()`, default `'dark'`, listen to `window.addEventListener('storage', ...)` for cross-tab sync.
  - Add `shortNicName(raw)` and `formatCompactDisk(raw)` helpers preserving full name in `title` attribute; use concise hardware labels in `.sys-specs`, `healthSubtitle`, `healthDiskMeta`, `healthNetMeta`.
  - Unify `#healthScoreText` & `#healthBarScore` on Overview to `overallHealthScore` (matching `#navBadgeHealth` & PC Health gauge), displaying `Opt ${healthScore}% · ${unappliedRecPerf} ready` in `#healthDetailText`. Shorten `ramSummarySub` to `${procCount} procs · ${ramPct}%`.

- [ ] **Step 3: Deduplicate Performance/Tweak Rows & Fix Charts in `public/app.js`**
  - In `renderPerfTab()` and `renderTweaksTab()`: show single primary line (`p.description` when `p.recommended`, `reason` when `!p.recommended`) plus a compact accessible `Why` / `Details` button (`aria-expanded="false"`, `aria-controls`) toggling a hidden `.setting-why-note` `<p>` without changing `bindRowToggle`.
  - Clean `#perfProfileNote` layout so `"N recommended"` stays inline cleanly without wrapping.
  - Fix `patchRadarChart()`: `viewBox="0 0 320 244"`, `cx=160, cy=122, maxR=68, labelR=88`.
  - Fix `renderPerCoreMatrix()`: compute `cols = n <= 8 ? n : n <= 12 ? 6 : n <= 16 ? 8 : n <= 24 ? 12 : 16` and set `--core-cols`.
  - Upgrade `patchInteractiveChart()`: inject `<defs><linearGradient id="chartGrad-${safeId}" ...>` for vertical crimson fade (`stop-opacity="0.28"` -> `0.02`), update `<polygon>` `fill="url(#chartGrad-${safeId})"`, keep CSS custom-property reactive colors + crisp 1Hz DOM-patching.

- [ ] **Step 4: Run `node --check public/app.js` and DOM ID + Geometry verification tests**
  Confirm exit code `0`, `0` missing DOM IDs, radar text anchors >= 16px inside `320x244` box, symmetric core columns.

- [ ] **Step 5: Commit Task 3**
  `git add public/app.js`
  `git commit -m "feat(charts,ui): fix radar clipping, symmetric cores, gradient charts, and concise rows"`

---

### Task 4: Live Server Integration & Multi-Viewport Chromium Visual QA

**Files:**
- Verify live: `http://127.0.0.1:17420`

- [ ] **Step 1: Restart local server cleanly on port `17420` and verify `/api/health` & `/api/scan`**
  Confirm HTTP `200`, `serverVersion: 2`, and SSE telemetry streaming.

- [ ] **Step 2: Run Chromium Visual & Interactive QA via `browser` subagent (`Model: "flash"`)**
  Inspect at `1280x860` (default dark Pitch Black + Crimson Blood), toggle Light mode on Overview/PC Health, test narrow viewport (`860x860`), hover interactive charts to verify tooltip/crosshair, click `[Why]` button on Performance row, switch all 5 tabs + subtab, verify zero console errors, zero `"rivacy"` clipping, 6×2 core grid, unified PC Health percentages across Overview and Sidebar.

- [ ] **Step 3: Inspect captured host-verified screenshots directly (`read_file`) and fix any remaining visual flaw**

- [ ] **Step 4: Final Whole-Branch Review & `finishing-a-development-branch`**
  Dispatch final reviewer on full branch diff (`fb1f00c..HEAD`), verify clean `.gitignore`, and present completion + branch status cleanly to user.
