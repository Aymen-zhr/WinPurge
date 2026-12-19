# GSD Roadmap — WinPurge V2 Complete Re-Organized & Animated Crimson UI

## Wave Overview
| Phase / Wave | Focus | Key Deliverables | Status |
|---|---|---|---|
| **Phase 1 (Complete — Baseline)** | Crimson Cockpit V1 & Shield Emblem | `b910312`, `e7c0d64`, `e0466e1`, `cd4788f` (emblem, `WinPurge.exe`, initial Pitch Black tokens, radar/chart fixes) | Done |
| **Phase 2 (Current Gate)** | Complete Architecture, Motion & Overhaul Plan | Updated `.planning/*`, `docs/superpowers/plans/2026-12-19-winpurge-complete-ui-overhaul-plan.md` + User/Spec alignment | Ready for Review |
| **Phase 3 (Wave 1)** | Re-Organized Semantic Shell & Top Command Bar | `public/index.html` overhaul (Command Topbar, `#safetySettingsPopover`, 3-group Rail + promoted `tab-tweaks`, Hero + Domain Matrix Command Center, Contextual `#batchQueueDock`, Lucide inline SVG icons) | Planned |
| **Phase 4 (Wave 2)** | Obsidian HUD Visual System & Native Motion Engine | `public/styles.css` modular `@layer` rewrite (Obsidian glass strata, WCAG AA tokens, `linear()` springs, `@starting-style`, `interpolate-size`, `position-anchor`, directional `::view-transition-*`, stagger, reduced-motion safety, responsive layout fix) | Planned |
| **Phase 5 (Wave 3)** | View Transitions Controller, Anchors, WAAPI & Domain Renderers | `public/app.js` updates (`switchTab` View Transition + focus routing, popover & dock orchestration, standalone `tab-tweaks`, hero summary metrics, stagger & scan WAAPI effects, `canTransitionDisplay` & fallback guards) | Planned |
| **Phase 6 (Wave 4)** | Verification, Reduced-Motion & Multi-Viewport Browser QA | Automated JS/DOM checks + live Playwright/Chromium inspection across all 7 tabs, dark & light modes, queue dock transitions, `640px` & `1280x860` viewports, and final git commit/push | Planned |
