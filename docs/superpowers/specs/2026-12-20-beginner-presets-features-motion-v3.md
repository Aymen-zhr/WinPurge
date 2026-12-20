# WinPurge v3 Spec — Beginner-Friendly UX, Auto-Selecting Preset Tiers, Useful Features & Smooth Fluent Animations

Builds directly on commit `bc7fbd2` (the clean Windows 11 Native Pitch-Black & Crimson Guided UI).
**Core rule:** Keep the clean Windows 11 Settings / Task Manager aesthetic from `bc7fbd2` (pitch black `#000000`, single-level `#0e0e0f` Fluent cards, crimson `#d1123a` / `#ff4060` signal accents, sentence-case typography, zero HUD corner brackets/grids/neon slop). Layer in **auto-selecting preset toggles**, **true first-timer ease of use**, **high-value features**, and **fluid, satisfying Fluent animations**.

---

## 1. Auto-Selecting Preset Mode Toggles (`Performance`, `Privacy`, and `Apps`)

The user specifically requested:
> *"and for the performance setttings and privacy settings add recomeneded , advanced etc... make it toggle and it auto select"*

### A. How Preset Tier Toggles Work (Interactive Behavior)
On **Performance** (`#tab-perf`), **Privacy** (`#tab-tweaks`), and **Apps** (`#tab-bloat`), render a clean **Fluent Preset Mode Bar** directly beneath the page header:
- Built as an accessible segmented toggle bar (`role="radiogroup"` or toggle pill bar) with a **smooth sliding active background indicator** (CSS Anchor Positioning `position-anchor` with smooth `220ms cubic-bezier(0.22, 1, 0.36, 1)` glide + `@supports not` fallback) AND a right-side summary caption (`"12 of 18 selected"` or `"All recommended already active"`).
- **Clicking/toggling any tier immediately auto-selects (checks On) the unapplied items belonging to that tier and unchecks items outside that tier**, updating all row switches in place with a smooth visual cascade wave, updating rail counts, and updating the bottom `#batchQueueDock` ("X changes selected · Review…")!
- **Already-applied items:** Items where `item.applied === true` remain visually marked `"Already applied"` (with check glyph) and are not redundantly queued as pending changes unless the user explicitly toggles one, while the preset summary notes e.g. `"8 already active · 4 queued to apply"` so beginners aren't confused when `"0 queued"` happens on an already-optimized PC!
- **Manual override (`Custom` state):** If the user manually flips any individual row switch after picking a preset so the selection no longer matches a tier, the preset bar smoothly highlights a discrete **`Custom`** indicator pill (or clears the active preset highlight and shows `Custom (N selected)`) without fighting the user. Clicking any preset tier again snaps right back to auto-selecting that tier.

### B. Exact Tier Definitions (Mapped to Actual `engine/scan.ps1` Item IDs)

1. **Performance Presets (`#perfPresetBar` on `#tab-perf`):**
   - **`Safe`** *(Beginner everyday speed — zero visual or mouse feel changes)*:
     `['perf-hags', 'perf-gpu-prio', 'perf-svchost', 'perf-ndu', 'perf-startup-edge', 'perf-startup-bloat', 'perf-ntfs']` plus `'perf-sysmain'` ONLY when `item.recommended` is true (SSD).
   - **`Recommended`** *(Default — full hardware-matched profile from `scanData`)*:
     All items where `Boolean(item.recommended)` is `true` (matches the adaptive hardware profiler for Desktop/Laptop, SSD/HDD, Ethernet/Wi-Fi, RAM size).
   - **`Gaming`** *(Max FPS & lowest input/network latency)*:
     Union of `Recommended` + `['perf-transparency', 'perf-throttling', 'perf-win32prio', 'perf-timer', 'perf-network-nagle', 'perf-mouse-raw']` (skipping `'perf-sysmain'` if HDD).
   - **`Advanced`** *(Power user — includes background indexer & troubleshooting options)*:
     Union of `Gaming` + `['perf-wsearch', 'perf-mpo', 'perf-fso']` — when `Advanced` is toggled on, show a calm 1-line inline InfoBar note right below the preset bar: *"Advanced includes troubleshooting switches (MPO & Fullscreen Optimizations). Expand any item with 'Heads up' before applying."*
   - **`Off`** *(Deselects all Performance changes)*.

