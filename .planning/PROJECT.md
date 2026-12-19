# WinPurge — Project Overview (GSD Track — V2 Complete UI & Motion Overhaul)

## Vision
Transform WinPurge's desktop utility (`public/`, `WinPurgeLauncher.cs`) from a basic multi-panel tool into a cohesive, architectural **Obsidian Sentinel** desktop control center — re-organizing every screen so each feature sits in its exact domain, pairing a layered **Crimson Blood & Pitch Black** hardware HUD visual system with smooth, hardware-accelerated native CSS/WAAPI animations, WCAG 2.1 AA contrast compliance, and zero external library bloat.

## Core Identity
- **Theme**: True Pitch Black void (`#000000`), carbon-obsidian rail (`#050507`), directional obsidian elevated panels (`#0d0c0f` -> `#070709`), hairline crimson rim-lighting (`rgba(220, 20, 60, 0.28)`), and blood-crimson accent tokens (`#c8102e` primary CTA, `#dc143c` active glow, `#ff4d63` readable crimson text >= 4.5:1 on obsidian), with a matching high-contrast Alabaster & Deep Crimson (`#9f1239`) Light mode toggle preserved via FOUC-free `light-dark()`.
- **Information Architecture ("Everything in Its Place")**:
  1. **Persistent Top Command Bar**: Branding + Privilege Elevation CTA (left), Always-on 1Hz Live Hardware Ticker (`CPU`, `GPU`, `RAM`, `Health`) (center), and Utility/Safety Suite (`Rescan`, `Execution Log`, `Execution Options Popover` for Restore Point/Live Terminal/Dry-Run, `Theme Toggle`) (right).
  2. **Categorized Left Navigation Rail**: Cleanly grouped into **Diagnostics** (`Command Center`, `Live Telemetry`), **Optimize & Tune** (`Hardware Tuning`, `Privacy & System UI`), and **Clean & Remove** (`Bloatware Apps`, `Edge Removal`, `Disk Cleanup`) with a sliding anchor-positioned crimson rail indicator + compact Detected Rig spec card at bottom.
  3. **Contextual Staging Action Pill**: Appears smoothly only when 1+ actions are queued across domains; eliminates footer bar clutter on read-only Overview and Telemetry views.
- **Native Motion Engine**: Zero-dependency GPU-composited animations using View Transitions API (`document.startViewTransition` with `forward`/`backward` directional types), Anchor Positioning (`position-anchor: --active-nav`), `linear()` spring physics curves, `@starting-style` + `overlay` top-layer dialogs/popovers, `interpolate-size: allow-keywords` intrinsic accordions, and staggered `sibling-index()` / WAAPI reveals, all strictly guarded for `prefers-reduced-motion`.

## Constraints
- Preserve all backend API endpoints and `X-WinPurge-Token` CSRF protection in `server.js` (`/api/health`, `/api/session-token`, `/api/scan`, `/api/telemetry/stream`, `/api/execute`, `/api/best-config`, `/api/revert`, `/api/flush-ram`, `/api/relaunch-admin`, `/api/shutdown`, `/api/job`).
- Preserve all interactive functionality in `public/app.js` (1Hz SSE live patching without SVG DOM teardown, chart hover tooltips, adaptive hardware profile detection, dry-run/restore-point/terminal execution streaming).
- Zero external runtime frameworks/CDNs (offline desktop `.exe` compatibility via `WinPurgeLauncher.cs`).
