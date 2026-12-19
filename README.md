<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/brand/exeggcube-logo-horizontal.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./public/brand/exeggcube-logo-horizontal-light.svg" />
    <img src="./public/brand/exeggcube-logo-horizontal-light.svg" alt="Exeggcube" width="380" />
  </picture>

  <p><strong>Tactical desktop control plane for multi-account AI coding fleets across Docker sandboxes, Magpie gateways, and local specialist subagents.</strong></p>

  <p>
    <a href="https://github.com/bnckmnlt/Exeggcube/actions/workflows/ci.yml"><img src="https://github.com/bnckmnlt/Exeggcube/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows-1f6feb.svg" alt="Linux and Windows" />
    <img src="https://img.shields.io/badge/Tauri-v2-24c8db.svg" alt="Tauri v2" />
  </p>

  <p>
    <a href="#why-exeggcube">Why Exeggcube</a> &nbsp;/&nbsp;
    <a href="#routing-modes">Routing Modes</a> &nbsp;/&nbsp;
    <a href="#specialist-squadron">Squadron</a> &nbsp;/&nbsp;
    <a href="#quick-start">Quick Start</a> &nbsp;/&nbsp;
    <a href="./docs/PRODUCT.md">Product Architecture</a> &nbsp;/&nbsp;
    <a href="./SECURITY.md">Security</a> &nbsp;/&nbsp;
    <a href="./LICENSE">MIT License</a>
  </p>
</div>

---

## Why Exeggcube?

Running an agentic software engineering team across multiple subscriptions, isolated Docker containers, and local CLI providers (`agy`, `claude`, `codex`) quickly fragments into scattered terminal tabs, invisible quota resets, and drifted model presets.

**Exeggcube** unifies your specialist fleet inside a sub-15 MB **Tauri v2** native desktop bridge for **Linux** and **Windows**:

| Capability | Traditional Multi-CLI Setup | Exeggcube |
| :--- | :--- | :--- |
| **Account Isolation** | Shared host state or manual container `docker exec` | 1-account-per-container Docker compose provisioning with non-root sandboxes & least-privilege `RO` / `RW` mounts |
| **Quota Visibility** | Blind 5-hour & weekly rate-limit exhaustion | Live 10-segment power-cell telemetry for 5H & Weekly windows with reset timestamps and 1-key `5H` cold-start warmup |
| **Routing Topology** | Hardcoded scripts per provider | Instant hot-switching across **Delegate**, **Magpie**, **Pro-Only**, and **Main-Roles** topologies + **PRO / ULTRA** effort toggle |
| **Fresh Machine Setup** | Hours installing Docker, Node, CLIs, and agent markdown | Guided 5-step **Onboarding Wizard** with cross-platform preflight detection, auto-installer, and PowerShell/CMD/Bash fallbacks |
| **Persona Governance** | Drifted prompt files across `.gemini`, `.claude`, `.codex` | Built-in **Agent Studio** (`agent.md` workbench) with 1-toggle cross-CLI persona synchronization |

---

## Routing Modes

Exeggcube supports four non-destructive execution topologies switchable at any time via the TopBar, Command Palette (`Ctrl+K`), or `M` shortcut:

1. **`DELEGATE` (Multi-Container Squadron)** — Dispatches each specialist role to its own isolated Docker container and dedicated account login, balancing 5H and Weekly quotas across your fleet.
2. **`MAGPIE` (Multi-Provider Gateway)** — Routes roles across external CLI providers (`claude`, `codex`, `copilot`, `grok`, `opencode`) managed by a local Magpie gateway, with automatic Docker fallback (`--docker`) if a provider is offline.
3. **`PRO-ONLY` (Single Paid Pro + Free Workers)** — Concentrates frontier model capacity on your highest-leverage implementation role (`angkatan` / Frontend) while keeping read-only and verification roles on high-efficiency models.
4. **`MAIN-ROLES` (Single-Account Local Squadron)** — Siphons all role dispatches through your primary host account with zero container overhead while preserving distinct role personas, system prompts, and model assignments.

Toggle **`PRO`** (balanced quota efficiency) and **`ULTRA`** (maximum reasoning effort across frontier models) directly from the TopBar switch or press `P`.

---

## Specialist Squadron

Out of the box, Exeggcube provisions and manages a balanced software engineering team:

