---
name: "WinPurge Crimson"
description: "High-craft Crimson Blood and Pitch Black design system for WinPurge, an effortless Windows 11 PC optimizer and debloater built for everyday gamers and first-time users."
---

## Overview

WinPurge is a Windows 11 desktop PC optimizer and debloater built for everyday PC gamers and regular Windows users who have never debloated a PC before. The interface must feel **Effortless, Safe, and Jaw-Droppingly Premium**—never a dry flat gray settings form, and never cluttered with cheap multi-color sci-fi HUD badge soup.

The visual direction pairs **obsidian pitch-black** tonal surfaces with **crimson blood** focal accents, dimensional surface craft, crisp 1px structural hairlines, and high-legibility geometric typography. Every technical system action is translated into calm, plain-English explanations with reversible safety cues.

## Colors

The palette is a dedicated dark-mode system anchored in deep obsidian neutrals (`#0E0E12` to `#2A292E`) and vibrant crimson blood (`#D91E36` / `#E4283D`). Crimson is reserved for primary actions, active navigation states, score progress, and selected optimization switches. Semantic status colors (`success`, `warning`, `error`) are used strictly for system health, restore-point readiness, and caution callouts.

```yaml
colors:
  primary: "#FFB3B1"
  on-primary: "#680011"
  primary-container: "#D91E36"
  on-primary-container: "#FFF1F0"
  secondary: "#FFB3B3"
  on-secondary: "#680016"
  secondary-container: "#8B1E2B"
  on-secondary-container: "#FF9E9F"
  tertiary: "#FFB2B7"
  on-tertiary: "#67001B"
  tertiary-container: "#D5264A"
  on-tertiary-container: "#FFF1F1"
  error: "#FFB3B0"
  on-error: "#670211"
  error-container: "#881D24"
  on-error-container: "#FFDAD8"
  success: "#4AE176"
  on-success: "#003915"
  success-container: "#005321"
  on-success-container: "#6BFF8F"
  warning: "#FFB95F"
  on-warning: "#472A00"
  warning-container: "#653E00"
  on-warning-container: "#FFDDB8"
  background: "#0E0E12"
  on-background: "#E4E1E7"
  surface: "#131317"
  surface-dim: "#0E0E12"
  surface-bright: "#39393D"
  surface-container-lowest: "#0E0E12"
  surface-container-low: "#18181D"
  surface-container: "#1F1F24"
  surface-container-high: "#2A292E"
  surface-container-highest: "#353439"
  on-surface: "#E4E1E7"
  surface-variant: "#303034"
  on-surface-variant: "#C8C5CB"
  outline: "#5F5E63"
  outline-variant: "#2C2B30"
  crimson-glow: "#E4283D"
  crimson-deep: "#680011"
  crimson-tint: "#2B1217"
  neutral-muted: "#929095"
```

## Typography

A three-font technical pairing: **Space Grotesk** for display scores, section headings, and interactive card titles; **Ubuntu** for calm, human-friendly plain-English explanations and navigation labels; and **Space Mono** for hardware specs, telemetry readouts, keyboard shortcuts, and Windows registry paths. All numeric metrics and telemetry figures use `tabular-nums`.

```yaml
typography:
  display-lg:
    fontFamily: "Space Grotesk"
    fontSize: 48px
    fontWeight: 700
    lineHeight: 52px
    letterSpacing: -1px
  display-lg-mobile:
    fontFamily: "Space Grotesk"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.5px
  display-md:
    fontFamily: "Space Grotesk"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 40px
    letterSpacing: -0.75px
  display-md-mobile:
    fontFamily: "Space Grotesk"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 32px
    letterSpacing: -0.5px
  headline-lg:
    fontFamily: "Space Grotesk"
    fontSize: 24px
    fontWeight: 700
    lineHeight: 30px
    letterSpacing: -0.25px
  headline-md:
    fontFamily: "Space Grotesk"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.1px
  title-md:
    fontFamily: "Space Grotesk"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  body-md:
    fontFamily: "Ubuntu"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Ubuntu"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Space Grotesk"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Ubuntu"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.2px
  mono-sm:
    fontFamily: "Space Mono"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

Designed for a crisp **1280x860** Windows desktop application frame with a fixed `240px` left navigation rail and a fluid main workspace (`1040px`). Bento grids and setting groups use a strict `4px`/`8px` spacing scale so telemetry tiles, mode cards, and optimization switches align on a single geometric grid.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 24px
  section: 32px
  page-margin: 24px
```

## Elevation & Depth

Depth is achieved through **tonal layering** (`surface-container-lowest` `#0E0E12` app shell, `surface` `#131317` main canvas, `surface-container-low` `#18181D` and `surface-container` `#1F1F24` cards) paired with crisp `1px` `outline-variant` borders and subtle top-edge inner highlights (`inset 0 1px 0 rgba(255,255,255,0.04)`). Primary crimson focal elements and active mode cards use a restrained crimson radial glow (`crimson-tint` / `primary-container`) rather than heavy drop shadows.

## Shapes

Precision-chamfered dark-mode geometry: `8px` (`DEFAULT`) for buttons, nav items, and small badges; `12px` (`md`) for telemetry bento tiles and setting rows; `16px` (`lg`) for the hero centerpiece and mode selector cards; and `full` (`9999px`) for tactile toggle switches and status pills.

```yaml
rounded:
  sm: 6px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Interactions feel immediate and mechanical, like high-end PC hardware switches. Toggle switches, preset pills, and hover states respond within `120ms`; expandable technical details slide and fade smoothly at `200ms` with ease-out deceleration.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 140ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Reassuring, plain-English, and transparent. Translate every Windows registry or service tweak into what it actually does for the user ("Let your GPU manage its own memory", "Send online game packets immediately").
- **Safety First:** Always surface undoability ("Restore point ready", "Easy to undo", "Restore defaults") without alarmist jargon.
- **Action Labels:** Use clear outcome-oriented verbs ("Review & Optimize…", "Rescan", "Free up memory", "Restore defaults").

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Toggle** → `@components/toggle.html` — `toggle-standard`, `toggle-label`, `toggle-description`
