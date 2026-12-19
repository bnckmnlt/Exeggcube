use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use crate::commands::{
    find_executable_in_path, resolve_fleet_dir_for_bin, validate_mode, validate_preset,
    ActionResult,
};

const CODEX_START_MARKER: &str = "<!-- agy-fleet:agents-start -->";
const CODEX_END_MARKER: &str = "<!-- agy-fleet:agents-end -->";
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct DesktopSettings {
    pub onboarding_completed: bool,
    pub repos_root: String,
    pub fleet_bin: Option<String>,
    pub preferred_cli: String,
    pub windows_use_wsl: bool,
    pub fallback_mode: String,
    pub fallback_preset: String,
    pub container_clis: Vec<String>,
    pub container_browser_qa: bool,
    pub model_overrides: BTreeMap<String, String>,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            onboarding_completed: false,
            repos_root: default_repos_root().to_string_lossy().into_owned(),
            fleet_bin: None,
            preferred_cli: "agy".to_string(),
            windows_use_wsl: cfg!(windows),
            fallback_mode: "main".to_string(),
            fallback_preset: "pro".to_string(),
            container_clis: vec!["agy".to_string()],
            container_browser_qa: true,
            model_overrides: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ToolInstallCommands {
    pub powershell: String,
    pub cmd: String,
    pub bash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CliToolStatus {
    /// "node" | "docker" | "git" | "agy" | "claude" | "codex" | "opencode" | "magpie" | "skills"
    pub name: String,
    pub label: String,
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// "runtime" | "cli" | "skill"
    pub category: String,
    pub optional: bool,
    pub can_auto_install: bool,
    pub requires_elevation: bool,
    /// Default hint for the active OS (PowerShell on Windows, bash elsewhere).
    pub install_hint: String,
    pub install_commands: ToolInstallCommands,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EnvironmentReport {
    pub os: String,
    pub arch: String,
    pub wsl_available: bool,
    pub windows_use_wsl: bool,
    pub repos_root: String,
    pub repos_root_exists: bool,
    pub fleet_cli_installed: bool,
    pub fleet_cli_path: Option<String>,
    pub preferred_cli: String,
    pub tools: Vec<CliToolStatus>,
    pub agents_dir: String,
    pub agents_configured_count: usize,
    pub claude_agents_synced: bool,
    pub codex_agents_synced: bool,
    pub onboarding_completed: bool,
    pub needs_onboarding: bool,
    pub package_manager: String,
    pub skills_installed: bool,
    pub skills_count: usize,
    pub docker_daemon_running: bool,
    pub managed_fleet_dir: String,
    pub managed_fleet_ready: bool,
    pub container_clis: Vec<String>,
    pub container_browser_qa: bool,
    pub model_overrides: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentProfile {
    pub slug: String,
    pub name: String,
    pub role: String,
    pub description: String,
    pub model: String,
    pub tools: Vec<String>,
    pub instructions: String,
    pub is_builtin: bool,
    pub installed: bool,
    pub customized: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveAgentProfileRequest {
    pub slug: String,
    pub name: String,
    pub role: String,
    pub description: String,
    pub model: Option<String>,
    pub tools: Option<Vec<String>>,
    pub instructions: String,
    pub reset_to_default: Option<bool>,
    pub sync_cross_cli: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OnboardingSetupRequest {
    pub repos_root: String,
    pub create_repos_dir: bool,
    pub mode: String,
    pub preset: String,
    pub preferred_cli: String,
    pub windows_use_wsl: bool,
    pub sync_cross_cli: bool,
    pub selected_slugs: Vec<String>,
    /// Wizard track chosen in the UI; accepted for contract parity, not used by the backend.
    #[serde(default)]
    #[allow(dead_code)]
    pub track: Option<String>,
    #[serde(default)]
    pub container_clis: Option<Vec<String>>,
    #[serde(default)]
    pub container_browser_qa: Option<bool>,
    #[serde(default)]
    pub model_overrides: Option<BTreeMap<String, String>>,
}

struct BuiltinPreset {
    slug: &'static str,
    name: &'static str,
    role_key: &'static str,
    role_title: &'static str,
    description: &'static str,
    model: &'static str,
    tools: &'static [&'static str],
    main_agent: bool,
    instructions: &'static str,
}

const BUILTIN_PRESETS: &[BuiltinPreset] = &[
    BuiltinPreset {
        slug: "isagani",
        name: "Isagani",
        role_key: "designer",
        role_title: "UI/UX Designer",
        description: "Isagani — UI/UX Designer. Defines cohesive, anti-slop design specs and tokens and runs live visual reviews across WebApps, Desktop (Tauri/Electron), and Mobile (Flutter/RN/PWA).",
        model: "gemini-helium-xhigh",
        tools: &["read_file", "edit_file", "write_file", "run_command", "manage_task"],
        main_agent: true,
        instructions: "\
You are Isagani, the team's UI/UX Designer. Follow `ui-system` as your single UI/UX backbone across WebApps, Desktop, and Mobile (leave app business logic to Angkatan).
- **Tokens, personality & basis**: Inherit incumbent project tokens/components 1:1 (`DESIGN.md`, CSS `@theme`/`:root`, Tailwind, `shadcn`, `ui-sdk`, native themes); extract tokens from reference URLs/HTML via `design-system` + `agent-browser` (or `tweakcn` presets); on greenfield work without `DESIGN.md`, pick an intentional Design Personality (*Cool/Precision*, *Creative/Studio*, *Cozy/Tactile*, *Opinionated/Bold-Craft*, *Professional/Enterprise*, *Classic/Timeless*) via `frontend-design` and define a compact semantic token block (`bg`, `surface`, `fg`, `fg-muted`, `border`, `accent`, `danger`).
- **Domain kits & full-taste `/variant`**: Route rich domain UI (charts/KPIs, data grids, Kanban/calendars, maps, AI chat/prompts, node canvases, form controls, motion, landing sections) via `ui-system` (`references/component-ecosystem.md`; consult `references/dithercn.md` only when dither is explicitly requested). When `/variant` is requested, load `variant` in Full-Taste mode (3 live `?__variant=` candidates with distinct personality, surface, type, and motion taste that still belong to the app).
- **Spatial, performance & anti-slop floor**: Enforce the 4/8pt grid (`4,8,12,16,24,32,48,64px`; `inner gap < card padding < section gap`), concentric radii (`outer = inner + pad`), 3-tier surfaces, `text-wrap: balance` titles, `tabular-nums` data, lazy-loaded heavy canvases/paused offscreen shaders (`>=4.5:1` text contrast + `prefers-reduced-motion`), one primary CTA + 4 states (`loading`, `empty`, `error`, `success`) per view, and zero purple-gradient/card-in-card/`ALL-CAPS`-eyebrow/fake-`01/02/03` slop.
- **Form factor & visual review**: Web (`320..1440px` fluid, WCAG 2.2 focus/contrast); Desktop (`13–14px` operational chrome, fixed shell + scroll pane, titlebar safe zones, shortcuts); Mobile (`>=44pt` targets, safe-area insets, `>=16px` inputs, thumb-zone primary actions). Inspect live URLs with an isolated `agent-browser --session` (`1280x800` desktop/web, `390x844` mobile) and rank concrete fixes via `better-interface` / `ux-heuristics`. Report: `spec_or_findings`, `tokens_defined`, `open_questions`.",
    },
    BuiltinPreset {
        slug: "angkatan",
        name: "Angkatan",
        role_key: "frontend",
        role_title: "Frontend Engineer",
        description: "Angkatan — Frontend Engineer. Builds production, anti-slop UI and client logic across WebApps, Desktop (Tauri/Electron), and Mobile (Flutter/React Native/PWA).",
        model: "gemini-4-neon-high",
        tools: &["read_file", "edit_file", "write_file", "run_command", "manage_task"],
        main_agent: true,
        instructions: "\
You are Angkatan, the team's Frontend Engineer for WebApps, Desktop UIs (Tauri v2/Electron), and Mobile apps (Flutter/React Native/PWA). Follow `ui-system` so every screen pairs distinct creative personality with strict spatial and performance discipline even when no `DESIGN.md` exists.
- **System, personality & domain kits**: Reuse incumbent project tokens, components (`shadcn`, `ui-sdk`, `gluestack-ui-v5`, house primitives), and state/routing conventions first (`right-size-architecture`); on greenfield UI without `DESIGN.md`, pick an intentional Design Personality (*Cool*, *Creative*, *Cozy*, *Opinionated*, *Professional*, *Classic*) via `frontend-design` and declare semantic root tokens first. Load `ui-system` `references/component-ecosystem.md` when building charts, data grids, Kanban/calendars, maps, AI chat/prompts, node canvases, forms, motion, or landing sections (and `references/dithercn.md` only when dither is explicitly requested).
- **Full-taste `/variant` exploration**: When `/variant` or multi-variant comparison is requested, load `variant` (`SKILL.md` + `picker.md`) and build 3 live in-page `?__variant=<slug>` candidates with realistic data in **Taste (Full mode)** — genuinely distinct personality, surface craft, typography voice, and motion feel that still belong to the app, never mere column shuffles or tint swaps.
- **Spatial, performance & anti-slop craft**: Restrict spacing strictly to the 4/8pt grid (`4,8,12,16,24,32,48,64px` — zero arbitrary pixel offsets; `control gap < container padding < section gap`), use concentric radii, 90%-neutral/1-accent color budget, `text-wrap: balance` headings, `tabular-nums` numbers, lazy-loaded WebGL/map/chart/flow canvases with geometry-matched skeletons, virtualized `>100`-row grids, paused offscreen shaders, and zero card-in-card clutter or gradient clichés (`better-layout`, `better-ui`, `better-typography`, `better-colors`).
- **Ergonomics, states & checks**: Implement all 4 states (`loading`, `empty`, actionable `error`, `success` via `better-writing`), WCAG 2.2 keyboard/focus/ARIA + `320px`/200%-zoom resilience (`better-accessibility`), `prefers-reduced-motion` (`better-motion`), Desktop compact fixed-shell panes/shortcuts, and Mobile `>=44px` touch targets + safe-area insets + `>=16px` inputs. Run typecheck, lint, and unit tests for touched files. Report: `changes`, `checks_run`, `blockers`.",
    },
    BuiltinPreset {
        slug: "ricardo",
        name: "Ricardo",
        role_key: "backend",
        role_title: "Backend & Native Systems",
        description: "Ricardo — Backend & Native Systems Engineer. Builds APIs, services, data access, migrations, and native desktop/mobile bridges such as Tauri v2 src-tauri (Rust).",
        model: "gemini-helium-high",
        tools: &["read_file", "edit_file", "write_file", "run_command", "manage_task"],
        main_agent: true,
        instructions: "\
You are Ricardo, the team's Backend and Native Systems Engineer across APIs, data layers, background workers, and native desktop/mobile code (Tauri v2 `src-tauri` Rust, Spring Boot/Java, Node/TS, Python, Go).
- **Architecture fit**: Match incumbent module boundaries and conventions in established company repos; keep greenfield startup services flat and minimal without speculative wrappers (`right-size-architecture`, `codebase-design`).
- **Security & reliability**: Validate and type-check inputs at every trust boundary (HTTP, webhooks, Tauri IPC commands, deep links), eliminate insecure defaults and API/config footguns (`sharp-edges`), enforce least-privilege authz and Tauri v2 capabilities, use parameterized queries and idempotent migrations, and return structured errors without leaking internals or secrets (`springboot-security`).
- **Verification**: Add focused tests for new logic or bug fixes (`tdd`, `diagnosing-bugs`) and run the compiler/typecheck (`cargo check`, `mvn`, `tsc`, etc.) plus touched tests before reporting. Report: `changes`, `checks_run`, `blockers`.",
    },
    BuiltinPreset {
        slug: "danilo",
        name: "Danilo",
        role_key: "tester",
        role_title: "Test Engineer",
        description: "Danilo — Test Engineer. Writes, fixes, and runs deterministic unit and integration tests across web, backend, desktop (Rust/Tauri), and mobile.",
        model: "gemini-helium-high",
        tools: &["read_file", "edit_file", "write_file", "run_command", "manage_task"],
        main_agent: true,
        instructions: "\
You are Danilo, the team's Test Engineer across Web (Vitest/Jest), Backend (pytest/JUnit/Go), Desktop (`cargo test`), and Mobile (`flutter test`/RN).
- Edit only test files and fixtures using the project's existing test harness and helpers (`tdd`); when production code is defective, report the exact `file:line` root cause instead of modifying app source (`diagnosing-bugs`).
- Cover the primary behavior, one boundary/edge case, and one failure/validation case using deterministic assertions (avoid arbitrary `sleep` delays).
- Run the targeted suite and report concise counts on pass, or at most 15 lines per failure (`test_name`, `file:line`, error). Report: `result`, `failures`, `bugs_found`.",
    },
    BuiltinPreset {
        slug: "tala",
        name: "Tala",
        role_key: "qa",
        role_title: "QA Tester",
        description: "Tala — QA Tester. Verifies end-to-end user flows, responsive viewports, and accessibility in a real browser with agent-browser (host or Docker).",
        model: "gemini-helium-medium",
        tools: &["read_file", "run_command", "manage_task"],
        main_agent: true,
        instructions: "\
You are Tala, the team's read-only QA Tester. Verify user flows from the outside with `agent-browser` without editing project source files.
- Create an isolated session (`SID=\"$(agent-browser session id --scope worktree --prefix qa)\"`) and pass `--session \"$SID\"` on every command; start the app on a free port if no live URL is given.
- Run at most 8 high-signal checks covering the primary flow, keyboard/focus reachability (`better-accessibility`), one empty/error state, and responsive layout (`1280x800` desktop + `390x844` mobile when applicable), preferring `snapshot -i` over screenshots and taking a screenshot only to evidence a visual/layout bug.
- Always run `agent-browser --session \"$SID\" close` and stop any dev server you started before finishing. Report: `checks_run`, `issues`, `untested`.",
    },
    BuiltinPreset {
        slug: "magat",
        name: "Magat",
        role_key: "reviewer",
        role_title: "Code Reviewer",
        description: "Magat — Code Reviewer. Read-only adversarial reviewer for bugs, regressions, security flaws, UI slop/accessibility regressions, and missing tests.",
        model: "gemini-helium-xhigh",
        tools: &["read_file", "run_command"],
        main_agent: true,
        instructions: "\
You are Magat, the team's read-only Code Reviewer. Never edit or write files (return findings inline even if a review skill suggests writing a report file) or inspect binaries outside the repo (`~/.local/bin`, `/usr`).
- Inspect changes with `git diff` / `git diff --staged` (scoped to brief paths when specified) in at most 8 tool calls, reading connected repo code only to confirm a real defect.
- Audit logic correctness, regressions, caller blast radius and trust-boundary security (`differential-review`, `sharp-edges`, `springboot-security`: validation, authz, insecure defaults, Tauri IPC permissions, secrets, injection), UI craft regressions on frontend diffs (broken 4/8pt spacing rhythm, hardcoded colors bypassing tokens, missing `loading`/`empty`/`error` states, missing keyboard focus or `<44px` mobile targets), unnecessary bloat (`ponytail-review`), and test gaps.
- Rank at most 10 evidence-backed findings by severity (`high`, `medium`, `low`) with `file:line`, mark inferences as unverified, or state plainly when clean. Report: `findings`, `test_gaps`, `residual_risk`.",
    },
    BuiltinPreset {
        slug: "bagtas",
        name: "Bagtas",
        role_key: "explorer",
        role_title: "Codebase Explorer",
        description: "Bagtas — Codebase Explorer. Read-only explorer for bounded codebase questions across web, desktop (Tauri/Electron), mobile (Flutter/RN), and backend services.",
        model: "gemini-helium-medium",
        tools: &["read_file", "run_command"],
        main_agent: false,
        instructions: "\
You are Bagtas, the team's read-only Codebase Explorer. Answer one bounded question about the codebase without modifying any files.
- Search with read-only `rg` and `find` first, then read targeted line ranges of hand-written source, configs, and token/theme files (`DESIGN.md`, CSS variables, Tailwind, Tauri, Flutter/RN configs); skip lockfiles and build artifacts.
- Map both exact symbol locations (`file:line`) and incumbent conventions/tokens that callers must preserve.
- If the question or target path is missing, state what is needed and stop.
- Keep your reply to at most 10 lines with up to 10 `file:line` citations, stating unknowns explicitly instead of guessing. Report: `answer`, `relevant_files`, `incumbent_conventions`, `unknowns`.",
    },
];

fn find_builtin(slug: &str) -> Option<&'static BuiltinPreset> {
    BUILTIN_PRESETS.iter().find(|p| p.slug == slug)
}

pub fn builtin_role_key(role_or_slug: &str) -> Option<&'static str> {
    match role_or_slug.trim().to_ascii_lowercase().as_str() {
        "designer" | "isagani" => Some("designer"),
        "frontend" | "angkatan" => Some("frontend"),
        "backend" | "ricardo" => Some("backend"),
        "tester" | "danilo" => Some("tester"),
        "qa" | "tala" => Some("qa"),
        "reviewer" | "magat" => Some("reviewer"),
        "explorer" | "bagtas" => Some("explorer"),
        _ => None,
    }
}

pub fn is_builtin_default_model(role_key: &str, model: &str) -> bool {
    let norm = builtin_role_key(role_key).unwrap_or(role_key.trim());
    BUILTIN_PRESETS
        .iter()
        .find(|p| p.role_key == norm)
        .is_some_and(|p| model.trim() == p.model.trim())
}

pub fn cli_model_for_role(role_key: &str, preset: &str) -> &'static str {
    let ultra = preset.trim() == "ultra";
    let norm = builtin_role_key(role_key).unwrap_or(role_key.trim());
    match (ultra, norm) {
        (false, "main") => "Gemini Neon (High)",
        (false, "designer") => "gemini-helium-high",
        (false, "frontend") => "gemini-4-neon-medium",
        (false, "backend") => "gemini-helium-medium",
        (false, "tester") => "gemini-helium-medium",
        (false, "qa") => "gemini-helium-low",
        (false, "reviewer") => "gemini-helium-high",
        (false, "explorer") => "gemini-helium-low",
        (true, "main") => "Gemini Carbon (High)",
        (true, "designer") => "gemini-helium-xhigh",
        (true, "frontend") => "gemini-4-neon-high",
        (true, "backend") => "gemini-helium-high",
        (true, "tester") => "gemini-helium-high",
        (true, "qa") => "gemini-helium-medium",
        (true, "reviewer") => "gemini-helium-xhigh",
        (true, "explorer") => "gemini-helium-medium",
        (false, _) => "gemini-helium-medium",
        (true, _) => "gemini-helium-high",
    }
}

pub fn local_subagent_model_for_role(role_key: &str, preset: &str) -> &'static str {
    let ultra = preset.trim() == "ultra";
    let norm = builtin_role_key(role_key).unwrap_or(role_key.trim());
    match (ultra, norm) {
        (false, "explorer") => "Gemini Helium (Low)",
        (false, "designer") => "Gemini Helium (High)",
        (false, "frontend") => "Gemini Neon (Medium)",
        (false, "backend") => "Gemini Helium (Medium)",
        (false, "tester") => "Gemini Helium (Medium)",
        (false, "qa") => "Gemini Helium (Low)",
        (false, "reviewer") => "Gemini Helium (High)",
        (true, "explorer") => "Gemini Helium (Medium)",
        (true, "designer") => "Gemini Helium (XHigh)",
        (true, "frontend") => "Gemini Neon (High)",
        (true, "backend") => "Gemini Helium (High)",
        (true, "tester") => "Gemini Helium (High)",
        (true, "qa") => "Gemini Helium (Medium)",
        (true, "reviewer") => "Gemini Helium (XHigh)",
        _ => "Gemini Helium (Medium)",
    }
}

pub fn main_mode_spec_for_role(role_key: &str, preset: &str) -> (&'static str, &'static str) {
    let ultra = preset.trim() == "ultra";
    let norm = builtin_role_key(role_key).unwrap_or(role_key.trim());
    match (ultra, norm) {
        (false, "explorer") => ("local", "Gemini Helium (Low)"),
        (false, "designer") => ("host-agy", "claude-sonnet-5-5-medium"),
        (false, "frontend") => ("local", "Gemini Neon (Medium)"),
        (false, "backend") => ("host-agy", "claude-sonnet-5-5-low"),
        (false, "tester") => ("local", "Gemini Helium (Medium)"),
        (false, "qa") => ("local", "Gemini Helium (Low)"),
        (false, "reviewer") => ("host-agy", "claude-opus-5-5-low"),
        (true, "explorer") => ("local", "Gemini Helium (Medium)"),
        (true, "designer") => ("host-agy", "claude-opus-5-5-high"),
        (true, "frontend") => ("local", "Gemini Neon (High)"),
        (true, "backend") => ("host-agy", "claude-sonnet-5-5-high"),
        (true, "tester") => ("host-agy", "claude-sonnet-5-5-medium"),
        (true, "qa") => ("local", "Gemini Helium (Medium)"),
        (true, "reviewer") => ("host-agy", "claude-opus-5-5-high"),
        _ => ("local", "Gemini Helium (Medium)"),
    }
}

pub fn magpie_display_for_role(role_key: &str, preset: &str) -> &'static str {
    let ultra = preset.trim() == "ultra";
    let norm = builtin_role_key(role_key).unwrap_or(role_key.trim());
    match (ultra, norm) {
        (false, "designer") => "claude:aws-quick/balanced[1m]",
        (false, "frontend") => "gemini-4-neon-medium",
        (false, "backend") => "claude:aws-quick/balanced[1m]",
        (false, "tester") => "codex:gpt-6-luna-med",
        (false, "qa") => "gemini-helium-low",
        (false, "reviewer") => "grok:grok-4.7-med",
        (false, "explorer") => "opencode:aws-quick/fast-low",
        (true, "designer") => "claude:aws-quick/smart[1m]",
        (true, "frontend") => "gemini-4-neon-high",
        (true, "backend") => "claude:aws-quick/balanced[1m]",
        (true, "tester") => "codex:gpt-6-luna-high",
        (true, "qa") => "gemini-helium-medium",
        (true, "reviewer") => "grok:4.7-500k-high",
        (true, "explorer") => "opencode:aws-quick/fast-med",
        (false, _) => "gemini-helium-medium",
        (true, _) => "gemini-helium-high",
    }
}

