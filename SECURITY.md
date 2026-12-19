# Security Policy

## Supported Versions

Exeggcube follows Semantic Versioning. Security fixes are shipped on the latest minor release track.

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, report suspected vulnerabilities privately through [**GitHub Private Vulnerability Reporting**](https://github.com/bnckmnlt/Exeggcube/security/advisories/new) on this repository. Include:

1. Affected platform (Linux, Windows, or both) and Exeggcube version/commit.
2. Clear reproduction steps or proof-of-concept payload.
3. Expected impact (e.g., path traversal, command injection, privilege escalation, credential disclosure).

We aim to acknowledge reports within **72 hours** and coordinate remediation before public disclosure.

---

## Defense-in-Depth Architecture

Exeggcube orchestrates local developer CLIs and Docker containers, so every boundary between the WebView UI and the host operating system is strictly hardened:

### 1. Zero Secret Persistence
- **No API keys or OAuth tokens are stored by Exeggcube.** Authentication is delegated directly to official CLI login flows (`agy login`, `claude`, `codex`) inside interactive host/container terminals using OS keyrings or isolated container volumes.
- Outbound subprocess error messages and stdout/stderr payloads returned over Tauri IPC pass through **sensitive token redaction** (`Bearer`, `sk-ant-*`, `sk-proj-*`, `sk-svcacct-*`, `ghp_*`, `github_pat_*`, `glpat-*`, `xox*`, `AIza*`, `ya29.*`, `1//0*`, `AKIA*`/`ASIA*`, `npm_*`, `pypi-*`, `sk_live_*`/`rk_live_*`, and signed JWTs) before reaching the WebView.

### 2. Strict Tauri v2 Capabilities & Content Security Policy
- **Least-Privilege ACL (`src-tauri/capabilities/default.json`)**: Broad `core:default` (which would expose host path resolution and event emission) is omitted; only the `main` window is granted `core:window:default` and window-frame controls (`minimize`, `toggle-maximize`, `is-maximized`, `close`, `start-dragging`). Raw shell, arbitrary filesystem, asset protocol (`assetProtocol.enable: false`), and network plugins are **not** exposed to frontend JavaScript.
- **Prototype-Pollution & CSP Defense (`src-tauri/tauri.conf.json`)**: `freezePrototype: true` freezes JavaScript intrinsics before page scripts execute, paired with a strict CSP:
  ```text
  default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'
  ```
  External script execution, plugin embeds, base-tag hijacking, and remote network exfiltration from the UI layer are blocked at the WebView level.

### 3. IPC Input Whitelisting & Subprocess Isolation
- **No Shell Interpolation (`Command::new` arg vectors)**: Rust backend commands invoke binaries directly with explicit argument arrays rather than `sh -c` string concatenation wherever user input is passed, and bound execution with watchdog timeouts and process-tree cleanup (`kill` process group on Unix, `taskkill /T /F` with `CREATE_NO_WINDOW` on Windows).
- **Strict Slug, Mode, and Toolchain Whitelists**: Worker identifiers, routing modes, effort presets, and installer tool IDs are validated against closed compile-time whitelists (`[a-z0-9][a-z0-9-]{1,31}`) before touching disk or spawning processes.

### 4. Path Traversal, Symlink & Sensitive Dotdir Guards
- Repository roots and working directories are validated and canonicalized before use:
  - Rejects filesystem roots (`/`, `C:\`), relative paths, `..` traversal segments, control characters, and shell metacharacters (`& % ^ | < > " ; \` $`).
  - Blocks sensitive configuration directories (`.ssh`, `.config`, `.gemini`, `.claude`, `.codex`, `.aws`, `.gnupg`), including symlink escapes into hidden `$HOME` dot-directories.
- Read-only roles (`designer`, `qa`, `reviewer`, `explorer`) mount workspace directories `:ro` inside Docker compose definitions, with `security_opt: ["no-new-privileges:true"]`.

### 5. Atomic Private Configuration Writes
- User preferences live outside repositories in the OS user config directory (`~/.config/agy-fleet-desktop/settings.json` on Linux, `%APPDATA%\agy-fleet-desktop\settings.json` on Windows).
- Directory permissions are enforced at `0700` and file permissions at `0600` on Unix via atomic temporary-file write + `fsync` + rename.

### 6. Cryptographically Verified Toolchain Downloads & Automated CI Gates
- **Verified Zero-Git Toolchain Installers**: Direct Node.js archive/MSI downloads enforce HTTPS + TLS 1.2 (`--proto '=https' --tlsv1.2` / `SecurityProtocolType::Tls12`), isolate downloads inside ephemeral per-run directories cleaned on exit, and verify official `SHASUMS256.txt` SHA-256 digests (plus Windows `Get-AuthenticodeSignature` status validation) before extraction or elevation.
- **Repository, History & Bundle Guardrails**: `scripts/verify-guardrails.mjs` and `npm audit --audit-level=moderate` run in pre-commit and GitHub Actions CI (`.github/workflows/ci.yml`) to block tracked `.env`/key/credential files, personal machine identifiers across both `HEAD` and full Git history (`--history`), invalid interactive HTML phrasing, CSS bundle bloat (`--check-dist`), and vulnerable dependencies.
