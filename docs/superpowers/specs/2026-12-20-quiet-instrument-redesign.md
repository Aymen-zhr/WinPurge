# WinPurge — "Windows 11 Native, Pitch Black" Redesign Spec (v2, supersedes v1 of this file)

User decisions (2026-12-20):
1. **Look:** Windows 11 native — like Settings / Task Manager — but pitch black with crimson accents.
2. **Flow:** Guided. Open the app → one clear "Your PC" summary → a single **Optimize** button that
   shows exactly what will change before applying. Detailed lists live behind **Customize**.

User feedback that triggered this: "the whole ui/ux looks ai slop" (said 3×). Diagnosis of f35a92c:
cards-in-cards, chip/pill overload, corner brackets, background grid + red glow, crimson + teal +
yellow, uppercase spaced micro-labels, monospace number boxes, jargon ("Command Center",
"Domain Command Matrix", "13 staged across 3 modules"), hardware repeated 4–5× per screen,
4 filled red CTAs at once, multiple competing ways to apply things, 2–3-line descriptions full of
registry values.

## 1. Hard bans (any hit = fail)
- No corner brackets, background grid/noise, radial glows, glow `box-shadow`, `text-shadow`,
  inset bevels, gradients on surfaces/buttons.
- No card nested inside a card. No bordered chip groups. No icon inside a filled/bordered square.
- No uppercase + letter-spacing labels. Sentence case everywhere.
- No monospace outside the activity log.
- No teal, no yellow/amber fills. Amber only as text for a warning word.
- No hover lift/scale, no spring bounce, no staggered cascades.
- Max ONE filled crimson button visible at a time.
- No jargon names. Plain words.

## 2. Windows 11 (Fluent) language, pitch black
Fluent rules to follow: Segoe UI Variable type ramp, 4px control radius / 8px overlay radius,
single-level "settings cards" (rows with subtle fill, stacked with 4px gaps, grouped under a
14px semibold group header), expander rows with a chevron, toggle switches with "On"/"Off" text to
their left, left navigation pane with a short vertical accent pill on the selected item,
InfoBar for status messages, ContentDialog for confirmations.

| Token | Dark (default) | Light |
|---|---|---|
| `--bg` app background | `#000000` | `#f3f3f3` |
| `--card` settings card / row fill | `#0e0e0f` | `#ffffff` |
| `--card-hover` | `#151517` | `#f9f9f9` |
| `--card-stroke` 1px | `#1c1c1f` | `#e5e5e5` |
| `--nav-selected` / `--nav-hover` | `#141416` / `#0f0f11` | `#eaeaea` / `#efefef` |
| `--control` (standard button, switch off track, input) | `#1a1a1d` | `#fbfbfb` |
| `--control-stroke` (≥3:1 vs its bg) | `#5c5c64` | `#8a8a8a` |
| `--text` | `#ffffff` | `#1a1a1a` |
| `--text-2` | `#c5c5c9` | `#5d5d5d` |
| `--text-3` (≥4.5:1) | `#8e8e96` | `#6e6e6e` |
| `--accent` (fill; white text ≥4.5:1) | `#d1123a` | `#b00f31` |
| `--accent-hover` / `--accent-press` | `#e0183f` / `#b80f33` | `#c41237` / `#990d2b` |
| `--accent-text` (text/lines/pill on bg) | `#ff4060` | `#b00f31` |
| `--warn-text` | `#f5a524` | `#9d5d00` |
| `--critical-text` | `#ff4060` | `#b00f31` |
Good/healthy states are **neutral** (`--text-2` + a check glyph), never green/teal.
Verify every pair with a Node contrast script; nudge hex minimally if anything fails.

Type (`"Segoe UI Variable Display"` for ≥20px, `"Segoe UI Variable Text", "Segoe UI", system-ui`
otherwise): Title 28/600, Subtitle 20/600, Body-strong 14/600, Body 14/400, Caption 12/400.
Numbers `tabular-nums` in the same font. Spacing 4/8/12/16/24/32/48.

## 3. Shell (no custom topbar — the native window title bar is enough)
- **Navigation pane** (left, 280px desktop, `--bg`): top = logo 24px + "WinPurge" 14/600, under it
  caption `--text-3` "Administrator" or a hyperlink-style button "Run as administrator"
  (`#adminBadge` / `#btnElevateAdmin` behaviour). Items 36px tall, 4px radius, icon 16px + label
  14px. Selected = `--nav-selected` fill + 3px×16px `--accent` pill vertically centred on the left
  edge (keep the anchor-positioned indicator; it glides 150ms). Counts: caption `--text-3`
  right-aligned, no box.