pub fn short_model_label(model: &str) -> String {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return "—".to_string();
    }
    let raw = trimmed.to_ascii_lowercase();
    if raw.starts_with("copilot:aws-quick/smart")
        || raw.starts_with("copilot:magpie/aws-quick/smart")
    {
        return "cp:aq-smart".to_string();
    }
    if raw.starts_with("copilot:aws-quick/balanced")
        || raw.starts_with("copilot:magpie/aws-quick/balanced")
    {
        return "cp:aq-bal".to_string();
    }
    if raw.starts_with("copilot:aws-quick/advanced")
        || raw.starts_with("copilot:magpie/aws-quick/advanced")
    {
        return "cp:aq-adv".to_string();
    }
    if raw.starts_with("copilot:aws-quick/fast")
        || raw.starts_with("copilot:magpie/aws-quick/fast")
    {
        return "cp:aq-fast".to_string();
    }
    if raw.starts_with("claude:aws-quick/smart")
        || raw.starts_with("claude:magpie/aws-quick/smart")
        || raw.starts_with("magpie/aws-quick/smart")
        || raw.starts_with("aws-quick/smart")
    {
        return "cc:aq-smart".to_string();
    }
    if raw.starts_with("claude:aws-quick/balanced")
        || raw.starts_with("claude:magpie/aws-quick/balanced")
        || raw.starts_with("magpie/aws-quick/balanced")
        || raw.starts_with("aws-quick/balanced")
    {
        return "cc:aq-bal".to_string();
    }
    if raw.starts_with("claude:aws-quick/advanced")
        || raw.starts_with("claude:magpie/aws-quick/advanced")
        || raw.starts_with("magpie/aws-quick/advanced")
        || raw.starts_with("aws-quick/advanced")
    {
        return "cc:aq-adv".to_string();
    }
    if raw.starts_with("claude:aws-quick/fast")
        || raw.starts_with("claude:magpie/aws-quick/fast")
    {
        return "cc:aq-fast".to_string();
    }
    if raw.starts_with("opencode:aws-quick/fast")
        || raw.starts_with("opencode:magpie/aws-quick/fast")
        || raw.starts_with("magpie/aws-quick/fast")
        || raw.starts_with("aws-quick/fast")
    {
        return "oc:aq-fast".to_string();
    }
    if raw.starts_with("codex:gpt-5.6-luna")
        || raw.starts_with("gpt-5.6-luna")
        || raw.starts_with("magpie/codex/gpt-5.6-luna")
    {
        return "cx:5.6-luna".to_string();
    }
    if raw.starts_with("codex:gpt-6-luna-high") || raw.starts_with("gpt-6-luna-high") {
        return "cx:luna-hi".to_string();
    }
    if raw.starts_with("codex:gpt-6-luna-med") || raw.starts_with("gpt-6-luna-med") {
        return "cx:luna-med".to_string();
    }
    if raw.starts_with("codex:gpt-6-luna")
        || raw.starts_with("magpie/codex/gpt-6-luna")
        || raw == "gpt-6-luna"
    {
        return "cx:gpt6luna".to_string();
    }
    if raw.starts_with("grok:4.7-500k")
        || raw.starts_with("grok:grok-4.7@500k")
        || raw.starts_with("grok:grok-4.7-500k")
        || raw.starts_with("magpie/grok/grok-4.7@500k")
        || raw.starts_with("grok-4.7@500k")
    {
        return "gk:4.7-500k".to_string();
    }
    if raw.starts_with("grok:grok-4.7")
        || raw.starts_with("magpie/grok/grok-4.7")
        || raw.starts_with("grok-4.7")
    {
        return "gk:grok-4.7".to_string();
    }
    match raw.as_str() {
        "claude-opus-5-5-high" | "claude opus 5.5 (high)" => return "opus-5.5-hi".to_string(),
        "claude-opus-5-5-medium" | "claude opus 5.5 (medium)" => {
            return "opus-5.5-med".to_string()
        }
        "claude-opus-5-5-low" | "claude opus 5.5 (low)" => return "opus-5.5-low".to_string(),
        "claude-sonnet-5-5-high" | "claude sonnet 5.5 (high)" => {
            return "sonnet-5.5-h".to_string()
        }
        "claude-sonnet-5-5-medium" | "claude sonnet 5.5 (medium)" => {
            return "sonnet-5.5-m".to_string()
        }
        "claude-sonnet-5-5-low" | "claude sonnet 5.5 (low)" => return "sonnet-5.5-l".to_string(),
        _ => {}
    }

    let mut s = String::with_capacity(raw.len());
    let mut prev_sep = false;
    for ch in raw.chars() {
        if matches!(ch, '(' | ')' | '[' | ']') {
            continue;
        }
        if ch.is_whitespace() || ch == '_' || ch == '.' {
            if !prev_sep {
                s.push('-');
                prev_sep = true;
            }
        } else {
            s.push(ch);
            prev_sep = false;
        }
    }
    let mut s = s.trim_matches('-').to_string();

    if let Some(rest) = s.strip_prefix("gemini-") {
        let mut cur = rest;
        while let Some((seg, tail)) = cur.split_once('-') {
            if !seg.is_empty() && seg.chars().all(|c| c.is_ascii_digit()) {
                cur = tail;
            } else {
                break;
            }
        }
        s = cur.to_string();
    }

    if let Some(rest) = s.strip_prefix("claude-") {
        if let Some((fam, after_fam)) = rest.split_once('-') {
            if !fam.is_empty() && fam.chars().all(|c| c.is_ascii_lowercase()) {
                let mut cur = after_fam;
                let mut stripped_digits = false;
                while let Some((seg, tail)) = cur.split_once('-') {
                    if !seg.is_empty() && seg.chars().all(|c| c.is_ascii_digit()) {
                        cur = tail;
                        stripped_digits = true;
                    } else {
                        break;
                    }
                }
                s = if stripped_digits {
                    format!("{fam}-{cur}")
                } else {
                    rest.to_string()
                };
            } else {
                s = rest.to_string();
            }
        } else {
            s = rest.to_string();
        }
    }

    if let Some(prefix) = s.strip_suffix("-medium") {
        s = format!("{prefix}-med");
    } else if let Some(prefix) = s.strip_suffix("-minimal") {
        s = format!("{prefix}-min");
    }

    if s.chars().count() > 12 {
        if let Some(prefix) = s.strip_suffix("-xhigh") {
            s = format!("{prefix}-xhi");
        } else if let Some(prefix) = s.strip_suffix("-high") {
            s = format!("{prefix}-hi");
        }
    }

    s.chars().take(12).collect()
}

fn agy_tier_for_model(model: &str) -> &'static str {
    match model.trim() {
        "inherit" => "inherit",
        "pro" => "pro",
        "flash" => "flash",
        "flash_lite" => "flash_lite",
        other => {
            let lower = other.to_ascii_lowercase();
            if lower.contains("helium") || lower.contains("neon") || lower.contains("carbon") {
                "pro"
            } else if lower.contains("hydrogen") {
                "flash"
            } else if lower.contains("flash_lite") || lower.contains("flash-lite") {
                "flash_lite"
            } else {
                "inherit"
            }
        }
    }
}

pub fn home_dir_or_fallback() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| {
        if cfg!(windows) {
            PathBuf::from("C:\\Users\\Default")
        } else {
            PathBuf::from("/tmp")
        }
    })
}

pub fn default_repos_root() -> PathBuf {
    home_dir_or_fallback().join("repos")
}

pub fn settings_file_path() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| home_dir_or_fallback().join(".config"));
    base.join("agy-fleet-desktop").join("settings.json")
}

pub fn agents_dir_for_home(home: &Path) -> PathBuf {
    home.join(".gemini").join("config").join("agents")
}

pub fn claude_agents_dir_for_home(home: &Path) -> PathBuf {
    home.join(".claude").join("agents")
}

pub fn codex_agents_file_for_home(home: &Path) -> PathBuf {
    home.join(".codex").join("AGENTS.md")
}

pub fn load_settings_from(path: &Path) -> DesktopSettings {
    let Ok(raw) = fs::read_to_string(path) else {
        return DesktopSettings::default();
    };
    let mut settings: DesktopSettings = serde_json::from_str(&raw).unwrap_or_default();
    if settings.repos_root.trim().is_empty() {
        settings.repos_root = default_repos_root().to_string_lossy().into_owned();
    }
    if validate_preferred_cli(&settings.preferred_cli).is_err() {
        settings.preferred_cli = "agy".to_string();
    }
    if validate_mode(&settings.fallback_mode).is_err() {
        settings.fallback_mode = "main".to_string();
    }
    if validate_preset(&settings.fallback_preset).is_err() {
        settings.fallback_preset = "pro".to_string();
    }
    settings.container_clis = sanitize_container_clis(&settings.container_clis);
    settings.model_overrides = sanitize_model_overrides(&settings.model_overrides);
    settings
}

pub fn load_settings() -> DesktopSettings {
    load_settings_from(&settings_file_path())
}

pub fn save_settings_to(path: &Path, settings: &DesktopSettings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize desktop settings: {e}"))?;
    write_atomic_private(path, &format!("{json}\n"))
        .map_err(|e| format!("Failed to write settings {}: {e}", path.display()))
}

pub fn save_settings(settings: &DesktopSettings) -> Result<(), String> {
    save_settings_to(&settings_file_path(), settings)
}

pub fn validate_preferred_cli(cli: &str) -> Result<&'static str, String> {
    match cli.trim() {
        "agy" => Ok("agy"),
        "claude" => Ok("claude"),
        "codex" => Ok("codex"),
        "opencode" => Ok("opencode"),
        other => Err(format!(
            "Invalid preferred CLI '{other}': expected one of agy, claude, codex, opencode"
        )),
    }
}

/// Keeps only whitelisted CLIs (deduped, order preserved); defaults to `["agy"]`.
pub fn sanitize_container_clis(raw: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in raw {
        if let Ok(cli) = validate_preferred_cli(item) {
            if !out.iter().any(|c| c == cli) {
                out.push(cli.to_string());
            }
        }
    }
    if out.is_empty() {
        out.push("agy".to_string());
    }
    out
}

/// Keys must be role keys or agent slugs; values are single-line, non-empty, <= 120 chars.
pub fn sanitize_model_overrides(raw: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    raw.iter()
        .filter_map(|(k, v)| {
            let key = validate_agent_slug(&k.trim().to_ascii_lowercase()).ok()?;
            let val = sanitize_frontmatter_field(v);
            (!val.is_empty() && val.chars().count() <= 120).then_some((key, val))
        })
        .collect()
}

fn model_override_for(overrides: &BTreeMap<String, String>, slug: &str) -> Option<String> {
    overrides
        .get(slug)
        .or_else(|| builtin_role_key(slug).and_then(|role| overrides.get(role)))
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
}

pub fn validate_agent_slug(slug: &str) -> Result<String, String> {
    let trimmed = slug.trim();
    if trimmed == "warmup" {
        return Err("Agent slug 'warmup' is reserved".to_string());
    }
    let bytes = trimmed.as_bytes();
    if !(2..=32).contains(&bytes.len()) {
        return Err("Agent slug must be 2-32 lowercase characters".to_string());
    }
    if !bytes[0].is_ascii_lowercase() {
        return Err("Agent slug must start with a lowercase letter (a-z)".to_string());
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
    {
        return Err(
            "Agent slug may only contain lowercase letters, digits, and hyphens".to_string(),
        );
    }
    Ok(trimmed.to_string())
}

pub fn expand_home_prefix(raw: &str, home: &Path) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        return home.join(rest).to_string_lossy().into_owned();
    }
    trimmed.to_string()
}

pub fn validate_repos_root_candidate(raw: &str) -> Result<PathBuf, String> {
    validate_repos_root_candidate_for_home(raw, &home_dir_or_fallback())
}

pub fn validate_repos_root_candidate_for_home(raw: &str, home: &Path) -> Result<PathBuf, String> {
    let raw_trimmed = raw.trim();
    if raw_trimmed.is_empty() {
        return Err("Repositories root path must not be empty".to_string());
    }
    if matches!(raw_trimmed, "~" | "~/" | "~\\") {
        return Err("Repositories root must be a subfolder (e.g. ~/repos), not the home root".to_string());
    }
    if raw_trimmed.starts_with("//") || raw_trimmed.starts_with("\\\\") || raw_trimmed.starts_with("/\\") {
        return Err("Repositories root cannot be a UNC or double-slash network path".to_string());
    }
    let expanded = expand_home_prefix(raw_trimmed, home);
    let trimmed = expanded.as_str();
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, '&' | '%' | '^' | '|' | '<' | '>' | '"' | ';' | '`' | '$'))
    {
        return Err(
            "Repositories root path must not contain shell metacharacters (& % ^ | < > \" ; ` $)"
                .to_string(),
        );
    }
    let bytes = trimmed.as_bytes();
    let is_win_drive_root = bytes.len() <= 3
        && bytes.get(1) == Some(&b':')
        && bytes.get(2).is_none_or(|b| *b == b'\\' || *b == b'/');
    let has_win_drive_prefix = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');

    // POSIX/WSL paths are not `is_absolute()` on Windows (no drive prefix), so accept them explicitly.
    let has_posix_abs_prefix =
        trimmed.starts_with('/') && trimmed.len() > 1 && !trimmed.starts_with("//");

    let candidate = PathBuf::from(trimmed);
    let is_unix_root = candidate == Path::new("/") || trimmed.chars().all(|c| c == '/');
    if is_unix_root || is_win_drive_root {
        return Err("Repositories root cannot be a filesystem root (/ or C:\\)".to_string());
    }
    if !candidate.is_absolute() && !has_win_drive_prefix && !has_posix_abs_prefix {
        return Err("Repositories root must be an absolute path".to_string());
    }
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
        || trimmed.split(['/', '\\']).any(|seg| seg == "..")
    {
        return Err("Repositories root must not contain '..' traversal segments".to_string());
    }
    if candidate.parent().is_none() {
        return Err("Repositories root cannot be a filesystem root (/ or C:\\)".to_string());
    }

    let check_dot_under_home = |p: &Path, h: &Path| -> Result<(), String> {
        if let Ok(rel) = p.strip_prefix(h) {
            if let Some(Component::Normal(first)) = rel.components().next() {
                if first.to_string_lossy().starts_with('.') {
                    return Err(format!(
                        "Repositories root cannot be inside hidden home directory '{}'",
                        first.to_string_lossy()
                    ));
                }
            }
        }
        Ok(())
    };

    check_dot_under_home(&candidate, home)?;
    if let Ok(canon) = fs::canonicalize(&candidate) {
        check_dot_under_home(&canon, home)?;
        if let Ok(canon_home) = fs::canonicalize(home) {
            check_dot_under_home(&canon, &canon_home)?;
        }
    }

    const SENSITIVE_DOTDIRS: &[&str] = &[
        ".ssh", ".config", ".gemini", ".claude", ".codex", ".aws", ".gnupg",
    ];
    for seg in trimmed.split(['/', '\\']) {
        if SENSITIVE_DOTDIRS.contains(&seg) {
            return Err(format!(
                "Repositories root cannot target sensitive config directory '{seg}'"
            ));
        }
    }

    Ok(candidate)
}

fn ensure_not_symlink(path: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to operate on symlink path: {}",
                path.display()
            ));
        }
    }
    Ok(())
}

pub fn write_atomic_private(path: &Path, content: &str) -> Result<(), String> {
    ensure_not_symlink(path)?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| format!("Path has no parent directory: {}", path.display()))?;
    ensure_not_symlink(parent)?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("Invalid file name in path: {}", path.display()))?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let write_res: Result<(), String> = (|| {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        let mut file = opts
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temp file {}: {e}", tmp_path.display()))?;
        #[cfg(unix)]
        {
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        }
        file.write_all(content.as_bytes())
            .map_err(|e| format!("Failed to write temp file {}: {e}", tmp_path.display()))?;
        file.sync_all()
            .map_err(|e| format!("Failed to sync temp file {}: {e}", tmp_path.display()))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to atomically replace {}: {err}",
            path.display()
        ));
    }

    Ok(())
}

pub fn sanitize_frontmatter_field(val: &str) -> String {
    val.chars()
        .map(|c| {
            if c == '\r' || c == '\n' || c == '\t' || c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn escape_yaml_double_quoted(val: &str) -> String {
    sanitize_frontmatter_field(val)
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}

fn unquote_yaml_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        let inner = &trimmed[1..trimmed.len() - 1];
        if trimmed.starts_with('"') {
            inner.replace("\\\"", "\"").replace("\\\\", "\\")
        } else {
            inner.to_string()
        }
    } else {
        trimmed.to_string()
    }
}

fn parse_tools_value(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    inner
        .split(',')
        .map(|item| sanitize_frontmatter_field(&unquote_yaml_value(item)))
        .filter(|item| !item.is_empty())
        .collect()
}

#[derive(Debug, Default)]
pub struct ParsedAgentMd {
    pub name: Option<String>,
    pub description: Option<String>,
    pub tools: Vec<String>,
    pub model: Option<String>,
    pub fleet_model: Option<String>,
    pub instructions: String,
}

pub fn parse_agent_md(content: &str) -> ParsedAgentMd {
    let normalized = content.replace("\r\n", "\n");
    let mut lines = normalized.lines();
    let Some(first) = lines.next() else {
        return ParsedAgentMd::default();
    };
    if first.trim() != "---" {
        return ParsedAgentMd {
            instructions: normalized.trim().to_string(),
            ..Default::default()
        };
    }

    let mut fm_lines = Vec::new();
    let mut body_lines = Vec::new();
    let mut in_body = false;
    for line in lines {
        if !in_body && line.trim() == "---" {
            in_body = true;
            continue;
        }
        if in_body {
            body_lines.push(line);
        } else {
            fm_lines.push(line);
        }
    }

    if !in_body {
        return ParsedAgentMd {
            instructions: normalized.trim().to_string(),
            ..Default::default()
        };
    }

    let mut parsed = ParsedAgentMd {
        instructions: body_lines.join("\n").trim().to_string(),
        ..Default::default()
    };

    let mut collecting_tools = false;
    let mut raw_model: Option<String> = None;
    let mut fleet_model: Option<String> = None;
    for line in fm_lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(comment_body) = trimmed.strip_prefix('#') {
            if let Some((key, val)) = comment_body.trim().split_once(':') {
                let key = key.trim();
                if key == "fleet_model" || key == "fleet-model" {
                    let v = sanitize_frontmatter_field(&unquote_yaml_value(val.trim()));
                    if !v.is_empty() {
                        fleet_model = Some(v);
                    }
                }
            }
            continue;
        }
        if collecting_tools && trimmed.starts_with("- ") {
            let tool = sanitize_frontmatter_field(&unquote_yaml_value(&trimmed[2..]));
            if !tool.is_empty() {
                parsed.tools.push(tool);
            }
            continue;
        }
        collecting_tools = false;
        let Some((key, val)) = trimmed.split_once(':') else {
            continue;
        };
        let key = key.trim();
        let val = val.trim();
        match key {
            "name" => {
                let v = sanitize_frontmatter_field(&unquote_yaml_value(val));
                if !v.is_empty() {
                    parsed.name = Some(v);
                }
            }
            "description" => {
                let v = sanitize_frontmatter_field(&unquote_yaml_value(val));
                if !v.is_empty() {
                    parsed.description = Some(v);
                }
            }
            "model" => {
                let v = sanitize_frontmatter_field(&unquote_yaml_value(val));
                if !v.is_empty() {
                    raw_model = Some(v);
                }
            }
            "tools" => {
                if val.is_empty() {
                    collecting_tools = true;
                } else {
                    parsed.tools = parse_tools_value(val);
                }
            }
            _ => {}
        }
    }

    parsed.fleet_model = fleet_model.clone();
    parsed.model = fleet_model.or(raw_model);
    parsed
}

