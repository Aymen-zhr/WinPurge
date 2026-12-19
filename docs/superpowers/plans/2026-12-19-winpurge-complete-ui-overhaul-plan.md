# WinPurge V2 — Complete UI Reorganization, Crimson Blood & Obsidian HUD, and Native Motion Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan wave-by-wave. Steps use checkbox (`- [ ]`) syntax for tracking.

- **Goal:** Completely redesign and reorganize WinPurge's desktop UI (`public/index.html`, `public/styles.css`, `public/app.js`) into the **Obsidian Sentinel** architecture — putting every diagnostic, tuning preset, privacy tweak, app removal, disk clean, safety option, and system log in its proper place; upgrading the theme into layered **Crimson Blood & Pitch Black** HUD strata (with preserved Alabaster Light mode); and adding a cohesive, zero-dependency, GPU-composited native animation engine (View Transitions API, CSS Anchor Positioning, `linear()` spring physics, `@starting-style`, `interpolate-size`, and WAAPI stagger/pulse).
- **Architecture:** Single-page local web app served by Node (`server.js` on `127.0.0.1:17420`) inside an isolated Chromium `--app` window (`WinPurgeLauncher.cs`, `1280x860`). **Zero external CSS/JS runtime dependencies** — all visual tokens, Lucide-style icons, SVG telemetry charts, and physics curves run locally offline. Preserves every existing backend endpoint and `X-WinPurge-Token` CSRF contract.
- **Tech Stack:** Semantic HTML5 (`<dialog>`, `popover`, `<search>`, `<details>`, `<input switch>`), Layered Modern CSS (`@layer`, `light-dark()`, `color-mix(in oklab, ...)`, `linear()`, `@starting-style`, `transition-behavior: allow-discrete`, `interpolate-size: allow-keywords`, `position-anchor`, `sibling-index()`, `@container`), Vanilla ES2022 (`document.startViewTransition` with directional `types`, WAAPI `Element.animate()`, `EventSource` 1Hz SSE in-place patching).
- **GSD Spec Docs:** `.planning/PROJECT.md`, `.planning/REQUIREMENTS.md`, `.planning/ROADMAP.md`, `.planning/STATE.md` (Phase 2 -> Waves 1–4 = GSD Phases 3–6).
- **Global Constraints:**
  1. Zero backend breakage: preserve `/api/health`, `/api/session-token`, `/api/scan`, `/api/telemetry/stream`, `/api/execute`, `/api/best-config`, `/api/revert`, `/api/flush-ram`, `/api/relaunch-admin`, `/api/shutdown`, `/api/job`.
  2. Strict 1Hz SSE DOM efficiency: real-time telemetry updates must patch existing text nodes and SVG `<path>`/`<polyline>` attributes in place — never tear down chart SVGs on tick (`innerHTML` wipes freeze hover tooltips and restart CSS animations).
  3. Preserve WCAG 2.1 AA contrast across Dark (Crimson Blood & Obsidian) and Light (Alabaster & Deep Crimson `#9f1239`) modes, `forced-colors: active` rules, keyboard focus routing after View Transitions, and `prefers-reduced-motion` safety (no global `animation-duration: 0.01ms` hacks; no flashes > 3Hz).
  4. Offline desktop integrity: never import fonts, CSS, or icon scripts from external CDNs.
- **Review Focus:** Layout reorganization clarity (no triple-competing CTAs on Command Center; contextual batch bar hidden at 0 selection), elimination of the narrow `.profile-banner-main { flex: 1 1 22rem }` ~352px vertical gap bug, smooth zero-jank animations across all 7 panels/dialogs/popovers, and strict reduced-motion & forced-colors compliance.

---

## 1. Research, Tooling, Plugins & Reference Repositories Matrix

### A. Installed Plugins & Skills Used in Execution
| Tool / Skill | Role in V2 Execution | Status / Verification Basis |
|---|---|---|
| `modern-web-guidance` (`npx.cmd -y modern-web-guidance@latest`) | Primary 2026 baseline CSS/Motion engineering ruleset | **Active & Retrieved:** `color`, `dark-mode`, `dark-mode-toggle`, `css`, `css-layout`, `typography`, `accessibility`, `visual-effects`, `browser-ui-theming`, `improve-text-layout-and-legibility`, `responsive-design`, `motion`, `animate-to-intrinsic-sizes`, `anchor-positioning-tab-underline`, `design-token-reactivity`, `same-document-transitions`, `directional-navigation-transitions`, `physics-based-easing`, `dynamic-sibling-animations`, `animate-element-entry-exit`, `animate-to-from-top-layer` |
| `superpowers:writing-plans` & `superpowers:subagent-driven-development` | Atomic Wave execution + spec/quality reviewer loops | **Active** |
| `superpowers:verification-before-completion` | Mandatory post-edit verification gate | **Active** |
| GSD `.planning/` Track | Phase roadmap, requirement IDs (`R1`–`R4`), state ledger | **Active** (`.planning/PROJECT.md`, `REQUIREMENTS.md`, `ROADMAP.md`, `STATE.md`) |
| `browser` subagent | Live multi-viewport Chromium QA (`1280x860`, narrow `640px`, light/dark, reduced-motion) | **Available** during execution phase after edits |
| `mobbin` / `coderabbit` / `vercel-plugin` | External inspirations / automated PR checks | **Not used:** `mobbin` requires paid plan; `coderabbit` & `vercel-plugin` await user account sign-in in Plugins Manager |

