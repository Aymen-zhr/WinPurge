# WinPurge — Project Overview (GSD Track)

## Vision
Transform WinPurge's desktop control center (`public/`, `WinPurge.ico`, `WinPurge.exe`) into an ultra-clean, pitch-black and crimson-blood Command Cockpit grounded in native modern web standards (`modern-web-guidance`), full WCAG 2.1 AA contrast compliance, and seamless 1Hz real-time telemetry visualization.

## Core Identity
- **Theme**: Pitch Black (`#000000` canvas, `#050507` rail, `#0a0a0d` surface) + Crimson Blood (`#c8102e` primary actions, `#dc143c` hover, `#ff4d63` accent text/telemetry stroke) by default, with a high-contrast Alabaster + Deep Crimson (`#9f1239`) Light mode toggle preserved without FOUC.
- **Architectural Paradigm**: Precision native desktop utility — hairline surfaces, symmetrical layout grids, zero redundant text duplication, zero chart/label clipping, zero external CSS/JS dependencies.
- **Logo & Binary**: Matching Crimson Blood & Obsidian emblem (`public/logo.png`, `public/favicon.ico`, `WinPurge.ico`) embedded into recompiled `WinPurge.exe`.

## Constraints
- Preserve all existing DOM element IDs wired by `public/app.js` and backend endpoints in `server.js` (`/api/health`, `/api/session-token`, `/api/scan`, `/api/telemetry/stream`, `/api/execute`, `/api/best-config`, `/api/revert`, `/api/flush-ram`, `/api/relaunch-admin`).
- Preserve 1Hz SSE in-place DOM patching (`renderHealthTab` and sub-patchers) with zero `innerHTML` teardown per tick.
- Preserve CSRF token (`X-WinPurge-Token`) integration and Windows Forced Colors (`forced-colors: active`) accessibility.
