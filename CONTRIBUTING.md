# Contributing to Exeggcube

Thank you for helping improve **Exeggcube**! To keep the desktop control plane fast, accessible, and secure across Linux and Windows, please review the workflow and engineering standards below before opening a pull request.

---

## Local Development Setup

1. **Install prerequisites**:
   - **Node.js 20+** and **npm 10+**
   - **Rust stable** (`rustup toolchain install stable`, `rustup component add clippy`)
   - **Linux system libraries** (Ubuntu/Debian):
     ```bash
     sudo apt-get update && sudo apt-get install -y \
       libwebkit2gtk-4.1-dev build-essential curl wget file \
       libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
     ```
   - **Windows 10/11**: WebView2 Runtime + Visual Studio Build Tools (Desktop development with C++).
2. **Install dependencies and verify baseline**:
   ```bash
   npm install
   npm run verify:guardrails
   npm run check
   ```
3. **Run live development**:
   - Browser preview (with deterministic preview bridge mocks): `npm run dev` (`http://127.0.0.1:1422`)
   - Native Tauri v2 desktop app: `npx tauri dev`

---

## Security & Repository Hygiene Rules

Every commit and pull request must pass `npm run verify:guardrails`:

- **Never commit secrets, tokens, private keys, or `.env` files.** Exeggcube stores zero credentials in the repository.
- **Never commit machine-specific personal paths or real account emails.** Use dynamic home resolution (`dirs`/`HOME`/`USERPROFILE`), neutral placeholders (`~/repos`), and RFC 2606 `@example.com` addresses in tests and preview fixtures.
- **Keep local AI workspace notes untracked.** Files such as `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.serena/`, and `.design/` are intentionally `.gitignore`d and blocked by CI guardrails.
- **Harden every Tauri IPC command**:
  - Pass explicit argument arrays to `std::process::Command` (no unescaped shell interpolation of user input).
  - Configure non-interactive background subprocesses with `CREATE_NO_WINDOW` (`0x0800_0000`) on Windows so console windows never flash.
  - Validate and canonicalize paths against `..` traversal and sensitive `$HOME` dot-directories (`.ssh`, `.config`, `.gemini`, `.claude`, `.codex`, `.aws`, `.gnupg`).

---

## Desktop UI & Architecture Standards

- **Typography & Numeric Alignment**: Use `Geist Mono Variable` (`--fontStack-heading` / `--fontStack-monospace`) with `font-variant-numeric: tabular-nums` for headings, telemetry, quotas, and keycaps; use `Instrument Sans Variable` (`--fontStack-system`) for body copy and controls.
- **Tactile Selection Without Side Stripes**: Selected list rows use full-surface recessed fills (`--bgColor-accent-muted`) and 4-corner targeting reticles rather than thick colored left border stripes.
- **WebKitGTK Dialog Safety**: Keep modal/popup exit transitions instantaneous (`0ms` on `.dialog-backdrop`, `.command-dialog`, `.ui-popup`, `[data-ending-style]`) to prevent WebKitGTK compositor stalls on Linux.
- **Accessible Primitives**: Build interactive controls on `@ui-sdk/react` (`Listbox`, `Select`, `Menu`, `Dialog`, `Tabs`, `Switch`, `Resizable`, `ScrollArea`, `Toast`) with complete keyboard navigation and `aria-label` coverage.

---

## Pre-PR Verification Checklist

Run the full pre-commit gate before submitting:

```bash
bash scripts/pre-commit
```

This runs:
1. Repository secret & tracked-file guardrails (`npm run verify:guardrails`)
2. TypeScript strict type-checking (`tsc --noEmit`)
3. Frontend unit & integration tests (`CI=1 vitest run`)
4. Rust backend unit tests (`cargo test --manifest-path src-tauri/Cargo.toml`)
5. Rust lint gate (`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`)

Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`) so release changelogs stay clean and auditable.