### B. Open-Source Repositories & Patterns Synthesized (Web Research)
1. **`dvalfrid/rigstats`** — Windows desktop hardware telemetry & gaming stats layout patterns: concise tabular GPU/CPU/Memory pairing, compact rig spec summary, zero noisy chrome.
2. **`Ahmedaltu/sysmon-dashboard`** — Dark frameless desktop HUD organization: persistent top telemetry status ticker separated from domain workviews.
3. **`lucide-icons/lucide`** — Crisp `1.75px` geometric stroke icon language (`Activity`, `Cpu`, `SlidersHorizontal`, `ShieldCheck`, `PackageX`, `Flame`, `HardDrive`, `Terminal`, `SunMoon`, `RefreshCw`) adapted directly into inline SVG symbols so zero CDN/font requests occur.
4. **Native Dashboard Animation Stack (Zero-Framework View Transitions + `linear()` + WAAPI)**: Synthesized with `modern-web-guidance` Baseline 2023–2026 standards (replacing external GSAP/Motion bundles with native GPU-composited `document.startViewTransition()`, CSS `linear()` springs, `position-anchor`, `@starting-style`, `interpolate-size`, and targeted `Element.animate()`).

### C. Optional Marketplace Plugins (If Visual Canvas Design Before Code Is Desired)
- `antigravity-plugins-official/plugin/stitch` (**Stitch Design**) — live 2D canvas & `DESIGN.md` visual prototyping.
- `antigravity-plugins-partners/plugin/subframe` (**Subframe**) — visual HTML/CSS component & token editor.
*(Neither is required to execute this plan cleanly because all markup/CSS/JS runs natively offline in `public/`, but either can be added if you want interactive visual mockup screens before implementation.)*

---

## 2. Information Architecture Map ("Everything in Its Place")

### Before (Current Pain Points) vs After (Obsidian Sentinel V2)

| Element / Feature | Current Problematic Placement | New V2 Logical Placement |
|---|---|---|
| **Global Controls (`Theme`, `Rescan`, `Execution Log`, `Admin Status`)** | Cramped at the very bottom of the left sidebar behind telemetry & specs | **Top Command Bar (`<header class="command-topbar">`, 52px)**: Left = Brand + clickable Privilege Pill (`#adminBadge`); Center = Live 1Hz CPU/GPU/RAM/Health Ticker; Right = `Rescan`, `Execution Log` (with pulsing active badge), `Safety Options` popover button, `Theme` button |
| **Execution Safety Switches (`Restore Point`, `Live Terminal`, `Dry-Run`)** | Permanently glued inside bottom footer across *all* tabs, taking space even on Telemetry | **Execution Safety Popover (`#safetySettingsPopover`)** anchored directly under the Top Command Bar with live indicator text (`Restore On · Terminal On` or `DRY-RUN`) so options are global, clean, and out of the way |
| **Privacy & System UI Tweaks (`#sub-tweaks`)** | Hidden inside a nested secondary tab (`#subNavTabs`) under `Apps & Privacy` | **Promoted to top-level rail item**: `Privacy & System UI` (`#tab-tweaks`) directly under **Tune & Privacy** group. Nested `#subNavTabs` removed cleanly (`#subCountTweaks` preserved inside rail badge `#navBadgeTweaks`) |
| **Navigation Taxonomy** | Flat 6-tab column mixed diagnostics & removal tools | **3 Domain Groups in Left Rail (`aside.rail-sidebar`)** with sliding Anchor-Positioned Crimson Bar (`::before` on `#mainNavTabs`):<br>1. *MONITOR*: **Command Center** (`tab-home`), **Live Telemetry** (`tab-health`)<br>2. *OPTIMIZE*: **Hardware Tuning** (`tab-perf`), **Privacy & System UI** (`tab-tweaks`)<br>3. *PURGE & RECLAIM*: **Bloatware Apps** (`tab-bloat`), **Edge Removal** (`tab-edge`), **Disk Cleanup** (`tab-space`) |
| **Hardware Specs (`CPU / GPU / RAM / SSD / Board`) + Live Strip** | Sidebar bottom mixed both static specs AND duplicate live strip + buttons | **Rail Footer Rig Card**: Static Hardware Rig Specs ONLY (`.sys-specs` grid `3.5rem minmax(0, 1fr)`). Live 1Hz ticker lives in **Top Command Bar** |
| **Command Center (`#tab-home`)** | 3 stacked redundant Optimize actions + dense 4-row quick-action list | **Clean 2-Tier Command Center**:<br>1. *System Hero Deck* (2-col grid): Adaptive Hardware Profile card + unified `Optimize Everything` CTA (with `Apply Profile` & `Scan` clarity) paired with **Animated PC Health Radial Ring** & jump link (`#btnOpenHealthFromOverview`).<br>2. *Live Resource & Drive Reclaim Strip* + **4-Card Domain Command Matrix** (`Hardware Tuning`, `Edge Removal`, `Disk Cleanup`, `Bloatware & Slop`) linking straight into dedicated views or 1-click domain execution |
| **Bottom Execution Dock (`footer.action-bar`)** | Always visible (`height ~56px`), even when 0 items are selected | **Contextual Staging Dock (`#batchQueueDock`)**: Hidden (`hidden`) when `selectedCount === 0` so Overview & Live Telemetry breathe edge-to-edge. Slides up cleanly via `@starting-style` + spring curve whenever >=1 checkbox/switch is staged across any domain, showing module breakdown, `[Clear Queue]`, and `[Run Selected]` |