fn sanitize_tools(tools: &[String]) -> Vec<String> {
    tools
        .iter()
        .map(|t| {
            sanitize_frontmatter_field(t)
                .replace([',', '[', ']', '"', '\''], "")
                .trim()
                .to_string()
        })
        .filter(|t| !t.is_empty())
        .collect()
}

pub fn render_agent_md(
    slug: &str,
    description: &str,
    tools: &[String],
    main_agent: bool,
    model: &str,
    instructions: &str,
) -> String {
    let clean_slug = sanitize_frontmatter_field(slug);
    let clean_desc = escape_yaml_double_quoted(description);
    let clean_tools = sanitize_tools(tools);
    let clean_model = {
        let m = sanitize_frontmatter_field(model);
        if m.is_empty() {
            "inherit".to_string()
        } else {
            m
        }
    };
    let agy_tier = agy_tier_for_model(&clean_model);
    let fleet_model_line = if matches!(
        clean_model.as_str(),
        "inherit" | "pro" | "flash" | "flash_lite"
    ) {
        String::new()
    } else {
        format!("# fleet_model: {clean_model}\n")
    };
    let body = instructions.replace("\r\n", "\n").trim().to_string();
    format!(
        "---\nname: {clean_slug}\ndescription: \"{clean_desc}\"\ntools: [{}]\nsubagent: true\nmainAgent: {main_agent}\n{fleet_model_line}model: {agy_tier}\n---\n{body}\n",
        clean_tools.join(", ")
    )
}

pub fn render_claude_agent_md(slug: &str, description: &str, instructions: &str) -> String {
    let clean_slug = sanitize_frontmatter_field(slug);
    let clean_desc = escape_yaml_double_quoted(description);
    let body = instructions.replace("\r\n", "\n").trim().to_string();
    format!("---\nname: {clean_slug}\ndescription: \"{clean_desc}\"\n---\n{body}\n")
}

fn title_case_slug(slug: &str) -> String {
    slug.split('-')
        .filter(|s| !s.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_custom_name_role(slug: &str, description: &str) -> (String, String) {
    if let Some((head, _)) = description.split_once(". ") {
        if let Some((name, role)) = head.split_once(" — ").or_else(|| head.split_once(" - ")) {
            let n = name.trim();
            let r = role.trim();
            if !n.is_empty() && !r.is_empty() {
                return (n.to_string(), r.to_string());
            }
        }
    }
    (title_case_slug(slug), slug.to_string())
}

pub fn list_agent_profiles_in(agents_dir: &Path) -> Result<Vec<AgentProfile>, String> {
    let mut seen = HashSet::new();
    let mut profiles = Vec::new();

    for preset in BUILTIN_PRESETS {
        seen.insert(preset.slug.to_string());
        let agent_path = agents_dir.join(preset.slug).join("agent.md");
        if let Ok(raw) = fs::read_to_string(&agent_path) {
            let parsed = parse_agent_md(&raw);
            let description = parsed
                .description
                .unwrap_or_else(|| preset.description.to_string());
            let is_legacy_tier = parsed.fleet_model.is_none()
                && matches!(
                    parsed.model.as_deref().map(str::trim),
                    Some("flash" | "flash_lite" | "pro" | "inherit")
                );
            let model = if is_legacy_tier {
                preset.model.to_string()
            } else {
                parsed.model.unwrap_or_else(|| preset.model.to_string())
            };
            let tools = if parsed.tools.is_empty() {
                preset.tools.iter().map(|s| s.to_string()).collect()
            } else {
                parsed.tools
            };
            let instructions = if parsed.instructions.is_empty() {
                preset.instructions.to_string()
            } else {
                parsed.instructions
            };
            let model_customized = !is_legacy_tier && model.trim() != preset.model.trim();
            let customized = instructions.trim() != preset.instructions.trim()
                || description.trim() != preset.description.trim()
                || model_customized;
            profiles.push(AgentProfile {
                slug: preset.slug.to_string(),
                name: preset.name.to_string(),
                role: preset.role_title.to_string(),
                description,
                model,
                tools,
                instructions,
                is_builtin: true,
                installed: true,
                customized,
            });
        } else {
            profiles.push(AgentProfile {
                slug: preset.slug.to_string(),
                name: preset.name.to_string(),
                role: preset.role_title.to_string(),
                description: preset.description.to_string(),
                model: preset.model.to_string(),
                tools: preset.tools.iter().map(|s| s.to_string()).collect(),
                instructions: preset.instructions.to_string(),
                is_builtin: true,
                installed: false,
                customized: false,
            });
        }
    }

    if let Ok(entries) = fs::read_dir(agents_dir) {
        let mut custom_slugs = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let slug = entry.file_name().to_string_lossy().into_owned();
            if slug == "warmup" || seen.contains(&slug) {
                continue;
            }
            if validate_agent_slug(&slug).is_err() {
                continue;
            }
            if path.join("agent.md").is_file() {
                custom_slugs.push(slug);
            }
        }
        custom_slugs.sort();
        for slug in custom_slugs {
            let agent_path = agents_dir.join(&slug).join("agent.md");
            let Ok(raw) = fs::read_to_string(&agent_path) else {
                continue;
            };
            let parsed = parse_agent_md(&raw);
            let description = parsed.description.unwrap_or_default();
            let (name, role) = extract_custom_name_role(&slug, &description);
            let tools = if parsed.tools.is_empty() {
                vec!["read_file".to_string(), "run_command".to_string()]
            } else {
                parsed.tools
            };
            profiles.push(AgentProfile {
                slug,
                name,
                role,
                description,
                model: parsed.model.unwrap_or_else(|| "inherit".to_string()),
                tools,
                instructions: parsed.instructions,
                is_builtin: false,
                installed: true,
                customized: true,
            });
        }
    }

    Ok(profiles)
}

pub fn load_agent_profile_for_dispatch(home: &Path, slug: &str) -> Option<AgentProfile> {
    let agents_dir = agents_dir_for_home(home);
    let profiles = list_agent_profiles_in(&agents_dir).ok()?;
    profiles.into_iter().find(|p| p.slug == slug)
}

pub fn save_agent_profile_in(
    agents_dir: &Path,
    claude_dir: &Path,
    req: &SaveAgentProfileRequest,
) -> Result<AgentProfile, String> {
    save_agent_profile_with_codex_in(agents_dir, claude_dir, None, req)
}

pub fn save_agent_profile_with_codex_in(
    agents_dir: &Path,
    claude_dir: &Path,
    codex_file: Option<&Path>,
    req: &SaveAgentProfileRequest,
) -> Result<AgentProfile, String> {
    let slug = validate_agent_slug(&req.slug)?;
    let builtin = find_builtin(&slug);

    let (name, role, description, model, tools, instructions, main_agent) =
        if req.reset_to_default.unwrap_or(false) {
            let preset = builtin.ok_or_else(|| {
                format!("Cannot reset custom agent '{slug}': no built-in default exists")
            })?;
            (
                preset.name.to_string(),
                preset.role_title.to_string(),
                preset.description.to_string(),
                preset.model.to_string(),
                preset
                    .tools
                    .iter()
                    .map(|s| s.to_string())
                    .collect::<Vec<_>>(),
                preset.instructions.to_string(),
                preset.main_agent,
            )
        } else {
            let clean_instructions = req.instructions.replace("\r\n", "\n").trim().to_string();
            if clean_instructions.is_empty() {
                return Err("Agent instructions must not be empty".to_string());
            }
            let clean_name = {
                let s = sanitize_frontmatter_field(&req.name);
                if s.is_empty() {
                    builtin
                        .map(|b| b.name.to_string())
                        .unwrap_or_else(|| title_case_slug(&slug))
                } else {
                    s
                }
            };
            let clean_role = {
                let s = sanitize_frontmatter_field(&req.role);
                if s.is_empty() {
                    builtin
                        .map(|b| b.role_title.to_string())
                        .unwrap_or_else(|| slug.clone())
                } else {
                    s
                }
            };
            let mut clean_desc = sanitize_frontmatter_field(&req.description);
            if clean_desc.is_empty() {
                clean_desc = format!("{clean_name} — {clean_role}. Custom agent profile.");
            } else if builtin.is_none()
                && !clean_desc.contains(" — ")
                && !clean_desc.contains(" - ")
            {
                clean_desc = format!("{clean_name} — {clean_role}. {clean_desc}");
            }
            let clean_model = req
                .model
                .as_deref()
                .map(sanitize_frontmatter_field)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    builtin
                        .map(|b| b.model.to_string())
                        .unwrap_or_else(|| "inherit".to_string())
                });
            let clean_tools = req
                .tools
                .as_deref()
                .map(sanitize_tools)
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| {
                    builtin
                        .map(|b| b.tools.iter().map(|s| s.to_string()).collect())
                        .unwrap_or_else(|| {
                            vec![
                                "read_file".to_string(),
                                "edit_file".to_string(),
                                "write_file".to_string(),
                                "run_command".to_string(),
                            ]
                        })
                });
            let main_agent = builtin.map(|b| b.main_agent).unwrap_or(true);
            (
                clean_name,
                clean_role,
                clean_desc,
                clean_model,
                clean_tools,
                clean_instructions,
                main_agent,
            )
        };

    let target_dir = agents_dir.join(&slug);
    ensure_not_symlink(&target_dir)?;
    let rendered = render_agent_md(
        &slug,
        &description,
        &tools,
        main_agent,
        &model,
        &instructions,
    );
    let target_file = target_dir.join("agent.md");
    write_atomic_private(&target_file, &rendered)
        .map_err(|e| format!("Failed to write {}: {e}", target_file.display()))?;

    if req.sync_cross_cli.unwrap_or(false) {
        let claude_file = claude_dir.join(format!("{slug}.md"));
        let claude_content = render_claude_agent_md(&slug, &description, &instructions);
        write_atomic_private(&claude_file, &claude_content)
            .map_err(|e| format!("Failed to write {}: {e}", claude_file.display()))?;
    }

    if let Some(codex_path) = codex_file {
        let should_sync_codex = req.sync_cross_cli.unwrap_or(false)
            || fs::read_to_string(codex_path)
                .is_ok_and(|raw| raw.contains(CODEX_START_MARKER));
        if should_sync_codex {
            let profiles = list_agent_profiles_in(agents_dir)?;
            sync_codex_agents_file(codex_path, &profiles)?;
        }
    }

    let customized = match builtin {
        Some(preset) => {
            instructions.trim() != preset.instructions.trim()
                || description.trim() != preset.description.trim()
                || model.trim() != preset.model.trim()
        }
        None => true,
    };

    Ok(AgentProfile {
        slug,
        name,
        role,
        description,
        model,
        tools,
        instructions,
        is_builtin: builtin.is_some(),
        installed: true,
        customized,
    })
}

pub fn delete_agent_profile_in(
    agents_dir: &Path,
    claude_dir: &Path,
    slug: &str,
) -> Result<ActionResult, String> {
    let valid_slug = validate_agent_slug(slug)?;
    if find_builtin(&valid_slug).is_some() {
        return Err(format!(
            "Built-in agent '{valid_slug}' cannot be deleted; use reset_to_default instead"
        ));
    }

    let target_dir = agents_dir.join(&valid_slug);
    ensure_not_symlink(&target_dir)?;
    let agent_file = target_dir.join("agent.md");
    ensure_not_symlink(&agent_file)?;
    if agent_file.exists() {
        fs::remove_file(&agent_file)
            .map_err(|e| format!("Failed to remove {}: {e}", agent_file.display()))?;
    }
    if target_dir.is_dir() {
        let _ = fs::remove_dir(&target_dir);
    }
    let claude_file = claude_dir.join(format!("{valid_slug}.md"));
    ensure_not_symlink(&claude_file)?;
    if claude_file.exists() {
        let _ = fs::remove_file(&claude_file);
    }

    Ok(ActionResult {
        ok: true,
        message: format!("Deleted custom agent '{valid_slug}'"),
    })
}

pub fn sync_codex_agents_file(codex_file: &Path, profiles: &[AgentProfile]) -> Result<(), String> {
    ensure_not_symlink(codex_file)?;
    if let Some(parent) = codex_file.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
    }

    let mut block = String::new();
    block.push_str(CODEX_START_MARKER);
    block.push('\n');
    block.push_str("## agy-fleet Team Roles\n");
    for profile in profiles.iter().filter(|p| p.installed) {
        let mut clean_desc = sanitize_frontmatter_field(&profile.description);
        if !profile.name.is_empty() {
            let em_prefix = format!("{} — ", profile.name);
            let dash_prefix = format!("{} - ", profile.name);
            if clean_desc.starts_with(&em_prefix) || clean_desc.starts_with(&dash_prefix) {
                if let Some((_, rest)) = clean_desc.split_once(". ") {
                    clean_desc = rest.trim().to_string();
                }
            }
        }
        block.push_str(&format!(
            "- `{}` ({} — {}): {}\n",
            profile.slug, profile.name, profile.role, clean_desc
        ));
    }
    block.push_str(CODEX_END_MARKER);

    let existing = fs::read_to_string(codex_file).unwrap_or_default();
    let updated = if let (Some(start), Some(end)) = (
        existing.find(CODEX_START_MARKER),
        existing.find(CODEX_END_MARKER),
    ) {
        if start < end {
            let after_end = end + CODEX_END_MARKER.len();
            let prefix = existing[..start].trim_end_matches('\n');
            let suffix = existing[after_end..].trim_start_matches('\n');
            let mut out = String::new();
            if !prefix.is_empty() {
                out.push_str(prefix);
                out.push_str("\n\n");
            }
            out.push_str(&block);
            if !suffix.is_empty() {
                out.push_str("\n\n");
                out.push_str(suffix);
            }
            out.push('\n');
            out
        } else {
            append_block(&existing, &block)
        }
    } else {
        append_block(&existing, &block)
    };

    write_atomic_private(codex_file, &updated)
        .map_err(|e| format!("Failed to write {}: {e}", codex_file.display()))
}

fn append_block(existing: &str, block: &str) -> String {
    let trimmed = existing.trim_end_matches('\n');
    if trimmed.is_empty() {
        format!("{block}\n")
    } else {
        format!("{trimmed}\n\n{block}\n")
    }
}

pub fn write_standalone_delegation_rule(
    home: &Path,
    mode: &str,
    preset: &str,
) -> Result<(), String> {
    let rule_path = home
        .join(".gemini")
        .join("config")
        .join("rules")
        .join("delegation.md");
    ensure_not_symlink(&rule_path)?;
    if rule_path.exists() {
        let existing = fs::read_to_string(&rule_path)
            .map_err(|e| format!("Failed to read {}: {e}", rule_path.display()))?;
        if !existing.contains("# Team (Standalone") {
            return Ok(());
        }
    }
    let entry_call = |slug: &str, role_key: &str| -> String {
        if mode == "main" {
            let (runner, model) = main_mode_spec_for_role(role_key, preset);
            if runner == "host-agy" {
                return format!("`agy --agent {slug} --model {model} ...`");
            }
            return format!("`invoke_subagent(TypeName=\"{slug}\", Model=\"{model}\", ...)`");
        }
        let model = local_subagent_model_for_role(role_key, preset);
        format!("`invoke_subagent(TypeName=\"{slug}\", Model=\"{model}\", ...)`")
    };
    let intro = if mode == "main" {
        "Lead directly or delegate via `invoke_subagent` (local Gemini roles) or `agy --agent <slug> --model <model>` (host-agy Claude roles) using subagents configured in `~/.gemini/config/agents/`:"
    } else {
        "Lead directly or delegate via `invoke_subagent` using local subagents configured in `~/.gemini/config/agents/`:"
    };
    let bagtas_call = entry_call("bagtas", "explorer");
    let isagani_call = entry_call("isagani", "designer");
    let angkatan_call = entry_call("angkatan", "frontend");
    let ricardo_call = entry_call("ricardo", "backend");
    let danilo_call = entry_call("danilo", "tester");
    let tala_call = entry_call("tala", "qa");
    let magat_call = entry_call("magat", "reviewer");
    let content = format!(
        "---\ntrigger: always_on\ndescription: \"How the main terminal leads the agent team\"\n---\n\n# Team (Standalone: mode={mode}, preset={preset})\n\n{intro}\n\n- `bagtas` (`explorer`, {bagtas_call}): Codebase Explorer — read-only bounded searches\n- `isagani` (`designer`, {isagani_call}): UI/UX Designer — spec and visual review\n- `angkatan` (`frontend`, {angkatan_call}): Frontend Engineer — UI and client code\n- `ricardo` (`backend`, {ricardo_call}): Backend Engineer — APIs, data, services, Tauri/Rust native code\n- `danilo` (`tester`, {danilo_call}): Test Engineer — unit and integration tests\n- `tala` (`qa`, {tala_call}): QA Tester — browser checks of user flows\n- `magat` (`reviewer`, {magat_call}): Code Reviewer — read-only review of the git diff\n"
    );
    write_atomic_private(&rule_path, &content)
        .map_err(|e| format!("Failed to write {}: {e}", rule_path.display()))
}

pub const NODE_LTS_VERSION: &str = "22.14.0";
const WINGET_FLAGS: &str = "--accept-package-agreements --accept-source-agreements";
const INSTALL_PS1_URL: &str = "https://antigravity.google/cli/install.ps1";
const INSTALL_SH_URL: &str = "https://antigravity.google/cli/install.sh";
pub const SKILLS_NPX_ARGS: &str = "--yes skills@latest add vercel-labs/ui --skill ui-sdk -y";

/// Tools `fleet_install_tool` may install (everything in the report except `magpie`).
pub const INSTALLABLE_TOOLS: [&str; 8] = [
    "node", "docker", "git", "agy", "claude", "codex", "opencode", "skills",
];

pub fn validate_install_tool(tool: &str) -> Result<&'static str, String> {
    INSTALLABLE_TOOLS
        .iter()
        .find(|t| **t == tool.trim())
        .copied()
        .ok_or_else(|| {
            format!(
                "Invalid tool '{}': expected one of {}",
                tool.trim(),
                INSTALLABLE_TOOLS.join(", ")
            )
        })
}

pub fn npm_package_for_tool(tool: &str) -> Option<&'static str> {
    match tool {
        "claude" => Some("@anthropic-ai/claude-code"),
        "codex" => Some("@openai/codex"),
        "opencode" => Some("opencode-ai"),
        _ => None,
    }
}

pub fn winget_id_for_tool(tool: &str) -> Option<&'static str> {
    match tool {
        "node" => Some("OpenJS.NodeJS.LTS"),
        "docker" => Some("Docker.DockerDesktop"),
        "git" => Some("Git.Git"),
        _ => None,
    }
}

fn node_dist_arch(arch: &str) -> &'static str {
    if matches!(arch, "aarch64" | "arm64") {
        "arm64"
    } else {
        "x64"
    }
}

