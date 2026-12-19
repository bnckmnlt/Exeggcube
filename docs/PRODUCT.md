# Exeggcube Product & System Architecture

## Overview

**Exeggcube** is a local-first desktop control plane built with **Tauri v2 (Rust)** and **React 19** for orchestrating a team of specialized AI coding agents across isolated Docker containers, Magpie multi-provider CLI gateways, and local host subagents on **Linux** and **Windows**.

---

## System Architecture

```mermaid
flowchart LR
  subgraph UI["React 19 + @ui-sdk/react WebView"]
    TopBar["TopBar Chrome\nMode / PRO-ULTRA / Health Pips"]
    Roster["Squadron Roster Bay\n5H / Weekly Power Cells"]
    Deck["Unit Command Deck\nDossier / Ops / Mission Console"]
    Studio["Settings & Agent Studio\nOnboarding / Toolchain / agent.md"]
  end

  subgraph Rust["Tauri v2 Rust Core (src-tauri)"]
    ACL["Capability ACL & CSP\nInput Whitelist / Token Redactor"]
    FleetCmd["commands.rs\nWatchdog Subprocess Supervisor"]
    Onboard["onboarding.rs\nPreflight / Auto-Installer / Compose Gen"]
  end

  subgraph Runtimes["Execution Topologies"]
    Docker["Docker Squadron\n1 Account / Container (:ro / :rw)"]
    Magpie["Magpie CLI Gateway\nclaude / codex / copilot / grok"]
    Host["Main Host CLI\nagy / claude / codex personas"]
  end

  TopBar --> ACL
  Roster --> ACL
  Deck --> ACL
  Studio --> ACL
  ACL --> FleetCmd
  ACL --> Onboard
  FleetCmd --> Docker
  FleetCmd --> Magpie
  FleetCmd --> Host
  Onboard --> Docker
  Onboard --> Host
```

---

## Core Modules

### 1. Frontend Workspaces (`src/`)
- **`src/App.tsx`**: Root state machine managing live status polling (with adaptive backoff and document-visibility pause), view routing (`fleet`, `settings`, `onboarding`), idle lazy-chunk prefetching, and global single-key / chord shortcuts.
- **`src/components/TopBar.tsx`**: Custom frameless window bridge with drag region, Exeggcube mark, fleet health pip bar, view switcher, routing mode menu, `PRO` / `ULTRA` effort switch, lifecycle quick triggers (`Warm All`, `Start`, `Clean`), theme toggle, and inset rounded caption controls.
- **`src/components/RosterPane.tsx`**: Master squadron table with `All` / `Ready` / `Attention` baseline-aligned filter pills, 4-corner targeting reticles, runner micro-tags, and 10-segment 5H & Weekly power-cell meters.
- **`src/components/InspectorPane.tsx`**: Unit Command Deck featuring a docked unit clearance bar, Unit Identity Dossier card, 2×2 Runtime telemetry modules, Dual Power-Cell Quota cards, Hardware Actions Ops Deck (`Warm 5H`, `Login in Terminal`, `Shell in Terminal`), and Mission Dispatch Console with `conv:<id>` session continuation.
- **`src/components/OnboardingWizard.tsx`, `src/components/SettingsWorkspace.tsx` & `src/components/panels/*`**: 5-step flight-check splash wizard for fresh Linux/Windows machines and 2-column desktop settings workspace split into modular domain bays (`ToolchainPanel`, `TopologyPanel`, `ContainersPanel`, and lazy-loaded `AgentStudioPanel` synced across `.gemini/config/agents`, `.claude/agents`, and `.codex/AGENTS.md`).
- **`src/bridge.ts`**: Typed Tauri IPC client with deterministic browser-preview mocks so `npm run dev` and automated browser QA work identically outside the native Tauri shell.

### 2. Native Rust Backend (`src-tauri/src/`)
- **`src-tauri/src/commands.rs`**:
  - Executes `agy-fleet` status, mode, preset, warmup, lifecycle, clean, and task-dispatch operations on non-blocking Tokio blocking threads (`spawn_blocking`) with bounded watchdog timeouts and cancellable PID tracking.
  - Suppresses console window flashes on Windows (`CREATE_NO_WINDOW`) for all background probes while launching native interactive terminals (`Windows Terminal` / `PowerShell` / `CMD` / `WSL2` on Windows; `x-terminal-emulator` / `gnome-terminal` / `konsole` / `kitty` / `alacritty` on Linux) for container logins and shells.
  - Redacts sensitive credential substrings from subprocess error streams before returning errors to the frontend.
- **`src-tauri/src/onboarding.rs`**:
  - Cross-platform environment probe detecting Docker Engine/Compose, Node.js/npm, Git, Agent CLIs (`agy`, `claude`, `codex`, `opencode`, `magpie`), and installed agent skills, backed by HTTPS/TLS 1.2 + SHA-256 (and Windows Authenticode) verified zero-git installers.
  - Generates non-root hardened Docker stacks (`Dockerfile` + `docker-compose.yml`) with role-scoped `:ro` / `:rw` volume mounts and `no-new-privileges:true`.
  - Manages atomic `0700` / `0600` settings persistence and cross-CLI `agent.md` profile synchronization.

---

## Cross-Platform Compatibility Matrix

| Subsystem | Linux (Ubuntu / Fedora / Arch) | Windows 10 / 11 |
| :--- | :--- | :--- |
| **WebView Engine** | WebKitGTK 4.1 (0ms exit-transition hardened) | Microsoft Edge WebView2 |
| **Settings Storage** | `~/.config/agy-fleet-desktop/settings.json` (`0600`) | `%APPDATA%\agy-fleet-desktop\settings.json` |
| **Background Probes** | Process-group isolated (`process_group(0)`) | Hidden console (`CREATE_NO_WINDOW` `0x08000000`) |
| **Interactive Terminals** | `x-terminal-emulator`, GNOME Terminal, Kitty, Alacritty, Konsole | Windows Terminal (`wt.exe`), PowerShell, `cmd.exe`, WSL2 |
| **Container Runtime** | Native Docker Engine + Compose v2 | Docker Desktop (WSL2 backend) or WSL2 Docker Engine |