---

## 3. Crimson Blood & Obsidian HUD Visual System Specification

### Color Tokens (`:root` + `light-dark()`)
All intermediate blends use `color-mix(in oklab, ...)` (avoiding `in oklch` gray-to-magenta drift per `modern-web-guidance` `color` guide):
- **Dark Canvas ("Abyssal Pitch Black"):**
  - `--bg-void: #000000` (with subtle fixed ambient top-left crimson radial glow `radial-gradient(55% 42% at 14% 0%, rgb(155 10 34 / 0.14), transparent 72%)` + micro hairline grid pattern `background-size: 32px 32px` at `2.5%` opacity, zero distraction behind text)
  - `--bg-topbar: rgb(5 5 7 / 0.92)` (`backdrop-filter: blur(12px)`)
  - `--bg-rail: #050507`
  - `--bg-card: linear-gradient(180deg, #0e0c10 0%, #070709 100%)`
  - `--bg-elevated: #141116`
  - `--bg-track: #181316`
  - `--bg-terminal: #030304`
- **Crimson Blood Accent Ramp (WCAG Verified):**
  - `--crimson-deep: #6e0717` (subtle washed fills, hover wells)
  - `--crimson-primary: #c8102e` (primary button fill — paired with `#ffffff` -> ~5.6:1 contrast, AAA/AA pass)
  - `--crimson-hover: #dc143c` (hover CTA + active rail rim glow)
  - `--crimson-ink: #ff4d63` (large telemetry numbers, interactive crimson labels, SVG chart stroke on obsidian `#0a0a0d` -> >= 5.2:1 contrast)
  - `--crimson-border: color-mix(in oklab, #dc143c 34%, #272226)` (sharp obsidian-crimson edge borders)
  - `--rim-highlight: inset 0 1px 0 rgb(255 255 255 / 0.05)`
- **Semantic Status Colors (Accessible + Non-Color Symbols):**
  - Healthy / Applied: `#2dd4bf` (dark) / `#0f766e` (light) + crisp check/dot indicator
  - Warning / Partial: `#fbbf24` (dark) / `#92400e` (light) + alert diamond indicator
  - Critical / Elevated Heat: `#ff4d63` / `#c8102e` + urgent glyph
- **Light Mode Preserved (`Alabaster + Deep Crimson`):**
  - Driven identically via `light-dark(...)` and pre-paint inline `<head>` script checking `localStorage.getItem('winpurge-theme')` + `<meta name="color-scheme" content="dark light">`: `#f7f5f6` canvas, `#ffffff` cards, `#9f1239` primary crimson (`#ffffff` text -> ~7.1:1 contrast).

---

## 4. Native Animation & Physics Engine Architecture

Every animation runs on compositor properties (`transform`, `translate`, `scale`, `opacity`, `clip-path`, `stroke-dashoffset`) or native top-layer/view-transition primitives, wrapped safely for accessibility:

1. **Spring Physics Variables (`@layer tokens`):**
   ```css
   :root {
     --ease-out-expo: cubic-bezier(0.16, 1, 0.3, 1);
     --spring-snappy: linear(
       0, 0.006, 0.025 2.1%, 0.101 4.9%, 0.315 10.5%,
       0.505 14.2%, 0.672 17.9%, 0.811 21.8%, 0.92 25.9%,
       0.997 30.5%, 1.045 35.2%, 1.066 38.4%, 1.072 41.7%,
       1.064 45.4%, 1.042 50.5%, 1.012 57.1%, 0.995 63.2%,
       0.992 70.4%, 1.001 83.4%, 1 100%
     );
     --spring-gentle: linear(
       0, 0.009, 0.035 2.1%, 0.141 4.4%, 0.723 12.9%,
       0.938 16.7%, 1.017 19.2%, 1.049 21.3%, 1.057 23.4%,
       1.049 25.9%, 1.002 35.1%, 0.995 40.9%, 1 100%
     );
   }
   ```
   With CSS fallback before `linear()` (`transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1)`) and `@media (prefers-reduced-motion: reduce)` override dropping transforms cleanly.

