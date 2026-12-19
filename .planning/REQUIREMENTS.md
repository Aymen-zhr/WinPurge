# Requirements — WinPurge Crimson Blood Cockpit UI Redesign

## R1: Theme, Color System & Logo Identity
- **R1.1**: Pitch-black void primary canvas (`#000000`), `#050507` sidebar rail, `#0a0a0d` surface cards, `#181316` subtle pill/track surface, `#030304` log/chart ground.
- **R1.2**: Crimson-blood accent hierarchy (`#c8102e` primary fill / `#dc143c` hover / `#ff4d63` accent text/charts / `#e11d48` non-text glow), dark mode default with no FOUC via inline `<head>` theme sync + `<meta name="color-scheme">` + CSS `light-dark()`.
- **R1.3**: High-contrast Alabaster & Deep Crimson (`#9f1239`) Light mode preserved behind `#btnThemeToggle`.
- **R1.4**: WCAG 2.1 AA contrast compliance verified across both themes: >= 4.5:1 normal text, >= 3.0:1 interactive borders/focus rings/scrollbar thumbs (`scrollbar-width: auto` or accessible thumb), >= 3.0:1 large text & SVG data strokes.
- **R1.5**: Generate matching Crimson Blood & Obsidian emblem to `public/logo.png`, `public/favicon.ico`, `WinPurge.ico`, and recompile `WinPurge.exe`.

## R2: Cleaner Layout & Bug Remediation
- **R2.1**: Unify Overview `PC Score` (`#healthScoreText`) and Sidebar/Health badge (`#navBadgeHealth`) to display consistent `overallHealthScore`, showing `Opt XX%` cleanly in sub-copy so two conflicting percentages never appear.
- **R2.2**: Replace cramped stacked `metric-cell-dual` in Overview Column 4 with a symmetrical 4-column metric strip (`CPU Load`, `GPU Temp/Load`, `Memory`, `PC Health`) plus a sleek dedicated **Storage & Space Reclaim Bar** row directly beneath/integrated cleanly so nothing wraps awkwardly or truncates sublabels (`161 procs · 50%`).
- **R2.3**: Clean up sidebar spec alignment (`dt` / `dd` separation and spacing) so long CPU/RAM/SSD strings never collide with left labels.
- **R2.4**: Widen `.tab-panel` (`74rem`) and tighten vertical header/context stacks (`#tab-perf` Top RAM + Profile bar merged slimly; eliminate orphan wrapping `"15 recommended"` badge).
- **R2.5**: Eliminate duplicated description + rationale walls on `#tab-perf` and `#tab-bloat`/`#sub-tweaks` toggle rows (show concise single description line + compact distinct hardware note badge/line only when non-redundant).

## R3: Real-Time Charts & Visual Polish
- **R3.1**: Fix System Balance radar SVG (`patchRadarChart`) `viewBox="0 0 320 244"` and centered geometry (`cx=160, cy=122, maxR=68, labelR=88`) so `"Privacy 100%"` and all outer labels never clip.
- **R3.2**: Fix Per-Thread CPU matrix (`renderPerCoreMatrix`) column count (`--core-cols` computed cleanly for thread count, e.g., 6 columns for 12 threads -> symmetric 6x2 grid with zero orphan empty slots).
- **R3.3**: Upgrade 60s SVG sparklines (`patchInteractiveChart`) with smooth crimson SVG `<linearGradient>` area fills, subtle grid hairlines, glowing active endpoint dot, and crisp tooltip contrast.
- **R3.4**: Rebalance Network Real-Time full-width layout on desktop (`health-chart-card-net`) so chart & 4-column metadata grid align cleanly with zero 45% dead whitespace block.
- **R3.5**: Cleanly shorten/format Drive and NIC adapter names in metadata cells with `title` tooltips to eliminate mid-word ellipsis truncation (`Intel(R) Ethernet Co...`, `SanDisk X400 M.2 2...`).

## R4: Live Browser Verification
- **R4.1**: `node --check public/app.js` and DOM ID audit pass with zero errors.
- **R4.2**: Recompile `WinPurge.exe` cleanly (`exit 0`).
- **R4.3**: Start live server and visually inspect dark + light themes across all tabs (Overview, PC Health, Performance, Microsoft Edge, Disk Cleanup, Apps & Privacy) at `1280x860` and narrow container width via live Chromium `browser` subagent, confirming zero clipping, contrast compliance, live 1Hz updates, and interactive hover tooltips.