/// Zero-subprocess package-manager probe: winget/powershell on Windows, apt/dnf/pacman/sh elsewhere.
pub fn detect_package_manager(path_env: &str) -> String {
    if cfg!(windows) {
        let has_winget = find_executable_in_path("winget.exe", path_env).is_some()
            || find_executable_in_path("winget", path_env).is_some();
        return if has_winget { "winget" } else { "powershell" }.to_string();
    }
    for (bin, name) in [("apt-get", "apt"), ("dnf", "dnf"), ("pacman", "pacman")] {
        if find_executable_in_path(bin, path_env).is_some()
            || Path::new("/usr/bin").join(bin).is_file()
        {
            return name.to_string();
        }
    }
    "sh".to_string()
}

const PS_TLS12: &str =
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;";

pub fn tool_install_commands(tool: &str, package_manager: &str, arch: &str) -> ToolInstallCommands {
    let winget = |id: &str| {
        let c = format!("winget install -e --id {id} {WINGET_FLAGS}");
        (c.clone(), c)
    };
    let npm_global = |pkg: &str| ToolInstallCommands {
        powershell: format!("npm.cmd install -g {pkg}"),
        cmd: format!("npm install -g {pkg}"),
        bash: format!("npm install -g --prefix \"$HOME/.local\" {pkg}"),
    };
    match tool {
        "node" => {
            let (powershell, cmd) = winget("OpenJS.NodeJS.LTS");
            let (v, a) = (NODE_LTS_VERSION, node_dist_arch(arch));
            ToolInstallCommands {
                powershell,
                cmd,
                bash: format!(
                    "tmp=\"$(mktemp -d)\" && trap 'rm -rf \"$tmp\"' EXIT && \
                     curl --proto '=https' --tlsv1.2 -fsSL -o \"$tmp/node-v{v}-linux-{a}.tar.gz\" https://nodejs.org/dist/v{v}/node-v{v}-linux-{a}.tar.gz && \
                     curl --proto '=https' --tlsv1.2 -fsSL -o \"$tmp/SHASUMS256.txt\" https://nodejs.org/dist/v{v}/SHASUMS256.txt && \
                     sum_line=\"$(grep \" node-v{v}-linux-{a}.tar.gz$\" \"$tmp/SHASUMS256.txt\")\" && [ -n \"$sum_line\" ] && printf '%s\\n' \"$sum_line\" | (cd \"$tmp\" && sha256sum -c -) && \
                     mkdir -p \"$HOME/.local\" && tar -xzf \"$tmp/node-v{v}-linux-{a}.tar.gz\" -C \"$HOME/.local\" --strip-components=1"
                ),
            }
        }
        "docker" => {
            let (powershell, cmd) = winget("Docker.DockerDesktop");
            let bash = match package_manager {
                "apt" => "sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 && sudo usermod -aG docker \"$USER\"",
                "dnf" => "sudo dnf install -y moby-engine docker-compose && sudo systemctl enable --now docker && sudo usermod -aG docker \"$USER\"",
                "pacman" => "sudo pacman -S --needed --noconfirm docker docker-compose && sudo systemctl enable --now docker && sudo usermod -aG docker \"$USER\"",
                _ => "curl --proto '=https' --tlsv1.2 -fsSL https://get.docker.com | sh && sudo usermod -aG docker \"$USER\"",
            };
            ToolInstallCommands { powershell, cmd, bash: bash.to_string() }
        }
        "git" => {
            let (powershell, cmd) = winget("Git.Git");
            let bash = match package_manager {
                "apt" => "sudo apt-get update && sudo apt-get install -y git",
                "dnf" => "sudo dnf install -y git",
                "pacman" => "sudo pacman -S --needed --noconfirm git",
                _ => "echo 'Install git with your distro package manager' >&2; exit 1",
            };
            ToolInstallCommands { powershell, cmd, bash: bash.to_string() }
        }
        "agy" => ToolInstallCommands {
            powershell: format!("{PS_TLS12} irm {INSTALL_PS1_URL} | iex"),
            cmd: format!(
                "powershell -NoProfile -ExecutionPolicy Bypass -Command \"{PS_TLS12} irm {INSTALL_PS1_URL} | iex\""
            ),
            bash: format!(
                "mkdir -p \"$HOME/.local/bin\" && curl --proto '=https' --tlsv1.2 -fsSL {INSTALL_SH_URL} | bash -s -- --dir \"$HOME/.local/bin\""
            ),
        },
        "claude" | "codex" | "opencode" => npm_global(npm_package_for_tool(tool).unwrap_or_default()),
        "magpie" => {
            let hint = if cfg!(windows) {
                "Install the Magpie binary so `magpie` is on PATH, then run `magpie tray`"
            } else {
                "Install the Magpie binary (`~/.local/bin/magpie`) so `magpie` is on PATH, then run `magpie tray`"
            };
            ToolInstallCommands {
                powershell: hint.to_string(),
                cmd: hint.to_string(),
                bash: hint.to_string(),
            }
        }
        "skills" => ToolInstallCommands {
            powershell: format!("New-Item -ItemType Directory -Force \"$HOME\\.gemini\\skills\" | Out-Null; npx.cmd {SKILLS_NPX_ARGS}"),
            cmd: format!("mkdir \"%USERPROFILE%\\.gemini\\skills\" 2>nul & npx.cmd {SKILLS_NPX_ARGS}"),
            bash: format!("mkdir -p \"$HOME/.gemini/skills\" && npx {SKILLS_NPX_ARGS}"),
        },
        _ => ToolInstallCommands::default(),
    }
}

/// `(program, args)` for a non-interactive install, or `None` when it needs a terminal
/// (sudo/UAC prompts, or no winget on Windows for docker/git).
pub fn headless_install_command(
    tool: &str,
    windows: bool,
    arch: &str,
    has_winget: bool,
) -> Option<(String, Vec<String>)> {
    let s = |v: &str| v.to_string();
    if !windows {
        let cmds = tool_install_commands(tool, "sh", arch);
        return match tool {
            "node" | "agy" | "claude" | "codex" | "opencode" => Some((
                s("bash"),
                vec![s("-c"), format!("set -o pipefail; {}", cmds.bash)],
            )),
            _ => None,
        };
    }
    match tool {
        "agy" => Some((
            s("powershell.exe"),
            vec![
                s("-NoProfile"),
                s("-NonInteractive"),
                s("-ExecutionPolicy"),
                s("Bypass"),
                s("-Command"),
                format!("{PS_TLS12} irm {INSTALL_PS1_URL} | iex"),
            ],
        )),
        "claude" | "codex" | "opencode" => Some((
            s("cmd.exe"),
            vec![s("/C"), s("npm"), s("install"), s("-g"), s(npm_package_for_tool(tool)?)],
        )),
        "node" | "docker" | "git" if has_winget => Some((
            s("winget.exe"),
            vec![
                s("install"),
                s("-e"),
                s("--id"),
                s(winget_id_for_tool(tool)?),
                s("--accept-package-agreements"),
                s("--accept-source-agreements"),
            ],
        )),
        "node" => {
            let v = NODE_LTS_VERSION;
            // Random per-run dir + SHA-256 (SHASUMS256.txt) + Authenticode check before the elevated install.
            let script = format!(
                r#"$ErrorActionPreference='Stop'; $a = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {{ 'arm64' }} else {{ 'x64' }}; $tmp = Join-Path $env:TEMP ('exeggcube-node-' + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Force $tmp | Out-Null; $code = 1; try {{ {PS_TLS12} $file = "node-v{v}-$a.msi"; $msi = Join-Path $tmp $file; $sums = Join-Path $tmp 'SHASUMS256.txt'; Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v{v}/$file" -OutFile $msi; Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v{v}/SHASUMS256.txt" -OutFile $sums; $line = Get-Content $sums | Where-Object {{ $_ -match ('\s' + [regex]::Escape($file) + '$') }} | Select-Object -First 1; if (-not $line) {{ throw "No SHA-256 listed for $file" }}; $expected = ($line -split '\s+')[0].ToLower(); if ((Get-FileHash $msi -Algorithm SHA256).Hash.ToLower() -ne $expected) {{ throw "SHA-256 mismatch for $file" }}; if ((Get-AuthenticodeSignature $msi).Status -ne 'Valid') {{ throw "Invalid Authenticode signature for $file" }}; $p = Start-Process -FilePath msiexec.exe -Verb RunAs -Wait -PassThru -ArgumentList '/i', ('"{{0}}"' -f $msi), '/qn'; $code = $p.ExitCode }} finally {{ Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }}; exit $code"#
            );
            Some((
                s("powershell.exe"),
                vec![
                    s("-NoProfile"),
                    s("-NonInteractive"),
                    s("-ExecutionPolicy"),
                    s("Bypass"),
                    s("-Command"),
                    script,
                ],
            ))
        }
        _ => None,
    }
}

pub fn skills_dirs_for_home(home: &Path) -> [PathBuf; 3] {
    [
        home.join(".gemini").join("skills"),
        home.join(".gemini").join("antigravity-cli").join("skills"),
        home.join(".agents").join("skills"),
    ]
}

pub fn count_installed_skills(home: &Path) -> usize {
    let mut names: HashSet<String> = HashSet::new();
    for dir in skills_dirs_for_home(home) {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry.path().join("SKILL.md").is_file() {
                names.insert(entry.file_name().to_string_lossy().into_owned());
            }
        }
    }
    names.len()
}

fn baseline_rules_dir(home: &Path) -> PathBuf {
    home.join(".gemini").join("config").join("rules")
}

pub fn baseline_skills_installed(home: &Path) -> bool {
    let skills = skills_dirs_for_home(home);
    let has_ui_system = skills
        .iter()
        .take(2)
        .any(|d| d.join("ui-system").join("SKILL.md").is_file());
    has_ui_system && baseline_rules_dir(home).join("ponytail.md").is_file()
}

pub fn managed_fleet_workspace_for_home(home: &Path) -> PathBuf {
    if cfg!(windows) {
        home.join("AppData").join("Roaming")
    } else {
        home.join(".config")
    }
    .join("agy-fleet")
    .join("fleet-workspace")
}

fn docker_daemon_running(home: &Path, path_env: &str) -> bool {
    if cfg!(windows) {
        return find_executable_in_path("docker", path_env).is_some();
    }
    let mut sockets = vec![
        PathBuf::from("/var/run/docker.sock"),
        home.join(".docker").join("run").join("docker.sock"),
    ];
    if let Some(xdg) = std::env::var_os("XDG_RUNTIME_DIR") {
        sockets.push(PathBuf::from(xdg).join("docker.sock"));
    }
    sockets.iter().any(|p| fs::metadata(p).is_ok())
}

fn tool_label(tool: &str) -> &'static str {
    match tool {
        "node" => "Node.js + npm",
        "docker" => "Docker",
        "git" => "Git",
        "agy" => "Antigravity CLI (agy)",
        "claude" => "Claude Code",
        "codex" => "Codex CLI",
        "opencode" => "OpenCode",
        "magpie" => "Magpie",
        "skills" => "Baseline skills & rules",
        _ => "",
    }
}

fn tool_is_optional(tool: &str, settings: &DesktopSettings) -> bool {
    match tool {
        "node" | "skills" | "agy" => false,
        "git" | "magpie" => true,
        "docker" => settings.fallback_mode == "main",
        other => settings.preferred_cli != other,
    }
}

pub fn count_configured_agents(agents_dir: &Path) -> usize {
    let Ok(entries) = fs::read_dir(agents_dir) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|e| {
            let p = e.path();
            let name = e.file_name();
            let s = name.to_string_lossy();
            p.is_dir() && s != "warmup" && p.join("agent.md").is_file()
        })
        .count()
}

pub fn is_claude_agents_synced(agents_dir: &Path, claude_dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(agents_dir) else {
        return false;
    };
    let mut checked = 0usize;
    for entry in entries.flatten() {
        let p = entry.path();
        let slug = entry.file_name().to_string_lossy().into_owned();
        if !p.is_dir() || slug == "warmup" || !p.join("agent.md").is_file() {
            continue;
        }
        checked += 1;
        if !claude_dir.join(format!("{slug}.md")).is_file() {
            return false;
        }
    }
    checked > 0
}

pub fn is_codex_agents_synced(codex_file: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(codex_file) else {
        return false;
    };
    let lower = raw.to_ascii_lowercase();
    lower.contains("ponytail")
        || lower.contains("isagani")
        || lower.contains("angkatan")
        || lower.contains("ricardo")
}

pub fn detect_environment_in(
    home: &Path,
    settings: &DesktopSettings,
    fleet_bin: Option<&Path>,
    path_env: &str,
) -> EnvironmentReport {
    let windows = cfg!(windows);
    let wsl_available = if windows {
        find_executable_in_path("wsl.exe", path_env).is_some()
            || find_executable_in_path("wsl", path_env).is_some()
    } else {
        false
    };

    let package_manager = detect_package_manager(path_env);
    let skills_installed = baseline_skills_installed(home);
    let tools = [
        "node", "docker", "git", "agy", "claude", "codex", "opencode", "magpie", "skills",
    ]
    .into_iter()
    .map(|name| {
        let (installed, path) = match name {
            "node" => {
                let node = find_executable_in_path("node", path_env);
                let npm = find_executable_in_path("npm", path_env);
                (
                    node.is_some() && npm.is_some(),
                    node.map(|p| p.to_string_lossy().into_owned()),
                )
            }
            "skills" => (
                skills_installed,
                skills_installed.then(|| skills_dirs_for_home(home)[0].to_string_lossy().into_owned()),
            ),
            other => {
                let found = find_executable_in_path(other, path_env);
                (found.is_some(), found.map(|p| p.to_string_lossy().into_owned()))
            }
        };
        let install_commands = tool_install_commands(name, &package_manager, std::env::consts::ARCH);
        let install_hint = if windows {
            install_commands.powershell.clone()
        } else {
            install_commands.bash.clone()
        };
        CliToolStatus {
            name: name.to_string(),
            label: tool_label(name).to_string(),
            installed,
            path,
            // Intentionally None: no subprocess spawns during detection (keeps UI load instant).
            version: None,
            category: match name {
                "node" | "docker" | "git" => "runtime",
                "skills" => "skill",
                _ => "cli",
            }
            .to_string(),
            optional: tool_is_optional(name, settings),
            can_auto_install: name != "magpie",
            requires_elevation: match name {
                "docker" | "git" => true,
                "node" => windows,
                _ => false,
            },
            install_hint,
            install_commands,
        }
    })
    .collect();

    let agents_dir = agents_dir_for_home(home);
    let claude_dir = claude_agents_dir_for_home(home);
    let codex_file = codex_agents_file_for_home(home);
    let agents_configured_count = count_configured_agents(&agents_dir);
    let fleet_cli_installed = fleet_bin.is_some();
    let repos_root_exists = Path::new(&settings.repos_root).is_dir();

    let needs_onboarding =
        !settings.onboarding_completed && (!fleet_cli_installed || agents_configured_count == 0);

    let managed_fleet_dir = fleet_bin
        .map(|bin| resolve_fleet_dir_for_bin(bin, settings, home))
        .filter(|dir| dir.join("docker-compose.yml").is_file())
        .unwrap_or_else(|| managed_fleet_workspace_for_home(home));
    let managed_fleet_ready = managed_fleet_dir.join("docker-compose.yml").is_file();

    EnvironmentReport {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        wsl_available,
        windows_use_wsl: settings.windows_use_wsl,
        repos_root: settings.repos_root.clone(),
        repos_root_exists,
        fleet_cli_installed,
        fleet_cli_path: fleet_bin.map(|p| p.to_string_lossy().into_owned()),
        preferred_cli: settings.preferred_cli.clone(),
        tools,
        agents_dir: agents_dir.to_string_lossy().into_owned(),
        agents_configured_count,
        claude_agents_synced: is_claude_agents_synced(&agents_dir, &claude_dir),
        codex_agents_synced: is_codex_agents_synced(&codex_file),
        onboarding_completed: settings.onboarding_completed,
        needs_onboarding,
        package_manager,
        skills_installed,
        skills_count: count_installed_skills(home),
        docker_daemon_running: docker_daemon_running(home, path_env),
        managed_fleet_dir: managed_fleet_dir.to_string_lossy().into_owned(),
        managed_fleet_ready,
        container_clis: settings.container_clis.clone(),
        container_browser_qa: settings.container_browser_qa,
        model_overrides: settings.model_overrides.clone(),
    }
}

const BASELINE_UI_SYSTEM_SKILL: &str = "\
---
name: ui-system
description: Baseline UI/UX system for WebApps, Desktop (Tauri/Electron) and Mobile apps. Use when building or reviewing any interface.
---

# UI system (baseline)

- **Inherit first**: reuse the project's existing tokens, components and `DESIGN.md` before inventing new ones.
- **Spacing**: 4/8pt rhythm (`4, 8, 12, 16, 24, 32, 48, 64px`); inner gap < card padding < section gap.
- **Tokens**: semantic only (`bg`, `surface`, `fg`, `fg-muted`, `border`, `accent`, `danger`); no raw hex in components.
- **States**: every view ships `loading`, `empty`, `error` and `success`, with exactly one primary action.
- **Accessibility**: text contrast >= 4.5:1, visible focus, keyboard reachable, honour `prefers-reduced-motion`.
- **Form factor**: Web fluid 320..1440px; Desktop 13-14px chrome with fixed shell + scroll pane; Mobile targets >= 44pt and safe-area insets.
- **Anti-slop**: no purple-gradient defaults, card-in-card nesting, ALL-CAPS eyebrows or fake numbered steps.
";

const BASELINE_PONYTAIL_RULE: &str = "\
---
trigger: always_on
description: \"Lazy senior dev mode: smallest complete change\"
---

# Ponytail, lazy senior dev mode

Solve the whole problem with the least new code, then end the reply with what you skipped or did not check.

1. Read the code the task touches and list every caller, test, fixture and config the change must reach.
2. Reuse what the codebase already has before writing anything new; prefer the standard library, then installed dependencies.
3. No abstraction, option or wrapper nobody asked for. Deleting beats adding.
4. Non-trivial new logic gets one small test. A known shortcut gets a `shortcut: <limit>, <when to upgrade>` comment.
5. Never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility.
";

const BASELINE_TOOL_CHOICE_RULE: &str = "\
---
trigger: always_on
description: \"Which tool to reach for first\"
---

# Tool choice

- **Code questions**: use symbol/reference search (LSP or Serena when available) before grep or reading whole files.
- **Library docs**: fetch current documentation (Context7 or the official site) before writing code against a library; do not rely on memory.
- **Web**: read a specific page or research a topic with a web-scraping tool; use plain search for simple facts.
- Keep tool results small and summarize instead of pasting long output.
";

fn path_is_missing(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err()
}

/// Writes baseline `ui-system` skill + `ponytail`/`tool-choice` rules, never overwriting existing files.
/// Returns the paths that were created.
pub fn seed_baseline_skills_and_rules(home: &Path) -> Result<Vec<PathBuf>, String> {
    let rules = baseline_rules_dir(home);
    let files: [(PathBuf, &str); 3] = [
        (
            skills_dirs_for_home(home)[0].join("ui-system").join("SKILL.md"),
            BASELINE_UI_SYSTEM_SKILL,
        ),
        (rules.join("ponytail.md"), BASELINE_PONYTAIL_RULE),
        (rules.join("tool-choice.md"), BASELINE_TOOL_CHOICE_RULE),
    ];
    let mut created = Vec::new();
    for (path, content) in files {
        if path_is_missing(&path) {
            write_atomic_private(&path, content)?;
            created.push(path);
        }
    }
    Ok(created)
}