2. **Directional View Transitions (`switchTab` in `app.js`):**
   - Assign ordered index `0..6` to `TAB_ORDER = ['tab-home', 'tab-health', 'tab-perf', 'tab-tweaks', 'tab-bloat', 'tab-edge', 'tab-space']`.
   - Compute `direction = nextIdx >= prevIdx ? 'forward' : 'backward'`.
   - Give `#mainPane` `view-transition-name: panel-stage;` (keeping `#commandTopbar` and `#railSidebar` anchored out of root morph so navigation bars never flicker!).
   - Run `document.startViewTransition({ update: () => applyTabDOM(tabId), types: [direction] })` cleanly; on `transition.finished.finally(...)`, programmatically move focus to active panel heading (`tabindex="-1"`) when triggered via keyboard navigation.
   - CSS maps `html:active-view-transition-type(forward)::view-transition-old(panel-stage)` / `::view-transition-new(panel-stage)` using `translateY(14px)` + `opacity` (and `-14px` for `backward`) over `260ms var(--ease-out-expo)` — skipped under `@media (prefers-reduced-motion: reduce)`.

3. **Anchor-Positioned Sliding Nav Pill (`aside.rail-sidebar`):**
   - Set `anchor-name: --active-nav;` strictly on `.nav-tab.active` (unique element rule guaranteed).
   - Render `.sidebar-nav::before` positioned via `position: absolute; position-anchor: --active-nav; inset-block-start: anchor(self-start); inset-block-end: anchor(self-end); inset-inline-start: 0; inline-size: 3px; border-radius: 999px; background: var(--crimson-hover); box-shadow: 0 0 12px rgb(220 20 60 / 0.7);`.
   - Transition `inset` smoothly (`transition: inset 280ms var(--spring-snappy);`) inside `@media (prefers-reduced-motion: no-preference)`.
   - `@supports not (position-anchor: --active-nav)` falls back cleanly to crisp `inset-inline-start` crimson border on `.nav-tab.active`.

4. **Top-Layer Popover & Dialogs (`#safetySettingsPopover`, `#consoleModal`, `#revertConfirmDialog`):**
   - `@starting-style` entry from `opacity: 0; translate: 0 -8px; scale: 0.97;` + `transition-property: opacity, transform, display, overlay; transition-behavior: allow-discrete;`.
   - Animated `::backdrop` scrim fade + subtle backdrop blur.
   - Reuse and refine `closeTopLayer()` JS helper (`getAnimations({ subtree: true })`) for Cancel / Esc exit parity across browsers lacking native `overlay` exit.

5. **Contextual Batch Dock (`#batchQueueDock`) Entry/Exit + Badge Spring:**
   - Uses `@starting-style` (`translate: 0 18px; opacity: 0;`) + `[data-closing]` fallback (`hideElement` / `showElement`) so appearing when item #1 is selected feels crisp and tactile, and disappearing when queue hits 0 glides away instead of popping.

6. **Intrinsic Size Accordions (`interpolate-size: allow-keywords`):**
   - Applied at `:root { interpolate-size: allow-keywords; }`.
   - Applied to `<details class="profile-details-card">` content drawer (`block-size: 0 -> block-size: auto`) and `[Why]` rationale drawers with overflow containment so expanding adaptive explanations never snaps abruptly.

7. **Staggered List/Grid Cascade & Live WAAPI Feedback:**
   - `.setting-group > .setting-row` and `.health-charts-grid > .health-chart-card` cascade subtly (`--stagger-step: 22ms`, clamped to max item `10` via `min(sibling-index(), 10)` when `@supports (animation-delay: calc(sibling-index() * 0.1s))` matches, or lightweight JS `--sibling-index` when needed), gated inside `@media (prefers-reduced-motion: no-preference)`.
   - **WAAPI Action Pulses:** `triggerScanPulse()` gently sweeps card borders on `btnRescan`; `triggerFlushPulse()` runs a crisp teal/crimson wave on `#ovRamCard` / `#ramBarUsed` on `Free RAM`; `gaugeStroke` transitions smoothly (`transition: stroke-dashoffset 450ms var(--ease-out-expo)`).
   - **Zero > 3Hz Flash:** Live crimson pulse dot runs `2.2s` smooth ease-in-out breathe (0.45Hz — ~7x slower than WCAG 2.3.1 threshold).

---

