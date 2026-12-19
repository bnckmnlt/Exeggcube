# Changelog

All notable changes to **Exeggcube** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-19

### Added
- **Exeggcube Native Desktop Control Plane (Tauri v2 + React 19)**:
  - Custom titleless desktop chrome with theme-adaptive subtle window border bevel, inset rounded window controls, live squadron health pip strip, on-demand Magpie gateway telemetry radar, `PRO` / `ULTRA` effort switch, and interactive bottom hotkey telemetry bar.
  - Resizable two-bay **Fleet Bridge** with CSS layout/paint containment, combining a 4-column **Squadron Roster** (4-corner targeting reticles, GPU-clipped 10-segment power-cell quota bars for 5H & Weekly windows, and status filtering) with a docked **Unit Command Deck** (Unit Dossier, Runtime telemetry modules, Dual Power-Cell Quota cards, Hardware Ops Deck, and Mission Dispatch Console with live session continuation).
  - Zero-idle-animation WebKitGTK performance profile (zero WebGL/rAF loops, zero offscreen `-webkit-mask-image` buffers, and 20s window-focus telemetry cooldown).
  - Structured anti-slop micro-typography across all workspaces (recessed role pills, timestamp/ETA micro-tags, synced path chips, and machined `1px` hairlines with zero middle-dot or bullet text separators).
- **Four Hot-Switchable Routing Topologies**:
  - `Delegate` (1-account-per-container Docker isolation), `Magpie` (multi-provider CLI gateway routing across Claude Code, Codex, Copilot, Grok, and OpenCode with `--docker` fallback), `Pro-Only` (paid Pro capacity concentrated on frontend implementation + high-efficiency worker roles), and `Main-Roles` (single-account host delegation with role-tailored Claude Opus/Sonnet and Gemini Neon/Helium models).
- **5-Step Cross-Platform Onboarding Splash Wizard**:
  - Tactical flight-check stepper rail, Command Bridge briefing hero with 8-unit squadron loadout preview, Express vs Custom setup tracks, and 2-column Launchpad preflight readiness grid.
  - Automated environment detection and 1-click background toolchain installer for Linux (`bash`) and Windows (`PowerShell`, `CMD`, and `WSL2`), covering Docker, Node.js/npm, Git, Agent CLIs (`agy`, `claude`, `codex`), and curated agent skill bundles.
  - Multi-CLI **Container Squadron Provisioner** generating hardened non-root `Dockerfile` and `docker-compose.yml` stacks with least-privilege `:ro` / `:rw` repository mounts and interactive per-container login launchers.
- **Domain-Authentic Desktop Settings Workbenches & Agent Studio (`Ctrl+,`)**:
  - Five specialized desktop bays: **General & Workspace** (System Plaque, interactive Dual-Theme Surface Studio wireframes, Mount Bay & Host Orchestrator), **Toolchain & Skills** (9-segment LED readiness HUD, tiered Infrastructure/Engine/Skill racks, Zero-Git Terminal Recipe Foundry), **Routing & Models** (2×2 inline SVG signal topology patchbay cards, Effort Tier Reactor Deck, 8-Unit Squadron Model Patchbay), **Docker & Accounts** (3-column CLI payload cartridges + 6-bay server blade rack with `:RW`/`:RO` badges and OAuth wells), and **Agent Studio** (`agent.md` specialist persona workbench with live line/character telemetry, custom role creation, preset reset, and 1-toggle synchronization to Claude Code and Codex).
- **Zero-Latency Command Palette & Keyboard Navigation (`Ctrl+K`, `?`)**:
  - Instantaneous WebKitGTK-safe overlays with machined 3D keycap legends, single-key unit lock (`1`–`9`, `J`/`K`), brief focus (`B`), 5H warmup (`W`), and idle lazy-chunk prefetching for 0ms view transitions.
- **Brand Identity & Cross-Platform Release Engineering**:
  - Complete **Exeggcube** geometric brand system (symbol, horizontal, vertical, monochrome, and light/dark lockups + multi-resolution desktop icons).
  - Defense-in-depth Rust IPC input whitelisting, `freezePrototype` + window-only Tauri v2 capability ACLs, SHA-256 & Authenticode verified TLS 1.2 toolchain installers, symlink/dotdir traversal guards, outbound error token redaction, Windows `CREATE_NO_WINDOW` background subprocess isolation, `scripts/verify-guardrails.mjs` secret/history/bundle hygiene gate, and Linux + Windows GitHub Actions CI (`.github/workflows/ci.yml`).
