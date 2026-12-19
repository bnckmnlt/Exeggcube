# Exeggcube Brand Guidelines

## Brand Concept

**Exeggcube** fuses a playful nod to a multi-unit cluster (**Exeggcute**) with an industrial isometric **command cube**—representing multiple independent AI minds orchestrated in tight geometric formation inside one desktop bridge.

- **Tone**: Tactical, crisp, developer-first, anti-slop.
- **Geometry**: Isometric hexagonal cube silhouette housing three synchronized core nodes with clean optical gaps that remain legible down to `16×16` pixels.

---

## Official Logo Assets

All production vector (`.svg`) and raster (`.png`) brand assets live in [`public/brand/`](../public/brand/) and [`src-tauri/icons/`](../src-tauri/icons/):

| Asset | Path | Recommended Usage |
| :--- | :--- | :--- |
| **Symbol Mark** | `public/brand/exeggcube-logo.svg` | App icon, TopBar bridge mark (`24px`+), compact loaders |
| **Small Optical Mark** | `public/brand/exeggcube-logo-small.svg` | `16px`–`20px` favicons and dense status indicators |
| **Horizontal Lockup (Dark UI)** | `public/brand/exeggcube-logo-horizontal.svg` | Dark-mode headers, Onboarding rail, dark README hero |
| **Horizontal Lockup (Light UI)** | `public/brand/exeggcube-logo-horizontal-light.svg` | Light-mode headers, Settings banner, light README hero |
| **Vertical Lockup (Dark / Light)** | `public/brand/exeggcube-logo-vertical.svg` / `-light.svg` | Splash cards, release announcements, square social cards |
| **Monochrome Variants** | `public/brand/variants/exeggcube-logo-{white,black,mono-2f81f7}.svg` | Single-color print, watermarks, high-contrast overlays |

In React components, render the mark through [`src/components/ExeggcubeLogo.tsx`](../src/components/ExeggcubeLogo.tsx), which automatically adapts wordmark fills to the active `dark` / `light` theme via `currentColor`.

---

## Color System

Exeggcube pairs its brand mark with **GitHub Primer** functional surfaces and high-contrast tactical accents:

| Token Role | Dark Mode | Light Mode | Purpose |
| :--- | :--- | :--- | :--- |
| **Inset Bridge (`--bgColor-inset`)** | `#010409` | `#f6f8fa` | TopBar & bottom hotkey telemetry framing |
| **Hull Recess (`--hull-bg`)** | `oklch(0.145 0.008 260)` | `oklch(0.945 0.005 255)` | Recessed outer hull between workspace bays |
| **Bay Surface (`--bgColor-default`)** | `#0d1117` | `#ffffff` | Primary Roster, Settings, and Dossier cards |
| **Deck Surface (`--bgColor-muted`)** | `#151b23` | `#f6f8fa` | Secondary Command Deck & elevated popups |
| **Command Accent (`--fgColor-accent`)** | `#4493f8` | `#0969da` | Targeting reticles, active locks, primary dispatch triggers |
| **Nominal (`--fgColor-success`)** | `#3fb950` | `#1a7f37` | Healthy containers, online gateways, ≥50% power cells |
| **Caution (`--fgColor-attention`)** | `#d29922` | `#9a6700` | Main-mode routing badge, 15–49% quota warning |
| **Critical (`--fgColor-danger`)** | `#f85149` | `#d1242f` | Offline runtime, <15% quota alert, cancel/close actions |
| **Ultra Tier (`--fgColor-done`)** | `#ab7df8` | `#8250df` | `ULTRA` reasoning preset toggle & completed task badges |

---

## Typography

- **Headings, Telemetry & Keycaps**: `Geist Mono Variable` (`font-variant-numeric: tabular-nums`) — used for bay headers and recessed micro-pills, unit callsigns, model identifiers, quota percentages, and 3D keycap badges.
- **Interface Copy & Inputs**: `Instrument Sans Variable` — used for prose, settings descriptions, mission briefs, and accessible form labels at a comfortable `14px`–`16px` desktop reading scale.

---

## Clear Space & Misuse Rules

- Maintain at least **25% of the symbol height** as clear space around the cube mark.
- Never stretch, skew, add drop-shadow neon glows, or place the dark-wordmark lockup on a dark background (use the `<picture>` color-scheme switch or `ExeggcubeLogo` `currentColor` component).