## 5. Execution Waves (Bite-Sized Tasks & Checklists)

### Wave 1: Shell Reorganization & Semantic HTML (`public/index.html`)
**Target File:** `c:\Users\Aymen zhr\Desktop\deb\public\index.html`

- [ ] **Task 1.1: Build Top Command Bar (`<header class="command-topbar">`) & Safety Options Popover (`#safetySettingsPopover`)**
  - Place `#commandTopbar` directly inside `.app-shell` spanning grid area `topbar` (`grid-template-rows: auto minmax(0, 1fr)`).
  - Left zone: `<img src="/logo.png" width="28" height="28" ...>` + `WinPurge` title/subtitle + `#adminBadge` / `#adminBadgeText` (make actionable: clicking prompts `#btnElevateAdmin` action if non-admin).
  - Center zone: `.topbar-telemetry-strip` reusing exact live IDs `#sideLiveCpu`, `#sideLiveGpu`, `#sideLiveRam` plus compact live health readout `#topLiveHealth` (`--%`), cleanly styled with Lucide inline SVGs and `tabular-nums`.
  - Right zone:
    - `#btnRescan` (`<span id="btnRescanText">Rescan</span>` + refresh SVG)
    - `#btnOpenConsole` (`Log` + terminal SVG + subtle indicator dot `#consoleNavDot`)
    - `#btnSafetyOptions` (`popovertarget="safetySettingsPopover"` + live badge `#safetySummaryBadge`)
    - `#btnThemeToggle` (`<span id="themeToggleText">Light</span>` + theme icon SVG)
  - Render `<div id="safetySettingsPopover" popover class="safety-popover" aria-label="Execution Safety Options">` containing `#chkRestorePoint`, `#chkShowTerminal`, and `#chkDryRun` switches with concise 1-line helper labels.

- [ ] **Task 1.2: Reorganize Categorized Left Navigation Rail (`aside.rail-sidebar`) & Promote `tab-tweaks`**
  - Divide `#mainNavTabs` into 3 accessible semantic groups (`<div class="nav-group">` with visible `<div class="nav-group-label">` headers):
    - Group 1 (**Monitor**): `#navTabHome` (`Command Center`, `tab-home`), `#navTabHealth` (`Live Telemetry`, `tab-health`, `#navBadgeHealth`).
    - Group 2 (**Optimize & Tune**): `#navTabPerf` (`Hardware Tuning`, `tab-perf`, `#navBadgePerf`), `#navTabTweaks` (`Privacy & UI`, `tab-tweaks`, `#navBadgeTweaks`). *(Note: `#subCountTweaks` alias span retained or synced seamlessly in JS)*.
    - Group 3 (**Clean & Remove**): `#navTabBloat` (`Bloatware Apps`, `tab-bloat`, `#navBadgeBloat`), `#navTabEdge` (`Edge Removal`, `tab-edge`, `#navBadgeEdge`), `#navTabSpace` (`Disk Cleanup`, `tab-space`, `#navBadgeSpace`).
  - Give all icons sharp unified `1.75px` Lucide SVG geometry (`width="16" height="16" stroke-linecap="round" stroke-linejoin="round"`).
  - Keep bottom rail footer strictly focused: `#sideProfileBadge` + compact `.sys-specs` (`#hwCpuShort`, `#hwGpuShort`, `#hwRamShort`, `#hwDiskShort`, `#hwBoardShort`) inside a recessed obsidian card.

- [ ] **Task 1.3: Restructure Command Center (`#tab-home`), Standalone `#tab-tweaks`, & Contextual `#batchQueueDock`**
  - In `#tab-home`:
    - Retain `#sysOsLabel` subtitle and clean 1-click `#btnOptimizeEverythingNow` CTA in `.page-header`.
    - Create 2-column `.hero-deck` grid combining **Adaptive Profile Card** (`#profileName`, `#profileBadges`, `#profileTagline`, `#btnApplyProfileTop`, `#profileDecisionsPreview`) on the left with a **Command Center Health Ring Card** (`#homeHeroGauge` + `#healthScoreText` + `#healthDetailText` + `#btnOpenHealthFromOverview`) on the right.
    - Clean 4-column `.metric-strip-4` + `.reclaim-strip` (`#ovCpuVal`, `#ovGpuVal`, `#ramRatioText`, `#btnFlushRamTop`, `#totalReclaimValue`, `#diskBarUsed`, `#diskBarReclaim`, `#diskSummarySub`).
    - Clean 2x2 `.domain-matrix` (preserving existing IDs: `#homePerfSub`, `#btnCustomizePerf`, `#btnOneClickBestConfig`, `#homeEdgeSub`, `#chkHomeIncludeWebView2`, `#btnCustomizeEdge`, `#btnOneClickRemoveEdge`, `#homeSpaceSub`, `#btnCustomizeSpace`, `#btnOneClickCleanSpace`, `#homeBloatSub`, `#btnCustomizeBloat`, `#btnOneClickRemoveBloat`, `#overviewSelectionHint`) formatted as symmetric architectural cards instead of vertical prose rows.
  - Promote `#sub-tweaks` cleanly to top-level `<section class="tab-panel" id="tab-tweaks" role="tabpanel" aria-labelledby="navTabTweaks">` with its own `<header class="page-header">` (`Privacy & System UI` + `#btnSelectUnappliedTweaks`, `#btnSelectAllTweaks`, `#btnApplyTweaksNow`) and `#tweaksCardsContainer`.
  - Clean `#tab-bloat` `<header class="page-header">` (removing `#subNavTabs` while keeping `#bloatSearchInput`, `#bloatCategoryPills`, `#chkShowInstalledOnly`, `#btnSelectAllBloat`, `#btnRemoveSelectedBloat`, `#bloatCardsContainer`).
  - Convert `<footer class="action-bar" id="batchQueueDock" hidden>` into the contextual floating Staging Pill with `#dockSummaryCount`, `#dockSummarySize`, a new `#btnClearSelectionQueue` (`Clear`), and `#btnExecuteAll` / `#btnExecuteText`.
  - Keep `#consoleModal` and `#revertConfirmDialog` intact (`closedby` + headings with `tabindex="-1"` for transition focus management).