| Slot | Callsign | Role | Mount | Primary Responsibility |
| :--- | :--- | :--- | :--- | :--- |
| `01` | **`main`** | `host` | `HOST` | Primary product architect & orchestrator session |
| `02` | **`Isagani`** | `designer` | `RO` | UI/UX specifications, design tokens, and visual architecture |
| `03` | **`Angkatan`** | `frontend` | `RW` | Production Web, Desktop (Tauri/Electron), and Mobile UI engineering |
| `04` | **`Ricardo`** | `backend` | `RW` | Backend APIs, data layers, migrations, and Rust/native bridges |
| `05` | **`Danilo`** | `tester` | `RW` | Deterministic unit, integration, and regression test suites |
| `06` | **`Tala`** | `qa` | `RO` | Live end-to-end browser verification, responsive viewports, and WCAG audits |
| `07` | **`Magat`** | `reviewer` | `RO` | Read-only adversarial diff review for bugs, security flaws, and regressions |
| `08` | **`Bagtas`** | `explorer` | `RO` | Fast read-only codebase symbol discovery and architecture mapping |

Custom roles can be created, edited, or reset to built-in presets inside **Settings → Agent Studio**.

---

## Keyboard Shortcuts

Exeggcube is engineered for zero-latency keyboard navigation:

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` / `Cmd+K` | Open **Command Palette** |
| `Ctrl+,` / `Cmd+,` | Open **Settings & Agent Studio** |
| `?` | Open **Keyboard Shortcuts Overlay** |
| `1` – `7` or `↑` / `↓` (`J` / `K`) | Lock onto Fleet Unit `01` – `07` |
| `M` | Cycle Routing Mode (`Delegate` → `Magpie` → `Pro-Only` → `Main`) |
| `P` | Toggle Effort Tier (`PRO` ↔ `ULTRA`) |
| `B` | Focus Mission Brief Console |
| `Ctrl+Enter` / `Cmd+Enter` | Dispatch Mission Brief to Locked Unit |
| `W` / `Shift+W` | Warm 5H Window for Selected Unit / Entire Fleet |
| `U` / `Shift+U` | Start Stopped / Restart Worker Containers |
| `L` | Open Interactive Login Terminal for Selected Container |
| `C` | Copy Reproducible CLI Dispatch Command |
| `R` | Refresh Live Fleet Telemetry |
| `Alt+T` | Toggle Dark / Light Theme |

---

## Tech Stack

- **Desktop Runtime**: [Tauri v2](https://v2.tauri.app/) (Rust 2021, frameless adaptive-bevel window, `freezePrototype` + strict CSP & window-only capability ACLs, SHA-256 verified toolchain installers, zero hidden console flashes on Windows via `CREATE_NO_WINDOW`)
- **Frontend**: React 19, TypeScript 5.7, Vite 8 (Rolldown + native `oklch()` WebView targets), [`@ui-sdk/react`](https://interfaces.dev) accessible primitives
- **Design System**: GitHub Primer semantic dark/light surface tokens, `Geist Mono Variable` telemetry typography (`tabular-nums`), and `Instrument Sans Variable` UI copy
- **Quality Gates**: Vitest 5 + Testing Library, `cargo test`, `cargo clippy -- -D warnings`, `npm audit`, and automated secret/history/bundle guardrails (`scripts/verify-guardrails.mjs`)

---

## Quick Start

### Prerequisites

- **Node.js** 20+ and **npm** 10+
- **Rust** stable toolchain (`rustup`, `cargo`)
- **Platform WebView dependencies**:
  - **Ubuntu / Debian Linux**:
    ```bash
    sudo apt-get update && sudo apt-get install -y \
      libwebkit2gtk-4.1-dev build-essential curl wget file \
      libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
    ```
  - **Windows 10 / 11**: Microsoft Edge WebView2 Runtime (preinstalled on Windows 11) + Visual Studio C++ Build Tools. *Optional*: WSL2 + Docker Desktop for containerized multi-account mode.

### Install & Run in Development

```bash
git clone https://github.com/bnckmnlt/Exeggcube.git
cd Exeggcube
npm install

# Run browser UI preview (http://127.0.0.1:1422)
npm run dev

# Or launch the native Tauri v2 desktop window
npx tauri dev
```

### Build & Verify

```bash
# Run secret hygiene guardrails, TypeScript check, Vitest suite, Cargo tests, and Clippy
npm run verify:guardrails
npm run check

# Build production frontend bundle + release Rust binary
npm run build
cargo build --manifest-path src-tauri/Cargo.toml --release
```

On Linux, you can install the release binary and desktop icon directly to `~/.local/bin/exeggcube`:

```bash
npm run install:local
```

---

## Documentation

- [Product & System Architecture](./docs/PRODUCT.md)
- [Brand & Logo Guidelines](./docs/BRAND_GUIDELINES.md)
- [Security Policy & Threat Model](./SECURITY.md)
- [Contributing Guide](./CONTRIBUTING.md)
- [Changelog](./CHANGELOG.md)

---

## License

Released under the [MIT License](./LICENSE).