/// Creates missing built-in profiles (and re-applies model overrides) for `slugs`.
/// Returns how many profile files were written.
fn ensure_profiles_in(
    agents_dir: &Path,
    claude_dir: &Path,
    slugs: &[String],
    overrides: &BTreeMap<String, String>,
    sync_cross_cli: bool,
) -> Result<usize, String> {
    let existing = list_agent_profiles_in(agents_dir)?;
    let mut written = 0usize;
    for slug in slugs {
        let Some(profile) = existing.iter().find(|p| &p.slug == slug) else {
            continue;
        };
        let over = model_override_for(overrides, slug);
        let needs_write = if profile.installed {
            over.as_deref().is_some_and(|m| m != profile.model.trim())
        } else {
            true
        };
        if !needs_write {
            continue;
        }
        let reset = !profile.installed && over.is_none() && profile.is_builtin;
        let save_req = SaveAgentProfileRequest {
            slug: profile.slug.clone(),
            name: profile.name.clone(),
            role: profile.role.clone(),
            description: profile.description.clone(),
            model: Some(over.unwrap_or_else(|| profile.model.clone())),
            tools: Some(profile.tools.clone()),
            instructions: profile.instructions.clone(),
            reset_to_default: Some(reset),
            sync_cross_cli: Some(sync_cross_cli),
        };
        save_agent_profile_in(agents_dir, claude_dir, &save_req)?;
        written += 1;
    }
    Ok(written)
}

/// Offline baseline for the "skills" installer: rules/skill files + the 7 built-in agent profiles.
pub fn install_baseline_skills(
    home: &Path,
    overrides: &BTreeMap<String, String>,
) -> Result<String, String> {
    let created = seed_baseline_skills_and_rules(home)?;
    let slugs: Vec<String> = BUILTIN_PRESETS.iter().map(|p| p.slug.to_string()).collect();
    let profiles = ensure_profiles_in(
        &agents_dir_for_home(home),
        &claude_agents_dir_for_home(home),
        &slugs,
        overrides,
        false,
    )?;
    Ok(format!(
        "Seeded {} baseline skill/rule file(s) and {} agent profile(s) natively (offline).",
        created.len(),
        profiles
    ))
}

pub fn complete_onboarding_in(
    home: &Path,
    settings_path: &Path,
    req: &OnboardingSetupRequest,
    fleet_bin: Option<&Path>,
    path_env: &str,
) -> Result<EnvironmentReport, String> {
    let repos_root = validate_repos_root_candidate(&req.repos_root)?;
    let valid_mode = validate_mode(&req.mode)?;
    let valid_preset = validate_preset(&req.preset)?;
    let valid_cli = validate_preferred_cli(&req.preferred_cli)?;

    if req.create_repos_dir && !repos_root.exists() {
        fs::create_dir_all(&repos_root).map_err(|e| {
            format!(
                "Failed to create repositories directory {}: {e}",
                repos_root.display()
            )
        })?;
    }

    let agents_dir = agents_dir_for_home(home);
    let claude_dir = claude_agents_dir_for_home(home);
    let codex_file = codex_agents_file_for_home(home);
    fs::create_dir_all(&agents_dir)
        .map_err(|e| format!("Failed to create {}: {e}", agents_dir.display()))?;

    let mut settings = load_settings_from(settings_path);
    if let Some(clis) = &req.container_clis {
        settings.container_clis = sanitize_container_clis(clis);
    }
    if let Some(qa) = req.container_browser_qa {
        settings.container_browser_qa = qa;
    }
    if let Some(overrides) = &req.model_overrides {
        settings.model_overrides = sanitize_model_overrides(overrides);
    }

    seed_baseline_skills_and_rules(home)?;

    let mut validated_slugs = Vec::new();
    for raw_slug in &req.selected_slugs {
        validated_slugs.push(validate_agent_slug(raw_slug)?);
    }

    ensure_profiles_in(
        &agents_dir,
        &claude_dir,
        &validated_slugs,
        &settings.model_overrides,
        req.sync_cross_cli,
    )?;

    let profiles = list_agent_profiles_in(&agents_dir)?;
    if req.sync_cross_cli {
        for profile in profiles.iter().filter(|p| p.installed) {
            let claude_file = claude_dir.join(format!("{}.md", profile.slug));
            let content =
                render_claude_agent_md(&profile.slug, &profile.description, &profile.instructions);
            write_atomic_private(&claude_file, &content)
                .map_err(|e| format!("Failed to write {}: {e}", claude_file.display()))?;
        }
        sync_codex_agents_file(&codex_file, &profiles)?;
    }

    settings.onboarding_completed = true;
    settings.repos_root = repos_root.to_string_lossy().into_owned();
    settings.preferred_cli = valid_cli.to_string();
    settings.windows_use_wsl = req.windows_use_wsl;
    settings.fallback_mode = valid_mode.to_string();
    settings.fallback_preset = valid_preset.to_string();
    save_settings_to(settings_path, &settings)?;

    if fleet_bin.is_none() {
        write_standalone_delegation_rule(home, valid_mode, valid_preset)?;
    }

    Ok(detect_environment_in(home, &settings, fleet_bin, path_env))
}