- [ ] **Wave 1 Gate:** Run quick Node check verifying every JS-referenced `getElementById` selector still exists in `public/index.html` cleanly.

---

### Wave 2: Obsidian Sentinel Visual System & Native Motion CSS (`public/styles.css`)
**Target File:** `c:\Users\Aymen zhr\Desktop\deb\public\styles.css`

- [ ] **Task 2.1: Upgrade CSS Layer Architecture, Pitch Black / Crimson Tokens & HUD Surfaces**
  - Organize strictly under `@layer tokens, reset, layout, components, telemetry, motion, accessibility;` (keeping cascade crisp and predictable).
  - `:root { interpolate-size: allow-keywords; color-scheme: dark light; }` plus WCAG-checked `light-dark(...)` pairs and `color-mix(in oklab, ...)` border/glow derivations.
  - Deep obsidian `.app-shell` backdrop with subtle atmospheric top-left crimson radial depth + hairline surface bevels (`--rim-highlight`), tactical sharp corner ticks *only* on `.hero-deck` & `.health-gauge-panel` (avoiding noisy gamer tropes on list rows).
  - Force `font-variant-numeric: tabular-nums;` across `.topbar-telemetry-strip`, `.metric-value`, `.chart-big-num`, `.nav-badge`, `.diag-status`, `#consoleLogList`, and `#dockSummarySize`.

- [ ] **Task 2.2: Implement Re-organized Grid Shell, Topbar Popover, Hero Deck, Domain Matrix & Responsive Fixes**
  - `.app-shell` desktop grid: Topbar spanning full width (`52px`), Rail (`232px`) + Main (`minmax(0, 1fr)`), `main` `container-type: inline-size; container-name: main; view-transition-name: panel-stage;`.
  - Fix `.profile-banner-main`: remove `flex: 1 1 22rem;` completely; replace with CSS Grid `grid-template-columns: minmax(0, 1fr) auto;` stacking cleanly to `1fr` below `46rem` -> **0px phantom vertical gap**.
  - Style `#safetySettingsPopover`: top-right aligned obsidian card with `backdrop-filter: blur(14px)`, crimson top rim, comfortable switch rows, plus `@starting-style` + `overlay` exit.
  - Style `#batchQueueDock`: fixed/floating bottom center-right glass pill (`max-inline-size: min(46rem, calc(100% - 2rem))`, `border-radius: 14px`, crimson glow ring, backdrop blur), hidden seamlessly when `[hidden]` without reserving empty dead footer space.
  - Style `.domain-matrix` (`grid-template-columns: repeat(2, minmax(0, 1fr))` -> `1fr` under `46rem`) with interactive hover lift and crimson specular border highlight.