- **Nav items (visible labels; keep element IDs):**
  - **Home** (`tab-home`)
  - **Health** (`tab-health`)
  - group header caption "Customize" (`--text-3`, not a tab, not focusable)
  - **Performance** (`tab-perf`), **Privacy** (`tab-tweaks`), **Apps** (`tab-bloat`),
    **Microsoft Edge** (`tab-edge`), **Storage** (`tab-space`)
  - pinned at the bottom: **Settings** (new `tab-settings`, add to the tablist/`TAB_ORDER` last)
- **Settings page** (new) holds what the topbar/popover used to: Theme (radio: Dark / Light),
  Safety (switch cards: "Create a restore point before changes" `#chkRestorePoint`,
  "Show live PowerShell window" `#chkShowTerminal`, "Dry run — simulate only" `#chkDryRun`),
  "Activity log" card with an "Open" button (`#btnOpenConsole`), About (version, admin state).
  Remove the topbar, the live ticker pills, `#safetySettingsPopover` and its button
  (null-guard JS). Theme toggle `#btnThemeToggle` may become the radio group (keep the
  `winpurge-theme` localStorage key + FOUC script).
- **Page header:** breadcrumb-free Title 28/600 + Caption/Body `--text-2` line; actions right.
- Rescan lives on the Home header as a standard button ("Rescan", `#btnRescan`).
- 640px: nav pane collapses to a 48px icon-only rail (labels as `title`/aria-label); content full width.

## 4. Home — the guided flow (rebuild; keep IDs, move freely)
1. **Header:** Title = profile/PC name (e.g. "Desktop · RTX 4060"), Body `--text-2` =
   "Windows 11 Pro · i5-12400F · RTX 4060 · 16 GB" (the ONLY hardware line on this page).
   Right: "Rescan" standard button.
2. **Status hero** (one card, full width): large Subtitle text that reads like a sentence:
   - issues found → "13 improvements available" + Body "Frees about 358 MB and tunes your PC for
     gaming. Nothing is changed until you review it."
   - nothing to do → "Your PC is optimized" + "Last checked just now."
   Right side: the ONE primary button **"Optimize…"** (`#btnOptimizeEverythingNow`) which opens
   the Review dialog (section 6), never executes directly.
3. **"What Optimize will do"** group (settings cards, 4px gaps): one row per area with icon, title,
   one-line plain summary, right side caption count/size + chevron; the whole row navigates to that
   Customize page:
   Performance ("2 tweaks for your hardware"), Apps ("1 preinstalled app"), Storage ("358 MB of
   caches"), Microsoft Edge ("Already removed" or "Installed · can be removed"),
   Privacy ("12 of 12 applied"). Areas with nothing to do show a neutral check + "Done".
4. **"Right now"** group: one card with 4 inline stats separated by hairlines — CPU, Memory, GPU
   temp, Health — Caption label, Subtitle value, Caption sub; 2px bar `--text-3`, `--accent` only
   ≥85%. "Free up memory" hyperlink-style button (`#btnFlushRamTop`). "View details" link → Health.
5. **"This PC"** group: expander card "Hardware & profile" (collapsed by default) containing a
   2-column definition list (CPU, GPU, Memory, Storage, Board, Network — move `#hwCpuShort`… here),
   the profile tagline, and "Why these settings" decision rows (`#profileDecisionsPreview`) as plain
   label/value rows. `#btnApplyProfileTop` becomes a standard button inside it or is removed
   (null-guard) since Optimize covers it.
6. Remove the old domain card matrix's per-area execute buttons from Home (Remove Edge / Clean Junk
   / Remove Slop / Apply Config). One path to apply: Review dialog. Keep their element IDs only if
   JS needs them; otherwise null-guard.

## 5. Customize pages (Performance, Privacy, Apps, Microsoft Edge, Storage)
- Header: Title + one Body line. Right: standard "Select recommended" / "Select all" as needed.
  NO apply button in the header.
- Content: settings cards, one per item, 4px gaps, grouped by category with group headers (e.g.
  Performance: Graphics, Memory, CPU & network). Category filter pills are removed — the groups
  replace them.
- Card layout: left icon optional (16px, no box); title Body 14; one line Caption `--text-2`
  (clamped to 1 line); status as Caption right after the title: "Applied" (`--text-3` + check),
  "Optional" (`--warn-text`). Right: Windows toggle with "On"/"Off" text, or a checkbox for
  removals (Apps/Storage/Edge). If the item has rationale, the card is an **expander** (chevron
  button, 32px) revealing the full description + reasons with an `interpolate-size` height
  transition. Remove all "Why"/"Details"/"Default"/"Active" pills.