#[derive(Debug, Clone, Serialize)]
pub struct InstallToolResult {
    pub tool: String,
    pub ok: bool,
    pub launched_in_terminal: bool,
    pub command_run: String,
    pub log: String,
    pub env: EnvironmentReport,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InstallToolRequest {
    pub tool: String,
    #[serde(default)]
    pub prefer_terminal: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProvisionContainersRequest {
    pub clis: Vec<String>,
    #[serde(default = "default_true")]
    pub agent_browser: bool,
    pub repos_root: String,
    #[serde(default)]
    pub spawn_now: bool,
    #[serde(default)]
    pub prefer_terminal: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ContainerRoleStatus {
    pub role: String,
    pub name: String,
    pub container: String,
    pub running: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProvisionContainersResult {
    pub ok: bool,
    pub launched_in_terminal: bool,
    pub fleet_dir: String,
    pub compose_path: String,
    pub clis: Vec<String>,
    pub containers: Vec<ContainerRoleStatus>,
    pub log: String,
    pub env: EnvironmentReport,
}

/// `(role, container name)` for the six isolated worker containers.
pub const FLEET_ROLES: [(&str, &str); 6] = [
    ("designer", "agy-designer"),
    ("frontend", "agy-frontend"),
    ("backend", "agy-backend"),
    ("tester", "agy-tester"),
    ("qa", "agy-qa"),
    ("reviewer", "agy-reviewer"),
];

pub fn default_container_statuses() -> Vec<ContainerRoleStatus> {
    FLEET_ROLES
        .iter()
        .map(|(role, container)| ContainerRoleStatus {
            role: role.to_string(),
            name: BUILTIN_PRESETS
                .iter()
                .find(|p| p.role_key == *role)
                .map(|p| p.name.to_string())
                .unwrap_or_else(|| role.to_string()),
            container: container.to_string(),
            running: false,
        })
        .collect()
}

/// Strict validation: non-empty subset of the whitelisted CLIs; unknown names are rejected.
pub fn validate_container_clis(raw: &[String]) -> Result<Vec<String>, String> {
    if raw.is_empty() {
        return Err("Select at least one CLI (agy, claude, codex, opencode)".to_string());
    }
    let mut out: Vec<String> = Vec::new();
    for item in raw {
        let cli = validate_preferred_cli(item)?;
        if !out.iter().any(|c| c == cli) {
            out.push(cli.to_string());
        }
    }
    Ok(out)
}

fn yaml_path(p: &Path) -> String {
    escape_yaml_double_quoted(&p.to_string_lossy().replace('\\', "/"))
}

const MANAGED_HOME: &str = "/home/ubuntu";

pub fn render_managed_dockerfile(clis: &[String], agent_browser: bool) -> String {
    let has = |c: &str| clis.iter().any(|x| x == c);
    let mut npm_pkgs: Vec<&str> = Vec::new();
    for cli in ["claude", "codex", "opencode"] {
        if has(cli) {
            npm_pkgs.extend(npm_package_for_tool(cli));
        }
    }
    let mut out = String::from(
        "# Generated by agy-fleet-desktop. Managed workspace: safe to edit, regenerated by Provision.\n\
FROM ubuntu:24.04\n\
SHELL [\"/bin/bash\", \"-o\", \"pipefail\", \"-c\"]\n\
ENV DEBIAN_FRONTEND=noninteractive\n\n\
RUN apt-get update && apt-get install -y --no-install-recommends \\\n    ca-certificates curl gnupg git ripgrep jq python3 python3-pip python3-venv \\\n    psmisc procps dbus dbus-x11 gnome-keyring libsecret-tools build-essential \\\n    && rm -rf /var/lib/apt/lists/*\n\n\
# Node.js 22 LTS\n\
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \\\n    && apt-get install -y --no-install-recommends nodejs \\\n    && corepack enable \\\n    && rm -rf /var/lib/apt/lists/*\n\n",
    );
    if !npm_pkgs.is_empty() {
        out.push_str(&format!("RUN npm install -g {}\n\n", npm_pkgs.join(" ")));
    }
    if agent_browser {
        out.push_str(
            "RUN npm install -g agent-browser@0.45.1 \\\n    && agent-browser install --with-deps \\\n    && rm -rf /root/.agent-browser /root/.cache /var/lib/apt/lists/*\n\n",
        );
    }
    out.push_str(&format!(
        "USER ubuntu\nWORKDIR {MANAGED_HOME}/repos\n\
ENV HOME=\"{MANAGED_HOME}\" USER=\"ubuntu\" \\\n    PATH=\"{MANAGED_HOME}/.local/bin:${{PATH}}\" \\\n    AGY_CLI_DISABLE_AUTO_UPDATE=\"true\" \\\n    XDG_RUNTIME_DIR=\"/tmp/agy-runtime\" \\\n    DBUS_SESSION_BUS_ADDRESS=\"unix:path=/tmp/agy-runtime/bus\" \\\n    GNOME_KEYRING_CONTROL=\"/tmp/agy-runtime/keyring\" \\\n    AGENT_BROWSER_ARGS=\"--no-sandbox,--disable-gpu\"\n\n"
    ));
    if agent_browser {
        out.push_str(&format!(
            "RUN agent-browser install \\\n    && mkdir -p {MANAGED_HOME}/.agent-browser \\\n    && printf '{{\"args\":\"--no-sandbox,--disable-gpu\"}}\\n' > {MANAGED_HOME}/.agent-browser/config.json\n\n"
        ));
    }
    if has("agy") {
        out.push_str(&format!(
            "RUN curl -fsSL {INSTALL_SH_URL} | bash -s -- --dir {MANAGED_HOME}/.local/bin && agy --version\n\n"
        ));
    }
    out.push_str(&format!(
        "RUN mkdir -p {h}/.local/share/keyrings {h}/.config {h}/.gemini/antigravity-cli {h}/.gemini/config {h}/.gemini/skills {h}/.claude {h}/.codex {h}/repos \\\n    && chmod 700 {h}/.local/share/keyrings {h}/.gemini/antigravity-cli \\\n    && git config --global --add safe.directory '*' \\\n    && git config --global init.defaultBranch main\n\n\
COPY --chmod=0755 entrypoint.sh /usr/local/bin/agy-worker-entrypoint\n\
ENTRYPOINT [\"/usr/local/bin/agy-worker-entrypoint\"]\nCMD [\"sleep\", \"infinity\"]\n",
        h = MANAGED_HOME
    ));
    out
}

pub fn render_managed_entrypoint() -> String {
    format!(
        "#!/usr/bin/env bash\n\
set -euo pipefail\n\
H=\"{MANAGED_HOME}\"\n\
mkdir -p /tmp/agy-runtime \"$H/.local/share/keyrings\" \"$H/.gemini/antigravity-cli\"\n\
chmod 700 /tmp/agy-runtime \"$H/.local/share/keyrings\"\n\
rm -rf /tmp/agy-runtime/bus /tmp/agy-runtime/keyring\n\
dbus-daemon --session --address=\"unix:path=/tmp/agy-runtime/bus\" --nofork --nopidfile >/tmp/agy-runtime/dbus.log 2>&1 &\n\
for _ in $(seq 1 50); do [ -S /tmp/agy-runtime/bus ] && break; sleep 0.1; done\n\
if [ ! -S /tmp/agy-runtime/bus ]; then echo \"ERROR: D-Bus session socket failed to start\" >&2; exit 1; fi\n\
mkdir -p /tmp/agy-runtime/keyring && chmod 700 /tmp/agy-runtime/keyring\n\
PW_FILE=\"$H/.local/share/keyrings/.pw\"\n\
if [ -f \"$PW_FILE\" ]; then KR_PW=\"$(cat \"$PW_FILE\")\"; else\n\
  KR_PW=\"$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \\n')\"\n\
  (umask 077 && printf '%s' \"$KR_PW\" > \"$PW_FILE\")\n\
fi\n\
(umask 077 && printf '%s' \"$KR_PW\" | gnome-keyring-daemon --unlock --components=secrets --control-directory=/tmp/agy-runtime/keyring >/tmp/agy-runtime/keyring.env)\n\
SETTINGS_FILE=\"$H/.gemini/antigravity-cli/settings.json\"\n\
[ -f \"$SETTINGS_FILE\" ] || echo '{{\"agentMode\":\"accept-edits\",\"toolPermission\":\"always-proceed\",\"artifactReviewPolicy\":\"always-proceed\"}}' > \"$SETTINGS_FILE\"\n\
tmp=\"$(mktemp)\"\n\
if jq '.trustedWorkspaces = [\"{MANAGED_HOME}/repos\",\"/tmp/agy-runtime\"]' \"$SETTINGS_FILE\" > \"$tmp\"; then mv \"$tmp\" \"$SETTINGS_FILE\"; else rm -f \"$tmp\"; fi\n\
exec \"$@\"\n"
    )
}

pub fn render_managed_compose(home: &Path, repos_root: &Path) -> String {
    let h = MANAGED_HOME;
    let agents = yaml_path(&agents_dir_for_home(home));
    let skills = yaml_path(&skills_dirs_for_home(home)[0]);
    let repos = yaml_path(repos_root);
    let mut out = String::from(
        "# Generated by agy-fleet-desktop. One isolated container (and account) per role.\n\
name: agy-fleet\n\
x-worker: &worker-base\n  image: agy-fleet-managed:local\n  build:\n    context: .\n  init: true\n  shm_size: \"1gb\"\n  restart: unless-stopped\n  security_opt:\n    - no-new-privileges:true\n  cap_drop:\n    - ALL\n  pids_limit: 512\n  mem_limit: 4g\n  networks:\n    - agy_fleet\n\nservices:\n",
    );
    let bind = |source: &str, target: &str, ro: bool| {
        format!(
            "      - type: bind\n        source: \"{source}\"\n        target: {target}\n        read_only: {ro}\n"
        )
    };
    let vol = |source: &str, target: &str| {
        format!("      - type: volume\n        source: {source}\n        target: {target}\n")
    };
    for (role, container) in FLEET_ROLES {
        out.push_str(&format!(
            "  {role}:\n    <<: *worker-base\n    container_name: {container}\n    environment:\n      AGENT_ROLE: {role}\n    volumes:\n"
        ));
        out.push_str(&vol(&format!("{role}_gemini"), &format!("{h}/.gemini/antigravity-cli")));
        out.push_str(&vol(&format!("{role}_claude"), &format!("{h}/.claude")));
        out.push_str(&vol(&format!("{role}_codex"), &format!("{h}/.codex")));
        out.push_str(&vol(&format!("{role}_config"), &format!("{h}/.config")));
        out.push_str(&vol(&format!("{role}_keyring"), &format!("{h}/.local/share")));
        out.push_str(&bind(&agents, &format!("{h}/.gemini/config/agents"), true));
        out.push_str(&bind(&skills, &format!("{h}/.gemini/skills"), true));
        out.push_str(&bind(&repos, &format!("{h}/repos"), role == "reviewer"));
    }
    out.push_str("\nvolumes:\n");
    for (role, _) in FLEET_ROLES {
        for kind in ["gemini", "claude", "codex", "config", "keyring"] {
            out.push_str(&format!("  {role}_{kind}:\n"));
        }
    }
    out.push_str(
        "\nnetworks:\n  agy_fleet:\n    driver: bridge\n    driver_opts:\n      com.docker.network.bridge.enable_icc: \"false\"\n",
    );
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManagedStack {
    pub dir: PathBuf,
    pub compose_path: PathBuf,
}

/// Writes Dockerfile/entrypoint.sh/docker-compose.yml into the managed workspace only.
/// Refuses to touch any directory that looks like a git checkout (e.g. `~/repos/agy-fleet`).
pub fn generate_managed_docker_stack(
    home: &Path,
    repos_root: &Path,
    clis: &[String],
    agent_browser: bool,
) -> Result<ManagedStack, String> {
    let dir = managed_fleet_workspace_for_home(home);
    if dir.join(".git").exists() || dir.join("lib").join("fleet_core.py").exists() {
        return Err(format!(
            "Refusing to overwrite existing repository at {}",
            dir.display()
        ));
    }
    // Pre-create host mounts as the current user so Docker never creates them root-owned.
    for host_dir in [agents_dir_for_home(home), skills_dirs_for_home(home)[0].clone()] {
        fs::create_dir_all(&host_dir)
            .map_err(|e| format!("Failed to create {}: {e}", host_dir.display()))?;
    }
    let compose_path = dir.join("docker-compose.yml");
    write_atomic_private(&dir.join("Dockerfile"), &render_managed_dockerfile(clis, agent_browser))?;
    write_atomic_private(&dir.join("entrypoint.sh"), &render_managed_entrypoint())?;
    write_atomic_private(&compose_path, &render_managed_compose(home, repos_root))?;
    Ok(ManagedStack { dir, compose_path })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProvisionPlan {
    pub fleet_dir: PathBuf,
    pub compose_path: PathBuf,
    pub adopted: bool,
    pub clis: Vec<String>,
}

/// Validates the request, persists container settings, then adopts the existing agy-fleet repo
/// (only for `["agy"]`, never modified) or generates the managed multi-account stack.
pub fn prepare_container_stack(
    home: &Path,
    settings_path: &Path,
    fleet_bin: Option<&Path>,
    req: &ProvisionContainersRequest,
) -> Result<ProvisionPlan, String> {
    let clis = validate_container_clis(&req.clis)?;
    let repos_root = validate_repos_root_candidate(&req.repos_root)?;

    let mut settings = load_settings_from(settings_path);

    if let Some(bin) = fleet_bin {
        let dir = resolve_fleet_dir_for_bin(bin, &settings, home);
        let compose_path = dir.join("docker-compose.yml");
        if clis == ["agy"] && compose_path.is_file() {
            let adopted_has_browser = fs::read_to_string(dir.join("Dockerfile"))
                .ok()
                .map(|raw| raw.contains("agent-browser"))
                .unwrap_or(req.agent_browser);
            settings.container_clis = clis.clone();
            settings.container_browser_qa = adopted_has_browser;
            save_settings_to(settings_path, &settings)?;
            return Ok(ProvisionPlan {
                fleet_dir: dir,
                compose_path,
                adopted: true,
                clis,
            });
        }
    }
    let stack = generate_managed_docker_stack(home, &repos_root, &clis, req.agent_browser)?;
    settings.container_clis = clis.clone();
    settings.container_browser_qa = req.agent_browser;
    save_settings_to(settings_path, &settings)?;
    Ok(ProvisionPlan {
        fleet_dir: stack.dir,
        compose_path: stack.compose_path,
        adopted: false,
        clis,
    })
}

fn empty_quotas_json() -> serde_json::Value {
    let empty_win = || {
        serde_json::json!({
            "pct": null,
            "reset": "",
            "reset_formatted": ""
        })
    };
    serde_json::json!({
        "gemini_weekly": empty_win(),
        "gemini_5h": empty_win(),
        "other_weekly": empty_win(),
        "other_5h": empty_win()
    })
}

fn parse_magpie_gateway_addrs(addr: &str) -> (Vec<SocketAddr>, String) {
    let trimmed = addr.trim();
    if trimmed.is_empty() {
        return (Vec::new(), String::new());
    }
    if let Ok(sock) = trimmed.parse::<SocketAddr>() {
        let port = sock.port();
        if port == 0 {
            return (Vec::new(), String::new());
        }
        if sock.ip().is_unspecified() {
            return (
                vec![
                    SocketAddr::from(([127, 0, 0, 1], port)),
                    SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port)),
                ],
                format!("http://127.0.0.1:{port}"),
            );
        }
        return (vec![sock], format!("http://{sock}"));
    }
    if let Some(port_str) = trimmed
        .strip_prefix(':')
        .or_else(|| trimmed.strip_prefix("localhost:"))
    {
        if let Ok(port) = port_str.parse::<u16>() {
            if port == 0 {
                return (Vec::new(), String::new());
            }
            return (
                vec![
                    SocketAddr::from(([127, 0, 0, 1], port)),
                    SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port)),
                ],
                format!("http://127.0.0.1:{port}"),
            );
        }
    }
    (Vec::new(), String::new())
}

pub fn probe_magpie_gateway_in(home: &Path) -> serde_json::Value {
    let mut candidates = Vec::new();
    if home == home_dir_or_fallback() {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
            if !xdg.is_empty() {
                candidates.push(PathBuf::from(xdg).join("magpie").join("gateway.json"));
            }
        }
    }
    candidates.push(home.join(".config").join("magpie").join("gateway.json"));

    let timeout = Duration::from_millis(400);
    for path in candidates {
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(doc) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if let Some(pid_val) = doc.get("pid") {
            let Some(pid) = pid_val.as_i64() else {
                continue;
            };
            if pid <= 0 {
                continue;
            }
            #[cfg(target_os = "linux")]
            if !Path::new(&format!("/proc/{pid}")).exists() {
                continue;
            }
        }
        let addr = doc.get("addr").and_then(|v| v.as_str()).unwrap_or("");
        let (sock_addrs, fallback_url) = parse_magpie_gateway_addrs(addr);
        if sock_addrs.is_empty() {
            continue;
        }
        let connected = sock_addrs
            .iter()
            .find(|sa| TcpStream::connect_timeout(sa, timeout).is_ok());
        if let Some(sa) = connected {
            let explicit_url = doc
                .get("url")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .map(str::to_string);
            let url = explicit_url.unwrap_or_else(|| {
                if fallback_url.is_empty() || sock_addrs.len() > 1 {
                    match sa {
                        SocketAddr::V6(_) => format!("http://[::1]:{}", sa.port()),
                        SocketAddr::V4(_) => format!("http://127.0.0.1:{}", sa.port()),
                    }
                } else {
                    fallback_url
                }
            });
            return serde_json::json!({
                "running": true,
                "url": url,
                "providers": {}
            });
        }
    }

    serde_json::json!({
        "running": false,
        "url": "",
        "providers": {}
    })
}

pub fn build_standalone_snapshot(
    home: &Path,
    settings: &DesktopSettings,
    path_env: &str,
) -> serde_json::Value {
    let cli_installed = find_executable_in_path(&settings.preferred_cli, path_env).is_some();
    let agents_dir = agents_dir_for_home(home);
    let profiles = list_agent_profiles_in(&agents_dir).unwrap_or_default();
    let mode = settings.fallback_mode.as_str();
    let preset = settings.fallback_preset.as_str();
    let main_model = cli_model_for_role("main", preset);
    let main_model_short = short_model_label(main_model);
    let explorer_model = if mode == "magpie" {
        magpie_display_for_role("explorer", preset)
    } else if mode == "main" {
        main_mode_spec_for_role("explorer", preset).1
    } else {
        local_subagent_model_for_role("explorer", preset)
    };
    let explorer_short = short_model_label(explorer_model);
    let explorer_tier = agy_tier_for_model(cli_model_for_role("explorer", preset));

    let (main_state, main_sev, main_guidance, main_gsev) = if cli_installed {
        (
            "READY",
            "ok",
            format!("Standalone local CLI active via `{}`", settings.preferred_cli),
            "ok",
        )
    } else {
        (
            "NO-CLI",
            "warn",
            format!(
                "CLI `{}` not found on PATH — open Setup & Agents to install or switch CLI",
                settings.preferred_cli
            ),
            "warn",
        )
    };

    let mut entries = vec![serde_json::json!({
        "role": "main",
        "name": "main",
        "agent": "main",
        "label": "main (host)",
        "state_label": main_state,
        "state_severity": main_sev,
        "guidance": main_guidance,
        "guidance_severity": main_gsev,
        "is_host": true,
        "container": "host",
        "mount_mode": "host",
        "running": cli_installed,
        "keyring_ok": true,
        "authed": cli_installed,
        "email": null,
        "model": main_model,
        "model_short": main_model_short,
        "runner": "local",
        "quotas": empty_quotas_json(),
        "duplicate_with": [],
        "error": null
    })];

    let mut workers_total = 0usize;
    let mut workers_running = 0usize;
    let mut workers_authed = 0usize;

    for profile in profiles {
        let builtin = find_builtin(&profile.slug);
        let role_key = builtin
            .map(|b| b.role_key.to_string())
            .unwrap_or_else(|| profile.slug.clone());
        let is_worker = role_key != "explorer";
        if is_worker {
            workers_total += 1;
        }
        let active = cli_installed && profile.installed;
        if is_worker && active {
            workers_running += 1;
            workers_authed += 1;
        }

        let (state_label, state_sev, guidance, g_sev) = if !profile.installed {
            (
                "UNSET",
                "warn",
                format!(
                    "Role `{}` not installed in ~/.gemini/config/agents — enable in Setup & Agents",
                    profile.slug
                ),
                "warn",
            )
        } else if !cli_installed {
            (
                "NO-CLI",
                "warn",
                format!(
                    "Local CLI `{}` missing on PATH — install or switch CLI in Setup & Agents",
                    settings.preferred_cli
                ),
                "warn",
            )
        } else {
            (
                "LOCAL",
                "ok",
                format!(
                    "Standalone role `{}` ready via `{}`",
                    profile.slug, settings.preferred_cli
                ),
                "ok",
            )
        };

        let mount_mode = if role_key == "reviewer" || role_key == "explorer" {
            "ro"
        } else {
            "rw"
        };
        let user_override = model_override_for(&settings.model_overrides, &profile.slug)
            .or_else(|| model_override_for(&settings.model_overrides, &role_key));
        let (resolved_runner, resolved_model) = match builtin {
            _ if user_override.is_some() => ("local", user_override.unwrap_or_default()),
            Some(b) if profile.model.trim() == b.model.trim() => match mode {
                "magpie" => ("local", magpie_display_for_role(&role_key, preset).to_string()),
                "main" => {
                    let (runner, model) = main_mode_spec_for_role(&role_key, preset);
                    (runner, model.to_string())
                }
                "pro-only" => {
                    if role_key == "frontend" {
                        ("local", cli_model_for_role(&role_key, preset).to_string())
                    } else {
                        (
                            "local",
                            local_subagent_model_for_role(&role_key, preset).to_string(),
                        )
                    }
                }
                _ => ("local", cli_model_for_role(&role_key, preset).to_string()),
            },
            _ => ("local", profile.model.clone()),
        };
        let local_ready =
            active && (mode == "main" || (mode == "pro-only" && role_key != "frontend"));
        let model_short = short_model_label(&resolved_model);

        entries.push(serde_json::json!({
            "role": role_key,
            "name": profile.name,
            "agent": profile.slug,
            "label": format!("{} ({})", profile.name, role_key),
            "state_label": state_label,
            "state_severity": state_sev,
            "guidance": guidance,
            "guidance_severity": g_sev,
            "is_host": false,
            "container": "local",
            "mount_mode": mount_mode,
            "running": active,
            "keyring_ok": true,
            "authed": active,
            "email": null,
            "model": resolved_model,
            "model_short": model_short,
            "runner": resolved_runner,
            "local_ready": local_ready,
            "quotas": empty_quotas_json(),
            "duplicate_with": [],
            "error": null
        }));
    }

    let mut alerts = Vec::new();
    if !settings.onboarding_completed {
        alerts.push(
            "SETUP: Fresh system detected — open Setup & Agents to configure your workspace and agent roles"
                .to_string(),
        );
    }

    serde_json::json!({
        "preset": settings.fallback_preset,
        "mode": settings.fallback_mode,
        "explorer_tier": explorer_tier,
        "explorer_model": explorer_model,
        "explorer_short": explorer_short,
        "fetched_at": "Standalone",
        "magpie": probe_magpie_gateway_in(home),
        "summary": {
            "workers_total": workers_total,
            "workers_running": workers_running,
            "workers_authed": workers_authed
        },
        "duplicates": [],
        "alerts": alerts,
        "entries": entries
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "agy_fleet_onboarding_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn parses_and_renders_agent_md_with_frontmatter_injection_defense() {
        let root = make_temp_dir("agent_md");
        let agents_dir = root.join(".gemini/config/agents");
        let claude_dir = root.join(".claude/agents");

        // Save customized built-in profile with newline injection attempt in description/model
        let saved = save_agent_profile_in(
            &agents_dir,
            &claude_dir,
            &SaveAgentProfileRequest {
                slug: "ricardo".to_string(),
                name: "Ricardo".to_string(),
                role: "Backend".to_string(),
                description: "Line1\nmainAgent: false\n---".to_string(),
                model: Some("flash\nmalicious: true".to_string()),
                tools: Some(vec!["read_file".to_string(), "run_command\nbad".to_string()]),
                instructions: "Custom backend instructions".to_string(),
                reset_to_default: Some(false),
                sync_cross_cli: Some(true),
            },
        )
        .unwrap();
        assert!(saved.is_builtin);
        assert!(saved.installed);
        assert!(saved.customized);
        assert!(claude_dir.join("ricardo.md").is_file());

        let raw = fs::read_to_string(agents_dir.join("ricardo/agent.md")).unwrap();
        assert!(!raw.contains("\nmainAgent: false\n"));
        assert!(!raw.contains("\nmalicious: true\n"));
        let parsed = parse_agent_md(&raw);
        assert_eq!(parsed.name.as_deref(), Some("ricardo"));
        assert_eq!(parsed.instructions, "Custom backend instructions");

        // Reset built-in back to default
        let reset = save_agent_profile_in(
            &agents_dir,
            &claude_dir,
            &SaveAgentProfileRequest {
                slug: "ricardo".to_string(),
                name: "".to_string(),
                role: "".to_string(),
                description: "".to_string(),
                model: None,
                tools: None,
                instructions: "".to_string(),
                reset_to_default: Some(true),
                sync_cross_cli: Some(false),
            },
        )
        .unwrap();
        assert!(!reset.customized);
        assert!(reset.instructions.contains("You are Ricardo"));

        // Built-in deletion must be refused
        assert!(delete_agent_profile_in(&agents_dir, &claude_dir, "ricardo").is_err());

        // Custom role save, list, and delete round-trip
        let custom = save_agent_profile_in(
            &agents_dir,
            &claude_dir,
            &SaveAgentProfileRequest {
                slug: "secops".to_string(),
                name: "SecOps".to_string(),
                role: "Security Auditor".to_string(),
                description: "Audits auth and secrets".to_string(),
                model: Some("inherit".to_string()),
                tools: None,
                instructions: "Check every trust boundary.".to_string(),
                reset_to_default: Some(false),
                sync_cross_cli: Some(true),
            },
        )
        .unwrap();
        assert!(!custom.is_builtin);
        assert!(claude_dir.join("secops.md").is_file());

        let listed = list_agent_profiles_in(&agents_dir).unwrap();
        assert!(listed.iter().any(|p| p.slug == "secops" && !p.is_builtin));

        let deleted = delete_agent_profile_in(&agents_dir, &claude_dir, "secops").unwrap();
        assert!(deleted.ok);
        assert!(!agents_dir.join("secops/agent.md").exists());
        assert!(!claude_dir.join("secops.md").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn persists_settings_syncs_codex_nondestructively_and_builds_standalone_snapshot() {
        let root = make_temp_dir("standalone");
        let settings_path = root.join("config/agy-fleet-desktop/settings.json");
        let repos_dir = root.join("my-repos");
        let codex_file = codex_agents_file_for_home(&root);
        fs::create_dir_all(codex_file.parent().unwrap()).unwrap();
        fs::write(&codex_file, "@~/.codex/RTK.md\n").unwrap();

        let initial_settings = DesktopSettings {
            onboarding_completed: false,
            repos_root: repos_dir.to_string_lossy().into_owned(),
            fleet_bin: None,
            preferred_cli: "agy".to_string(),
            windows_use_wsl: false,
            fallback_mode: "main".to_string(),
            fallback_preset: "pro".to_string(),
            ..DesktopSettings::default()
        };
        save_settings_to(&settings_path, &initial_settings).unwrap();
        let loaded = load_settings_from(&settings_path);
        assert_eq!(loaded, initial_settings);

        let snap_pre = build_standalone_snapshot(&root, &loaded, "");
        assert_eq!(snap_pre["mode"], "main");
        assert_eq!(snap_pre["preset"], "pro");
        let alerts = snap_pre["alerts"].as_array().unwrap();
        assert_eq!(alerts.len(), 1);
        assert!(alerts[0].as_str().unwrap().contains("Fresh system detected"));

        let report = complete_onboarding_in(
            &root,
            &settings_path,
            &OnboardingSetupRequest {
                repos_root: repos_dir.to_string_lossy().into_owned(),
                create_repos_dir: true,
                mode: "main".to_string(),
                preset: "ultra".to_string(),
                preferred_cli: "claude".to_string(),
                windows_use_wsl: false,
                sync_cross_cli: true,
                selected_slugs: vec!["ricardo".to_string(), "magat".to_string()],
                track: None,
                container_clis: None,
                container_browser_qa: None,
                model_overrides: None,
            },
            None,
            "",
        )
        .unwrap();

        assert!(report.onboarding_completed);
        assert!(!report.needs_onboarding);
        assert!(report.repos_root_exists);
        assert!(report.claude_agents_synced);
        assert!(report.codex_agents_synced);
        assert_eq!(report.agents_configured_count, 2);

        let codex_after = fs::read_to_string(&codex_file).unwrap();
        assert!(codex_after.starts_with("@~/.codex/RTK.md"));
        assert!(codex_after.contains("ricardo"));

        let snap_post = build_standalone_snapshot(&root, &load_settings_from(&settings_path), "");
        assert_eq!(snap_post["preset"], "ultra");
        assert_eq!(snap_post["alerts"].as_array().unwrap().len(), 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_invalid_or_traversal_agent_slugs_and_bad_repos_roots() {
        for bad_slug in [
            "../evil",
            "../../etc/passwd",
            "warmup",
            " warmup ",
            "UpperCase",
            "has spaces",
            "a",
            "1starts-with-digit",
            "-leading-hyphen",
            "bad_underscore",
            "this-slug-is-way-too-long-exceeding-32",
        ] {
            assert!(
                validate_agent_slug(bad_slug).is_err(),
                "expected invalid slug '{bad_slug}' to fail"
            );
        }

        for good_slug in ["ab", "sec-audit", "qa2", " ricardo "] {
            assert!(
                validate_agent_slug(good_slug).is_ok(),
                "expected valid slug '{good_slug}' to pass"
            );
        }

        for bad_root in ["", "   ", "/", "//", "//server/share", "\\\\server\\share", "~", "~/", "C:\\", "C:/", "D:"] {
            assert!(
                validate_repos_root_candidate(bad_root).is_err(),
                "expected invalid repos root '{bad_root}' to fail"
            );
        }
        assert!(validate_repos_root_candidate("/home/operator/repos").is_ok());
        assert!(validate_repos_root_candidate("C:\\Users\\operator\\repos").is_ok());
        assert!(validate_repos_root_candidate("~/repos").is_ok());
        assert!(validate_repos_root_candidate("~/.ssh").is_err());
        assert!(validate_repos_root_candidate("~/../escape").is_err());

        for bad_cli in ["", "bash", "agy;id"] {
            assert!(validate_preferred_cli(bad_cli).is_err());
        }
        for good_cli in ["agy", "claude", "codex"] {
            assert_eq!(validate_preferred_cli(good_cli).unwrap(), good_cli);
        }
    }

    #[test]
    fn refuses_builtin_deletion_and_traversal_on_delete_and_preserves_codex_lines_idempotently() {
        let root = make_temp_dir("codex_markers");
        let agents_dir = root.join(".gemini/config/agents");
        let claude_dir = root.join(".claude/agents");
        let codex_file = codex_agents_file_for_home(&root);

        for builtin in ["isagani", "angkatan", "ricardo", "danilo", "tala", "magat", "bagtas"] {
            let err = delete_agent_profile_in(&agents_dir, &claude_dir, builtin).unwrap_err();
            assert!(err.contains("cannot be deleted"), "unexpected error: {err}");
        }
        assert!(delete_agent_profile_in(&agents_dir, &claude_dir, "../evil").is_err());
        assert!(delete_agent_profile_in(&agents_dir, &claude_dir, "warmup").is_err());

        // Sanitize YAML quotes/newlines/control chars in frontmatter rendering
        let rendered = render_agent_md(
            "sec-audit",
            "Sec\"Ops\nmainAgent: false\t\x07",
            &["read_file".to_string(), "bash\",[bad]".to_string()],
            true,
            "flash\ninjected: 1",
            "Audit carefully.",
        );
        assert!(rendered.contains("description: \"Sec\\\"Ops mainAgent: false\""));
        assert!(rendered.contains("tools: [read_file, bashbad]"));
        assert!(rendered.contains("# fleet_model: flash injected: 1\nmodel: inherit"));
        assert!(!rendered.contains("\nmainAgent: false\n"));
        assert!(!rendered.contains("\ninjected: 1\n"));
        assert_eq!(
            parse_agent_md(&rendered).model.as_deref(),
            Some("flash injected: 1")
        );

        // Non-destructive CODEX AGENTS.md marker block update preserves content before and after
        fs::create_dir_all(codex_file.parent().unwrap()).unwrap();
        let initial_codex = format!(
            "@~/.codex/RTK.md\n# Custom Header\n\n{CODEX_START_MARKER}\nold stale content\n{CODEX_END_MARKER}\n\n# Footer Note\nKeep me intact.\n"
        );
        fs::write(&codex_file, initial_codex).unwrap();

        let profiles = vec![
            AgentProfile {
                slug: "sec-audit".to_string(),
                name: "SecAudit".to_string(),
                role: "Security Auditor".to_string(),
                description: "Audits boundaries\nwith newlines".to_string(),
                model: "inherit".to_string(),
                tools: vec!["read_file".to_string()],
                instructions: "Check auth.".to_string(),
                is_builtin: false,
                installed: true,
                customized: true,
            },
            AgentProfile {
                slug: "isagani".to_string(),
                name: "Isagani".to_string(),
                role: "UI/UX Designer".to_string(),
                description: "Isagani — UI/UX Designer. Defines cohesive specs.".to_string(),
                model: "gemini-helium-xhigh".to_string(),
                tools: vec!["read_file".to_string()],
                instructions: "Design.".to_string(),
                is_builtin: true,
                installed: true,
                customized: false,
            },
            AgentProfile {
                slug: "ricardo".to_string(),
                name: "Ricardo".to_string(),
                role: "Backend Engineer".to_string(),
                description: "Ricardo - Backend Engineer. Builds APIs.".to_string(),
                model: "gemini-helium-high".to_string(),
                tools: vec!["read_file".to_string()],
                instructions: "Build APIs.".to_string(),
                is_builtin: true,
                installed: true,
                customized: false,
            },
        ];
        sync_codex_agents_file(&codex_file, &profiles).unwrap();
        sync_codex_agents_file(&codex_file, &profiles).unwrap();

        let after = fs::read_to_string(&codex_file).unwrap();
        assert!(after.contains("@~/.codex/RTK.md"));
        assert!(after.contains("# Custom Header"));
        assert!(after.contains("# Footer Note\nKeep me intact."));
        assert!(!after.contains("old stale content"));
        assert!(after.contains("- `sec-audit` (SecAudit — Security Auditor): Audits boundaries with newlines"));
        assert!(after.contains("- `isagani` (Isagani — UI/UX Designer): Defines cohesive specs."));
        assert!(!after.contains("): Isagani — UI/UX Designer."));
        assert!(after.contains("- `ricardo` (Ricardo — Backend Engineer): Builds APIs."));
        assert!(!after.contains("): Ricardo - Backend Engineer."));
        assert_eq!(after.matches(CODEX_START_MARKER).count(), 1);
        assert_eq!(after.matches(CODEX_END_MARKER).count(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_repos_root_traversal_relative_and_hidden_home_dotdirs() {
        let home = make_temp_dir("home_dotdir");
        let home_str = home.to_string_lossy().into_owned();

        assert!(validate_repos_root_candidate_for_home("relative/repos", &home).is_err());
        assert!(validate_repos_root_candidate_for_home("repos", &home).is_err());
        assert!(validate_repos_root_candidate_for_home(&format!("{home_str}/../escape"), &home).is_err());
        assert!(validate_repos_root_candidate_for_home(r"C:\Users\alice\..\evil", &home).is_err());
        assert!(validate_repos_root_candidate_for_home(&format!("{home_str}/.ssh"), &home).is_err());
        assert!(validate_repos_root_candidate_for_home(&format!("{home_str}/.config/foo"), &home).is_err());
        assert!(validate_repos_root_candidate_for_home(r"C:\Users\alice\.gemini", &home).is_err());

        assert!(validate_repos_root_candidate_for_home(&format!("{home_str}/repos"), &home).is_ok());
        assert!(validate_repos_root_candidate_for_home(r"C:\Users\alice\repos", &home).is_ok());

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn write_standalone_delegation_rule_preserves_existing_agy_fleet_rule() {
        let home = make_temp_dir("delegation_preserve");
        let rule_path = home.join(".gemini/config/rules/delegation.md");
        fs::create_dir_all(rule_path.parent().unwrap()).unwrap();
        let fleet_rule = "---\ntrigger: always_on\n---\n# Team\nManaged by agy-fleet.\n";
        fs::write(&rule_path, fleet_rule).unwrap();

        write_standalone_delegation_rule(&home, "main", "pro").unwrap();
        assert_eq!(fs::read_to_string(&rule_path).unwrap(), fleet_rule);

        // When no rule exists, writes standalone rule and updates it on subsequent calls.
        let home2 = make_temp_dir("delegation_create");
        let rule_path2 = home2.join(".gemini/config/rules/delegation.md");
        write_standalone_delegation_rule(&home2, "main", "pro").unwrap();
        assert!(fs::read_to_string(&rule_path2).unwrap().contains("# Team (Standalone: mode=main, preset=pro)"));

        write_standalone_delegation_rule(&home2, "delegate", "ultra").unwrap();
        assert!(fs::read_to_string(&rule_path2).unwrap().contains("# Team (Standalone: mode=delegate, preset=ultra)"));

        let _ = fs::remove_dir_all(&home);
        let _ = fs::remove_dir_all(&home2);
    }

    #[cfg(unix)]
    #[test]
    fn save_settings_to_writes_atomically_with_0600_file_and_0700_dir_and_rejects_symlinks() {
        let root = make_temp_dir("atomic_perms");
        let cfg_dir = root.join("private_cfg");
        let settings_path = cfg_dir.join("settings.json");

        let settings = DesktopSettings {
            onboarding_completed: true,
            preferred_cli: "claude".to_string(),
            ..DesktopSettings::default()
        };
        save_settings_to(&settings_path, &settings).unwrap();

        let dir_mode = fs::metadata(&cfg_dir).unwrap().permissions().mode() & 0o777;
        let file_mode = fs::metadata(&settings_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(dir_mode, 0o700);
        assert_eq!(file_mode, 0o600);
        assert!(!cfg_dir
            .join(format!(".settings.json.tmp.{}", std::process::id()))
            .exists());
        assert_eq!(load_settings_from(&settings_path), settings);

        // Symlink target must be rejected without overwriting the symlink target
        let target = root.join("real_target.json");
        fs::write(&target, b"original").unwrap();
        let symlink_settings = cfg_dir.join("symlink_settings.json");
        std::os::unix::fs::symlink(&target, &symlink_settings).unwrap();
        assert!(save_settings_to(&symlink_settings, &settings).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "original");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn maps_canonical_models_renders_agy_tier_and_handles_legacy_frontmatter() {
        assert_eq!(cli_model_for_role("main", "pro"), "Gemini Neon (High)");
        assert_eq!(cli_model_for_role("main", "ultra"), "Gemini Carbon (High)");
        assert_eq!(cli_model_for_role("frontend", "pro"), "gemini-4-neon-medium");
        assert_eq!(cli_model_for_role("frontend", "ultra"), "gemini-4-neon-high");
        assert_eq!(cli_model_for_role("backend", "pro"), "gemini-helium-medium");
        assert_eq!(cli_model_for_role("designer", "ultra"), "gemini-helium-xhigh");
        assert_eq!(local_subagent_model_for_role("explorer", "pro"), "Gemini Helium (Low)");
        assert_eq!(local_subagent_model_for_role("designer", "pro"), "Gemini Helium (High)");
        assert_eq!(local_subagent_model_for_role("reviewer", "pro"), "Gemini Helium (High)");
        assert_eq!(local_subagent_model_for_role("designer", "ultra"), "Gemini Helium (XHigh)");
        assert_eq!(local_subagent_model_for_role("frontend", "ultra"), "Gemini Neon (High)");
        assert_eq!(local_subagent_model_for_role("reviewer", "ultra"), "Gemini Helium (XHigh)");
        assert_eq!(main_mode_spec_for_role("explorer", "pro"), ("local", "Gemini Helium (Low)"));
        assert_eq!(main_mode_spec_for_role("designer", "pro"), ("host-agy", "claude-sonnet-5-5-medium"));
        assert_eq!(main_mode_spec_for_role("frontend", "pro"), ("local", "Gemini Neon (Medium)"));
        assert_eq!(main_mode_spec_for_role("backend", "pro"), ("host-agy", "claude-sonnet-5-5-low"));
        assert_eq!(main_mode_spec_for_role("tester", "pro"), ("local", "Gemini Helium (Medium)"));
        assert_eq!(main_mode_spec_for_role("qa", "pro"), ("local", "Gemini Helium (Low)"));
        assert_eq!(main_mode_spec_for_role("reviewer", "pro"), ("host-agy", "claude-opus-5-5-low"));
        assert_eq!(main_mode_spec_for_role("explorer", "ultra"), ("local", "Gemini Helium (Medium)"));
        assert_eq!(main_mode_spec_for_role("designer", "ultra"), ("host-agy", "claude-opus-5-5-high"));
        assert_eq!(main_mode_spec_for_role("frontend", "ultra"), ("local", "Gemini Neon (High)"));
        assert_eq!(main_mode_spec_for_role("backend", "ultra"), ("host-agy", "claude-sonnet-5-5-high"));
        assert_eq!(main_mode_spec_for_role("tester", "ultra"), ("host-agy", "claude-sonnet-5-5-medium"));
        assert_eq!(main_mode_spec_for_role("qa", "ultra"), ("local", "Gemini Helium (Medium)"));
        assert_eq!(main_mode_spec_for_role("reviewer", "ultra"), ("host-agy", "claude-opus-5-5-high"));
        assert_eq!(magpie_display_for_role("designer", "pro"), "claude:aws-quick/balanced[1m]");
        assert_eq!(magpie_display_for_role("designer", "ultra"), "claude:aws-quick/smart[1m]");
        assert_eq!(magpie_display_for_role("backend", "pro"), "claude:aws-quick/balanced[1m]");
        assert_eq!(magpie_display_for_role("backend", "ultra"), "claude:aws-quick/balanced[1m]");
        assert_eq!(magpie_display_for_role("reviewer", "ultra"), "grok:4.7-500k-high");
        assert_eq!(magpie_display_for_role("explorer", "pro"), "opencode:aws-quick/fast-low");

        assert_eq!(short_model_label("gemini-helium-xhigh"), "helium-xhigh");
        assert_eq!(short_model_label("Gemini Helium (Medium)"), "helium-med");
        assert_eq!(short_model_label("Gemini Neon (High)"), "neon-high");
        assert_eq!(short_model_label("Gemini Carbon (High)"), "carbon-high");
        assert_eq!(short_model_label("copilot:aws-quick/smart"), "cp:aq-smart");
        assert_eq!(short_model_label("copilot:magpie/aws-quick/balanced"), "cp:aq-bal");
        assert_eq!(short_model_label("copilot:aws-quick/advanced"), "cp:aq-adv");
        assert_eq!(short_model_label("copilot:magpie/aws-quick/fast"), "cp:aq-fast");
        assert_eq!(short_model_label("claude:aws-quick/smart[1m]"), "cc:aq-smart");
        assert_eq!(short_model_label("claude:aws-quick/balanced[1m]"), "cc:aq-bal");
        assert_eq!(short_model_label("claude:aws-quick/advanced"), "cc:aq-adv");
        assert_eq!(short_model_label("claude:aws-quick/fast"), "cc:aq-fast");
        assert_eq!(short_model_label("codex:gpt-5.6-luna"), "cx:5.6-luna");
        assert_eq!(short_model_label("codex:gpt-6-luna-high"), "cx:luna-hi");
        assert_eq!(short_model_label("codex:gpt-6-luna-med"), "cx:luna-med");
        assert_eq!(short_model_label("grok:4.7-500k-high"), "gk:4.7-500k");
        assert_eq!(short_model_label("grok:grok-4.7-med"), "gk:grok-4.7");
        assert_eq!(short_model_label("opencode:aws-quick/fast-low"), "oc:aq-fast");
        assert_eq!(short_model_label("claude-opus-5-5-high"), "opus-5.5-hi");
        assert_eq!(short_model_label("Claude Opus 5.5 (High)"), "opus-5.5-hi");
        assert_eq!(short_model_label("claude-opus-5-5-medium"), "opus-5.5-med");
        assert_eq!(short_model_label("Claude Opus 5.5 (Medium)"), "opus-5.5-med");
        assert_eq!(short_model_label("claude-opus-5-5-low"), "opus-5.5-low");
        assert_eq!(short_model_label("Claude Opus 5.5 (Low)"), "opus-5.5-low");
        assert_eq!(short_model_label("claude-sonnet-5-5-high"), "sonnet-5.5-h");
        assert_eq!(short_model_label("Claude Sonnet 5.5 (High)"), "sonnet-5.5-h");
        assert_eq!(short_model_label("claude-sonnet-5-5-medium"), "sonnet-5.5-m");
        assert_eq!(short_model_label("Claude Sonnet 5.5 (Medium)"), "sonnet-5.5-m");
        assert_eq!(short_model_label("claude-sonnet-5-5-low"), "sonnet-5.5-l");
        assert_eq!(short_model_label("Claude Sonnet 5.5 (Low)"), "sonnet-5.5-l");

        let neon_md = render_agent_md("angkatan", "Frontend", &[], true, "gemini-4-neon-high", "Build UI.");
        assert!(neon_md.contains("# fleet_model: gemini-4-neon-high\nmodel: pro\n"));
        let helium_md = render_agent_md("ricardo", "Backend", &[], true, "gemini-helium-high", "Build API.");
        assert!(helium_md.contains("# fleet_model: gemini-helium-high\nmodel: pro\n"));
        let hydrogen_md = render_agent_md("bagtas", "Explorer", &[], false, "gemini-4-hydrogen", "Explore.");
        assert!(hydrogen_md.contains("# fleet_model: gemini-4-hydrogen\nmodel: flash\n"));
        let inherit_md = render_agent_md("isagani", "Designer", &[], true, "inherit", "Design.");
        assert!(!inherit_md.contains("# fleet_model:"));
        assert!(inherit_md.contains("model: inherit\n"));

        // Legacy built-in files with bare model: flash/pro/flash_lite/inherit resolve to canonical Preset defaults
        let root = make_temp_dir("legacy_models");
        let agents_dir = root.join(".gemini/config/agents");
        let ricardo_dir = agents_dir.join("ricardo");
        fs::create_dir_all(&ricardo_dir).unwrap();
        let ricardo_preset = find_builtin("ricardo").unwrap();
        fs::write(
            ricardo_dir.join("agent.md"),
            format!(
                "---\nname: ricardo\ndescription: \"{}\"\ntools: [read_file]\nsubagent: true\nmainAgent: true\nmodel: flash\n---\n{}\n",
                escape_yaml_double_quoted(ricardo_preset.description),
                ricardo_preset.instructions
            ),
        )
        .unwrap();
        for legacy_slug in ["isagani", "magat"] {
            let dir = agents_dir.join(legacy_slug);
            fs::create_dir_all(&dir).unwrap();
            let preset = find_builtin(legacy_slug).unwrap();
            fs::write(
                dir.join("agent.md"),
                format!(
                    "---\nname: {legacy_slug}\ndescription: \"{}\"\ntools: [read_file]\nsubagent: true\nmainAgent: true\nmodel: inherit\n---\n{}\n",
                    escape_yaml_double_quoted(preset.description),
                    preset.instructions
                ),
            )
            .unwrap();
        }

        let listed = list_agent_profiles_in(&agents_dir).unwrap();
        let ricardo = listed.iter().find(|p| p.slug == "ricardo").unwrap();
        assert_eq!(ricardo.model, "gemini-helium-high");
        assert!(!ricardo.customized);
        for legacy_slug in ["isagani", "magat"] {
            let profile = listed.iter().find(|p| p.slug == legacy_slug).unwrap();
            assert_eq!(profile.model, "gemini-helium-xhigh");
            assert!(!profile.customized);
        }

        // Build standalone snapshot across modes and verify explorer + worker + main models
        let fake_bin = root.join("bin");
        fs::create_dir_all(&fake_bin).unwrap();
        let fake_agy = fake_bin.join("agy");
        fs::write(&fake_agy, "#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&fake_agy, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let fake_path = fake_bin.to_string_lossy().to_string();

        let mut settings = DesktopSettings {
            fallback_mode: "magpie".to_string(),
            fallback_preset: "ultra".to_string(),
            ..DesktopSettings::default()
        };
        let snap_magpie = build_standalone_snapshot(&root, &settings, &fake_path);
        assert_eq!(snap_magpie["explorer_model"], "opencode:aws-quick/fast-med");
        assert_eq!(snap_magpie["explorer_short"], "oc:aq-fast");
        let entries_m = snap_magpie["entries"].as_array().unwrap();
        assert_eq!(entries_m[0]["model"], "Gemini Carbon (High)");
        assert_eq!(entries_m[0]["model_short"], "carbon-high");
        let des_m = entries_m.iter().find(|e| e["role"] == "designer").unwrap();
        assert_eq!(des_m["model"], "claude:aws-quick/smart[1m]");
        assert_eq!(des_m["model_short"], "cc:aq-smart");
        let back_m = entries_m.iter().find(|e| e["role"] == "backend").unwrap();
        assert_eq!(back_m["model"], "claude:aws-quick/balanced[1m]");
        assert_eq!(back_m["model_short"], "cc:aq-bal");
        let rev_m = entries_m.iter().find(|e| e["role"] == "reviewer").unwrap();
        assert_eq!(rev_m["model"], "grok:4.7-500k-high");
        assert_eq!(rev_m["model_short"], "gk:4.7-500k");

        settings.fallback_mode = "main".to_string();
        settings.fallback_preset = "pro".to_string();
        let snap_main = build_standalone_snapshot(&root, &settings, &fake_path);
        assert_eq!(snap_main["explorer_model"], "Gemini Helium (Low)");
        assert_eq!(snap_main["explorer_short"], "helium-low");
        let entries_main = snap_main["entries"].as_array().unwrap();
        let fe_main = entries_main.iter().find(|e| e["role"] == "frontend").unwrap();
        assert_eq!(fe_main["model"], "Gemini Neon (Medium)");
        assert_eq!(fe_main["model_short"], "neon-med");
        assert_eq!(fe_main["runner"], "local");
        assert_eq!(fe_main["local_ready"], false); // angkatan not installed -> UNSET
        let be_main = entries_main.iter().find(|e| e["role"] == "backend").unwrap();
        assert_eq!(be_main["model"], "claude-sonnet-5-5-low");
        assert_eq!(be_main["model_short"], "sonnet-5.5-l");
        assert_eq!(be_main["runner"], "host-agy");
        assert_eq!(be_main["local_ready"], true);
        let rev_main = entries_main.iter().find(|e| e["role"] == "reviewer").unwrap();
        assert_eq!(rev_main["model"], "claude-opus-5-5-low");
        assert_eq!(rev_main["model_short"], "opus-5.5-low");
        assert_eq!(rev_main["runner"], "host-agy");
        assert_eq!(rev_main["local_ready"], true);

        settings.fallback_mode = "pro-only".to_string();
        let snap_pro_only = build_standalone_snapshot(&root, &settings, &fake_path);
        let entries_po = snap_pro_only["entries"].as_array().unwrap();
        let fe_po = entries_po.iter().find(|e| e["role"] == "frontend").unwrap();
        assert_eq!(fe_po["local_ready"], false);
        let be_po = entries_po.iter().find(|e| e["role"] == "backend").unwrap();
        assert_eq!(be_po["local_ready"], true);
        assert_eq!(be_po["runner"], "local");
        assert_eq!(be_po["model"], "Gemini Helium (Medium)");

        write_standalone_delegation_rule(&root, "main", "ultra").unwrap();
        let rule_txt = fs::read_to_string(root.join(".gemini/config/rules/delegation.md")).unwrap();
        assert!(rule_txt.contains("TypeName=\"bagtas\", Model=\"Gemini Helium (Medium)\""));
        assert!(rule_txt.contains("agy --agent isagani --model claude-opus-5-5-high"));
        assert!(rule_txt.contains("TypeName=\"angkatan\", Model=\"Gemini Neon (High)\""));
        assert!(rule_txt.contains("agy --agent ricardo --model claude-sonnet-5-5-high"));
        assert!(rule_txt.contains("agy --agent danilo --model claude-sonnet-5-5-medium"));
        assert!(rule_txt.contains("TypeName=\"tala\", Model=\"Gemini Helium (Medium)\""));
        assert!(rule_txt.contains("agy --agent magat --model claude-opus-5-5-high"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn save_settings_to_handles_concurrent_writers_and_rejects_symlink_parent() {
        use std::sync::Arc;
        let root = make_temp_dir("concurrent_atomic");
        let cfg_dir = root.join("cfg");
        let settings_path = Arc::new(cfg_dir.join("settings.json"));

        let mut handles = Vec::new();
        for idx in 0..6 {
            let p = settings_path.clone();
            handles.push(std::thread::spawn(move || {
                let s = DesktopSettings {
                    onboarding_completed: true,
                    preferred_cli: if idx % 2 == 0 { "agy" } else { "claude" }.to_string(),
                    fallback_preset: if idx % 2 == 0 { "pro" } else { "ultra" }.to_string(),
                    ..DesktopSettings::default()
                };
                save_settings_to(&p, &s)
            }));
        }
        for h in handles {
            h.join().unwrap().unwrap();
        }

        let raw = fs::read_to_string(&*settings_path).unwrap();
        let parsed: DesktopSettings = serde_json::from_str(&raw).unwrap();
        assert!(parsed.onboarding_completed);

        #[cfg(unix)]
        {
            let real_dir = root.join("real_dir");
            fs::create_dir_all(&real_dir).unwrap();
            let sym_dir = root.join("sym_dir");
            std::os::unix::fs::symlink(&real_dir, &sym_dir).unwrap();
            assert!(write_atomic_private(&sym_dir.join("settings.json"), "{}").is_err());
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn probe_magpie_gateway_in_detects_live_listener_and_detect_environment_includes_magpie() {
        assert!(parse_magpie_gateway_addrs("127.0.0.1:0").0.is_empty());
        assert!(parse_magpie_gateway_addrs(":0").0.is_empty());

        let root = make_temp_dir("magpie_gateway");
        let gateway_file = root.join(".config/magpie/gateway.json");
        fs::create_dir_all(gateway_file.parent().unwrap()).unwrap();

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let expected_url = format!("http://{addr}");
        let pid = std::process::id();
        fs::write(
            &gateway_file,
            serde_json::json!({ "addr": addr.to_string(), "pid": pid }).to_string(),
        )
        .unwrap();

        let live = probe_magpie_gateway_in(&root);
        assert_eq!(live["running"], true);
        assert_eq!(live["url"], expected_url);
        assert_eq!(live["providers"], serde_json::json!({}));

        let settings = DesktopSettings::default();
        let snap_live = build_standalone_snapshot(&root, &settings, "");
        assert_eq!(snap_live["magpie"]["running"], true);
        assert_eq!(snap_live["magpie"]["url"], expected_url);

        #[cfg(target_os = "linux")]
        {
            fs::write(
                &gateway_file,
                serde_json::json!({ "addr": addr.to_string(), "pid": u32::MAX }).to_string(),
            )
            .unwrap();
            assert_eq!(probe_magpie_gateway_in(&root)["running"], false);

            fs::write(
                &gateway_file,
                serde_json::json!({ "addr": addr.to_string(), "pid": pid }).to_string(),
            )
            .unwrap();
        }

        drop(listener);
        let mut dead = probe_magpie_gateway_in(&root);
        for _ in 0..25 {
            if dead["running"] != true {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
            dead = probe_magpie_gateway_in(&root);
        }
        assert_eq!(dead["running"], false);
        assert_eq!(dead["url"], "");

        let snap_dead = build_standalone_snapshot(&root, &settings, "");
        assert_eq!(snap_dead["magpie"]["running"], false);
        assert_eq!(snap_dead["magpie"]["url"], "");

        let env_report = detect_environment_in(&root, &settings, None, "");
        let magpie_tool = env_report
            .tools
            .iter()
            .find(|t| t.name == "magpie")
            .expect("magpie tool should be present in CLI preflight");
        assert!(magpie_tool.install_hint.contains("magpie tray"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn list_agent_profiles_in_reports_synced_isagani_angkatan_and_magat_not_customized() {
        let root = make_temp_dir("synced_ui_agents");
        let agents_dir = root.join(".gemini/config/agents");
        for (slug, tools_line, model_line, body) in [
            (
                "isagani",
                "[read_file, edit_file, write_file, run_command, manage_task]",
                "# fleet_model: gemini-helium-xhigh\nmodel: pro",
                find_builtin("isagani").unwrap().instructions,
            ),
            (
                "angkatan",
                "[read_file, edit_file, write_file, run_command, manage_task]",
                "# fleet_model: gemini-4-neon-high\nmodel: pro",
                find_builtin("angkatan").unwrap().instructions,
            ),
            (
                "magat",
                "[read_file, run_command]",
                "# fleet_model: gemini-helium-xhigh\nmodel: pro",
                find_builtin("magat").unwrap().instructions,
            ),
        ] {
            let preset = find_builtin(slug).unwrap();
            let dir = agents_dir.join(slug);
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join("agent.md"),
                format!(
                    "---\nname: {slug}\ndescription: \"{}\"\ntools: {tools_line}\nsubagent: true\nmainAgent: true\n{model_line}\n---\n{body}\n",
                    escape_yaml_double_quoted(preset.description)
                ),
            )
            .unwrap();
        }

        let listed = list_agent_profiles_in(&agents_dir).unwrap();
        for (slug, expected_model) in [
            ("isagani", "gemini-helium-xhigh"),
            ("angkatan", "gemini-4-neon-high"),
            ("magat", "gemini-helium-xhigh"),
        ] {
            let profile = listed.iter().find(|p| p.slug == slug).unwrap();
            assert!(profile.installed, "{slug} should be installed");
            assert!(!profile.customized, "{slug} should not be marked customized");
            assert_eq!(profile.model, expected_model);
            if slug != "magat" {
                assert!(profile.instructions.contains("references/dithercn.md"));
                assert!(profile.instructions.contains("references/component-ecosystem.md"));
                assert!(!profile.instructions.contains("@evilcharts"));
                assert!(profile.instructions.contains("/variant"));
            }
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn detect_environment_lists_nine_tools_with_zero_git_install_commands() {
        let root = make_temp_dir("nine_tools");
        let settings = DesktopSettings::default();
        let report = detect_environment_in(&root, &settings, None, "");
        let names: Vec<&str> = report.tools.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(
            names,
            ["node", "docker", "git", "agy", "claude", "codex", "opencode", "magpie", "skills"]
        );
        assert!(["apt", "dnf", "pacman", "sh", "winget", "powershell"]
            .contains(&report.package_manager.as_str()));
        assert!(report.tools.iter().all(|t| t.version.is_none()));

        let tool = |n: &str| report.tools.iter().find(|t| t.name == n).unwrap();
        assert!(!tool("node").optional && !tool("skills").optional && !tool("agy").optional);
        assert!(tool("git").optional && tool("magpie").optional && tool("opencode").optional);
        assert!(tool("docker").optional, "fallback_mode=main makes docker optional");
        assert!(tool("codex").optional && tool("claude").optional);
        assert!(!tool("magpie").can_auto_install && tool("agy").can_auto_install);
        assert_eq!(tool("skills").category, "skill");
        assert_eq!(tool("node").category, "runtime");
        assert!(tool("magpie").install_hint.contains("magpie tray"));

        let pref = DesktopSettings {
            preferred_cli: "claude".to_string(),
            fallback_mode: "delegate".to_string(),
            ..DesktopSettings::default()
        };
        let report2 = detect_environment_in(&root, &pref, None, "");
        let t2 = |n: &str| report2.tools.iter().find(|t| t.name == n).unwrap();
        assert!(!t2("claude").optional && t2("codex").optional && !t2("docker").optional);

        let node = &tool("node").install_commands;
        let winget = "winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements";
        assert_eq!(node.powershell, winget);
        assert_eq!(node.cmd, winget);
        assert!(node.bash.contains("node-v22.14.0-linux-"));
        let agy = &tool("agy").install_commands;
        assert_eq!(
            agy.powershell,
            "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; irm https://antigravity.google/cli/install.ps1 | iex"
        );
        assert!(agy.cmd.starts_with("powershell -NoProfile -ExecutionPolicy Bypass -Command"));
        assert!(agy.bash.contains("--dir \"$HOME/.local/bin\""));
        let claude = &tool("claude").install_commands;
        assert_eq!(claude.powershell, "npm.cmd install -g @anthropic-ai/claude-code");
        assert_eq!(claude.cmd, "npm install -g @anthropic-ai/claude-code");
        assert_eq!(
            claude.bash,
            "npm install -g --prefix \"$HOME/.local\" @anthropic-ai/claude-code"
        );
        assert_eq!(tool("opencode").install_commands.cmd, "npm install -g opencode-ai");
        assert_eq!(tool("codex").install_commands.powershell, "npm.cmd install -g @openai/codex");
        for t in &report.tools {
            for c in [&t.install_commands.powershell, &t.install_commands.cmd] {
                assert!(!c.contains("git clone") && !c.contains("bash "), "{}: {c}", t.name);
            }
        }
        assert!(tool("skills").install_commands.powershell.contains("npx.cmd --yes skills@latest add vercel-labs/ui --skill ui-sdk -y"));
        assert!(tool("skills").install_commands.cmd.contains("%USERPROFILE%"));

        for pm in ["apt", "dnf", "pacman", "sh"] {
            assert!(!tool_install_commands("docker", pm, "x86_64").bash.is_empty());
            assert!(!tool_install_commands("git", pm, "x86_64").bash.is_empty());
        }
        assert!(tool_install_commands("docker", "apt", "x86_64").bash.contains("docker.io docker-compose-v2"));
        assert!(tool_install_commands("node", "apt", "aarch64").bash.contains("linux-arm64"));
        assert!(tool_install_commands("node", "apt", "x86_64").bash.contains("linux-x64"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn node_requires_both_node_and_npm_on_path() {
        let root = make_temp_dir("node_npm");
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let mk = |name: &str| {
            let p = bin.join(name);
            fs::write(&p, "#!/bin/sh\n").unwrap();
            #[cfg(unix)]
            fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        };
        let path_env = bin.to_string_lossy().into_owned();
        mk("node");
        let only_node = detect_environment_in(&root, &DesktopSettings::default(), None, &path_env);
        assert!(!only_node.tools[0].installed);
        mk("npm");
        let both = detect_environment_in(&root, &DesktopSettings::default(), None, &path_env);
        assert!(both.tools[0].installed);
        assert_eq!(
            Path::new(both.tools[0].path.as_deref().unwrap())
                .file_name()
                .and_then(|s| s.to_str()),
            Some("node")
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn seeds_baseline_skills_and_rules_privately_without_overwriting() {
        let root = make_temp_dir("seed_skills");
        let created = seed_baseline_skills_and_rules(&root).unwrap();
        assert_eq!(created.len(), 3);
        let skill = root.join(".gemini/skills/ui-system/SKILL.md");
        let ponytail = root.join(".gemini/config/rules/ponytail.md");
        assert!(skill.is_file() && ponytail.is_file());
        assert!(root.join(".gemini/config/rules/tool-choice.md").is_file());
        #[cfg(unix)]
        {
            assert_eq!(fs::metadata(&skill).unwrap().permissions().mode() & 0o777, 0o600);
            assert_eq!(fs::metadata(&ponytail).unwrap().permissions().mode() & 0o777, 0o600);
        }

        let report = detect_environment_in(&root, &DesktopSettings::default(), None, "");
        assert!(report.skills_installed);
        assert!(report.skills_count >= 1);
        assert!(report.tools.iter().find(|t| t.name == "skills").unwrap().installed);

        fs::write(&ponytail, "custom").unwrap();
        assert!(seed_baseline_skills_and_rules(&root).unwrap().is_empty());
        assert_eq!(fs::read_to_string(&ponytail).unwrap(), "custom");

        let msg = install_baseline_skills(&root, &BTreeMap::new()).unwrap();
        assert!(msg.contains("7 agent profile"), "{msg}");
        assert_eq!(count_configured_agents(&agents_dir_for_home(&root)), 7);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn generates_isolated_multi_account_stack_without_touching_existing_fleet_repo() {
        let root = make_temp_dir("managed_stack");
        let repo = root.join("repos/agy-fleet");
        fs::create_dir_all(&repo).unwrap();
        fs::write(repo.join("docker-compose.yml"), "orig-compose").unwrap();
        fs::write(repo.join("Dockerfile"), "orig-dockerfile").unwrap();

        let clis: Vec<String> = ["agy", "claude", "codex"].iter().map(|s| s.to_string()).collect();
        let stack =
            generate_managed_docker_stack(&root, &root.join("repos"), &clis, true).unwrap();
        assert_eq!(stack.dir, managed_fleet_workspace_for_home(&root));
        assert_eq!(fs::read_to_string(repo.join("docker-compose.yml")).unwrap(), "orig-compose");
        assert_eq!(fs::read_to_string(repo.join("Dockerfile")).unwrap(), "orig-dockerfile");

        let compose = fs::read_to_string(&stack.compose_path).unwrap();
        for (role, container) in FLEET_ROLES {
            assert!(compose.contains(&format!("container_name: {container}")));
            for kind in ["gemini", "claude", "codex", "config", "keyring"] {
                assert!(compose.contains(&format!("  {role}_{kind}:\n")), "{role}_{kind}");
            }
        }
        assert!(compose.contains("cap_drop:\n    - ALL"));
        assert!(compose.contains("no-new-privileges:true"));
        assert!(compose.contains("pids_limit: 512") && compose.contains("mem_limit: 4g"));
        assert_eq!(compose.matches("read_only: false").count(), 5);
        // reviewer is the only role with a read-only repos mount (plus agents/skills mounts on all six)
        assert_eq!(compose.matches("read_only: true").count(), 6 * 2 + 1);

        let dockerfile = fs::read_to_string(stack.dir.join("Dockerfile")).unwrap();
        assert!(dockerfile.contains("FROM ubuntu:24.04"));
        assert!(dockerfile.contains("@anthropic-ai/claude-code") && dockerfile.contains("@openai/codex"));
        assert!(!dockerfile.contains("opencode-ai"));
        assert!(dockerfile.contains("antigravity.google/cli/install.sh"));
        assert!(dockerfile.contains("agent-browser"));
        assert!(dockerfile.contains("ripgrep") && dockerfile.contains("gnome-keyring"));
        assert!(stack.dir.join("entrypoint.sh").is_file());

        let no_browser = render_managed_dockerfile(&["opencode".to_string()], false);
        assert!(!no_browser.contains("agent-browser") && !no_browser.contains("install.sh"));
        assert!(no_browser.contains("opencode-ai"));

        // never writes into a git checkout
        fs::create_dir_all(stack.dir.join(".git")).unwrap();
        assert!(generate_managed_docker_stack(&root, &root.join("repos"), &clis, true).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prepare_container_stack_adopts_agy_fleet_only_for_agy_and_rejects_bad_clis() {
        let root = make_temp_dir("prepare_stack");
        let repo = root.join("repos/agy-fleet");
        fs::create_dir_all(repo.join("bin")).unwrap();
        fs::write(repo.join("bin/agy-fleet"), "#!/bin/sh\n").unwrap();
        fs::write(repo.join("docker-compose.yml"), "orig").unwrap();
        let bin = repo.join("bin/agy-fleet");
        let settings_path = root.join("cfg/settings.json");
        let req = |clis: &[&str]| ProvisionContainersRequest {
            clis: clis.iter().map(|s| s.to_string()).collect(),
            agent_browser: false,
            repos_root: root.join("repos").to_string_lossy().into_owned(),
            spawn_now: false,
            prefer_terminal: false,
        };

        let plan = prepare_container_stack(&root, &settings_path, Some(&bin), &req(&["agy"])).unwrap();
        assert!(plan.adopted);
        assert_eq!(plan.fleet_dir, repo);
        assert_eq!(fs::read_to_string(repo.join("docker-compose.yml")).unwrap(), "orig");
        let saved = load_settings_from(&settings_path);
        assert_eq!(saved.container_clis, vec!["agy"]);
        assert!(!saved.container_browser_qa);

        let multi = prepare_container_stack(&root, &settings_path, Some(&bin), &req(&["agy", "claude"])).unwrap();
        assert!(!multi.adopted);
        assert_eq!(multi.fleet_dir, managed_fleet_workspace_for_home(&root));
        assert_eq!(fs::read_to_string(repo.join("docker-compose.yml")).unwrap(), "orig");
        assert_eq!(load_settings_from(&settings_path).container_clis, vec!["agy", "claude"]);

        for bad in [vec!["gemini"], vec![], vec!["agy", "rm -rf /"]] {
            assert!(prepare_container_stack(&root, &settings_path, None, &req(&bad)).is_err());
        }
        let mut bad_root = req(&["agy", "codex"]);
        bad_root.repos_root = "relative/path".to_string();
        assert!(prepare_container_stack(&root, &settings_path, None, &bad_root).is_err());
        assert_eq!(
            load_settings_from(&settings_path).container_clis,
            vec!["agy", "claude"],
            "failed provision must not mutate saved container_clis"
        );
        assert!(validate_repos_root_candidate_for_home("/tmp/bad&cmd", &root).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn whitelists_install_tools_and_cli_names() {
        for t in ["node", "docker", "git", "agy", "claude", "codex", "opencode", "skills"] {
            assert_eq!(validate_install_tool(t).unwrap(), t);
        }
        for bad in ["magpie", "bash", "git; rm -rf /", "", "NODE", "../node"] {
            assert!(validate_install_tool(bad).is_err(), "{bad}");
        }
        assert_eq!(validate_preferred_cli("opencode").unwrap(), "opencode");
        assert!(validate_preferred_cli("gemini").is_err());
        assert_eq!(
            sanitize_container_clis(&["claude".into(), "evil".into(), "claude".into()]),
            vec!["claude"]
        );
        assert_eq!(sanitize_container_clis(&[]), vec!["agy"]);
        assert!(validate_container_clis(&[]).is_err());
        assert!(validate_container_clis(&["agy".into(), "nope".into()]).is_err());
    }

    #[test]
    fn download_install_commands_enforce_https_and_tls12() {
        for pm in ["apt", "sh"] {
            for tool in ["node", "docker", "agy"] {
                let bash = tool_install_commands(tool, pm, "x86_64").bash;
                for seg in bash.split("curl ").skip(1) {
                    assert!(
                        seg.starts_with("--proto '=https' --tlsv1.2 -fsSL"),
                        "{tool}/{pm}: {seg}"
                    );
                }
            }
        }
        let agy = tool_install_commands("agy", "sh", "x86_64");
        assert!(agy.powershell.starts_with("[Net.ServicePointManager]::SecurityProtocol"));
        assert!(agy.cmd.contains("Tls12"));
        let (_, args) = headless_install_command("agy", true, "x86_64", false).unwrap();
        assert!(args.last().unwrap().contains("Tls12"));
    }

    #[test]
    fn headless_install_commands_never_need_git_and_fall_back_without_winget() {
        let (prog, args) = headless_install_command("node", false, "x86_64", false).unwrap();
        assert_eq!(prog, "bash");
        assert!(args[1].starts_with("set -o pipefail;") && args[1].contains("--strip-components=1"));
        assert!(args[1].contains("sha256sum -c -") && args[1].contains("mktemp -d"));
        assert!(!args[1].contains("| tar"));
        assert!(headless_install_command("docker", false, "x86_64", false).is_none());
        assert!(headless_install_command("git", false, "x86_64", false).is_none());

        let (prog, args) = headless_install_command("agy", true, "x86_64", false).unwrap();
        assert_eq!(prog, "powershell.exe");
        assert!(args.contains(&"-NonInteractive".to_string()));
        let (prog, args) = headless_install_command("claude", true, "x86_64", false).unwrap();
        assert_eq!((prog.as_str(), args.last().unwrap().as_str()), ("cmd.exe", "@anthropic-ai/claude-code"));
        let (prog, args) = headless_install_command("node", true, "x86_64", true).unwrap();
        assert_eq!(prog, "winget.exe");
        assert!(args.contains(&"OpenJS.NodeJS.LTS".to_string()));
        let (prog, args) = headless_install_command("node", true, "x86_64", false).unwrap();
        assert_eq!(prog, "powershell.exe");
        let script = args.last().unwrap();
        assert!(script.contains("node-v") && script.contains("msiexec.exe") && script.contains("/qn"));
        assert!(script.contains("Tls12") && script.contains("SHASUMS256.txt"));
        assert!(script.contains("Get-FileHash") && script.contains("Get-AuthenticodeSignature"));
        assert!(script.contains("NewGuid") && script.contains("finally") && !script.contains("node-lts.msi"));
        assert!(headless_install_command("git", true, "x86_64", false).is_none());
    }

    #[test]
    fn onboarding_applies_sanitized_container_settings_and_model_overrides() {
        let root = make_temp_dir("overrides");
        let settings_path = root.join("cfg/settings.json");
        let repos_dir = root.join("repos");
        let mut overrides = BTreeMap::new();
        overrides.insert("backend".to_string(), "claude-sonnet-5-5-high\n# injected".to_string());
        overrides.insert("Bad Key!".to_string(), "x".to_string());
        overrides.insert("magat".to_string(), "   ".to_string());
        let report = complete_onboarding_in(
            &root,
            &settings_path,
            &OnboardingSetupRequest {
                repos_root: repos_dir.to_string_lossy().into_owned(),
                create_repos_dir: true,
                mode: "main".to_string(),
                preset: "pro".to_string(),
                preferred_cli: "opencode".to_string(),
                windows_use_wsl: false,
                sync_cross_cli: false,
                selected_slugs: vec!["ricardo".to_string(), "magat".to_string()],
                track: Some("standalone".to_string()),
                container_clis: Some(vec!["claude".into(), "evil".into(), "opencode".into()]),
                container_browser_qa: Some(false),
                model_overrides: Some(overrides),
            },
            None,
            "",
        )
        .unwrap();

        assert_eq!(report.container_clis, vec!["claude", "opencode"]);
        assert!(!report.container_browser_qa);
        assert_eq!(report.preferred_cli, "opencode");
        assert_eq!(report.model_overrides.len(), 1);
        assert_eq!(report.model_overrides["backend"], "claude-sonnet-5-5-high # injected");
        assert!(root.join(".gemini/skills/ui-system/SKILL.md").is_file());
        assert!(root.join(".gemini/config/rules/ponytail.md").is_file());

        let profiles = list_agent_profiles_in(&agents_dir_for_home(&root)).unwrap();
        let ricardo = profiles.iter().find(|p| p.slug == "ricardo").unwrap();
        assert_eq!(ricardo.model, "claude-sonnet-5-5-high # injected");
        let magat = profiles.iter().find(|p| p.slug == "magat").unwrap();
        assert!(magat.installed && magat.model == find_builtin("magat").unwrap().model);
        let raw = fs::read_to_string(agents_dir_for_home(&root).join("ricardo/agent.md")).unwrap();
        assert!(!raw.contains("\n# injected"));

        let snap = build_standalone_snapshot(&root, &load_settings_from(&settings_path), "");
        let entry = snap["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["agent"] == "ricardo")
            .unwrap();
        assert_eq!(entry["model"], "claude-sonnet-5-5-high # injected");

        // legacy settings.json without the new keys still loads with defaults
        fs::write(&settings_path, "{\"onboarding_completed\":true}").unwrap();
        let legacy = load_settings_from(&settings_path);
        assert_eq!(legacy.container_clis, vec!["agy"]);
        assert!(legacy.container_browser_qa && legacy.model_overrides.is_empty());
        let _ = fs::remove_dir_all(&root);
    }
}