- [ ] **Task 2.3: Implement Full Native Motion & Reduced-Motion Layer (`@layer motion`)**
  - **View Transitions (`::view-transition-*`):**
    - Disable root animation flash (`::view-transition-group(root) { animation: none; }`) so header/rail stay rock solid!
    - Animate `panel-stage`: `forward` slides/fades subtly upward (`translateY(12px) -> 0` over `240ms var(--ease-out-expo)`); `backward` slides subtly downward (`translateY(-12px) -> 0`).
  - **Anchor-Positioned Nav Pill (`#mainNavTabs`):**
    - `.nav-tab.active { anchor-name: --active-nav; }`, `.sidebar-nav::before` tethered via `position-anchor: --active-nav`, transitioning `inset` with `var(--spring-snappy)`, guarded with `@supports not (position-anchor: --active-nav)` left-border fallback.
  - **Physics Springs (`linear()`):** Buttons (`.btn`), Switches (`input[switch]`), Filter Pills (`.filter-pill`), and Row Toggles use `--spring-snappy` for tactile detent feel (hover scale `1.015`, press `0.975`) while keeping color transitions subtle and smooth.
  - **Staggered Cascade (`sibling-index()`):** `.setting-group > .setting-row` & `.health-charts-grid > .health-chart-card` enter via staggered `fadeSlideIn` gated inside `@supports (animation-delay: calc(sibling-index() * 0.1s))` + `@media (prefers-reduced-motion: no-preference)`, falling back to `var(--sibling-index, 1)` capped cleanly at 10 items.
  - **Top-Layer Dialogs (`dialog`, `[popover]`):** Exact `modern-web-guidance` `@starting-style`, `transition-behavior: allow-discrete`, `overlay`, `:where(:not([data-closing]))` fallback, and animated `::backdrop`.
  - **Intrinsic Accordions:** `<details class="profile-details-card">` details content & expandable rationale trays smoothly transition `block-size` via `interpolate-size: allow-keywords`.
  - **Accessibility Guard:** `@media (prefers-reduced-motion: reduce)` turns off directional transforms, springs, staggers, and `::view-transition-group(*)` animations cleanly while keeping instantaneous state changes and short `0.12s` fade cues intact. Keep `@media (forced-colors: active)` comprehensive across all new V2 containers (`command-topbar`, `safety-popover`, `batch-queue-dock`, `domain-card`).

- [ ] **Wave 2 Gate:** CSS syntax validation (brace balance / custom property check via Node script) + verify dark & light Contrast ratios >= 4.5:1 on text and >= 3:1 on controls.

---

### Wave 3: Motion Controller, Popover/Dock Wiring & Domain JS (`public/app.js`)
**Target File:** `c:\Users\Aymen zhr\Desktop\deb\public\app.js`

- [ ] **Task 3.1: Directional View Transitions Navigation (`switchTab`), Programmatic Focus & Standalone `tab-tweaks`**
  - Update `TAB_ORDER` to `['tab-home', 'tab-health', 'tab-perf', 'tab-tweaks', 'tab-bloat', 'tab-edge', 'tab-space']`, removing obsolete `switchSubTab` / `#subNavTabs` branching cleanly.
  - Refactor `switchTab(tabId, { focusHeading = false } = {})`:
    - Compute direction (`forward` vs `backward`) relative to current active tab index.
    - Guard `syncHealthStream()` / live radar sizing properly.
    - Wrap DOM panel switch + active nav button `aria-selected` & `tabindex` update inside `document.startViewTransition({ update, types: [direction] })` when supported and motion is not reduced (fallback cleanly to direct DOM swap).
    - Route focus cleanly (`heading.focus({ preventScroll: true })`) on `transition.finished` when triggered via keyboard navigation (`Enter`/`Space` or `Arrow` activation), without stealing mouse click focus awkwardly.
  - Bind `#navTabTweaks` and clean up `renderTweaksTab()` to populate `#navBadgeTweaks` (applied / total count badge) directly in the left rail.

- [ ] **Task 3.2: Safety Popover & Contextual `#batchQueueDock` Animation Lifecycle**
  - Add helper `updateSafetySummaryBadge()` reacting to `#chkRestorePoint`, `#chkShowTerminal`, `#chkDryRun` changes (displays e.g. `Safe · Term`, `No Restore`, or highlights `DRY-RUN` badge when dry-run active).
  - Add `[popover]` entry/exit top-layer support + Esc handler parity on `#safetySettingsPopover`.
  - Upgrade `updateTelemetryCounters()` to orchestrate `#batchQueueDock` visibility smoothly via `showDock(dockEl)` / `hideDock(dockEl)` (`[hidden]` + `[data-closing]` fallback `getAnimations()` pattern from `animate-element-entry-exit`):
    - Total count `0` -> trigger smooth exit fade/slide, then set `hidden = true`.
    - Total count `> 0` -> remove `hidden`, show module summary (e.g., `4 staged across 2 modules · 1.24 GB to reclaim`), animate subtle pop pulse on count change.
  - Wire `#btnClearSelectionQueue` to clear all selected Sets (`perf`, `edge`, `space`, `bloat`, `tweaks`), sync rendered checkboxes/switches, update counts, and dock-hide smoothly!