2. **Privacy Presets (`#privacyPresetBar` on `#tab-tweaks`):**
   - **`Basic (No Ads)`** *(Stops Windows ads, promo app installs & tracking ID only — keeps AI, Widgets & menus normal)*:
     `['tweak-consumer-ads', 'tweak-ad-id', 'tweak-bing-start', 'tweak-file-ext']`
   - **`Recommended`** *(Default — stops ads, telemetry spying, Recall AI screenshots & Copilot clutter)*:
     `['tweak-consumer-ads', 'tweak-ad-id', 'tweak-bing-start', 'tweak-telemetry', 'tweak-recall', 'tweak-copilot', 'tweak-bg-apps', 'tweak-file-ext']`
   - **`Advanced (Strict)`** *(Maximum privacy + removes Widgets, GameDVR background recording, hibernation file & restores classic right-click menu)*:
     All 12 tweaks (`Recommended` + `['tweak-widgets', 'tweak-gamedvr', 'tweak-classic-menu', 'tweak-hibernation']`).
   - **`Off`** *(Deselects all Privacy changes)*.

3. **Apps Presets (`#appsPresetBar` on `#tab-bloat`):**
   - **`Recommended (Safe Junk)`** *(Removes promo/nagware/AI bloat while keeping Xbox gaming services, Camera & Store safe)*:
     Installed items where `Boolean(item.recommended)` is `true` AND `!item.id.startsWith('xbox-')` AND `item.id !== 'win-camera'`.
   - **`Advanced (All Bloat)`** *(Selects all installed removable preinstalled apps including Xbox overlays — shows a calm note: "Includes Xbox Game Bar overlays; untick Xbox items if you play PC Game Pass games.")*
   - **`Off`** *(Deselects all Apps)*.

*(Remove the old redundant header buttons `#btnSelectRecPerf`, `#btnSelectUnappliedTweaks`, `#btnSelectAllTweaks`, `#btnSelectAllBloat` or repurpose/null-guard them cleanly since the Preset Bar replaces them with much better 1-click toggles! Keep `#btnRevertDefaults` on Performance header.)*

---

## 2. True Beginner-Friendly UX ("Never Debloated a PC Before")

1. **Plain-English Human Copy + Beginner Safety Tags (`BEGINNER_CATALOG` in `public/app.js`)**:
   - Most first-time users don't know what `Ndu.sys`, `MMCSS`, `HwSchMode=2`, `ContentDeliveryManager`, or `WebView2` mean.
   - Create a clean `BEGINNER_CATALOG` dictionary in `public/app.js` keyed by item `id` covering all 18 Performance items, all 12 Privacy items, all 6 Edge items, all 10 Storage caches, and Xbox/OneDrive/Copilot app notes:
     - **Row primary title:** Clear, friendly human English (e.g., *"Let your GPU manage its own memory (Hardware GPU Scheduling)"*, *"Prioritize games for smoother frame rates"*, *"Combine background Windows services to save RAM"*, *"Stop Windows from recording AI screen snapshots (Recall)"*, *"Block Start menu ads & silent promo app installs"*, *"Restore classic full right-click menu"*).
     - **Row 1-line subtitle:** Plain benefit + safety note (e.g., *"Reduces stutter in modern games · Safe for all PCs"*, *"Turns off mouse acceleration for 1:1 FPS aim · Changes cursor feel"*, *"Keep unchecked if apps on your PC need embedded web login views"* for WebView2).
     - **Subtle plain tier/safety label inline after title:**
       - `Recommended` (neutral `--text-3`)
       - `Advanced` (subtle `--text-2`)
       - `Heads up` (`--warn-text`, ONLY on items with side-effects a beginner should know: `perf-mpo`, `perf-fso`, `perf-mouse-raw`, `tweak-hibernation` on laptops, `tweak-gamedvr` if they record clips, `edge-webview2`, `xbox-*` apps).
       - `Applied` (`--text-3` with check icon when `item.applied` is already true).
     - **Expandable Chevron Drawer (`"What this changes"`):** Smoothly expands to show:
       1. *Plain explanation:* 1–2 friendly sentences on why it helps and when to skip it.
       2. *Technical detail:* The original `item.description` / `item.reason` (registry path / service name) in clean secondary caption text so advanced users keep full transparency!