- Apps page: search box (Fluent TextBox), "Installed only" toggle; list cards with app name, size
  caption, checkbox.
- Storage page: each cache as a card with size right-aligned (Body-strong) and a checkbox; a total
  line at top "358 MB can be freed".
- Performance: remove the Top RAM chips strip and the profile note bar.
- **Pending changes bar** (replaces the dock, keep `#batchQueueDock` id): Fluent InfoBar pinned to
  the bottom of the content area: "3 changes selected" + "Clear" (standard) + **"Review…"**
  (primary, opens the Review dialog). Hidden at 0. While visible it is the only primary button.

## 6. Review dialog (new; the single way to apply anything)
Fluent ContentDialog (native `<dialog>`, 8px radius, `--card`, max 640px wide, max 80vh with
scrolling body):
- Title: "Review changes"; Body: "These changes will be applied to this PC. A restore point is
  created first." (reflect actual `#chkRestorePoint` / dry-run state).
- Body: grouped list (Performance / Privacy / Apps / Microsoft Edge / Storage) of every selected
  item: checkbox (checked) + title + caption (size or effect). Unchecking removes it from the
  selection Sets. Group headers show counts. Total line: "13 changes · frees about 358 MB".
- Footer: "Cancel" (standard) + **"Apply 13 changes"** (primary; label updates live; disabled at 0).
  If Dry run is on, the label is "Simulate 13 changes".
- Opening from Home's "Optimize…" first calls the existing recommended-defaults selection
  (`applyRecommendedDefaults` / best-config set logic) so the dialog shows the recommended plan.
  Applying runs the existing execute path (`executePayload` / `runBestConfig` — choose the one that
  matches the selected Sets; preserve the restore-point/terminal/dry-run options and the
  `X-WinPurge-Token` POST). Then the Activity dialog (existing `#consoleModal`, restyled) shows
  progress; on completion show an InfoBar on Home: "Done — 13 changes applied, 358 MB freed."
  (+ "Restart recommended" when relevant).
- `#revertConfirmDialog` restyled as a ContentDialog; "Restore defaults" lives in Settings or as a
  standard button on the Performance header.

## 7. Health — Task Manager "Performance" style
- Left column (240px): selectable list of devices — CPU, Memory, Disk (C:), Network, GPU — each
  row: name Body, caption value (e.g. "12%  2.5 GHz"), and a tiny 48×28 sparkline (same data
  history). Selected row = `--nav-selected` fill + accent pill. Keyboard: listbox/tablist semantics.
- Right: selected device's Title (e.g. "CPU") + model caption, one large chart (60 s,
  1.5px `--accent-text` line, `--card-stroke` gridlines, ≤6% area fill, no glow dot), and a
  stats grid below (Caption label / Body-strong value, Task-Manager style: Utilization, Speed,
  Processes, Uptime, Cores/Threads…). CPU view includes the per-core mini graphs; GPU view
  includes VRAM; Memory view includes top processes as a plain table; Disk includes drives;
  Network includes rx/tx. Battery appears as a device only if present.
- Above the device view, a compact "Health score" card: score number (Subtitle) + status text +
  the six subsystem rows as label + thin neutral bar + value (bar `--accent` <60, `--warn-text`
  60–79). Drop the radar chart. Diagnostics become an InfoBar-style list of plain rows, each with
  an action link when applicable.
- Keep the 1Hz SSE in-place patching for every visible number/path; switching devices must not
  restart the stream or rebuild SVGs per tick (patch the selected chart; sparklines patch too).
- Live toggle + Refresh as standard controls in the Health header.

## 8. Motion (subtle, Fluent-like)
Page change: content fades in + rises 8px over 167ms (`cubic-bezier(0,0,0,1)`), old fades 83ms
(keep view transitions + focus routing). Nav pill glide 167ms. Dialog: scale .98→1 + fade 167ms,
`@starting-style` + `overlay` + `allow-discrete`, backdrop fade. InfoBar entry fade+4px. Expander
height via `interpolate-size` 167ms. Colors 83ms. All spatial motion inside
`prefers-reduced-motion: no-preference`. No springs, no stagger, no WAAPI pulses.

## 9. Must keep
All backend endpoints and `X-WinPurge-Token`; 1Hz in-place SSE; every element ID app.js reads
(move freely; null-guard anything removed); keyboard tablist nav + focus routing; forced-colors;
WCAG AA (text ≥4.5:1, controls ≥3:1) in both themes; offline, no external fonts/CDNs; 640px layout.