- [ ] **Task 3.3: Command Center Hero Gauge, Topbar Sync, Stagger Fallback & WAAPI Micro-Feedback**
  - Sync topbar live health pill `#topLiveHealth` alongside `#healthScoreText`, `#navBadgeHealth`, `#sideLiveCpu`, `#sideLiveGpu`, `#sideLiveRam`.
  - Render compact radial ring inside `#homeHeroGauge` (reusing `patchOverallGauge` with scaled stroke `size="compact"` so Command Center stays light and does not fight `Live Telemetry` charts).
  - Add lightweight `!CSS.supports('animation-delay: calc(sibling-index() * 0.1s)')` helper `applyStaggerIndices(container)` (clamped cleanly at max index `10`) for rendered card lists.
  - Add subtle WAAPI animations (`respectReducedMotion()` checked via `window.matchMedia('(prefers-reduced-motion: reduce)').matches`) for:
    - `Rescan` card pulse wave on completion.
    - `Free RAM` wave feedback on `#ramBarUsed` / KPI cell.
    - `#consoleNavDot` active job glow when background execution is streaming.

- [ ] **Wave 3 Gate:** Run `node --check public/app.js` + Node DOM-ID parity check verifying every `document.getElementById(...)` in `public/app.js` resolves to an element in `public/index.html` (except intentionally optional guards).

---

### Wave 4: Multi-Viewport Verification, Reduced Motion Audit & Desktop Check
- [ ] **Task 4.1: Automated Static & Contract Checks**
  - `node --check c:\Users\Aymen zhr\Desktop\deb\public\app.js` -> exit `0`.
  - Run PowerShell/Node DOM ID & API route cross-check script verifying:
    - All `getElementById('...')` in `public/app.js` exist in `public/index.html` (0 dangling refs).
    - Zero external `<link href="http...">` or `<script src="http...">` dependencies.
    - Single `#winpurge` backend API endpoints unchanged (`server.js`).

- [ ] **Task 4.2: Live Chromium Multi-Viewport & Theme QA (`browser` subagent)**
  - Start local server (`node server.js` on `127.0.0.1:17420`), navigate in isolated Chromium via `browser` subagent (`Model: "flash"`):
    1. **Dark Mode (`1280x860` desktop):** Verify Command Center Hero Deck, Topbar Telemetry Ticker, `Safety` popover open/close, zero bottom footer bar clutter at 0 selection.
    2. **Staging Queue Flow:** Check items in `Hardware Tuning` and `Disk Cleanup` -> verify `#batchQueueDock` springs open showing staged count + size, then click `Clear` -> verify dock slides away cleanly.
    3. **Directional Tabs & Live Telemetry (`tab-health`):** Inspect 1Hz SSE stream (`LIVE 1HZ`), zero chart clipping on `patchRadarChart` and CPU core matrix, hover tooltip readability, standalone `Privacy & System UI` (`tab-tweaks`), `Bloatware Apps` (`tab-bloat`), `Edge Removal` (`tab-edge`).
    4. **Light Mode Toggle:** Switch via `#btnThemeToggle` -> verify Alabaster & Deep Crimson contrast, legible chart strokes, tooltip dark/light parity.
    5. **Narrow Responsive Width (`640x860`):** Verify mobile/narrow rail collapse and zero phantom 352px vertical gap on the Adaptive Profile banner.
    6. **Reduced Motion Check:** Toggle `prefers-reduced-motion: reduce` -> confirm zero invisible `opacity: 0` elements and crisp immediate view switches.

- [ ] **Task 4.3: Final Clean Commit (and Optional Launcher Rebuild if Assets Changed)**
  - Review `git diff --stat`, verify zero stray temp artifacts, commit cleanly in logical commits on `feat/crimson-cockpit-ui`, and push to GitHub / merge into `main` upon user confirmation.

---

## 6. Self-Review Checklist
- [x] Every requirement from user prompt ("put everything in its place and re-organize everything", "add animations", "make a better theme and ui (change it completely)", "very detailed plan", "use every plugin and skill and repo u need") mapped to concrete tasks.
- [x] All element IDs (`#navTabHome`, `#adminBadge`, `#profileName`, `#perfCardsContainer`, `#tweaksCardsContainer`, `#consoleModal`, `#revertConfirmDialog`, etc.) and JS hooks verified directly against `public/index.html`, `public/styles.css`, and `public/app.js`.
- [x] Every CSS & Motion pattern aligns cleanly with `modern-web-guidance` Baseline specs (`light-dark()`, `color-mix(in oklab, ...)`, `linear()`, `@starting-style`, `transition-behavior: allow-discrete`, `overlay`, `interpolate-size`, `position-anchor`, `sibling-index()`, `startViewTransition` with `types` & focus routing, `prefers-reduced-motion`, `forced-colors`).
- [x] Zero unverified external URLs, zero paid/unauthenticated plugin fabrications.

---

## 7. Execution Handoff
Two clean ways to execute this plan:
1. **Subagent-Driven Execution (Recommended):** Execute Wave 1 -> Wave 2 -> Wave 3 -> Wave 4 with fresh specialized implementer subagents per wave + automatic spec & code-quality review gates + final live Chromium `browser` visual inspection.
2. **Inline Session Execution:** Implement the waves step-by-step in this main conversation directly.