2. **Home Page "Choose a Mode" Quick-Start Cards (1-Click Guided Profiles)**:
   - Right under the Home Status Hero (or integrated cleanly above *"What Optimize will do"*), add **"Choose how to optimize"** — 4 clean selectable Fluent cards in a responsive 4-column grid (`role="radiogroup"`):
     1. **Balanced (Recommended)** — *"Safe speedups, stops ads & tracking, cleans temp caches."* (Sets Performance=`Recommended`, Privacy=`Recommended`, Apps=`Recommended`, Storage=`All safe caches`, Edge=`Recommended if installed, WebView2 untouched`).
     2. **Gaming Boost** — *"Max FPS, lower input/network latency, frees background RAM & caches."* (Sets Performance=`Gaming`, Privacy=`Recommended` + `tweak-gamedvr`, Apps=`Recommended`, Storage=`All`).
     3. **Privacy & No AI** — *"Turns off Recall, Copilot, telemetry, Start ads & Bing web search."* (Sets Performance=`Off`, Privacy=`Advanced`, Apps=`Copilot/AI/Widgets/Bing apps`, Storage=`Off`, Edge=`Off`).
     4. **Disk Cleanup Only** — *"Frees gigabytes of leftover caches & temp files without changing settings."* (Sets Storage=`All`, everything else=`Off`).
   - Clicking any Goal Card **immediately auto-selects** those presets across the entire app, smoothly animates the hero counter (`"X improvements ready · frees about Y MB"`), updates the per-area counts under *"What Optimize will do"*, and keeps **"Review & Optimize…"** (`#btnOptimizeEverythingNow`) ready so one more click shows the exact plain-English checklist!

3. **Dismissible Beginner Reassurance Strip on Home (`#beginnerGuideCard`)**:
   - A calm, friendly 3-step horizontal card on Home (remembers dismissal in `localStorage.getItem('winpurge-guide-dismissed')`, with a `"How it works"` link in Home header to reopen anytime):
     - **1. Pick a mode** — *Choose Balanced, Gaming, Privacy, or customize any section.*
     - **2. Review in plain English** — *Nothing runs automatically. You approve every change first.*
     - **3. Easy to undo** — *Creates a Windows Restore Point first, plus 1-click Restore Defaults.*

---

## 3. High-Value New Features (Practical, Offline, Zero Bloat)

1. **Instant Global Search / Quick Find (`Ctrl+K` + Search Button in Sidebar)**:
   - Add a sleek Fluent search trigger button right below the brand in the left navigation pane: `Search settings & apps…` with `Ctrl K` hint (`#btnOpenQuickFind`).
   - Opens `#quickFindDialog` (native `<dialog>` Fluent palette):
     - Instant live search across **every** Performance setting, Privacy setting, Preinstalled App, Edge item, Storage cache, and Navigation page — matching both technical terms (`hags`, `svchost`, `telemetry`, `copilot`, `edge`) AND beginner keywords (`fps`, `lag`, `stutter`, `mouse`, `ads`, `ai`, `ram`, `space`, `right click`)!
     - Each result row lets the user **toggle the switch/checkbox directly inside search** OR click `"Go to section"` to jump straight to and highlight that card!

2. **Before -> After Impact Preview (Home Hero & Review Dialog)**:
   - Display clear, honest impact pills/metrics inside the Review Dialog header (and Home summary):
     - **Space to free:** exact formatted bytes from selected Storage + Apps + Edge items.
     - **Est. background RAM saved:** realistic estimate based on selected RAM/startup/background items (e.g., `svchost`, `startup-edge`, `startup-bloat`, `sysmain`, `widgets`, `bg-apps`, `edge`).
     - **Optimization score:** `current% → projected%` (computed using the exact same weights as `scan.ps1`: Perf 45%, Privacy 30%, Edge 15%, Cache 10%!).
     - **Safety status:** clearly shows `"Restore point will be created"` (or `"Dry run — simulation only"` / `"Restore point off"` with a quick toggle link right inside the Review Dialog!).

3. **Save / Load My Preset (`.json`) & 1-Click Undo Card in Settings**:
   - Under **Settings** (`#tab-settings`), add a **"Presets & recovery"** group:
     - **Export my selection (`.json`)** (`#btnExportPreset`): downloads the user's current selected IDs & mode as `winpurge-preset.json` so they can reuse it on another PC or after formatting Windows.
     - **Import preset (`.json`)** (`#btnImportPreset` + hidden `<input type="file" accept=".json">`): loads a saved preset file, validates known IDs against `scanData`, selects them, and opens the Review dialog!
     - **Restore Windows defaults** (`#btnSettingsRevertDefaults`): triggers `#revertConfirmDialog` right from Settings too, so beginners always know where the "Undo tuning" button lives.

---

## 4. Tasteful, Fluid Animations ("Good Animations" — Windows 11 Fluent Craft, Zero Slop)

Upgrade `@layer motion` in `public/styles.css` and `public/app.js` so interactions feel **alive, responsive, and buttery smooth** while staying strictly inside the Windows 11 dark crimson aesthetic:

1. **Sliding Active Pill on Sidebar & Preset Bars (`position-anchor` / FLIP Glide):**
   - Left nav active crimson bar (`3px x 18px`) glides smoothly (`220ms cubic-bezier(0.22, 1, 0.36, 1)`) between tabs.
   - Each **Preset Mode Bar** (`#perfPresetBar`, `#privacyPresetBar`, `#appsPresetBar`) has a smooth sliding pill background behind the active preset button (`anchor-name` + `position-anchor` with `transition: inset 220ms cubic-bezier(0.22, 1, 0.36, 1)` and clean `@supports not` fallback)!
2. **Tactile Auto-Select Switch Wave & Card Highlight:**
   - Custom-styled Windows 11 toggle switch (`input[type="checkbox"][switch]`) with smooth sliding circular thumb (`transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), background-color 150ms ease`).
   - When a user clicks a **Home Goal Card** or a **Preset Tier Toggle** (`Safe` / `Recommended` / `Gaming` / `Advanced`), rows whose selection state changed receive a subtle staggered `.is-auto-toggled` crimson-tint highlight pulse (`animationDelay = Math.min(idx, 12) * 16ms`, duration `380ms`) so the user visually sees switches snapping into place!
3. **Smooth Rolling Numbers (`animateCounter` with `requestAnimationFrame`):**
   - Hero improvement count, estimated space freed, projected score `XX% → YY%`, and Review button count smoothly interpolate over `260ms` (`tabular-nums`).
4. **Crisp Directional View Transitions (`document.startViewTransition`):**
   - Page switches morph `#mainPane` (`view-transition-name: panel-stage`) with directional `14px` vertical slide + fade (`220ms cubic-bezier(0.16, 1, 0.3, 1)`).
   - Switching devices (`CPU`, `Memory`, `Disk`, `Network`, `GPU`) in Health's Task Manager split smoothly crossfades & slides `#healthDeviceDetail` (`160ms`).
5. **Smooth Intrinsic Expanders (`interpolate-size: allow-keywords`):**
   - Every setting card's `"What this changes"` drawer and Home's `"Hardware & profile"` `<details>` smoothly animate height `0 <-> auto` over `200ms cubic-bezier(0.22, 1, 0.36, 1)` with a `180deg` chevron rotation.
6. **Top-Layer Dialogs & Floating Review Bar (`@starting-style` + `overlay` + `allow-discrete`):**
   - `#reviewDialog`, `#quickFindDialog`, `#consoleModal`, and `#revertConfirmDialog` animate smoothly from `opacity: 0; transform: translateY(8px) scale(0.985)` with backdrop fade.
   - `#batchQueueDock` slides up smoothly from `translateY(16px); opacity: 0` when `>= 1` change is selected, and glides down cleanly when cleared.
7. **Live Bar & Sparkline Polish:**
   - Health & Home horizontal usage bars smoothly glide (`transition: width 360ms cubic-bezier(0.22, 1, 0.36, 1)`).
   - **Accessibility Guard:** All spatial transforms, auto-toggle ripples, and view-transition slides are strictly wrapped in `@media (prefers-reduced-motion: no-preference)` (and checked via `prefersReducedMotion()` in JS). Zero flashes > 3Hz, zero elements stuck at `opacity: 0`.

---

## 5. Technical & Verification Rules
- Preserve all backend routes (`/api/health`, `/api/session-token`, `/api/scan`, `/api/telemetry/stream`, `/api/execute`, `/api/best-config`, `/api/revert`, `/api/flush-ram`, `/api/relaunch-admin`, `/api/job`) and `X-WinPurge-Token`.
- Preserve 1Hz SSE in-place DOM patching (`renderHealthTab`) without tearing down chart SVGs on tick.
- **IMPORTANT:** Do **NOT** launch headless `brave.exe`/`chrome.exe`/`msedge.exe` `--screenshot` from `run_command` (the open 1Hz SSE `EventSource` prevents headless `--virtual-time-budget` from exiting and hangs!). Static verification only in the implementer; the controller's dedicated `browser` subagent performs live visual QA.
- Run before committing:
  1. `node --check public/app.js` -> exit `0`
  2. Node DOM-ID parity check (0 missing unguarded IDs, 0 duplicate IDs)
  3. Node WCAG 2.1 AA contrast check across Dark & Light mode token pairs (text >= 4.5:1, control borders >= 3:1)
  4. CSS brace balance = `0` and 0 external `http://` / `https://` assets.
